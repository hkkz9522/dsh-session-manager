import { test } from "node:test";
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { mountClient, nodes, text } from "./helpers/client-harness.mjs";

function scheduledClient(options = {}) {
  const timers = new Map();
  let nextId = 0;
  const app = mountClient({
    ...options,
    setTimeout(fn, ms) { timers.set(++nextId, { fn, ms }); return nextId; },
    clearTimeout(id) { timers.delete(id); }
  });
  app.runDelay = ms => {
    for (const [key, item] of [...timers]) if (item.ms === ms && timers.delete(key)) item.fn();
  };
  app.runAuto = async () => { app.runDelay(1500); app.runDelay(3500); await app.flush(); };
  return app;
}

test("auto-update: startup and panel share one delayed idle callback with a bounded deadline", async t => {
  const app = scheduledClient();
  t.after(() => app.dispose());
  let idle;
  app.window.requestIdleCallback = (fn, { timeout }) => { assert.equal(timeout, 3500); idle = fn; return 7; };
  const checks = () => app.requests.filter(r => r.url.includes("/update/check"));
  await app.flush();
  assert.equal(checks().length, 0);
  app.runDelay(1500);
  assert.equal(checks().length, 0);
  idle();
  await app.flush();
  assert.equal(checks().length, 1);
  assert.match(checks()[0].url, /auto=1/);
});

test("auto-update: disabling, unloading or a late idle callback cannot start a check", async () => {
  for (const action of ["disable", "unload"]) {
    const app = scheduledClient();
    let idle, cancelled;
    app.window.requestIdleCallback = fn => { idle = fn; return 17; };
    app.window.cancelIdleCallback = id => { cancelled = id; };
    app.runDelay(1500);
    if (action === "disable") app.exports.updateStore.setAutoCheck(false);
    else app.dispose();
    assert.equal(cancelled, 17);
    idle();
    assert.ok(!app.requests.some(r => r.url.includes("update/check")));
    if (action === "disable") app.dispose();
  }
});

const currentVersion = JSON.parse(readFileSync(new URL("../package.json", import.meta.url))).version;
const npmResult = { ok: true, result: { source: "npm", runningVersion: currentVersion, installedVersion: currentVersion, latestVersion: "9.8.7", hasUpdate: true } };
const status = async () => ({ ok: true, result: { status: "idle", currentVersion } });

test("auto-update: restore the badge across reload, ignore corrupt, future, outdated and other-source entries, allow manual refresh", async t => {
  let checks = 0;
  const make = (initialStorage = {}) => {
    const app = scheduledClient({ initialStorage, fetchUpdateStatus: status, fetchUpdateCheck: async () => { checks++; return npmResult; } });
    t.after(() => app.dispose());
    return app;
  };
  const key = "dsh-session-manager-update-cache-v1";
  const first = make();
  await first.runAuto();
  const raw = first.localStorage.getItem(key);
  assert.ok(raw);
  const cached = JSON.parse(raw);
  const next = make({ [key]: raw });
  await next.runAuto();
  assert.equal(checks, 1);
  assert.equal(next.exports.updateStore.state.status, "available");
  assert.equal(next.exports.updateStore.state.latestVersion, "9.8.7");
  await next.exports.updateStore.checkForUpdate({ manual: true });
  assert.equal(checks, 2);
  for (const invalid of ["{", ...[{ registry: "https://registry.npmmirror.com" }, { checkedAt: Date.now() + 86400000 }, { checkedAt: Date.now() - 86400000 }, { installedVersion: "0.0.1" }, { latestVersion: "not-a-version" }].map(p => JSON.stringify({ ...cached, ...p }))]) {
    const before = checks;
    await make({ [key]: invalid }).runAuto();
    assert.equal(checks, before + 1);
  }
});

test("auto-update: transport failure stays silent and never contacts npm from the client, including on reload", async t => {
  let calls = 0, direct = 0;
  const options = {
    fetchUpdateStatus: status,
    fetchUpdateCheck: async () => { calls++; throw new Error("HTTP 502: non-JSON API response"); },
    fetchNpmLatest: async () => { direct++; return { version: "9.8.7" }; }
  };
  const app = scheduledClient(options);
  t.after(() => app.dispose());
  await app.runAuto();
  assert.equal(calls, 1);
  assert.equal(direct, 0);
  assert.equal(app.exports.updateStore.state.status, "idle");
  assert.equal(app.exports.updateStore.state.dialogOpen, false);
  const key = "dsh-session-manager-update-cache-v1";
  const next = scheduledClient({ ...options, initialStorage: { [key]: app.localStorage.getItem(key) } });
  t.after(() => next.dispose());
  await next.runAuto();
  assert.equal(calls, 1);
  await next.exports.updateStore.checkForUpdate({ manual: true });
  assert.equal(calls, 2);
  assert.equal(next.exports.updateStore.state.status, "error");
});

test("auto-update: changing registries invalidates delayed replies and an older available version", async t => {
  const pending = Promise.withResolvers();
  const app = scheduledClient({ fetchUpdateStatus: status, fetchUpdateCheck: async () => pending.promise });
  t.after(() => { pending.resolve(npmResult); app.dispose(); });
  const s = app.exports.updateStore;
  await app.flush();
  const checking = s.maybeAutoCheck();
  s.setRegistry("registry.npmmirror.com");
  pending.resolve(npmResult);
  await checking;
  assert.equal(s.state.latestVersion, null);
  assert.equal(s.state.status, "idle");
  await s.maybeAutoCheck();
  assert.equal(s.state.status, "available");
  s.setRegistry("registry.npmjs.org");
  assert.equal(s.state.latestVersion, null);
  assert.equal(s.state.status, "idle");
});

test("automatic responses cannot replace a late Host recovery notice", async t => {
  const pending = Promise.withResolvers();
  const recovery = Promise.withResolvers();
  const app = scheduledClient({ fetchUpdateStatus: () => recovery.promise, fetchUpdateCheck: () => pending.promise });
  t.after(() => { recovery.resolve(); pending.resolve(npmResult); app.dispose(); });
  const s = app.exports.updateStore;
  const checking = s.maybeAutoCheck();
  recovery.resolve({ ok: true, result: { taskId: "broken", status: "recovery-required", error: "restore failed" } });
  await app.flush();
  assert.equal(s.state.status, "error");
  pending.resolve(npmResult);
  await checking;
  assert.equal(s.state.status, "error");
  assert.equal(s.state.dialogOpen, true);
  assert.match(s.state.error, /restore failed/);
});

test("an automatic request is bounded, and switching away aborts it even when the transport ignores cancellation", { timeout: 3000 }, async t => {
  const pending = Promise.withResolvers();
  let signal;
  const app = scheduledClient({ fetchUpdateStatus: status, fetchUpdateCheck: opts => {
    signal = opts.signal;
    return pending.promise;
  } });
  t.after(() => { pending.resolve(npmResult); app.dispose(); });
  const s = app.exports.updateStore;
  const checking = s.maybeAutoCheck();
  app.runDelay(4000);
  assert.equal(signal.aborted, true);
  await app.flush();
  assert.equal(s.state.status, "idle");
  assert.ok(s.lastFailedAt);
  await checking;
  const retry = s.checkForUpdate({ manual: true });
  s.setRegistry("registry.npmmirror.com");
  assert.equal(signal.aborted, true);
  await app.flush();
  assert.equal(s.state.status, "idle");
  pending.resolve(npmResult);
  await retry;
  assert.equal(s.state.latestVersion, null);
});

test("switching off checks and storage events leave no obsolete badge or pending callback", async t => {
  const app = scheduledClient({ fetchUpdateStatus: status, fetchUpdateCheck: async () => npmResult });
  t.after(() => app.dispose());
  const s = app.exports.updateStore;
  await app.runAuto();
  assert.equal(s.state.status, "available");
  app.localStorage.setItem("dsh-session-manager-registry", "registry.npmmirror.com");
  app.window.dispatchEvent({ type: "storage", key: "dsh-session-manager-registry" });
  assert.equal(s.state.latestVersion, null);
  app.localStorage.setItem("dsh-session-manager-auto-check", "false");
  app.window.dispatchEvent({ type: "storage", key: "dsh-session-manager-auto-check" });
  await app.runAuto();
  assert.equal(app.requests.filter(r => r.url.includes("/update/check")).length, 1);
});

test("auto-update: shouldAutoCheck logic covers 24h interval, 30m failure cooldown, available status, and autoCheck toggle", () => {
  const harness = mountClient();
  const { updateStore } = harness.exports;

  const now = 1000000000000;

  // 1. Initially enabled, no previous check -> should check
  updateStore.setAutoCheck(true);
  updateStore.state.status = "idle";
  updateStore.state.checkedAt = null;
  updateStore.lastFailedAt = null;
  assert.equal(updateStore.shouldAutoCheck(now), true, "Fresh startup should allow check");

  // 2. Successful check within 24 hours -> do NOT check
  updateStore.state.checkedAt = now - (2 * 60 * 60 * 1000); // 2 hours ago
  assert.equal(updateStore.shouldAutoCheck(now), false, "Within 24 hours should not check");

  // 3. Successful check older than 24 hours -> should check
  updateStore.state.checkedAt = now - (24 * 60 * 60 * 1000 + 1000); // 24 hours + 1s ago
  assert.equal(updateStore.shouldAutoCheck(now), true, "Older than 24 hours should check");

  // 4. Failed check within 30 minutes -> do NOT check
  updateStore.state.checkedAt = null;
  updateStore.lastFailedAt = now - (10 * 60 * 1000); // 10 minutes ago
  assert.equal(updateStore.shouldAutoCheck(now), false, "Within 30 min cooldown should not check");

  // 5. Failed check older than 30 minutes -> should check
  updateStore.lastFailedAt = now - (30 * 60 * 1000 + 1000); // 30 min + 1s ago
  assert.equal(updateStore.shouldAutoCheck(now), true, "After 30 min cooldown should allow check");

  // 6. When status is already 'available' (update found) -> do NOT check again
  updateStore.lastFailedAt = null;
  updateStore.state.checkedAt = null;
  updateStore.state.status = "available";
  assert.equal(updateStore.shouldAutoCheck(now), false, "When update already found should not re-check");

  // 7. When status is 'checking' or 'updating' -> do NOT check
  updateStore.state.status = "checking";
  assert.equal(updateStore.shouldAutoCheck(now), false, "When already checking should not duplicate");
  updateStore.state.status = "updating";
  assert.equal(updateStore.shouldAutoCheck(now), false, "When updating should not duplicate");

  // 8. When autoCheck is disabled -> do NOT check under any circumstance
  updateStore.state.status = "idle";
  updateStore.setAutoCheck(false);
  assert.equal(updateStore.shouldAutoCheck(now), false, "Disabled autoCheck must not check");

  harness.dispose();
});

test("auto-update: opening panel after >24 hours triggers silent update check", async () => {
  let checkCalls = 0;
  const harness = scheduledClient({
    fetchUpdateCheck: async () => {
      checkCalls++;
      return {
        ok: true,
        result: {
          currentVersion: "1.0.0",
          latestVersion: "1.0.0",
          hasUpdate: false
        }
      };
    }
  });

  const { updateStore, panelStore } = harness.exports;
  updateStore.setAutoCheck(true);
  updateStore.state.status = "idle";
  // Last checked 25 hours ago
  const yesterday = Date.now() - (25 * 60 * 60 * 1000);
  updateStore.state.checkedAt = yesterday;
  updateStore.lastFailedAt = null;

  checkCalls = 0;
  // Panel transitions from closed to open
  panelStore.open = false;
  panelStore.set(true);

  await harness.runAuto();
  assert.equal(checkCalls, 1, "Opening panel after >24h must trigger update check");
  assert.ok(updateStore.state.checkedAt > yesterday, "checkedAt must be updated after successful check");

  harness.dispose();
});

test("auto-update: repeatedly opening panel within 24 hours does not trigger duplicate checks", async () => {
  let checkCalls = 0;
  const harness = scheduledClient({
    fetchUpdateCheck: async () => {
      checkCalls++;
      return {
        ok: true,
        result: {
          currentVersion: "1.0.0",
          latestVersion: "1.0.0",
          hasUpdate: false
        }
      };
    }
  });

  const { updateStore, panelStore } = harness.exports;
  updateStore.setAutoCheck(true);
  updateStore.state.status = "idle";
  // Set checkedAt to 1 hour ago
  updateStore.state.checkedAt = Date.now() - (1 * 60 * 60 * 1000);
  updateStore.lastFailedAt = null;

  checkCalls = 0;
  // Open and close repeatedly
  panelStore.open = false;
  panelStore.set(true);
  panelStore.set(false);
  panelStore.set(true);

  await harness.runAuto();
  assert.equal(checkCalls, 0, "Repeated panel opens within 24 hours must not trigger checks");

  harness.dispose();
});

test("auto-update: panel re-render or switching tabs does not trigger duplicate checks", async () => {
  let checkCalls = 0;
  const harness = scheduledClient({
    workspaces: [{ id: "ws1", name: "Main", path: "/test", sessionIds: [] }],
    fetchUpdateCheck: async () => {
      checkCalls++;
      return {
        ok: true,
        result: {
          currentVersion: "1.0.0",
          latestVersion: "1.0.0",
          hasUpdate: false
        }
      };
    }
  });

  const { updateStore } = harness.exports;
  updateStore.setAutoCheck(true);
  updateStore.state.status = "idle";
  updateStore.state.checkedAt = Date.now();
  checkCalls = 0;

  // Switch tabs in panel
  const navTabs = nodes(harness.tree[0], n => n.type === "button" && n.props?.role === "tab");
  assert.ok(navTabs.length >= 2, "Tabs must be present");
  navTabs[1].props.onClick(); // switch to workspaces tab
  await harness.runAuto();

  navTabs[0].props.onClick(); // switch back to sessions tab
  await harness.runAuto();

  assert.equal(checkCalls, 0, "Tab switching must not trigger update checks");

  harness.dispose();
});

test("auto-update: failed check enforces 30m cooldown before re-attempting", async () => {
  let checkCalls = 0;
  const harness = scheduledClient({
    fetchUpdateCheck: async () => {
      checkCalls++;
      return {
        ok: false,
        error: "Network failure"
      };
    }
  });

  const { updateStore, panelStore } = harness.exports;
  updateStore.setAutoCheck(true);
  updateStore.state.status = "idle";
  updateStore.state.checkedAt = null;
  updateStore.lastFailedAt = Date.now() - (15 * 60 * 1000); // Failed 15 min ago

  checkCalls = 0;
  panelStore.open = false;
  panelStore.set(true);

  await harness.runAuto();
  assert.equal(checkCalls, 0, "Failed check within 30 min cooldown must not be retried on panel open");

  // After 30 minutes, it should retry
  updateStore.lastFailedAt = Date.now() - (31 * 60 * 1000);
  panelStore.open = false;
  panelStore.set(true);

  await harness.runAuto();
  assert.equal(checkCalls, 1, "Failed check after 30 min cooldown must be retried on panel open");

  harness.dispose();
});

test("auto-update: manual check is exempt from 24h and 30m restrictions but prevents concurrent duplicate requests", async () => {
  let checkCalls = 0;
  const harness = scheduledClient({
    fetchUpdateCheck: async () => {
      checkCalls++;
      return {
        ok: true,
        result: {
          currentVersion: "1.0.0",
          latestVersion: "1.1.0",
          hasUpdate: true
        }
      };
    }
  });

  const { updateStore } = harness.exports;
  updateStore.setAutoCheck(true);
  // Set checkedAt to 5 minutes ago and lastFailedAt to 5 minutes ago
  updateStore.state.checkedAt = Date.now() - (5 * 60 * 1000);
  updateStore.lastFailedAt = Date.now() - (5 * 60 * 1000);
  updateStore.state.status = "idle";

  checkCalls = 0;
  // Manual check succeeds despite recent check
  const res = await updateStore.checkForUpdate({ manual: true, openDialog: false });
  assert.equal(checkCalls, 1, "Manual check must bypass interval and cooldown restrictions");
  assert.equal(res.status, "available");

  // When status is 'checking', duplicate manual call returns immediately
  updateStore.state.status = "checking";
  const duplicate = await updateStore.checkForUpdate({ manual: true });
  assert.equal(checkCalls, 1, "Concurrent call must not initiate duplicate request");
  assert.equal(duplicate.status, "checking");

  harness.dispose();
});

test("auto-update: finding update does not open modal dialog and marks available status", async () => {
  const harness = scheduledClient({
    fetchUpdateCheck: async () => ({
      ok: true,
      result: {
        currentVersion: "1.0.0",
        latestVersion: "1.2.0",
        hasUpdate: true
      }
    })
  });

  const { updateStore, panelStore } = harness.exports;
  updateStore.setAutoCheck(true);
  updateStore.state.status = "idle";
  updateStore.state.dialogOpen = false;
  updateStore.state.checkedAt = null;

  // Auto check triggered via maybeAutoCheck
  await updateStore.maybeAutoCheck();
  assert.equal(updateStore.state.status, "available", "Status must be available");
  assert.equal(updateStore.state.latestVersion, "1.2.0");
  assert.equal(updateStore.state.dialogOpen, false, "Auto-check must be silent and NOT open dialog");

  // When update is found, subsequent panel opens do not duplicate check
  assert.equal(updateStore.shouldAutoCheck(), false, "Already available status should not trigger check again");

  harness.dispose();
});

test("auto-update: request timeout aborts and enters 30m failure cooldown", async () => {
  let passedSignal = null;
  const harness = scheduledClient({
    fetchUpdateCheck: async (options) => {
      passedSignal = options?.signal;
      const err = new Error("检查更新超时");
      err.name = "AbortError";
      throw err;
    }
  });

  const { updateStore } = harness.exports;
  updateStore.setAutoCheck(true);
  updateStore.state.status = "idle";
  updateStore.state.checkedAt = null;
  updateStore.lastFailedAt = null;

  const now = Date.now();
  await updateStore.checkForUpdate({ manual: true, openDialog: false });

  assert.ok(passedSignal, "AbortSignal must be forwarded in fetch options");
  assert.equal(updateStore.state.status, "error", "Must transition to error on timeout");
  assert.equal(updateStore.state.error, "检查更新超时", "Error message must indicate timeout");
  assert.ok(updateStore.lastFailedAt >= now, "lastFailedAt must be recorded");

  // Subsequent auto-checks must be blocked within 30 min cooldown
  assert.equal(updateStore.shouldAutoCheck(now + 1000), false, "Must enter 30-minute failure cooldown");

  harness.dispose();
});

test("auto-update: panel open triggers exactly one update check without duplicate entry", async () => {
  let checkCalls = 0;
  const harness = scheduledClient({
    fetchUpdateCheck: async () => {
      checkCalls++;
      return {
        ok: true,
        result: {
          currentVersion: "1.0.0",
          latestVersion: "1.0.0",
          hasUpdate: false
        }
      };
    }
  });

  const { updateStore, panelStore } = harness.exports;
  updateStore.setAutoCheck(true);
  updateStore.state.status = "idle";
  updateStore.state.checkedAt = Date.now() - (25 * 60 * 60 * 1000); // 25 hours ago
  updateStore.lastFailedAt = null;

  checkCalls = 0;
  // Opening panel triggers check
  panelStore.open = false;
  panelStore.set(true);

  await harness.runAuto();
  assert.equal(checkCalls, 1, "Opening panel must trigger exactly 1 update check");

  // Additional re-render of panel must not trigger a second check
  await harness.runAuto();
  assert.equal(checkCalls, 1, "No duplicate check should be triggered after mount/render");

  harness.dispose();
});
