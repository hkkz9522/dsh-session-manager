import { test } from "node:test";
import assert from "node:assert/strict";
import { mountClient, nodes, text } from "./helpers/client-harness.mjs";

const workspaces = [
  { id: "a", title: "Alpha", path: "/home", sessionIds: ["s1"] },
  { id: "b", title: "Bravo", path: "/home/nested", sessionIds: ["s2"] },
  { id: "c", title: "Charlie", path: "/other", sessionIds: ["s3"] },
  { id: "d", title: "Delta", path: "/more", sessionIds: [] }
];
const groups = [
  { groupId: "work", name: "Company", workspaceIds: ["c", "a"] },
  { groupId: "fun", name: "Personal", workspaceIds: ["b"] }
];
const sessions = ["s1", "s2", "s3"].map((id, index) => ({ id, updatedAt: index + 1, displayTitle: "Session " + id }));
const state = { version: 1, revision: 1, groups };
const byClass = (tree, cls) => nodes(tree, n => n.props?.className?.split?.(" ").includes(cls));
const button = (tree, label) => nodes(tree, n => n.type === "button" && text(n) === label)[0];
const rows = app => app.find(n => n.props?.["data-workspace-id"]).map(n => n.props["data-workspace-id"]);
const dialog = (app, name) => {
  const node = app.find(n => n.type?.name === name)[0];
  assert.ok(node, name);
  return app.mountComponent(node.type, node.props);
};
async function mount(t, overrides = {}) {
  const app = mountClient({ workspaces, sessions, fetchWorkspaces: async () => ({ ok: true,
    result: { workspaces, workspaceGroups: state, canInspectSessions: true } }), ...overrides });
  t.after(() => app.dispose());
  await app.flush();
  await app.click("工作区管理");
  return app;
}

test("#88 grouped search expands only matches, restores collapsed groups and scopes batch selection", async t => {
  const app = await mount(t);
  assert.deepEqual(rows(app), ["c", "a", "b", "d"]);
  const toggle = () => byClass(app.tree, "sm-groupToggle")[0].props.onClick();
  await app.click("批量处理");
  await app.click("全选筛选");
  toggle();
  await app.flush();
  assert.deepEqual(rows(app), ["b", "d"]);
  await app.click("设置分组");
  const draft = app.find(n => n.type?.name === "WorkspaceGroupDialog")[0].props;
  assert.deepEqual([...draft.draft.ids], ["b", "d"]);
  draft.onClose();
  await app.flush();
  await app.change("搜索工作区名称或路径", "company");
  assert.deepEqual(rows(app), ["c", "a"]);
  await app.change("搜索工作区名称或路径", "alpha");
  assert.deepEqual(rows(app), ["a"]);
  await app.change("搜索工作区名称或路径", "");
  assert.deepEqual(rows(app), ["b", "d"]);
  assert.ok(button(app.tree, "设置分组").props.disabled);
  const prefs = app.localStorage.getItem("dsh-session-manager.groups.v1");
  const reopened = await mount(t, { initialStorage: { "dsh-session-manager.groups.v1": prefs } });
  assert.deepEqual(rows(reopened), ["b", "d"]);
  await app.click("列表");
  assert.deepEqual(rows(app), ["c", "b", "a", "d"]);
  await app.click("Bravo");
  assert.deepEqual(app.rowIds(), ["s2"]);
  assert.deepEqual(app.sessionOpenCalls, []);
  assert.ok(text(app.tree).includes("无所属工作区"));
});

test("#88 group mutation includes the revision and updates client order, old hosts degrade to a flat list", async t => {
  const old = await mount(t, { fetchWorkspaces: async () => ({ ok: true, result: { workspaces } }) });
  assert.equal(button(old.tree, "新建分组"), undefined);
  assert.equal(button(old.tree, "检查异常会话"), undefined);
  const calls = [];
  const app = await mount(t, { customFetch: (url, options) => {
    if (!url.endsWith("/workspace-groups")) return;
    const change = JSON.parse(options.body);
    calls.push(change);
    const next = { ...state, revision: 2, groups: [...groups, { groupId: "new", name: change.name, workspaceIds: ["d"] }] };
    return { json: async () => ({ ok: true, result: { workspaceGroups: next } }) };
  } });
  await app.click("新建分组");
  const form = dialog(app, "WorkspaceGroupDialog");
  t.after(() => form.dispose());
  form.find(n => n.props?.type === "text").props.onChange({ target: { value: "Research" } });
  form.findAll(n => n.props?.type === "checkbox")[3].props.onChange();
  form.render();
  await button(form.tree, "新建分组").props.onClick();
  await app.flush();
  assert.deepEqual(calls, [{ action: "create", workspaceIds: ["d"], name: "Research", expectedRevision: 1 }]);
  assert.ok(text(app.tree).includes("Research"));
  assert.equal(text(app.tree).includes("未分组工作区"), false);
  app.setWorkspaces(workspaces);
  await app.flush();
  assert.ok(text(app.tree).includes("Research"), "a delayed older snapshot cannot roll back the mutation");
});

test("#88 Shift selection follows manual group order and group actions never archive a workspace", async t => {
  const app = await mount(t);
  const sort = byClass(app.tree, "sm-wsSortSelect")[0];
  sort.props.onChange({ target: { value: "manual" } });
  await app.flush();
  await app.click("批量处理");
  const choose = async (rank, shiftKey) => {
    app.find(n => n.props?.type === "checkbox")[rank].props.onChange({ shiftKey });
    await app.flush();
  };
  await choose(0, false);
  await choose(2, true);
  await app.click("设置分组");
  const form = dialog(app, "WorkspaceGroupDialog");
  assert.deepEqual([...form.props.draft.ids], ["c", "a", "b"]);
  form.props.onClose();
  form.dispose();
  await app.flush();
  await app.clickLabel("管理分组 Company");
  const editor = dialog(app, "WorkspaceGroupDialog");
  button(editor.tree, "解散分组").props.onClick();
  editor.render();
  assert.match(text(editor.tree), /2 个工作区/);
  button(editor.tree, "取消").props.onClick();
  editor.render();
  assert.ok(!app.requests.some(r => /workspace-(archive|groups)$/.test(r.url)));
  editor.dispose();
});

test("#88 directory vs group targets keep cross-group children separate and send only real workspace IDs", async t => {
  const app = await mount(t);
  for (const bulk of [false, true]) {
    const confirmed = [];
    const popup = app.mountComponent(app.exports.MoveDialog, {
      open: true, workspaces, groups, t: app.t, currentWorkspaceId: "a", bulk, onConfirm: id => confirmed.push(id)
    });
    const trigger = () => popup.find(n => n.props?.["aria-haspopup"] === "tree");
    const options = () => popup.findAll(n => n.props?.role === "treeitem");
    trigger().props.onClick();
    popup.render();
    assert.equal(options().length, 4);
    assert.equal(options().find(n => text(n).includes("Bravo")).props["aria-level"], 1);
    assert.ok(text(popup.tree).includes("Personal"));
    const menu = popup.find(n => n.props?.role === "tree");
    menu.props.onKeyDown({ key: "Escape", preventDefault() {}, stopPropagation() {} });
    popup.render();
    button(popup.tree, "目录树").props.onClick();
    popup.render();
    trigger().props.onClick();
    popup.render();
    assert.equal(options().length, 3);
    options().find(n => text(n).includes("Charlie")).props.onClick();
    popup.render();
    byClass(popup.tree, "sm-nativeDialogConfirm")[0].props.onClick();
    assert.deepEqual(confirmed, ["c"]);
    popup.dispose();
  }
});

test("#87 title check is opt-in, can surface blank sessions and never unarchives them", async t => {
  const app = await mount(t, {
    sessions: [{ id: "s1", blank: true }, { id: "s2" }, { id: "live", title: "OK" }, { id: "hidden", origin: "side" }],
    archivedIds: ["s2"],
    customFetch: (url, opts) => {
      if (!url.endsWith("/session-inspect")) return;
      assert.deepEqual(JSON.parse(opts.body).sessionIds, ["s1", "s2"]);
      return { json: async () => ({ ok: true, result: { items: [{ id: "s1", title: "Old title" }, { id: "s2", title: "Archived" }] } }) };
    }
  });
  await app.click("会话管理");
  assert.equal(app.requests.some(r => r.url.endsWith("/session-inspect")), false);
  await app.click("检查异常会话");
  const inspection = dialog(app, "SessionInspection");
  t.after(() => inspection.dispose());
  await app.flush();
  inspection.render();
  const options = byClass(inspection.tree, "sm-auxOption");
  assert.equal(options.length, 2);
  assert.equal(options[1].props.disabled, true);
  assert.match(text(options[0]), /Old title/);
  options[0].props.onClick();
  await app.flush();
  assert.deepEqual(app.sessionOpenCalls, ["s1"]);
  assert.ok(!app.requests.some(r => r.url.endsWith("/unarchive")));
});

test("#88 revision conflicts refresh the manager without retrying a stale change", async t => {
  let latest = state;
  let writes = 0;
  const app = await mount(t, {
    fetchWorkspaces: async () => ({ ok: true, result: { workspaces, workspaceGroups: latest } }),
    customFetch: url => {
      if (!url.endsWith("/workspace-groups")) return;
      writes++;
      latest = { ...state, groups: [{ ...groups[0], name: "Other window" }], revision: 2 };
      return { json: async () => ({ ok: false, code: "workspace-groups-conflict" }) };
    }
  });
  await app.clickLabel("管理分组 Company");
  const form = dialog(app, "WorkspaceGroupDialog");
  form.find(n => n.props?.type === "text").props.onChange({ target: { value: "My change" } });
  form.render();
  await button(form.tree, "保存").props.onClick();
  await app.flush();
  form.dispose();
  assert.equal(writes, 1);
  assert.match(text(app.tree), /分组或工作区已变化/);
  assert.match(text(app.tree), /Other window/);
  assert.ok(!text(app.tree).includes("My change"));
});

test("#87 inspection paginates, retries a failed page and cancels when closed", { timeout: 2500 }, async t => {
  const ids = Array.from({ length: 22 }, (_, n) => "s" + n);
  const pages = [];
  let canceled = false;
  const app = await mount(t, { sessions: ids.map(id => ({ id, blank: true })),
    customFetch: async (url, opts) => {
      if (!url.endsWith("/session-inspect")) return;
      pages.push(JSON.parse(opts.body).sessionIds);
      if (pages.length === 1) return { json: async () => ({ ok: true, result: { items: [] } }) };
      if (pages.length === 2) return { json: async () => ({ ok: false }) };
      return new Promise((_, reject) => {
        const timer = setTimeout(() => reject(new Error("missing cancellation")), 1000);
        opts.signal.addEventListener("abort", () => {
          clearTimeout(timer);
          canceled = true;
          reject(opts.signal.reason);
        }, { once: true });
      });
    }
  });
  await app.click("会话管理");
  await app.click("检查异常会话");
  const check = dialog(app, "SessionInspection");
  t.after(() => check.dispose());
  await app.flush();
  check.render();
  await button(check.tree, "继续检查").props.onClick();
  check.render();
  assert.match(text(check.tree), /超时/);
  const retry = button(check.tree, app.t("panel.workspace.retry")).props.onClick();
  check.dispose();
  await retry;
  assert.equal(canceled, true);
  assert.deepEqual(pages, [ids.slice(0, 20), ids.slice(20), ids.slice(20)]);
});
