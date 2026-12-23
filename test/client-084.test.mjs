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
