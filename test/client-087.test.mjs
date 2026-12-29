import { test } from "node:test";
import assert from "node:assert/strict";
import { mountClient, nodes, text } from "./helpers/client-harness.mjs";

const ok = subagentCount => ({ ok: true, result: { subagentCount, previewToken: "verified" } });

async function openPreview(t, entry, language = "zh") {
  const requests = [];
  let menu, sidebar, timeout;
  const app = mountClient({
    language, current: "a", sessions: [{ id: "a", displayTitle: "Alpha", running: entry === "sidebar" }],
    contextMenus: { register(value) { menu = value; return () => {}; } },
    setTimeout(fn, ms) { if (ms === 20000) timeout = fn; return 1; },
    clearTimeout() {},
    fetchDeletePreview(options) {
      const gate = Promise.withResolvers();
      requests.push({ ...gate, signal: options.signal });
      return gate.promise; // Deliberately ignore abort to exercise late responses.
    }
  });
  t.after(() => {
    sidebar?.dispose();
    app.dispose();
    for (const gate of requests) gate.resolve({ ok: false });
  });
  await app.flush();
  if (entry === "bulk") {
    await app.clickLabel("进入批量管理模式");
    app.control("选择 Alpha").props.onChange({});
    await app.flush();
    app.find(n => n.type?.name === "BulkActionBar")[0].props.onAction("delete", null, true);
  } else if (entry === "sidebar") {
    app.exports.panelStore.set(false);
    const slot = app.registered.get("session-manager-sidebar-delete");
    sidebar = app.mountComponent(slot.component, { ...slot.options.inject(), t: app.t });
    menu.resolve({ sessionId: "a", displayTitle: "Alpha" })[0].run();
    sidebar.render();
  } else if (entry === "header") {
    await app.mountHeader("a");
    await app.clickHeader(app.t("row.delete"));
  } else {
    await app.clickLabel(app.t("row.delete") + ": Alpha");
  }
  const snapshot = async () => {
    await app.flush();
    const tree = sidebar?.render() ?? (entry === "header" ? app.headerTree : app.tree);
    const dialog = nodes(tree, n => ["ConfirmDialog", "BatchPreviewDialog"].includes(n.type?.name))[0];
    const view = app.mountComponent(dialog.type, dialog.props);
    try {
      const footer = view.find(n => n.props?.className === "sm-nativeDialogFooter");
      const buttons = nodes(footer, n => n.type === "button");
      assert.equal(buttons.length, 2, "only cancel and confirm belong in the footer");
      const status = view.find(n => n.props?.role === "status");
      assert.ok(status, "announce only the current preview");
      const reserve = nodes(view.tree, n => n.props?.className?.includes("sm-deleteReserve"));
      assert.ok(reserve.length && reserve.every(n => n.props["aria-hidden"] === true));
      const warning = view.find(n => n.props?.className?.includes("sm-bulkDialogWarn"));
      assert.ok(text(warning).includes(app.t("bulk.dialog.warning.delete")));
      return {
        status: text(status), warning: text(warning), confirm: buttons[1].props,
        reserve: reserve.map(text), details: view.find(n => n.type === "details"),
        retry: view.find(n => n.type === "button" && text(n) === app.t("confirm.delete.previewRetry"))
      };
    } finally { view.dispose(); }
  };
  return { app, requests, snapshot, expire: () => timeout() };
}

test("#94 the injected stylesheet overlays inaccessible samples only in the delete warning", t => {
  const app = mountClient();
  t.after(() => app.dispose());
  const css = app.styleTags.map(tag => tag.textContent).join("\n");
  assert.match(css, /\.sm-deleteStatus\{[^}]*display:grid/);
  assert.match(css, /\.sm-deleteStatus>\*\{[^}]*grid-area:1\/1/);
  assert.match(css, /\.sm-deleteReserve\{[^}]*visibility:hidden[^}]*pointer-events:none/);
  assert.match(css, /\.sm-deleteDiagnostics\{[^}]*max-height:[^}]*overflow:auto/);
  for (const name of ["ConfirmDialog", "BatchPreviewDialog"]) {
    const dialog = app.mountComponent(app.exports[name], { open: true, warning: "Other action" });
    t.after(() => dialog.dispose());
    assert.equal(text(dialog.find(n => n.props?.className?.includes("sm-bulkDialogWarn"))), "Other action");
    assert.equal(nodes(dialog.tree, n => n.props?.className?.includes("sm-deleteReserve")).length, 0);
  }
});

for (const [entry, language, count] of [
  ["panel", "zh", 0], ["panel", "en", 0], ["panel", "ru", 0],
  ["header", "en", 1], ["sidebar", "zh", 12345], ["bulk", "zh", 1]
]) {
  test(`#94 ${entry} / ${language} reserves every preview state before receiving count ${count}`, async t => {
    const { app, requests, snapshot } = await openPreview(t, entry, language);
    const pending = await snapshot();
    assert.equal(pending.status, app.t("confirm.delete.previewLoading"));
    assert.ok(pending.reserve.includes(pending.status));
    assert.ok(pending.reserve.includes(app.t("confirm.delete.noSubagents")));
    assert.ok(pending.reserve.includes(app.t("confirm.delete.subagents", { count: "8888888888" })));
    assert.ok(pending.reserve.some(s => s.includes(app.t("confirm.delete.previewRetry"))));
    assert.equal(pending.confirm.disabled, true);
    pending.confirm.onClick();
    assert.equal(requests.length, 1);
    requests[0].resolve(ok(count));
    const ready = await snapshot();
    assert.deepEqual(ready.reserve, pending.reserve);
    assert.equal(ready.confirm.disabled, false);
    const message = count ? app.t("confirm.delete.subagents", { count }) : app.t("confirm.delete.noSubagents");
    assert.ok(message && message !== "confirm.delete.noSubagents");
    assert.equal(ready.status, message);
    if (entry === "sidebar") assert.ok(ready.warning.includes(app.t("confirm.delete.running")));
    assert.ok(!app.requests.some(r => /\/(delete|batch)$/.test(r.url)));
  });
}

test("#94 grouped scan errors keep the count visible and paths folded", async t => {
  const { requests, snapshot } = await openPreview(t, "panel");
  await snapshot();
  requests[0].resolve({ ok: false, scanIssues: { count: 12, details: ["bad-record"] } });
  const failed = await snapshot();
  const summary = nodes(failed.details, n => n.type === "summary")[0];
  assert.match(text(summary), /12/);
  assert.ok(!text(summary).includes("bad-record"));
  assert.ok(text(failed.details).includes("bad-record"));
  assert.equal(failed.confirm.disabled, true);
});

for (const entry of ["panel", "bulk"]) {
  test(`#94 ${entry} distinguishes server timeouts and discards whitespace-only credentials`, async t => {
    const { requests, snapshot } = await openPreview(t, entry);
    await snapshot();
    requests[0].resolve({ ok: false, code: "delete-preview-timeout", error: "server timeout" });
    const timedOut = await snapshot();
    assert.match(text(nodes(timedOut.details, n => n.type === "summary")[0]), /超时/);
    assert.equal(timedOut.confirm.disabled, true);
    timedOut.retry.props.onClick();
    await snapshot();
    requests[1].resolve({ ok: true, result: { subagentCount: 0, previewToken: " " } });
    const invalid = await snapshot();
    assert.equal(invalid.confirm.disabled, true);
    assert.ok(!invalid.status.includes("未发现"));
  });

  test(`#94 ${entry} keeps diagnostics collapsed, rejects missing tokens and waits for retry`, async t => {
    const { app, requests, snapshot } = await openPreview(t, entry);
    const pending = await snapshot();
    const path = "broken/" + "a".repeat(1000);
    requests[0].resolve({ ok: false, error: path });
    const failed = await snapshot();
    assert.deepEqual(failed.reserve, pending.reserve);
    assert.ok(failed.details && !failed.details.props.open && text(failed.details).includes(path));
    assert.equal(failed.confirm.disabled, true);
    failed.retry.props.onClick();
    assert.equal((await snapshot()).status, pending.status);
    requests[1].resolve({ ok: true, result: { subagentCount: 0 } });
    const invalid = await snapshot();
    assert.equal(invalid.confirm.disabled, true);
    assert.ok(!invalid.status.includes(app.t("confirm.delete.noSubagents")));
    invalid.retry.props.onClick();
    await app.flush();
    requests[2].resolve(ok(0));
    const ready = await snapshot();
    assert.equal(ready.status, app.t("confirm.delete.noSubagents"));
    assert.equal(ready.confirm.disabled, false);
    assert.deepEqual(ready.reserve, pending.reserve);
  });

  test(`#94 ${entry} timeout is final even if the aborted preview resolves successfully`, async t => {
    const { requests, snapshot, expire } = await openPreview(t, entry);
    const pending = await snapshot();
    expire();
    assert.ok(requests[0].signal.aborted);
    const failed = await snapshot();
    assert.match(failed.status, /超时/);
    assert.deepEqual(failed.reserve, pending.reserve);
    requests[0].resolve(ok(0));
    const late = await snapshot();
    assert.equal(late.confirm.disabled, true);
    assert.equal(late.status, failed.status);
    late.retry.props.onClick();
    await snapshot();
    requests[1].resolve(ok(2));
    assert.equal((await snapshot()).confirm.disabled, false);
  });
}
