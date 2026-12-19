import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mountClient, nodes, text } from "./helpers/client-harness.mjs";

const sessions = [
  { id: "active", displayTitle: "Current", updatedAt: 5 },
  { id: "a", displayTitle: "Archived", updatedAt: 4 },
  { id: "b", displayTitle: "Whole workspace", updatedAt: 3 },
  { id: "empty", blank: true },
  { id: "side", origin: "side" },
  { id: "sub", origin: "subagent" }
];
const options = {
  sessions, current: "active", archivedIds: ["a"],
  workspaces: [
    { id: "one", title: "First", sessionIds: ["active", "a", "a", "empty", "side", "sub", "gone"] },
    { id: "two", title: "Second", sessionIds: ["b"] }
  ],
  sessionAnnotations: {
    active: { favorite: true, reviewLater: true, priority: 1, note: "private" },
    a: { favorite: true, priority: 5 }, b: { priority: 3 },
    side: { favorite: true }, sub: { priority: 1 }, empty: { reviewLater: true }, gone: { favorite: true }
  }
};
async function setup(t, extra = {}) {
  const app = mountClient({ ...options, ...extra });
  t.after(() => app.dispose());
  await app.flush();
  return app;
}
function slot(t, app, name, id) {
  const entry = [...app.registered.values()].find(e => e.options.name === name);
  assert.ok(entry, name);
  const host = app.mountComponent(entry.component, { sessionId: id, t: app.t });
  t.after(() => host.dispose());
  return host;
}
function button(app) {
  return nodes(app.footerTree, n => n.type === "button" && n.props["aria-label"] === app.t("footer.archived"))[0];
}

test("#83 sidebar markers use only non-default annotations and share one load for all rows", async t => {
  const app = await setup(t);
  const before = app.requests.length;
  const row = slot(t, app, "sidebar.session.row.trailing", "active");
  const hover = slot(t, app, "sidebar.session.row.hover", "active");
  const label = row.tree.props["aria-label"];
  assert.ok(label.includes(app.t("marks.favorite")) && label.includes(app.t("marks.review")));
  assert.match(text(row.tree), /P1/);
  assert.equal(nodes(row.tree, n => n.type === "button").length, 0);
  assert.ok(text(hover.tree).includes(app.t("marks.favorite")));
  assert.ok(!text(hover.tree).includes("private"));
  assert.equal(slot(t, app, "sidebar.session.row.trailing", "b").tree, null);
  for (let i = 0; i < 80; i++) assert.equal(slot(t, app, "sidebar.session.row.trailing", "missing" + i).tree, null);
  await app.flush();
  assert.equal(app.requests.length, before);
  assert.deepEqual(app.sessionOpenCalls, []);
  app.setAnnotations({ active: { priority: 4 } });
  await app.focus();
  assert.equal(text(row.render()), "P4");
  assert.ok(!row.tree.props["aria-label"].includes(app.t("marks.favorite")));
});

test("#83 workspace summaries count unique visible members including archived sessions, never hidden or blank rows", async t => {
  const app = await setup(t, { current: "empty" });
  const tabs = app.find(n => n.props?.role === "tab");
  tabs[1].props.onClick();
  await app.flush();
  const counts = app.find(n => n.props?.className === "sm-workspaceMarks");
  assert.equal(counts.length, 1);
  assert.deepEqual(nodes(counts[0], n => n.props?.["data-sm-mark"]).map(n => [n.props["data-sm-mark"], text(n)]),
    [["favorite", "2"], ["reviewLater", "1"], ["P1", "P1×1"], ["P5", "P5×1"]]);
  app.setAnnotationFetcher(async () => ({ ok: false, error: "offline" }));
  await app.focus();
  assert.equal(app.find(n => n.props?.className === "sm-workspaceMarks").length, 0);
});

test("panel unarchive uses the favorite accent without the active button background", async t => {
  const app = await setup(t);
  const restore = app.control("移出归档: Archived");
  const favorite = app.control("取消收藏: Archived");
  const archive = app.control("归档: Current");
  for (const button of [restore, favorite]) {
    const classes = button.props.className.split(" ");
    assert.ok(classes.includes("sm-markIcon"));
    assert.ok(classes.includes("sm-markOn"));
    assert.ok(!classes.includes("sm-rowBtnActive"));
  }
  assert.equal(nodes(restore, n => n.type === "svg")[0].props.stroke, "currentColor");
  assert.ok(!archive.props.className.includes("sm-markOn"));
});

for (const language of ["zh", "en", "ru"]) {
  test("#83/#84 localized sidebar preferences persist and can disable each entry independently " + language, async t => {
    const app = await setup(t, { language });
    const settings = app.mountComponent(app.exports.SessionManagerSettingsCard, { t: app.t });
    t.after(() => settings.dispose());
    const row = slot(t, app, "sidebar.session.row.trailing", "active");
    assert.ok(row.tree && button(app));
    for (const key of ["settings.sidebarMarks", "settings.archiveShortcut"]) {
      assert.notEqual(app.t(key), key);
      const toggle = settings.find(n => n.type === "input" && n.props["aria-label"] === app.t(key));
      assert.equal(toggle.props.checked, true);
      toggle.props.onChange({ target: { checked: false } });
      await app.flush();
      assert.equal(row.render(), null);
      assert.equal(Boolean(button(app)), key === "settings.sidebarMarks");
    }
    for (const key of ["dsh-session-manager-sidebar-marks", "dsh-session-manager-archive-shortcut"]) {
      assert.equal(app.localStorage.getItem(key), "0");
    }
  });
}

for (const mode of ["wide", "compact", "rail"]) {
  test("#84 one click opens only archived sessions across workspaces in " + mode, async t => {
    const app = await setup(t, { wide: mode !== "rail", initialStorage: { "dsh-session-manager-footer-icon-only": mode === "compact" ? "1" : "0" } });
    const actions = [];
    app.ctx.uiWorkspace.unarchiveSession = async id => actions.push(id);
    app.exports.workspaceArchiveStore.saveArchiveRecord("two", { workspaceId: "two", archived: true, archivedAt: 1, sessionIds: ["b"], pending: [] });
    await app.flush();
    const shortcut = button(app);
    assert.ok(shortcut);
    assert.equal(text(shortcut), mode === "wide" ? app.t("panel.archived") : "");
    app.control(app.t("panel.search")).props.onChange({ target: { value: "nothing" } });
    await app.flush();
    assert.deepEqual(app.rowIds(), []);
    app.dispatchClick(shortcut);
    await app.flush();
    assert.deepEqual(app.rowIds(), ["a", "b"]);
    assert.equal(app.find(n => n.props?.className?.includes?.("sm-filterBtn") && text(n) === app.t("panel.archived"))[0].props["aria-pressed"], true);
    assert.deepEqual(actions, []);
    assert.deepEqual(app.sessionOpenCalls, []);
    const titles = app.find(n => n.props?.className === "sm-rowTitleButton");
    assert.equal(titles[0].props.title, app.t("row.restoreOpen"));
    titles[1].props.onClick();
    await app.flush();
    assert.deepEqual(actions, []);
    assert.equal(app.alerts.length, 1);
    titles[0].props.onClick();
    await app.flush();
    assert.deepEqual(actions, ["a"]);
    assert.deepEqual(app.sessionOpenCalls, ["a"]);
  });
}

test("#84 initial archive filter is scoped to one opening, including an empty result", async t => {
  const app = await setup(t, { archivedIds: [] });
  const store = app.exports.panelStore;
  const reopen = async archived => {
    store.set(false);
    await app.flush();
    if (archived) button(app).props.onClick();
    else store.toggle();
    await app.flush();
    const safe = nodes(app.footerTree, n => n.type?.name === "SafePanel")[0];
    const panel = new safe.type(safe.props).render();
    const host = app.mountComponent(panel.type, panel.props);
    const ids = host.findAll(n => n.props?.["data-session-id"]).map(n => n.props["data-session-id"]);
    host.dispose();
    return ids;
  };
  assert.deepEqual(await reopen(true), []);
  assert.deepEqual(await reopen(false), ["active", "a", "b"]);
});
