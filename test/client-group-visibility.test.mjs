import test from "node:test";
import assert from "node:assert/strict";
import { mountClient, nodes, text } from "./helpers/client-harness.mjs";

const workspaces = [
  { id: "a", title: "Front", sessionIds: ["s1", "archived"] },
  { id: "b", title: "Back", sessionIds: ["s2"] },
  { id: "c", title: "Front", sessionIds: ["s3"] }
];
const sessions = ["s1", "s2", "s3", "archived"].map(id => ({ id, title: id, displayTitle: id, running: id === "s1" }));
const groups = [{ groupId: "g", name: "Work", workspaceIds: ["a", "b"] }];
const key = "dsh-session-manager.sidebar-hidden-groups.v1";
const result = (revision, entries) => ({ ok: true, result: {
  workspaces, workspaceGroups: { version: 1, revision, groups: entries }, workspaceArchives: {}
} });
const css = app => app.styleTags.find(tag => tag.dataset?.smGroupVisibility)?.textContent || "";
const individualKey = "dsh-session-manager.sidebar-hidden-workspaces.v1";
const actions = (app, id) => {
  const row = app.find(n => n.props?.["data-workspace-id"] === id)[0];
  const bar = nodes(row, n => n.props?.className?.includes("sm-workspaceRowActions"))[0];
  return nodes(bar, n => n.type === "button");
};
async function mount(t, options = {}) {
  const app = mountClient({ workspaces, sessions, current: "s1", archivedIds: ["archived"],
    fetchWorkspaces: async () => result(1, groups), ...options });
  t.after(() => app.dispose());
  await app.flush();
  await app.click("工作区管理");
  return app;
}

test("workspace actions: archive, local visibility, group menu in both views, independent of running state", async t => {
  const app = await mount(t);
  const groupHeader = app.find(n => n.props?.className === "sm-groupHeader")[0];
  assert.deepEqual(nodes(groupHeader, n => n.type === "button" && n.props?.["aria-label"]).map(n => n.props["aria-label"]),
    ["在侧边栏隐藏“Work”中的所有工作区", "管理分组 Work"]);
  const labels = () => actions(app, "a").map(n => n.props["aria-label"]);
  assert.deepEqual(labels(), ["归档: Front", "在侧边栏隐藏“Front”", "设置 Front 的分组"]);
  assert.equal(app.find(n => n.props?.role === "switch").length, 0);
  const before = app.ctx.workspaces.list.getSnapshot();
  actions(app, "a")[1].props.onClick();
  await app.flush();
  assert.match(css(app), /workspace:a/);
  assert.match(css(app), /session:s1/);
  assert.doesNotMatch(css(app), /workspace:b|workspace:c|session:s2|session:s3/);
  assert.strictEqual(app.ctx.workspaces.list.getSnapshot(), before);
  assert.deepEqual(app.clearMainCalls, []);
  assert.equal(app.requests.some(r => r.options?.method === "POST" && !r.url.endsWith("/language")), false);
  await app.click("列表");
  assert.deepEqual(labels(), ["归档: Front", "在侧边栏显示“Front”", "设置 Front 的分组"]);
  actions(app, "a")[2].props.onClick();
  await app.flush();
  const modal = app.find(n => n.type?.name === "WorkspaceGroupDialog")[0];
  assert.equal(modal.props.draft.mode, "assign");
  assert.deepEqual([...modal.props.draft.ids], ["a"]);
  modal.props.onClose();
  actions(app, "a")[1].props.onClick();
  await app.flush();
  assert.equal(css(app), "");
});

test("workspace visibility survives hiding and restoring its group, reload and cross-window updates", async t => {
  const app = await mount(t);
  actions(app, "b")[1].props.onClick();
  await app.flush();
  const saved = app.localStorage.getItem(individualKey);
  assert.deepEqual(JSON.parse(saved), ["b"]);
  await app.clickLabel("在侧边栏隐藏“Work”中的所有工作区");
  assert.match(css(app), /workspace:a/);
  assert.match(css(app), /workspace:b/);
  assert.equal(actions(app, "a")[1].props["aria-disabled"], true);
  await app.clickLabel("在侧边栏显示“Work”中的所有工作区");
  assert.doesNotMatch(css(app), /workspace:a/);
  assert.match(css(app), /workspace:b/);
  const restored = await mount(t, { initialStorage: { [individualKey]: saved } });
  assert.match(css(restored), /workspace:b/);
  assert.match(actions(restored, "b")[1].props["aria-label"], /显示/);
  restored.localStorage.removeItem(individualKey);
  restored.dispatchWindowEvent("storage", { key: individualKey, newValue: null });
  await restored.flush();
  assert.equal(css(restored), "");
  assert.match(actions(restored, "b")[1].props["aria-label"], /隐藏/);
});

test("workspace visibility survives archive and restore, menu can create the first group", async t => {
  const app = await mount(t, { fetchWorkspaces: async () => ({
    ok: true, result: { workspaces, workspaceGroups: { version: 1, revision: 0, groups: [] } }
  }) });
  assert.equal(actions(app, "b").length, 3);
  actions(app, "b")[1].props.onClick();
  await app.flush();
  await actions(app, "b")[0].props.onClick();
  await app.flush();
  assert.equal(app.exports.workspaceArchiveStore.isArchived("b"), true);
  assert.equal(actions(app, "b")[0].props["aria-label"], "移出归档: Back");
  assert.equal(actions(app, "b")[1].props["aria-disabled"], true);
  await actions(app, "b")[0].props.onClick();
  await app.flush();
  assert.equal(app.exports.workspaceArchiveStore.isArchived("b"), false);
  assert.match(css(app), /workspace:b/);
  actions(app, "b")[2].props.onClick();
  await app.flush();
  const draft = app.find(n => n.type?.name === "WorkspaceGroupDialog")[0].props.draft;
  assert.equal(draft.mode, "create");
  assert.deepEqual([...draft.ids], ["b"]);
});

test("group visibility: hide all members even when filtered, without changing archives, membership or current session", async t => {
  const app = await mount(t);
  const model = app.ctx.workspaces.list;
  const before = model.getSnapshot();
  await app.change("搜索工作区名称或路径", "Back");
  await app.clickLabel("在侧边栏隐藏“Work”中的所有工作区");
  assert.match(css(app), /data-sidebar-list-area/);
  for (const row of ["workspace:a", "workspace:b", "overflow:b", "session:s1", "session:s2", "session:archived"]) {
    assert.ok(css(app).includes(row), row);
  }
  assert.doesNotMatch(css(app), /workspace:c|session:s3/);
  assert.strictEqual(before, model.getSnapshot());
  assert.deepEqual(before.archivedSessionIds, ["archived"]);
  assert.deepEqual(app.clearMainCalls, []);
  assert.equal(app.requests.some(r => /workspace-(archive|unarchive|groups)$|\/batch$/.test(r.url)), false);
  await app.change("搜索工作区名称或路径", "");
  assert.equal(app.find(n => n.props?.["data-workspace-id"]).length, 3);
  await app.click("会话管理");
  assert.deepEqual(new Set(app.rowIds()), new Set(sessions.map(s => s.id)));
  await app.click("已归档");
  assert.deepEqual(app.rowIds(), ["archived"]);
  await app.click("工作区管理");
  await app.clickLabel("在侧边栏显示“Work”中的所有工作区");
  assert.equal(css(app), "");
  assert.deepEqual(model.getSnapshot().archivedSessionIds, ["archived"]);
});

test("group visibility: persists independently of folding and follows group ID on rename, membership changes and dissolve", async t => {
  const app = await mount(t);
  app.find(n => n.props?.className === "sm-groupToggle")[0].props.onClick();
  await app.flush();
  assert.equal(css(app), "");
  await app.clickLabel("在侧边栏隐藏“Work”中的所有工作区");
  const saved = app.localStorage.getItem(key);
  assert.ok(saved);
  const next = await mount(t, { initialStorage: { [key]: saved } });
  assert.match(css(next), /workspace:a/);
  const refresh = async (revision, entries) => {
    next.setFetcher(async () => result(revision, entries));
    next.setWorkspaces([...workspaces], ["archived"]);
    await next.flush();
  };
  await refresh(2, [{ groupId: "g", name: "Renamed", workspaceIds: ["b", "c"] }]);
  assert.doesNotMatch(css(next), /workspace:a|session:s1/);
  assert.match(css(next), /workspace:c/);
  await next.clickLabel("管理分组 Renamed");
  const form = next.find(n => n.type?.name === "WorkspaceGroupDialog")[0];
  const editor = next.mountComponent(form.type, form.props);
  assert.ok(nodes(editor.tree, n => n.type === "button" && text(n) === "在侧边栏显示全部工作区").length);
  editor.dispose();
  form.props.onClose();
  await refresh(3, []);
  assert.equal(css(next), "");
});

test("group visibility: independent groups do not hide an unrelated shared session or resurrect archived workspaces", async t => {
  const items = [{ ...workspaces[0], sessionIds: ["shared", "s1"] }, workspaces[1],
    { ...workspaces[2], sessionIds: ["shared", "s3"] }];
  const all = [...groups, { groupId: "g2", name: "Other", workspaceIds: ["c"] }];
  const rec = { workspaceId: "b", archived: true, sessionIds: ["s2"], pending: [], archivedAt: 1 };
  const app = await mount(t, { workspaces: items, fetchWorkspaces: async () => ({
    ok: true, result: { workspaces: items, workspaceGroups: { version: 1, revision: 2, groups: all }, workspaceArchives: { b: rec } }
  }) });
  await app.clickLabel("在侧边栏隐藏“Work”中的所有工作区");
  assert.doesNotMatch(css(app), /session:shared/);
  await app.clickLabel("在侧边栏隐藏“Other”中的所有工作区");
  assert.match(css(app), /session:shared/);
  await app.clickLabel("在侧边栏显示“Work”中的所有工作区");
  assert.match(css(app), /workspace:c/);
  assert.doesNotMatch(css(app), /session:shared|workspace:a|workspace:b/);
  assert.equal(app.exports.workspaceArchiveStore.isArchived("b"), true);
  assert.ok(!app.ctx.workspaces.list.getSnapshot().items.some(ws => ws.id === "b"));
});

test("group visibility: reacts to new sessions, external show and cleanup, escaping arbitrary IDs", async t => {
  const app = await mount(t);
  await app.clickLabel("在侧边栏隐藏“Work”中的所有工作区");
  const model = app.ctx.workspaces.list;
  model.items = [{ workspaceId: "a", sessionIds: ["new-session", 'x"]{}body{display:none}'] }, ...workspaces.slice(1)];
  app.exports.workspaceArchiveStore.notify();
  assert.match(css(app), /session:new-session/);
  assert.doesNotMatch(css(app), /body\{|session:s1/);
  const saved = app.localStorage.getItem(key);
  app.localStorage.removeItem(key);
  app.dispatchWindowEvent("storage", { key, newValue: null });
  await app.flush();
  assert.equal(css(app), "");
  app.localStorage.setItem(key, saved);
  app.dispatchWindowEvent("storage", { key, newValue: saved });
  await app.flush();
  assert.match(css(app), /workspace:a/);
  app.dispose();
  assert.equal(css(app), "");
});
