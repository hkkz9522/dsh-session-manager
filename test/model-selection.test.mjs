import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { mountPlugin } from "./helpers/plugin-harness.mjs";

const next = { provider: "third-party", model: "shared" };
const old = { provider: "account", model: "shared", reasoningEffort: "high" };
const inbox = () => ({ queues: { "next-turn": [], "next-step": [] }, claim: { pending: [], interrupted: [] } });
const header = id => ({ id, version: 4, cwd: "/synthetic", createdAt: 1, agentPreset: "standard", isSeeded: false, delegationDepth: 0 });

function fixture(overrides = {}) {
  const agents = new Map(), sessions = new Map(), updates = [], flushes = [], cached = [];
  const services = {
    llm: {
      isModelInCatalog: async (p,m) => p === next.provider && m === next.model,
      resolveCallConfig: async v => ({ reasoningEffort: "medium", ...v })
    },
    sessionController: { agents: { serializeImageAdmission: (agent, fn) => fn() } },
    agentDefaultModel: { saveSelection() { assert.fail("must never set profile default"); } },
    sessionPersistence: { tracker: { writers: new Map() } },
    sessionProjectionCache: { write: async s => cached.push(s.id), requireTable: () => ({ delete: async id => cached.push(id) }) },
    workspaceRegistry: { headers: new Map(), list: () => [] },
    sessions: { get: id => sessions.get(id), flush: async s => flushes.push(s.id) },
    agents: { get: id => agents.get(id) }, ...overrides
  };
  const ctx = { ...services, get: k => services[k], waterfall: async () => [], logger: { info() {}, warn() {}, error() {} } };
  const plugin = mountPlugin(ctx);
  const batch = async (sessionIds, payload = next) => {
    const res = await plugin.request("/batch", { sessionIds, action: "model-select", payload });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    return res.data.result;
  };
  const live = id => {
    const session = { id, header: header(id), seq: 3, activeTurn: null };
    const states = { inbox: inbox(), modelSelection: { pending: old, lastUsed: null }, sessionListMetadata: { blank: false } };
    const view = { header: session.header, get seq() { return session.seq; },
      getStates: () => ({ asOfSeq: session.seq - 1, states, meta: Object.fromEntries(Object.keys(states).map(key =>
        [key, { registered: true, seq: session.seq - 1, error: false }])) }) };
    session.readonlyView = () => view;
    const agent = { session, status: "idle", inbox: { hasPending: false }, async runMaintenance(fn) { return fn(new AbortController().signal); },
      model: { select(choice) { updates.push({ id, choice }); states.modelSelection.pending = choice; session.seq++; } } };
    sessions.set(id,session);
    agents.set(id,agent);
    services.sessionPersistence.tracker.writers.set(id, { header: session.header, id, access: "write" });
    return { session, agent, states, view };
  };
  return { ctx, services, agents, sessions, plugin, batch, live, updates, flushes, cached };
}

test("#85 live: only idle, eligible sessions change with provider-specific model and default effort", async () => {
  const f = fixture();
  f.live("idle");
  f.live("other");
  f.live("busy").agent.status = "running";
  f.live("queued").states.inbox.queues["next-turn"].push({});
  f.live("pending").states.inbox.claim.pending.push({});
  f.live("side").session.header.origin = "side";
  f.live("sub").session.header.origin = "subagent";
  f.live("blank").states.sessionListMetadata.blank = true;
  f.live("current").states.modelSelection.pending = next;
  f.live("effort").states.modelSelection.pending = { ...next, reasoningEffort: "high" };
  const ids = [...f.sessions.keys()].filter(id => id !== "other");
  const result = await f.batch([...ids,"idle"]);
  assert.deepEqual(result.summary, { total: ids.length, success: 2, failed: 0, skipped: ids.length-2 });
  assert.deepEqual(f.updates, [{ id: "idle", choice: next }, { id: "effort", choice: next }]);
  assert.deepEqual(f.flushes, ["idle","effort"]);
  assert.deepEqual(f.cached, f.flushes);
  assert.equal((await f.batch(["idle"])).summary.skipped, 1);
  assert.equal(f.updates.length, 2);
});

test("#85 effort-only changes are persisted and an identical explicit effort skips the write", async () => {
  const f = fixture();
  const { states } = f.live("a");
  states.modelSelection.pending = next;
  for (const reasoningEffort of ["low", "medium", "high", "xhigh", "max"]) {
    const target = { ...next, reasoningEffort };
    assert.equal((await f.batch(["a"], target)).summary.success, 1);
    assert.deepEqual(states.modelSelection.pending, target);
    assert.equal((await f.batch(["a"], target)).items[0].reason, "unchanged");
  }
  assert.equal(f.updates.length, 5);
  assert.equal(f.flushes.length, 5);
  assert.equal((await f.batch(["a"], next)).summary.success, 1);
  assert.deepEqual(states.modelSelection.pending, next);
});

test("#85 unavailable or substituted effort never commits to live or cold sessions", async t => {
  const f = await coldFixture(t);
  f.live("live");
  for (const resolve of [
    async () => { throw Object.assign(new Error("provider-secret"), { code: "UNSUPPORTED_REASONING_EFFORT" }); },
    async v => ({ ...v, reasoningEffort: "low" })
  ]) {
    f.services.llm.resolveCallConfig = resolve;
    for (const id of ["cold","live"]) {
      const item = (await f.batch([id], { ...next, reasoningEffort: "max" })).items[0];
      assert.equal(item.status, "failed");
      assert.equal(item.code, "effortUnavailable");
      assert.doesNotMatch(JSON.stringify(item), /provider-secret/);
    }
  }
  assert.deepEqual(f.updates, []);
  assert.deepEqual(f.calls, []);
});

test("#85 host: revalidate after admission and refuse a changed agent or active session", async () => {
  for (const race of [
    f => f.agents.delete("a"), f => f.sessions.delete("a"), f => f.services.sessionPersistence.tracker.writers.delete("a"),
    (f,v) => v.session.seq++, (f,v) => { v.agent.inbox.hasPending = true; }, (f,v) => { v.session.activeTurn = {}; }
  ]) {
    const f = fixture();
    const v = f.live("a");
    f.services.sessionController.agents.serializeImageAdmission = (_,fn) => { race(f,v); return fn(); };
    assert.equal((await f.batch(["a"])).summary.skipped, 1);
    assert.equal(f.updates.length, 0);
  }
});

test("#85 rejects unknown routes, extra config, missing permissions and unavailable providers", async () => {
  const f = fixture();
  f.live("a");
  const req = payload => ({ sessionIds: ["a"], action: "model-select", payload });
  for (const payload of [{}, { ...next, model: "" }, { ...next, apiKey: "not-accepted" },
    { ...next, reasoningEffort: "high", endpoint: "not-accepted" },
    ...["minimal", "off", "High", "x-high", "max ", "", 3, null, ["low"]].map(reasoningEffort => ({ ...next, reasoningEffort }))]) {
    assert.equal((await f.plugin.request("/batch",req(payload))).status, 400);
  }
  const denied = await f.plugin.request("/batch",req(next),"POST",undefined,{}, { principal: { kind: "guest" } });
  assert.equal(denied.status, 403);
  assert.equal((await f.batch(["a"],{ ...next, provider: "missing" })).summary.failed, 1);
  f.services.llm.resolveCallConfig = async () => { throw new Error("provider-secret"); };
  const unavailable = await f.batch(["a"]);
  assert.equal(unavailable.summary.failed, 1);
  assert.doesNotMatch(JSON.stringify(unavailable), /provider-secret/);
  assert.equal(f.updates.length, 0);
});

test("#85 reports flush errors, cache warnings and never falls back to cold writes for a live session", async () => {
  const f = fixture();
  f.live("a");
  f.live("b");
  f.services.sessions.flush = async s => { if (s.id === "a") throw new Error("failed"); };
  f.services.sessionProjectionCache.write = async () => { throw new Error("lost cache"); };
  const result = await f.batch(["a","b"]);
  assert.equal(result.items[0].status, "failed");
  assert.equal(result.items[1].status, "success");
  assert.ok(result.items[1].warnings.length);
  assert.equal(f.updates.length, 2);
});

test("#85: a timed-out admission cannot mutate when the blocked operation later resumes", { timeout: 2500 }, async () => {
  const { selectModels } = await import("../lib/compat/session-model.js");
  const f = fixture();
  f.live("one"); f.live("two");
  const gate = Promise.withResolvers();
  const jobs = [];
  f.services.sessionController.agents.serializeImageAdmission = async (_, run) => { await gate.promise; return run(); };
  const results = await selectModels(f.ctx, { ...f.services, persistence: f.services.sessionPersistence },
    ["one","two"], next, (_, fn) => { const job = fn(); jobs.push(job); return job; }, 25);
  assert.equal(results[0].status, "failed");
  assert.equal(results[1].status, "skipped");
  gate.resolve();
  await Promise.allSettled(jobs);
  assert.deepEqual(f.updates, []);
});

test("#85: blocked catalog times out, releases the mutation queue and ignores late model availability", { timeout: 1400 }, async () => {
  const { selectModels } = await import("../lib/compat/session-model.js");
  const f = fixture();
  f.live("a");
  const gate = Promise.withResolvers();
  const jobs = [];
  const released = Promise.withResolvers();
  f.services.llm.isModelInCatalog = () => gate.promise;
  const adapter = { ...f.services, persistence: f.services.sessionPersistence };
  const mutate = (_, operation) => {
    const job = operation().finally(() => released.resolve());
    jobs.push(job);
    return job;
  };
  try {
    const result = await selectModels(f.ctx, adapter, ["a"], next, mutate, 25);
    assert.equal(result[0].code, "timeout");
    await Promise.race([released.promise, new Promise((_, reject) => {
      const timeout = setTimeout(() => reject(new Error("mutation queue is still blocked")), 400);
      released.promise.then(() => clearTimeout(timeout));
    })]);
    await Promise.allSettled(jobs);
  } finally { gate.resolve(true); }
  assert.equal(f.updates.length, 0);
  f.services.llm.isModelInCatalog = async () => true;
  assert.equal((await f.batch(["a"])).summary.success, 1);
});

async function makeHome(t) {
  const home = await mkdtemp(join(tmpdir(), "sm-model-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  return home;
}

async function coldFixture(t) {
  const home = await makeHome(t);
  const path = join(home,"sessions","project","cold","session.v4.jsonl");
  const h = header("cold");
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify({ ...h, type: "header" }) + "\n");
  const snap = { location: { kind: "jsonl", path }, header: h, formatStatus: "current", revision: "initial" };
  const states = { inbox: inbox(), sessionListMetadata: { blank: false }, modelSelection: { pending: old, lastUsed: null } };
  const view = { header: h, seq: 2, persistedEventCount: 2,
    getStates: () => ({ meta: Object.fromEntries(Object.keys(states).map(k => [k, { seq: 1, registered: true }])), states }) };
  const calls = [], writers = new Map();
  let events;
  const handle = { access: "write", header: h, state: { cursor: 2 },
    append: async batch => { calls.push("append"); events = batch; },
    read: async () => ({ events }), flush: async () => { calls.push("flush"); },
    close: async () => { calls.push("close"); writers.delete("cold"); } };
  const backend = { tracker: { writers }, stat: async () => structuredClone(snap), open: async (id, access) => {
    assert.equal(access,"write");
    calls.push("open"); writers.set(id,handle); return handle;
  } };
  const f = fixture({ dshHomePath: p => join(home,p), sessionPersistence: backend,
    sessionData: { open: async (_, opts) => { assert.equal(opts.mode,"read"); return view; } } });
  return { ...f, calls, view, snap, states, handle, backend, home };
}

test("#85 cold: scoped Cordis service wrappers share the tracker, a different tracker rejects the write", async t => {
  const f = await coldFixture(t);
  Object.defineProperty(f.services, "sessionPersistence", { get: () => ({ ...f.backend }) });
  assert.equal((await f.batch(["cold"])).summary.success, 1);
  assert.deepEqual(f.calls, ["open","append","flush","close"]);
  const changed = await coldFixture(t);
  changed.services.llm.resolveCallConfig = async () => {
    changed.services.sessionPersistence = { ...changed.backend, tracker: { writers: new Map() } };
  };
  assert.equal((await changed.batch(["cold"])).summary.skipped, 1);
  assert.deepEqual(changed.calls, []);
});

test("#85 cold: refuse uncertain or ineligible sessions before opening a writer", async t => {
  for (const change of [
    f => { f.snap.formatStatus = "migration-required"; },
    f => { f.snap.location.kind = "sqlite"; },
    f => { f.snap.header.version = 3; },
    f => { f.snap.location.path = join(f.home,"session.v4.jsonl"); },
    f => { f.view.persistedEventCount = 1; },
    f => { f.states.inbox.claim.interrupted.push({}); },
    f => { f.view.getStates = () => ({ error: new Error("bad state") }); },
    f => { f.states.modelSelection.pending = next; },
    f => { f.services.llm.resolveCallConfig = async () => { f.snap.revision = "changed"; }; },
    f => { f.services.llm.resolveCallConfig = async () => { f.live("cold"); }; }
  ]) {
    const f = await coldFixture(t);
    change(f);
    assert.equal((await f.batch(["cold"])).summary.success, 0);
    assert.deepEqual(f.calls, []);
  }
});

test("#85 cold: release acquired writer even on drift, incomplete tail, ownership change and append or flush failure", async t => {
  for (const [change, expected] of [
    [f => { f.handle.state.cursor++; }, ["open","close"]],
    [f => { f.handle.state.tornTruncateTo = 23; }, ["open","close"]],
    [f => { f.handle.state.recoveredTail = [{}]; }, ["open","close"]],
    [f => { f.handle.header = header("other"); }, ["open","close"]],
    [f => { f.handle.append = async () => { throw new Error("disk"); }; }, ["open","close"]],
    [f => { f.handle.flush = async () => { throw new Error("flush"); }; }, ["open","append","close"]]
  ]) {
    const f = await coldFixture(t);
    change(f);
    assert.equal((await f.batch(["cold"])).summary.success, 0);
    assert.deepEqual(f.calls, expected);
    assert.equal(f.backend.tracker.writers.size, 0);
  }
});

for (const compression of ["none","zstd"]) {
  test("#85 rc.4 " + compression + " history: new selection survives reopen, actions do not change history or defaults", {
    skip: !process.env.DSH_MOVE_MODULE_ROOT, timeout: 15000
  }, async t => {
    const load = async name => {
      const root = join(process.env.DSH_MOVE_MODULE_ROOT,"@deepseek-ai",name);
      if (name !== "cordis") assert.equal(JSON.parse(await readFile(join(root,"package.json"),"utf8")).version, "0.3.0-rc.4");
      return import(pathToFileURL(join(root,"lib/index.js")).href);
    };
    const { Context } = await load("cordis");
    const { JsonlSessionPersistence } = await load("dsh-session-persistence-jsonl");
    const { PersistedSessionDataService } = await load("dsh-session-data-persisted");
    const { Session } = await load("dsh-session-store");
    const { AgentModel, modelSelectionProjectionDefinition: projection } = await load("dsh-agent");
    const { LlmRuntime } = await load("dsh-llm");
    const llm = new LlmRuntime(new Context());
    const dispose = llm.registerAdapter([old.provider,next.provider], {
      providerInfo: id => ({ id, name: id }), providerRetryPolicy: () => undefined,
      listModels: async provider => [{ provider, id: next.model, name: "Same" }],
      resolveModel: async (provider,id) => ({ provider, id, name: "Same", reasoning: {
        efforts: (provider === next.provider ? ["low", "medium", "high", "xhigh", "max"] : ["high"]).map(id => ({ id, name: id })),
        defaultEffort: "high"
      } })
    });
    t.after(() => dispose());
    const home = await makeHome(t);
    const backend = new JsonlSessionPersistence(new Context(), { root: join(home, "sessions"), compression });
    const wired = new PersistedSessionDataService(new Context());
    await wired.register(projection);
    // The two unrelated host registrations are isolated from the full Agent runtime.
    await wired.register({ key: "inbox", init: inbox, apply: s => s });
    await wired.register({ key: "sessionListMetadata", init: () => ({ blank: true }),
      apply: (s,e) => e.type === "turn/start" ? { blank: false } : s });
    const service = Object.assign(Object.create(PersistedSessionDataService.prototype), {
      ctx: { get: name => name === "sessionPersistence" ? backend : undefined }, states: wired.states
    });
    const f = fixture({ llm, sessionPersistence: backend, sessionData: service, dshHomePath: p => join(home,p) });
    const id = "model-real";
    const data = await service.createData({ ...header(id), cwd: home }, {});
    try {
      const session = Session.fromData(data, { mode: "create" });
      session.append("turn/start",{ turn: 1 });
      session.append("turn/end",{ turn: 1, reason: { kind: "completed" } });
      const model = new AgentModel(() => data.getState("modelSelection").value,session,old);
      model.select(old);
      await data.flush();
      assert.equal((await f.batch([id])).summary.skipped, 1, "unreleased writer");
    } finally { await data.close(); }
    const read = () => service.open(id, { mode: "read" });
    const before = await read();
    const result = await f.batch([id]);
    assert.equal(result.summary.success,1,JSON.stringify(result));
    assert.equal(backend.tracker.writers.has(id),false);
    const after = await read();
    assert.deepEqual(after.header, before.header);
    assert.deepEqual((await after.readEvents()).slice(0,-1),await before.readEvents());
    assert.equal(after.seq, before.seq+1);
    assert.deepEqual(projection.wire.view(after.getState("modelSelection").value).next, next);
    assert.deepEqual(f.cached,[id]);
    assert.equal((await f.batch([id])).summary.skipped,1);
    assert.equal((await read()).seq,after.seq);
    const explicit = { ...next, reasoningEffort: "xhigh" };
    for (const reasoningEffort of ["medium", "xhigh", "max"]) {
      assert.equal((await f.batch([id], { ...old, reasoningEffort })).items[0].code, "effortUnavailable");
    }
    assert.equal((await read()).seq, after.seq);
    assert.equal((await f.batch([id], explicit)).summary.success, 1);
    const changed = await read();
    assert.equal(changed.seq, after.seq + 1);
    assert.deepEqual((await changed.readEvents()).slice(0,-1), await after.readEvents());
    assert.deepEqual(projection.wire.view(changed.getState("modelSelection").value).next, explicit);
    assert.equal((await f.batch([id], explicit)).summary.skipped, 1);
    assert.equal((await read()).seq, changed.seq);
    const resumed = await service.open(id, { mode: "write" });
    try {
      const session = Session.fromData(resumed, { mode: "restore" });
      const model = new AgentModel(() => resumed.getState("modelSelection").value, session, old);
      assert.deepEqual(model.current(),explicit);
      f.sessions.set(id, session);
      f.agents.set(id, { session, model, status: "idle", inbox: { hasPending: false }, runMaintenance: fn => fn() });
      f.services.sessions.flush = () => resumed.flush();
      for (const reasoningEffort of ["low", "medium", "max"]) {
        const choice = { ...next, reasoningEffort };
        assert.equal((await f.batch([id], choice)).summary.success, 1);
        assert.deepEqual(model.current(), choice);
        assert.equal((await f.batch([id], choice)).items[0].reason, "unchanged");
      }
      const live = await f.batch([id], { provider: old.provider, model: old.model });
      assert.equal(live.summary.success, 1, JSON.stringify(live));
      assert.deepEqual(model.current(), { provider: old.provider, model: old.model });
    } finally { await resumed.close(); }
    assert.equal((await read()).getState("modelSelection").value.pending.provider, old.provider);
    assert.deepEqual((await (await read()).readEvents()).filter(e => e.type === "model/selection").map(e => e.data.reasoningEffort),
      ["high", undefined, "xhigh", "low", "medium", "max", undefined]);
  });
}
