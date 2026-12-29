import { test } from "node:test";
import assert from "node:assert/strict";
import { mountClient, nodes, text } from "./helpers/client-harness.mjs";

const old = "0.8.6";
const target = "0.8.7";
const completed = { status: "completed", taskId: "install-A", application: "applied",
  targetVersion: target, runningVersion: old, installedVersion: target };
const response = result => ({ ok: true, result });

async function fixture(t, overrides = {}) {
  const app = mountClient({
    primitives: { Tooltip() {} },
    fetchUpdateInstall: () => response({ taskId: completed.taskId, application: "applied", version: target }),
    fetchUpdateStatus: (_opts, url) => response(url.includes("?") ? completed : { status: "idle", runningVersion: old }),
    ...overrides
  });
  t.after(() => app.dispose());
  await app.flush();
  const store = app.exports.updateStore;
  const start = () => {
    Object.assign(store.state, { status: "available", latestVersion: target });
    return store.startUpdate();
  };
  const notice = key => app.t("update.done." + key, { from: old, to: target });
  const render = component => {
    const view = app.mountComponent(component, { t: app.t });
    t.after(() => view.dispose());
    return text(view.tree);
  };
  const checks = () => app.requests.filter(r => r.url.includes("/update/status?"));
  return { app, store, start, notice, render, checks };
}

for (const language of ["zh", "en", "ru"]) {
  test("update: recheck the returned task and keep the real running version in all notices / " + language, async t => {
    const { app, store, start, notice, render, checks } = await fixture(t, { language });
    const outcome = await start();
    await app.flush();
    assert.equal(outcome.application, "restart-required");
    assert.equal(checks().length, 1);
    assert.ok(checks()[0].url.endsWith("taskId=install-A"));
    assert.equal(checks()[0].options.cache, "no-store");
    assert.equal(store.state.runningVersion, old);
    assert.equal(store.state.currentVersion, old);
    assert.equal(store.state.installedVersion, target);
    const dialog = render(app.exports.UpdateDialog);
    assert.ok(dialog.includes(notice("restart")));
    assert.ok(!dialog.includes(notice("applied")));
    const tip = app.find(n => n.type?.name === "Tooltip" &&
      nodes(n, el => el.props?.className?.includes("sm-panelHeaderWhale")).length)[0];
    assert.equal(tip.props.label, notice("restart"));
    assert.ok(render(app.exports.SessionManagerSettingsCard).includes(notice("restart")));
    assert.equal(app.requests.filter(r => r.url.endsWith("/update/install")).length, 1);
    assert.ok(!app.requests.some(r => r.url.includes("/update/check")));
  });
}

test("update: matching live and installed versions take precedence over the initial restart hint", async t => {
  const { app, store, start, notice, render } = await fixture(t, {
    fetchUpdateInstall: () => response({ taskId: "install-A", application: "restart-required", version: target }),
    fetchUpdateStatus: (_, url) => response(url.includes("?") ?
      { ...completed, application: "restart-required", runningVersion: target } : { status: "idle", runningVersion: old })
  });
  assert.equal((await start()).application, "applied");
  assert.equal(store.state.runningVersion, target);
  assert.equal(store.state.installedVersion, target);
  assert.ok(render(app.exports.UpdateDialog).includes(notice("applied")));
});

test("update: adopted task uses its own completion snapshot and never reinstalls", async t => {
  const { store, start, checks } = await fixture(t, {
    fetchUpdateInstall: () => ({ ok: false, code: "update-in-progress", taskId: completed.taskId }),
    setTimeout: (fn, ms) => setTimeout(fn, ms === 1500 ? 0 : ms), clearTimeout
  });
  await start();
  assert.equal(checks().length, 1);
  assert.equal(store.state.taskId, completed.taskId);
  assert.equal(store.state.application, "restart-required");
  assert.equal(store.state.runningVersion, old);
});

test("update: an acknowledged task still shows a pending restart in settings without reopening the dialog", async t => {
  const { store, render, app, notice } = await fixture(t, {
    initialStorage: { "dsh-sm-ack-task": completed.taskId },
    fetchUpdateStatus: () => response(completed)
  });
  assert.equal(store.state.dialogOpen, false);
  assert.equal(store.state.runningVersion, old);
  assert.equal(store.state.installedVersion, target);
  assert.ok(render(app.exports.SessionManagerSettingsCard).includes(notice("restart")));
});

test("update: a failed or hung post-install check cannot report immediate activation", { timeout: 3000 }, async t => {
  const pending = Promise.withResolvers();
  let deadline, signal;
  const { app, store, start } = await fixture(t, {
    setTimeout(fn, ms) { if (ms === 8000) deadline = fn; return 42; },
    clearTimeout() {},
    fetchUpdateStatus: (options, url) => {
      if (!url.includes("?")) return response({ status: "idle", runningVersion: old });
      signal = options.signal;
      return pending.promise;
    }
  });
  t.after(() => pending.resolve(response(completed)));
  const updating = start();
  await app.flush();
  assert.ok(signal && deadline);
  assert.equal(store.state.status, "updating");
  deadline();
  await updating;
  assert.equal(signal.aborted, true);
  assert.equal(store.state.status, "done");
  assert.equal(store.state.application, "restart-required");
  assert.equal(store.state.runningVersion, old);
  pending.resolve(response({ ...completed, runningVersion: target }));
  await app.flush();
  assert.equal(store.state.runningVersion, old);
  assert.equal(app.requests.filter(r => r.url.endsWith("/update/install")).length, 1);
});

test("update: an unfinished or rolled-back task does not install its target just by recording it", async t => {
  for (const status of ["installing", "rolled-back", "recovery-required"]) {
    const { store } = await fixture(t, { fetchUpdateStatus: () =>
      response({ taskId: "pending", status, currentVersion: old, targetVersion: target }) });
    assert.notEqual(store.state.installedVersion, target);
    assert.equal(store.state.runningVersion, old);
    assert.notEqual(store.state.application, "applied");
  }
});

test("update: active and disk versions matching the wrong build do not prove success", async t => {
  const { store, start } = await fixture(t, { fetchUpdateStatus: (_, url) => response(url.includes("?")
    ? { ...completed, installedVersion: old } : { status: "idle", runningVersion: old }) });
  await start();
  assert.equal(store.state.status, "error");
  assert.equal(store.state.latestVersion, null, "the next retry must check again before installing");
  assert.notEqual(store.state.application, "applied");
});

test("update: a stalled install is reconciled by task id without a second POST", { timeout: 3000 }, async t => {
  const pending = Promise.withResolvers();
  let deadline, taskId;
  const { app, store, start, checks } = await fixture(t, {
    setTimeout(fn, ms) {
      if (ms === 90000) deadline = fn;
      if (ms === 1500) queueMicrotask(fn);
      return 42;
    },
    clearTimeout() {},
    fetchUpdateInstall(body) { taskId = body.taskId; return pending.promise; },
    fetchUpdateStatus: (_, url) => response(url.includes("?") ? { ...completed, taskId } : { status: "idle", runningVersion: old })
  });
  t.after(() => pending.resolve(response({ application: "applied", taskId, version: target })));
  const updating = start();
  await app.flush();
  assert.ok(deadline);
  deadline();
  await updating;
  assert.equal(store.state.application, "restart-required");
  assert.equal(checks().length, 1);
  assert.ok(checks()[0].url.endsWith("taskId=" + taskId));
  const requests = app.requests.filter(r => r.url.endsWith("/update/install"));
  assert.equal(requests.length, 1);
  assert.ok(requests[0].options.signal.aborted);
});

test("update: a superseded verification result cannot confirm an unrelated task", async t => {
  const { store, start } = await fixture(t, {
    fetchUpdateStatus: (_, url) => response(url.includes("?") ?
      { ...completed, status: "superseded", activeTaskId: "install-B", runningVersion: target } : { status: "idle" })
  });
  await start();
  assert.equal(store.state.status, "error");
  assert.notEqual(store.state.application, "applied");
  assert.match(store.state.error, /已被其他操作覆盖/);
});
