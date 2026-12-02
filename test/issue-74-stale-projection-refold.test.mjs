import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { encodeFsSessionSegment, encodeProjectSegment, readSessionLastEventSeq } from "../lib/session-files.js";
import { mountPlugin } from "./helpers/plugin-harness.mjs";

const frame = text => zstdCompressSync(Buffer.from(text, "utf8"));

async function createBootHarness(t, { config } = {}) {
  const home = await fs.mkdtemp(join(tmpdir(), "dsh-issue74-test-"));
  t.after(async () => {
    const rel = relative(resolve(tmpdir()), resolve(home));
    assert.ok(rel.startsWith("dsh-issue74-test-") && !rel.includes(sep));
    await fs.rm(home, { recursive: true, force: true });
  });

  const wsPath = join(home, "workspace");
  await fs.mkdir(wsPath);
  await fs.mkdir(join(home, "sessions"));

  const state = { archivedSessionIds: [], workspaces: [{ id: "ws1", sessionIds: [] }] };
  const entities = [{
    id: "ws1",
    title: "ws1",
    path: wsPath,
    get record() { return state.workspaces[0]; },
    get sessionIds() { return this.record.sessionIds; },
    async attachSession(id) { if (!this.sessionIds.includes(id)) this.record.sessionIds.push(id); },
    async detachSession(id) { this.record.sessionIds = this.sessionIds.filter(x => x !== id); }
  }];

  const registry = {
    list: () => entities,
    requireState: () => state,
    setState: async () => {},
    enqueueOperation: async op => op()
  };

  const infoLogs = [];
  const warnings = [];
  const coldSnapshotCalls = [];
  const openCalls = [];
  const snapshotById = new Map();
  const statById = new Map();
  const pathById = new Map();
  const eventsById = new Map();
  const headerById = new Map();

  const persistence = {
    list: async () => [...headerById.values()].map(header => ({ header, revision: "rev" })),
    stat: async id => statById.get(id),
    locate: header => ({ path: pathById.get(header.id) }),
    resolveLog: async id => pathById.get(id),
    open: async (id, access) => {
      openCalls.push({ id, access });
      const events = eventsById.get(id) ?? [];
      const header = headerById.get(id);
      return {
        id,
        header,
        inheritedEventCount: 0,
        async read(offset = 0) {
          return { eventState: "frozen", events: events.slice(offset) };
        },
        async close() {}
      };
    }
  };

  const projectionCache = {
    cachedSnapshot: header => snapshotById.get(header.id),
    coldSnapshot: async (meta, inheritedEventCount, events) => {
      coldSnapshotCalls.push({ id: meta.id, inheritedEventCount, events });
    }
  };

  async function stageZstd(id, eventCount, { filename = "session.v4.jsonl.zstd", framesPerBatch = 3 } = {}) {
    const dir = join(home, "sessions", encodeProjectSegment(wsPath), encodeFsSessionSegment(id));
    await fs.mkdir(dir, { recursive: true });
    const filePath = join(dir, filename);
    const header = { type: "session", version: 4, id, cwd: wsPath, createdAt: 1000, isSeeded: false, delegationDepth: 0 };
    const events = [];
    for (let i = 0; i < eventCount; i++) {
      events.push({ type: i % 2 === 0 ? "user/message" : "assistant/message", seq: i, data: { text: `msg-${i}` } });
    }
    if (filename.endsWith(".zstd")) {
      const chunks = [frame(JSON.stringify(header) + "\n")];
      for (let i = 0; i < events.length; i += framesPerBatch) {
        const batch = events.slice(i, i + framesPerBatch).map(e => JSON.stringify(e) + "\n").join("");
        chunks.push(frame(batch));
      }
      await fs.writeFile(filePath, Buffer.concat(chunks));
    } else {
      const text = [JSON.stringify(header), ...events.map(e => JSON.stringify(e))].join("\n") + "\n";
      await fs.writeFile(filePath, text, "utf8");
    }
    state.workspaces[0].sessionIds.push(id);
    pathById.set(id, filePath);
    eventsById.set(id, events);
    headerById.set(id, header);
    return { header, events, filePath };
  }

  const services = {
    workspaceRegistry: registry,
    sessionPersistence: persistence,
    dshHomePath: segment => join(home, segment),
    sessionProjectionCache: projectionCache
  };

  function mount(overrideConfig = config) {
    return mountPlugin({
      config: overrideConfig,
      workspaceRegistry: registry,
      sessions: { get: () => undefined, flush: async () => {} },
      agents: { get: () => undefined },
      get: name => services[name],
      logger: {
        info: msg => infoLogs.push(msg),
        warn: msg => warnings.push(msg),
        error: msg => warnings.push(msg)
      }
    });
  }

  return { home, stageZstd, snapshotById, statById, infoLogs, warnings, coldSnapshotCalls, openCalls, mount };
}

test("issue #74: stale blank=true record frozen at seq=3 (8.9 MB artifact) is detected and refolded on boot", async t => {
  const h = await createBootHarness(t);
  const { header } = await h.stageZstd("s-frozen-blank", 12);
  h.snapshotById.set(header.id, {
    asOfSeq: 3,
    values: { title: null, sessionListMetadata: { blank: true, lastPromptAt: null } }
  });
  // Keep location.path unset to verify fallback to resolveLog + tail probe
  h.statById.set(header.id, { header, revision: "rev-1", sizeBytes: 8_943_005 }); // 8.9 MB (< 32 MB default cap)

  await h.mount().boot();

  assert.equal(h.coldSnapshotCalls.length, 1);
  assert.equal(h.coldSnapshotCalls[0].id, header.id);
  assert.equal(h.coldSnapshotCalls[0].events.length, 12);
  assert.ok(
    h.infoLogs.some(log => log.includes("detected stale projection cache") && log.includes("recordSeq=3 < logSeq=11") && log.includes("8943005")),
    "must log stale detection with recordSeq, logSeq, and size"
  );
});

test("issue #74: stale non-blank record in plain JSONL is detected via tail seq probe and refolded", async t => {
  const h = await createBootHarness(t);
  const { header } = await h.stageZstd("s-stale-jsonl", 8, { filename: "session.jsonl" });
  h.snapshotById.set(header.id, {
    asOfSeq: 2,
    values: { title: "Initial title", sessionListMetadata: { blank: false } }
  });

  await h.mount().boot();

  assert.equal(h.coldSnapshotCalls.length, 1);
  assert.equal(h.coldSnapshotCalls[0].id, header.id);
  assert.equal(h.coldSnapshotCalls[0].events.length, 8);
});

test("issue #74: up-to-date cachedSnapshot skips refold without calling persistence.open", async t => {
  const h = await createBootHarness(t);
  const { header } = await h.stageZstd("s-current", 6);
  h.snapshotById.set(header.id, {
    asOfSeq: 5,
    values: { title: "Current", sessionListMetadata: { blank: false } }
  });

  await h.mount().boot();

  assert.equal(h.openCalls.length, 0, "must NOT call persistence.open for up-to-date cache");
  assert.equal(h.coldSnapshotCalls.length, 0);
  assert.ok(h.infoLogs.some(log => log.includes("upToDateSkipped=1")));
});

test("issue #74: stat.eventCount fast path detects lag and skips current records", async t => {
  const h = await createBootHarness(t);
  const sLag = await h.stageZstd("s-ev-lag", 10);
  const sOk = await h.stageZstd("s-ev-ok", 10);
  h.snapshotById.set(sLag.header.id, { asOfSeq: 4, values: { sessionListMetadata: { blank: false } } });
  h.snapshotById.set(sOk.header.id, { asOfSeq: 9, values: { sessionListMetadata: { blank: false } } });
  h.statById.set(sLag.header.id, { header: sLag.header, revision: "r1", eventCount: 10, sizeBytes: 1024 });
  h.statById.set(sOk.header.id, { header: sOk.header, revision: "r2", eventCount: 10, sizeBytes: 1024 });

  await h.mount().boot();

  assert.deepEqual(h.coldSnapshotCalls.map(c => c.id), ["s-ev-lag"]);
  assert.deepEqual(h.openCalls.map(c => c.id), ["s-ev-lag"]);
});

test("issue #74: maxSingleArtifactBytes config and env override cap behavior and log skip numbers", async t => {
  const h = await createBootHarness(t, { config: { maxSingleArtifactBytes: 5 * 1024 * 1024 } });
  const { header } = await h.stageZstd("s-capped", 10);
  h.snapshotById.set(header.id, {
    asOfSeq: 3,
    values: { title: null, sessionListMetadata: { blank: true } }
  });
  h.statById.set(header.id, { header, revision: "r", sizeBytes: 8_943_005 });

  await h.mount().boot();

  assert.equal(h.coldSnapshotCalls.length, 0);
  assert.ok(
    h.infoLogs.some(log =>
      log.includes("skipping boot cache refold for large artifact")
      && log.includes("8943005 bytes > limit 5242880 bytes")
      && log.includes("recordSeq=3")
      && log.includes("logSeq=9")
    ),
    "skip log must report size, limit, recordSeq, and logSeq"
  );

  // Env var override when config omits the key
  const prevEnv = process.env.DSH_SESSION_MANAGER_MAX_REFOLD_BYTES;
  process.env.DSH_SESSION_MANAGER_MAX_REFOLD_BYTES = String(10 * 1024 * 1024);
  t.after(() => {
    if (prevEnv === undefined) delete process.env.DSH_SESSION_MANAGER_MAX_REFOLD_BYTES;
    else process.env.DSH_SESSION_MANAGER_MAX_REFOLD_BYTES = prevEnv;
  });
  h.infoLogs.length = 0;
  await h.mount({}).boot();
  assert.equal(h.coldSnapshotCalls.length, 1, "env override 10MB must allow 8.9MB session refold");
});

test("readSessionLastEventSeq: handles header-only, torn trailing frame, packed rows, and rejects symlinks", async t => {
  const dir = await fs.mkdtemp(join(tmpdir(), "dsh-tail-seq-"));
  t.after(async () => { await fs.rm(dir, { recursive: true, force: true }); });

  const headerOnlyPath = join(dir, "header-only.jsonl.zstd");
  const hdr = JSON.stringify({ type: "session", version: 4, id: "s0", createdAt: 1, isSeeded: false, delegationDepth: 0 }) + "\n";
  await fs.writeFile(headerOnlyPath, frame(hdr));
  assert.equal(await readSessionLastEventSeq(headerOnlyPath), -1);

  const tornZstdPath = join(dir, "torn.jsonl.zstd");
  await fs.writeFile(tornZstdPath, Buffer.concat([
    frame(hdr),
    frame(JSON.stringify({ type: "user/message", seq: 0 }) + "\n" + JSON.stringify({ type: "assistant/message", seq: 1 }) + "\n"),
    Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x00, 0x10]) // torn final frame
  ]));
  assert.equal(await readSessionLastEventSeq(tornZstdPath), 1);

  const packedPath = join(dir, "packed.jsonl");
  await fs.writeFile(packedPath, hdr + JSON.stringify({ type: "packed/chunk", payload: "no-seq" }) + "\n", "utf8");
  assert.equal(await readSessionLastEventSeq(packedPath), undefined);

  const linkPath = join(dir, "link.jsonl");
  try {
    await fs.symlink(packedPath, linkPath);
    await assert.rejects(() => readSessionLastEventSeq(linkPath), /不能是符号链接/);
  } catch (err) {
    if (err?.code !== "EPERM" && err?.code !== "EACCES") throw err;
  }
});
