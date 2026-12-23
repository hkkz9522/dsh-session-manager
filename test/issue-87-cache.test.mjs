import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dshTestRuntime } from "./helpers/dsh-runtime.mjs";
import { mountPlugin } from "./helpers/plugin-harness.mjs";

// The complete runtime is optional, independent of the three-package cache fixture.
const { version, skip, load } = dshTestRuntime();
test(`#87 DSH ${version} cold summaries retain titles and activity across two boots, including independent row cursors`, {
  skip, timeout: 15000
}, async t => {
  const { Service } = await load("cordis");
  const { JsonStorageBackend } = await load("dsh-storage-json");
  const { DomainFacility } = await load("dsh-storage-domain");
  const { SessionProjectionCache, projectionCacheDomainSpec } = await load("dsh-session-projection-cache");
  const { PersistedSessionDataService } = await load("dsh-session-data-persisted");
  const { SessionProjectionRegistry } = await load("dsh-session-projection");
  const { titleProjectionDefinition } = await load("dsh-session-title");
  const { SessionQueryEngine } = await load("dsh-session-query");
  const { ApiSessionList } = await load("dsh-api-session-controller", "lib/types/list.js");
  const home = await fs.mkdtemp(join(tmpdir(), "dsh-title-list-"));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  await fs.mkdir(join(home, "sessions"));
  await fs.mkdir(join(home, "storages"));
  const cases = [["lag", 109, 109], ["mixed", 113, 109], ["fresh", 113, 113]];
  const headers = cases.map(([id]) => ({ id, version: 4, createdAt: 1, isSeeded: false, cwd: home, delegationDepth: 0 }));
  const warnings = [];
  const ctx = {
    get: key => ctx[key], reflect: { provide(key, value) { ctx[key] = value; } },
    effect(fn) { fn(); return () => Promise.resolve(); }, on() {}, fiber: { assertActive() {} },
    logger: { info() {}, warn: msg => warnings.push(msg), error: msg => assert.fail(msg) },
    sessions: { get() {} }, dshHomePath: (...parts) => join(home, ...parts),
    workspaceRegistry: { list: () => [{ id: "w", path: home, record: { sessionIds: headers.map(h => h.id) } }] },
    sessionPersistence: { list: async () => headers, stat: async () => ({ eventCount: 114, sizeBytes: 8900 }) }
  };
  const cache = new SessionProjectionCache(ctx, { writeEveryEvents: 200, writeIntervalMs: 5000 });
  new PersistedSessionDataService(ctx);
  const projections = new SessionProjectionRegistry(ctx);
  await projections.register(titleProjectionDefinition);
  await SessionQueryEngine.prototype[Service.init].call({ ctx });
  const list = new ApiSessionList(ctx, 50);
  for (let boot = 0; boot <= 2; boot++) {
    const backend = new JsonStorageBackend(join(home, "storages"));
    const facility = new DomainFacility({ storage: { backend: { get: () => backend } }, emit() {}, logger: ctx.logger }, { backend: "json" });
    try {
      cache.table = (await facility.open(projectionCacheDomainSpec)).table("sessions");
      if (boot === 0) {
        for (const [i, [id, titleSeq, metaSeq]] of cases.entries()) {
          await cache.write({ id, header: headers[i], inheritedEventCount: 0, readonlyView: () => ({ getStates: () => ({
            meta: { title: { stateVersion: 1, seq: titleSeq }, sessionListMetadata: { stateVersion: 1, seq: metaSeq } },
            states: { title: "Title " + id, sessionListMetadata: { blank: false, lastPromptAt: 700 } }
          }) }) });
        }
      } else {
        await mountPlugin(ctx).boot();
        for (const [i, [id, titleSeq, metaSeq]] of cases.entries()) {
          const header = headers[i];
          const row = list.summarizeCold({ header, formatStatus: "current" });
          assert.equal(row.projections?.values.title, "Title " + id);
          assert.equal(row.updatedAt, 700);
          assert.equal(row.projections.asOfSeq, metaSeq);
          assert.equal(projections.getProjectionsFromCache(header, ["title"]).asOfSeq, titleSeq);
        }
      }
    } finally {
      await facility.closeAll();
      await backend.close();
    }
  }
  assert.deepEqual(warnings, []);
});
