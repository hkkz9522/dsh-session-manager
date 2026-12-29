import { test } from "node:test";
import assert from "node:assert/strict";
import { mountClient, nodes, text } from "./helpers/client-harness.mjs";

const sessions = [{ id: "a", displayTitle: "同名" }, { id: "b", displayTitle: "同名", running: true }];
const component = (tree, name) => nodes(tree, n => n.type?.name === name)[0];

test("delete navigation: finishing A after switching to B leaves B visible", async t => {
  const gate = Promise.withResolvers();
  const app = mountClient({ sessions, current: "a", customFetch: async url => {
    if (url.endsWith("/delete")) await gate.promise;
  } });
  t.after(() => app.dispose());
  await app.flush();
  const remove = app.registered.get("session-manager-footer").options.inject().onRemove;
  const pending = remove("a", "token");
  await app.flush();
  app.setSessions(sessions, "b");
  gate.resolve();
  await pending;
  assert.equal(app.ctx.sessions.list.getSnapshot().current, "b");
  assert.deepEqual(app.clearMainCalls, []);
});

async function menuFixture(t, options = {}) {
  let contribution;
  const app = mountClient({
    sessions: [...sessions, { id: "blank", blank: true }, { id: "side", origin: "side" },
      { id: "sub", origin: "subagent" }, { id: "ph", placeholder: true }],
    current: "a", archivedIds: ["b"], contextMenus: {
      register(input) { contribution = input; return () => { contribution = null; }; }
    }, ...options
  });
  t.after(() => { app.dispose(); assert.equal(contribution, null); });
  app.exports.panelStore.set(false);
  await app.flush();
  assert.equal(contribution?.target, "session");
  assert.ok(contribution.order > 600);
  const resolve = sessionId => contribution.resolve({ sessionId, displayTitle: "同名" });
  const slot = app.registered.get("session-manager-sidebar-delete");
  const view = app.mountComponent(slot.component, { ...slot.options.inject(), t: app.t });
  t.after(() => view.dispose());
  const dialog = async () => {
    view.render(); await app.flush();
    return component(view.render(), "ConfirmDialog")?.props;
  };
  return { app, resolve, dialog };
}

test("#86: captured sidebar target, no implicit open, preview, single confirmation and disposal", async t => {
  const { app, resolve, dialog } = await menuFixture(t, { fetchDeletePreview: () => ({
    ok: true, result: { subagentCount: 2, previewToken: "only-b" }
  }) });
  for (const id of ["blank","side","sub","ph","missing"]) assert.equal(resolve(id).length, 0);
  const [item] = resolve("b");
  assert.equal(item.label, "删除会话");
  assert.ok(item.danger && item.afterContent && item.separatorBefore);
  assert.ok(!app.requests.some(x => x.url.includes("delete-preview")));
  item.run();
  const d = await dialog();
  assert.ok(!d.confirmDisabled && d.danger);
  assert.match(d.warning, /2/);
  const popup = app.mountComponent(app.exports.ConfirmDialog, d);
  t.after(() => popup.dispose());
  assert.equal(text(popup.find(n => n.props?.role === "status")), app.t("confirm.delete.subagents", { count: 2 }));
  assert.ok(text(popup.tree).includes(app.t("confirm.delete.running")));
  assert.ok(app.requests.some(x => x.url.endsWith("delete-preview?sessionId=b")));
  await d.onConfirm();
  await d.onConfirm();
  await app.flush();
  assert.deepEqual(app.requests.filter(r => r.url.endsWith("/delete")).map(r => JSON.parse(r.options.body)), [{ sessionId: "b", previewToken: "only-b" }]);
  assert.equal(app.isOpen(), false);
  assert.deepEqual(app.sessionOpenCalls, []);
  assert.deepEqual(app.clearMainCalls, []);
});

test("#86: failed preview, retry, stale target and cancel cannot use an older token", async t => {
  let count = 0;
  const { app, resolve, dialog } = await menuFixture(t, { fetchDeletePreview: () =>
    ++count === 1 ? { ok: false, error: "retry" } : { ok: true, result: { subagentCount: 0, previewToken: "one" } }
  });
  resolve("b")[0].run();
  const failed = await dialog();
  assert.equal(failed.confirmDisabled, true);
  failed.onConfirm();
  failed.onRetry();
  const ready = await dialog();
  assert.equal(ready.confirmDisabled, false);
  ready.onCancel();
  await ready.onConfirm();
  assert.equal(await dialog(), undefined);
  resolve("b")[0].run();
  const other = await dialog();
  app.setSessions([sessions[0]]);
  await other.onConfirm();
  assert.ok(!app.requests.some(x => x.url.endsWith("/delete")));
});

async function chooseModel(t, catalog, options = {}) {
  const app = mountClient({ sessions, ...options });
  t.after(() => app.dispose());
  let calls = 0;
  app.ctx.remote = { models: { catalog() { calls++; return catalog(); } } };
  await app.flush();
  await app.clickLabel(app.t("panel.selectMode.aria"));
  const bar = () => component(app.tree, "BulkActionBar").props;
  bar().onSelectAll();
  await app.flush();
  assert.equal(calls, 0);
  bar().onOpenModelDialog();
  await app.flush();
  assert.equal(calls, 1);
  return app;
}

test("#85: choose between identical model IDs, keep exact provider on retry and never apply to successes twice", async t => {
  const groups = ["one","two"].map(id => ({ id, name: id.toUpperCase(), models: [{ id: "shared", name: "Example" }] }));
  const requests = [];
  const app = await chooseModel(t, async () => ({ ok: true, value: { groups, failures: [{ id: "other" }] } }), {
    fetchBatch(body) {
      requests.push(body);
      return { ok: true, result: { items: body.sessionIds.map(sessionId => ({ sessionId, status: sessionId === "a" ? "success" : "failed" })) } };
    }
  });
  const picker = component(app.tree, "BulkChoiceDialog");
  assert.match(picker.props.hint, /服务商/);
  const view = app.mountComponent(picker.type, picker.props);
  t.after(() => view.dispose());
  const confirm = () => view.find(n => n.type === "button" && text(n) === "确认更换");
  assert.equal(confirm().props.disabled, true);
  view.find(n => n.props?.["aria-haspopup"] === "listbox").props.onClick();
  view.render();
  const choices = view.findAll(n => n.props?.role === "option");
  assert.equal(choices.length, 2);
  assert.match(text(view.tree), /ONE.*TWO/);
  choices[1].props.onClick();
  view.render();
  assert.match(text(view.tree), /TWO.*Example/);
  assert.equal(requests.length, 0);
  confirm().props.onClick();
  await app.flush();
  const expected = { provider: "two", model: "shared" };
  assert.equal(requests[0].action, "model-select");
  assert.deepEqual(requests[0].payload, expected);
  assert.deepEqual(requests[0].sessionIds.sort(), ["a","b"]);
  component(app.tree, "BatchResultDialog").props.onRetry(["b"]);
  await app.flush();
  const preview = component(app.tree, "BatchPreviewDialog");
  assert.match(preview.props.actionLabel, /TWO/);
  preview.props.onExecute();
  await app.flush();
  assert.deepEqual(requests[1], { action: "model-select", sessionIds: ["b"], payload: expected });
});

test("#85: five effort levels follow model capabilities, reset on model change and survive retry", async t => {
  const reasoning = (ids, defaultEffort) => ({ efforts: ids.map(id => ({ id, name: id.toUpperCase() })), defaultEffort });
  const groups = [
    { id: "one", models: [{ id: "shared", reasoning: reasoning(["max","xhigh","high","low","medium","off","low"], "high") }] },
    { id: "two", models: [
      { id: "shared", reasoning: reasoning(["low","medium"], "medium") },
      { id: "plain", reasoning: reasoning(["off","minimal"], "off") },
      { id: "custom", reasoning: reasoning(["high","max"], undefined) }
    ] }
  ];
  const requests = [];
  const app = await chooseModel(t, async () => ({ ok: true, value: { groups } }), {
    fetchBatch(body) {
      requests.push(body);
      return { ok: true, result: { items: body.sessionIds.map(sessionId => ({ sessionId, status: sessionId === "a" ? "success" : "failed" })) } };
    }
  });
  const picker = component(app.tree, "BulkChoiceDialog");
  const view = app.mountComponent(picker.type, picker.props);
  t.after(() => view.dispose());
  const radios = () => view.findAll(n => n.props?.type === "radio");
  const checked = () => radios().filter(n => n.props.checked).map(n => n.props.value);
  const confirm = () => view.find(n => n.type === "button" && text(n) === "确认更换");
  const select = i => {
    view.find(n => n.props?.["aria-haspopup"] === "listbox").props.onClick();
    view.render();
    view.findAll(n => n.props?.role === "option")[i].props.onClick();
    view.render();
  };
  assert.equal(radios().length, 0);
  select(0);
  assert.deepEqual(radios().map(n => n.props.value), ["low","medium","high","xhigh","max"]);
  assert.deepEqual(checked(), ["high"]);
  radios().find(n => n.props.value === "max").props.onChange();
  view.render();
  assert.deepEqual(checked(), ["max"]);
  select(1);
  assert.deepEqual(radios().map(n => n.props.value), ["low","medium"]);
  assert.deepEqual(checked(), ["medium"]);
  select(2);
  assert.equal(radios().length, 0);
  assert.equal(confirm().props.disabled, false);
  select(3);
  assert.deepEqual(checked(), []);
  assert.equal(confirm().props.disabled, true);
  select(0);
  assert.deepEqual(checked(), ["high"]);
  radios().find(n => n.props.value === "xhigh").props.onChange();
  view.render();
  confirm().props.onClick();
  await app.flush();
  const expected = { provider: "one", model: "shared", reasoningEffort: "xhigh" };
  assert.deepEqual(requests[0].payload, expected);
  const result = component(app.tree, "BatchResultDialog");
  assert.match(result.props.actionLabel, /xhigh/);
  result.props.onRetry(["b"]);
  await app.flush();
  const preview = component(app.tree, "BatchPreviewDialog");
  assert.match(preview.props.actionLabel, /xhigh/);
  preview.props.onExecute();
  await app.flush();
  assert.deepEqual(requests[1], { action: "model-select", sessionIds: ["b"], payload: expected });
});

test("#85: an older host rejecting the effort prompts a restart without retrying a different selection", async t => {
  const model = { id: "m", reasoning: { efforts: [{ id: "low" }], defaultEffort: "low" } };
  const calls = [];
  const app = await chooseModel(t, async () => ({ ok: true, value: { groups: [{ id: "p", models: [model] }] } }), {
    fetchBatch(body) {
      calls.push(body);
      return { ok: false, code: "bad-request", error: "Invalid model selection" };
    }
  });
  const picker = component(app.tree, "BulkChoiceDialog").props;
  picker.onApply(picker.options[0].value, "max");
  await app.flush();
  assert.equal(calls.length, 0);
  picker.onApply(picker.options[0].value, "low");
  await app.flush();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].payload.reasoningEffort, "low");
  assert.match(text(app.tree), /插件已更新，部分功能尚未生效，请重启 DSH 后重试。/);
});

for (const [language, error, restart] of [
  ["zh", "action 不支持: model-select", /插件已更新，部分功能尚未生效，请重启 DSH 后重试。/],
  ["en", "Unsupported action: model-select", /Restart DSH/],
  ["ru", "action не поддерживается: model-select", /Перезапустите DSH/]
]) {
  test("#85: 0.8.2 host without model-select offers a localized restart even without effort (" + language + ")", async t => {
    const groups = [{ id: "p", models: [{ id: "m" }] }];
    const calls = [];
    const app = await chooseModel(t, async () => ({ ok: true, value: { groups } }), {
      language,
      fetchBatch(body) { calls.push(body); return { ok: false, code: "bad-request", error }; }
    });
    const picker = component(app.tree, "BulkChoiceDialog").props;
    picker.onApply(picker.options[0].value);
    await app.flush();
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].payload, { provider: "p", model: "m" });
    const alert = app.find(n => n.props?.className === "sm-error")[0];
    assert.match(text(alert), restart);
    assert.equal(text(alert), app.t("error.operation", { message: app.t("bulk.model.restart") }));
    assert.ok(!text(alert).includes(error));
  });
}

test("#85: unrelated batch and model errors retain their original messages", async t => {
  for (const [action, code, error] of [
    ["model-select", "bad-request", "Invalid model selection"],
    ["model-select", "bad-request", "Unsupported action: preset-migrate"],
    ["model-select", "forbidden", "Unsupported action: model-select"],
    ["favorite", "bad-request", "Unsupported action: model-select"]
  ]) {
    const app = mountClient({ sessions, fetchBatch: () => ({ ok: false, code, error }) });
    t.after(() => app.dispose());
    await app.flush();
    await app.click("批量处理");
    const bar = () => component(app.tree, "BulkActionBar").props;
    bar().onSelectAll();
    await app.flush();
    bar().onAction(action, { provider: "p", model: "m" });
    await app.flush();
    const alert = app.find(n => n.props?.className === "sm-error")[0];
    assert.equal(text(alert), app.t("error.operation", { message: error }));
  }
});

test("#85: catalog failure or cancellation never submits or reopens a dialog", async t => {
  const app = await chooseModel(t, async () => ({ ok: false }));
  const picker = () => component(app.tree, "BulkChoiceDialog")?.props;
  assert.equal(picker().options.length, 0);
  assert.match(picker().emptyMessage, /不可用/);
  picker().onCancel();
  await app.flush();
  const late = Promise.withResolvers();
  app.ctx.remote.models.catalog = () => late.promise;
  component(app.tree, "BulkActionBar").props.onOpenModelDialog();
  await app.flush();
  picker().onCancel();
  await app.flush();
  late.resolve({ ok: true, value: { groups: [] } });
  await app.flush();
  assert.equal(picker(), undefined);
  assert.ok(!app.requests.some(r => r.url.endsWith("/batch")));
});

test("#85: a catalog timeout wins over a stale response", async t => {
  const late = Promise.withResolvers();
  const timers = new Map();
  const app = await chooseModel(t, () => late.promise, {
    setTimeout(fn, ms) { timers.set(fn,ms); return fn; },
    clearTimeout(fn) { timers.delete(fn); }
  });
  const timer = Array.from(timers.keys()).find(key => timers.get(key) === 12000);
  assert.ok(timer);
  timer();
  await app.flush();
  late.resolve({ ok: true, value: { groups: [{ id: "late", models: [{ id: "new" }] }] } });
  await app.flush();
  const picker = component(app.tree, "BulkChoiceDialog").props;
  assert.equal(picker.options.length, 0);
  assert.match(picker.emptyMessage, /不可用/);
});

for (const language of ["zh","en","ru"]) {
  test("paired actions and empty model catalogs are localized in " + language, async t => {
    const app = mountClient({ language, sessions });
    t.after(() => app.dispose());
    await app.flush();
    await app.clickLabel(app.t("panel.selectMode.aria"));
    const bar = () => component(app.tree, "BulkActionBar").props;
    bar().onSelectAll();
    await app.flush();
    const view = app.mountComponent(component(app.tree, "BulkActionBar").type, bar());
    t.after(() => view.dispose());
    const buttons = view.findAll(n => n.type === "button");
    for (const button of buttons) assert.doesNotMatch(text(button), /^(bulk|marks)\./);
    assert.deepEqual(buttons.slice(0, 2).map(text), [app.t("bulk.selectAllFiltered"), app.t("bulk.clear")]);
    const actions = buttons.filter(n => n.props.className?.split(" ").includes("sm-bulkBtn"));
    assert.equal(actions[9].props["aria-label"],app.t("bulk.clearPriority"));
    app.ctx.remote = { models: { catalog: async () => ({ ok: true, value: { groups: [] } }) } };
    actions[12].props.onClick();
    await app.flush();
    const dialog = component(app.tree, "BulkChoiceDialog");
    assert.equal(dialog.props.emptyMessage,app.t("bulk.model.empty"));
    assert.doesNotMatch(dialog.props.emptyMessage,/^bulk\./);
  });
}
