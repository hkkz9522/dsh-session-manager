/**
 * Regression coverage for issue #92:
 *   "[Bug]: DSH 0.4.0-rc1 跨工作区移动丢失 cwd，重启后会话从目标工作区消失
 *    （target.path 为 undefined）"
 *
 * DSH 0.4 removed the legacy `WorkspaceEntity.path` getter. A workspace's
 * directory now lives on its default environment
 * (`workspaceRegistry.environments.mainDirectory(defaultEnvironmentId)`).
 * Reading `target.path` directly produced `cwd: undefined`, which JSON omits,
 * so the move wrote the session into `_no-cwd` and the target workspace lost
 * it after restart.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { encodeFsSessionSegment, encodeProjectSegment } from "../lib/session-files.js";
import { mountPlugin } from "./helpers/plugin-harness.mjs";

const SESSION_ID = "session-issue92";
const CREATED_AT = 1792482677664;

async function createHarness(t, { resolveTargetPath = true } = {}) {
  const home = await fs.mkdtemp(join(tmpdir(), "dsh-issue92-test-"));
  t.after(async () => {
    const rel = relative(resolve(tmpdir()), resolve(home));
    assert.ok(rel.startsWith("dsh-issue92-test-") && !rel.includes(sep));
    await fs.rm(home, { recursive: true, force: true });
  });

  const source = join(home, "source-workspace");
  const target = join(home, "target-workspace");
  await fs.mkdir(source, { recursive: true });
  await fs.mkdir(target, { recursive: true });
  await fs.mkdir(join(home, "sessions"), { recursive: true });

  const header = {
    type: "session",
    id: SESSION_ID,
    version: 4,
    createdAt: CREATED_AT,
    cwd: source,
    isSeeded: false,
    agentPreset: "standard"
  };
  const events = [
    { type: "user/message", seq: 0, time: CREATED_AT + 1, data: { content: "hi" } }
  ];
  const artifactPath = (cwd) => join(
    home,
    "sessions",
    typeof cwd === "string" && cwd !== "" ? encodeProjectSegment(cwd) : "_no-cwd",
    encodeFsSessionSegment(SESSION_ID),
    "session.jsonl"
  );
  const sourcePath = artifactPath(source);
  const targetPath = artifactPath(target);
  const noCwdPath = artifactPath(undefined);
  await fs.mkdir(dirname(sourcePath), { recursive: true });
  await fs.writeFile(sourcePath,
    JSON.stringify(header) + "\n" + events.map((event) => JSON.stringify(event)).join("\n") + "\n");

  const registryState = {
    workspaces: [
      { id: "ws-source", sessionIds: [SESSION_ID] },
      { id: "ws-target", sessionIds: [] }
    ]
  };
  const makeEntity = (id, extra) => {
    const record = registryState.workspaces.find((workspace) => workspace.id === id);
    return {
      id,
      title: id,
      get record() { return record; },
      get sessionIds() { return record.sessionIds; },
      async attachSession(sessionId) {
        if (!record.sessionIds.includes(sessionId)) record.sessionIds.push(sessionId);
      },
      async detachSession(sessionId) {
        record.sessionIds = record.sessionIds.filter((candidate) => candidate !== sessionId);
      },
      ...extra
    };
  };
  const entities = [
    makeEntity("ws-source", { path: source }),
    // DSH 0.4 shape: no legacy `path`, only `defaultEnvironmentId`.
    makeEntity("ws-target", { defaultEnvironmentId: "env-target" })
  ];

  const registry = {
    list: () => entities,
    environments: {
      mainDirectory(id) {
        if (resolveTargetPath && id === "env-target") return target;
        throw new Error(`unknown environment: ${id}`);
      }
    },
    enqueueOperation: async (operation) => operation(),
    headers: new Map([[SESSION_ID, { ...header }]]),
    sessionPaths: new Map([[SESSION_ID, source]]),
    invalidSessionPaths: new Map()
  };
  const persistence = {
    list: async () => [{ header: { ...header } }],
    locate: (meta) => ({ path: artifactPath(meta.cwd) }),
    tracker: { writers: new Map() }
  };
  const services = {
    workspaceRegistry: registry,
    sessionPersistence: persistence,
    dshHomePath: (segment) => join(home, segment)
  };
  const warnings = [];
  const ctx = {
    workspaceRegistry: registry,
    sessions: { get: () => undefined, list: () => [], flush: async () => {} },
    agents: { get: () => undefined },
    get: (name) => services[name],
    emit: () => {},
    logger: { info: () => {}, warn: (message) => warnings.push(message), error: (message) => warnings.push(message) }
  };

  return {
    home, source, target, header, sourcePath, targetPath, noCwdPath,
    registryState, warnings, mount: () => mountPlugin(ctx)
  };
}

const readHeader = async (path) => JSON.parse((await fs.readFile(path, "utf8")).split("\n")[0]);

test("issue #92: /workspaces reports the directory resolved from a DSH 0.4 workspace environment", async (t) => {
  const h = await createHarness(t);
  const response = await h.mount().request("/workspaces", null, "GET");
  assert.equal(response.status, 200, response.data.error);
  const target = response.data.result.workspaces.find((workspace) => workspace.id === "ws-target");
  assert.equal(target.path, h.target);
});

test("issue #92: moving into a path-less DSH 0.4 workspace writes the target cwd and artifact path", async (t) => {
  const h = await createHarness(t);
  const response = await h.mount().request("/move", { sessionId: SESSION_ID, targetWorkspaceId: "ws-target" });
  assert.equal(response.status, 200, response.data.error);
  assert.equal(response.data.ok, true);
  assert.equal(response.data.result.moved, true);
  assert.equal(response.data.result.artifactTo, h.targetPath);

  const moved = await readHeader(h.targetPath);
  assert.equal(moved.cwd, h.target);
  await assert.rejects(fs.access(h.sourcePath));
  await assert.rejects(fs.access(h.noCwdPath));
  assert.deepEqual(h.registryState.workspaces.find((workspace) => workspace.id === "ws-target").sessionIds, [SESSION_ID]);
  assert.deepEqual(h.registryState.workspaces.find((workspace) => workspace.id === "ws-source").sessionIds, []);
});

test("issue #92: moving refuses to write anything when the target workspace path cannot be resolved", async (t) => {
  const h = await createHarness(t, { resolveTargetPath: false });
  const response = await h.mount().request("/move", { sessionId: SESSION_ID, targetWorkspaceId: "ws-target" });
  assert.notEqual(response.status, 200);
  assert.equal(response.data.ok, false);

  await fs.access(h.sourcePath);
  await assert.rejects(fs.access(h.noCwdPath));
  assert.deepEqual(h.registryState.workspaces.find((workspace) => workspace.id === "ws-target").sessionIds, []);
  assert.deepEqual(h.registryState.workspaces.find((workspace) => workspace.id === "ws-source").sessionIds, [SESSION_ID]);
});