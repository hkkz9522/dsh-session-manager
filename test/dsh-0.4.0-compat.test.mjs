import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import { join, dirname, basename } from "node:path";
import { tmpdir } from "node:os";
import { dshTestRuntime } from "./helpers/dsh-runtime.mjs";
import { mountPlugin } from "./helpers/plugin-harness.mjs";
import { encodeProjectSegment, readSessionHeader } from "../lib/session-files.js";
import { scanZstdFrames } from "../lib/compat/zstd-frames.js";

const { version, skip, load } = dshTestRuntime();

// The registry and its storage, persistence, event replay and session-list
// filtering are real. Only the application shell and Agent are simulated.
async function fixture(t, compression) {
  const { Context, Service } = await load("cordis");
  const { WorkspaceRegistry } = await load("dsh-workspace");
  const { JsonlSessionPersistence } = await load("dsh-session-persistence-jsonl");
  const { JsonStorageBackend } = await load("dsh-storage-json");
  const { DomainFacility } = await load("dsh-storage-domain");
  const { PersistedSessionDataService } = await load("dsh-session-data-persisted");
  const { Session } = await load("dsh-session-store");
  const { WorkingDirectoryService } = await load("dsh-working-directory");
  const home = await fs.realpath(await fs.mkdtemp(join(tmpdir(), "sm086-")));
  const dir = name => join(home, name);
  const instances = [];
  t.after(async () => {
    for (const instance of instances) await instance.close();
    await fs.rm(home, { recursive: true, force: true });
  });
  for (const name of ["A","B","C","sessions","storages"]) await fs.mkdir(dir(name));
  const handles = new Map();
  const wd = Object.create(WorkingDirectoryService.prototype);
  wd.ctx = { effect() {}, sessionProjections: { async register(def) { handles.set(def.key,def); return {}; } } };
  await wd[Service.init]();
  const open = async () => {
    const live = new Map();
    const logger = { warn() {}, error() {}, info() {} };
    const backend = new JsonStorageBackend(dir("storages"));
    const storageDomain = new DomainFacility({ storage:{backend:{get:()=>backend}},emit(){},logger },{backend:"json"});
    const persistence = new JsonlSessionPersistence(new Context(),{root:dir("sessions"),compression});
    const ctx = {
      get:key=>ctx[key], reflect:{provide(k,v){ctx[k]=v;}}, effect(fn){fn();return ()=>Promise.resolve();},
      on(){}, inject(keys,fn){fn(ctx);return {dispose(){}};}, fiber:{assertActive(){}}, emit(){},
      parallel:async()=>[],waterfall:async(n,p,fn)=>fn(), agents:{get(){}},logger, storageDomain,
      sessions:{get:id=>live.get(id),list:()=>[...live.values()],flush:s=>s.data.flush()},
      sessionPersistence:persistence,dshHomePath:(...parts)=>join(home,...parts)
    };
    const registry = new WorkspaceRegistry(ctx);
    ctx.workspaceRegistry=registry;
    await registry[Service.init]();
    const wired=new PersistedSessionDataService(new Context());
    await wired.register(handles.get("workingDirectory"));
    const service=Object.assign(Object.create(PersistedSessionDataService.prototype),{ctx,states:wired.states});
    const plugin=mountPlugin(ctx);
    let closed=false;
    const close=async()=>{
      if (closed) return;
      for (const s of live.values()) await s.data.close();
      await storageDomain.closeAll();
      await backend.close();
      closed=true;
    };
    instances.push({ close });
    async function seed(id, owner, online=false, lost=false) {
      const data=await service.createData({
        id, ...(lost ? {} : {cwd:dir("A")}),version:4,createdAt:Date.now(),isSeeded:false,delegationDepth:0,agentPreset:"standard"
      },{});
      const session=Session.fromData(data,{mode:"create"});
      session.append("agent-preset/selected",{agentPreset:"standard"});
      session.append("workspace-root/change",{cwd:dir("A")});
      if (owner?.defaultEnvironmentId) session.append("environment/change",{id:owner.defaultEnvironmentId});
      session.append("turn/start",{turn:1});
      session.append("turn/end",{turn:1,reason:"completed"});
      await data.flush();
      if (online) live.set(id,session); else await data.close();
      if (!lost && owner) await owner.attachSession(id);
      return session;
    }
    return {ctx,plugin,service,registry,persistence,seed,close};
  };
  return {dir,open};
}

async function listed(host) {
  const { ApiSessionList } = await load("dsh-api-session-controller","lib/types/list.js");
  const { SessionQueryEngine } = await load("dsh-session-query");
  host.ctx.sessionQuery=new SessionQueryEngine(host.ctx);
  host.ctx.sessionProjections={summaryKeys:()=>[],getProjectionsFromCache(){}};
  return (await new ApiSessionList(host.ctx,50).list()).map(row=>row.sessionId).sort();
}

for (const compression of ["none","zstd"]) {
  test(`#92 DSH ${version} registry, move and replay after restart (${compression})`,{skip,timeout:20000},async t=>{
    const {dir,open}=await fixture(t,compression);
    const f=await open();
    const a=await f.registry.create(dir("A"),"Project");
    const b=await f.registry.create(dir("B"),"Project");
    const v3=!!b.defaultEnvironmentId;
    if (v3) await f.registry.environments.setResources(b.defaultEnvironmentId,[
      {kind:"dir",path:dir("B")},{kind:"dir",path:dir("C")}
    ]);
    const workspaces=(await f.plugin.request("/workspaces",null,"GET")).data.result.workspaces;
    const target=workspaces.find(row=>row.id===b.id);
    assert.equal(target.path,dir("B"));
    const payload={targetWorkspaceId:b.id,targetRevision:target.moveRevision};
    const ids=["archived","batch","cold","loaded"];
    for (const id of ids) {
      const session=await f.seed(id,a,id==="loaded");
      if (id==="archived") await f.registry.archiveSession(id);
      const response=id==="batch" ? await f.plugin.request("/batch",{action:"move",sessionIds:[id],payload})
        : await f.plugin.request("/move",{sessionId:id,...payload});
      assert.equal(response.status,200,response.data.error);
      if (id==="batch") assert.equal(response.data.result.items[0].status,"success");
      if (id==="loaded") {
        assert.equal(session.readonlyView().header.cwd,dir("B"));
        session.append("turn/start",{turn:2});
        session.append("turn/end",{turn:2,reason:"completed"});
        await session.data.flush();
      }
    }
    await f.close();
    const back=await open();
    await back.plugin.boot();
    assert.deepEqual([...back.registry.get(b.id).sessionIds].sort(),ids);
    assert.ok(back.registry.archivedSessionIds.includes("archived"));
    if (v3) assert.deepEqual(await listed(back),ids);
    for (const id of ids) {
      const {location}=await back.persistence.stat(id);
      assert.equal(basename(dirname(dirname(location.path))),encodeProjectSegment(dir("B")));
      assert.equal((await readSessionHeader(location.path)).cwd,dir("B"));
      const view=await back.service.open(id,{mode:"read"});
      try {
        assert.equal(view.getStates(["workingDirectory"]).states.workingDirectory,dir("B"));
        const events=await view.readEvents();
        assert.equal(events.filter(e=>e.type==="turn/end").length,id==="loaded"?2:1);
        if(v3)assert.equal(events.findLast(e=>e.type==="environment/change").data.id,b.defaultEnvironmentId);
      } finally { await view.close(); }
    }
  });

  test(`#92 DSH ${version} missing cwd recovery and reserved deletion (${compression})`,{
    skip:skip || version.startsWith("0.3."), timeout:20000
  },async t=>{
    const {dir,open}=await fixture(t,compression);
    const f=await open();
    const a=await f.registry.create(dir("A"),"A");
    const b=await f.registry.create(dir("B"),"B");
    await f.seed("lost",a,false,true);
    await b.attachSession("lost");
    await f.registry.archiveSession("lost");
    const original=await fs.readFile((await f.persistence.stat("lost")).location.path);
    assert.deepEqual(await listed(f),[]);
    const {items}=(await f.plugin.request("/cwd-inspect",null,"GET")).data.result;
    assert.equal(items[0].archived,true);
    const res=await f.plugin.request("/cwd-restore",{sessionId:"lost",previewToken:items[0].previewToken});
    assert.equal(res.status,200,res.data.error);
    assert.deepEqual(await fs.readFile(res.data.result.backupPath),original);
    const eventBytes = buffer => buffer.subarray(compression === "zstd" ?
      scanZstdFrames(buffer, 1).frames[0].end : buffer.indexOf(10) + 1);
    const restored = await fs.readFile(res.data.result.artifactTo);
    const prefix = eventBytes(original);
    assert.deepEqual(eventBytes(restored).subarray(0, prefix.length), prefix, "preserve original event frames");
    await f.close();
    const back=await open();
    assert.deepEqual(await listed(back),["lost"]);
    assert.ok(back.registry.archivedSessionIds.includes("lost"));
    assert.equal((await back.persistence.stat("lost")).header.cwd,dir("B"));
    const removed=await back.plugin.confirmedDelete("/delete",{sessionId:"lost"});
    assert.equal(removed.status,200,removed.data.error);
    assert.equal(await back.persistence.stat("lost"),undefined);
    assert.deepEqual(back.registry.get(b.id).sessionIds,[]);
    assert.ok(!back.registry.archivedSessionIds.includes("lost"));
    assert.deepEqual(await fs.readFile(res.data.result.backupPath),original);
  });
}

test(`#92 DSH ${version} an idle Agent follows only the new environment on the next turn`, {
  skip: skip || version.startsWith("0.3."), timeout: 20000
}, async t => {
  const { dir, open } = await fixture(t, "zstd");
  const f = await open();
  const a = await f.registry.create(dir("A"), "A");
  const b = await f.registry.create(dir("B"), "B");
  await f.registry.environments.setResources(b.defaultEnvironmentId, [
    { kind: "dir", path: dir("B") }, { kind: "dir", path: dir("C") }
  ]);
  const id = "idle-agent";
  const session = await f.seed(id, a, true);
  const agent = {
    session, status: "idle", inbox: { hasPending: false },
    runMaintenance: fn => fn(new AbortController().signal)
  };
  f.ctx.agents.get = key => key === id ? agent : undefined;
  const response = await f.plugin.request("/workspaces", null, "GET");
  const target = response.data.result.workspaces.find(ws => ws.id === b.id);
  const move = await f.plugin.request("/move", { sessionId:id, targetWorkspaceId:b.id, targetRevision:target.moveRevision });
  assert.equal(move.status, 200, move.data.error);
  const view = session.readonlyView();
  assert.equal(view.getStates(["workingDirectory"]).states.workingDirectory, dir("B"));
  const events = await view.readEvents();
  const hooks = new Map();
  const roots = new Set();
  const environment = await load("dsh-session-environment");
  await environment.apply({
    ...f.ctx,
    fs: {
      resolve: path => fs.realpath(path), processPath: path => path,
      stat: async path => ({ type: (await fs.stat(path)).isDirectory() ? "directory" : "file" })
    },
    on(name, callback) { hooks.set(name, callback); },
    systemPrompt: { getContextOrder: () => 1, context() {} },
    sessionProjections: { async register(def) {
      return { stateOf: () => events.reduce((state, row) => def.apply(state, row), def.init(session.header)) };
    } },
    sandboxPolicy: { registerWritableRoot(_session, path) {
      roots.add(path);
      return () => roots.delete(path);
    } }
  });
  const signal = new AbortController().signal;
  await hooks.get("agent/created")({ agent, signal });
  await hooks.get("agent/pre-step")({ agent, step: 1, signal }, async () => {});
  assert.deepEqual([...roots], [dir("C")]);
  const fork = await view.fork("fork-after-move", { at: events.length - 1, meta: {} });
  try {
    assert.equal(fork.header.cwd, dir("B"));
    const inherited = await fork.readEvents();
    assert.equal(inherited.findLast(row => row.type === "environment/change")?.data.id, b.defaultEnvironmentId);
  } finally { await fork.close(); }
});
