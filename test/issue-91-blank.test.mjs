import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { mountPlugin } from "./helpers/plugin-harness.mjs";
import { dshTestRuntime } from "./helpers/dsh-runtime.mjs";
import { logIdentity, physicalLog } from "../lib/compat/blank-log.js";
import { encodeProjectSegment, encodeFsSessionSegment } from "../lib/session-files.js";

async function fixture(t, ids = ["a", "b"]) {
  const home = await fs.mkdtemp(join(tmpdir(), "sm91-"));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const headers = ids.map(id => ({ version: 4, id, cwd: home, isSeeded: false, delegationDepth: 0, createdAt: 100 }));
  const file = id => join(home, "sessions", encodeProjectSegment(home), encodeFsSessionSegment(id), "session.v4.jsonl");
  const events = new Map();
  const write = async (id, type = "permission/preset") => {
    await fs.mkdir(dirname(file(id)), { recursive: true });
    const entry = { type, data: { preset: "default" }, seq: 0, time: 150 };
    events.set(id, [entry]);
    await fs.writeFile(file(id), [JSON.stringify({ type: "session", ...headers.find(h => h.id === id) }), JSON.stringify(entry), ""].join("\n"));
  };
  for (const id of ids) await write(id);
  const state = { workspaceIds: ["w"], pinnedSessionIds: [], archivedSessionIds: [] };
  const entity = { id: "w", title: "Work", path: home, record: { sessionIds: ids.slice() },
    async detachSession(id) { this.record.sessionIds = this.record.sessionIds.filter(s => s !== id); } };
  const registry = { headers: new Map(headers.map(h => [h.id, h])), list: () => [entity], requireState: () => state, enqueueOperation: op => op() };
  const writers = new Map(), active = new Set(), removed = [], deleted = [], cache = [], locks = new Set();
  const table = { get() {}, put() {}, delete(id) { cache.push(id); } };
  const backend = {
    list: async () => headers,
    tracker: { writers, claimWrite(id) { assert.ok(!writers.has(id)); writers.set(id, null); }, releaseClaim(id) { writers.delete(id); } },
    async acquireLease(id, cwd, dir) {
      assert.equal(dir, dirname(file(id)));
      locks.add(id); return { async release() { locks.delete(id); } };
    },
    async stat(id) {
      const path = file(id);
      const info = await fs.stat(path);
      return { header: headers.find(h => h.id === id), sizeBytes: info.size, formatStatus: "current",
        revision: String(info.mtimeMs), location: { kind: "jsonl", path } };
    }
  };
  const ctx = {
    get: key => ctx[key], dshHomePath: (...p) => join(home, ...p), workspaceRegistry: registry,
    sessions: { list: () => [], get: id => active.has(id) ? {} : undefined }, agents: { get() {} },
    sessionPersistence: backend, sessionProjectionCache: { requireTable: () => table, checkpointRowsFor: () => undefined },
    sessionQuery: { listSessions: async () => headers.map(header => ({ header, persisted: true, live: false })) },
    sessionProjections: { getProjectionsFromCache: () => ({ values: { sessionListMetadata: { blank: true } } }) },
    sessionData: { async open(id, { mode }) {
      assert.equal(mode, "read");
      return { header: headers.find(h => h.id === id), seq: 1, persistedEventCount: 1, inheritedEventCount: 0,
        getStates: keys => ({ states: { title: null, sessionListMetadata: { blank: true, lastPromptAt: null } },
          meta: Object.fromEntries(keys.map(k => [k, { registered: true, seq: 0 }])) }),
        readEvents: async () => events.get(id), async close() {} };
    } },
    logger: { info() {}, warn() {} }, waterfall: async () => ctx.activities ?? [],
    emit: (e,id) => { if (e === "api-session/removed") removed.push(id); },
    parallel: async (e,data) => { if (e === "session-manager/session-deleted") deleted.push(data.sessionId); }
  };
  const plugin = mountPlugin(ctx);
  const preview = (sessionIds = ids) => plugin.request("/blank-preview", { sessionIds });
  const clean = (previewToken, sessionIds = ids) => plugin.request("/blank-cleanup", { sessionIds, previewToken });
  return { ctx, headers, backend, home, entity, registry, state, active, writers, locks, cache, removed, deleted,
    events, file, write, plugin, preview, clean };
}

test("#91 inspection counts verified blank rows and accounts for every other id", async t => {
  const f = await fixture(t);
  const inspect = sessionIds => f.plugin.request("/session-inspect", { sessionIds });
  const initial = (await inspect(["a","b"])).data.result;
  assert.deepEqual(initial.blanks.map(b => b.id), ["a","b"]);
  assert.equal(initial.skipped, 0);
  f.active.add("a");
  for (const type of ["user/message", "assistant/message", "agent/inbox/spliced", "session/title", "custom/unknown"]) {
    await f.write("b", type);
    const result = (await inspect(["a","b","absent"])).data.result;
    assert.equal(result.skipped, 3);
    assert.equal(result.blanks.length, 0);
    assert.equal(result.skips.length, 3);
  }
});

test("#91 the previewed log identity includes the device reported by its open handle", async t => {
  const f = await fixture(t, ["a"]);
  const snapshot = await f.backend.stat("a");
  const log = await physicalLog({ homePath: f.ctx.dshHomePath }, snapshot, new AbortController().signal);
  const handle = await fs.open(f.file("a"), "r");
  try {
    const stat = await handle.stat({ bigint: true });
    assert.equal(log.identity, [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join("/"));
    const pathInfo = await fs.lstat(f.file("a"), { bigint: true });
    assert.equal(logIdentity(f.file("a"), pathInfo), log.identity);
    for (const key of ["dev", "ino", "size", "mtimeNs", "ctimeNs"]) {
      const changed = Object.assign(Object.create(pathInfo), { [key]: stat[key] + 1n });
      assert.throws(() => logIdentity(f.file("a"), changed, stat), { reason: "changed" }, key);
    }
  } finally { await handle.close(); }
});

test("#91 replacing a previewed log with an identical copy invalidates cleanup", async t => {
  const f = await fixture(t, ["a"]);
  const { previewToken } = (await f.preview()).data.result;
  assert.ok(previewToken);
  const path = f.file("a");
  const copy = join(f.home, "copy");
  await fs.copyFile(path, copy);
  await fs.rename(copy, path);
  const { items } = (await f.clean(previewToken)).data.result;
  assert.equal(items[0].status, "skipped");
  assert.equal(items[0].reason, "changed");
  assert.deepEqual(f.removed, []);
  await fs.stat(path);
});

test("#91 only previewed, unchanged cold logs are removed and reported once", async t => {
  const f = await fixture(t);
  const token = (await f.preview()).data.result.previewToken;
  assert.ok(token);
  assert.equal((await f.clean(token, ["b","a"])).status, 409);
  assert.equal((await f.plugin.request("/batch", { action: "delete", sessionIds: ["a","b"], previewToken: token })).status, 409);
  await f.write("a","user/message");
  const result = (await f.clean(token)).data.result;
  assert.deepEqual(result.items.map(i => i.status), ["skipped","success"]);
  assert.deepEqual(f.entity.record.sessionIds, ["a"]);
  assert.deepEqual([...f.registry.headers.keys()], ["a"]);
  for (const ids of [f.cache, f.removed, f.deleted]) assert.deepEqual(ids, ["b"]);
  await fs.stat(f.file("a"));
  await assert.rejects(fs.stat(f.file("b")), { code: "ENOENT" });
  assert.equal(f.writers.size + f.locks.size, 0);
  assert.equal((await f.clean(token)).status, 409);
});

test("#91 exclusions apply at confirmation, including concurrent edits, children and extra files", async t => {
  for (const scenario of ["writer","live","archive","pin","child","attachment","marked","moved","busy","pending","extra-event","lock","changed","torn"]) {
    const f = await fixture(t, ["a"]);
    const { previewToken } = (await f.preview()).data.result;
    assert.ok(previewToken);
    switch (scenario) {
      case "writer": f.writers.set("a", {}); break;
      case "live": f.active.add("a"); break;
      case "archive": f.state.archivedSessionIds.push("a"); break;
      case "pin": f.state.pinnedSessionIds.push("a"); break;
      case "child": f.headers.push({ ...f.headers[0], id: "child", parentSession: "a", origin: "subagent" }); break;
      case "attachment": await fs.writeFile(join(dirname(f.file("a")), "data.txt"), "keep"); break;
      case "marked": await f.plugin.request("/annotations", { sessionId:"a", patch:{note:"keep"} }); break;
      case "moved": f.entity.record.sessionIds = []; break;
      case "busy": f.ctx.activities = ["job"]; break;
      case "pending": f.registry.requireState = () => ({ ...f.state, pendingMutation: {} }); break;
      case "extra-event": f.events.get("a")[0].type = "user/message"; break;
      case "lock": f.backend.acquireLease = async () => { throw new Error("busy"); }; break;
      case "changed": await f.write("a", "model/selection"); break;
      case "torn": await fs.appendFile(f.file("a"), "{"); break;
    }
    const r = await f.clean(previewToken);
    assert.equal(r.data.result.items[0].status, "skipped", scenario);
    assert.equal(f.removed.length, 0);
    assert.equal(f.locks.size, 0);
    assert.equal(f.writers.size, scenario === "writer" ? 1 : 0);
    await fs.stat(f.file("a"));
  }
});

test("#91 rejects untrusted targets and wrong peer or token type", async t => {
  const f = await fixture(t);
  for (const sessionIds of [[], ["a","a"], [".."], Array.from({ length:21 },(_,i)=>String(i))]) {
    assert.equal((await f.preview(sessionIds)).status, 400);
  }
  assert.equal((await f.plugin.request("/blank-preview", { sessionIds:["a"], path:f.file("a") })).status, 400);
  const body = { sessionIds:["a"] };
  const request = (path, payload, kind, id) => f.plugin.openRequest(path,payload,"POST",undefined,{}, { principal:{kind}, id }).promise;
  assert.equal((await request("/blank-preview",body,"guest","p")).status,403);
  const { previewToken } = (await request("/blank-preview",body,"owner","p")).data.result;
  assert.equal((await request("/blank-cleanup",{...body,previewToken},"owner","q")).status,409);
  const ordinary = (await f.plugin.request("/delete-preview",body)).data.result;
  assert.equal((await f.clean(ordinary.previewToken,["a"])).status,409);
  await fs.stat(f.file("a"));
});

test("#91 ordinary deletion of a warned candidate clears only its matching workspace index", async t => {
  const f = await fixture(t, ["a","b","c"]);
  await f.write("a","user/message");
  const { registry, entity } = f;
  f.backend.locate = header => ({ kind: "jsonl", path: f.file(header.id) });
  registry.unarchiveSession = async () => {};
  registry.sessionPaths = new Map(f.headers.map(h => [h.id, h.cwd]));
  const detach = entity.detachSession.bind(entity);
  entity.detachSession = async id => {
    await detach(id);
    if (id === "b") {
      registry.headers.set(id, { ...registry.headers.get(id), createdAt: 200 });
      registry.sessionPaths.set(id, "newer");
    }
  };
  const result = await f.plugin.confirmedDelete("/batch", { action: "delete", sessionIds:["a","b"] });
  assert.equal(result.data.result.summary.success, 2, JSON.stringify(result.data));
  const snapshot = (await f.plugin.request("/workspaces",null,"GET")).data.result;
  assert.deepEqual(snapshot.sessionCreatedAt, { b:200, c:100 });
  assert.equal(registry.sessionPaths.has("a"), false);
  assert.equal(registry.sessionPaths.get("b"), "newer");
  await fs.stat(f.file("c"));
});

test("#91 expired previews, canceled or timed out confirmations cannot commit late", { timeout: 5000 }, async t => {
  const f = await fixture(t, ["a"]);
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
  const expired = (await f.preview()).data.result.previewToken;
  t.mock.timers.tick(121000);
  assert.equal((await f.clean(expired)).status, 409);
  for (const timeout of [true,false]) {
    const token = (await f.preview()).data.result.previewToken;
    const started = Promise.withResolvers(), proceed = Promise.withResolvers(), released = Promise.withResolvers();
    const acquire = f.backend.acquireLease;
    f.backend.acquireLease = async (...args) => {
      const lease = await acquire(...args);
      started.resolve();
      await proceed.promise;
      return { async release() { await lease.release(); released.resolve(); } };
    };
    const req = f.plugin.openRequest("/blank-cleanup", { sessionIds:["a"], previewToken: token });
    try {
      await Promise.race([started.promise,req.promise.then(() => assert.fail("ended before lease"))]);
      if (timeout) t.mock.timers.tick(61000);
      else req.disconnect();
      assert.equal((await req.promise).status, 504);
    } finally { proceed.resolve(); }
    await released.promise;
    await new Promise(resolve => setImmediate(resolve));
    f.backend.acquireLease = acquire;
    assert.equal(f.writers.size + f.locks.size, 0);
    assert.equal((await f.clean(token)).status, 409);
    assert.deepEqual(f.cache, []);
    await fs.stat(f.file("a"));
  }
});

test("#91 partial failures stay visible, and no marking or archive writes bypass the guards", async t => {
  const f = await fixture(t, ["a", "b"]);
  const token = (await f.preview()).data.result.previewToken;
  const archive = await f.plugin.request("/workspace-archive", { workspaceId: "w", sessionIds:["a","b"] });
  assert.equal(archive.status, 200, JSON.stringify(archive.data));
  const res = await f.clean(token);
  assert.deepEqual(res.data.result.items.map(row=>row.reason),["archived","archived"]);
  assert.deepEqual(f.removed, []);
  const g = await fixture(t, ["c"]);
  g.entity.detachSession = async () => { throw Error("storage unavailable"); };
  const done = await g.clean((await g.preview()).data.result.previewToken);
  assert.deepEqual(done.data.result.items, [{ id:"c",status:"success",warnings:["workspace"] }]);
  assert.deepEqual(g.removed, ["c"]);
  assert.equal(g.writers.size+g.locks.size,0);
});

test("#91 last guard rejects an attachment or a new live session even after acquiring the lease", async t => {
  for (const kind of ["attachment","session","replaced"]) {
    const f = await fixture(t, ["a"]);
    const token = (await f.preview()).data.result.previewToken;
    f.registry.enqueueOperation = async fn => {
      if (kind === "attachment") await fs.writeFile(join(dirname(f.file("a")), "extra"), "keep");
      if (kind === "session") f.active.add("a");
      if (kind === "replaced") await f.write("a","user/message");
      return fn();
    };
    const res = await f.clean(token);
    assert.equal(res.data.result.items[0].status,"skipped");
    await fs.stat(f.file("a"));
    assert.deepEqual(f.cache, []);
    assert.equal(f.writers.size + f.locks.size,0);
  }
});

test("#91 a delayed registry slot cannot delete after cancellation or retain metadata locks", { timeout: 5000 }, async t => {
  const f = await fixture(t, ["a"]);
  const { previewToken } = (await f.preview()).data.result;
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  let late;
  f.registry.enqueueOperation = fn => {
    entered.resolve();
    late = resume.promise.then(fn);
    return late;
  };
  const req = f.plugin.openRequest("/blank-cleanup", { sessionIds: ["a"], previewToken });
  try {
    await Promise.race([entered.promise, req.promise.then(() => assert.fail("missing registry check"))]);
    req.disconnect();
    await req.promise;
    // Wait for the same mutation queue to settle while the registry is still busy.
    const saved = await f.plugin.request("/annotations", { sessionId: "a", patch: { favorite: true } });
    assert.equal(saved.status, 200);
    assert.equal(f.locks.size + f.writers.size, 0);
  } finally { resume.resolve(); }
  await assert.rejects(late, { name: "AbortError" });
  await fs.stat(f.file("a"));
  assert.deepEqual(f.removed, []);
});

test("#91 truncated, duplicate-field or linked logs never qualify even with a blank host view", async t => {
  const f = await fixture(t, ["a"]);
  const path = f.file("a");
  const original = await fs.readFile(path, "utf8");
  const verify = async () => {
    const result = (await f.plugin.request("/session-inspect", { sessionIds: ["a"] })).data.result;
    assert.equal(result.blanks.length, 0);
    assert.equal(result.skipped, 1);
    assert.equal((await f.preview()).data.result.previewToken, undefined);
    await fs.stat(path);
  };
  await fs.appendFile(path, '{"type":"user/message"');
  await verify();
  await fs.writeFile(path, original.replace('"type":"permission/preset"', '"type":"user/message","type":"permission/preset"'));
  await verify();
  await fs.writeFile(path, original);
  await fs.link(path, join(f.home, "duplicate"));
  await verify();
});

const { version, skip, load } = dshTestRuntime();
for (const compression of ["none", "zstd"]) {
  test("#91 DSH " + version + " verifies metadata-only logs under lease and protects unstarted input (" + compression + ")", {
    skip, timeout: 15000
  }, async t => {
    const f = await fixture(t, []);
    const { Context } = await load("cordis");
    const { JsonlSessionPersistence } = await load("dsh-session-persistence-jsonl");
    const { PersistedSessionDataService } = await load("dsh-session-data-persisted");
    const { Session } = await load("dsh-session-store");
    const { SessionQueryEngine } = await load("dsh-session-query");
    const { sessionListMetadataDefinition } = await load("dsh-session-query","lib/types/list-metadata.js");
    const { titleProjectionDefinition } = await load("dsh-session-title");
    const storage = { root: join(f.home, "sessions"), compression };
    const backend = new JsonlSessionPersistence(new Context(), storage);
    const other = new JsonlSessionPersistence(new Context(), storage);
    const wired = new PersistedSessionDataService(new Context());
    await wired.register(sessionListMetadataDefinition);
    await wired.register(titleProjectionDefinition);
    const ctx = f.ctx;
    Object.assign(ctx, { sessionPersistence: backend, reflect: { provide(key, val) { ctx[key] = val; } },
      effect(fn) { fn(); return () => {}; }, inject(keys, fn) { fn(ctx); return { dispose() {} }; }, on() {} });
    const service = Object.assign(Object.create(PersistedSessionDataService.prototype), { ctx, states: wired.states });
    ctx.sessionData = service;
    ctx.sessionQuery = new SessionQueryEngine(ctx);
    const ids = ["blank", "owned", "queued"];
    for (const id of ids) {
      const data = await service.createData({ id, cwd: f.home, createdAt: 100, version: 4, isSeeded: false, delegationDepth: 0, agentPreset: "standard" }, {});
      try {
        const session = Session.fromData(data, { mode: "create" });
        session.append("agent-preset/selected", { agentPreset: "standard" });
        session.append("workspace-root/change", { cwd: f.home });
        if (id === "queued") session.append("user/message", {
          id: "u1", role: "user", source: { kind: "user" }, content: [{ type: "text", text: "keep" }]
        }, { surfaceOp: "append" });
        await data.flush();
      } finally { await data.close(); }
    }
    f.entity.record.sessionIds = ids.slice();
    const { data } = await f.plugin.request("/session-inspect", { sessionIds: ids });
    assert.deepEqual(data.result.blanks.map(row => row.id), ids.slice(0, 2));
    assert.equal(data.result.skipped, 1);
    const result = (await f.preview(ids)).data.result;
    assert.deepEqual(result.items.map(i => i.status), ["ready","ready","skipped"], JSON.stringify(result));
    const writer = await other.open("owned", "write");
    try {
      const done = (await f.clean(result.previewToken, ids.slice(0, 2))).data.result;
      assert.deepEqual(done.items.map(i => i.status), ["success","skipped"], JSON.stringify(done));
      assert.deepEqual(done.items[0].warnings, []);
    } finally { await writer.close(); }
    assert.equal(backend.tracker.writers.size, 0);
    assert.deepEqual(f.cache, ["blank"]);
    assert.deepEqual(f.entity.record.sessionIds, ["owned","queued"]);
    assert.deepEqual((await backend.list()).map(i => i.header.id).sort(), ["owned","queued"]);
    const view = await service.open("queued", { mode: "read" });
    try { assert.equal((await view.readEvents()).at(-1).type, "user/message"); }
    finally { await view.close(); }
  });
}
