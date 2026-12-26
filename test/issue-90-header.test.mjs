import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdCompressSync, constants } from "node:zlib";
import { mountPlugin } from "./helpers/plugin-harness.mjs";
import { encodeProjectSegment, readSessionHeader } from "../lib/session-files.js";
import { scanSessionHeaders } from "../lib/index.js";

const frame = value => zstdCompressSync(value, { params: { [constants.ZSTD_c_checksumFlag]: 1 } });
async function fixture(t) {
  const home = await fs.mkdtemp(join(tmpdir(), "sm90-"));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const header = { type: "session", version: 4, id: "child", cwd: home, createdAt: 100,
    parentSession: "parent", origin: "subagent", isSeeded: false, delegationDepth: 1 };
  const dir = join(home, "sessions", encodeProjectSegment(home), header.id);
  await fs.mkdir(dir, { recursive: true });
  const path = join(dir, "session.v4.jsonl.zstd");
  const entries = ["parent", "other"].map(id => ({ id, cwd: home, version: 4 }));
  const backend = { list: async () => entries };
  const services = { sessionPersistence: backend, dshHomePath: (...p) => join(home, ...p) };
  const plugin = mountPlugin({ get: k => services[k], sessions: { get() {}, list: () => [] },
    agents: { get() {} }, logger: { info() {}, warn() {} }, workspaceRegistry: { list: () => [] } });
  const preview = id => plugin.request("/delete-preview?sessionId=" + id, null, "GET");
  return { path, header, entries, preview, plugin, scan: () => scanSessionHeaders(backend, services.dshHomePath) };
}

test("#90 a checksummed complete orphan header missing LF establishes relationships only", async t => {
  const f = await fixture(t);
  for (const origin of ["subagent", "side"]) {
    const bytes = Buffer.concat([frame(JSON.stringify({ ...f.header, origin })), frame("\n")]);
    await fs.writeFile(f.path, bytes);
    await assert.rejects(readSessionHeader(f.path));
    assert.equal((await f.scan()).complete, false);
    const safe = await f.preview("other");
    assert.equal(safe.status, 200, safe.data.error);
    assert.equal(safe.data.result.subagentCount, 0);
    for (const id of ["parent", "child"]) {
      const blocked = await f.preview(id);
      assert.equal(blocked.data.scanIssues.count, 1);
      assert.equal(blocked.data.result?.previewToken, undefined);
    }
    assert.equal((await f.plugin.request("/delete-preview", { sessionIds: ["other", "parent"] })).status, 500);
    assert.deepEqual(await fs.readFile(f.path), bytes);
    await fs.writeFile(f.path, frame(JSON.stringify({ ...f.header, parentSession: "other" })));
    const result = await f.plugin.request("/delete", { sessionId: "other", previewToken: safe.data.result.previewToken });
    assert.equal(result.status, 500);
    await fs.stat(f.path);
  }
  f.entries.push({ ...f.header, id: "mid" });
  await fs.writeFile(f.path, frame(JSON.stringify({ ...f.header, parentSession: "mid" })));
  assert.equal((await f.preview("parent")).status, 500);
});

test("#90 incomplete or ambiguous evidence always blocks, each directory reported once", async t => {
  const f = await fixture(t);
  const line = JSON.stringify(f.header);
  const bad = frame(line);
  bad[bad.length - 1] ^= 1;
  for (const bytes of [bad, frame(line).subarray(0, -1), zstdCompressSync(line), frame(line.slice(0, -1)),
    frame(line + line), frame(line.replace('"id":', '"id":"extra","id":')),
    ...[{ id: "wrong" }, { version: 3 }, { cwd: "unknown" }, { origin: "bad" },
        { parentSession: "" }, { parentSession: "child" }].map(patch => frame(JSON.stringify({ ...f.header, ...patch })))]) {
    await fs.writeFile(f.path, bytes);
    const result = await f.preview("other");
    assert.equal(result.status, 500);
    assert.equal(result.data.scanIssues.count, 1);
    assert.equal(result.data.scanIssues.details.length, 1);
    assert.equal(result.data.result, undefined);
  }
});
