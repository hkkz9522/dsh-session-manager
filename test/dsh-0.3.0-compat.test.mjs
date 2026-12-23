/**
 * Regression & compatibility coverage for v0.8.0:
 *   1. DSH v0.3.0-rc.1 adaptations:
 *      - origin: "side" isolation + parent cascade vs. origin: "rewind" preservation
 *      - SessionProjectionCache 0.3.0-rc.1 write / table.delete / getProjectionsFromCache (no coldSnapshot/cachedSnapshot)
 *      - Experimental SQLite session persistence (.segments scan skip + fail-closed delete/migrate)
 *      - Client: useSessionStatus, useTheme, uiWorkspace.openSession onMove/onMigrate, [data-slot="sidebar.footer.action"] CSS, /client primitives subpath, icon.svg manifest
 *   2. v0.8.0 UI & visual aesthetics polish:
 *      - Search icon & clear button, segmented archive filter, SVG filter/note/close icons, empty state reset button,
 *        pure-CSS settings checkbox switch, sm-settingsVersionBox, unified dialog radii/shadows.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import { readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { dirname, join, relative, resolve, sep } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { encodeFsSessionSegment, encodeProjectSegment } from "../lib/session-files.js";
import { mountPlugin } from "./helpers/plugin-harness.mjs";
import { mountClient, nodes, text } from "./helpers/client-harness.mjs";

const CLIENT_SRC = readFileSync(new URL("../lib/client.js", import.meta.url), "utf8");
const CSS_START = CLIENT_SRC.indexOf("const css = [");
const CLIENT_CSS = eval("[" + CLIENT_SRC.slice(CSS_START + "const css = [".length, CLIENT_SRC.indexOf('].join("");', CSS_START)) + "]").join("");
const frame = (s) => zstdCompressSync(Buffer.from(s));

async function createHostFixture(t, options = {}) {
  const home = await fs.mkdtemp(join(tmpdir(), "dsh-v030-test-"));
  t.after(async () => {
    const rel = relative(resolve(tmpdir()), resolve(home));
    assert.ok(rel.startsWith("dsh-v030-test-") && !rel.includes(sep));
    await fs.rm(home, { recursive: true, force: true });
  });

  await fs.mkdir(join(home, "sessions"), { recursive: true });
  const ws1Path = join(home, "ws1");
  const ws2Path = join(home, "ws2");
  await fs.mkdir(ws1Path, { recursive: true });
  await fs.mkdir(ws2Path, { recursive: true });

  let state = {
    archivedSessionIds: [],
    workspaces: [
      { id: "ws1", sessionIds: [] },
      { id: "ws2", sessionIds: [] },
    ],
  };

  const makeEntity = (id, title, path) => ({
    id,
    title,
    path,
    get record() { return state.workspaces.find((w) => w.id === id); },
    get sessionIds() { return this.record.sessionIds; },
    async attachSession(sid) {
      if (!this.sessionIds.includes(sid)) this.record.sessionIds.push(sid);
    },
    async detachSession(sid) {
      this.record.sessionIds = this.sessionIds.filter((x) => x !== sid);
    },
  });

  const entities = [
    makeEntity("ws1", "Workspace 1", ws1Path),
    makeEntity("ws2", "Workspace 2", ws2Path),
  ];

  const registry = {
    list: () => entities,
    requireState: () => state,
    setState: async (next) => { state = next; },
    enqueueOperation: async (op) => op(),
    headers: new Map(),
    sessionPaths: new Map(),
    invalidSessionPaths: new Map(),
  };

  const liveSessions = new Map();
  const liveAgents = new Map();
  const headersList = [];

  const artifactPath = (header, filename = "session.v4.jsonl.zstd") =>
    join(home, "sessions", encodeProjectSegment(header.cwd), encodeFsSessionSegment(header.id), filename);

  const liveWriters = new Map();
  const persistence = {
    list: async () => [...headersList],
    tracker: { writers: liveWriters },
    ...(options.omitLocate ? {} : {
      locate: (header) => {
        const h = header?.cwd ? header : headersList.find((item) => item.id === header?.id);
        return h?.cwd ? { path: artifactPath(h) } : undefined;
      },
    }),
    ...(typeof options.stat === "function" ? { stat: options.stat } : {}),
  };

  const services = {
    workspaceRegistry: registry,
    sessionPersistence: persistence,
    dshHomePath: (seg) => join(home, seg),
    agentPresets: { list: async () => [{ id: "p1" }, { id: "p2" }] },
    ...(options.services || {}),
  };

  const ctx = {
    workspaceRegistry: registry,
    sessions: {
      get: (id) => liveSessions.get(id),
      list: () => [...liveSessions.values()],
      flush: async () => {},
    },
    agents: { get: (id) => liveAgents.get(id) },
    waterfall: async (_name, _payload, fallback) => (typeof fallback === "function" ? fallback() : []),
    parallel: async () => [],
    workspaces: {
      archiveSession: async (sid) => {
        state = { ...state, archivedSessionIds: Array.from(new Set([...state.archivedSessionIds, sid])) };
      },
    },
    get: (name) => services[name],
    emit: () => {},
    logger: { info() {}, warn() {}, error() {} },
    on: () => () => {},
  };

  const plugin = mountPlugin(ctx);

  async function stage({ id, cwd = ws1Path, filename = "session.v4.jsonl.zstd", events = [], header: overrides = {}, registerInList = true } = {}) {
    const header = { id, cwd, version: 4, isSeeded: false, agentPreset: "p1", origin: "user", blank: false, ...overrides };
    const path = artifactPath(header, filename);
    await fs.mkdir(dirname(path), { recursive: true });
    const chunks = [frame(JSON.stringify(header) + "\n")];
    for (const ev of events) chunks.push(frame(JSON.stringify(ev) + "\n"));
    await fs.writeFile(path, Buffer.concat(chunks));
    if (registerInList) headersList.push(header);
    return { header, path };
  }

  return { home, ws1Path, ws2Path, entities, registry, persistence, liveWriters, liveSessions, liveAgents, ctx, services, headersList, plugin, stage, exists: async (p) => { try { await fs.access(p); return true; } catch { return false; } } };
}

// Optional, isolated integration with the official runtime. This needs more
// packages than the cache test, so its module root is independently opt-in.
for (const compression of ["none", "zstd"]) {
  test("DSH 0.3.0-rc.4 live writer, fork and reopen after move (" + compression + ")", {
    skip: !process.env.DSH_MOVE_MODULE_ROOT, timeout: 15_000
  }, async t => {
    const load = async name => {
      const root = join(process.env.DSH_MOVE_MODULE_ROOT, "@deepseek-ai", name);
      const pkg = JSON.parse(await fs.readFile(join(root, "package.json"), "utf8"));
      if (name !== "cordis") assert.equal(pkg.version, "0.3.0-rc.4", name);
      return import(pathToFileURL(join(root, "lib/index.js")).href);
    };
    const { Context } = await load("cordis");
    const { Session } = await load("dsh-session-store");
    const { PersistedSessionDataService } = await load("dsh-session-data-persisted");
    const { JsonlSessionPersistence } = await load("dsh-session-persistence-jsonl");
    const f = await createHostFixture(t);
    const persistence = new JsonlSessionPersistence(new Context(), { root: join(f.home, "sessions"), compression });
    f.services.sessionPersistence = persistence;
    const service = Object.assign(Object.create(PersistedSessionDataService.prototype), { ctx: f.ctx });
    const id = "real-move";
    const data = await service.createData({
      id, cwd: f.ws1Path, version: 4, createdAt: 1, isSeeded: false, delegationDepth: 0, agentPreset: "standard"
    }, {});
    try {
      const session = Session.fromData(data, { mode: "create" });
      session.append("agent-preset/selected", { agentPreset: "standard" });
      await data.flush();
      const writer = persistence.tracker.writers.get(id);
      const view = session.readonlyView();
      f.liveSessions.set(id, session);
      f.ctx.sessions.flush = () => data.flush();
      await f.entities[0].attachSession(id);
      const moved = await f.plugin.request("/move", { sessionId: id, targetWorkspaceId: "ws2" });
      assert.equal(moved.status, 200, moved.data.error);
      assert.equal(moved.data.result.moved, true);
      await data.flush();
      assert.equal(persistence.tracker.writers.get(id), writer);
      for (const owner of [writer, session, view, session.readonlyView()]) {
        assert.equal(owner.header.cwd, f.ws2Path);
        assert.equal(Object.hasOwn(owner.header, "type"), false);
      }
      for (const origin of ["ordinary", "side"]) {
        const meta = origin === "side" ? { origin, parentSession: id } : {};
        const child = await view.fork("child-" + origin, { at: 0, meta });
        try { assert.equal(child.header.cwd, f.ws2Path); }
        finally { await child.close(); }
      }
      // Keep the Agent boundary simulated. The log, flush and reopen are real.
      let composed = "standard";
      const agent = { ctx: {}, status: "running", runMaintenance: fn => fn() };
      f.liveAgents.set(id, agent);
      f.services.agentPresets = {
        list: async () => [{ id: "standard" }, { id: "chat" }],
        composedPreset: () => composed,
        recompose: async (ctx, next) => { assert.equal(ctx, agent.ctx); composed = next; }
      };
      const select = toPreset => f.plugin.request("/preset-migrate", { sessionId: id, toPreset });
      assert.equal((await select("chat")).status, 409);
      assert.equal(composed, "standard");
      agent.status = "idle";
      for (const next of ["chat", "standard"]) {
        const response = await select(next);
        assert.equal(response.status, 200, response.data.error);
        assert.equal(response.data.result.recomposed, true);
        assert.equal(composed, next);
      }
    } finally { await data.close(); }

    const reader = await persistence.open(id, "read");
    try {
      const { events } = await reader.read();
      assert.equal(reader.header.cwd, f.ws2Path);
      assert.deepEqual(events.map(event => event.seq), [0, 1, 2, 3]);
      assert.equal(events[1].type, "working-directory/change");
      assert.equal(events[1].data.cwd, f.ws2Path);
      assert.equal(events[2].data.agentPreset, "chat");
      assert.equal(events[3].data.agentPreset, "standard");
    } finally { await reader.close(); }
  });
}

async function liveForkFixture(t) {
  const f = await createHostFixture(t);
  const id = "parent";
  const file = await f.stage({ id, header: { type: "session", createdAt: 123, delegationDepth: 0 } });
  const { type, ...logical } = file.header;
  const header = Object.freeze(logical);
  const data = { header };
  const view = {
    get header() { return data.header; },
    fork(origin) { return { cwd: data.header.cwd, origin }; }
  };
  const session = { id, data, header, seq: 1, readonlyView: () => view, append() { this.seq++; } };
  const writer = { id, header, access: "write" };
  f.liveWriters.set(id, writer);
  f.liveSessions.set(id, session);
  await f.entities[0].attachSession(id);
  const move = (targetWorkspaceId = "ws2") => f.plugin.request("/move", { sessionId: id, targetWorkspaceId });
  return { ...f, move, file, id, session, writer, view, header, data };
}

test("live moves update existing SessionData views and future normal and side forks without leaking physical fields", async t => {
  const f = await liveForkFixture(t);
  const before = f.view.fork();
  for (const [id, cwd] of [["ws2", f.ws2Path], ["ws1", f.ws1Path]]) {
    const response = await f.move(id);
    assert.equal(response.status, 200, response.data.error);
    for (const owner of [f.session, f.data, f.writer, f.view, f.session.readonlyView()]) {
      assert.deepEqual(owner.header, { ...f.header, cwd });
      assert.ok(Object.isFrozen(owner.header));
    }
    assert.equal(f.view.fork().cwd, cwd);
    assert.equal(f.view.fork("side").cwd, cwd);
    assert.equal(before.cwd, f.ws1Path);
    assert.equal(f.liveWriters.get(f.id), f.writer);
    f.headersList[0] = f.session.header;
  }
});

for (const scenario of ["frozen", "unreachable", "different-session", "stale-view", "other-lifecycle", "writer-replaced", "new-event", "attach-failed"]) {
  test("live move protects original file and bindings on " + scenario, async t => {
    const f = await liveForkFixture(t);
    const bytes = await fs.readFile(f.file.path);
    if (scenario === "frozen") Object.freeze(f.data);
    if (scenario === "unreachable") delete f.session.data;
    if (scenario === "different-session") f.data.header = { ...f.header, id: "other" };
    if (scenario === "other-lifecycle") {
      const changed = { ...f.header, createdAt: 456 };
      f.data.header = changed;
      f.session.header = changed;
      f.writer.header = changed;
      f.header = changed;
    }
    if (scenario === "stale-view") f.session.readonlyView = () => ({ header: f.header });
    if (scenario === "writer-replaced") f.ctx.sessions.flush = async () => f.liveWriters.set(f.id, { ...f.writer });
    if (scenario === "new-event") f.ctx.sessions.flush = async () => f.session.append();
    if (scenario === "attach-failed") f.entities[1].attachSession = async () => {
      assert.equal(f.view.header.cwd, f.ws2Path);
      throw new Error("attach failure");
    };
    const original = f.data.header;
    const res = await f.move();
    if (scenario === "attach-failed") assert.match(res.data.error, /attach failure/);
    else {
      assert.equal(res.status, 409, JSON.stringify(res.data));
      assert.equal(res.data.code, "working-directory-sync-unsafe");
    }
    assert.equal(f.data.header, original);
    assert.equal(f.session.header, f.header);
    assert.equal(f.writer.header, f.header);
    assert.deepEqual(await fs.readFile(f.file.path), bytes);
    assert.deepEqual(f.entities.map(ws => ws.sessionIds), [[f.id], []]);
    const target = f.persistence.locate({ ...f.header, cwd: f.ws2Path }).path;
    assert.equal(await f.exists(target), false);
    if (scenario === "other-lifecycle") assert.equal(await f.exists(dirname(target)), false, "reject before publication");
  });
}

test("host origin 'side' vs 'rewind': side hidden/non-movable/cascade-deleted, rewind preserved as ordinary session", async (t) => {
  const f = await createHostFixture(t);
  const parent = await f.stage({ id: "parent-1" });
  const sideChild = await f.stage({ id: "side-1", header: { origin: "side", parentSession: "parent-1" } });
  const sideNestedSubagent = await f.stage({ id: "sub-under-side", header: { origin: "subagent", parentSession: "side-1" } });
  const rewindSession = await f.stage({ id: "rewind-1", header: { origin: "rewind", parentSession: "parent-1" } });

  // 1. Boot workspace attach attaches parent & rewind, skips side
  await f.plugin.boot();
  assert.ok(f.entities[0].sessionIds.includes("parent-1"), "parent session attaches");
  assert.ok(f.entities[0].sessionIds.includes("rewind-1"), "rewind session attaches as ordinary session");
  assert.ok(!f.entities[0].sessionIds.includes("side-1"), "side session must not attach to workspace");
  assert.ok(!f.entities[0].sessionIds.includes("sub-under-side"), "subagent must not attach");

  // 2. /preset-scan excludes side but includes rewind
  const scanRes = await f.plugin.request("/preset-scan", null, "GET");
  assert.equal(scanRes.status, 200);
  const scannedIds = scanRes.data.result.rows.map((r) => r.sessionId);
  assert.ok(scannedIds.includes("parent-1"));
  assert.ok(scannedIds.includes("rewind-1"));
  assert.ok(!scannedIds.includes("side-1"), "preset-scan must omit side sessions");

  // 3. /move rejects side (side-unsupported), succeeds for rewind
  const moveSide = await f.plugin.request("/move", { sessionId: "side-1", targetWorkspaceId: "ws2" });
  assert.equal(moveSide.status, 500);
  assert.equal(moveSide.data.code, "side-unsupported");
  assert.equal(await f.exists(sideChild.path), true);

  const moveRewind = await f.plugin.request("/move", { sessionId: "rewind-1", targetWorkspaceId: "ws2" });
  assert.equal(moveRewind.status, 200);
  assert.equal(moveRewind.data.result.moved, true);
  assert.ok(f.entities[1].sessionIds.includes("rewind-1"), "rewind moved cleanly to ws2");

  // 4. Non-delete /batch skips side (side-skip) while keeping valid targets
  const batchFav = await f.plugin.request("/batch", { action: "favorite", sessionIds: ["side-1", "rewind-1"] });
  assert.equal(batchFav.status, 200);
  const sideBatchItem = batchFav.data.result.items.find((i) => i.sessionId === "side-1");
  const rewindBatchItem = batchFav.data.result.items.find((i) => i.sessionId === "rewind-1");
  assert.equal(sideBatchItem.status, "skipped");
  assert.equal(sideBatchItem.reason, "side-skip");
  assert.equal(rewindBatchItem.status, "success");

  // 5. Parent /delete-preview and /delete cascade to descendant side & subagent, NEVER rewind
  const preview = await f.plugin.request("/delete-preview?sessionId=parent-1", null, "GET");
  assert.equal(preview.status, 200);
  assert.equal(preview.data.result.subagentCount, 2, "side + nested subagent both counted for cascade");
  assert.deepEqual(new Set(preview.data.result.subagents.map((s) => s.id)), new Set(["side-1", "sub-under-side"]));

  const delRes = await f.plugin.confirmedDelete("/delete", { sessionId: "parent-1" });
  assert.equal(delRes.status, 200);
  assert.equal(await f.exists(parent.path), false);
  assert.equal(await f.exists(sideChild.path), false, "descendant side session removed with parent");
  assert.equal(await f.exists(sideNestedSubagent.path), false, "nested descendant removed");
  assert.ok(f.entities[1].sessionIds.includes("rewind-1"), "rewind session must NOT be deleted with source");
});

test("#87 DSH 0.3 without coldSnapshot preserves boot checkpoints and still synchronizes explicit moves", async (t) => {
  const writeCalls = [];
  const tableData = new Map();
  const deletedKeys = [];

  const projectionCache = {
    async write(session) { writeCalls.push(session.id); },
    requireTable() {
      return {
        get: (id) => tableData.get(id),
        async delete(id) { deletedKeys.push(id); tableData.delete(id); },
      };
    },
  };
  const sessionProjections = {
    getProjectionsFromCache(header) {
      return tableData.get(header.id);
    },
  };

  const f = await createHostFixture(t, {
    services: { sessionProjectionCache: projectionCache, sessionProjections },
  });

  // 1. Stale & fresh cold cache records for boot sweep
  const stale = await f.stage({
    id: "stale-cold",
    events: [{ seq: 0, type: "session/title" }, { seq: 1, type: "turn/start" }, { seq: 2, type: "turn/end" }],
  });
  const fresh = await f.stage({
    id: "fresh-cold",
    events: [{ seq: 0, type: "session/title" }, { seq: 1, type: "turn/start" }],
  });
  tableData.set("stale-cold", { asOfSeq: 0, values: { title: "Still useful" } });
  tableData.set("fresh-cold", { asOfSeq: 1, values: {} });
  await f.stage({ id: "unknown", events: [{ type: "packed", data: "x".repeat(3000) }] });
  tableData.set("unknown", { values: { sessionListMetadata: { blank: true } } });
  let probes = 0;
  f.persistence.stat = async id => {
    probes++;
    if (id === "stale-cold") tableData.set(id, { asOfSeq: 2, values: { title: "Concurrent write" } });
    return id === "unknown" ? { sizeBytes: 3000 } : undefined;
  };

  // 2. Cold session to move after boot
  const coldMove = await f.stage({ id: "cold-move" });
  tableData.set("cold-move", { asOfSeq: 0, values: {} });

  // 3. Live session to move (workingDirectory "not-needed", should still call cache.write ONCE)
  const liveHeader = { id: "live-move", cwd: f.ws1Path, version: 4, isSeeded: false, agentPreset: "p1", origin: "user", blank: false };
  await f.stage({ id: "live-move", header: liveHeader });
  f.liveSessions.set("live-move", { id: "live-move", header: liveHeader, events: [], append() {} });
  f.liveWriters.set("live-move", { header: liveHeader });

  await f.plugin.boot();
  assert.deepEqual(deletedKeys, [], "boot must never delete the cold list's only title source");
  assert.equal(probes, 0, "no unnecessary log probing or races with concurrent checkpoints");
  assert.equal(tableData.get("stale-cold").values.title, "Still useful");
  assert.equal(tableData.get("unknown").values.sessionListMetadata.blank, true);
  assert.ok(tableData.has("fresh-cold"));
  assert.ok(f.entities[0].sessionIds.includes("stale-cold"), "workspace repair still runs");

  // Cold move invalidates stale cache entry via table.delete
  deletedKeys.length = 0;
  const coldMoveRes = await f.plugin.request("/move", { sessionId: "cold-move", targetWorkspaceId: "ws2" });
  assert.equal(coldMoveRes.status, 200);
  assert.equal(coldMoveRes.data.result.moved, true);
  assert.deepEqual(deletedKeys, ["cold-move"], "cold move on 0.3.0-rc.1 deletes old projection cache entry");
  assert.equal(await f.exists(coldMove.path), false);

  // Live move syncs via cache.write(liveSession) exactly once
  writeCalls.length = 0;
  const liveMoveRes = await f.plugin.request("/move", { sessionId: "live-move", targetWorkspaceId: "ws2" });
  assert.equal(liveMoveRes.status, 200);
  assert.equal(liveMoveRes.data.result.moved, true);
  assert.deepEqual(writeCalls, ["live-move"], "live move on 0.3.0-rc.1 writes live projection cache once");
});

test("host SQLite persistence guards: skips .segments during scan and fails closed on SQLite delete/migrate", async (t) => {
  const sqliteStatMap = new Map([["sqlite-s1", { id: "sqlite-s1", sizeBytes: 1200 }]]);
  const f = await createHostFixture(t, {
    omitLocate: true,
    stat: async (id) => sqliteStatMap.get(id),
  });
  f.headersList.push({ id: "sqlite-s1", cwd: f.ws1Path, version: 4, origin: "user", blank: false });
  await f.entities[0].attachSession("sqlite-s1");

  // Stage experimental SQLite .segments directory (contains .sqlite and helper files, NOT session dirs)
  const segmentsDir = join(f.home, "sessions", ".segments");
  await fs.mkdir(segmentsDir, { recursive: true });
  await fs.writeFile(join(segmentsDir, "sessions.sqlite"), "SQLite format 3\0");

  // 1. delete-preview must not treat .segments as a broken session directory
  const preview = await f.plugin.request("/delete-preview?sessionId=sqlite-s1", null, "GET");
  assert.equal(preview.status, 200, ".segments must be ignored during header scan");

  // 2. delete fails closed BEFORE detaching workspace membership
  const delRes = await f.plugin.confirmedDelete("/delete", { sessionId: "sqlite-s1" });
  assert.equal(delRes.status, 500);
  assert.equal(delRes.data.code, "sqlite-delete-unsupported");
  assert.ok(f.entities[0].sessionIds.includes("sqlite-s1"), "fail-closed SQLite guard must not detach workspace membership");

  // 3. cold preset-migrate fails closed with sqlite-migrate-unsupported
  const migRes = await f.plugin.request("/preset-migrate", { sessionId: "sqlite-s1", toPreset: "p2" });
  assert.equal(migRes.status, 500);
  assert.equal(migRes.data.code, "sqlite-migrate-unsupported");
});

test("client DSH 0.3.0-rc.1 adaptations: side hidden, rewind kept, useSessionStatus badges, useTheme, openSession onMove/onMigrate, icon.svg", async (t) => {
  const scheduledTimers = [];
  const app = mountClient({
    language: "zh",
    current: "u1",
    setTimeout: (fn, ms) => {
      scheduledTimers.push({ fn, ms });
      return scheduledTimers.length;
    },
    clearTimeout: () => {},
    customFetch: async (rawUrl) => {
      if (rawUrl === "/session-manager/api/move") {
        return { ok: true, status: 200, json: async () => ({ ok: true, result: { moved: true } }) };
      }
      return undefined;
    },
    sessions: [
      { id: "u1", displayTitle: "主对话", updatedAt: 400 },
      { id: "side-1", displayTitle: "Side Note", origin: "side", parentSession: "u1", updatedAt: 900 },
      { id: "rewind-1", displayTitle: "撤回重开", origin: "rewind", parentSession: "u1", updatedAt: 300 },
      { id: "u2", displayTitle: "运行等待中", updatedAt: 200 },
      { id: "u3", displayTitle: "失败未读", updatedAt: 100 },
    ],
    workspaces: [{ id: "ws1", title: "WS1", path: "/ws1", sessionIds: ["u1", "rewind-1", "u2", "u3"] }],
  });
  t.after(() => app.dispose());
  await app.flush();

  // 1. origin: "side" is filtered out, while origin: "rewind" stays visible
  assert.deepEqual(app.rowIds(), ["u1", "rewind-1", "u2", "u3"]);
  assert.equal(app.rowIds().includes("side-1"), false);

  // 2. CSS contains [data-slot="sidebar.footer.action"] selector for DSH 0.3.0 list-item-roots & /client subpath check
  assert.match(CLIENT_CSS, /\[data-slot="sidebar\.footer\.action"\]:has\(\.sm-footerBtn-wide\)/);
  assert.match(CLIENT_SRC, /require\("@deepseek-ai\/dsh-client-ui-primitives\/client"\)/);

  // 3. Package icon exists and the client reports the release version.
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.version, "0.8.3");
  assert.equal(CLIENT_SRC.match(/const CURRENT_VERSION = "([^"]+)";/)?.[1], pkg.version);
  assert.equal(pkg.icon, "./icon.svg");
  assert.ok(existsSync(new URL("../icon.svg", import.meta.url)));

  // 4. useSessionStatus drives pendingInteraction, completionFailed, completionUnread dot & running state
  const footerSlot = app.registered.get("session-manager-footer");
  const statusMap = new Map([
    ["u1", { running: false, completionUnread: true, completionFailed: false }], // current session suppresses unread dot
    ["u2", { running: true, pendingInteraction: "approval", completionUnread: false, completionFailed: false }],
    ["u3", { running: false, completionUnread: true, completionFailed: true }],
    ["rewind-1", { running: false, completionUnread: true, completionFailed: false }],
  ]);
  const statusHost = app.mountComponent(footerSlot.component, {
    ...footerSlot.options.inject(),
    t: app.t,
    useSessions: (sel) => sel({
      ids: ["u1", "rewind-1", "u2", "u3"],
      current: "u1",
      byId: {
        u1: { id: "u1", displayTitle: "主对话", updatedAt: 400 },
        "rewind-1": { id: "rewind-1", displayTitle: "撤回重开", origin: "rewind", updatedAt: 300 },
        u2: { id: "u2", displayTitle: "运行等待中", updatedAt: 200 },
        u3: { id: "u3", displayTitle: "失败未读", updatedAt: 100 },
      },
    }),
    useWorkspaces: (sel) => sel({ items: [], archivedSessionIds: [] }),
    useSessionStatus: (sel) => sel(statusMap),
    wide: true,
  });
  const spNode = nodes(statusHost.tree, (n) => typeof n.type === "function" && n.type.prototype?.render)[0];
  const innerEl = new spNode.type(spNode.props).render();
  const innerHost = app.mountComponent(innerEl.type, innerEl.props);
  t.after(() => { innerHost.dispose(); statusHost.dispose(); });

  const u2Row = nodes(innerHost.tree, (n) => n.props?.["data-session-id"] === "u2")[0];
  const u3Row = nodes(innerHost.tree, (n) => n.props?.["data-session-id"] === "u3")[0];
  const rewindRow = nodes(innerHost.tree, (n) => n.props?.["data-session-id"] === "rewind-1")[0];
  const u1Row = nodes(innerHost.tree, (n) => n.props?.["data-session-id"] === "u1")[0];

  assert.ok(nodes(u2Row, (n) => n.props?.className?.includes("sm-badgeRunning")).length === 1);
  assert.ok(nodes(u2Row, (n) => n.props?.className?.includes("sm-badgePending")).length === 1);
  assert.ok(nodes(u3Row, (n) => n.props?.className?.includes("sm-badgeFailed")).length === 1);
  assert.ok(nodes(rewindRow, (n) => n.props?.className === "sm-unreadDot").length === 1);
  assert.equal(nodes(u1Row, (n) => n.props?.className === "sm-unreadDot").length, 0, "current session omits unread dot");

  // 5. useTheme standard prop applies data-sm-theme onto documentElement
  const attrs = [];
  app.document.documentElement.setAttribute = (k, v) => attrs.push([k, v]);
  const themedHost = app.mountComponent(footerSlot.component, {
    ...footerSlot.options.inject(),
    t: app.t,
    useTheme: (sel) => sel({ active: { colorScheme: "dark" } }),
    wide: true,
  });
  themedHost.dispose();
  assert.deepEqual(attrs[attrs.length - 1], ["data-sm-theme", "dark"]);

  // 6. onMove and onMigrate reopen current session via uiWorkspace.openSession even when ctx.sessions.open is removed
  delete app.ctx.sessions.open;
  delete app.ctx.sessions.retain;
  app.sessionOpenCalls.length = 0;
  const liveActions = footerSlot.options.inject();
  await liveActions.onMove("u1", "ws1");
  assert.ok(app.sessionOpenCalls.includes("u1"), "onMove must reopen via uiWorkspace.openSession");
  app.sessionOpenCalls.length = 0;
  scheduledTimers.length = 0;
  await liveActions.onMigrate("u1", "PresetB");
  const migrateTimer = scheduledTimers.find((entry) => entry.ms === 250);
  assert.ok(migrateTimer, "onMigrate schedules delayed refresh timer");
  migrateTimer.fn();
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
  assert.ok(app.sessionOpenCalls.includes("u1"), "onMigrate must reopen via uiWorkspace.openSession");
});

test("v0.8.0 UI polish: search clear button, segmented filter, SVG note/close icons, empty reset, settings toggle & version box", async (t) => {
  const app = mountClient({
    sessions: [
      { id: "s1", displayTitle: "Alpha Session", updatedAt: 200 },
      { id: "s2", displayTitle: "Beta Session", updatedAt: 100 },
    ],
    sessionAnnotations: {
      s1: { note: "important note", tags: ["tag1"], priority: 3 },
    },
    current: "s1",
  });
  t.after(() => app.dispose());
  await app.flush();

  // 1. Segmented group wraps All / Active / Archived in Sessions tab
  const seg = app.find((n) => n.props?.className === "sm-segmentedGroup")[0];
  assert.ok(seg, "Sessions tab should group All / Active / Archived in .sm-segmentedGroup");
  assert.equal(nodes(seg, (n) => n.type === "button").length, 3);

  // 2. Search bar renders leading icon and working clear button when query non-empty
  assert.ok(app.find((n) => n.props?.className === "sm-searchIcon").length >= 1);
  assert.equal(app.find((n) => n.props?.className === "sm-searchClear").length, 0);
  await app.change("搜索标题、ID、标签或备注", "NoMatchQuery");
  const clearBtn = app.find((n) => n.props?.className === "sm-searchClear")[0];
  assert.ok(clearBtn, "Search clear button appears when query is non-empty");

  // 3. Empty filtered state renders icon and quick reset button
  const emptyBox = app.find((n) => n.props?.className === "sm-empty")[0];
  assert.ok(emptyBox);
  assert.equal(nodes(emptyBox, (n) => n.props?.className === "sm-emptyIcon").length, 1);
  const emptyReset = nodes(emptyBox, (n) => n.type === "button" && n.props?.className === "sm-emptyResetBtn")[0];
  assert.ok(emptyReset, "Empty filtered state should provide reset button");
  emptyReset.props.onClick();
  await app.flush();
  assert.deepEqual(app.rowIds(), ["s1", "s2"], "Empty reset button clears filters");

  // 4. Row note button renders NoteIcon SVG instead of '✎'
  const noteBtn = app.find((n) => n.props?.className === "sm-noteBadge")[0];
  assert.ok(noteBtn);
  assert.equal(nodes(noteBtn, (n) => n.type === "svg").length, 1);
  assert.ok(!text(noteBtn).includes("✎"));

  // 5. AnnotationDialog clear buttons use CloseIcon SVG instead of '✕'
  await app.clickLabel("编辑标签、备注和优先级: Alpha Session");
  const clearBtns = app.find((n) => typeof n.props?.className === "string" && n.props.className.includes("sm-fieldClear"));
  assert.ok(clearBtns.length >= 2);
  for (const btn of clearBtns) {
    assert.ok(!text(btn).includes("\u2715"), "clear button must not use raw ✕ glyph");
    assert.equal(nodes(btn, (n) => typeof n.type === "function" && n.type.name === "CloseIcon").length, 1);
  }

  // 6. Settings card groups the version rows and keeps the sidebar entry switches together.
  const { SessionManagerSettingsCard } = app.exports;
  const sHost = app.mountComponent(SessionManagerSettingsCard, { t: app.t });
  t.after(() => sHost.dispose());
  const versionBox = sHost.findAll((n) => n.props?.className === "sm-settingsVersionBox");
  assert.equal(versionBox.length, 1, "Settings version rows must be grouped inside .sm-settingsVersionBox");
  const checkboxes = sHost.findAll((n) => n.type === "input" && n.props?.type === "checkbox");
  assert.deepEqual(checkboxes.map(n => n.props["aria-label"]), [
    "自动检查更新", "侧边栏入口：仅图标", "侧边栏入口：已归档快捷入口", "侧边栏：会话标记"
  ]);
  assert.match(CLIENT_CSS, /\.sm-settingsCheckbox input\[type="checkbox"\]:checked::after\{transform:translateX\(15px\)\}/);
  assert.match(CLIENT_CSS, /\.sm-switch\{position:relative;width:34px;height:19px;flex:0 0 34px;/);
  assert.match(CLIENT_CSS, /\.sm-switchThumb\{[^}]*transition:transform \.18s cubic-bezier\(\.4,0,\.2,1\)/);
  assert.match(CLIENT_CSS, /\.sm-switchChecked \.sm-switchThumb\{transform:translateX\(15px\)\}/);

  // 7. Favorite (star) and Review Later (clock) both render unified outline --sm-accent SVGs when active
  await app.clickLabel("收藏会话: Alpha Session");
  await app.clickLabel("标记待回看: Alpha Session");
  const favBtn = app.control("取消收藏: Alpha Session");
  const revBtn = app.control("取消待回看: Alpha Session");
  const favSvg = nodes(favBtn, (n) => n.type === "svg")[0];
  const revSvg = nodes(revBtn, (n) => n.type === "svg")[0];
  assert.equal(favSvg.props.fill, "none", "active star uses unified outline fill='none'");
  assert.equal(favSvg.props.stroke, "var(--sm-accent)", "active star uses unified --sm-accent stroke");
  assert.equal(revSvg.props.fill, "none", "active clock uses unified outline fill='none'");
  assert.equal(revSvg.props.stroke, "var(--sm-accent)", "active clock uses unified --sm-accent stroke");
});

test("v0.8.1 host live preset migration (Issue #81): handle-based runtime recomposes without cold rewrite, fails atomically, handles drift & cache", async (t) => {
  // Case 1 & 4: Normal handle-based live migration (no persistence.coordinator) + drifted session
  {
    const order = [];
    let currentComposed = "p1";
    const cacheWrites = [];
    const f = await createHostFixture(t, {
      services: {
        agentPresets: {
          list: async () => [{ id: "p1" }, { id: "p2" }],
          composedPreset: () => currentComposed,
          presetForSession: (s) => {
            const ev = [...(s.events || [])].reverse().find((e) => e.type === "agent-preset/selected");
            return ev ? ev.data.agentPreset : (s.header?.agentPreset ?? null);
          },
          recompose: async (_agentCtx, id) => {
            order.push(`recompose:${id}`);
            currentComposed = id;
            return { id };
          },
        },
        sessionProjectionCache: {
          write: async (s) => {
            order.push(`cache.write:${s.id}`);
            cacheWrites.push(s.id);
          },
        },
      },
    });
    const staged = await f.stage({ id: "live-1" });
    const originalBytes = await fs.readFile(staged.path);
    const liveSession = {
      id: "live-1",
      header: { ...staged.header },
      events: [{ type: "user/message", seq: 0, data: { content: "hi" } }],
      append(type, data) {
        order.push(`append:${type}:${data?.agentPreset}`);
        this.events.push({ type, seq: this.events.length, data });
      },
    };
    f.liveSessions.set("live-1", liveSession);
    f.liveWriters.set("live-1", { header: { ...staged.header }, access: "write" });
    f.liveAgents.set("live-1", { id: "live-1", status: "idle", ctx: { scope: "agent" }, async runMaintenance(fn) { return fn(); } });
    f.ctx.sessions.flush = async (s) => { order.push(`flush:${s.id}`); };

    const res = await f.plugin.request("/preset-migrate", { sessionId: "live-1", toPreset: "p2" });
    assert.equal(res.status, 200, res.data?.error);
    assert.deepEqual(res.data.result, {
      sessionId: "live-1",
      migrated: true,
      oldPreset: "p1",
      newPreset: "p2",
      recomposed: true,
      restartRequired: false,
    });
    assert.deepEqual(order, ["recompose:p2", "append:agent-preset/selected:p2", "flush:live-1", "cache.write:live-1"]);
    assert.deepEqual(cacheWrites, ["live-1"]);
    // Must not bypass JsonlSessionHandle via out-of-band cold disk rewrite
    assert.deepEqual(await fs.readFile(staged.path), originalBytes);

    // Drifted session: log already says p2, but live Agent drifted back to p1 -> recomposes without duplicate append
    order.length = 0;
    currentComposed = "p1";
    const driftRes = await f.plugin.request("/preset-migrate", { sessionId: "live-1", toPreset: "p2" });
    assert.equal(driftRes.status, 200);
    assert.equal(driftRes.data.result.migrated, true);
    assert.equal(driftRes.data.result.recomposed, true);
    assert.equal(driftRes.data.result.restartRequired, false);
    assert.deepEqual(order, ["recompose:p2"]);
  }

  // Case 2: Recompose failure rejects 500 without appending agent-preset/selected or flushing
  {
    let appended = 0;
    let flushed = 0;
    const f = await createHostFixture(t, {
      services: {
        agentPresets: {
          list: async () => [{ id: "p1" }, { id: "p2" }],
          composedPreset: () => "p1",
          recompose: async () => { throw new Error("recompose boom"); },
        },
      },
    });
    const staged = await f.stage({ id: "live-fail-recompose" });
    f.liveSessions.set("live-fail-recompose", {
      id: "live-fail-recompose",
      header: { ...staged.header },
      events: [],
      append() { appended++; },
    });
    f.liveAgents.set("live-fail-recompose", { id: "live-fail-recompose", status: "idle", ctx: {} });
    f.ctx.sessions.flush = async () => { flushed++; };

    const res = await f.plugin.request("/preset-migrate", { sessionId: "live-fail-recompose", toPreset: "p2" });
    assert.equal(res.status, 500);
    assert.match(res.data.error, /recompose boom/);
    assert.equal(appended, 0);
    assert.equal(flushed, 0);
  }

  // Case 3: Flush/append failure rolls back recompose to composedBefore
  {
    const recomposes = [];
    const f = await createHostFixture(t, {
      services: {
        agentPresets: {
          list: async () => [{ id: "p1" }, { id: "p2" }],
          composedPreset: () => "p1",
          recompose: async (_ctx, id) => { recomposes.push(id); return { id }; },
        },
      },
    });
    const staged = await f.stage({ id: "live-fail-flush" });
    f.liveSessions.set("live-fail-flush", {
      id: "live-fail-flush",
      header: { ...staged.header },
      events: [],
      append() {},
    });
    f.liveAgents.set("live-fail-flush", { id: "live-fail-flush", status: "idle", ctx: {} });
    f.ctx.sessions.flush = async () => { throw new Error("flush io failure"); };

    const res = await f.plugin.request("/preset-migrate", { sessionId: "live-fail-flush", toPreset: "p2" });
    assert.equal(res.status, 500);
    assert.match(res.data.error, /flush io failure/);
    assert.deepEqual(recomposes, ["p2", "p1"]);
  }

  // Case 5: Host with liveAgent but without presets.recompose reports restartRequired: true
  {
    const f = await createHostFixture(t, {
      services: {
        agentPresets: {
          list: async () => [{ id: "p1" }, { id: "p2" }],
        },
      },
    });
    const staged = await f.stage({ id: "live-no-recompose" });
    const events = [];
    f.liveSessions.set("live-no-recompose", {
      id: "live-no-recompose",
      header: { ...staged.header },
      events,
      append(type, data) { events.push({ type, data }); },
    });
    f.liveAgents.set("live-no-recompose", { id: "live-no-recompose", status: "idle", ctx: {} });

    const res = await f.plugin.request("/preset-migrate", { sessionId: "live-no-recompose", toPreset: "p2" });
    assert.equal(res.status, 200);
    assert.equal(res.data.result.recomposed, false);
    assert.equal(res.data.result.restartRequired, true);
    assert.equal(events.length, 1);
  }

  // Case 6 & 7: Stale liveWriter fallback cold path still recomposes, and cold migration invalidates table cache
  {
    const recomposes = [];
    const deletedCacheIds = [];
    const f = await createHostFixture(t, {
      services: {
        agentPresets: {
          list: async () => [{ id: "p1" }, { id: "p2" }],
          composedPreset: () => "p1",
          recompose: async (_ctx, id) => { recomposes.push(id); return { id }; },
        },
        sessionProjectionCache: {
          requireTable: () => ({ delete: async (id) => { deletedCacheIds.push(id); } }),
        },
      },
    });
    const liveStaged = await f.stage({ id: "writer-stale", cwd: f.ws2Path });
    f.liveSessions.set("writer-stale", {
      id: "writer-stale",
      header: { ...liveStaged.header, cwd: f.ws2Path },
      events: [],
      append() {},
    });
    f.liveWriters.set("writer-stale", { header: { ...liveStaged.header, cwd: f.ws1Path }, access: "write" });
    f.liveAgents.set("writer-stale", { id: "writer-stale", status: "idle", ctx: {} });

    const staleRes = await f.plugin.request("/preset-migrate", { sessionId: "writer-stale", toPreset: "p2" });
    assert.equal(staleRes.status, 200);
    assert.equal(staleRes.data.result.recomposed, true);
    assert.equal(staleRes.data.result.restartRequired, false);
    assert.deepEqual(recomposes, ["p2"]);

    // Legacy coordinator stale check still works too
    f.persistence.coordinator = { states: new Map([["coord-stale", { meta: { cwd: f.ws1Path } }]]) };
    const coordStaged = await f.stage({ id: "coord-stale", cwd: f.ws2Path });
    f.liveSessions.set("coord-stale", {
      id: "coord-stale",
      header: { ...coordStaged.header, cwd: f.ws2Path },
      events: [],
      append() {},
    });
    f.liveAgents.set("coord-stale", { id: "coord-stale", status: "idle", ctx: {} });
    const coordRes = await f.plugin.request("/preset-migrate", { sessionId: "coord-stale", toPreset: "p2" });
    assert.equal(coordRes.status, 200);
    assert.equal(coordRes.data.result.recomposed, true);
    assert.deepEqual(recomposes, ["p2", "p2"]);

    // Pure cold session invalidates projection cache entry via table.delete
    delete f.persistence.coordinator;
    await f.stage({ id: "cold-p1", cwd: f.ws1Path });
    const coldRes = await f.plugin.request("/preset-migrate", { sessionId: "cold-p1", toPreset: "p2" });
    assert.equal(coldRes.status, 200);
    assert.deepEqual(coldRes.data.result, {
      sessionId: "cold-p1",
      migrated: true,
      oldPreset: "p1",
      newPreset: "p2",
      recomposed: false,
      restartRequired: false,
    });
    assert.deepEqual(deletedCacheIds, ["cold-p1"]);
  }
});

test("v0.8.1 client preset migration renders concise hint in all locales and surfaces restartRequired notice", async (t) => {
  // 1. CSS hint rule exists without reading dialog opacity vars
  assert.match(CLIENT_CSS, /\.sm-migrateHint\{font-size:11px;line-height:16px;color:var\(--dsw-alias-label-tertiary,#888\)\}/);

  // 2. Verify zh, en, and ru MigratePresetDialog + BulkChoiceDialog hint rendering
  for (const lang of ["zh", "en", "ru"]) {
    const app = await mountClient({
      language: lang,
      sessions: [{ id: "s1", displayTitle: "Session 1", updatedAt: 1000 }],
    });
    t.after(() => app.dispose());
    const expectedHint = app.t("migrate.hint");
    assert.ok(expectedHint && expectedHint !== "migrate.hint");

    const { MigratePresetDialog, BulkChoiceDialog } = app.exports;
    const mHost = app.mountComponent(MigratePresetDialog, {
      open: true,
      t: app.t,
      sessionId: "s1",
      scan: { ok: true, availablePresets: ["p1", "p2"], row: { finalPreset: "p1" } },
      onCancel() {},
      onRun() {},
    });
    t.after(() => mHost.dispose());
    const hintNode = mHost.find((n) => n.props?.className === "sm-migrateHint");
    assert.ok(hintNode, `${lang} MigratePresetDialog must render .sm-migrateHint`);
    assert.equal(text(hintNode), expectedHint);

    const bHost = app.mountComponent(BulkChoiceDialog, {
      open: true,
      t: app.t,
      title: app.t("bulk.presetMigrate"),
      description: "summary",
      options: [{ value: "p2", label: "p2" }],
      targetLabel: app.t("migrate.target"),
      hint: expectedHint,
      confirmLabel: app.t("bulk.confirm.presetMigrate"),
      onCancel() {},
      onApply() {},
    });
    t.after(() => bHost.dispose());
    const bulkHintNode = bHost.find((n) => n.props?.className === "sm-migrateHint");
    assert.ok(bulkHintNode, `${lang} BulkChoiceDialog must render .sm-migrateHint`);
    assert.equal(text(bulkHintNode), expectedHint);
  }

  // 3. onMigrate alerts migrate.restartRequired when result.restartRequired === true (and does not alert when false)
  let nextRestartRequired = true;
  const app = await mountClient({
    sessions: [{ id: "s1", displayTitle: "Alpha", agentPreset: "p1", updatedAt: 1000 }],
    customFetch: async (url) => {
      if (url === "/session-manager/api/preset-migrate") {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            result: { sessionId: "s1", migrated: true, oldPreset: "p1", newPreset: "p2", recomposed: !nextRestartRequired, restartRequired: nextRestartRequired },
          }),
        };
      }
      return undefined;
    },
  });
  t.after(() => app.dispose());
  await app.flush();

  const headerSlot = app.registered.get("session-manager-header");
  const headerActions = headerSlot.options.inject();

  nextRestartRequired = true;
  const res1 = await headerActions.onMigrate("s1", "p2");
  assert.equal(res1.restartRequired, true);
  assert.equal(app.alerts.length, 1);
  assert.equal(app.alerts[0], app.t("migrate.restartRequired"));

  app.alerts.length = 0;
  nextRestartRequired = false;
  const res2 = await headerActions.onMigrate("s1", "p2");
  assert.equal(res2.restartRequired, false);
  assert.equal(app.alerts.length, 0);
});
