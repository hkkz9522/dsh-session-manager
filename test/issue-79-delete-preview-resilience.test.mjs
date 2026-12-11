/**
 * Regression coverage for Issue #79:
 *   "delete-preview can hang indefinitely and block other sessions (0.7.13)"
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { zstdCompressSync } from "node:zlib";
import { Readable } from "node:stream";
import { encodeFsSessionSegment, encodeProjectSegment } from "../lib/session-files.js";
import { apply, inject as pluginInject, scanSessionHeaders } from "../lib/index.js";
import { mountPlugin } from "./helpers/plugin-harness.mjs";
import { mountClient, nodes, text } from "./helpers/client-harness.mjs";

const frame = body => zstdCompressSync(Buffer.from(body));

async function createHostFixture(t, options = {}) {
  const home = await fs.mkdtemp(join(tmpdir(), "dsh-issue79-test-"));
  t.after(async () => {
    const rel = relative(resolve(tmpdir()), resolve(home));
    assert.ok(rel.startsWith("dsh-issue79-test-") && !rel.includes(sep));
    await fs.rm(home, { recursive: true, force: true });
  });
  await fs.mkdir(join(home, "sessions"), { recursive: true });

  const state = {
    archivedSessionIds: [],
    workspaces: [{ id: "ws1", sessionIds: ["s1"] }]
  };
  const entity = {
    id: "ws1",
    title: "ws1",
    path: join(home, "ws1"),
    get record() { return state.workspaces[0]; },
    get sessionIds() { return this.record.sessionIds; },
    async attachSession(id) { if (!this.sessionIds.includes(id)) this.record.sessionIds.push(id); },
    async detachSession(id) { this.record.sessionIds = this.record.sessionIds.filter(x => x !== id); },
  };
  const registry = {
    list: () => [entity],
    requireState: () => state,
    setState: async () => {},
    enqueueOperation: async op => op(),
    headers: new Map(),
    sessionPaths: new Map(),
    invalidSessionPaths: new Map(),
  };

  let sessionRootLookups = 0;
  const warnings = [];
  const defaultList = async () => [{ header: { id: "s1", version: 3, cwd: entity.path } }];
  const persistence = {
    list: options.persistenceList || defaultList,
    locate(h) {
      return {
        path: join(home, "sessions", encodeProjectSegment(h.cwd || entity.path), encodeFsSessionSegment(h.id), "session.v3.jsonl.zstd"),
        version: h.version ?? 3
      };
    }
  };

  async function writeSession(header, { projectDir, sessionDir, filename = "session.v3.jsonl.zstd" } = {}) {
    const pDir = projectDir ?? encodeProjectSegment(header.cwd || entity.path);
    const sDir = sessionDir ?? encodeFsSessionSegment(header.id);
    const full = join(home, "sessions", pDir, sDir, filename);
    await fs.mkdir(dirname(full), { recursive: true });
    await fs.writeFile(full, frame(JSON.stringify(header) + "\n"));
    return full;
  }

  const plugin = mountPlugin({
    dshHomePath: (seg) => {
      if (seg === "sessions") sessionRootLookups += 1;
      return join(home, seg);
    },
    config: options.config || {},
    logger: { info() {}, warn(m) { warnings.push(m); }, debug() {} },
    workspaceRegistry: registry,
    sessions: { list: () => [], get: () => undefined, remove: () => {}, refresh: async () => {} },
    agents: { get: () => undefined },
    sessionPersistence: persistence,
    emit() {}
  });

  return {
    home,
    entity,
    persistence,
    plugin,
    warnings,
    writeSession,
    getSessionRootLookups: () => sessionRootLookups
  };
}

test("delete-preview times out with 504 delete-preview-timeout and diagnostics when persistence.list hangs", async (t) => {
  let unblock;
  const blocker = new Promise(resolve => { unblock = resolve; });
  const fx = await createHostFixture(t, {
    config: { deletePreviewTimeoutMs: 40 },
    persistenceList: async () => {
      await blocker;
      return [];
    }
  });
  t.after(() => unblock());

  const res = await fx.plugin.request("/delete-preview?sessionId=s1", null, "GET");
  assert.equal(res.status, 504);
  assert.equal(res.data.ok, false);
  assert.equal(res.data.code, "delete-preview-timeout");
  assert.equal(res.data.stage, "persistence-list");
  assert.equal(typeof res.data.elapsedMs, "number");
  assert.match(res.data.error, /超时|Timed out|Превышено/);
});

test("delete-preview fails fast without scanning disk directories when persistence.list throws", async (t) => {
  const fx = await createHostFixture(t, {
    persistenceList: async () => {
      throw new Error("simulated index hang recovery failure");
    }
  });
  await fx.writeSession({ id: "orphan-disk", version: 3, cwd: fx.entity.path }, {
    sessionDir: "orphan-disk"
  });

  const res = await fx.plugin.request("/delete-preview?sessionId=s1", null, "GET");
  assert.equal(res.status, 500);
  assert.equal(res.data.ok, false);
  assert.equal(res.data.stage, "persistence-list");
  assert.match(res.data.error, /simulated index hang recovery failure/);
  assert.equal(fx.getSessionRootLookups(), 0, "must not fall back to scanning disk when persistence.list already broke completeness");
});

test("concurrent /delete-preview calls coalesce onto a single-flight header scan", async (t) => {
  let listCalls = 0;
  let releaseList;
  const gate = new Promise(resolve => { releaseList = resolve; });
  const fx = await createHostFixture(t, {
    persistenceList: async () => {
      listCalls += 1;
      await gate;
      return [{ header: { id: "s1", version: 3, cwd: fx.entity.path } }];
    }
  });
  await fx.writeSession({ id: "s1", version: 3, cwd: fx.entity.path });

  const p1 = fx.plugin.request("/delete-preview?sessionId=s1", null, "GET");
  const p2 = fx.plugin.request("/delete-preview?sessionId=s1", null, "GET");
  await Promise.resolve();
  releaseList();
  const [r1, r2] = await Promise.all([p1, p2]);

  assert.equal(listCalls, 1, "concurrent /delete-preview calls must coalesce onto one in-flight scan");
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);
  assert.ok(r1.data.result.previewToken);
  assert.ok(r2.data.result.previewToken);
  assert.notEqual(r1.data.result.previewToken, r2.data.result.previewToken);
});

test("scanSessionHeaders reuses stat-validated diskHeaderCache entries and invalidates when file changes", async (t) => {
  const fx = await createHostFixture(t);
  const orphanPath = await fx.writeSession(
    { id: "orphan-cached", version: 3, cwd: fx.entity.path, title: "before" },
    { sessionDir: "orphan-cached" }
  );

  const cache = new Map();
  const first = await scanSessionHeaders(fx.persistence, seg => join(fx.home, seg), { diskHeaderCache: cache });
  assert.equal(first.complete, true);
  assert.equal(cache.size, 1);
  assert.equal(first.headers.find(h => h.id === "orphan-cached")?.title, "before");

  // Tamper cached title in-memory while keeping file stat identical -> verifies cache hit returns cached entry without re-reading disk.
  const cachedRecord = cache.get(orphanPath);
  assert.ok(cachedRecord);
  cache.set(orphanPath, { ...cachedRecord, header: { ...cachedRecord.header, title: "from-cache" } });
  const second = await scanSessionHeaders(fx.persistence, seg => join(fx.home, seg), { diskHeaderCache: cache });
  assert.equal(second.headers.find(h => h.id === "orphan-cached")?.title, "from-cache");

  // Update file + advance mtime so cache invalidates and re-reads fresh disk header.
  await fs.writeFile(orphanPath, frame(JSON.stringify({ id: "orphan-cached", version: 3, cwd: fx.entity.path, title: "after-disk" }) + "\n"));
  const future = new Date(Date.now() + 5000);
  await fs.utimes(orphanPath, future, future);
  const third = await scanSessionHeaders(fx.persistence, seg => join(fx.home, seg), { diskHeaderCache: cache });
  assert.equal(third.headers.find(h => h.id === "orphan-cached")?.title, "after-disk");
});

test("delete-preview error includes the failing session file path for diagnostics", async (t) => {
  const fx = await createHostFixture(t);
  const corruptDir = join(fx.home, "sessions", encodeProjectSegment(fx.entity.path), "broken-orphan");
  await fs.mkdir(corruptDir, { recursive: true });
  const corruptFile = join(corruptDir, "session.v3.jsonl.zstd");
  await fs.writeFile(corruptFile, Buffer.from("not-valid-zstd"));

  const res = await fx.plugin.request("/delete-preview?sessionId=s1", null, "GET");
  assert.equal(res.status, 500);
  assert.equal(res.data.ok, false);
  assert.ok(res.data.error.includes(corruptFile), `expected error to include ${corruptFile}; got ${res.data.error}`);
});

test("client disconnect aborts an in-flight /delete-preview without delaying follow-up work", async (t) => {
  let unblockList;
  const listBlocker = new Promise(resolve => { unblockList = resolve; });
  const fx = await createHostFixture(t, {
    config: { deletePreviewTimeoutMs: 5000 },
    persistenceList: async () => {
      await listBlocker;
      return [{ header: { id: "s1", version: 3, cwd: fx.entity.path } }];
    }
  });
  t.after(() => unblockList());

  const reqHandle = fx.plugin.openRequest("/delete-preview?sessionId=s1", null, "GET");
  await Promise.resolve();
  reqHandle.disconnect();
  const res = await reqHandle.promise;
  assert.equal(res.status, undefined, "disconnected client must not receive a late write");
});

test("client useDeletePreview aborts on dialog cancel and retries cleanly after timeout/error", async () => {
  const seenSignals = [];
  let previewAttempt = 0;
  let scheduledTimer = null;

  const app = mountClient({
    sessions: [{ id: "s1", displayTitle: "Test Session" }],
    setTimeout(fn, ms) {
      scheduledTimer = { fn, ms };
      return 42;
    },
    clearTimeout() {},
    fetchDeletePreview: async (options) => {
      previewAttempt += 1;
      seenSignals.push(options?.signal);
      if (previewAttempt === 1) {
        return await new Promise((_resolve, reject) => {
          options?.signal?.addEventListener?.("abort", () => reject(Object.assign(new Error("Aborted"), { name: "AbortError" })), { once: true });
        });
      }
      if (previewAttempt === 2) {
        return await new Promise((_resolve, reject) => {
          options?.signal?.addEventListener?.("abort", () => reject(Object.assign(new Error("Aborted"), { name: "AbortError" })), { once: true });
        });
      }
      return { ok: true, result: { subagentCount: 1, previewToken: "tok-after-retry" } };
    }
  });

  try {
    await app.flush();
    // 1. Open delete confirm dialog -> starts preview #1 -> cancel immediately -> aborts signal
    const rowDeleteBtn = nodes(app.tree, n => n.type === "button" && n.props?.["aria-label"]?.startsWith("删除会话:"))[0];
    assert.ok(rowDeleteBtn);
    rowDeleteBtn.props.onClick({ stopPropagation() {} });
    await app.flush();
    assert.equal(seenSignals.length, 1);
    assert.equal(seenSignals[0]?.aborted, false);

    const dlg1El = nodes(app.tree, n => n.type?.name === "ConfirmDialog" && n.props?.open)[0];
    assert.ok(dlg1El, "ConfirmDialog must open");
    dlg1El.props.onCancel();
    await app.flush();
    assert.equal(seenSignals[0]?.aborted, true, "closing dialog must abort in-flight delete-preview request");

    // 2. Re-open -> trigger client timeout -> shows timeout text + Retry button -> click Retry -> succeeds
    rowDeleteBtn.props.onClick({ stopPropagation() {} });
    await app.flush();
    assert.equal(seenSignals.length, 2);
    assert.ok(scheduledTimer && scheduledTimer.ms >= 15000);
    scheduledTimer.fn();
    await app.flush();

    assert.equal(seenSignals[1]?.aborted, true, "client timeout must abort the stalled request");
    const dlg2El = nodes(app.tree, n => n.type?.name === "ConfirmDialog" && n.props?.open)[0];
    assert.ok(dlg2El, "ConfirmDialog must stay open on timeout");
    assert.match(dlg2El.props.warning, /超时/);
    assert.equal(typeof dlg2El.props.onRetry, "function");

    const dlg2Mounted = app.mountComponent(dlg2El.type, dlg2El.props);
    try {
      const retryBtn = dlg2Mounted.find(n => n.type === "button" && text(n) === app.t("confirm.delete.previewRetry"));
      assert.ok(retryBtn, "Retry button must render when preview fails");
      retryBtn.props.onClick();
    } finally {
      dlg2Mounted.dispose();
    }
    await app.flush();

    assert.equal(previewAttempt, 3);
    const dlg3El = nodes(app.tree, n => n.type?.name === "ConfirmDialog" && n.props?.open)[0];
    assert.equal(dlg3El.props.confirmDisabled, false, "retry success must re-enable confirmation");
  } finally {
    app.dispose();
  }
});

test("Cordis strict inject proxy: delete-preview never reads uninjected ctx.config and respects 2nd-arg config", async (t) => {
  const fx = await createHostFixture(t);
  await fx.writeSession({ id: "s1", version: 3, cwd: fx.entity.path });
  const allowed = new Set([
    ...pluginInject,
    "get",
    "logger",
    "effect",
    "on",
    "emit",
    "parallel",
    "waterfall",
    "dshHomePath"
  ]);

  function mountStrict(explicitConfig, persistenceList = fx.persistence.list) {
    let routeHandler;
    const services = {
      webServer: { register(route) { routeHandler = route.handler; } },
      workspaceRegistry: {
        list: () => [fx.entity],
        requireState: () => ({ archivedSessionIds: [], workspaces: [{ id: "ws1", sessionIds: ["s1"] }] }),
        setState: async () => {},
        enqueueOperation: async op => op(),
        headers: new Map(),
        sessionPaths: new Map(),
        invalidSessionPaths: new Map()
      },
      sessions: { list: () => [], get: () => undefined, remove: () => {}, refresh: async () => {} },
      agents: { get: () => undefined },
      sessionPersistence: { ...fx.persistence, list: persistenceList },
      agentPresets: undefined,
      connection: { admit: () => ({ peer: { principal: { kind: "owner" } } }), requestRejection: () => undefined },
      logger: { info() {}, warn() {}, debug() {} },
      effect(fn, label) { if (label === "session-manager: http api") fn(); },
      on() { return () => {}; },
      emit() {},
      dshHomePath: (seg) => join(fx.home, seg),
      get(serviceName) {
        if (!allowed.has(serviceName)) {
          throw new Error(`cannot get property "${serviceName}" without inject`);
        }
        return services[serviceName];
      }
    };
    const strictCtx = new Proxy(services, {
      get(target, prop) {
        if (typeof prop === "string" && !allowed.has(prop)) {
          throw new Error(`cannot get property "${prop}" without inject`);
        }
        return Reflect.get(target, prop, target);
      }
    });
    apply(strictCtx, explicitConfig);
    return async (urlPath) => {
      const req = Readable.from([]);
      req.method = "GET";
      req.url = "/session-manager/api" + urlPath;
      req.headers = { host: "localhost" };
      let status;
      let data;
      await routeHandler(req, {
        writableEnded: false,
        on() { return this; },
        off() { return this; },
        writeHead(code) { status = code; },
        end(text) { this.writableEnded = true; data = text ? JSON.parse(text) : undefined; }
      });
      return { status, data };
    };
  }

  // 1. No explicit config: must NOT read ctx.config and /delete-preview succeeds with 200
  const reqDefault = mountStrict(undefined);
  const okRes = await reqDefault("/delete-preview?sessionId=s1");
  assert.equal(okRes.status, 200);
  assert.equal(okRes.data.ok, true);
  assert.ok(okRes.data.result.previewToken);

  // 2. Explicit 2nd-arg Cordis config: must honor deletePreviewTimeoutMs without reading ctx.config
  let unblock;
  const blocker = new Promise(resolve => { unblock = resolve; });
  t.after(() => unblock());
  const reqTimeout = mountStrict({ deletePreviewTimeoutMs: 40 }, async () => { await blocker; return []; });
  const timeoutRes = await reqTimeout("/delete-preview?sessionId=s1");
  assert.equal(timeoutRes.status, 504);
  assert.equal(timeoutRes.data.code, "delete-preview-timeout");
});

test("delete-preview timeoutTimer keeps Node event loop alive until timeout fires without leaking", async (t) => {
  const home = await fs.mkdtemp(join(tmpdir(), "dsh-issue79-loop-"));
  t.after(async () => {
    const rel = relative(resolve(tmpdir()), resolve(home));
    assert.ok(rel.startsWith("dsh-issue79-loop-") && !rel.includes(sep));
    await fs.rm(home, { recursive: true, force: true });
  });
  await fs.mkdir(join(home, "sessions"), { recursive: true });
  const harnessUrl = pathToFileURL(resolve("test/helpers/plugin-harness.mjs")).href;
  const script = `
    import { mountPlugin } from ${JSON.stringify(harnessUrl)};
    const home = ${JSON.stringify(home)};
    const wsPath = ${JSON.stringify(join(home, "ws1"))};
    const entity = { id: "ws1", title: "ws1", path: wsPath, sessionIds: ["s1"] };
    const plugin = mountPlugin({
      dshHomePath: seg => home + "/" + seg,
      config: { deletePreviewTimeoutMs: 40 },
      logger: { info() {}, warn() {}, debug() {} },
      workspaceRegistry: {
        list: () => [entity],
        requireState: () => ({ archivedSessionIds: [], workspaces: [{ id: "ws1", sessionIds: ["s1"] }] }),
        setState: async () => {},
        enqueueOperation: async op => op(),
        headers: new Map(),
        sessionPaths: new Map(),
        invalidSessionPaths: new Map()
      },
      sessions: { list: () => [], get: () => undefined, remove: () => {}, refresh: async () => {} },
      agents: { get: () => undefined },
      sessionPersistence: { list: () => new Promise(() => {}) },
      emit() {}
    });
    const res = await plugin.request("/delete-preview?sessionId=s1", null, "GET");
    console.log(res.status + ":" + res.data?.code);
  `;
  const out = execFileSync(process.execPath, ["--input-type=module", "-e", script], {
    encoding: "utf8",
    timeout: 5000
  });
  assert.equal(out.trim(), "504:delete-preview-timeout");
});
