// The three original failure cases are from #92 and BalderSKY's PR #93.
// Include actual environment records, affiliation, replay and target changes.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { encodeProjectSegment, readSessionFile } from "../lib/session-files.js";
import { mountPlugin } from "./helpers/plugin-harness.mjs";

async function fixture(t, { unowned = false, lost = false, events, shared = false } = {}) {
  const home = await fs.realpath(await fs.mkdtemp(join(tmpdir(), "sm92-")));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const [a, b, c] = ["A", "B", "C"].map(name => join(home, name));
  for (const path of [a, b, c]) await fs.mkdir(path);
  const id = "move-92";
  const entity = (id, ids) => ({
    id, title: "Project", defaultEnvironmentId: "env-" + id,
    record: { sessionIds: ids },
    async attachSession(key) { if (!ids.includes(key)) ids.push(key); this.record.sessionIds = ids; },
    async detachSession(key) { const i = ids.indexOf(key); if (i >= 0) ids.splice(i, 1); }
  });
  const workspaces = [entity("A", lost || unowned ? [] : [id]), entity("B", lost ? [id] : []), entity("C", [])];
  const dirs = { "env-A": [a], "env-B": [shared ? a : b], "env-C": [c] };
  const owners = () => workspaces.filter(w => w.record.sessionIds.includes(id)).map(w => w.id);
  const header = { type: "session", id, version: 4, createdAt: 100, isSeeded: false, delegationDepth: 0, ...(lost ? {} : { cwd: a }) };
  const pathFor = cwd => join(home, "sessions", cwd ? encodeProjectSegment(cwd) : "_no-cwd", id, "session.v4.jsonl");
  const source = pathFor(header.cwd);
  const original = [header, ...(events ?? [
    { type: "workspace-root/change", data: { cwd: a } },
    { type: "environment/change", data: { id: "env-A" } },
    { type: "turn/start", data: { turn: 1 } }, { type: "turn/end", data: { turn: 1, reason: "completed" } }
  ]).map((x, seq) => ({ seq, time: 101 + seq, ...x }))].map(o => JSON.stringify(o)).join("\n") + "\n";
  await fs.mkdir(dirname(source), { recursive:true });
  await fs.writeFile(source, original);
  const registry = {
    list: () => workspaces, get: key => workspaces.find(w => w.id === key),
    headers: new Map([[id, header]]), enqueueOperation: fn => fn(),
    requireState: () => ({ workspaceIds: ["A","B","C"], archivedSessionIds: [id], pinnedSessionIds: [] }),
    environments: {
      mainDirectory(key) { return dirs[key][0]; },
      get(key) { return { id: key, resources: dirs[key].map(path => ({ kind: "dir", path })) }; }
    }
  };
  const writers = new Map();
  const persistence = {
    list: async () => [{ header }],
    locate: h => ({ path: pathFor(h.cwd), kind: "jsonl" }),
    stat: async () => ({ header, revision: "1", formatStatus: "current", location: { kind:"jsonl", path:source } }),
    tracker: { writers, claimWrite(k) { if (writers.has(k)) throw Error("busy"); writers.set(k,null); }, releaseClaim(k) { writers.delete(k); } },
    async acquireLease() { return { async release() {} }; }
  };
  const ctx = {
    get: key => ctx[key], dshHomePath: (...args) => join(home,...args), workspaceRegistry: registry, sessionPersistence: persistence,
    sessions: { list: () => [], get() {} }, agents: { get() {} }, logger: { warn() {}, info() {}, error() {} },
    parallel: async () => [], waterfall: async (n,p,f) => f(), emit() {}
  };
  const plugin = mountPlugin(ctx);
  const move = (extra = {}) => plugin.request("/move", { sessionId:id, targetWorkspaceId:"B", ...extra });
  const list = async () => (await plugin.request("/workspaces",null,"GET")).data.result.workspaces;
  return { id, a,b,c,home,dirs,ctx,source,pathFor,original,move,list,plugin,registry,persistence,owners,workspaces };
}

test("#92 v3 lists the main directory and identifies workspaces sharing it by ID", async t => {
  const h=await fixture(t);
  h.dirs["env-B"].push(h.c);
  const ws=(await h.list())[1];
  assert.equal(ws.path,h.b);
  assert.deepEqual(ws.directories,[h.b,h.c]);
  assert.equal(ws.defaultEnvironmentId,"env-B");
  assert.ok(ws.moveRevision);
});

test("#92 a move updates cwd, physical path, root and environment without rewriting history", async t => {
  const h=await fixture(t);
  const res=await h.move({ targetRevision:(await h.list())[1].moveRevision });
  assert.equal(res.status,200,res.data.error);
  assert.equal(res.data.result.artifactTo,h.pathFor(h.b));
  assert.deepEqual(h.owners(),["B"]);
  const {meta,content}=await readSessionFile(h.pathFor(h.b));
  assert.equal(meta.cwd,h.b);
  assert.ok(content.includes(h.original.slice(h.original.indexOf("\n")+1)));
  const rows=content.trim().split("\n").slice(1).map(JSON.parse);
  assert.deepEqual(rows.map(row=>row.seq),[0,1,2,3,4,5]);
  assert.equal(rows.findLast(row=>row.type==="workspace-root/change").data.cwd,h.b);
  assert.equal(rows.findLast(row=>row.type==="environment/change").data.id,"env-B");
  await assert.rejects(fs.stat(h.pathFor()),{code:"ENOENT"});
  await assert.rejects(fs.stat(h.source),{code:"ENOENT"});
});

for (const scenario of ["unknown","relative","gone","wrong-project","no-cwd","changed","stale","late","attach","remote","active","busy"]) {
  test("#92 abort safely on " + scenario, async t=>{
    const h=await fixture(t,scenario==="remote"?{events:[{type:"workspace-root/change",data:{cwd:"/local",host:{id:"remote",cwd:"/remote"}}}]}:{});
    const prior=(await h.list())[1].moveRevision;
    const locate=h.persistence.locate;
    switch(scenario) {
      case "unknown": delete h.dirs["env-B"]; break;
      case "relative": h.dirs["env-B"]=["relative"]; break;
      case "gone": await fs.rmdir(h.b); break;
      case "wrong-project": case "no-cwd": h.persistence.locate=x=>x.cwd===h.b?{path:h.pathFor(scenario==="no-cwd"?undefined:h.c)}:locate(x); break;
      case "changed": { const list=h.persistence.list; h.persistence.list=async()=>{h.dirs["env-B"]=[h.c];return list();}; break; }
      case "stale": h.dirs["env-B"].push(h.c); break;
      case "late": h.registry.enqueueOperation=fn=>{h.dirs["env-B"]=[h.c];return fn();}; break;
      case "attach": h.workspaces[1].attachSession=async()=>{throw Error("attach failed");}; break;
      case "active": h.ctx.agents.get=()=>({status:"running",busy:true}); break;
      case "busy": h.persistence.tracker.writers.set(h.id,{}); break;
    }
    const res=await h.move({targetRevision:prior});
    assert.equal(res.data.ok,false);
    assert.equal(await fs.readFile(h.source,"utf8"),h.original);
    assert.deepEqual(h.owners(),["A"]);
    for(const path of [h.b,h.c,undefined])await assert.rejects(fs.stat(h.pathFor(path)),{code:"ENOENT"});
  });
}

test("#92 v3 boot leaves a cwd-only session unassigned even with a unique path",async t=>{
  const h=await fixture(t,{unowned:true});
  await h.plugin.boot();
  assert.deepEqual(h.owners(),[]);
});

test("#92 two IDs with one main folder can transfer membership and environment",async t=>{
  const h=await fixture(t,{shared:true});
  const res=await h.move({targetRevision:(await h.list())[1].moveRevision});
  assert.equal(res.status,200,res.data.error);
  assert.deepEqual(h.owners(),["B"]);
  const {content}=await readSessionFile(h.source);
  assert.equal(JSON.parse(content.trim().split("\n").at(-1)).data.id,"env-B");
});

const inspection = async h => (await h.plugin.request("/cwd-inspect",null,"GET")).data.result.items;
const restore = (h, token, extra = {}) => h.plugin.request("/cwd-restore",{ sessionId:h.id, previewToken:token,...extra });

test("#92 a missing cwd needs an explicit restore and a verified backup",async t=>{
  const h=await fixture(t,{lost:true});
  assert.equal((await h.move()).data.code,"cwd-repair-required");
  const [item]=await inspection(h);
  assert.equal(item.id,h.id);
  assert.equal(item.path,h.b);
  assert.equal(item.archived,true);
  assert.ok(item.previewToken);
  assert.equal(await fs.readFile(h.source,"utf8"),h.original);
  assert.equal((await restore(h,item.previewToken,{path:h.c})).status,400);
  const res=await restore(h,item.previewToken);
  assert.equal(res.status,200,res.data.error);
  assert.equal(await fs.readFile(res.data.result.backupPath,"utf8"),h.original);
  assert.equal((await readSessionFile(h.pathFor(h.b))).meta.cwd,h.b);
  assert.deepEqual(h.owners(),["B"]);
  assert.equal((await restore(h,item.previewToken)).status,409);
});

for(const scenario of ["unowned","multiple","live","replaced","target","collision","truncated","duplicate","extra","unsafe-backup","invalid-proof"]) {
  test("#92 refuse ambiguous or changed recovery: "+scenario,async t=>{
    const h=await fixture(t,{lost:true});
    const [item]=await inspection(h);
    assert.ok(item.previewToken);
    switch(scenario) {
      case "unowned":await h.workspaces[1].detachSession(h.id);break;
      case "multiple":await h.workspaces[2].attachSession(h.id);break;
      case "live":h.ctx.sessions.get=()=>({id:h.id});break;
      case "replaced":await fs.writeFile(h.source,h.original.replace('"createdAt":100','"createdAt":300'));break;
      case "target":h.dirs["env-B"]=[h.c];break;
      case "collision":case "duplicate":{
        const copy=h.pathFor(scenario==="duplicate"?h.c:h.b);
        await fs.mkdir(dirname(copy),{recursive:true});
        await fs.writeFile(copy,h.original);
        break;
      }
      case "truncated":await fs.appendFile(h.source,"{");break;
      case "extra":await fs.writeFile(join(dirname(h.source),"extra"),"keep");break;
      case "unsafe-backup":await fs.writeFile(join(h.home,"dsh-session-manager"),"keep");break;
      case "invalid-proof":item.previewToken="invalid";break;
    }
    const before=await fs.readFile(h.source);
    const current=h.owners();
    const res=await restore(h,item.previewToken);
    assert.equal(res.data.ok,false);
    assert.deepEqual(await fs.readFile(h.source),before);
    assert.deepEqual(h.owners(),current);
  });
}

test("#92 stale reads cannot replace a log changed while checking the worktree", async t => {
  const h=await fixture(t);
  h.ctx.worktrees={};
  h.ctx.sessionProjections={snapshot:()=>({values:{worktree:[]}})};
  const extra=JSON.stringify({type:"session/title",seq:4,time:222,data:{title:"A later edit"}})+"\n";
  h.ctx.sessionQuery={async inspectSession(id,fn){
    await fs.appendFile(h.source,extra);
    return fn({});
  }};
  const response=await h.move();
  assert.equal(response.data.ok,false);
  assert.equal(await fs.readFile(h.source,"utf8"),h.original+extra);
  assert.deepEqual(h.owners(),["A"]);
});

test("#92 a transfer that fails after writing the destination membership restores the source",async t=>{
  const h=await fixture(t);
  const target=h.workspaces[1], attach=target.attachSession.bind(target);
  target.attachSession=async id=>{await attach(id);throw Error("notification failed");};
  const response=await h.move();
  assert.equal(response.data.ok,false);
  assert.deepEqual(h.owners(),["A"]);
  assert.equal(await fs.readFile(h.source,"utf8"),h.original);
});

test("#92 block moves while other host tasks hold the session",async t=>{
  const h=await fixture(t);
  h.ctx.waterfall=async()=>[{kind:"task"}];
  const response=await mountPlugin(h.ctx).request("/move",{sessionId:h.id,targetWorkspaceId:"B"});
  assert.equal(response.data.code,"session-active");
  assert.deepEqual(h.owners(),["A"]);
  assert.equal(await fs.readFile(h.source,"utf8"),h.original);
});

test("#92 no inferred repair of an unbound session, missing metadata or conflicting environment events",async t=>{
  for (const events of [[], [{type:"environment/change",data:{id:""}}], [{type:"user/message",data:{}}]]) {
    const h=await fixture(t,{lost:true,events});
    const [row]=await inspection(h);
    assert.equal(row.previewToken,undefined);
    assert.equal(await fs.readFile(h.source,"utf8"),h.original);
  }
});

test("#92 unusable extra folders block a transfer even when the main directory exists",async t=>{
  const h=await fixture(t);
  h.dirs["env-B"].push(join(h.home,"unknown"));
  const {moveRevision}= (await h.list())[1];
  const res=await h.move({targetRevision:moveRevision});
  assert.equal(res.data.code,"workspace-path-unavailable");
  assert.deepEqual(h.owners(),["A"]);
});

test("#92 recovery refuses duplicate header identity fields and never issues a ticket", async t => {
  const h = await fixture(t, { lost: true });
  const bytes = h.original.replace('"id":', '"id":"shadow","id":');
  await fs.writeFile(h.source, bytes);
  const [candidate] = await inspection(h);
  assert.equal(candidate.previewToken, undefined);
  assert.equal(await fs.readFile(h.source, "utf8"), bytes);
});
