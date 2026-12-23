import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mountPlugin } from "./helpers/plugin-harness.mjs";
import { createWorkspaceGroupStore } from "../lib/workspace-group-store.js";

async function fixture(t) {
  const home = await fs.mkdtemp(join(tmpdir(), "sm-groups-"));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const dir = join(home, "dsh-session-manager");
  const file = join(dir, "workspace-groups.v1.json");
  const items = ["a", "b", "c"].map(id => ({ id, path: "/" + id, title: id, record: { sessionIds: [id] } }));
  const state = { workspaceIds: items.map(w => w.id) };
  const events = {};
  const registry = { list: () => items, requireState: () => state, enqueueOperation: fn => fn() };
  const mount = () => mountPlugin({
    get: name => name === "dshHomePath" ? part => join(home, part) : undefined,
    workspaceRegistry: registry, on(name, fn) { events[name] = fn; },
    logger: { info() {}, warn() {} }
  });
  const host = mount();
  const post = (expectedRevision, action, args = {}) => host.request("/workspace-groups", { expectedRevision, action, ...args });
  const read = async (plugin = host) => (await plugin.request("/workspaces", null, "GET")).data.result.workspaceGroups;
  return { dir, file, items, state, registry, events, mount, host, post, read };
}

test("#88 groups persist independently, enforce unique membership, order and dissolve safely", async t => {
  const f = await fixture(t);
  const original = structuredClone(f.items);
  assert.deepEqual(await f.read(), { version: 1, revision: 0, groups: [] });
  assert.equal((await f.post(0, "create", { name: " Work ", workspaceIds: ["b", "a"] })).status, 200);
  const [a] = (await f.read(f.mount())).groups;
  assert.equal(a.name, "Work");
  assert.deepEqual(a.workspaceIds, ["b", "a"]);
  const id = a.groupId;
  await f.post(1, "move-member", { groupId: id, workspaceId: "a", direction: -1 });
  assert.deepEqual((await f.read()).groups[0].workspaceIds, ["a", "b"]);
  await f.post(2, "create", { name: "研究", workspaceIds: ["b"] });
  const b = (await f.read()).groups[1];
  assert.deepEqual((await f.read()).groups[0].workspaceIds, ["a"]);
  await f.post(3, "rename", { groupId: id, name: "Company" });
  await f.post(4, "move-group", { groupId: b.groupId, direction: -1 });
  await f.post(5, "assign", { groupId: b.groupId, workspaceIds: ["a", "c"] });
  assert.deepEqual((await f.read()).groups.map(g => g.workspaceIds), [["b", "a", "c"], []]);
  await f.post(6, "assign", { groupId: null, workspaceIds: ["b"] });
  assert.deepEqual((await f.read()).groups[0].workspaceIds, ["a", "c"]);
  await f.post(7, "dissolve", { groupId: b.groupId });
  assert.deepEqual((await f.read(f.mount())).groups, [{ groupId: id, name: "Company", workspaceIds: [] }]);
  assert.deepEqual(f.items, original);
  assert.deepEqual(await fs.readdir(f.dir), ["workspace-groups.v1.json"]);
});

test("#88 stale windows, invalid names, missing IDs and unknown operations cannot overwrite groups", async t => {
  const f = await fixture(t);
  const replies = await Promise.all([f.host, f.mount()].map((p, i) => p.request("/workspace-groups",
    { action: "create", name: "Group" + i, expectedRevision: 0, workspaceIds: ["a"] })));
  assert.deepEqual(replies.map(r => r.status).sort(), [200, 409]);
  const snapshot = await f.read();
  const groupId = snapshot.groups[0].groupId;
  for (const [action, args] of [
    ["create", { name: snapshot.groups[0].name.toUpperCase() }], ["create", { name: "  " }],
    ["create", { name: "a".repeat(81) }], ["rename", { name: "x", groupId: "missing" }],
    ["move-group", { groupId, direction: 0 }], ["assign", { groupId, workspaceIds: ["b", "missing"] }],
    ["assign", { groupId, workspaceIds: ["b", "b"] }], ["delete", { groupId }],
    ["create", { name: "Bad", path: "../x" }], ["dissolve", { groupId, expectedRevision: undefined }]
  ]) assert.equal((await f.post(1, action, args)).status, 400, action);
  assert.deepEqual(await f.read(), snapshot);
  const denied = await f.host.openRequest("/workspace-groups", {}, "POST", undefined, {}, { principal: { kind: "guest" } }).promise;
  assert.equal(denied.status, 403);
});

test("#88 clean deleted workspaces only after committed removal, never on incomplete or pending snapshots", async t => {
  const f = await fixture(t);
  await f.post(0, "create", { name: "One", workspaceIds: ["a", "b", "c"] });
  const deletion = () => f.events["domain/changed"]({ domain: "workspace", table: "workspaces", operation: "deleted", key: "a" });
  const check = async ids => assert.deepEqual((await f.read()).groups[0].workspaceIds, ids);
  f.items.shift();
  await deletion();
  await check(["a", "b", "c"]);
  f.state.workspaceIds.shift();
  f.state.pendingMutation = { operation: "delete", workspaceId: "a" };
  await deletion();
  await check(["a", "b", "c"]);
  delete f.state.pendingMutation;
  await deletion();
  await check(["b", "c"]);
  f.items.shift();
  f.state.workspaceIds.shift();
  f.items.push({ id: "new", path: "/b" });
  f.state.workspaceIds.push("new");
  await f.post(2, "create", { name: "Two" });
  await check(["c"]);
});

test("#88 a blocked registry defers cleanup without a late write", { timeout: 2500 }, async t => {
  const f = await fixture(t);
  const snapshot = (await f.post(0, "create", { name: "One", workspaceIds: ["a", "b"] })).data.result.workspaceGroups;
  f.items.shift();
  f.state.workspaceIds.shift();
  const queue = Promise.withResolvers();
  f.registry.enqueueOperation = () => queue.promise;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pending = f.events["domain/changed"]({ domain: "workspace", table: "workspaces", operation: "deleted", key: "a" });
  t.mock.timers.tick(3000);
  const result = await Promise.race([pending.then(() => "done"), new Promise(r => setImmediate(() => r("blocked")))]);
  queue.resolve();
  await pending;
  assert.equal(result, "done");
  assert.deepEqual(await f.read(), snapshot);
  await f.post(1, "rename", { groupId: snapshot.groups[0].groupId, name: "New" });
  assert.deepEqual((await f.read()).groups[0].workspaceIds, ["b"]);
});

test("#88 corrupt groups never break the workspace list and are not overwritten", async t => {
  const f = await fixture(t);
  await fs.mkdir(f.dir);
  for (const raw of ["{", '{"version":2}', JSON.stringify({ version: 1, revision: 0, groups: [
    { groupId: "g", name: "one", workspaceIds: ["a", "a"] }
  ] })]) {
    await fs.writeFile(f.file, raw);
    const { workspaces, workspaceGroups } = (await f.host.request("/workspaces", null, "GET")).data.result;
    assert.equal(workspaceGroups, null);
    assert.equal(workspaces.length, 3);
    assert.equal((await f.post(0, "create", { name: "No" })).status, 503);
    assert.equal(await fs.readFile(f.file, "utf8"), raw);
  }
});

test("#88 a lock timeout never removes another writer's lock or changes its file", { timeout: 2000 }, async t => {
  const f = await fixture(t);
  const store = createWorkspaceGroupStore(f.dir, f.registry, { lockWaitMs: 0 });
  const change = { action: "create", name: "Protected", expectedRevision: 0 };
  await fs.mkdir(f.dir);
  const lock = join(f.dir, "workspace-groups.v1.lock");
  await fs.writeFile(lock, "someone else");
  await assert.rejects(store.update(change), { code: "workspace-groups-busy" });
  assert.equal(await fs.readFile(lock, "utf8"), "someone else");
  assert.equal((await f.read()).revision, 0);
  await fs.unlink(lock);
  assert.equal((await store.update(change)).revision, 1);
});

test("#88 failed atomic publication, registry drift and linked storage leave the previous snapshot intact", async t => {
  const f = await fixture(t);
  await f.post(0, "create", { name: "Safe", workspaceIds: ["a"] });
  const original = await fs.readFile(f.file);
  const change = { action: "create", name: "Attempt", expectedRevision: 1 };
  const fail = createWorkspaceGroupStore(f.dir, f.registry, { io: { ...fs,
    async rename() { throw new Error("disk unavailable"); }
  } });
  await assert.rejects(fail.update(change), { code: "workspace-groups-unavailable" });
  assert.deepEqual(await fs.readFile(f.file), original);
  const drift = createWorkspaceGroupStore(f.dir, f.registry, { io: { ...fs,
    async open(path, ...args) {
      if (path.endsWith(".tmp")) f.state.pendingMutation = { operation: "delete", workspaceId: "a" };
      return fs.open(path, ...args);
    }
  } });
  await assert.rejects(drift.update(change), { code: "workspace-groups-conflict" });
  assert.deepEqual(await fs.readFile(f.file), original);
  assert.deepEqual(await fs.readdir(f.dir), ["workspace-groups.v1.json"]);
  delete f.state.pendingMutation;
  const linked = f.dir + "-link";
  await fs.symlink(f.dir, linked, process.platform === "win32" ? "junction" : "dir");
  const unsafe = createWorkspaceGroupStore(linked, f.registry);
  await assert.rejects(unsafe.read(), { code: "workspace-groups-unavailable" });
  await assert.rejects(unsafe.update(change), { code: "workspace-groups-unavailable" });
  assert.deepEqual(await fs.readFile(f.file), original);
});
