/**
 * @dsh-session-manager — Host half.
 *
 * Cordis plugin that fills three gaps in DSH:
 *   - delete / unarchive (DSH ships `workspace.archiveSession` but not its inverse);
 *   - cross-workspace move (DSH indexes workspace membership off the session
 *     header's immutable `cwd`, so a real move must re-home the artifact);
 *   - per-conversation Agent-preset migration (rewrite the effective preset
 *     in place so the next event fold sees the new value).
 *
 * Live preset updates use the DSH session store. Cold rewrites and moves
 * validate the durable JSONL/Zstd artifact and preserve its stored format.
 * File mutations are restricted to verified session directories.
 *
 * The move and migrate paths do NOT tear down the live agent or session.
 * The in-memory session stays alive, the file is rewritten in place under
 * a new cwd (move) or a new event is appended to the existing log
 * (migrate), and the workspace registry is updated. The api-gateway's
 * chat panel therefore remains "available" throughout; the user does not
 * have to refresh.
 *
 * The compatibility adapter normalizes service access and list snapshots.
 * Optional live-writer/coordinator internals are guarded before mutation.
 */
import packageMetadata from "../package.json" with { type: "json" };
import { hostMessage, setHostLanguage, getHostLanguage, runWithHostLanguage } from "./host-locale.js";
import { constants as fsConstants, existsSync, readFileSync, writeFileSync, rmSync, renameSync } from "node:fs";
import { copyFile, link, lstat, mkdir, readdir, realpath, rename, rm, rmdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import { createAnnotationStore } from "./annotation-store.js";
import { createWorkspaceArchiveStore, assertWorkspaceId } from "./workspace-archive-store.js";
import { createWorkspaceGroupStore } from "./workspace-group-store.js";
import { createDshAdapter, getService, normalizeSessionHeader, compareSemver, detectPluginSource, isHmrActive, resolveProfileDir } from "./compat/dsh-adapter.js";
import { assertProjectionCachePath, beginProjectionCacheDeletion, removeLegacyProjectionCache } from "./compat/projection-cache-delete.js";
import { awaitSessionStep, awaitWithTimeout, sessionWriters, closeSessionWriters } from "./compat/session-lifecycle.js";
import { assertWorktreeMoveSafe } from "./compat/worktree-safety.js";
import { checkDestination, fileIdentity, moveTarget, planDirectoryChange, rejectMove, usesEnvironments, workspaceLocation } from "./compat/workspace-move.js";
import { updateWithHost } from "./compat/plugin-update.js";
import { selectModels, validModelSelection } from "./compat/session-model.js";
import { canCleanBlanks, previewBlanks, cleanBlanks, forgetSessionIndex } from "./compat/blank-cleanup.js";
import { canInspect, inspectSessions } from "./compat/session-inspection.js";
import { createCwdRecovery, supportsRecovery } from "./compat/cwd-recovery.js";
import { ARTIFACT_NAMES, assertSessionId, assertSessionDirectory, candidateSessionDirs, encodeFsSessionSegment, decodeFsSessionSegment, encodeProjectSegment, encodeSessionSegment, isSessionArtifactLikeFilename, parseSessionGenerationFromFilename, readSessionHeader, readDeletionHeader, readSessionFile, readSessionLastEventSeq, writeTempFile, replaceSessionFile } from "./session-files.js";

const PACKAGE_VERSION = packageMetadata.version;
export const name = "dsh-session-manager";
const isHiddenChildOrigin = (origin) => origin === "subagent" || origin === "side";

export const inject = [
  "webServer",
  "workspaceRegistry",
  "sessions",
  "agents",
  "sessionPersistence",
  "agentPresets",
  "connection"
];

/** Like JSON.stringify but swallows circular-reference/BigInt errors so the
 * logger never throws while reporting a throw. */
function safeJson(value) { try { return JSON.stringify(value); } catch { return "[unserializable]"; } }
/** Like safeJson but used as the user-facing error string in HTTP responses. */
function safeErrorMessage(error) {
  if (error === null || error === undefined) return `<nullish:${typeof error}>`;
  if (typeof error === "string") return error;
  if (typeof error === "object") {
    if (typeof error.message === "string" && error.message.length > 0) return error.message;
    if (typeof error.code === "string" && error.code.length > 0) return `[code=${error.code}]`;
  }
  try { return JSON.stringify(error); } catch { return String(error); }
}

const API_PREFIX = "/session-manager/api";
const DEFAULT_DELETE_PREVIEW_TIMEOUT_MS = 15_000;
const MIN_DELETE_PREVIEW_TIMEOUT_MS = 20;
const MAX_DELETE_PREVIEW_TIMEOUT_MS = 300_000;
const DISK_HEADER_CACHE_LIMIT = 2000;

function readPluginConfig(ctx, explicitConfig) {
  if (explicitConfig && typeof explicitConfig === "object") return explicitConfig;
  if (typeof ctx?.get === "function") return undefined;
  try {
    return ctx?.config && typeof ctx.config === "object" ? ctx.config : undefined;
  } catch {
    return undefined;
  }
}

function resolveDeletePreviewTimeoutMs(config) {
  const raw = config?.deletePreviewTimeoutMs ?? process.env.DSH_SESSION_MANAGER_DELETE_PREVIEW_TIMEOUT_MS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_DELETE_PREVIEW_TIMEOUT_MS;
  return Math.min(MAX_DELETE_PREVIEW_TIMEOUT_MS, Math.max(MIN_DELETE_PREVIEW_TIMEOUT_MS, Math.floor(parsed)));
}

function createAbortError(signal) {
  if (signal?.reason instanceof Error) return signal.reason;
  return Object.assign(new Error("The operation was aborted"), { name: "AbortError", code: "ABORT_ERR" });
}

function raceWithAbort(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(createAbortError(signal));
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      signal.removeEventListener?.("abort", onAbort);
      reject(createAbortError(signal));
    };
    signal.addEventListener?.("abort", onAbort, { once: true });
    Promise.resolve(promise).then(
      (value) => { signal.removeEventListener?.("abort", onAbort); resolve(value); },
      (error) => { signal.removeEventListener?.("abort", onAbort); reject(error); }
    );
  });
}

const yieldEventLoop = () => new Promise((resolve) => setImmediate(resolve));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function liveWriterOf(persistence, sessionId) {
  const writers = persistence?.tracker?.writers;
  return typeof writers?.get === "function" ? writers.get(sessionId) : undefined;
}

/**
 * Retarget the existing live JSONL writer after its artifact is relocated.
 * The agent loop retains the original SessionHandle until the agent is
 * disposed; replacing the tracker entry with a newly opened handle leaves
 * that retained handle stale and can make later teardown delete the new
 * tracker entry. The compiled DSH handle exposes a writable runtime
 * header property even though the TypeScript declaration is readonly.
 * Mutating that property keeps the same handle, queue, cursor, and lease.
 */
function rebindLiveWriter(persistence, sessionId, newHeader) {
  const writer = liveWriterOf(persistence, sessionId);
  if (writer === undefined || writer === null) {
    throw new Error(hostMessage("当前 DSH 运行时未暴露可重绑定的 live persistence writer，无法安全迁移运行中的会话；请先关闭会话后重试"));
  }
  if (typeof writer.header !== "object" || writer.header === null) {
    throw new Error(hostMessage("当前持久化后端的 live writer 不支持安全重绑定；请先关闭会话后重试"));
  }
  const reboundHeader = Object.freeze({ ...newHeader });
  writer.header = reboundHeader;
  return writer;
}


// DSH 0.3 forks via SessionData, whose cached read-only view forwards to
// data.header. Replacing Session.header alone leaves that view at the old cwd.
function prepareLiveMove(session, sessionId, writer, targetPath) {
  const fail = () => {
    throw Object.assign(new Error(hostMessage("无法安全同步会话及其分叉的工作目录，请关闭会话后重试移动")), { code: "working-directory-sync-unsafe" });
  };
  const header = session.header;
  const writerHeader = writer.header;
  const seq = session.seq;
  const hasView = typeof session.readonlyView === "function";
  const data = hasView ? session.data : undefined;
  const dataHeader = data?.header;
  const readView = () => {
    try { return session.readonlyView(); } catch { fail(); }
  };
  const view = hasView ? readView() : undefined;
  if (hasView) {
    for (const owner of [session, writer, data]) {
      if (!owner || !Object.getOwnPropertyDescriptor(owner, "header")?.writable
        || owner.header?.id !== sessionId || owner.header.cwd !== header.cwd
        || owner.header.createdAt !== header.createdAt) fail();
    }
    if (view?.header !== dataHeader || (writer.id !== undefined && writer.id !== sessionId)
      || (writer.access !== undefined && writer.access !== "write")
      || (data.handle !== undefined && data.handle !== writer)) fail();
  }
  return {
    checkSource(source) {
      if (hasView && (source.createdAt !== header.createdAt || source.version !== header.version
        || source.cwd !== header.cwd || source.isSeeded !== header.isSeeded)) fail();
    },
    check(currentSession, currentWriter) {
      if (session !== currentSession || currentWriter !== writer || session.header !== header
        || writer.header !== writerHeader || session.seq !== seq
        || (hasView && (session.data !== data || data.header !== dataHeader || view.header !== dataHeader))) fail();
    },
    bind(persistence, physicalHeader) {
      if (!hasView) {
        session.header = Object.freeze({ ...physicalHeader });
        rebindLiveWriter(persistence, sessionId, physicalHeader);
        return;
      }
      // Preserve logical metadata. The on-disk type and framing fields are
      // invalid in a SessionHeader, including in a subsequent fork.
      if (physicalHeader.cwd !== targetPath || physicalHeader.version !== header.version) fail();
      const next = Object.freeze({ ...header, cwd: targetPath });
      session.header = next;
      data.header = dataHeader === header ? next : Object.freeze({ ...dataHeader, cwd: targetPath });
      rebindLiveWriter(persistence, sessionId, { ...writerHeader, cwd: targetPath });
      if (view.header !== data.header || readView()?.header !== data.header
        || data.header.cwd !== targetPath || writer.header.cwd !== targetPath || session.header !== next) fail();
    },
    restoreData() {
      if (hasView && data.header !== dataHeader) data.header = dataHeader;
    }
  };
}

/** List every persisted session header visible to the configured persistence
 * backend, supplemented by raw-id sessions written by older DSH builds.
 *
 * Performance (issue #6): the disk loop previously opened and zstd-decoded
 * every candidate file in <dshHome>/sessions/<proj>/<dir>/ even when the
 * persistence layer had already returned those ids. On a healthy index
 * that wasted O(N * file_size) read+inflate per call -- the reporter
 * measured +17s CPU / +254 MB read per DSH startup on an 80-session /
 * 249 MB library. We now pre-build a `knownDirs` set from the persisted
 * ids (both `[id]` and `[encodeSessionSegment(id)]`) and skip matching
 * directories before any fopen. Orphan raw-id directories that the
 * index does not know about still fall through to the file read so the
 * disk fallback semantics are preserved -- the orphan is the whole
 * reason this loop exists.
 *
 * The result carries two completeness flags: "persisted" reports whether the
 * persistence index itself listed successfully (its rows are authoritative),
 * while "complete" additionally requires the disk sweep to finish without
 * errors. Callers that only add validated memberships may run on "persisted";
 * callers that remove records must wait for "complete".
 *
 * @param {object|undefined} persistence  DSH's sessionPersistence service
 * @param {((segment: string) => string)|undefined} dshHome  Resolver for
 *   DSH home sub-paths; only "sessions" is read.
 */
const scanSessionHeaders = async (persistence, dshHome, options = {}) => {
  const { signal, failFastOnListError = false, diskHeaderCache, progress } = options || {};
  const checkAborted = () => {
    if (signal?.aborted) throw createAbortError(signal);
  };
  const seen = new Set();
  const headers = [];
  const errors = [];
  let listed = false;
  let persisted = false;
  if (progress) {
    progress.stage = "persistence-list";
    progress.scannedCount = 0;
    progress.currentTarget = "";
  }
  if (typeof persistence?.list === "function") {
    try {
      checkAborted();
      const rows = await raceWithAbort(Promise.resolve().then(() => persistence.list()), signal);
      if (!Array.isArray(rows)) throw new Error(hostMessage("会话列表返回了无效数据"));
      for (const row of rows) {
        const header = normalizeSessionHeader(row);
        if (!header) { errors.push(new Error(hostMessage("会话列表包含无效 header"))); continue; }
        try { assertSessionId(header.id); }
        catch (error) { errors.push(error); continue; }
        if (!seen.has(header.id)) { seen.add(header.id); headers.push(header); }
      }
      listed = true;
      persisted = true;
    } catch (error) {
      if (signal?.aborted) throw createAbortError(signal);
      errors.push(error);
    }
  }
  const restricted = new Map();
  const result = () => ({ headers, persisted, complete: listed && errors.length === 0, errors,
    ...(restricted.size ? { restricted } : {}) });
  checkAborted();
  // When persistence.list() fails or returns invalid data, complete is already false;
  // callers enforcing strict fail-closed scans can exit early instead of reading the whole disk.
  if (failFastOnListError && typeof persistence?.list === "function" && !persisted) {
    return result();
  }
  // Skip known files before fopen; retain the orphan/raw-id compatibility path.
  // Only add canonical session directories that do not start and end with "--"
  // to avoid colliding with legacy projectKey candidates (e.g. "--s1--").
  const knownDirs = new Set();
  for (const id of seen) {
    try {
      const canonical = encodeFsSessionSegment(id);
      if (!canonical.startsWith("--") || !canonical.endsWith("--")) {
        knownDirs.add(canonical);
      }
    } catch (_) {}
  }
  if (typeof dshHome !== "function") return result();
  if (progress) {
    progress.stage = "disk-scan";
    progress.scannedCount = 0;
    progress.currentTarget = "";
  }
  const root = dshHome("sessions");
  let projects;
  try {
    checkAborted();
    projects = await raceWithAbort(readdir(root, { withFileTypes: true }), signal);
  } catch (error) {
    if (signal?.aborted) throw createAbortError(signal);
    errors.push(error);
    return result();
  }
  listed = true;
  let scannedDirs = 0;
  for (const proj of projects) {
    checkAborted();
    const projDir = join(root, proj.name);
    if (proj.isSymbolicLink()) { errors.push(new Error(hostMessage("跳过符号链接项目目录") + ` (${projDir})`)); continue; }
    if (!proj.isDirectory() || proj.name === ".segments") continue;
    let dirs;
    try {
      dirs = await raceWithAbort(readdir(projDir, { withFileTypes: true }), signal);
    } catch (error) {
      if (signal?.aborted) throw createAbortError(signal);
      const msg = safeErrorMessage(error);
      errors.push(new Error(msg.includes(projDir) ? msg : `${msg} (${projDir})`));
      continue;
    }
    for (const entry of dirs) {
      checkAborted();
      if (++scannedDirs % 16 === 0) {
        await yieldEventLoop();
        checkAborted();
      }
      const dir = join(projDir, entry.name);
      if (entry.isSymbolicLink()) { errors.push(new Error(hostMessage("跳过符号链接会话目录") + ` (${dir})`)); continue; }
      if (!entry.isDirectory()) continue;
      if (knownDirs.has(entry.name)) continue;
      if (progress) {
        progress.scannedCount = scannedDirs;
        progress.currentTarget = dir;
      }
      let found = false;
      const errorsBefore = errors.length;
      for (const filename of ARTIFACT_NAMES) {
        const filePath = join(dir, filename);
        if (progress) progress.currentTarget = filePath;
        try {
          let header;
          if (diskHeaderCache instanceof Map) {
            const info = await lstat(filePath);
            if (info.isSymbolicLink() || !info.isFile()) {
              throw new Error(hostMessage("会话工件必须是普通文件，不能是符号链接"));
            }
            const cached = diskHeaderCache.get(filePath);
            if (cached && cached.ino === info.ino && cached.size === info.size && cached.mtimeMs === info.mtimeMs) {
              header = cached.header;
            } else {
              const result = options.deletionScan
                ? await readDeletionHeader(filePath, signal, info)
                : { header: await readSessionHeader(filePath, { signal }) };
              header = result.header;
              if (result.missingLF) {
                const names = await readdir(dir);
                if (seen.has(header.id) || names.some(n => n !== filename && isSessionArtifactLikeFilename(n))) {
                  throw new Error(hostMessage("会话关联信息冲突"));
                }
                restricted.set(header.id, result.missingLF + " (" + filePath + ")");
              } else {
                if (diskHeaderCache.size >= DISK_HEADER_CACHE_LIMIT) diskHeaderCache.clear();
                diskHeaderCache.set(filePath, { ino: info.ino, size: info.size, mtimeMs: info.mtimeMs, header });
              }
            }
          } else {
            header = await readSessionHeader(filePath, { signal });
          }
          if (!candidateSessionDirs(header.id).includes(entry.name)) {
            throw new Error(hostMessage("会话目录与 header id 不一致"));
          }
          // A moved session can legitimately leave an empty or lock-only
          // directory at its old path. Only compare actual artifact identities.
          if (restricted.has(header.id) && seen.has(header.id)) throw new Error(hostMessage("会话关联信息冲突"));
          if (!seen.has(header.id)) { seen.add(header.id); headers.push(header); }
          found = true;
          break;
        } catch (error) {
          if (signal?.aborted) throw createAbortError(signal);
          if (error.code !== "ENOENT") {
            const msg = safeErrorMessage(error);
            errors.push(new Error(msg.includes(filePath) ? msg : `${msg} (${filePath})`));
            break;
          }
        }
      }
      if (!found && errors.length === errorsBefore) {
        try {
          const entries = await raceWithAbort(readdir(dir, { withFileTypes: true }), signal);
          // A project sub-directory is a session only when it holds a canonical
          // session artifact or session recovery/temp artifact. Empty directories,
          // lone session.lock remnants (#71), and non-session working directories
          // (images, caches, models) under sessions/<project> are not sessions (#75):
          // skip them instead of marking the sweep incomplete and blocking delete
          // previews or boot reconciliation. Directories with a canonical, future,
          // corrupt, or recovery session artifact still fail closed below.
          const hasSessionArtifact = entries.some(
            e => !e.isDirectory() && isSessionArtifactLikeFilename(e.name)
          );
          if (!hasSessionArtifact) continue;
          errors.push(new Error(hostMessage("无法完整读取会话目录: ") + dir));
        } catch (error) {
          if (signal?.aborted) throw createAbortError(signal);
          const msg = safeErrorMessage(error);
          errors.push(new Error(msg.includes(dir) ? msg : `${msg} (${dir})`));
        }
      }
    }
  }
  return result();
};

const listSessionHeaders = async (persistence, dshHome) => (await scanSessionHeaders(persistence, dshHome)).headers;

/** Canonicalize a directory path the way DSH's workspace registry does
 * (fs.realpath on a fully qualified path). Returns undefined when the path
 * cannot be resolved so callers skip instead of guessing; DSH stores
 * workspace paths canonicalized, so canonical equality is the only safe
 * membership comparison on Windows (case, separators, 8.3 names, junctions). */
const canonicalizeDirectory = async (path) => {
  if (typeof path !== "string" || path === "") return undefined;
  try { return await realpath(path); } catch { return undefined; }
};

const UPDATE_STATUS_FILE = ".dsh-session-manager-update.json";
const STALE_EXTERNAL_TASK_TIMEOUT_MS = 10 * 60 * 1000; // 10 minutes fallback for dead external processes
const HEARTBEAT_STALE_TIMEOUT_MS = 3 * 60 * 1000; // 3 minutes without heartbeat for external processes

const TRUSTED_REGISTRIES = new Set([
  "https://registry.npmjs.org",
  "https://registry.npmmirror.com",
  "http://127.0.0.1:4873",
  "http://localhost:4873"
]);

function normalizeRegistryUrl(url) {
  if (!url || typeof url !== "string") return "";
  const trimmed = url.trim();
  if (!trimmed) return "";
  return trimmed.endsWith("/") ? trimmed.slice(0, -1) : trimmed;
}

function resolveTrustedRegistry(requested, envRegistry) {
  const normEnv = normalizeRegistryUrl(envRegistry);
  const normReq = normalizeRegistryUrl(requested);

  if (normReq) {
    if (TRUSTED_REGISTRIES.has(normReq) || (normEnv && normReq === normEnv)) {
      return normReq;
    }
    return null;
  }

  if (normEnv && (TRUSTED_REGISTRIES.has(normEnv) || normEnv.length > 0)) {
    return normEnv;
  }

  return "https://registry.npmjs.org";
}

// Only the registry's answer is reusable. Source, permissions and the installed
// version are still determined on every Host request.
function createRegistryLookup() {
  const entries = new Map();
  async function fetchLatest(registry, automatic) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), automatic ? 2500 : 6000);
    try {
      const response = await raceWithAbort(fetch(new URL("dsh-session-manager/latest", registry + "/").href, {
        signal: controller.signal, headers: { accept: "application/json" }
      }), controller.signal);
      if (!response.ok) throw new Error("npm HTTP " + response.status);
      const data = await raceWithAbort(response.json(), controller.signal);
      const version = data?.version;
      if (typeof version !== "string" || version.length > 256
        || !/^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}(?:-(?!0\d+(?:\.|\+|$))[0-9A-Za-z-]+(?:\.(?!0\d+(?:\.|\+|$))[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.test(version)) {
        throw new Error(hostMessage("安装源返回了无效的版本号"));
      }
      return { version, checkedAt: Date.now() };
    } finally {
      clearTimeout(timer);
    }
  }
  return {
    clear() { entries.clear(); },
    get(registry, installedVersion, automatic) {
      const previous = entries.get(registry);
      if (previous?.installedVersion === installedVersion) {
        if (previous.pending) return previous.pending;
        const age = Date.now() - previous.checkedAt;
        if (automatic && age >= 0 && age < 86_400_000) return previous;
      }
      const entry = { installedVersion };
      entries.set(registry, entry);
      entry.pending = fetchLatest(registry, automatic).then(result => {
        Object.assign(entry, result);
        return result;
      }).finally(() => {
        delete entry.pending;
        if (!entry.version && entries.get(registry) === entry) entries.delete(registry);
      });
      return entry.pending;
    }
  };
}

const ACTIVE_UPDATE_TASK_KEY = Symbol.for("dsh-session-manager.activeUpdateTask");

function getActiveTask() {
  return globalThis[ACTIVE_UPDATE_TASK_KEY] || null;
}

function setActiveTask(task) {
  if (task) {
    globalThis[ACTIVE_UPDATE_TASK_KEY] = task;
  } else {
    delete globalThis[ACTIVE_UPDATE_TASK_KEY];
  }
}

function releaseActiveTask(taskId) {
  const cur = getActiveTask();
  if (cur && (!taskId || cur.taskId === taskId)) {
    setActiveTask(null);
  }
}

function isPidAlive(pid) {
  if (typeof pid !== "number" || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
}

function getUpdateStatusFilePath(profileDir) {
  return profileDir ? join(profileDir, UPDATE_STATUS_FILE) : null;
}

function writeUpdateStatus(profileDir, statusObj) {
  const filePath = getUpdateStatusFilePath(profileDir);
  if (!filePath || !statusObj || typeof statusObj !== "object") return;
  statusObj.updatedAt = Date.now();
  try {
    if (existsSync(filePath)) {
      const existing = JSON.parse(readFileSync(filePath, "utf8"));
      if (existing && existing.taskId && statusObj.taskId && existing.taskId !== statusObj.taskId) {
        if (isDiskTaskActive(existing) && (existing.startedAt || 0) > (statusObj.startedAt || 0)) {
          return;
        }
      }
    }
  } catch (_) {}
  const tmpPath = filePath + ".tmp." + Date.now();
  try {
    writeFileSync(tmpPath, JSON.stringify(statusObj, null, 2), "utf8");
    try {
      renameSync(tmpPath, filePath);
    } catch {
      try { rmSync(filePath, { force: true }); } catch (_) {}
      renameSync(tmpPath, filePath);
    }
  } catch (_) {
    try { if (existsSync(tmpPath)) rmSync(tmpPath, { force: true }); } catch (_) {}
  }
}

function readUpdateStatus(profileDir) {
  const filePath = getUpdateStatusFilePath(profileDir);
  if (!filePath) return null;
  try {
    if (existsSync(filePath)) {
      return JSON.parse(readFileSync(filePath, "utf8"));
    }
  } catch (_) { /* best-effort */ }
  return null;
}

const ACTIVE_TASK_STATUSES = new Set([
  "preparing",
  "removing",
  "removed",
  "installing",
  "verifying",
  "rolling-back"
]);

function isDiskTaskActive(statusObj) {
  if (!statusObj || typeof statusObj !== "object") return false;
  if (!ACTIVE_TASK_STATUSES.has(statusObj.status)) return false;

  // If status was recorded by the current process, consult in-memory task
  if (statusObj.pid === process.pid) {
    const inMem = getActiveTask();
    if (!inMem || inMem.taskId !== statusObj.taskId) {
      return false;
    }
    return true;
  }

  // If status was recorded by another process, check if PID is alive
  if (typeof statusObj.pid === "number") {
    if (!isPidAlive(statusObj.pid)) {
      return false;
    }
  }

  const lastActive = typeof statusObj.updatedAt === "number"
    ? statusObj.updatedAt
    : (typeof statusObj.startedAt === "number" ? statusObj.startedAt : 0);
  if (Date.now() - lastActive > HEARTBEAT_STALE_TIMEOUT_MS) return false;
  return true;
}

function isTaskActive(statusObj) {
  return isDiskTaskActive(statusObj);
}

function verifyInstalledPackage(profileDir, expectedVersion) {
  if (!profileDir) {
    return { ok: false, error: hostMessage("无法定位插件运行 profile 目录，无法进行安装校验") };
  }
  const pkgDir = join(profileDir, "node_modules", "dsh-session-manager");
  const pkgFile = join(pkgDir, "package.json");
  const entryIndex = join(pkgDir, "lib", "index.js");
  const entryClient = join(pkgDir, "lib", "client.js");

  if (!existsSync(pkgFile)) {
    return { ok: false, error: hostMessage("未找到安装目录或 package.json: ") + pkgFile };
  }
  let pkg;
  try {
    pkg = JSON.parse(readFileSync(pkgFile, "utf8"));
  } catch (err) {
    return { ok: false, error: hostMessage("package.json 解析失败: ") + safeErrorMessage(err) };
  }
  if (!pkg || typeof pkg !== "object") {
    return { ok: false, error: hostMessage("package.json 内容无效") };
  }
  if (pkg.name !== "dsh-session-manager") {
    return { ok: false, error: hostMessage("安装包名称不符: 预期 dsh-session-manager，实际 ") + pkg.name };
  }
  if (expectedVersion && expectedVersion !== "latest" && pkg.version !== expectedVersion) {
    return {
      ok: false,
      version: pkg.version,
      error: hostMessage("安装版本不匹配: 预期 ") + expectedVersion + hostMessage("，实际安装 ") + pkg.version
    };
  }
  if (!existsSync(entryIndex)) {
    return { ok: false, version: pkg.version, error: hostMessage("缺少服务端入口文件: lib/index.js") };
  }
  if (!existsSync(entryClient)) {
    return { ok: false, version: pkg.version, error: hostMessage("缺少客户端入口文件: lib/client.js") };
  }
  return { ok: true, version: pkg.version };
}

const DEFAULT_MAX_SINGLE_ARTIFACT_BYTES = 32 * 1024 * 1024; // 32 MB

function resolveMaxSingleArtifactBytes(config, logger) {
  const raw = config?.maxSingleArtifactBytes
    ?? config?.maxRefoldArtifactBytes
    ?? process.env.DSH_SESSION_MANAGER_MAX_REFOLD_BYTES;
  if (raw === undefined || raw === null || raw === "") return DEFAULT_MAX_SINGLE_ARTIFACT_BYTES;
  const parsed = typeof raw === "number" ? raw : Number(String(raw).trim());
  if (Number.isSafeInteger(parsed) && parsed >= 1024) return parsed;
  try {
    logger?.warn?.(`session-manager: ignoring invalid maxSingleArtifactBytes (${String(raw)}); using default ${DEFAULT_MAX_SINGLE_ARTIFACT_BYTES}`);
  } catch { /* ignore */ }
  return DEFAULT_MAX_SINGLE_ARTIFACT_BYTES;
}

export function apply(ctx, config) {
  const pluginConfig = readPluginConfig(ctx, config);
  try {
    const buildId = `dsh-session-manager v${PACKAGE_VERSION} (workspace-archive)`;
    if (typeof ctx?.logger?.info === "function") ctx.logger.info(buildId);
    else if (typeof console !== "undefined" && console?.info) console.info(buildId);
  } catch (_) { /* ignore logging failures */ }
  const adapter = createDshAdapter(ctx);
  const registryLookup = createRegistryLookup();
  let annotationStore;
  const annotations = () => {
    if (!annotationStore) {
      const home = adapter.homePath;
      if (typeof home !== "function") throw Object.assign(new Error(hostMessage("会话标记存储不可用")), { code: "annotations-unavailable" });
      annotationStore = createAnnotationStore(home("dsh-session-manager"));
    }
    return annotationStore;
  };
  let workspaceArchiveStore;
  const workspaceArchives = () => {
    if (!workspaceArchiveStore) {
      const home = adapter.homePath;
      const directory = typeof home === "function" ? home("dsh-session-manager") : undefined;
      if (!directory) throw new Error(hostMessage("工作区归档存储目录不可用"));
      workspaceArchiveStore = createWorkspaceArchiveStore(directory);
    }
    return workspaceArchiveStore;
  };
  let groupStore;
  const workspaceGroups = () => groupStore ??= createWorkspaceGroupStore(adapter.homePath?.("dsh-session-manager"), adapter.workspaceRegistry);
  if (typeof ctx.on === "function") ctx.on("domain/changed", async change => {
    if (change?.domain !== "workspace" || change.table !== "workspaces" || change.operation !== "deleted") return;
    try {
      // The domain emits before the final registry order has been published.
      // Wait outside its write queue. Failed cleanup is retried on the next edit.
      await awaitWithTimeout(adapter.workspaceRegistry?.enqueueOperation?.(async () => {}),
        3000, new Error("workspace registry did not settle"));
      await workspaceGroups().removed(change.key);
    } catch (error) {
      ctx.logger.warn("session-manager: workspace group cleanup deferred: " + safeErrorMessage(error));
    }
  });
  const cwdRecovery = createCwdRecovery(ctx, adapter);
  const deletePreviews = new Map();
  const issueDeletePreview = (peer, route, ids, descendants, snapshots) => {
    const now = Date.now();
    for (const [token, preview] of deletePreviews) {
      if (preview.expiresAt <= now) deletePreviews.delete(token);
    }
    if (deletePreviews.size >= 256) deletePreviews.delete(deletePreviews.keys().next().value);
    const token = randomBytes(32).toString("hex");
    deletePreviews.set(token, {
      peerId: peer.id, route, snapshots, targets: JSON.stringify(ids), expiresAt: now + 120_000,
      allowed: new Set([...ids, ...descendants.map(child => child.id)])
    });
    return token;
  };
  const consumeDeletePreview = (token, peer, route, ids) => {
    const preview = deletePreviews.get(token);
    if (!preview || preview.peerId !== peer.id || preview.route !== route ||
        preview.targets !== JSON.stringify(ids) || preview.expiresAt <= Date.now()) {
      throw Object.assign(new Error(hostMessage("请重新打开删除预览，再确认删除")), { code: "delete-preview-required" });
    }
    deletePreviews.delete(token);
    ctx.logger?.info?.("session-manager: " + JSON.stringify({
      at: new Date().toISOString(), event: "delete-confirmed", route, sessionIds: ids
    }));
    return preview.snapshots ?? preview.allowed;
  };

  const safeGetAgent = (sessionId) => {
    try { return ctx.agents?.get?.(sessionId); } catch { return undefined; }
  };
  /** Durable workspace membership for one entity. The record account is the
   * authoritative persisted list on DSH 0.2.x (registry entities expose it as
   * the private `record` field); the runtime `sessionIds` getter is filtered
   * by the canonical-cwd index and may hide members whose index entry is
   * stale, so it is only a fallback for hosts without a readable record. */
  const workspaceMemberIds = (entity) => {
    if (entity === null || entity === undefined) return [];
    const record = entity.record;
    if (record !== null && record !== undefined && Array.isArray(record.sessionIds)) return record.sessionIds;
    const ids = entity.sessionIds;
    if (Array.isArray(ids)) return ids;
    if (typeof ids === "function") {
      try { const value = ids(); if (Array.isArray(value)) return value; } catch { /* ignore */ }
    }
    return [];
  };
  const assertAnnotatable = id => {
    const registry = adapter.workspaceRegistry;
    if (adapter.getSession(id) !== undefined || registry?.headers?.has?.(id)
      || adapter.workspaceList().some(ws => workspaceMemberIds(ws).includes(id))) return;
    throw Object.assign(new Error(hostMessage("会话不存在或尚未加载，请先打开该会话后重试")), { code: "session-not-found" });
  };
  const operations = new Map();
  const mutate = (id, operation) => {
    const pending = (operations.get(id) ?? Promise.resolve()).then(operation);
    const settled = pending.catch(() => {}).finally(() => {
      if (operations.get(id) === settled) operations.delete(id);
    });
    operations.set(id, settled);
    return pending;
  };
  const readBody = async (req) => {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      const bytes = Buffer.from(chunk);
      size += bytes.length;
      if (size > 64 * 1024) throw Object.assign(new Error(hostMessage("请求体超过 64 KiB")), { code: "body-too-large" });
      chunks.push(bytes);
    }
    return Buffer.concat(chunks).toString("utf8");
  };

  const send = (res, code, obj) => {
    res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(JSON.stringify(obj));
  };

  /** Remove one id from the registry-global archive set (durable, serialized). */
  const unarchiveSession = async (sessionId) => {
    const ui = adapter.uiWorkspace;
    if (ui && typeof ui.unarchiveSession === "function") {
      await ui.unarchiveSession(sessionId);
      return;
    }
    const registry = ctx.get("workspaceRegistry") ?? ctx.workspaceRegistry ?? adapter.workspaceRegistry;
    if (registry && typeof registry.unarchiveSession === "function") {
      await registry.unarchiveSession(sessionId);
      return;
    }
    if (!registry || typeof registry.enqueueOperation !== "function" || typeof registry.requireState !== "function" || typeof registry.setState !== "function") {
      const error = new Error(`cannot unarchive session '${sessionId}': workspaceRegistry service is unavailable`);
      error.code = "workspace-registry-unavailable";
      throw error;
    }
    await registry.enqueueOperation(async () => {
      const state = registry.requireState();
      if (!state.archivedSessionIds.includes(sessionId)) return;
      await registry.setState({
        ...state,
        archivedSessionIds: state.archivedSessionIds.filter((id) => id !== sessionId)
      });
    });
  };

  /** Add one id to the registry-global archive set (durable, serialized).
   *  Prefers official uiWorkspace or workspaceRegistry services without bypassing rejections.
   *  Default preserves running agents (stopActivity: false). When active, archive fails unless explicitly told to stop.
   *  Direct write fallback mirrors official DSH semantics: checks activity when stopActivity !== true,
   *  updates archived/pinned state, and stops activity after writing when requested.
   *  If equivalent semantics cannot be guaranteed (e.g. stop requested but no stop interface available),
   *  safely rejects without modifying registry state. */
  const stopRequest = (registry, sessionId) => usesEnvironments(registry) || typeof adapter.persistence?.reserveDeletion === "function"
    ? { sessionIds: [sessionId] } : { sessionId };
  const archiveSession = async (sessionId, options = {}) => {
    const stopActivity = options.stopActivity === true;
    const ui = adapter.uiWorkspace;
    if (ui && typeof ui.archiveSession === "function") {
      await ui.archiveSession(sessionId, { stopActivity });
      return;
    }
    const registry = ctx.get("workspaceRegistry") ?? ctx.workspaceRegistry ?? adapter.workspaceRegistry;
    if (registry && typeof registry.archiveSession === "function") {
      await registry.archiveSession(sessionId, { stopActivity });
      return;
    }
    if (!registry || typeof registry.enqueueOperation !== "function" || typeof registry.requireState !== "function" || typeof registry.setState !== "function") {
      const error = new Error(`cannot archive session '${sessionId}': workspaceRegistry service is unavailable`);
      error.code = "workspace-registry-unavailable";
      throw error;
    }

    if (stopActivity) {
      const hasStopFn = typeof registry.stopSessionActivity === "function" || typeof ctx.parallel === "function";
      if (!hasStopFn) {
        const error = new Error(`cannot archive session '${sessionId}': no valid stop activity interface available`);
        error.code = "stop-activity-unavailable";
        throw error;
      }
    }

    await registry.enqueueOperation(async () => {
      const state = registry.requireState();
      if (state.archivedSessionIds.includes(sessionId)) return;

      if (typeof registry.sessionKnown === "function") {
        const known = await registry.sessionKnown(sessionId);
        if (!known) {
          const error = new Error(`cannot archive session '${sessionId}': session not found`);
          error.code = "workspace/unknown-session";
          throw error;
        }
      }

      if (!stopActivity) {
        const liveSession = ctx.sessions?.get?.(sessionId);
        const liveAgent = safeGetAgent(sessionId);
        const activeTurn = liveSession?.activeTurn;
        const agentRunning = liveAgent?.status === "running" || liveAgent?.busy === true;
        if (activeTurn !== undefined || agentRunning) {
          const kinds = [
            ...(activeTurn !== undefined ? ["active turn"] : []),
            ...(agentRunning ? ["agent running"] : [])
          ].join(", ");
          const error = new Error(`cannot archive session '${sessionId}': the session is active (${kinds})`);
          error.code = "workspace/session-active";
          throw error;
        }

        if (typeof ctx.waterfall !== "function") {
          const error = new Error(`cannot archive session '${sessionId}': activity inspection interface (ctx.waterfall) is unavailable`);
          error.code = "activity-inspection-unavailable";
          throw error;
        }

        let waterfallActivities;
        try {
          waterfallActivities = await ctx.waterfall("workspace/session-activity", { sessionId }, () => Promise.resolve([]));
        } catch (err) {
          const error = new Error(`cannot archive session '${sessionId}': failed to inspect session activity: ${safeErrorMessage(err)}`, { cause: err });
          error.code = "activity-check-failed";
          throw error;
        }

        if (Array.isArray(waterfallActivities) && waterfallActivities.length > 0) {
          const kinds = waterfallActivities.map(entry => entry?.kind || "task").join(", ");
          const error = new Error(`cannot archive session '${sessionId}': the session is active (${kinds})`);
          error.code = "workspace/session-active";
          throw error;
        }
      }

      await registry.setState({
        ...state,
        archivedSessionIds: [...state.archivedSessionIds, sessionId],
        pinnedSessionIds: (state.pinnedSessionIds ?? []).filter((id) => id !== sessionId)
      });

      if (stopActivity) {
        if (typeof registry.stopSessionActivity === "function") {
          await registry.stopSessionActivity(sessionId);
        } else if (typeof ctx.parallel === "function") {
          try {
            await ctx.parallel("workspace/session-stop", stopRequest(registry, sessionId));
          } catch (err) {
            ctx.logger?.warn?.(`workspace: stopping session '${sessionId}' for archive failed: ${String(err)}`);
          }
        }
      }
    });
  };

  /** Detach one session from every workspace's ordered accounting. */
  const detachFromWorkspaces = async (sessionId) => {
    const registry = ctx.get("workspaceRegistry") ?? ctx.workspaceRegistry ?? adapter.workspaceRegistry;
    for (const entity of registry.list()) {
      // Durable record, not the runtime-filtered getter: deleting a session
      // must purge its account even when the cwd index is stale.
      if (workspaceMemberIds(entity).includes(sessionId)) {
        await entity.detachSession(sessionId);
      }
    }
  };

  /** Ordered workspace projection for the client. */
  const listWorkspaces = () => {
    const registry = adapter.workspaceRegistry;
    return registry.list().map((entity) => {
      const rawIds = [...workspaceMemberIds(entity)];
      const selfUpdatedAt = entity.updatedAt ?? entity.record?.updatedAt ?? null;
      return {
        id: entity.id,
        name: entity.title || entity.id,
        title: entity.title || entity.id,
        ...workspaceLocation(registry, entity),
        sessionCount: rawIds.length,
        sessionIds: rawIds,
        updatedAt: selfUpdatedAt,
        createdAt: entity.createdAt ?? entity.record?.createdAt ?? null
      };
    });
  };


    /**
     * Encode the moved artifact in the backend's own physical layout:
     * plain JSONL, or zstd frames whose FIRST frame is exactly the header
     * line (the reader's assertZstdHeaderFrame / readFirstZstdLine contract).
     */
    const encodeArtifact = async (headerLine, rest, isZstd, eventFrames) => {
      if (!isZstd) return Buffer.from(`${headerLine}
${rest}`, "utf8");
      const { zstdCompress, constants } = await import("node:zlib");
      if (typeof zstdCompress !== "function") {
        throw new Error(hostMessage("当前 Node 运行时没有 zstd 支持，无法迁移 zstd 编码的会话工件"));
      }
      const compress = (buffer) => new Promise((resolve, reject) => {
        zstdCompress(buffer, eventFrames ? { params: { [constants.ZSTD_c_checksumFlag]: 1 } } : {},
          (error, output) => error == null ? resolve(output) : reject(error));
      });
      const headerFrame = await compress(Buffer.from(`${headerLine}\n`, "utf8"));
      if (eventFrames) return Buffer.concat([headerFrame, eventFrames, ...(rest ? [await compress(Buffer.from(rest))] : [])]);
      if (rest === "") return headerFrame;
      const bodyFrame = await compress(Buffer.from(rest, "utf8"));
      return Buffer.concat([headerFrame, bodyFrame]);
    };

    /**
     * Resolve the exact inheritedEventCount for a session.
     * Unseeded sessions strictly require 0.
     * For seeded sessions, the official SessionHeader specification does NOT store
     * inheritedEventCount. We resolve it from:
     * 1. Live session object (session.inheritedEventCount)
     * 2. Persistence live writer or handle (writer.inheritedEventCount, handle.inheritedEventCount via open("read"))
     * 3. Parsed event stream: the index of the FINAL { type: "session/end-seed", data: { inherited: true } } marker event
     * 4. Fallback to header.inheritedEventCount if present (e.g. test fixture/mocks)
     * If isSeeded is true but inheritedEventCount cannot be determined, returns undefined to prevent
     * poisoning the projection cache with an invalid 0 cut.
     */
    const resolveInheritedEventCount = async ({ sessionId, header, events, persistence, liveSession }) => {
      if (!header?.isSeeded) return 0;
      if (typeof liveSession?.inheritedEventCount === "number" && liveSession.inheritedEventCount >= 0) {
        return liveSession.inheritedEventCount;
      }
      const writer = liveWriterOf(persistence, sessionId);
      if (typeof writer?.inheritedEventCount === "number" && writer.inheritedEventCount >= 0) {
        return writer.inheritedEventCount;
      }
      if (persistence && typeof persistence.open === "function") {
        let handle;
        try {
          handle = await persistence.open(sessionId, "read");
          if (typeof handle?.inheritedEventCount === "number" && handle.inheritedEventCount >= 0) {
            return handle.inheritedEventCount;
          }
        } catch { /* best-effort */ }
        finally {
          try { await handle?.close?.(); } catch {}
        }
      }
      if (Array.isArray(events) && events.length > 0) {
        for (let i = events.length - 1; i >= 0; i--) {
          const e = events[i];
          if (e?.type === "session/end-seed" && (e?.data?.inherited === true || e?.inherited === true)) {
            return i;
          }
        }
      }
      if (typeof header?.inheritedEventCount === "number" && header.inheritedEventCount >= 0) {
        return header.inheritedEventCount;
      }
      return undefined;
    };

    const MAX_BOOT_REFOLD_COUNT = 50;
    const MAX_BOOT_REFOLD_MS = 2000;
    const MAX_SINGLE_ARTIFACT_BYTES = resolveMaxSingleArtifactBytes(pluginConfig, ctx.logger);

    const getSessionSizeBytes = async (sessionId, fallbackPath) => {
      if (typeof adapter.statSession === "function") {
        try {
          const stat = await adapter.statSession(sessionId);
          const size = stat?.sizeBytes ?? stat?.size;
          if (typeof size === "number") return size;
        } catch { /* proceed */ }
      }
      try {
        const resolvedPath = fallbackPath ?? (await adapter.resolveSessionPath?.(sessionId));
        if (typeof resolvedPath === "string") {
          const fileStat = await lstat(resolvedPath);
          return fileStat.size;
        }
      } catch { /* proceed */ }
      return undefined;
    };

    /**
     * Refold the projection cache for a session using properly decoded/migrated logical events.
     * Prioritizes the official persistence interface (openSessionRead) to obtain logical events
     * (expanding packed rows and handling generational migrations). Falls back to disk reading
     * only when the official interface is unavailable, strictly verifying continuous logical seq
     * and safe JSON parsing without swallowing corruption. (Issue #32)
     */
    const refoldSessionProjection = async ({
      sessionId,
      header,
      movedArtifactRest,
      artifactSize: knownArtifactSize,
      isThreeArgCache,
      cache: cacheParam,
      liveSession: liveSessionParam,
      caller = "boot"
    }) => {
      const cache = cacheParam ?? (ctx.get("sessionProjectionCache") ?? adapter.projectionCache);
      if (typeof cache?.coldSnapshot !== "function") return false;
      const isThreeArg = isThreeArgCache ?? (typeof cache.cachedSnapshot === "function" || cache.coldSnapshot.length >= 3);

      // Check file size budget across all reconstruction paths before any decoding/reading
      let artifactSize = knownArtifactSize ?? await getSessionSizeBytes(sessionId);
      if (typeof movedArtifactRest === "string") {
        const restBytes = Buffer.byteLength(movedArtifactRest);
        artifactSize = artifactSize !== undefined ? Math.max(artifactSize, restBytes) : restBytes;
      }
      if (artifactSize !== undefined && artifactSize > MAX_SINGLE_ARTIFACT_BYTES) {
        ctx.logger.info(`session-manager: skipping ${caller === "post-move" ? "post-move cache refresh" : "cache refold"} for large artifact "${sessionId}" (${artifactSize} bytes > limit ${MAX_SINGLE_ARTIFACT_BYTES} bytes)`);
        return false;
      }

      let events = null;
      let inheritedEventCount = undefined;
      let effectiveHeader = header;

      // Priority 1: Official persistence handle via adapter.openSessionRead
      const hasOfficialReader = typeof adapter.persistence?.open === "function";

      if (hasOfficialReader) {
        let handle = null;
        try {
          handle = await adapter.openSessionRead(sessionId);
          if (handle && typeof handle.read === "function") {
            try {
              const readResult = await handle.read(0);
              const handleEvents = Array.isArray(readResult) ? readResult : readResult?.events;
              if (Array.isArray(handleEvents)) {
                // Verify all events are contiguous logical events
                if (handleEvents.length === 0 || handleEvents.every((e, idx) => e && typeof e === "object" && e.seq === idx)) {
                  events = handleEvents;
                  inheritedEventCount = handle.inheritedEventCount;
                  if (handle.header && typeof handle.header === "object") {
                    effectiveHeader = { ...effectiveHeader, ...handle.header };
                  }
                } else {
                  ctx.logger.warn(`session-manager: skipping ${caller === "post-move" ? "post-move cache refresh" : "cache refold"} for "${sessionId}": official handle returned non-contiguous logical events`);
                  return false;
                }
              } else {
                ctx.logger.warn(`session-manager: skipping ${caller === "post-move" ? "post-move cache refresh" : "cache refold"} for "${sessionId}": official handle returned empty or invalid events`);
                return false;
              }
            } catch (readErr) {
              ctx.logger.warn(`session-manager: skipping ${caller === "post-move" ? "post-move cache refresh" : "cache refold"} for "${sessionId}": official read/migration failed: ${safeErrorMessage(readErr)}`);
              return false;
            }
          }
        } catch (err) {
          const msg = safeErrorMessage(err);
          if (!msg.includes("unavailable")) {
            ctx.logger.warn(`session-manager: skipping ${caller === "post-move" ? "post-move cache refresh" : "cache refold"} for "${sessionId}": official read/migration failed: ${msg}`);
            return false;
          }
        } finally {
          if (typeof handle?.close === "function") {
            try { await handle.close(); } catch { /* best-effort */ }
          }
        }
      }

      // Priority 2: Fallback to reading disk artifact or moved rest ONLY when official API is unavailable or handle lacks read
      if (events === null) {
        let rest = movedArtifactRest;
        if (typeof rest !== "string") {
          const raw = await readSessionArtifact(sessionId, undefined, { storedHeader: effectiveHeader });
          if (!raw || typeof raw.content !== "string") return false;
          const newlineAt = raw.content.indexOf("\n");
          rest = newlineAt === -1 ? "" : raw.content.slice(newlineAt + 1);
        }

        if (typeof rest === "string" && rest.length > 0) {
          const rawEvents = [];
          let parseFailed = false;
          for (const line of rest.split("\n")) {
            if (!line.trim()) continue;
            try {
              rawEvents.push(JSON.parse(line));
            } catch {
              parseFailed = true;
              break;
            }
          }

          if (parseFailed) {
            ctx.logger.warn(`session-manager: skipping ${caller === "post-move" ? "post-move cache refresh" : "cache refold"} for "${sessionId}": JSON parse error in artifact events`);
            return false;
          }

          // Strictly check that all rows are contiguous logical events with valid seq starting at 0.
          // Physical rows without seq (like packed tool-call-chunks) MUST NOT be passed to coldSnapshot.
          const isContiguous = rawEvents.length === 0 || rawEvents.every((e, idx) => e && typeof e === "object" && e.seq === idx);
          if (!isContiguous) {
            ctx.logger.warn(`session-manager: skipping ${caller === "post-move" ? "post-move cache refresh" : "cache refold"} for "${sessionId}": physical rows cannot be restored as logical events without official migration`);
            return false;
          }

          events = rawEvents;
          inheritedEventCount = await resolveInheritedEventCount({
            sessionId,
            header: effectiveHeader,
            events,
            persistence: adapter.persistence,
            liveSession: liveSessionParam ?? adapter.getSession(sessionId)
          });
        }
      }

      if (events !== null) {
        if (effectiveHeader?.isSeeded && inheritedEventCount === undefined) {
          ctx.logger.warn(`session-manager: skipping ${caller === "post-move" ? "post-move cache refresh" : "cache refold"} for seeded session "${sessionId}": cannot determine inheritedEventCount`);
          return false;
        }
        if (isThreeArg) {
          await cache.coldSnapshot(effectiveHeader, inheritedEventCount, events);
        } else {
          try {
            await cache.coldSnapshot(effectiveHeader.id);
          } catch (error) {
            if (String(error).includes("SessionLogOffset") && effectiveHeader) {
              await cache.coldSnapshot(effectiveHeader, inheritedEventCount, events);
            } else {
              throw error;
            }
          }
        }
        return true;
      }
      return false;
    };

    /**
     * Attach one session to the registered workspace that owns its cwd.
     * Returns true only when a new durable membership was written.
     * Legacy DSH validates cwd during attach. In v3 a session may deliberately
     * have no owner, and multiple workspaces can have the same main folder.
     */
    const attachSessionToOwningWorkspace = async (header) => {
      const registry = adapter.workspaceRegistry;
      if (!registry || typeof registry.list !== "function" || usesEnvironments(registry)) return false;
      if (header === void 0 || typeof header.id !== "string") return false;
      if (isHiddenChildOrigin(header.origin)) return false;
      if (typeof header.cwd !== "string" || header.cwd === "") return false;
      const run = async () => {
        const entities = registry.list();
        for (const entity of entities) {
          if (workspaceMemberIds(entity).includes(header.id)) return false;
        }
        if (entities.some(e => usesEnvironments(registry, e))) return false;
        const byPath = new Map();
        for (const entity of entities) {
          if (typeof entity.path === "string" && !byPath.has(entity.path)) byPath.set(entity.path, entity);
        }
        let target = byPath.get(header.cwd);
        if (target === void 0 && typeof registry.resolveByPath === "function") {
          try { target = await registry.resolveByPath(header.cwd); } catch { target = void 0; }
        }
        if (target === void 0) {
          const canonical = await canonicalizeDirectory(header.cwd);
          if (canonical !== void 0) target = byPath.get(canonical);
        }
        if (target === void 0 || typeof target.attachSession !== "function") return false;
        await target.attachSession(header.id);
        return true;
      };
      if (typeof registry.enqueueOperation === "function") return await registry.enqueueOperation(run);
      return await run();
    };

    /**
     * Resolve the header the official attachSession() will validate against.
     * WorkspaceEntity.readSessionHeader prefers the live session, then the
     * registry's own header index, and only then a fresh persistence listing.
     * Mirroring that order lets the repair predict a rejection instead of
     * attempting an attach that cannot succeed.
     */
    const effectiveSessionHeader = (sessionId, storedHeader) => {
      try {
        const live = ctx.sessions?.get?.(sessionId);
        if (live !== undefined && live !== null && live.header !== undefined) return live.header;
      } catch { /* fall through to the index */ }
      try {
        const indexed = adapter.workspaceRegistry?.headers?.get?.(sessionId);
        if (indexed !== undefined) return indexed;
      } catch { /* fall through to the stored header */ }
      return storedHeader;
    };

    /**
     * Complete the durable workspace membership of a session whose artifact
     * already lives under the target workspace path (same-path move). DSH 0.2.x
     * keeps "cwd matches the workspace path" and "the workspace accounts for
     * the session" as separate facts, so a matching cwd alone must not be
     * reported as success.
     *
     * Conservative policy. The official domain offers no cross-record
     * transaction (single-record updates on one serialized storage unit), and
     * attachSession() validates the session cwd against the workspace path --
     * so an account held by a DIFFERENT workspace can never be restored
     * through the official API once it is removed. Automatic migration would
     * therefore risk destroying the only remaining account if the target
     * attach then failed. Hence:
     *   - no workspace accounts for the session: complete the target
     *     membership through attachSession(), after pre-checking every
     *     condition it validates so a predictable rejection fails before any
     *     write;
     *   - already accounted by the target and by nobody else: idempotent
     *     no-op, no write;
     *   - accounted by another workspace: refuse with a membership-conflict
     *     error; no automatic cross-record migration;
     *   - membership state cannot be confirmed: refuse.
     *
     * No artifact is rewritten, no cwd is touched, and no live session is
     * restarted. A true cross-workspace move re-homes the artifact first and
     * is a separate, unchanged path.
     *
     * @returns {status: "already-member"|"attached", attached: boolean}
     * @throws with code workspace-membership-unknown | workspace-membership-conflict |
     *   workspace-attach-unavailable | workspace-repair-unsafe | workspace-repair-failed.
     */
    const repairWorkspaceMembership = async (target, sessionId, storedHeader, destination) => {
      const registry = ctx.get("workspaceRegistry") ?? ctx.workspaceRegistry ?? adapter.workspaceRegistry;
      const run = async () => {
        // Confirm the current accounting from a fresh, readable listing. An
        // unreadable registry must never be guessed at.
        let entities;
        let inTarget;
        let stale;
        try {
          if (typeof registry?.list !== "function") throw new Error(hostMessage("workspace registry 不可用"));
          const listed = registry.list();
          if (!Array.isArray(listed)) throw new Error(hostMessage("workspace registry 返回了无效数据"));
          entities = listed;
          inTarget = workspaceMemberIds(target).includes(sessionId);
          stale = entities.filter((entity) =>
            entity !== target && entity.id !== target.id && workspaceMemberIds(entity).includes(sessionId));
        } catch (cause) {
          const error = new Error(hostMessage("无法确认会话当前的工作区归属状态（") + safeErrorMessage(cause) + hostMessage("），已拒绝修复操作"));
          error.code = "workspace-membership-unknown";
          throw error;
        }

        if (stale.length > 0) {
          // Membership conflict: the session is accounted by a workspace whose
          // path differs from its cwd. That account cannot be restored through
          // the official API once removed, so an automatic migration could
          // destroy the only remaining account if the target attach failed.
          // Refuse and let the operator resolve the conflict.
          const names = stale.map((entity) => entity.title || entity.id).join("、");
          const error = new Error(
            hostMessage("会话当前登记在其他工作区（") + names + hostMessage("），与其 cwd 指向的目标工作区不一致。")
            + hostMessage("为避免修复失败造成数据损失，已拒绝自动迁移；请先处理该归属冲突，或使用真正的跨工作区移动")
          );
          error.code = "workspace-membership-conflict";
          throw error;
        }
        if (inTarget) return { status: "already-member", attached: false };
        if (typeof target.attachSession !== "function") {
          const error = new Error(hostMessage("当前 DSH 宿主未提供官方工作区归属接口（attachSession），无法补全会话归属"));
          error.code = "workspace-attach-unavailable";
          throw error;
        }

        // Pre-check every condition attachSession() validates so a predictable
        // rejection fails before any write. The header it reads is the live
        // session first, then the registry index, then a fresh persistence
        // listing -- not necessarily the header this request was validated
        // against.
        const effective = effectiveSessionHeader(sessionId, storedHeader);
        if (effective === void 0 || typeof effective.cwd !== "string" || effective.cwd === "") {
          const error = new Error(hostMessage("拒绝补全归属：会话没有可校验的 cwd，官方接口无法登记"));
          error.code = "workspace-repair-unsafe";
          throw error;
        }
        const canonical = await canonicalizeDirectory(effective.cwd);
        await destination.check();
        if (canonical === void 0 || canonical !== destination.path) {
          const error = new Error(
            hostMessage("拒绝补全归属：会话当前 cwd（") + effective.cwd + hostMessage("）解析后与目标工作区（") + destination.path
            + hostMessage("）不一致，官方接口会拒绝登记；未做任何修改")
          );
          error.code = "workspace-repair-unsafe";
          throw error;
        }
        try {
          await target.attachSession(sessionId);
        } catch (cause) {
          // Nothing has been written yet, so the previous state (no account) is
          // intact; surface the failure with its cause.
          const error = new Error(hostMessage("补全归属失败：") + safeErrorMessage(cause));
          error.code = "workspace-repair-failed";
          throw error;
        }
        return { status: "attached", attached: true };
      };
      if (registry !== void 0 && typeof registry.enqueueOperation === "function") {
        return await registry.enqueueOperation(run);
      }
      return await run();
    };

    /**
     * Issue #42: record the working-directory change a move implies.
     *
     * A cross-workspace move rewrites the artifact header's `cwd`, but DSH
     * folds the `workingDirectory` projection from the session log: the unit
     * initializes from `header.cwd` only while it has no checkpoint, and both
     * the projection cache and later root changes (workspace-root/change)
     * supersede that initial value. A live session therefore keeps reporting
     * its pre-move directory -- the projection state is never re-initialized --
     * and the cache checkpoints that stale state under the NEW header identity,
     * so a rebuild cannot recover the target either. Route the change through
     * the host's own path (the `workingDirectory` service is what a user `cd`
     * uses) so the log gains the event the projection folds from; without that
     * service, append the equivalent event directly, which is the same shape
     * the host's `commit()` writes.
     *
     * @param agent - the live Agent owning the moved session, when one exists.
     * @param session - the live Session owning the moved log.
     * @param targetPath - the destination workspace directory.
     * @returns `{status}`: "synced" (host service committed the change),
     *   "recorded" (event appended directly) or "restart-required" (the host
     *   rejected the change; the move itself has already succeeded).
     */
    const rehomeLiveWorkingDirectory = async ({ agent, session, targetPath, modern }) => {
      const service = getService(ctx, "workingDirectory");
      if (service !== undefined && typeof service.set === "function" && agent !== undefined) {
        try {
          const cwd = await service.set(agent, targetPath);
          return { status: "synced", cwd: typeof cwd === "string" && cwd !== "" ? cwd : targetPath };
        } catch (error) {
          const isFiberError = error?.code === "INACTIVE_EFFECT" ||
            String(error?.message || error).toLowerCase().includes("inactive") ||
            String(error?.message || error).toLowerCase().includes("fiber");
          if (!isFiberError) {
            ctx.logger.warn(`session-manager: moved "${safeJson(session?.id)}" but the host rejected the working-directory change: ${safeErrorMessage(error)}`);
            return { status: "restart-required", reason: safeErrorMessage(error) };
          }
        }
      }
      if (session === undefined || session === null || typeof session.append !== "function") {
        return { status: "restart-required", reason: "no live session to record the working-directory change" };
      }
      try {
        session.append(modern ? "workspace-root/change" : "working-directory/change", { cwd: targetPath });
        return { status: "recorded", cwd: targetPath };
      } catch (error) {
        ctx.logger.warn(`session-manager: moved "${safeJson(session.id)}" but could not record the working-directory change: ${safeErrorMessage(error)}`);
        return { status: "restart-required", reason: safeErrorMessage(error) };
      }
    };

    /**
     * Issue #42 (legacy cold logs): append the `working-directory/change` event a
     * live move records, but only when the stored log already carries one --
     * otherwise the rewritten `header.cwd` alone initializes the projection on
     * the next resume and touching the log would be gratuitous. A stale change
     * event would otherwise fold the pre-move directory back in. Rows whose
     * `seq` does not match their position (packed physical rows) cannot be
     * extended without the persistence codec, so the body is left untouched and
     * the caller reports that a restart is required.
     *
     * @param rest - the artifact body (everything after the header line).
     * @param targetPath - the destination workspace directory.
     * @returns `{rest, status}` with the body to publish.
     */
    const rehomeColdWorkingDirectory = (rest, targetPath) => {
      const nl = String.fromCharCode(10);
      const terminated = rest.endsWith(nl);
      const body = terminated ? rest.slice(0, -1) : rest;
      if (body === "") return { rest, status: "header-only" };
      const lines = body.split(nl);
      let lastChange;
      let hasPackedOrUnparseableRows = false;
      let hasNonSequentialSeq = false;
      for (let index = 0; index < lines.length; index += 1) {
        let event;
        try {
          event = JSON.parse(lines[index]);
        } catch {
          hasPackedOrUnparseableRows = true;
          continue;
        }
        if (event === null || typeof event !== "object") {
          hasPackedOrUnparseableRows = true;
          continue;
        }
        if (event.seq !== index) {
          hasNonSequentialSeq = true;
        }
        if (event.type === "working-directory/change") {
          lastChange = event.data?.cwd;
        }
      }
      if (lastChange === undefined) return { rest, status: "header-only" };
      if (lastChange === targetPath) return { rest, status: "already-target" };
      if (hasPackedOrUnparseableRows || hasNonSequentialSeq) {
        const error = new Error(hostMessage("无法安全同步会话工作目录（会话日志包含压缩行且已有工作目录变更历史），为防止工作目录不一致，已取消移动。原始会话保持原状"));
        error.code = "working-directory-sync-unsafe";
        throw error;
      }
      const appended = JSON.stringify({
        type: "working-directory/change",
        seq: lines.length,
        time: Date.now(),
        data: { cwd: targetPath }
      });
      return { rest: `${body}${nl}${appended}${nl}`, status: "recorded" };
    };

    /**
     * TRUE cross-workspace move. See the module docstring for the full design:
     * re-home the stored cwd, migrate the artifact, then swap accounting.
     * Throws an Error with a readable message on every failure path; the
     * artifact is restored (or its location reported) whenever a mid-move
     * step fails, so the session never ends up in a half-moved state.
     */
    const moveSession = async (sessionId, targetWorkspaceId, targetRevision, recovery, maintenance) => {
      assertSessionId(sessionId);
      const registry = ctx.workspaceRegistry;
      const persistence = adapter.persistence;
      const dshHomePath = adapter.homePath;
      if (persistence === void 0) throw new Error(hostMessage("sessionPersistence 服务不可用"));
      if (typeof persistence.locate !== "function") {
        throw new Error(hostMessage("当前持久化后端无法定位会话工件，无法跨工作区移动"));
      }

      const target = registry.list().find((entity) => entity.id === targetWorkspaceId);
      if (target === void 0) {
        const error = new Error(`${hostMessage("目标工作区不存在: ")}${targetWorkspaceId}`);
        error.code = "workspace-not-found";
        throw error;
      }
      const v3 = usesEnvironments(registry, target);
      const destination = await moveTarget(registry, target, targetRevision);
      const targetPath = destination.path;
      const currentOwners = () => registry.list().filter(ws => workspaceMemberIds(ws).includes(sessionId)).map(ws => ws.id);
      const owners = v3 ? currentOwners() : [];
      if (v3 && (owners.length > 1 || registry.requireState?.().pendingMutation)) rejectMove();
      const checkOwners = () => {
        if (v3 && (registry.requireState?.().pendingMutation || JSON.stringify(currentOwners()) !== JSON.stringify(owners))) rejectMove();
      };
      const agentForMove = () => {
        try { return ctx.agents?.get?.(sessionId); }
        catch { if (v3) rejectMove("session-active"); }
      };
      const initialAgent = agentForMove();
      const checkActivity = async () => {
        if (!v3 || typeof ctx.waterfall !== "function") return;
        const active = await awaitWithTimeout(
          ctx.waterfall("workspace/session-activity", { sessionId }, async () => []), 5000,
          Object.assign(new Error(hostMessage("会话正在使用或有待处理的输入，请先停止任务或关闭会话")), { code:"session-active" })
        );
        if (!Array.isArray(active) || active.length) rejectMove("session-active");
      };
      if (v3 && initialAgent && !maintenance) {
        if (recovery || initialAgent.status !== "idle" || initialAgent.busy || initialAgent.inbox?.hasPending !== false ||
            typeof initialAgent.runMaintenance !== "function" || initialAgent.session !== ctx.sessions.get(sessionId)) rejectMove("session-active");
        return initialAgent.runMaintenance(signal =>
          moveSession(sessionId, targetWorkspaceId, destination.moveRevision, undefined, { agent: initialAgent, signal }));
      }
      if (v3 && maintenance && maintenance.agent !== initialAgent) rejectMove("session-active");
      await checkActivity();

      // Fast path: the common case -- the session is already in the
      // persistence index -- costs one .list() + .find(). The previous
      // code called listSessionHeaders() unconditionally, which (before
      // the issue #6 fix) re-read every file in the session library even
      // when the index already had the answer. We still fall through to
      // the disk fallback for raw-id orphans persistence.list() cannot
      // surface (older DSH builds wrote plain-id directories that the
      // index may not know about).
      let storedHeader;
      if (persistence !== void 0 && typeof persistence.list === "function") {
        try {
          const headers = (await persistence.list()).map(normalizeSessionHeader);
          storedHeader = headers.find((header) =>
            header !== void 0 && typeof header.id === "string" && header.id === sessionId
          );
        } catch { /* fall through to disk fallback below */ }
      }
      if (storedHeader === void 0) {
        const storedHeaders = await listSessionHeaders(persistence, dshHomePath);
        storedHeader = storedHeaders.find((header) => header !== void 0 && header.id === sessionId);
      }
      if (storedHeader === void 0) {
        const error = new Error(
          `${hostMessage("会话 ")}${sessionId}${hostMessage(" 没有磁盘记录（不存在，或是一个尚未发送任何消息的空白会话），无法移动")}`
        );
        error.code = "session-not-found";
        throw error;
      }
      if (storedHeader.origin === "subagent") {
        const error = new Error(hostMessage("子代理（subagent）会话不支持跨工作区移动"));
        error.code = "subagent-unsupported";
        throw error;
      }
      if (storedHeader.origin === "side") {
        const error = new Error(hostMessage("侧边（side）会话不支持跨工作区移动"));
        error.code = "side-unsupported";
        throw error;
      }
      if (v3 && !storedHeader.cwd && !recovery) rejectMove("cwd-repair-required");
      if (recovery && (storedHeader.cwd !== undefined || !v3 || owners[0] !== targetWorkspaceId)) rejectMove("cwd-repair-unsafe");
      if (storedHeader.cwd !== void 0) {
        let currentCanonical;
        try { currentCanonical = await realpath(storedHeader.cwd); } catch { /* re-home below */ }
        if (currentCanonical === targetPath && (!v3 || owners[0] === targetWorkspaceId)) {
          // The artifact already lives under the target workspace path, but on
          // DSH 0.2.x "cwd matches" and "the workspace accounts for the
          // session" are separate facts: a matching cwd with a missing
          // registration used to return a silent no-op success. Repair the
          // durable membership through the official entity API (idempotent,
          // no artifact rewrite, no live-session restart) and report what
          // actually happened. A repair that cannot be completed fails loudly
          // instead of reporting success.
          await destination.check();
          checkOwners();
          const repair = await repairWorkspaceMembership(target, sessionId, storedHeader, destination);
          return {
            ok: true,
            sessionId,
            moved: false,
            attached: repair.attached,
            membership: repair.status,
            message: repair.attached
              ? hostMessage("会话已归属目标工作区（已补全归属记录）")
              : hostMessage("会话已属于目标工作区")
          };
        }
      }

      const liveSession = ctx.sessions.get(sessionId);
      const liveWriter = liveSession === undefined ? undefined : liveWriterOf(persistence, sessionId);
      if (liveSession !== void 0 && liveWriter == null) {
        throw new Error(hostMessage("当前 DSH 运行时未暴露可重绑定的 live persistence writer，无法安全迁移运行中的会话；请先关闭会话后重试"));
      }
      const binding = liveSession && prepareLiveMove(liveSession, sessionId, liveWriter, targetPath);
      let claimed = false;
      const checkBinding = () => {
        recovery?.guard();
        binding?.check(ctx.sessions.get(sessionId), liveWriterOf(persistence, sessionId));
        if (!v3) return;
        if (ctx.sessions.get(sessionId) !== liveSession || agentForMove() !== initialAgent ||
            liveSession?.activeTurn != null || initialAgent?.inbox?.hasPending || maintenance?.signal?.aborted ||
            (recovery && liveSession) || (claimed && persistence.tracker.writers.get(sessionId) !== null) ||
            (!liveSession && !claimed && persistence.tracker?.writers?.has(sessionId))) rejectMove("session-active");
      };
      checkBinding();
      const liveAgent = initialAgent;
      // Drain buffered events at the old path before copying the durable log.
      if (liveSession !== undefined) {
        if (typeof ctx.sessions?.flush !== "function") throw new Error(hostMessage("无法刷新活动会话，请关闭会话后重试移动"));
        await ctx.sessions.flush(liveSession);
        checkBinding();
      }

      const coordinator = persistence.coordinator;
      const serialize = typeof coordinator?.serialize === "function"
        ? (operation) => coordinator.serialize(sessionId, operation)
        : (operation) => operation();

      let movedArtifact = null;
      let targetLease;
      let advancedLiveLog = false;
      const liveSeq = liveSession?.seq;
      const priorLease = liveWriter?.lease;
      const recheck = async () => {
        const current = await destination.check();
        checkOwners();
        checkBinding();
        return current;
      };
      const moveArtifact = async (raw, sourceLock, sourceIdentity) => {
        await assertWorktreeMoveSafe(ctx, sessionId, raw.meta, raw.content);
        const newlineAt = raw.content.indexOf("\n");
        if (newlineAt === -1) throw new Error(hostMessage("会话工件缺少头行，数据可能损坏"));
        const rest = raw.content.slice(newlineAt + 1);
        let oldHeader;
        try { oldHeader = JSON.parse(raw.content.slice(0, newlineAt)); }
        catch (error) { throw new Error(`${hostMessage("会话工件头行无法解析: ")}${String(error)}`); }
        if (oldHeader.id !== sessionId) throw new Error(hostMessage("会话工件头行 id 与请求不符，拒绝移动"));
        binding?.checkSource(oldHeader);

        // Keep the stored generation in sync with the filename selected by
        // persistence.locate(). Rewriting a v2 header to v0 while locating it
        // through the same v2 backend creates a v2 filename with v0 content,
        // which makes DSH reject the session on the next startup.
        const newHeader = { ...oldHeader, cwd: targetPath };
        const oldPath = raw.path ?? persistence.locate(raw.meta)?.path;
        const root = dshHomePath("sessions");
        const newLocation = persistence.locate(newHeader);
        if (typeof oldPath !== "string" || !newLocation) throw new Error(hostMessage("持久化后端无法定位会话工件路径"));
        checkDestination(root, newLocation, sessionId, targetPath, v3);
        // For live sessions, the active writer targets the latest generation returned by persistence.locate().
        // For cold sessions, preserve the source artifact's filename and generation to avoid producing an
        // artifact claiming a newer format version without its event contents being migrated. (Issue #32)
        const targetFilename = liveSession !== void 0 ? basename(newLocation.path) : (raw.filename ?? basename(oldPath));
        const targetDir = dirname(newLocation.path);
        const newPath = join(targetDir, targetFilename);
        const expectedVersion = parseSessionGenerationFromFilename(targetFilename);
        if (typeof expectedVersion === "number") newHeader.version = expectedVersion;
        const inPlace = v3 && oldPath === newPath && oldHeader.cwd === targetPath;
        if (v3 && (oldHeader.cwd !== storedHeader.cwd || oldHeader.createdAt !== storedHeader.createdAt ||
            oldHeader.version !== storedHeader.version || oldHeader.origin !== storedHeader.origin ||
            oldHeader.parentSession !== storedHeader.parentSession || oldHeader.version !== newHeader.version)) rejectMove();
        await assertSessionDirectory(root, dirname(oldPath), sessionId);
        if (await fileIdentity(oldPath) !== sourceIdentity) rejectMove();
        const siblings = (await readdir(dirname(oldPath), { withFileTypes: true }))
          .filter(entry => entry.name !== basename(oldPath) && !(sourceLock && entry.name === "session.lock" && entry.isFile()))
          .map(entry => entry.name);
        if (siblings.length) {
          throw new Error(hostMessage("源会话目录含额外文件，已停止移动：") + siblings.join("、"));
        }
        await assertSessionDirectory(root, dirname(newPath), sessionId, { allowMissing: true });
        if (!inPlace) try {
          await lstat(newPath);
          throw new Error(hostMessage("目标位置已有会话工件，拒绝覆盖"));
        } catch (error) { if (error.code !== "ENOENT") throw error; }
        if (!inPlace && oldPath === newPath) throw new Error(hostMessage("会话源路径与目标路径相同，但 cwd 不一致，拒绝覆盖"));
        // Issue #42: a cold log is the only authority its working-directory
        // projection folds from on the next resume, so re-home it together
        // with the artifact header. Live sessions get the equivalent event
        // through the host path once the artifact has been published.
        const plan = planDirectoryChange(rest, destination, { live: liveSession, recovery });
        const bodyRehome = v3 || plan.modern ? plan : liveSession === void 0
          ? rehomeColdWorkingDirectory(rest, targetPath)
          : { rest, status: "live" };
        // Only the header and newly appended events need encoding. Preserve the
        // original V4 history frames byte for byte, including their checksums.
        const frames = newPath.endsWith(".zstd") ? raw.eventFrames : undefined;
        const suffix = frames ? bodyRehome.rest.slice(rest.length) : bodyRehome.rest;
        const bytes = await encodeArtifact(JSON.stringify(newHeader), suffix, newPath.endsWith(".zstd"), frames);
        const state = coordinator?.states?.get?.(sessionId);
        if (state?.owner !== void 0 && liveSession !== void 0 && state.owner !== liveSession) {
          throw new Error(`${hostMessage("会话 ")}${sessionId}${hostMessage(" 的持久化 owner 与当前 live session 不一致，已停止移动")}`);
        }
        const oldMaterialized = state?.materialized;
        const oldStateMeta = state?.meta;
        const oldLiveHeader = liveSession?.header;
        checkBinding();
        const oldWriterHeader = liveWriter?.header;
        const oldIndexedHeader = registry.headers?.get?.(sessionId);
        const oldIndexedPath = registry.sessionPaths?.get?.(sessionId);
        const oldInvalidPath = registry.invalidSessionPaths?.get?.(sessionId);
        await recheck();
        if (recovery) await recovery.backup(raw, sourceIdentity);
        await mkdir(dirname(newPath), { recursive: true });
        await assertSessionDirectory(root, targetDir, sessionId);
        if (v3 && !inPlace && (await readdir(targetDir)).some(name => name !== "session.lock")) rejectMove("workspace-location");
        if (v3 && !inPlace && process.platform === "win32" && typeof persistence.acquireLease === "function") {
          targetLease = await persistence.acquireLease(sessionId, targetPath, targetDir);
          if (typeof targetLease?.release !== "function") rejectMove("session-active");
        }
        if (sourceLock && !inPlace) {
          await assertSessionDirectory(root, targetDir, sessionId);
          // flock follows the inode. A second path to the same inode keeps both
          // current and future DSH writers under the same kernel lock.
          const targetLock = join(targetDir, "session.lock");
          try { await link(sourceLock, targetLock); }
          catch (error) { if (error.code !== "EEXIST") throw error; }
          const source = await lstat(sourceLock, { bigint: true });
          const target = await lstat(targetLock, { bigint: true });
          if (!source.isFile() || !target.isFile() || source.dev !== target.dev || source.ino !== target.ino) {
            throw new Error(hostMessage("目标会话目录已有独立锁文件，已停止移动"));
          }
        }
        const tempNew = await writeTempFile(newPath, bytes);
        const oldHidden = `${oldPath}.${randomBytes(6).toString("hex")}.tmp`;
        const restoreHidden = async () => {
          if (!v3) return rename(oldHidden, oldPath);
          try { await link(oldHidden, oldPath); }
          catch (error) {
            // Some Windows volumes do not support links. Restore exclusively
            // even there, without replacing a file that appeared meanwhile.
            if (!["ENOTSUP", "EOPNOTSUPP", "EPERM", "ENOSYS", "EXDEV"].includes(error.code)) throw error;
            await copyFile(oldHidden, oldPath, fsConstants.COPYFILE_EXCL);
          }
          await rm(oldHidden);
        };
        try {
          await checkActivity();
          await assertSessionDirectory(root, targetDir, sessionId);
          await assertSessionDirectory(root, dirname(oldPath), sessionId);
          await recheck();
          if (await fileIdentity(oldPath) !== sourceIdentity) rejectMove();
          checkBinding();
          await rename(oldPath, oldHidden);
        } catch (error) {
          await rm(tempNew, { force: true });
          if (error.code === "working-directory-sync-unsafe" || error.code?.startsWith("workspace-")) throw error;
          throw new Error(`${hostMessage("移动失败（无法隐藏旧会话工件，已取消，会话保持原状）: ")}${String(error)}`);
        }
        try {
          // Link only an absent name. A concurrent file must never be replaced.
          if (v3) await link(tempNew, newPath);
          else await rename(tempNew, newPath);
        } catch (error) {
          try { await restoreHidden(); }
          catch (rollbackError) {
            throw new AggregateError([error, rollbackError], hostMessage("移动发布失败且回滚失败；原始会话保留在 ") + oldHidden + hostMessage("，新文件保留在 ") + tempNew);
          }
          try { await rm(tempNew, { force: true }); } catch { /* original restored */ }
          throw new Error(hostMessage("移动发布失败，原始会话已恢复: ") + safeErrorMessage(error), { cause: error });
        }

        if (v3) await rm(tempNew, { force: true }).catch(error => ctx.logger.warn(safeErrorMessage(error)));
        const restoreSource = async () => {
          if (inPlace) {
            await rename(newPath, tempNew);
            await restoreHidden();
            await rm(tempNew, { force: true });
          } else {
            await restoreHidden();
            await rm(newPath, { force: true });
          }
        };
        const publishedState = coordinator?.states?.get?.(sessionId);
        if (publishedState !== state || (liveSession && publishedState?.owner && publishedState.owner !== liveSession)) {
          try {
            await restoreSource();
          } catch (error) {
            throw new Error(hostMessage("持久化状态变化且移动回滚失败，请检查 ") + oldPath + "、" + oldHidden + hostMessage(" 与 ") + newPath, { cause: error });
          }
          throw new Error(hostMessage("移动期间持久化状态已变化，源文件已恢复"));
        }
        let targetAttached = false;
        const detachedFrom = [];
        let rebinding = false;

        try {
          checkBinding();
          if (state !== void 0) {
            state.meta = { ...state.meta, ...newHeader, cwd: targetPath };
            state.materialized = true;
          }
          coordinator?.preparations?.invalidate?.(sessionId);
          if (binding) {
            rebinding = true;
            binding.bind(persistence, newHeader);
          }
          registry.headers?.set?.(sessionId, { ...(liveSession?.header ?? storedHeader), cwd: targetPath, version: newHeader.version });
          registry.sessionPaths?.set?.(sessionId, targetPath);
          registry.invalidSessionPaths?.delete?.(sessionId);

          await registry.enqueueOperation(async () => {
            const current = await destination.check();
            checkOwners();
            const sources = registry.list().filter(entity => entity.id !== target.id && workspaceMemberIds(entity).includes(sessionId));
            for (const entity of sources) {
              try { await entity.detachSession(sessionId); }
              finally { if (!workspaceMemberIds(entity).includes(sessionId)) detachedFrom.push(entity.id); }
            }
            if (!owners.includes(target.id)) {
              try { await current.attachSession(sessionId); }
              finally { targetAttached = workspaceMemberIds(current).includes(sessionId); }
            }
            if (v3) {
              await destination.check();
              recovery?.guard();
              const after = currentOwners();
              if (after.length !== 1 || after[0] !== target.id) rejectMove();
              if (ctx.sessions.get(sessionId) !== liveSession || initialAgent !== agentForMove() ||
                  maintenance?.signal?.aborted || (claimed && persistence.tracker.writers.get(sessionId) !== null)) rejectMove("session-active");
              if (liveSession) {
                if (liveWriter !== liveWriterOf(persistence, sessionId) || liveSession.seq !== liveSeq ||
                    liveSession.activeTurn != null || initialAgent?.inbox?.hasPending) rejectMove("session-active");
                // DSH publishes the entire batch before notifying observers. There
                // must be no gap between changing the root and the environment.
                if (targetLease) {
                  if (liveWriter.lease !== priorLease || priorLease?.held?.kind !== "win32") rejectMove("session-active");
                  liveWriter.lease = targetLease;
                }
                try { liveSession.append(plan.changes); }
                finally { advancedLiveLog = liveSession.seq !== liveSeq; }
                if (liveSession.seq !== liveSeq + plan.changes.length) rejectMove("working-directory-sync-unsafe");
              }
            }
          });
        } catch (error) {
          // Once the in-memory log has accepted the batch, rewinding the file
          // underneath its writer would corrupt the next flush. Retain backup.
          if (advancedLiveLog) {
            targetLease = undefined;
            if (liveWriter?.lease !== priorLease) await priorLease?.release?.().catch(() => {});
            throw Object.assign(new Error(hostMessage("工作区记录已更新，但无法确认日志写入完成。请保留备份并重新检查") + " " + oldHidden), { cause: error });
          }
          const rollbackErrors = [];
          if (targetLease && liveWriter && liveWriter.lease === targetLease) liveWriter.lease = priorLease;
          const attempt = async operation => {
            try { await operation(); } catch (failure) { rollbackErrors.push(failure); }
          };
          await attempt(() => {
            if (state !== undefined) {
              state.meta = oldStateMeta;
              state.materialized = oldMaterialized;
            }
          });
          await attempt(() => coordinator?.preparations?.invalidate?.(sessionId));
          if (rebinding) {
            await attempt(() => binding.restoreData());
            await attempt(() => { if (oldLiveHeader) liveSession.header = oldLiveHeader; });
            await attempt(() => { if (oldWriterHeader) liveWriter.header = oldWriterHeader; });
          }
          for (const [index, previous] of [
            ["headers", oldIndexedHeader], ["sessionPaths", oldIndexedPath],
            ["invalidSessionPaths", oldInvalidPath]
          ]) {
            await attempt(() => previous === undefined ? registry[index]?.delete?.(sessionId) : registry[index]?.set?.(sessionId, previous));
          }
          // Restore the source artifact before asking the registry to reattach it.
          try {
            await restoreSource();
          } catch (failure) { rollbackErrors.push(failure); }
          if (targetAttached || detachedFrom.length) await attempt(() => registry.enqueueOperation(async () => {
            if (targetAttached) {
              const row = registry.list().find(candidate => candidate.id === target.id);
              if (!row) rejectMove();
              await row.detachSession(sessionId);
            }
            for (const id of detachedFrom) {
              const entity = registry.list().find(candidate => candidate.id === id);
              if (!entity) throw new Error(hostMessage("无法恢复工作区归属：") + id);
              await entity.attachSession(sessionId);
            }
          }));
          if (rollbackErrors.length) {
            throw new AggregateError([error, ...rollbackErrors], hostMessage("移动失败且回滚不完整，请检查源文件 ") + oldPath
              + hostMessage("、备份 ") + oldHidden + hostMessage(" 与目标 ") + newPath + "：" + rollbackErrors.map(safeErrorMessage).join("；"));
          }
          throw error;
        }

        if (v3 && liveSession) {
          try {
            if (targetLease) {
              targetLease = undefined; // ownership has passed to the writer
              await priorLease.release();
            }
            await ctx.sessions.flush(liveSession);
            const stored = await readSessionFile(newPath, { preserveFrames: true });
            const events = stored.content.trimEnd().split("\n").slice(-plan.changes.length).map(JSON.parse);
            if (stored.meta.cwd !== targetPath || !plan.changes.every(([type, data], i) =>
              events[i]?.type === type && events[i].seq === liveSeq + i &&
              events[i].data?.cwd === data.cwd && events[i].data?.id === data.id)) rejectMove("move-flush-failed");
          } catch (cause) {
            throw Object.assign(new Error(hostMessage("工作区记录已更新，但无法确认日志写入完成。请保留备份并重新检查") + " " + oldHidden), { cause });
          }
        }
        // rebindLiveWriter() above retargeted the existing writer before
        // cleanup, so subsequent routed events use the target cwd without
        // replacing the handle retained by the live agent.
        try { await rm(oldHidden, { force: true }); } catch { /* best-effort */ }
        try {
          await assertSessionDirectory(root, dirname(oldPath), sessionId);
          if (!sourceLock && !inPlace) await rmdir(dirname(oldPath));
        } catch (error) { ctx.logger.warn(`session-manager: old directory retained: ${String(error)}`); }

        movedArtifact = { header: newHeader, rest: bodyRehome.rest, workingDirectory: bodyRehome.status, modern: plan.modern };

        return {
          ok: true,
          sessionId,
          moved: true,
          fromWorkspaceIds: detachedFrom,
          toWorkspaceId: target.id,
          toWorkspaceTitle: target.title || target.id,
          artifactFrom: oldPath,
          artifactTo: newPath,
          wasLive: liveSession !== void 0 || liveAgent !== void 0
        };
      };
      const result = await serialize(async () => {
        const source = recovery ? { path: recovery.path } : await readSessionArtifact(sessionId, undefined, { storedHeader, headerOnly: true });
        if (!source) throw new Error(hostMessage("读取会话工件失败：未找到会话文件"));
        const dir = dirname(source.path);
        const lockPath = join(dir, "session.lock");
        const lock = await lstat(lockPath, { bigint: true }).catch(error => {
          if (error.code !== "ENOENT") throw error;
          return undefined;
        });
        if (lock && !lock.isFile()) throw new Error(hostMessage("源会话目录含额外文件：session.lock 必须是普通文件"));
        if (lock && lock.size !== 0n) throw new Error(hostMessage("源 session.lock 含有未知数据，已停止移动"));
        if (liveSession && process.platform !== "win32" && (lock || typeof persistence.acquireLease === "function")) {
          const held = liveWriterOf(persistence, sessionId)?.lease?.held;
          const inode = held?.kind === "posix" ? await held.handle.stat({ bigint: true }) : undefined;
          if (!lock || !inode || inode.ino !== lock.ino || inode.dev !== lock.dev) {
            throw new Error(hostMessage("无法确认当前 writer 持有源会话写锁，已停止移动"));
          }
        }
        let lease;
        const tracker = persistence.tracker;
        try {
          if (v3 && !liveSession && typeof tracker?.claimWrite === "function") {
            if (typeof tracker.releaseClaim !== "function" || !tracker.writers || tracker.pendingOf?.(sessionId)) rejectMove("session-active");
            tracker.claimWrite(sessionId);
            claimed = true;
          }
          if (!liveSession && (lock || ((v3 || process.platform !== "win32") && typeof persistence.acquireLease === "function"))) {
            if (typeof persistence.acquireLease !== "function") throw new Error(hostMessage("无法验证源会话写锁，请检查持久化后端"));
            lease = await persistence.acquireLease(sessionId, undefined, dir);
            if (typeof lease?.release !== "function") throw new Error(hostMessage("宿主未提供有效的源会话租约，已停止移动"));
          }
          const before = await fileIdentity(source.path);
          const raw = await readSessionFile(source.path, { preserveFrames: v3, maxOutputLength: recovery?.maxBytes });
          if (await fileIdentity(source.path) !== before) rejectMove();
          const sourceLock = lock || lease?.held?.kind === "posix" ? lockPath : undefined;
          return await moveArtifact(raw, sourceLock, before);
        } finally {
          try { await targetLease?.release(); }
          finally {
            try { await lease?.release(); }
            finally { if (claimed && tracker.writers.get(sessionId) === null) tracker.releaseClaim(sessionId); }
          }
        }
      });

      const cache = ctx.get("sessionProjectionCache") ?? adapter.projectionCache;
      if (cache !== void 0 && typeof cache.coldSnapshot === "function") {
        try {
          const isThreeArg = typeof cache.cachedSnapshot === "function" || cache.coldSnapshot.length >= 3;
          await refoldSessionProjection({
            sessionId,
            header: movedArtifact?.header,
            movedArtifactRest: movedArtifact?.rest,
            isThreeArgCache: isThreeArg,
            cache,
            liveSession,
            caller: "post-move"
          });
        } catch (error) {
          ctx.logger.warn(`session-manager: post-move cache refresh failed for "${sessionId}": ${String(error)}`);
        }
      } else if (cache !== void 0 && liveSession === void 0) {
        // DSH 0.3.0-rc.1 removed SessionProjectionCache.coldSnapshot()/cachedSnapshot():
        // the source cwd no longer identifies this log. A full open will
        // refold it. Merely listing cold sessions does not rebuild titles.
        try {
          const table = typeof cache.requireTable === "function" ? cache.requireTable() : undefined;
          if (typeof table?.delete === "function") {
            await table.delete(sessionId);
          }
        } catch (error) {
          ctx.logger.warn(`session-manager: post-move projection cache sync failed for "${sessionId}": ${safeErrorMessage(error)}`);
        }
      }
      // On older hosts the artifact header was rewritten, but the folded
      // `workingDirectory` projection was not. Align it now -- after the
      // artifact has been published (a live session's change event must land in
      // the moved log) and after the registry swap.
      let workingDirectory = movedArtifact?.workingDirectory ?? "not-needed";
      let restartRequired = false;
      if (liveSession !== void 0) {
        const rehomed = v3 ? { status: "recorded" } : await rehomeLiveWorkingDirectory({
          agent: liveAgent, session: liveSession, targetPath,
          modern: movedArtifact.modern || !!liveSession.readonlyView
        });
        workingDirectory = rehomed.status;
        if (rehomed.status === "restart-required") restartRequired = true;
        if (rehomed.status === "synced" || rehomed.status === "recorded" || typeof cache?.coldSnapshot !== "function") {
          // The refold above seeds from the projection cache, so it cannot see
          // a change committed after the move: checkpoint what the live
          // session now actually folds (this flushes the new event first).
          if (cache !== void 0 && typeof cache.write === "function") {
            try {
              await cache.write(liveSession);
            } catch (error) {
              ctx.logger.warn(`session-manager: post-move working-directory checkpoint failed for "${sessionId}": ${safeErrorMessage(error)}`);
            }
          }
        }
      } else if (workingDirectory === "restart-required") {
        restartRequired = true;
      }
      result.workingDirectory = workingDirectory;
      result.restartRequired = restartRequired;
      // The agent is still live (no teardown). The session's in-memory
      // header was rewritten above and the workspace registry updated;
      // future writes go through persistence.locate() against the new
      // cwd, so the file at the new location accumulates new events.
      // Re-resuming the agent here re-creates a half-initialized
      // Session/agent pair and leaves the client UI in a "session
      // unavailable" state (agent/status is only emitted on PHASE
      // CHANGES, never on agent construction). Leaving the live
      // agent/session in place avoids the broken UI entirely.
            ctx.logger.info(`session-manager: moved "${sessionId}" to workspace "${target.id}" (in-place file rename, live agent retained)`);
      return result;
    };
    /* === preset-migration (session-manager v0.3.0) === */
    const NL = String.fromCharCode(10);

    const scanSelectedEvents = (content) => {
      const out = [];
      const newlineAt = content.indexOf(NL);
      const after = newlineAt === -1 ? content : content.slice(newlineAt + 1);
      for (const line of after.split(NL)) {
        if (line.length === 0) continue;
        let obj;
        try { obj = JSON.parse(line); } catch { continue; }
        if (obj !== null && typeof obj === "object" && obj.type === "agent-preset/selected" && obj.data !== void 0 && typeof obj.data.agentPreset === "string") {
          out.push({ agentPreset: obj.data.agentPreset, time: obj.time, seq: obj.seq });
        }
      }
      return out;
    };

    const scanPreset = async (filter) => {
      // Pull the full preset roster so the UI shows every available preset,
      // not just the ones currently used by some session.
      let allPresetIds = [];
      try {
        const ap = ctx.get("agentPresets");
        if (ap !== void 0 && typeof ap.list === "function") {
          const list = await ap.list();
          for (const p of (list || [])) {
            if (p && typeof p.id === "string" && p.id.length > 0) allPresetIds.push(p.id);
          }
        }
      } catch { /* ignore -- fall back to used presets only */ }

      const persistence = adapter.persistence;
      if (persistence === void 0) throw new Error("sessionPersistence service unavailable");
      // Enumeration normalizes backend snapshots and retains the legacy
      // raw-id disk fallback. Incomplete reads never authorize reconciliation.
      let headers = [];
      try {
        headers = await listSessionHeaders(persistence, adapter.homePath);
      } catch (probeError) {
        throw new Error("failed to enumerate sessions: " + String(probeError.message ?? probeError));
      }
      let allowedIds = null;
      const workspaceId = filter !== void 0 && typeof filter === "object" ? filter.id : void 0;
      if (typeof workspaceId === "string" && workspaceId !== "") {
        const registry = ctx.get("workspaceRegistry");
        if (registry !== void 0 && typeof registry.list === "function") {
          const all = registry.list();
          const ws = all.find((entity) => entity.id === workspaceId);
          if (ws === void 0) {
            const error = new Error("workspace not found: " + workspaceId);
            error.code = "workspace-not-found";
            throw error;
          }
          allowedIds = new Set();
          for (const id of workspaceMemberIds(ws)) allowedIds.add(id);
        }
      }
      const requestedSessionId = filter !== void 0 && typeof filter === "object" && typeof filter.sessionId === "string"
        ? filter.sessionId
        : "";
      if (requestedSessionId !== "") assertSessionId(requestedSessionId);
      const out = [];
      for (const header of headers) {
        if (requestedSessionId !== "" && header.id !== requestedSessionId) continue;
        if (allowedIds !== null && !allowedIds.has(header.id)) continue;
        if (isHiddenChildOrigin(header.origin)) continue;
        const raw = await readSessionArtifact(header.id, undefined, { storedHeader: header });
        if (raw === void 0) continue;
        const newlineAt = raw.content.indexOf(NL);
        if (newlineAt === -1) continue;
        let headerObj;
        try { headerObj = JSON.parse(raw.content.slice(0, newlineAt)); } catch { continue; }
        let selected = scanSelectedEvents(raw.content);
        const live = ctx.sessions.get(header.id);
        if (live !== void 0) {
          const liveEvents = Array.isArray(live.events)
            ? live.events
            : Array.isArray(live.log) ? live.log : [];
          const liveSelected = liveEvents
            .filter((event) => event?.type === "agent-preset/selected" && typeof event.data?.agentPreset === "string")
            .map((event) => ({ agentPreset: event.data.agentPreset, time: event.time, seq: event.seq }));
          if (liveSelected.length > selected.length) selected = liveSelected;
        }
        const finalPreset = selected.length > 0 ? selected[selected.length - 1].agentPreset : headerObj.agentPreset;
        out.push({ sessionId: header.id, cwd: header.cwd, origin: header.origin, headerPreset: headerObj.agentPreset, selectedEvents: selected, finalPreset });
      }
      // Targets come only from the live roster. A deleted preset can still be
      // displayed as this session's current value, but must not be offered as
      // a destination.
      return { rows: out, availablePresets: Array.from(new Set(allPresetIds)) };
    };

    /**
     * Rewrite the effective preset of one conversation in place on disk.
     * The 0.4.6+ flow is no-teardown: when a live session is in store we
     * append the new agent-preset/selected event via Session.append() and
     * flush through SessionStore.flush(); for cold sessions we rewrite
     * the last matching event directly on the existing artifact. In both
     * cases the live agent/session is left intact, the api-gateway chat
     * panel stays available, and the projection picks up the new value
     * on the next event fold.
     */
    /** Cold-path preset migration: read disk, rewrite, publish. Works whether
     * or not the session is currently in the coordinator, and does not depend on
     * `coordinator.states` carrying a fresh `meta.cwd`. */
    const applyMigrationToArtifact = async (args) => {
      const sessionId = typeof args.sessionId === "string" ? args.sessionId : "";
      const toPreset = typeof args.toPreset === "string" ? args.toPreset : "";
      const liveSession = (args !== void 0 && typeof args === "object") ? args.liveSession : void 0;
      const persistence = adapter.persistence;
      if (persistence === void 0) throw new Error("sessionPersistence service unavailable");
      const coordinator = persistence.coordinator;
      const serialize = typeof coordinator?.serialize === "function"
        ? (operation) => coordinator.serialize(sessionId, operation)
        : (operation) => operation();
      return await serialize(async () => {
        const raw = await readSessionArtifact(sessionId);
        if (raw === void 0) {
          if (typeof persistence?.locate !== "function") {
            throw Object.assign(
              new Error(hostMessage("当前会话存储于 SQLite 或非 JSONL 持久化后端，暂不支持冷态预设迁移")),
              { code: "sqlite-migrate-unsupported" }
            );
          }
          throw new Error(`session "${sessionId}" has no artifact`);
        }
        const lines = raw.content.split(NL);
        if (lines.length < 2) throw new Error("session artifact has no header line");
        let header;
        try { header = JSON.parse(lines[0]); } catch { throw new Error("session header parse failed"); }
        if (header.id !== sessionId) throw new Error("session header id mismatch");

        let selectedIndex = -1;
        let selectedPreset;
        for (let index = 1; index < lines.length; index += 1) {
          if (lines[index] === "") continue;
          let event;
          try { event = JSON.parse(lines[index]); } catch { continue; }
          if (event?.type === "agent-preset/selected" && typeof event.data?.agentPreset === "string") {
            selectedIndex = index;
            selectedPreset = event.data.agentPreset;
          }
        }
        const oldPreset = selectedIndex >= 0 ? selectedPreset : header.agentPreset;
        if (oldPreset === toPreset) {
          return { sessionId, migrated: false, oldPreset, newPreset: toPreset };
        }

        if (selectedIndex >= 0) {
          const event = JSON.parse(lines[selectedIndex]);
          event.data = { ...event.data, agentPreset: toPreset };
          lines[selectedIndex] = JSON.stringify(event);
        } else {
          header.agentPreset = toPreset;
          lines[0] = JSON.stringify(header);
        }

        const artifactPath = raw.path ?? persistence.locate?.(raw.meta)?.path;
        if (typeof artifactPath !== "string") throw new Error("cannot locate session artifact");
        const replacementContent = lines.join(NL);
        const firstNewline = replacementContent.indexOf(NL);
        const bytes = await encodeArtifact(
          replacementContent.slice(0, firstNewline),
          replacementContent.slice(firstNewline + 1),
          artifactPath.endsWith(".zstd")
        );
        const home = adapter.homePath;
        await assertSessionDirectory(typeof home === "function" ? home("sessions") : undefined, dirname(artifactPath), sessionId);
        const published = await replaceSessionFile(artifactPath, bytes);
        if (published.backupPath) ctx.logger.warn("session-manager: retained backup " + published.backupPath);

        const state = coordinator?.states?.get?.(sessionId);
        if (state !== void 0 && selectedIndex < 0) state.meta = { ...state.meta, agentPreset: toPreset };
        coordinator?.preparations?.invalidate?.(sessionId);
        // Mirror the disk rewrite into the in-memory live session: the cold path
        // bypasses the persistence write controller (which is intentionally
        // skipped when its state is stale), so the session header, projection,
        // and downstream agent composition would otherwise keep reporting the old
        // preset. Update both the header and the in-memory event log so DSH's
        // `resolveSessionPreset` and any projection subscribers observe the new
        // preset from the same source.
        if (liveSession !== void 0) {
          try {
            const nextHeader = { ...(liveSession.header ?? {}), agentPreset: toPreset };
            try { liveSession.header = Object.freeze(nextHeader); }
            catch { liveSession.header = nextHeader; }
          } catch { /* live session may have been retired mid-flight */ }
          // Append the new selection to the live log so the session/store
            // observers (agent-presets, projections, ctx) fire their normal
            // `session/event` + `agent-preset/selected` pipeline. We append
            // unconditionally (not only when the disk had no prior selection)
            // because the in-memory projection reads the latest appended event
            // and the cold path deliberately skipped the persistence write
            // controller; the appended event will be persisted on the next
            // normal flush, keeping disk and memory consistent.
          if (typeof liveSession.append === "function") {
            try { liveSession.append("agent-preset/selected", { agentPreset: toPreset }); } catch { /* best-effort */ }
          }
        }
        return { sessionId, migrated: true, oldPreset, newPreset: toPreset };
      });
    };
    /** Rewrite exactly one conversation's effective Agent preset. */
    const migratePreset = async (opts) => {
      const sessionId = typeof opts.sessionId === "string" ? opts.sessionId : "";
      const toPreset = typeof opts.toPreset === "string" ? opts.toPreset.trim() : "";
      if (sessionId === "") { const e = new Error("sessionId required"); e.code = "bad-request"; throw e; }
      if (toPreset === "") { const e = new Error("toPreset required"); e.code = "bad-request"; throw e; }

      const presets = ctx.get("agentPresets");
      if (presets === void 0 || typeof presets.list !== "function") {
        throw new Error("agentPresets service unavailable");
      }
      const roster = await presets.list();
      const target = (roster || []).find((preset) => preset && preset.id === toPreset);
      if (target === void 0) {
        const available = (roster || []).map((preset) => preset?.id).filter(Boolean);
        throw new Error(`${hostMessage("Agent 预设 \"")}${toPreset}${hostMessage("\" 不存在（可用：")}${available.join(", ")}${hostMessage("）")}`);
      }
      if (target.broken !== void 0) throw new Error(`${hostMessage("Agent 预设 \"")}${toPreset}${hostMessage("\" 不可用：")}${target.broken}`);

      const liveSession = ctx.sessions.get(sessionId);
      let liveAgent;
      try { liveAgent = ctx.agents.get(sessionId); } catch { liveAgent = void 0; }
      if (liveSession?.activeTurn != null || liveAgent?.status === "running" || liveAgent?.busy === true) {
        throw Object.assign(new Error(hostMessage("会话正在运行，请先停止任务或等待本轮结束后再切换预设")), { code: "session-active" });
      }
      if (typeof ctx.waterfall === "function") {
        const activities = await ctx.waterfall("workspace/session-activity", { sessionId }, () => Promise.resolve([]));
        if (!Array.isArray(activities)) throw new Error(hostMessage("无法确认会话活动状态，未切换预设"));
        if (activities.length > 0) throw Object.assign(new Error(hostMessage("会话仍有活动任务，请先停止后再切换预设")), { code: "session-active" });
      }
      // Resolve persistence up front so the live path can read the coordinator
      // without tripping JavaScript's temporal dead zone on `const persistence`.
      const applyPreset = async () => {
        const persistence = adapter.persistence;
        if (persistence === void 0) throw new Error("sessionPersistence service unavailable");

        if (liveSession !== void 0) {
          const coordinator = persistence.coordinator;
          const states = coordinator?.states;
          const beforeState = states?.get?.(sessionId);
          const liveCwd = liveSession.header?.cwd;
          const liveWriter = liveWriterOf(persistence, sessionId);
          const canRecompose = liveAgent !== void 0
            && liveAgent.ctx !== void 0
            && typeof presets.recompose === "function";
          const composedBefore = (liveAgent !== void 0 && liveAgent.ctx !== void 0 && typeof presets.composedPreset === "function")
            ? presets.composedPreset(liveAgent.ctx)
            : void 0;
          // DSH 0.2.x+ / 0.3.x handle-based persistence removed `persistence.coordinator`
          // in favor of `persistence.tracker`. Only treat a live session as stale when an
          // actual legacy coordinator state disagrees OR when an attached live writer's header
          // cwd lags behind liveSession.header.cwd (e.g. right after moveSession).
          const coordinatorStale = coordinator !== void 0 && (
            beforeState === void 0
            || beforeState.meta?.cwd === void 0
            || (liveCwd !== void 0 && beforeState.meta.cwd !== liveCwd)
          );
          const writerStale = liveWriter !== void 0
            && liveCwd !== void 0
            && liveWriter.header?.cwd !== void 0
            && liveWriter.header.cwd !== liveCwd;
          if (coordinatorStale || writerStale) {
            const raw = await readSessionArtifact(sessionId);
            if (raw !== void 0) {
              let recomposed = false;
              if (canRecompose && composedBefore !== toPreset) {
                await presets.recompose(liveAgent.ctx, toPreset);
                recomposed = true;
              }
              let result;
              try {
                result = await applyMigrationToArtifact({ sessionId, toPreset, liveSession });
              } catch (error) {
                if (recomposed && typeof composedBefore === "string" && composedBefore !== toPreset) {
                  try { await presets.recompose(liveAgent.ctx, composedBefore); } catch { /* best-effort */ }
                }
                throw error;
              }
              if (result.migrated) { try { ctx.emit("agent-preset/selected", sessionId, toPreset); } catch { /* best-effort */ } }
              ctx.logger.info(`session-manager: migrated live preset for "${sessionId}" via fallback cold path (coordinatorStale=${String(coordinatorStale)}, writerStale=${String(writerStale)}, live cwd=${String(liveCwd)}, state cwd=${String(beforeState?.meta?.cwd)}, writer cwd=${String(liveWriter?.header?.cwd)})`);
              return {
                sessionId,
                migrated: result.migrated || recomposed,
                oldPreset: result.oldPreset ?? composedBefore,
                newPreset: toPreset,
                recomposed,
                restartRequired: liveAgent !== void 0 && !canRecompose
              };
            }
            // No artifact yet; fall through to the in-memory + flush path below,
            // which materializes the empty file using the live cwd.
          }
          let oldPreset;
          if (typeof presets.presetForSession === "function") {
            try {
              const projected = presets.presetForSession(liveSession);
              if (typeof projected === "string" && projected.length > 0) {
                oldPreset = projected;
              }
            } catch { /* fall back to log scan */ }
          }
          if (typeof oldPreset !== "string" || oldPreset.length === 0) {
            oldPreset = liveSession.header?.agentPreset;
            // SessionStore implementations from older DSH builds may expose the
            // history as `log` rather than the newer `events` snapshot getter.
            // Do not dereference `.length` on an absent compatibility surface.
            const liveEvents = Array.isArray(liveSession.events)
              ? liveSession.events
              : Array.isArray(liveSession.log) ? liveSession.log : [];
            for (let index = liveEvents.length - 1; index >= 0; index -= 1) {
              const event = liveEvents[index];
              if (event?.type === "agent-preset/selected" && typeof event.data?.agentPreset === "string") {
                oldPreset = event.data.agentPreset;
                break;
              }
            }
          }
          const needsLogEvent = oldPreset !== toPreset;
          const needsRecompose = canRecompose && (needsLogEvent || (composedBefore !== void 0 && composedBefore !== toPreset));
          if (!needsLogEvent && !needsRecompose) {
            return { sessionId, migrated: false, oldPreset, newPreset: toPreset, recomposed: false, restartRequired: false };
          }
          let recomposed = false;
          if (needsRecompose) {
            await presets.recompose(liveAgent.ctx, toPreset);
            recomposed = true;
          }
          if (needsLogEvent) {
            try {
              if (typeof liveSession.append !== "function") {
                throw new Error("liveSession.append unavailable");
              }
              liveSession.append("agent-preset/selected", { agentPreset: toPreset });
              if (typeof ctx.sessions?.flush === "function") {
                await ctx.sessions.flush(liveSession);
              }
            } catch (error) {
              if (recomposed && typeof composedBefore === "string" && composedBefore !== toPreset) {
                try { await presets.recompose(liveAgent.ctx, composedBefore); } catch { /* best-effort */ }
              }
              throw error;
            }
            const cache = ctx.get("sessionProjectionCache") ?? adapter.projectionCache;
            if (typeof cache?.write === "function") {
              try { await cache.write(liveSession); } catch { /* best-effort */ }
            }
          }
          ctx.logger.info(`session-manager: migrated live preset for "${sessionId}" from "${String(oldPreset ?? composedBefore)}" to "${toPreset}" (recomposed=${String(recomposed)})`);
          return {
            sessionId,
            migrated: true,
            oldPreset: oldPreset ?? composedBefore,
            newPreset: toPreset,
            recomposed,
            restartRequired: liveAgent !== void 0 && !canRecompose
          };
        }

        // A session absent from SessionStore is cold. If an older plugin left its
        // exact Session object in the coordinator, retire that proven orphan by
        // the coordinator's own drain path instead of deleting owner bookkeeping.
        const coordinator = persistence.coordinator;
        let tracked = coordinator?.states?.get?.(sessionId);
        if (tracked?.owner !== void 0 && ctx.sessions.get(sessionId) === void 0) {
          coordinator.retire?.(tracked.owner);
          const retirement = coordinator.retirements?.get?.(sessionId);
          if (retirement !== void 0) await retirement;
          tracked = coordinator.states?.get?.(sessionId);
          if (tracked?.owner !== void 0) {
            throw new Error(`${hostMessage("会话 ")}${sessionId}${hostMessage(" 仍有未释放的持久化 owner，已停止迁移以保护数据")}`);
          }
        }

        const result = await applyMigrationToArtifact({ sessionId, toPreset, liveSession });

        if (result.migrated) {
          try {
            const cache = ctx.get("sessionProjectionCache") ?? adapter.projectionCache;
            const table = typeof cache?.requireTable === "function" ? cache.requireTable() : undefined;
            if (typeof table?.delete === "function") {
              await table.delete(sessionId);
            }
          } catch (error) {
            ctx.logger.warn(`session-manager: cold preset projection cache invalidation failed for "${sessionId}": ${safeErrorMessage(error)}`);
          }
          try { ctx.emit("agent-preset/selected", sessionId, toPreset); } catch { /* best-effort */ }
          ctx.logger.info(`session-manager: migrated cold preset for "${sessionId}" from "${String(result.oldPreset)}" to "${toPreset}"`);
        }
        return { ...result, recomposed: false, restartRequired: false };
      };
      // Public idle-only admission prevents a new turn racing the asynchronous
      // roster/activity checks. It never queues a preset for a later turn.
      if (typeof liveAgent?.runMaintenance === "function") {
        let entered = false;
        try { return await liveAgent.runMaintenance(() => { entered = true; return applyPreset(); }); }
        catch (error) {
          if (!entered) throw Object.assign(new Error(hostMessage("会话已开始运行，请停止任务后再切换预设"), { cause: error }), { code: "session-active" });
          throw error;
        }
      }
      return applyPreset();
    };

      /** Read one session artifact verbatim, falling back to direct disk access when the
     * configured persistence backend cannot see the id (e.g. an older DSH build
     * wrote a "session.v2.jsonl.zstd" file under the raw-id directory).
     */
    const readSessionArtifact = async (sessionId, signal, { headerOnly = false, storedHeader } = {}) => {
      assertSessionId(sessionId);
      const persistence = adapter.persistence;
      const dshHomePath = adapter.homePath;
      const root = typeof dshHomePath === "function" ? dshHomePath("sessions") : undefined;
      const read = async (path) => headerOnly
        ? { meta: await readSessionHeader(path), path }
        : readSessionFile(path);
      // Use cheap index metadata as a location hint, never a decoded readRaw
      // payload. Move/preset scans can reuse headers they already enumerated.
      let header = storedHeader;
      if (header === undefined && typeof persistence?.list === "function") {
        try {
          header = (await persistence.list()).map(normalizeSessionHeader).find(item => item?.id === sessionId);
        } catch (error) { if (signal?.aborted) throw error; }
      }
      if (header !== undefined && typeof persistence?.locate === "function") {
        const path = persistence.locate(header)?.path;
        if (typeof path === "string") {
          try {
            await assertSessionDirectory(root, dirname(path), sessionId);
            const artifact = await read(path);
            if (artifact.meta.id !== sessionId) throw new Error(hostMessage("会话工件 header id 与请求不一致"));
            return artifact;
          } catch (error) { if (error.code !== "ENOENT") throw error; }
        }
      }
      if (typeof root !== "string") throw new Error(hostMessage("无法定位并验证会话工件目录"));
      let projects;
      try { projects = await readdir(root, { withFileTypes: true }); }
      catch (error) { if (error.code === "ENOENT") return undefined; throw error; }
      for (const proj of projects) {
        if (!proj.isDirectory() || proj.isSymbolicLink() || proj.name === ".segments") continue;
        for (const candidate of candidateSessionDirs(sessionId)) {
          const dir = join(root, proj.name, candidate);
          try { await assertSessionDirectory(root, dir, sessionId); }
          catch (error) { if (error.code === "ENOENT") continue; throw error; }
          for (const filename of ARTIFACT_NAMES) {
            try {
              const artifact = await read(join(dir, filename));
              if (artifact.meta.id !== sessionId) {
                if (candidate === candidateSessionDirs(sessionId)[0]) {
                  throw new Error(hostMessage("会话工件 header id 与请求不一致"));
                }
                break;
              }
              return artifact;
            } catch (error) { if (error.code !== "ENOENT") throw error; }
          }
        }
      }
      return undefined;
    };

  const sessionDirOf = async (sessionId, storedHeader) => {
    // Require a matching artifact header instead of deleting an arbitrary
    // directory merely because its name matches user input.
    const artifact = await readSessionArtifact(sessionId, undefined, { headerOnly: true, storedHeader });
    return artifact === undefined ? undefined : dirname(artifact.path);
  };

  const diskHeaderCache = new Map();
  let activeHeaderScan = null;

  const acquireHeaderScan = async (signal) => {
    if (!activeHeaderScan) {
      const controller = new AbortController();
      const progress = { stage: "persistence-list", scannedCount: 0, currentTarget: "", startedAt: Date.now() };
      const entry = {
        promise: null,
        controller,
        progress,
        waiters: 0,
        settled: false
      };
      entry.promise = scanSessionHeaders(adapter.persistence, adapter.homePath, {
        signal: controller.signal,
        failFastOnListError: true,
        deletionScan: true,
        diskHeaderCache,
        progress
      }).finally(() => {
        entry.settled = true;
        if (activeHeaderScan === entry) activeHeaderScan = null;
      });
      activeHeaderScan = entry;
    }
    const entry = activeHeaderScan;
    entry.waiters += 1;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      entry.waiters = Math.max(0, entry.waiters - 1);
      signal?.removeEventListener?.("abort", onCallerAbort);
      if (!entry.settled && entry.waiters === 0) {
        entry.controller.abort();
      }
    };
    const onCallerAbort = () => release();
    signal?.addEventListener?.("abort", onCallerAbort, { once: true });
    try {
      if (signal?.aborted) throw createAbortError(signal);
      const scanResult = await raceWithAbort(entry.promise, signal);
      return { scanResult, progress: { ...entry.progress } };
    } catch (error) {
      const errObj = error instanceof Error ? error : new Error(safeErrorMessage(error));
      if (!errObj.scanProgress) errObj.scanProgress = { ...entry.progress };
      throw errObj;
    } finally {
      release();
    }
  };

  /**
   * Enumerate all descendant hidden child session headers (subagent & side) for one or more root session IDs.
   * Recursively traverses hidden-child relations ((origin === "subagent" || origin === "side") && parentSession === parentId).
   * Normal fork sessions and rewind sessions (origin === "rewind") are strictly ignored.
   * Only returns verified local sessions with valid directories or live runtime state.
   */
  const findDescendantSubagents = async (rootSessionIds, options = {}) => {
    const signal = options?.signal;
    const roots = Array.from(new Set((rootSessionIds || []).filter(id => typeof id === "string" && id.trim() !== "")));
    if (roots.length === 0) return [];
    for (const id of roots) assertSessionId(id);

    const headerMap = new Map();
    try {
      const cached = adapter.cachedSessionHeaders?.();
      if (Array.isArray(cached)) {
        for (const h of cached) if (h?.id) headerMap.set(h.id, h);
      }
    } catch { /* proceed */ }

    try {
      const live = adapter.sessions?.list?.();
      if (Array.isArray(live)) {
        for (const s of live) if (s?.header?.id) headerMap.set(s.header.id, s.header);
      }
    } catch { /* proceed */ }

    const { scanResult, progress: scanProgress } = await acquireHeaderScan(signal);
    const refuse = errors => {
      const details = [...new Set(errors.map(safeErrorMessage))];
      const summary = details.slice(0, 20).join("; ") || hostMessage("扫描未完成");
      throw Object.assign(new Error(hostMessage("扫描子智能体会话失败 (元数据不完整): ") + summary), {
        scanProgress, scanIssues: { count: details.length, details: details.slice(0, 20) }
      });
    };
    if (!scanResult?.complete || scanResult.errors.length) refuse(scanResult?.errors || []);
    const restricted = scanResult.restricted ?? new Map();
    for (const header of scanResult.headers) {
      const known = headerMap.get(header.id);
      if (restricted.has(header.id) && known &&
          (known.parentSession !== header.parentSession || known.origin !== header.origin)) refuse([restricted.get(header.id)]);
    }
    if (Array.isArray(scanResult.headers)) {
      for (const h of scanResult.headers) {
        if (h?.id) {
          headerMap.set(h.id, { ...(headerMap.get(h.id) || {}), ...h });
        }
      }
    }

    const childrenByParent = new Map();
    for (const header of headerMap.values()) {
      if (!isHiddenChildOrigin(header.origin) || !header.parentSession) continue;
      let children = childrenByParent.get(header.parentSession);
      if (!children) {
        children = [];
        childrenByParent.set(header.parentSession, children);
      }
      children.push(header);
    }
    const visited = new Set(roots);
    const parents = [...roots];
    const descendants = [];
    for (let index = 0; index < parents.length; index++) {
      for (const child of childrenByParent.get(parents[index]) || []) {
        if (visited.has(child.id)) continue;
        visited.add(child.id);
        parents.push(child.id);
        descendants.push(child);
      }
    }

    const blocked = [];
    for (const [id, reason] of restricted) {
      const chain = new Set();
      let current = headerMap.get(id);
      while (current && isHiddenChildOrigin(current.origin) && !chain.has(current.id)) {
        chain.add(current.id);
        current = headerMap.get(current.parentSession);
      }
      if (!current || chain.has(current.id) || visited.has(id)) blocked.push(reason);
    }
    if (blocked.length) refuse(blocked);

    const verifyProgress = { stage: "verify-descendants", scannedCount: 0, currentTarget: "" };
    const verifiedDescendants = [];
    for (const sub of descendants) {
      if (signal?.aborted) {
        throw Object.assign(createAbortError(signal), { scanProgress: { ...verifyProgress } });
      }
      verifyProgress.scannedCount += 1;
      verifyProgress.currentTarget = sub.id;
      assertSessionId(sub.id);
      const dir = await raceWithAbort(sessionDirOf(sub.id, sub), signal);
      const isLive = ctx.sessions?.get?.(sub.id) !== undefined || safeGetAgent(sub.id) !== undefined;
      if (dir !== undefined || isLive) {
        verifiedDescendants.push({ ...sub, dir });
      }
    }

    return verifiedDescendants;
  };

  /**
   * Safety check and activity stop for a session before deletion.
   * If running, cancels work and awaits public idle/activity interfaces.
   * If it cannot be safely stopped, rejects deletion.
   */
  const assertAndStopActiveSession = async (sessionId, isSubagent = false, alreadyStopped = false) => {
    assertSessionId(sessionId);
    const liveSession = ctx.sessions?.get?.(sessionId);
    const liveAgent = safeGetAgent(sessionId);

    const activeTurn = liveSession?.activeTurn;
    const agentRunning = liveAgent?.status === "running" || liveAgent?.busy === true;
    let waterfallActivities = [];
    if (typeof ctx.waterfall === "function") {
      try {
        waterfallActivities = await ctx.waterfall("workspace/session-activity", { sessionId }, () => Promise.resolve([]));
      } catch (err) {
        throw new Error(`${hostMessage("无法检查会话 '")}${sessionId}${hostMessage("' 的活动状态: ")}${safeErrorMessage(err)}`);
      }
    }

    const isActive = activeTurn !== undefined || agentRunning || (Array.isArray(waterfallActivities) && waterfallActivities.length > 0);
    if (!isActive) return;

    const registry = ctx.get("workspaceRegistry") ?? ctx.workspaceRegistry ?? adapter.workspaceRegistry;
    const hasAgent = liveAgent !== void 0;
    const hasStopFn = typeof registry?.stopSessionActivity === "function" || typeof ctx.parallel === "function" || typeof liveAgent?.cancel === "function";

    if (!hasStopFn) {
      const label = isSubagent ? `${hostMessage("子智能体 '")}${sessionId}'` : `${hostMessage("会话 '")}${sessionId}'`;
      throw new Error(`${hostMessage("无法安全停止运行中的")}${label}${hostMessage(": 没有可用的停止接口")}`);
    }

    if (hasAgent) {
      if (typeof liveAgent.cancel === "function") {
        await awaitSessionStep(liveAgent.cancel({ kind: "disposed" }), `${hostMessage("取消会话 '")}${sessionId}' Agent`);
      }
    }

    if (!alreadyStopped && typeof registry?.stopSessionActivity === "function") {
      try { await awaitSessionStep(registry.stopSessionActivity(sessionId), `${hostMessage("停止会话 '")}${sessionId}${hostMessage("' 活动")}`); }
      catch (err) {
        throw new Error(`${hostMessage("停止会话 '")}${sessionId}${hostMessage("' 活动失败: ")}${safeErrorMessage(err)}`);
      }
    } else if (!alreadyStopped && typeof ctx.parallel === "function") {
      try { await awaitSessionStep(ctx.parallel("workspace/session-stop", stopRequest(registry, sessionId)), `${hostMessage("停止会话 '")}${sessionId}${hostMessage("' 活动")}`); }
      catch (err) {
        throw new Error(`${hostMessage("停止会话 '")}${sessionId}${hostMessage("' 活动失败: ")}${safeErrorMessage(err)}`);
      }
    }

    if (typeof liveAgent?.whenIdle === "function") await awaitSessionStep(liveAgent.whenIdle(), `${hostMessage("等待会话 '")}${sessionId}${hostMessage("' Agent 空闲")}`);
    const postAgent = safeGetAgent(sessionId);
    if (postAgent?.status === "running" || postAgent?.busy === true) {
      const label = isSubagent ? `${hostMessage("子智能体 '")}${sessionId}'` : `${hostMessage("会话 '")}${sessionId}'`;
      throw new Error(`${label}${hostMessage(" 仍在运行中，无法安全停止")}`);
    }
    const remaining = typeof ctx.waterfall === "function"
      ? await awaitSessionStep(ctx.waterfall("workspace/session-activity", { sessionId }, () => Promise.resolve([])), `${hostMessage("确认会话 '")}${sessionId}${hostMessage("' 已停止")}`)
      : [];
    if (!Array.isArray(remaining) || remaining.length > 0 || liveSession?.activeTurn != null) {
      throw new Error(`${hostMessage("会话 '")}${sessionId}${hostMessage("' 仍有活动任务，未删除文件")}`);
    }
  };

  const isNonJsonlStoredSession = async (sessionId) => {
    if (typeof adapter.persistence?.locate === "function") return false;
    try {
      const stat = await adapter.statSession(sessionId);
      if (stat !== undefined && stat !== null && typeof stat?.location?.path !== "string") {
        return true;
      }
    } catch { /* ignore */ }
    try {
      const headers = await adapter.listSessionHeaders?.();
      if (Array.isArray(headers) && headers.some(h => h?.id === sessionId)) {
        return true;
      }
    } catch { /* ignore */ }
    return false;
  };

  const finishDeletion = async (sessionId, projectionDeletion, detached, cleanupWarnings, blank = false) => {
    // Use the host queue to remove both its in-memory row and durable record.
    // Tombstones installed before disposal also stop writes still awaiting flush.
    try {
      await assertProjectionCachePath(dirname(adapter.homePath("storages")), sessionId);
      if (projectionDeletion) await projectionDeletion.remove();
      else {
        const file = adapter.homePath("storages", "session_projcache", "sessions", `${sessionId}.json`);
        if (existsSync(file)) throw new Error(hostMessage("宿主投影缓存删除接口不可用，缓存尚未清理"));
      }
    } catch (error) {
      cleanupWarnings.push(hostMessage("会话已删除，但投影缓存清理失败: ") + safeErrorMessage(error));
    }
    try {
      if (projectionDeletion?.legacyRetained) await removeLegacyProjectionCache(dirname(adapter.homePath("storages")), sessionId);
      else if (!projectionDeletion?.legacyManaged && existsSync(adapter.homePath("storages", "session_projcache.json"))) {
        throw new Error(hostMessage("无法确认旧版缓存已停止写入，未修改文件"));
      }
    }
    catch (error) {
      cleanupWarnings.push(hostMessage("会话已删除，但旧版投影缓存清理失败: ") + safeErrorMessage(error));
    }

    // Controlled cleanup rejects all marks and archive references under lock.
    // Never remove an annotation created by another caller after its commit.
    if (!blank) {
      try {
        await annotations().remove(sessionId);
      } catch (error) {
        const warn = hostMessage("会话已删除，但独立标记清理失败: ") + safeErrorMessage(error);
        cleanupWarnings.push(warn);
        ctx.logger.warn("session-manager: " + warn);
      }

      try {
        await workspaceArchives().removeSession(sessionId);
      } catch (error) {
        const warn = `${hostMessage("会话 '")}${sessionId}${hostMessage("' 已删除，但工作区归档记录清理失败: ")}` + safeErrorMessage(error);
        cleanupWarnings.push(warn);
        ctx.logger.warn("session-manager: " + warn);
      }
    }

    // Live detach already triggers this through the host's Session controller.
    // Cold sessions have no Session instance. Notify clients with the ID event.
    if (!detached) {
      try {
        ctx.emit?.("api-session/removed", sessionId);
      } catch (error) {
        const warn = hostMessage("会话已删除，但会话列表同步失败: ") + safeErrorMessage(error);
        cleanupWarnings.push(warn);
        ctx.logger.warn("session-manager: " + warn);
      }
    }

    // Wait for integration cleanup, with a bound on third-party listeners.
    try {
      await awaitWithTimeout(
        ctx.parallel?.("session-manager/session-deleted", { sessionId }),
        3000,
        new Error(`${hostMessage("等待会话 '")}${sessionId}${hostMessage("' 删除通知监听器超时")}`)
      );
    } catch (error) {
      const detail = Array.isArray(error?.errors) && error.errors.length > 0
        ? error.errors.map(safeErrorMessage).join("; ")
        : safeErrorMessage(error);
      const warn = hostMessage("会话已删除，但关联插件同步失败: ") + detail;
      cleanupWarnings.push(warn);
      ctx.logger.warn("session-manager: " + warn);
    }
  };

  // Release the existing Agent and session handles before taking a deletion reservation.
  const retireSession = async (sessionId, session, agent, writers) => {
    if (agent !== void 0) {
      // Stop any running turn (disposed-kind suppresses re-wake).
      await awaitSessionStep(agent.cancel({ kind: "disposed" }), `${hostMessage("取消会话 '")}${sessionId}' Agent`);
      // Only the host lifecycle owner may unwind agent.scope. Public idle
      // completion is sufficient to quiesce this driver without killing its factory.
      if (typeof agent.whenIdle === "function") await awaitSessionStep(agent.whenIdle(), `${hostMessage("等待会话 '")}${sessionId}${hostMessage("' Agent 空闲")}`);
      // Evict only this idle registration; lifetime teardown stays with its
      // owner. New hosts can publish the paired agent/disposed event here.
      try {
        const entry = ctx.agents?.store?.get?.(sessionId);
        if (entry?.agent === agent && typeof ctx.agents?.detachEntered === "function") ctx.agents.detachEntered(entry);
        else if (!entry || entry === agent || entry.agent === agent) ctx.agents?.store?.delete?.(sessionId);
      } catch (error) { throw new Error(`${hostMessage("无法移除会话 '")}${sessionId}${hostMessage("' 的 Agent 注册: ")}${safeErrorMessage(error)}`, { cause: error }); }
    }

    let detached = false;
    if (session !== void 0) {
      // Flush buffered events to disk first so the retirement drain is a no-op.
      if (typeof ctx.sessions?.flush === "function") await awaitSessionStep(ctx.sessions.flush(session), `${hostMessage("刷新会话 '")}${sessionId}'`);
      writers.push(...sessionWriters(adapter.persistence, sessionId));
      // Detach the session store entry: emits session/disposed, which the
      // persistence write-path answers with a final drain, and the API proxy
      // relays as host/session-removed so every connected client drops the row.
      try {
        const entry = ctx.sessions?.store?.get?.(sessionId);
        if (entry !== void 0 && typeof entry.detach === "function") {
          await awaitSessionStep(entry.detach(), `${hostMessage("分离会话 '")}${sessionId}'`);
          detached = true;
        }
      } catch (error) { throw new Error(`${hostMessage("无法安全分离会话 '")}${sessionId}': ${safeErrorMessage(error)}`, { cause: error }); }
    }
    await closeSessionWriters(adapter.persistence, sessionId, writers);
    return detached;
  };

  const announceDeletion = async (sessionIds, warnings) => {
    try {
      await awaitSessionStep(ctx.parallel?.("workspace/session-deleted", { sessionIds: sessionIds.slice() }),
        hostMessage("等待会话删除通知"));
    } catch (error) { warnings.push(safeErrorMessage(error)); }
  };

  // DSH 0.4 can reserve individual IDs. Calling registry.deleteSession here
  // would discover a new cascade outside the approved preview.
  const deleteReserved = async (rootId, descendants, rootWriters) => {
    const persistence = adapter.persistence, registry = adapter.workspaceRegistry;
    const ids = [rootId, ...descendants.map(sub => sub.id)];
    if (!persistence.capabilities?.().delete || typeof persistence.reserveDeletion !== "function" ||
        typeof ctx.parallel !== "function") {
      throw Error(hostMessage("宿主不支持安全预留删除，请先检查会话存储"));
    }
    const records = [], gone = [], warnings = [];
    const wasLive = !!(adapter.getSession(rootId) || safeGetAgent(rootId));
    const idsChanged = () => Object.assign(new Error(hostMessage("子会话范围已变化，请重新预览")), { code:"delete-preview-required" });
    const sameTree = async () => {
      const current = await findDescendantSubagents([rootId]);
      if (current.length !== descendants.length || current.some(s => !ids.includes(s.id))) throw idsChanged();
    };
    try {
      for (const id of ids) {
        const session = adapter.getSession(id);
        const writers = id === rootId ? rootWriters : sessionWriters(persistence, id);
        if (!session && writers.size > 0) rejectMove("session-active");
        const file = await readSessionArtifact(id, undefined, { headerOnly:true });
        records.push({ id, session, writers, header: session?.header ?? file?.meta });
      }
      await awaitSessionStep(ctx.parallel("workspace/session-stop", { sessionIds: ids.slice() }),
        hostMessage("停止会话活动"));
      for (const row of records) {
        const { id, session, writers } = row;
        const current = adapter.getSession(id);
        if (current && current !== session) throw idsChanged();
        await assertAndStopActiveSession(id, id !== rootId, true);
        row.detached = await retireSession(id, current, safeGetAgent(id), [...writers, ...sessionWriters(persistence,id)]);
        if (adapter.getSession(id)) rejectMove("session-active");
      }
      await sameTree();
      for (const row of records) {
        const { id } = row;
        const signal = AbortSignal.timeout(10000);
        const pending = Promise.resolve(persistence.reserveDeletion(id, { signal }));
        try { row.reservation = await raceWithAbort(pending, signal); }
        catch (error) {
          if (signal.aborted) void pending.then(value => value.release()).catch(() => {});
          throw error;
        }
        const reservation = row.reservation;
        const artifact = await readSessionArtifact(id, undefined, { headerOnly:true });
        const dir = artifact && dirname(artifact.path);
        if (reservation?.id !== id || reservation.dir !== dir || typeof reservation.release !== "function" ||
            typeof reservation.delete !== "function" || adapter.getSession(id) ||
            (row.header && (!artifact || row.header.createdAt !== artifact.meta.createdAt ||
              row.header.cwd !== artifact.meta.cwd || row.header.parentSession !== artifact.meta.parentSession ||
              row.header.origin !== artifact.meta.origin))) throw idsChanged();
        row.dir = dir;
        row.header = artifact?.meta;
        if (dir) await assertSessionDirectory(adapter.homePath("sessions"), dir, id);
        await assertProjectionCachePath(dirname(adapter.homePath("storages")), id);
      }
      await sameTree();
      for (const row of [...records].reverse()) {
        const {id, dir, header} = row;
        if (adapter.getSession(id)) throw idsChanged();
        if (dir) await assertSessionDirectory(adapter.homePath("sessions"), dir, id);
        const projection = beginProjectionCacheDeletion(adapter.projectionCache, id, header);
        try {
          await row.reservation.delete();
        } catch (error) {
          if (row.reservation.state !== "deleted") { projection?.rollback(); throw error; }
          warnings.push(safeErrorMessage(error));
        }
        gone.push(id);
        try {
          if (typeof registry.forgetDeletedSessions === "function" && typeof registry.enqueueOperation === "function") {
            const result = await registry.enqueueOperation(() => registry.forgetDeletedSessions([id]));
            if (result?.remaining?.length) throw idsChanged();
          } else {
            await detachFromWorkspaces(id);
            await unarchiveSession(id);
            if (header) forgetSessionIndex(registry, header);
          }
        } catch (error) { warnings.push(safeErrorMessage(error)); }
        await finishDeletion(id, projection, row.detached, warnings);
      }
    } catch (error) {
      error.deletedSubagentIds = gone.filter(id => id !== rootId);
      error.remainingSessionIds = ids.filter(id => !gone.includes(id));
      error.partialFailure = gone.length > 0;
      throw error;
    } finally {
      for (const { reservation } of records) {
        if (reservation) try { await awaitSessionStep(reservation.release(), hostMessage("释放删除预留")); }
        catch (error) { warnings.push(safeErrorMessage(error)); }
      }
      if (gone.length) await announceDeletion(gone, warnings);
    }
    const children = gone.filter(id => id !== rootId);
    return { ok:true, sessionId:rootId, wasLive, filesRemoved:!!records[0].dir, deletedSubagents:children,
      subagentCount:children.length, ...(warnings.length ? { warnings, warning:warnings.join("; ") } : {}) };
  };

  const deleteSession = async (sessionId, options = {}) => {
    assertSessionId(sessionId);
    if (typeof adapter.persistence?.locate !== "function") {
      const initialDirCheck = await sessionDirOf(sessionId);
      if (initialDirCheck === void 0 && await isNonJsonlStoredSession(sessionId)) {
        throw Object.assign(
          new Error(hostMessage("当前会话存储于 SQLite 或非 JSONL 持久化后端，插件暂不支持直接删除此类会话")),
          { code: "sqlite-delete-unsupported" }
        );
      }
    }
    const initialWriters = options.writers ?? sessionWriters(adapter.persistence, sessionId);

    let deletedSubagentIds = [];
    const cleanupWarnings = [];

    if (!options.skipSubagents) {
      // 1. Discover all descendant subagents (verifying scan completeness)
      const descendants = await findDescendantSubagents([sessionId]);
      if (descendants.some(child => !options.allowed.has(child.id))) {
        throw Object.assign(new Error(hostMessage("子会话范围已变化，请重新预览")), { code: "delete-preview-required" });
      }
      const descendantWriters = new Map(descendants.map(sub => [sub.id, sessionWriters(adapter.persistence, sub.id)]));

      // 2. Pre-delete validation for BOTH main session and all descendants BEFORE any deletion
      // 2.1 Identity validation
      assertSessionId(sessionId);
      for (const sub of descendants) {
        assertSessionId(sub.id);
      }

      // 2.2 Directory validation (prevent traversal / outside directory issues)
      const mainDir = await sessionDirOf(sessionId);
      if (mainDir !== undefined) {
        await assertSessionDirectory(adapter.homePath("sessions"), mainDir, sessionId);
      }
      for (const sub of descendants) {
        const subDir = sub.dir ?? (await sessionDirOf(sub.id, sub));
        if (subDir !== undefined) {
          await assertSessionDirectory(adapter.homePath("sessions"), subDir, sub.id);
        } else if (typeof adapter.persistence?.locate !== "function" && await isNonJsonlStoredSession(sub.id)) {
          throw Object.assign(
            new Error(hostMessage("当前会话存储于 SQLite 或非 JSONL 持久化后端，插件暂不支持直接删除此类会话")),
            { code: "sqlite-delete-unsupported" }
          );
        }
      }

      if (usesEnvironments(adapter.workspaceRegistry) || typeof adapter.persistence?.reserveDeletion === "function") {
        // Keep child operations serialized for the same lifetime as the root.
        if (descendants.some(sub => operations.has(sub.id))) rejectMove("session-active");
        const task = deleteReserved(sessionId, descendants, initialWriters);
        const joined = task.catch(() => {}).finally(() => {
          for (const sub of descendants) if (operations.get(sub.id) === joined) operations.delete(sub.id);
        });
        for (const sub of descendants) operations.set(sub.id, joined);
        return task;
      }

      // 2.3 Activity validation and safe stop
      for (const sub of descendants) {
        await assertAndStopActiveSession(sub.id, true);
      }
      await assertAndStopActiveSession(sessionId, false);

      // 3. Deletion order: descendant-first (reverse), parent-last
      const deletePlan = [...descendants].reverse();
      const remainingSubagentIds = descendants.map(d => d.id);

      for (const sub of deletePlan) {
        try {
          const subResult = await mutate(sub.id, async () => {
            return await deleteSession(sub.id, { skipSubagents: true, writers: descendantWriters.get(sub.id) });
          });
          deletedSubagentIds.push(sub.id);
          const rIdx = remainingSubagentIds.indexOf(sub.id);
          if (rIdx !== -1) remainingSubagentIds.splice(rIdx, 1);

          if (Array.isArray(subResult?.warnings)) {
            cleanupWarnings.push(...subResult.warnings);
          } else if (subResult?.warning) {
            cleanupWarnings.push(subResult.warning);
          }
        } catch (subErr) {
          const err = new Error(`${hostMessage("删除子智能体 '")}${sub.id}${hostMessage("' 失败: ")}${safeErrorMessage(subErr)}`);
          err.deletedSubagentIds = [...deletedSubagentIds];
          err.remainingSessionIds = [sessionId, ...remainingSubagentIds];
          err.partialFailure = deletedSubagentIds.length > 0;
          if (subErr?.code) err.code = subErr.code;
          throw err;
        }
      }
    } else {
      await assertAndStopActiveSession(sessionId, true);
    }

    let projectionDeletion, artifactHeader;
    let artifactsDeleted = false;
    try {
      // Resolve/validate before cancelling the agent or changing registry state.
      let dir = await sessionDirOf(sessionId);
      const session = ctx.sessions?.get?.(sessionId);
      let agent = safeGetAgent(sessionId);
      const writers = [...initialWriters, ...sessionWriters(adapter.persistence, sessionId)];
      try {
        await assertProjectionCachePath(dirname(adapter.homePath("storages")), sessionId);
        const artifact = await readSessionArtifact(sessionId, undefined, { headerOnly: true });
        artifactHeader = artifact?.meta;
        projectionDeletion = beginProjectionCacheDeletion(adapter.projectionCache, sessionId, session?.header ?? artifactHeader);
      } catch (error) {
        cleanupWarnings.push(hostMessage("投影缓存回写防护不可用: ") + safeErrorMessage(error));
      }

      const detached = await retireSession(sessionId, session, agent, writers);

      // A blank live session may have materialized its first artifact during
      // flush/retirement. Re-resolve after teardown rather than leaking that file.
      dir = await sessionDirOf(sessionId);

      // Workspace accounting + archive-set membership.
      await detachFromWorkspaces(sessionId);
      await unarchiveSession(sessionId);

      // Physical artifact (session.jsonl / session.jsonl.zstd) + any extras.
      if (dir !== void 0) {
        await assertSessionDirectory(adapter.homePath("sessions"), dir, sessionId);
        await rm(dir, { recursive: true, force: true });
      }
      artifactsDeleted = true;
      if (!session && dir && artifactHeader) {
        try {
          if (!ctx.sessions?.get?.(sessionId)) forgetSessionIndex(adapter.workspaceRegistry, artifactHeader);
        } catch (error) {
          cleanupWarnings.push(hostMessage("会话已删除，但会话列表同步失败: ") + safeErrorMessage(error));
        }
      }

      await finishDeletion(sessionId, projectionDeletion, detached, cleanupWarnings);

      const aggregatedWarning = cleanupWarnings.length > 0 ? cleanupWarnings.join("; ") : undefined;

      return {
        ok: true,
        ...(aggregatedWarning ? { warning: aggregatedWarning, warnings: cleanupWarnings } : {}),
        sessionId,
        wasLive: session !== void 0 || agent !== void 0,
        filesRemoved: dir !== void 0,
        deletedSubagents: deletedSubagentIds,
        subagentCount: deletedSubagentIds.length
      };
    } catch (parentErr) {
      if (!artifactsDeleted) projectionDeletion?.rollback();
      const err = deletedSubagentIds.length > 0
        ? new Error(`${hostMessage("删除主会话 '")}${sessionId}${hostMessage("' 失败: ")}${safeErrorMessage(parentErr)}`)
        : parentErr;
      err.deletedSubagentIds = [...deletedSubagentIds];
      err.remainingSessionIds = [sessionId];
      err.partialFailure = deletedSubagentIds.length > 0;
      if (parentErr?.code && err !== parentErr) err.code = parentErr.code;
      throw err;
    }
  };

  // Reconcile durable workspace membership independently of the optional
  // budgeted coldSnapshot rebuild supported by older DSH versions (#32, #41).
  ctx.effect(async () => {
    const cache = adapter.projectionCache;
    const persistence = adapter.persistence;
    const registry = adapter.workspaceRegistry;
    if (typeof persistence?.list !== "function" || typeof registry?.list !== "function") return;

    try {
      // Snapshot durable membership BEFORE the async scan. Only ids that
      // already existed here may ever be pruned later; ids attached
      // concurrently must never be removed using an older disk snapshot.
      let entities;
      try { entities = registry.list(); }
      catch (error) {
        ctx.logger.warn("session-manager: workspace registry unavailable; workspace reconciliation skipped: " + safeErrorMessage(error));
        return;
      }
      const initialIds = new Map(entities.map(ws => [ws.id, new Set(workspaceMemberIds(ws))]));
      const scan = await scanSessionHeaders(persistence, adapter.homePath);
      const headers = Array.isArray(scan.headers) ? scan.headers : [];

      // Step 1a: attach sessions whose cwd names a registered workspace but
      // that no workspace accounts for (issue #41). Every candidate is
      // re-validated by the official entity API, which persists through the
      // domain table and is idempotent for already-accounted ids -- so this
      // pass can only add well-formed memberships, never corrupt records.
      // It runs whenever the persistence index listed successfully
      // (scan.persisted); a partial disk sweep cannot make a listed header
      // invalid.
      let added = 0;
      if (scan.persisted && !entities.some(e => usesEnvironments(registry, e))) {
        const assigned = new Set();
        for (const ws of entities) for (const id of initialIds.get(ws.id)) assigned.add(id);
        const candidates = headers.filter(header =>
          typeof header.cwd === "string" && header.cwd !== ""
          && !isHiddenChildOrigin(header.origin)
          && !assigned.has(header.id));
        if (candidates.length > 0) {
          const byPath = new Map();
          for (const ws of entities) {
            if (typeof ws.path === "string" && !byPath.has(ws.path)) byPath.set(ws.path, ws);
          }
          const attach = async () => {
            // Re-read membership inside the registry write queue: a concurrent
            // move may have accounted an id after the snapshot above.
            const current = typeof registry.list === "function" ? registry.list() : entities;
            const assignedNow = new Set();
            for (const ws of current) for (const id of workspaceMemberIds(ws)) assignedNow.add(id);
            for (const header of candidates) {
              if (assignedNow.has(header.id)) continue;
              let target = byPath.get(header.cwd);
              if (target === void 0) {
                const canonical = await canonicalizeDirectory(header.cwd);
                if (canonical !== void 0) target = byPath.get(canonical);
              }
              if (target === void 0 || typeof target.attachSession !== "function") continue;
              try {
                await target.attachSession(header.id);
                assignedNow.add(header.id);
                added += 1;
              } catch (error) {
                ctx.logger.warn("session-manager: boot attach of session '" + header.id + "' to workspace '" + target.id + "' failed: " + safeErrorMessage(error));
              }
            }
          };
          if (typeof registry.enqueueOperation === "function") await registry.enqueueOperation(attach);
          else await attach();
        }
      }

      // Step 1b: prune record entries whose session no longer exists. Only a
      // fully complete scan (persistence index plus disk sweep, no errors)
      // may remove anything; live sessions and ids attached after the
      // snapshot are always kept. Durable records are read through
      // workspaceMemberIds so a stale runtime index cannot hide a dead entry.
      let removed = 0;
      if (scan.complete) {
        const validIds = new Set(headers.map(header => header.id));
        const prune = async () => {
          for (const ws of (typeof registry.list === "function" ? registry.list() : entities)) {
            const initial = initialIds.get(ws.id);
            // Snapshot: detachSession replaces the record array while we walk it.
            for (const id of [...workspaceMemberIds(ws)]) {
              if (validIds.has(id)) continue;
              if (initial === void 0 || !initial.has(id)) continue;
              if (adapter.getSession(id) !== undefined) continue;
              if (typeof ws.detachSession !== "function") continue;
              await ws.detachSession(id);
              removed += 1;
            }
          }
        };
        if (typeof registry.enqueueOperation === "function") await registry.enqueueOperation(prune);
        else await prune();
      }
      if (added || removed) {
        ctx.logger.info('session-manager: post-boot workspace reconcile attached ' + added + ' unaccounted sessions, removed ' + removed + ' orphans');
      }
      if (!scan.persisted) {
        ctx.logger.warn("session-manager: incomplete session scan; workspace reconciliation skipped: " + scan.errors.map(safeErrorMessage).join("; "));
        return;
      }
      if (!scan.complete) {
        ctx.logger.warn("session-manager: incomplete disk sweep; workspace membership pruning skipped: " + scan.errors.map(safeErrorMessage).join("; "));
        return;
      }

      // rc.4 cold lists read only the cached summaries. A low asOfSeq may
      // belong to another state, even when title is current. Without a cold
      // rebuild API, leave checkpoints to the host, including blank ones (#87).
      if (typeof cache?.coldSnapshot !== "function") return;
      const isThreeArgCache = typeof cache.cachedSnapshot === "function" || cache.coldSnapshot.length >= 3;

      const assignedIds = new Set(registry.list().flatMap(ws => ws.record?.sessionIds ?? []));
      const candidates = headers.filter(header => assignedIds.has(header.id) || headers.length <= MAX_BOOT_REFOLD_COUNT);

      const startTime = Date.now();
      let processedCount = 0;
      let attemptedCount = 0;
      let refoldCount = 0;
      let probeCount = 0;
      let upToDateSkipped = 0;
      let oversizedSkipped = 0;
      let staleDetectedCount = 0;

      for (const header of candidates) {
        if (attemptedCount >= MAX_BOOT_REFOLD_COUNT || Date.now() - startTime > MAX_BOOT_REFOLD_MS) {
          ctx.logger.info(`session-manager: boot projection cache refold budget reached (${attemptedCount} attempted, ${refoldCount} refolded, ${upToDateSkipped} up-to-date skipped, ${oversizedSkipped} oversized skipped, ${candidates.length - processedCount} remaining deferred, limit=${MAX_SINGLE_ARTIFACT_BYTES} bytes)`);
          break;
        }
        processedCount++;

        try {
          const snapshot = typeof cache.cachedSnapshot === "function" ? cache.cachedSnapshot(header) : undefined;
          const recordSeq = typeof snapshot?.asOfSeq === "number" ? snapshot.asOfSeq : undefined;
          const isCachedBlank = snapshot?.values?.sessionListMetadata?.blank === true;
          let size;
          let logSeq;

          if (snapshot !== undefined) {
            if (recordSeq === undefined && !isCachedBlank) {
              upToDateSkipped++;
              continue;
            }
            probeCount++;
            if (probeCount % 10 === 0) {
              await new Promise(resolve => setImmediate(resolve));
            }
            const stat = typeof adapter.statSession === "function"
              ? await adapter.statSession(header.id).catch(() => undefined)
              : undefined;
            size = stat?.sizeBytes ?? stat?.size;
            if (typeof stat?.eventCount === "number" && Number.isSafeInteger(stat.eventCount)) {
              logSeq = stat.eventCount - 1;
            }
            let artifactPath = stat?.location?.path;
            if (logSeq === undefined || size === undefined) {
              if (typeof artifactPath !== "string") {
                artifactPath = await adapter.resolveSessionPath?.(header.id).catch(() => undefined);
              }
              if (typeof artifactPath === "string") {
                if (logSeq === undefined) {
                  logSeq = await readSessionLastEventSeq(artifactPath).catch(() => undefined);
                }
                if (size === undefined) {
                  try {
                    const fileStat = await lstat(artifactPath);
                    if (!fileStat.isSymbolicLink() && fileStat.isFile()) size = fileStat.size;
                  } catch { /* proceed */ }
                }
              }
            }

            let stale = false;
            let staleReason = "";
            if (typeof recordSeq === "number" && typeof logSeq === "number") {
              if (recordSeq >= logSeq) {
                upToDateSkipped++;
                continue;
              }
              stale = true;
              staleReason = `recordSeq=${recordSeq} < logSeq=${logSeq}`;
            } else {
              if (isCachedBlank && (size === undefined || size > 1024)) {
                stale = true;
                staleReason = `blank=true with artifactSize=${size ?? "unknown"}`;
              } else if (typeof artifactPath === "string" && typeof adapter.homePath === "function") {
                try {
                  const cacheFilePath = join(adapter.homePath("storages"), "session_projcache", "sessions", `${header.id}.json`);
                  const [artStat, cacheStat] = await Promise.all([lstat(artifactPath), lstat(cacheFilePath)]);
                  if (!artStat.isSymbolicLink() && !cacheStat.isSymbolicLink() && artStat.mtimeMs > cacheStat.mtimeMs + 1000) {
                    stale = true;
                    staleReason = `artifactMtimeMs=${Math.round(artStat.mtimeMs)} > cacheMtimeMs=${Math.round(cacheStat.mtimeMs)}`;
                  }
                } catch { /* proceed */ }
              }
              if (!stale) {
                upToDateSkipped++;
                continue;
              }
            }
            staleDetectedCount++;
            ctx.logger.info(`session-manager: detected stale projection cache for "${header.id}" (${staleReason}, size=${size ?? "unknown"} bytes)`);
          }

          attemptedCount++;

          // Check file size budget before any full read/decode
          if (size === undefined) size = await getSessionSizeBytes(header.id);
          if (typeof size === "number" && size > MAX_SINGLE_ARTIFACT_BYTES) {
            oversizedSkipped++;
            ctx.logger.info(`session-manager: skipping boot cache refold for large artifact "${header.id}" (${size} bytes > limit ${MAX_SINGLE_ARTIFACT_BYTES} bytes, recordSeq=${recordSeq ?? "none"}, logSeq=${logSeq ?? "unknown"})`);
            continue;
          }

          // Yield to event loop between sessions so other tasks/HTTP requests stay responsive
          await new Promise(resolve => setImmediate(resolve));

          if (!isThreeArgCache) {
            try {
              await cache.coldSnapshot(header.id);
              refoldCount++;
            } catch (error) {
              if (String(error).includes("SessionLogOffset")) break;
              ctx.logger.warn('session-manager: post-boot cache refold failed: ' + safeErrorMessage(error));
            }
            continue;
          }

          const ok = await refoldSessionProjection({
            sessionId: header.id,
            header,
            artifactSize: size,
            isThreeArgCache,
            cache
          });
          if (ok) refoldCount++;
        } catch (error) {
          ctx.logger.warn('session-manager: post-boot cache refold failed for "' + header.id + '": ' + safeErrorMessage(error));
        }
      }

      if (refoldCount > 0 || staleDetectedCount > 0 || oversizedSkipped > 0 || upToDateSkipped > 0) {
        ctx.logger.info(`session-manager: boot projection cache sweep finished (refolded=${refoldCount}, staleDetected=${staleDetectedCount}, upToDateSkipped=${upToDateSkipped}, oversizedSkipped=${oversizedSkipped}, limit=${MAX_SINGLE_ARTIFACT_BYTES} bytes)`);
      }
    } catch (error) {
      ctx.logger.warn("session-manager: post-boot reconcile failed: " + safeErrorMessage(error));
    }
  }, "session-manager: post-boot re-fold stale projection cache rows");

  /**
   * Runtime membership repair (issue #41): DSH's own create/fork flow attaches
   * a session to its workspace, but a session created outside that flow -- or
   * one whose host-side attach failed -- stays unaccounted even though its
   * cwd names a registered workspace, and would otherwise only be repaired on
   * the next DSH restart. Repair it as soon as the session is announced.
   *
   * The listener must never throw synchronously: a throwing session/created
   * listener rolls back session creation in DSH. Everything is contained and
   * fire-and-forget; failures are logged only.
   */
  if (typeof ctx.on === "function") ctx.on("session/created", (session) => {
    void (async () => {
      try {
        const header = session?.header ?? session;
        if (header === void 0 || typeof header.id !== "string") return;
        const attached = await attachSessionToOwningWorkspace(header);
        if (attached) {
          ctx.logger.info("session-manager: attached new session '" + header.id + "' to its cwd workspace");
        }
      } catch (error) {
        ctx.logger.warn("session-manager: session/created membership repair failed: " + safeErrorMessage(error));
      }
    })();
  });

  /** Build a normalized annotation patch from one bulk action + payload.
   * Returns null when the payload is missing or malformed so the caller can
   * surface a 400 instead of letting the store throw on a bad value.
   */
  const annotationPatchFromBatchAction = (action, payload) => {
    if (!payload || typeof payload !== "object") return null;
    if (action === "favorite" || action === "unfavorite") return { favorite: action === "favorite" };
    if (action === "review" || action === "unreview") return { reviewLater: action === "review" };
    if (action === "set-priority") {
      if (payload.priority === null) return { priority: null };
      const p = Number(payload.priority);
      if (!Number.isInteger(p) || p < 1 || p > 5) return null;
      return { priority: p };
    }
    if (action === "add-tags" || action === "remove-tags") {
      if (!Array.isArray(payload.tags)) return null;
      return action === "add-tags" ? { tags: payload.tags } : { tags: [] };
    }
    return null;
  };

  // The caller serializes the eligibility check and mutation together.
  const runBatchAction = async (action, sessionId, payload) => {
    const header = adapter.getSession(sessionId)?.header ?? adapter.workspaceRegistry?.headers?.get?.(sessionId)
      ?? (await readSessionArtifact(sessionId, undefined, { headerOnly: true }))?.meta;
    if (header?.origin === "subagent") throw Object.assign(new Error("subagent"), { code: "subagent-skip" });
    if (header?.origin === "side") throw Object.assign(new Error("side"), { code: "side-skip" });
    if (header?.blank === true) throw Object.assign(new Error("blank"), { code: "blank-skip" });

    if (action === "archive") return archiveSession(sessionId, { stopActivity: payload.stopActivity === true });
    if (action === "unarchive") return unarchiveSession(sessionId);
    if (action === "move") {
      const targetId = typeof payload.targetWorkspaceId === "string" ? payload.targetWorkspaceId.trim() : "";
      if (!targetId) throw Object.assign(new Error("targetWorkspaceId required"), { code: "bad-request" });
      return moveSession(sessionId, targetId, payload.targetRevision);
    }
    if (action === "preset-migrate") {
      const toPreset = typeof payload.toPreset === "string" ? payload.toPreset.trim() : "";
      if (!toPreset) throw Object.assign(new Error("toPreset required"), { code: "bad-request" });
      return migratePreset({ sessionId, toPreset });
    }
    const patch = annotationPatchFromBatchAction(action, payload);
    if (!patch) throw Object.assign(new Error("invalid batch payload for " + action), { code: "bad-request" });
    if (!header) assertAnnotatable(sessionId);
    await annotations().update(sessionId, patch, undefined, { appendTags: action === "add-tags" });
  };

  /**
   * Require an owner from host route admission or the legacy Connection API.
   * Must execute before request body reading, JSON parsing, or business operations.
   */
  const authenticateApiRequest = (req, admission) => {
    try {
      if (admission === undefined) {
        const connection = getService(ctx, "connection");
        if (!connection || typeof connection.admit !== "function") {
          return {
            ok: false,
            status: 503,
            code: "auth-unavailable",
            error: hostMessage("DSH 认证服务未就绪或不可用，为保护数据安全已拒绝请求")
          };
        }
        admission = connection.admit(req);
      }
      if (!admission || typeof admission !== "object") {
        return {
          ok: false,
          status: 401,
          code: "unauthorized",
          error: hostMessage("未授权：需要有效的 DSH 会话凭证")
        };
      }
      if ("rejection" in admission) {
        const status = typeof admission.rejection === "number" ? admission.rejection : 401;
        const error = status === 403
          ? hostMessage("禁止访问：请求未通过 DSH 信任检查或跨站防护")
          : hostMessage("未授权：需要有效的 DSH 会话凭证");
        return { ok: false, status, code: status === 403 ? "forbidden" : "unauthorized", error };
      }
      const peer = admission.peer;
      if (!peer || typeof peer !== "object") {
        return {
          ok: false,
          status: 401,
          code: "unauthorized",
          error: hostMessage("未授权：缺少有效 Peer 凭证")
        };
      }
      const principalKind = peer.principal?.kind;
      if (principalKind !== "owner") {
        return {
          ok: false,
          status: 403,
          code: "forbidden",
          error: hostMessage("禁止访问：会话管理属于特权操作，需要 owner 权限")
        };
      }
      return { ok: true, peer };
    } catch (err) {
      return {
        ok: false,
        status: 403,
        code: "auth-error",
        error: hostMessage("认证检查失败: ") + safeErrorMessage(err)
      };
    }
  };

  ctx.effect(() => ctx.webServer.register({
    kind: "prefix",
    path: API_PREFIX,
    auth: "required",
    handler: async (req, res, ...hostPeer) => {
      const executeRequest = async () => {
      // Legacy WebServer passes two arguments. New WebServer supplies the
      // admission peer explicitly, so a missing peer there fails closed.
      const auth = authenticateApiRequest(req, hostPeer.length ? { peer: hostPeer[0] } : undefined);
      if (!auth.ok) {
        return send(res, auth.status, {
          ok: false,
          code: auth.code,
          error: auth.error
        });
      }
      try {
        const url = new URL(req.url ?? "/", "http://localhost");
        const path = url.pathname.startsWith(API_PREFIX) ? url.pathname.slice(API_PREFIX.length) || "/" : "/";
        let body = {};
        if (req.method === "POST") {
          const raw = await readBody(req);
          if (raw.trim() !== "") {
            try { body = JSON.parse(raw); }
            catch { return send(res, 400, { ok: false, error: hostMessage("请求体不是合法 JSON") }); }
          }
        }
        if (body === null || typeof body !== "object" || Array.isArray(body)) {
          return send(res, 400, { ok: false, error: hostMessage("请求体必须是 JSON 对象") });
        }
        if (req.method === "POST" && path === "/language") {
          setHostLanguage(typeof body.language === "string" ? body.language : "zh");
          return send(res, 200, { ok: true, language: getHostLanguage() });
        }
        const sessionId = typeof body.sessionId === "string" ? body.sessionId : "";
        if (req.method === "GET" && path === "/annotations") {
          return send(res, 200, { ok: true, result: { annotations: await annotations().list() } });
        }
        if (req.method === "POST" && path === "/annotations") {
          assertSessionId(sessionId);
          const annotation = await mutate(sessionId, async () => {
            assertAnnotatable(sessionId);
            return annotations().update(sessionId, body.patch, body.expectedRevision);
          });
          return send(res, 200, { ok: true, result: { sessionId, annotation } });
        }
        if (req.method === "POST" && ["/delete", "/unarchive", "/move", "/preset-migrate"].includes(path)) {
          assertSessionId(sessionId);
          let result;
          if (path === "/delete") {
            const allowed = consumeDeletePreview(body.previewToken, auth.peer, path, [sessionId]);
            try {
              result = await mutate(sessionId, () => deleteSession(sessionId, { allowed }));
            } catch (delErr) {
              const status = delErr?.code === "bad-request" ? 400 : delErr?.code === "delete-preview-required" ? 409 : 500;
              return send(res, status, {
                ok: false,
                error: safeErrorMessage(delErr),
                ...(typeof delErr?.code === "string" ? { code: delErr.code } : {}),
                deletedSubagents: Array.isArray(delErr?.deletedSubagentIds) ? delErr.deletedSubagentIds : [],
                remainingSessions: Array.isArray(delErr?.remainingSessionIds) ? delErr.remainingSessionIds : [sessionId],
                partialFailure: Boolean(delErr?.partialFailure)
              });
            }
          } else if (path === "/unarchive") {
            await mutate(sessionId, () => unarchiveSession(sessionId));
            result = { sessionId };
          } else if (path === "/move") {
            const targetWorkspaceId = typeof body.targetWorkspaceId === "string" ? body.targetWorkspaceId.trim() : "";
            if (!targetWorkspaceId) return send(res, 400, { ok: false, error: hostMessage("targetWorkspaceId 必填") });
            result = await mutate(sessionId, () => moveSession(sessionId, targetWorkspaceId, body.targetRevision));
          } else {
            const toPreset = typeof body.toPreset === "string" ? body.toPreset.trim() : "";
            if (!toPreset) return send(res, 400, { ok: false, error: hostMessage("toPreset 必填") });
            result = await mutate(sessionId, () => migratePreset({ sessionId, toPreset }));
          }
          return send(res, 200, { ok: true, result });
        }
        if (req.method === "POST" && path === "/workspace-archive") {
          const workspaceId = typeof body.workspaceId === "string" ? body.workspaceId.trim() : "";
          assertWorkspaceId(workspaceId);
          const sessionIds = Array.isArray(body.sessionIds) ? body.sessionIds : [];
          for (const id of sessionIds) assertSessionId(id);
          const pending = Array.isArray(body.pending) ? body.pending : [];
          for (const id of pending) assertSessionId(id);
          const record = await workspaceArchives().setArchive(workspaceId, {
            sessionIds,
            pending,
            archivedAt: typeof body.archivedAt === "number" ? body.archivedAt : Date.now()
          });
          return send(res, 200, { ok: true, result: { workspaceId, record } });
        }
        if (req.method === "POST" && path === "/workspace-unarchive") {
          const workspaceId = typeof body.workspaceId === "string" ? body.workspaceId.trim() : "";
          assertWorkspaceId(workspaceId);
          const pending = Array.isArray(body.pending) ? body.pending : undefined;
          const sessionIds = Array.isArray(body.sessionIds) ? body.sessionIds : undefined;
          for (const id of [...(pending ?? []), ...(sessionIds ?? [])]) assertSessionId(id);
          const retainSessionIds = body.retainSessionIds === true;
          const record = await workspaceArchives().setUnarchive(workspaceId, { pending, retainSessionIds, sessionIds });
          return send(res, 200, { ok: true, result: { workspaceId, record } });
        }
        if (req.method === "GET" && path === "/workspace-archives") {
          let archives = {};
          try {
            archives = await workspaceArchives().getAll();
          } catch (err) {
            return send(res, 500, { ok: false, error: safeErrorMessage(err) });
          }
          return send(res, 200, { ok: true, result: { archives } });
        }
        if (req.method === "POST" && path === "/batch") {
          // Per-action body shape (each action validates its own payload):
          //   archive       : no payload
          //   unarchive     : no payload
          //   delete        : no payload
          //   move          : { targetWorkspaceId }
          //   preset-migrate: { toPreset }
          //   model-select  : { provider, model, reasoningEffort?: "low" | "medium" | "high" | "xhigh" | "max" }
          //   favorite      : no payload (defaults to true)
          //   unfavorite    : no payload
          //   review        : no payload
          //   unreview      : no payload
          //   set-priority  : { priority: 1..5 | null }
          //   add-tags      : { tags: string[] }
          //   remove-tags   : { tags: string[] }
          const rawAction = typeof body.action === "string" ? body.action : "";
          const rawIds = Array.isArray(body.sessionIds) ? body.sessionIds : [];
          const ids = [...new Set(rawIds)];
          for (const id of ids) assertSessionId(id);
          if (ids.length === 0) return send(res, 400, { ok: false, error: hostMessage("sessionIds 必须是非空数组"), code: "bad-request" });
          if (ids.length > 200) return send(res, 400, { ok: false, error: hostMessage("单次批量最多 200 条，请缩小筛选范围后重试"), code: "batch-too-large" });
          const payload = body.payload && typeof body.payload === "object" ? body.payload : {};
          const BATCH_ACTIONS = new Set(["archive", "unarchive", "delete", "move", "preset-migrate", "model-select", "favorite", "unfavorite", "review", "unreview", "set-priority", "add-tags", "remove-tags"]);
          if (!BATCH_ACTIONS.has(rawAction)) return send(res, 400, { ok: false, error: hostMessage("action 不支持: ") + rawAction, code: "bad-request" });
          const items = [];
          let success = 0, failed = 0, skipped = 0;
          if (rawAction === "model-select") {
            if (!validModelSelection(payload)) return send(res, 400, { ok: false, code: "bad-request", error: "Invalid model selection" });
            items.push(...await selectModels(ctx, adapter, ids, payload, mutate));
            for (const item of items) {
              if (item.status === "success") success++;
              else if (item.status === "skipped") skipped++;
              else failed++;
            }
          } else if (rawAction === "delete") {
            const allowed = consumeDeletePreview(body.previewToken, auth.peer, path, ids);
            const deletedSet = new Set();
            for (const sessionId of ids) {
              if (deletedSet.has(sessionId)) {
                items.push({ sessionId, status: "success", cascaded: true, subagentCount: 0 });
                success++;
                continue;
              }
              try {
                const res = await mutate(sessionId, () => deleteSession(sessionId, { allowed }));
                deletedSet.add(sessionId);
                if (Array.isArray(res?.deletedSubagents)) {
                  for (const subId of res.deletedSubagents) {
                    deletedSet.add(subId);
                  }
                }
                items.push({
                  sessionId,
                  status: "success",
                  deletedSubagents: res?.deletedSubagents || [],
                  subagentCount: res?.subagentCount || 0,
                  warnings: res?.warnings || (res?.warning ? [res.warning] : [])
                });
                success++;
              } catch (error) {
                const code = error && typeof error.code === "string" ? error.code : undefined;
                if (Array.isArray(error?.deletedSubagentIds)) {
                  for (const subId of error.deletedSubagentIds) {
                    deletedSet.add(subId);
                  }
                }
                items.push({
                  sessionId,
                  status: "failed",
                  code,
                  error: safeErrorMessage(error),
                  deletedSubagents: error?.deletedSubagentIds || [],
                  remainingSessions: error?.remainingSessionIds || [sessionId],
                  partialFailure: Boolean(error?.partialFailure)
                });
                failed++;
              }
            }
          } else {
            for (const sessionId of ids) {
              try {
                const result = await mutate(sessionId, () => runBatchAction(rawAction, sessionId, payload));
                items.push({ sessionId, status: "success", ...(result?.restartRequired ? { restartRequired: true } : {}) });
                success++;
              } catch (error) {
                const code = error && typeof error.code === "string" ? error.code : undefined;
                if (code === "subagent-skip" || code === "side-skip" || code === "blank-skip") {
                  items.push({ sessionId, status: "skipped", reason: code });
                  skipped++;
                } else {
                  items.push({ sessionId, status: "failed", code, error: safeErrorMessage(error) });
                  failed++;
                }
              }
            }
          }
          return send(res, 200, { ok: true, result: {
            summary: { total: ids.length, success, failed, skipped },
            items,
            aborted: false,
          } });
        }
        if ((req.method === "GET" || req.method === "POST") && path === "/delete-preview") {
          let sessionIds;
          if (req.method === "POST") {
            if (!Array.isArray(body.sessionIds)) return send(res, 400, { ok: false, error: hostMessage("sessionIds 必须是数组") });
            sessionIds = [...new Set(body.sessionIds)];
          } else {
            const id = url.searchParams.get("sessionId");
            const legacyIds = (url.searchParams.get("sessionIds") || "").split(",").map(s => s.trim()).filter(Boolean);
            sessionIds = [...new Set(id ? [id, ...legacyIds] : legacyIds)];
          }
          for (const id of sessionIds) assertSessionId(id);
          if (sessionIds.length > 200) return send(res, 400, { ok: false, error: hostMessage("单次批量最多 200 条"), code: "batch-too-large" });
          if (sessionIds.length === 0) {
            return send(res, 400, { ok: false, error: hostMessage("sessionId 或 sessionIds 必填") });
          }
          const controller = new AbortController();
          const timeoutMs = resolveDeletePreviewTimeoutMs(pluginConfig);
          const startedAt = Date.now();
          let timedOut = false;
          let clientDisconnected = false;
          const timeoutTimer = setTimeout(() => {
            timedOut = true;
            controller.abort();
          }, timeoutMs); // Keep ref'd until finally clears it so Node 22 event loop does not exit while waiting.
          const onResClose = () => {
            if (!res?.writableEnded) {
              clientDisconnected = true;
              controller.abort();
            }
          };
          if (typeof res?.on === "function") res.on("close", onResClose);
          try {
            const descendants = await findDescendantSubagents(sessionIds, { signal: controller.signal });
            if (clientDisconnected || res?.writableEnded) return;
            return send(res, 200, {
              ok: true,
              result: {
                previewToken: issueDeletePreview(auth.peer, req.method === "GET" && !url.searchParams.has("sessionIds") ? "/delete" : "/batch", sessionIds, descendants),
                subagentCount: descendants.length,
                subagents: descendants.map(d => ({ id: d.id, parentSession: d.parentSession }))
              }
            });
          } catch (err) {
            const elapsedMs = Date.now() - startedAt;
            const progress = err?.scanProgress && typeof err.scanProgress === "object" ? err.scanProgress : {};
            const stage = typeof progress.stage === "string" ? progress.stage : "unknown";
            const scannedCount = typeof progress.scannedCount === "number" ? progress.scannedCount : 0;
            const currentTarget = typeof progress.currentTarget === "string" ? progress.currentTarget : "";
            if (timedOut) {
              const detail = currentTarget ? ` (${stage}: ${currentTarget})` : ` (${stage})`;
              const msg = hostMessage("检查关联子智能体会话超时，请稍后重试") + detail;
              ctx.logger?.warn?.(`session-manager: delete-preview timed out after ${elapsedMs}ms at stage=${stage} scanned=${scannedCount} target=${currentTarget || "-"}`);
              if (res?.writableEnded) return;
              return send(res, 504, {
                ok: false,
                code: "delete-preview-timeout",
                error: msg,
                stage,
                scannedCount,
                currentTarget,
                elapsedMs
              });
            }
            if (clientDisconnected || res?.writableEnded) {
              return;
            }
            return send(res, 500, {
              ok: false,
              error: safeErrorMessage(err),
              ...(err?.scanIssues ? { scanIssues: err.scanIssues } : {}),
              stage,
              scannedCount,
              currentTarget
            });
          } finally {
            clearTimeout(timeoutTimer);
            if (typeof res?.off === "function") res.off("close", onResClose);
            else if (typeof res?.removeListener === "function") res.removeListener("close", onResClose);
          }
        }
        if (req.method === "POST" && (path === "/blank-preview" || path === "/blank-cleanup")) {
          const ids = body.sessionIds;
          const preview = path === "/blank-preview";
          if (!Array.isArray(ids) || !ids.length || ids.length > 20 || new Set(ids).size !== ids.length ||
              Object.keys(body).some(key => key !== "sessionIds" && (preview || key !== "previewToken"))) {
            return send(res, 400, { ok: false, code: "bad-request", error: hostMessage("每次检查需提供 1 至 20 个不同的会话标识") });
          }
          for (const id of ids) assertSessionId(id);
          if (!canInspect(adapter) || !canCleanBlanks(ctx, adapter)) return send(res, 501, { ok: false, code: "inspection-unavailable" });
          const deps = {
            ctx, adapter, mutate, untilAbort: raceWithAbort,
            annotations: annotations(), archives: workspaceArchives(),
            scan: signal => scanSessionHeaders(adapter.persistence, adapter.homePath, { signal, failFastOnListError: true }),
            detach: detachFromWorkspaces,
            finish: async (id, projection, warnings) => {
              await finishDeletion(id, projection, false, warnings, true);
              if (usesEnvironments(adapter.workspaceRegistry)) await announceDeletion([id], warnings);
            }
          };
          const controller = new AbortController();
          const { signal } = controller;
          const abort = () => controller.abort();
          const timer = setTimeout(abort, preview ? 15000 : 60000);
          res.on?.("close", abort);
          try {
            if (preview) {
              const { items, snapshots } = await raceWithAbort(previewBlanks(deps, ids, signal), signal);
              signal.throwIfAborted();
              const previewToken = snapshots.size
                ? issueDeletePreview(auth.peer, "/blank-cleanup", [...snapshots.keys()], [], snapshots) : undefined;
              return send(res, 200, { ok: true, result: { items, previewToken } });
            }
            const snapshots = consumeDeletePreview(body.previewToken, auth.peer, path, ids);
            const result = await raceWithAbort(cleanBlanks(deps, snapshots, signal), signal);
            return send(res, 200, { ok: true, result });
          } catch (error) {
            if (res.writableEnded || res.destroyed) return;
            if (signal.aborted) return send(res, 504, { ok: false, code: "blank-timeout" });
            throw error;
          } finally {
            clearTimeout(timer);
            res.off?.("close", abort);
          }
        }
        if ((req.method === "GET" && path === "/cwd-inspect") || (req.method === "POST" && path === "/cwd-restore")) {
          if (!supportsRecovery(adapter)) return send(res, 501, { ok:false, code:"inspection-unavailable" });
          const restore = path === "/cwd-restore";
          if (restore) {
            assertSessionId(sessionId);
            if (Object.keys(body).some(k => k !== "sessionId" && k !== "previewToken")) {
              return send(res, 400, { ok:false, code:"bad-request" });
            }
          }
          const ctrl = new AbortController();
          const end = () => ctrl.abort();
          const timer = setTimeout(end, restore ? 60000 : 30000);
          res.on?.("close", end);
          try {
            const operation = restore
              ? mutate(sessionId, () => cwdRecovery.restore(auth.peer, sessionId, body.previewToken, ctrl.signal, moveSession))
              : cwdRecovery.inspect(auth.peer, ctrl.signal);
            const result = await raceWithAbort(operation, ctrl.signal);
            return send(res, 200, { ok:true, result });
          } catch (error) {
            if (res.writableEnded || res.destroyed) return;
            if (ctrl.signal.aborted) return send(res, 504, { ok:false, code:"cwd-timeout" });
            throw error;
          } finally {
            clearTimeout(timer);
            res.off?.("close", end);
          }
        }
        if (req.method === "POST" && path === "/session-inspect") {
          const ids = body.sessionIds;
          if (!Array.isArray(ids) || ids.length < 1 || ids.length > 20 || new Set(ids).size !== ids.length) {
            return send(res, 400, { ok: false, code: "bad-request", error: hostMessage("每次检查需提供 1 至 20 个不同的会话标识") });
          }
          for (const id of ids) assertSessionId(id);
          if (!canInspect(adapter)) return send(res, 501, { ok: false, code: "inspection-unavailable" });
          const controller = new AbortController();
          const disconnect = () => controller.abort();
          const timer = setTimeout(disconnect, 10000);
          res.on?.("close", disconnect);
          try {
            // Race the whole task so a late read still enters its finally/close.
            const { signal } = controller;
            const result = await raceWithAbort(inspectSessions(adapter, ids, signal, MAX_SINGLE_ARTIFACT_BYTES), signal);
            return send(res, 200, { ok: true, result });
          } catch (error) {
            if (res.writableEnded || res.destroyed) return;
            if (controller.signal.aborted) return send(res, 504, { ok: false, code: "inspection-timeout" });
            throw error;
          } finally {
            clearTimeout(timer);
            res.off?.("close", disconnect);
          }
        }
        if (req.method === "POST" && path === "/workspace-groups") {
          const groups = await workspaceGroups().update(body);
          return send(res, 200, { ok: true, result: { workspaceGroups: groups } });
        }
        if (req.method === "GET" && path === "/workspaces") {
          const cachedHeaders = adapter.cachedSessionHeaders();
          const occupiedSessionIds = new Set();
          try {
            for (const session of adapter.sessions.list?.() || []) if (session?.id) occupiedSessionIds.add(session.id);
            for (const id of adapter.persistence?.tracker?.writers?.keys?.() || []) occupiedSessionIds.add(id);
          } catch { /* Optional hints only. The server checks again before granting eligibility. */ }
          const sessionCreatedAt = Object.fromEntries(cachedHeaders
            .filter(header => typeof header.createdAt === "number" || typeof header.createdAt === "string")
            .map(header => [header.id, header.createdAt]));
          const sessionUpdatedAt = Object.fromEntries(cachedHeaders
            .filter(header => header && (typeof header.updatedAt === "number" || typeof header.updatedAt === "string" || typeof header.lastModified === "number"))
            .map(header => [header.id, header.updatedAt ?? header.lastModified]));
          let workspaceArchivesMap = null;
          try {
            workspaceArchivesMap = await workspaceArchives().getAll();
          } catch (error) {
            ctx.logger?.warn?.("session-manager: workspace archive snapshot unavailable: " + safeErrorMessage(error));
          }
          let groups = null;
          try { groups = await workspaceGroups().read(); }
          catch (error) {
            ctx.logger?.warn?.("session-manager: workspace groups unavailable: " + safeErrorMessage(error));
          }
          return send(res, 200, { ok: true, result: { workspaces: listWorkspaces(), sessionCreatedAt, sessionUpdatedAt,
            workspaceArchives: workspaceArchivesMap, workspaceGroups: groups, canInspectSessions: canInspect(adapter),
            occupiedSessionIds: [...occupiedSessionIds], canRecoverCwd: supportsRecovery(adapter), canCleanBlanks: canInspect(adapter) && canCleanBlanks(ctx, adapter) } });
        }
        if (req.method === "GET" && path === "/preset-scan") {
          const sessionId = url.searchParams.get("sessionId") || "";
          if (sessionId) assertSessionId(sessionId);
          const result = await scanPreset({ id: url.searchParams.get("workspaceId") || "", sessionId });
          return send(res, 200, { ok: true, result });
        }
        if (req.method === "GET" && path === "/update/check") {
          const currentVersion = adapter.pluginVersion() || PACKAGE_VERSION;
          const runningVersion = currentVersion;
          let installedVersion = runningVersion;
          const profileDir = resolveProfileDir(adapter, ctx);
          if (profileDir) {
            const diskCheck = verifyInstalledPackage(profileDir);
            if (diskCheck.ok && diskCheck.version) {
              installedVersion = diskCheck.version;
            }
          }
          const pm = adapter.pluginManager;
          let bundles = [];
          if (typeof pm?.listBundles === "function") {
            // Full inventory resolves hundreds of unrelated manifests synchronously
            // on the Host event loop. Older no-argument JS implementations ignore options.
            try { bundles = await pm.listBundles({ names: [name] }); } catch (_) {}
          }
          const source = detectPluginSource(adapter, ctx, bundles);
          if (source === "linked") {
            return send(res, 200, {
              ok: true,
              result: {
                runningVersion,
                currentVersion: runningVersion,
                installedVersion,
                latestVersion: runningVersion,
                hasUpdate: false,
                source: "linked",
                message: hostMessage("开发模式（本地链接），请手动修改或拉取代码")
              }
            });
          }
          if (source === "github") {
            return send(res, 200, {
              ok: true,
              result: {
                runningVersion,
                currentVersion: runningVersion,
                installedVersion,
                latestVersion: runningVersion,
                hasUpdate: false,
                source: "github",
                message: hostMessage("通过 Git/GitHub 安装，请通过 DSH 插件市场或 git 更新")
              }
            });
          }
          if (source === "installation") {
            return send(res, 200, {
              ok: true,
              result: {
                runningVersion,
                currentVersion: runningVersion,
                installedVersion,
                latestVersion: runningVersion,
                hasUpdate: false,
                source: "installation",
                message: hostMessage("系统内置插件，无法独立更新")
              }
            });
          }
          if (source === "unknown") {
            return send(res, 200, {
              ok: true,
              result: {
                runningVersion,
                currentVersion: runningVersion,
                installedVersion,
                latestVersion: runningVersion,
                hasUpdate: false,
                source: "unknown",
                message: hostMessage("无法确认插件安装来源，为保证安全已禁止自动更新")
              }
            });
          }
          let latestVersion = installedVersion;
          let hasUpdate = false;
          try {
            const envRegistry = process.env.NPM_CONFIG_REGISTRY?.trim();
            const requestedRegistry = url.searchParams.get("registry")?.trim();
            const registry = resolveTrustedRegistry(requestedRegistry, envRegistry);
            if (!registry) {
              return send(res, 400, {
                ok: false,
                code: "untrusted-registry",
                error: hostMessage("不受信任的 npm 安装源: ") + requestedRegistry
              });
            }
            const latest = await registryLookup.get(registry, installedVersion, url.searchParams.get("auto") === "1");
            latestVersion = latest.version;
            hasUpdate = compareSemver(latestVersion, installedVersion) > 0;
            const restartRequired = compareSemver(installedVersion, runningVersion) > 0;
            return send(res, 200, {
              ok: true,
              result: {
                runningVersion,
                currentVersion: runningVersion,
                installedVersion,
                latestVersion,
                checkedAt: latest.checkedAt,
                hasUpdate,
                restartRequired,
                source: "npm"
              }
            });
          } catch (err) {
            return send(res, 200, {
              ok: false,
              code: "update-check-failed",
              error: hostMessage("检查更新失败: ") + safeErrorMessage(err),
              result: {
                runningVersion,
                currentVersion: runningVersion,
                installedVersion,
                latestVersion: installedVersion,
                hasUpdate: false,
                source: "npm"
              }
            });
          }
        }
        if (req.method === "POST" && path === "/update/install") {
          const rawVersion = typeof body?.version === "string" ? body.version.trim() : "";
          if (rawVersion && !/^[a-zA-Z0-9_.-]+$/.test(rawVersion)) {
            return send(res, 400, { ok: false, code: "bad-request", error: "Invalid version format" });
          }

          const pm = adapter.pluginManager;
          if (!pm || (typeof pm.installBundle !== "function" && typeof pm.updateBundle !== "function")) {
            return send(res, 501, {
              ok: false,
              code: "plugin-manager-unavailable",
              error: hostMessage("当前宿主环境未提供 PluginManager 安装服务，请通过 DSH 插件市场或命令行更新")
            });
          }

          const profileDir = resolveProfileDir(adapter, ctx);

          // P1-3: Concurrency Mutex check & immediate synchronous acquisition
          const inMemoryTask = getActiveTask();
          if (inMemoryTask) {
            return send(res, 409, {
              ok: false,
              code: "update-in-progress",
              error: hostMessage("已有正在执行的更新任务 (") + inMemoryTask.taskId + hostMessage(")，请勿重复操作"),
              taskId: inMemoryTask.taskId
            });
          }
          const diskStatus = readUpdateStatus(profileDir);
          if (isDiskTaskActive(diskStatus)) {
            return send(res, 409, {
              ok: false,
              code: "update-in-progress",
              error: hostMessage("已有正在执行的更新任务 (") + diskStatus.taskId + hostMessage(")，请勿重复操作"),
              taskId: diskStatus.taskId
            });
          }

          const taskId = (typeof body?.taskId === "string" && body.taskId.trim())
            ? body.taskId.trim()
            : ("update-" + Date.now() + "-" + randomBytes(4).toString("hex"));

          const taskStartedAt = Date.now();
          const taskRecord = {
            taskId,
            startedAt: taskStartedAt,
            profileDir,
            pid: process.pid,
            targetVersion: rawVersion || "latest"
          };
          setActiveTask(taskRecord);

          const currentVersion = adapter.pluginVersion() || PACKAGE_VERSION;
          let installedVersion = currentVersion;
          if (profileDir) {
            const pkgFile = join(profileDir, "node_modules", "dsh-session-manager", "package.json");
            if (existsSync(pkgFile)) {
              const diskCheck = verifyInstalledPackage(profileDir);
              if (diskCheck.ok && diskCheck.version) {
                installedVersion = diskCheck.version;
              } else {
                releaseActiveTask(taskId);
                return send(res, 500, {
                  ok: false,
                  code: "disk-verify-failed",
                  error: hostMessage("无法确认已安装版本，磁盘插件目录异常: ") + (diskCheck?.error || hostMessage("package.json 校验失败")),
                  taskId
                });
              }
            }
          }

          const targetVersion = rawVersion || "latest";
          let resolvedTargetVersion = (targetVersion !== "latest") ? targetVersion : null;
          const envRegistry = process.env.NPM_CONFIG_REGISTRY?.trim();
          const requestedRegistry = typeof body?.registry === "string" ? body.registry.trim() : "";
          const registry = resolveTrustedRegistry(requestedRegistry, envRegistry);
          if (!registry) {
            releaseActiveTask(taskId);
            return send(res, 400, {
              ok: false,
              code: "untrusted-registry",
              error: hostMessage("不受信任的 npm 安装源: ") + requestedRegistry
            });
          }
          const forwardRegistry = (requestedRegistry && requestedRegistry !== "https://registry.npmjs.org")
            ? registry
            : (envRegistry ? registry : "");
          const isHmr = isHmrActive(adapter, ctx);
          const prevRegistry = process.env.NPM_CONFIG_REGISTRY;
          let registryEnvChanged = false;

          let heartbeatTimer = setInterval(() => {
            try {
              const curStatus = readUpdateStatus(profileDir);
              if (curStatus && curStatus.taskId === taskId && ACTIVE_TASK_STATUSES.has(curStatus.status)) {
                curStatus.updatedAt = Date.now();
                writeUpdateStatus(profileDir, curStatus);
              }
            } catch (_) {}
          }, 10000);
          if (typeof heartbeatTimer?.unref === "function") {
            heartbeatTimer.unref();
          }

          try {
            // P1-4: Source check
            let bundles = [];
            if (typeof pm?.listBundles === "function") {
              try { bundles = await pm.listBundles(); } catch (_) {}
            }
            const source = detectPluginSource(adapter, ctx, bundles);
            if (source === "linked" || source === "github" || source === "installation") {
              releaseActiveTask(taskId);
              return send(res, 400, {
                ok: false,
                code: "source-protected",
                error: hostMessage("当前插件为 ") + source + hostMessage(" 安装来源，无法通过 npm 覆盖更新")
              });
            }
            if (source === "unknown") {
              releaseActiveTask(taskId);
              return send(res, 400, {
                ok: false,
                code: "source-unknown",
                error: hostMessage("无法确认插件安装来源，已禁止自动更新以防破坏环境")
              });
            }

            registryLookup.clear();
            if (!resolvedTargetVersion) {
              try {
                const regUrl = registry || process.env.NPM_CONFIG_REGISTRY || "https://registry.npmjs.org";
                const base = regUrl.endsWith("/") ? regUrl : regUrl + "/";
                const pkgUrl = new URL("dsh-session-manager/latest", base).toString();
                const ctrl = new AbortController();
                const timer = setTimeout(() => ctrl.abort(), 4000);
                try {
                  const resp = await fetch(pkgUrl, { signal: ctrl.signal, headers: { accept: "application/json" } });
                  if (resp.ok) {
                    const d = await resp.json();
                    if (d && typeof d.version === "string") {
                      resolvedTargetVersion = d.version;
                    }
                  }
                } finally {
                  clearTimeout(timer);
                }
              } catch (_) { /* fallback to outcome.version after install */ }
            }

            const baselineVersion = installedVersion || currentVersion;

            if (resolvedTargetVersion && baselineVersion && baselineVersion !== "unknown") {
              const cmp = compareSemver(resolvedTargetVersion, baselineVersion);
              if (cmp === 0) {
                // If target equals baseline:
                // Check if already installed on disk pending restart or refresh
                if (compareSemver(installedVersion, currentVersion) > 0) {
                  releaseActiveTask(taskId);
                  const application = isHmr ? "refresh-required" : "restart-required";
                  writeUpdateStatus(profileDir, {
                    taskId,
                    status: "completed",
                    targetVersion: installedVersion,
                    currentVersion,
                    application,
                    alreadyInstalled: true,
                    pid: process.pid,
                    completedAt: Date.now()
                  });
                  return send(res, 200, {
                    ok: true,
                    result: {
                      application,
                      spec: "dsh-session-manager@" + installedVersion,
                      version: installedVersion,
                      taskId,
                      alreadyInstalled: true
                    }
                  });
                }
                // Target is equal to running & installed version -> not an upgrade
                releaseActiveTask(taskId);
                return send(res, 400, {
                  ok: false,
                  code: "not-upgrade",
                  error: hostMessage("目标版本 (") + resolvedTargetVersion + hostMessage(") 不高于当前已安装版本 (") + baselineVersion + ")"
                });
              } else if (cmp < 0) {
                releaseActiveTask(taskId);
                return send(res, 400, {
                  ok: false,
                  code: "not-upgrade",
                  error: hostMessage("目标版本 (") + resolvedTargetVersion + hostMessage(") 低于当前已安装版本 (") + baselineVersion + ")"
                });
              }
            }
            if (typeof pm.updateBundle === "function") {
              if (!profileDir) return send(res, 503, { ok: false, code: "profile-unavailable", error: hostMessage("无法定位插件安装目录，未开始更新"), taskId });
              const exactVersion = resolvedTargetVersion || targetVersion;
              writeUpdateStatus(profileDir, { taskId, status: "installing", targetVersion: exactVersion, currentVersion, source: "npm", pid: process.pid, startedAt: taskStartedAt });
              const native = await updateWithHost(pm, {
                version: exactVersion, baselineVersion: installedVersion, registry: forwardRegistry,
                requestId: taskId, verify: expected => verifyInstalledPackage(profileDir, expected)
              });
              writeUpdateStatus(profileDir, {
                taskId, status: native.status, targetVersion: exactVersion, currentVersion,
                application: native.application, rolledBack: native.rolledBack,
                error: native.error, pid: process.pid,
                ...(native.ok ? { completedAt: Date.now() } : { failedAt: Date.now() })
              });
              if (!res.writableEnded) return send(res, native.ok ? 200 : 500, native.ok
                ? { ok: true, result: { application: native.application, spec: "dsh-session-manager@" + exactVersion, version: native.version, taskId } }
                : { ok: false, code: native.code, error: native.error, rolledBack: native.rolledBack, originalVersion: installedVersion, targetVersion: exactVersion, taskId });
              return;
            }
            const spec = "dsh-session-manager@" + (resolvedTargetVersion || targetVersion);
            const oldSpec = "dsh-session-manager@" + currentVersion;

            writeUpdateStatus(profileDir, {
              taskId,
              status: "preparing",
              targetVersion: resolvedTargetVersion || targetVersion,
              currentVersion,
              source: "npm",
              pid: process.pid,
              startedAt: taskStartedAt
            });

            if (forwardRegistry) {
              process.env.NPM_CONFIG_REGISTRY = forwardRegistry;
              registryEnvChanged = true;
            }

            // Capture locals before any potential scope teardown
            const localProfileDir = profileDir;
            const localSpec = spec;
            const localOldSpec = oldSpec;
            const localPm = pm;
            const localTaskId = taskId;
            const localTargetVersion = targetVersion;
            const localCurrentVersion = currentVersion;
            const localRegistry = forwardRegistry;
            let localResolvedTargetVersion = resolvedTargetVersion;

            // Helper: perform rollback and record state
            const performRollback = async (triggerError, { newVersionInstalled = false } = {}) => {
              // Restore registry environment first so rollback is not blocked by custom registry failure
              if (registryEnvChanged) {
                if (prevRegistry !== undefined) {
                  process.env.NPM_CONFIG_REGISTRY = prevRegistry;
                } else {
                  delete process.env.NPM_CONFIG_REGISTRY;
                }
                registryEnvChanged = false;
              }

              writeUpdateStatus(localProfileDir, {
                taskId: localTaskId,
                status: "rolling-back",
                targetVersion: localResolvedTargetVersion || localTargetVersion,
                currentVersion: localCurrentVersion,
                error: triggerError,
                pid: process.pid,
                rollingBackAt: Date.now()
              });

              // P0-2: In HMR mode, if new version was already installed into profile,
              // calling installBundle(oldSpec) directly throws "already-installed".
              // Therefore, we must remove the new version first.
              let cleanError = null;
              if (isHmr && newVersionInstalled) {
                if (typeof localPm.removeBundle === "function") {
                  try {
                    const rmOutcome = await localPm.removeBundle("dsh-session-manager");
                    if (rmOutcome && (rmOutcome.application === "failed" || rmOutcome.application === "cancelled" || rmOutcome.ok === false)) {
                      cleanError = rmOutcome.error?.message || rmOutcome.error?.code || safeErrorMessage(rmOutcome.error) || ("application: " + rmOutcome.application);
                    }
                  } catch (rmErr) {
                    cleanError = safeErrorMessage(rmErr);
                  }
                }
              }

              if (cleanError) {
                const rbDetail = hostMessage("清理安装失败的新版本失败: ") + cleanError;
                releaseActiveTask(localTaskId);
                const actualCheck = verifyInstalledPackage(localProfileDir);
                const installedState = actualCheck.ok ? (actualCheck.version || "unknown") : "unverified";
                writeUpdateStatus(localProfileDir, {
                  taskId: localTaskId,
                  status: "recovery-required",
                  stage: "cleanup-new-version",
                  targetVersion: localResolvedTargetVersion || localTargetVersion,
                  currentVersion: localCurrentVersion,
                  rolledBack: false,
                  error: triggerError,
                  rollbackError: rbDetail,
                  installedState,
                  pid: process.pid,
                  failedAt: Date.now()
                });
                if (!res.writableEnded) {
                  return send(res, 500, {
                    ok: false,
                    code: "recovery-required",
                    stage: "cleanup-new-version",
                    error: hostMessage("安装更新失败: ") + triggerError + hostMessage("（自动恢复旧版本失败: ") + rbDetail + hostMessage("，请手动重新安装插件）"),
                    rolledBack: false,
                    rollbackError: rbDetail,
                    originalVersion: localCurrentVersion,
                    targetVersion: localResolvedTargetVersion || localTargetVersion,
                    installedState,
                    taskId: localTaskId
                  });
                }
                return;
              }

              let rbOutcome = null;
              let rbError = null;
              try {
                rbOutcome = await (localRegistry ? localPm.installBundle(localOldSpec, { registry: localRegistry }) : localPm.installBundle(localOldSpec));
              } catch (err) {
                rbError = safeErrorMessage(err);
                // Fallback to default installBundle without registry option if custom registry fails
                if (localRegistry) {
                  try {
                    rbOutcome = await localPm.installBundle(localOldSpec);
                    rbError = null;
                  } catch (err2) {
                    rbError = safeErrorMessage(err2);
                  }
                }
              }
              let installOk = rbOutcome && rbOutcome.application !== "failed" && rbOutcome.application !== "cancelled" && rbOutcome.ok !== false && !rbError;

              if (installOk && typeof localPm.selectBundle === "function") {
                try { await localPm.selectBundle("dsh-session-manager", true); } catch (_) {}
              }

              let verifiedOk = false;
              let verifyError = null;
              if (installOk) {
                const v = verifyInstalledPackage(localProfileDir, localCurrentVersion);
                verifiedOk = v.ok;
                if (!v.ok) verifyError = v.error;
              }
              releaseActiveTask(localTaskId);
              if (installOk && verifiedOk) {
                writeUpdateStatus(localProfileDir, {
                  taskId: localTaskId,
                  status: "rolled-back",
                  targetVersion: localResolvedTargetVersion || localTargetVersion,
                  currentVersion: localCurrentVersion,
                  rolledBack: true,
                  error: triggerError,
                  pid: process.pid,
                  failedAt: Date.now()
                });
                if (!res.writableEnded) {
                  return send(res, 500, {
                    ok: false,
                    code: "install-failed",
                    error: hostMessage("安装更新失败: ") + triggerError + hostMessage("（已自动恢复旧版本 v") + localCurrentVersion + hostMessage("）"),
                    rolledBack: true,
                    originalVersion: localCurrentVersion,
                    targetVersion: localResolvedTargetVersion || localTargetVersion,
                    taskId: localTaskId
                  });
                }
              } else {
                const failureStage = !installOk ? "reinstall-old-version" : "verify-rollback";
                const rbDetail = rbError || verifyError || (rbOutcome?.error ? safeErrorMessage(rbOutcome.error) : hostMessage("回滚安装未成功"));
                const actualCheck = verifyInstalledPackage(localProfileDir);
                const installedState = actualCheck.ok ? (actualCheck.version || "unknown") : "unverified";
                writeUpdateStatus(localProfileDir, {
                  taskId: localTaskId,
                  status: "recovery-required",
                  stage: failureStage,
                  targetVersion: localResolvedTargetVersion || localTargetVersion,
                  currentVersion: localCurrentVersion,
                  rolledBack: false,
                  error: triggerError,
                  rollbackError: rbDetail,
                  installedState,
                  pid: process.pid,
                  failedAt: Date.now()
                });
                if (!res.writableEnded) {
                  return send(res, 500, {
                    ok: false,
                    code: "recovery-required",
                    stage: failureStage,
                    error: hostMessage("安装更新失败: ") + triggerError + hostMessage("（自动恢复旧版本失败: ") + rbDetail + hostMessage("，请手动重新安装插件）"),
                    rolledBack: false,
                    rollbackError: rbDetail,
                    originalVersion: localCurrentVersion,
                    targetVersion: localResolvedTargetVersion || localTargetVersion,
                    installedState,
                    taskId: localTaskId
                  });
                }
              }
            };

            if (isHmr && typeof localPm.removeBundle === "function") {
              // P0-1 & P0-2: Remove old bundle first in HMR
              writeUpdateStatus(localProfileDir, {
                taskId: localTaskId,
                status: "removing",
                targetVersion: localTargetVersion,
                currentVersion: localCurrentVersion,
                source: "npm",
                pid: process.pid,
                startedAt: taskStartedAt
              });

              let removeResult;
              try {
                removeResult = await localPm.removeBundle("dsh-session-manager");
              } catch (rmErr) {
                const failReason = safeErrorMessage(rmErr);
                releaseActiveTask(localTaskId);
                writeUpdateStatus(localProfileDir, {
                  taskId: localTaskId,
                  status: "failed",
                  stage: "removing",
                  targetVersion: localTargetVersion,
                  currentVersion: localCurrentVersion,
                  error: hostMessage("卸载旧版本失败: ") + failReason,
                  pid: process.pid,
                  failedAt: Date.now()
                });
                return send(res, 500, {
                  ok: false,
                  code: "remove-failed",
                  error: hostMessage("卸载旧版本失败: ") + failReason,
                  taskId: localTaskId
                });
              }

              // P0-2: Strictly check removeBundle return value
              if (removeResult && (removeResult.application === "failed" || removeResult.application === "cancelled" || removeResult.ok === false)) {
                const failReason = removeResult.error?.message || removeResult.error?.code || safeErrorMessage(removeResult.error) || ("application: " + removeResult.application);
                if (removeResult.changed && typeof localPm.selectBundle === "function") {
                  try { await localPm.selectBundle("dsh-session-manager", true); } catch (_) {}
                }
                releaseActiveTask(localTaskId);
                writeUpdateStatus(localProfileDir, {
                  taskId: localTaskId,
                  status: "failed",
                  stage: "removing",
                  targetVersion: localTargetVersion,
                  currentVersion: localCurrentVersion,
                  error: hostMessage("卸载旧版本失败: ") + failReason,
                  pid: process.pid,
                  failedAt: Date.now()
                });
                return send(res, 500, {
                  ok: false,
                  code: "remove-failed",
                  error: hostMessage("卸载旧版本失败: ") + failReason,
                  taskId: localTaskId
                });
              }

              writeUpdateStatus(localProfileDir, {
                taskId: localTaskId,
                status: "removed",
                targetVersion: localTargetVersion,
                currentVersion: localCurrentVersion,
                source: "npm",
                pid: process.pid,
                startedAt: taskStartedAt
              });
            }

            // Install target bundle
            writeUpdateStatus(localProfileDir, {
              taskId: localTaskId,
              status: "installing",
              targetVersion: localResolvedTargetVersion || localTargetVersion,
              currentVersion: localCurrentVersion,
              source: "npm",
              pid: process.pid,
              startedAt: taskStartedAt
            });

            let outcome;
            try {
              outcome = await (localRegistry ? localPm.installBundle(localSpec, { registry: localRegistry }) : localPm.installBundle(localSpec));
            } catch (err) {
              const errMsg = safeErrorMessage(err);
              if (isHmr) {
                // In HMR, old bundle was removed -> execute rollback (new version was not installed)
                return await performRollback(errMsg, { newVersionInstalled: false });
              } else {
                // In non-HMR, old bundle was not removed -> fail directly
                releaseActiveTask(localTaskId);
                writeUpdateStatus(localProfileDir, {
                  taskId: localTaskId,
                  status: "failed",
                  targetVersion: localResolvedTargetVersion || localTargetVersion,
                  currentVersion: localCurrentVersion,
                  error: errMsg,
                  pid: process.pid,
                  failedAt: Date.now()
                });
                return send(res, 500, {
                  ok: false,
                  code: "install-failed",
                  error: hostMessage("安装更新失败: ") + errMsg,
                  taskId: localTaskId
                });
              }
            }

            // Check outcome application
            if (outcome && (outcome.application === "failed" || outcome.application === "cancelled" || outcome.ok === false)) {
              const failReason = outcome.error?.message || outcome.error || ("application: " + outcome.application);
              if (isHmr) {
                return await performRollback(failReason, { newVersionInstalled: false });
              } else {
                releaseActiveTask(localTaskId);
                writeUpdateStatus(localProfileDir, {
                  taskId: localTaskId,
                  status: "failed",
                  targetVersion: localResolvedTargetVersion || localTargetVersion,
                  currentVersion: localCurrentVersion,
                  error: failReason,
                  pid: process.pid,
                  failedAt: Date.now()
                });
                return send(res, 500, {
                  ok: false,
                  code: "install-failed",
                  error: hostMessage("安装更新失败: ") + failReason,
                  taskId: localTaskId
                });
              }
            }

            if (!localResolvedTargetVersion && typeof outcome?.version === "string") {
              localResolvedTargetVersion = outcome.version;
            }
            const concreteTargetVersion = localResolvedTargetVersion || (localTargetVersion !== "latest" ? localTargetVersion : null);

            // P1-2: Strict post-install verification
            writeUpdateStatus(localProfileDir, {
              taskId: localTaskId,
              status: "verifying",
              targetVersion: concreteTargetVersion || localTargetVersion,
              currentVersion: localCurrentVersion,
              source: "npm",
              pid: process.pid,
              startedAt: taskStartedAt
            });

            const verifyResult = verifyInstalledPackage(localProfileDir, concreteTargetVersion);
            if (!verifyResult.ok) {
              const vError = hostMessage("安装后校验失败: ") + verifyResult.error;
              return await performRollback(vError, { newVersionInstalled: true });
            }

            // Completed!
            const application = outcome?.application || (isHmr ? "refresh-required" : "restart-required");
            releaseActiveTask(localTaskId);
            const finalInstalledVersion = verifyResult.version || concreteTargetVersion || localTargetVersion;
            writeUpdateStatus(localProfileDir, {
              taskId: localTaskId,
              status: "completed",
              targetVersion: finalInstalledVersion,
              currentVersion: localCurrentVersion,
              application,
              pid: process.pid,
              completedAt: Date.now()
            });

            if (!res.writableEnded) {
              return send(res, 200, {
                ok: true,
                result: {
                  application,
                  spec: localSpec,
                  version: finalInstalledVersion,
                  taskId: localTaskId
                }
              });
            }
          } finally {
            if (heartbeatTimer) clearInterval(heartbeatTimer);
            releaseActiveTask(taskId);
            if (registryEnvChanged) {
              if (prevRegistry !== undefined) {
                process.env.NPM_CONFIG_REGISTRY = prevRegistry;
              } else {
                delete process.env.NPM_CONFIG_REGISTRY;
              }
            }
          }
        }
        if (req.method === "GET" && path === "/update/status") {
          const profileDir = resolveProfileDir(adapter, ctx);
          const currentVersion = adapter.pluginVersion() || PACKAGE_VERSION;
          let installedVersion = currentVersion;
          if (profileDir) {
            const diskCheck = verifyInstalledPackage(profileDir);
            if (diskCheck.ok && diskCheck.version) {
              installedVersion = diskCheck.version;
            }
          }
          const updateStatus = readUpdateStatus(profileDir);
          const queryTaskId = url.searchParams.get("taskId")?.trim();

          if (queryTaskId) {
            if (updateStatus && updateStatus.taskId === queryTaskId) {
              return send(res, 200, {
                ok: true,
                result: {
                  ...updateStatus,
                  runningVersion: currentVersion,
                  currentVersion,
                  installedVersion
                }
              });
            }
            if (updateStatus && updateStatus.taskId && updateStatus.taskId !== queryTaskId) {
              return send(res, 200, {
                ok: true,
                result: {
                  status: "superseded",
                  taskId: queryTaskId,
                  activeTaskId: updateStatus.taskId,
                  runningVersion: currentVersion,
                  currentVersion,
                  installedVersion
                }
              });
            }
            return send(res, 200, {
              ok: true,
              result: {
                status: "idle",
                taskId: queryTaskId,
                runningVersion: currentVersion,
                currentVersion,
                installedVersion
              }
            });
          }

          const now = Date.now();
          if (updateStatus && (now - (updateStatus.completedAt || updateStatus.failedAt || updateStatus.startedAt || 0) < 10 * 60 * 1000)) {
            return send(res, 200, {
              ok: true,
              result: {
                ...updateStatus,
                runningVersion: currentVersion,
                currentVersion,
                installedVersion
              }
            });
          }
          return send(res, 200, {
            ok: true,
            result: {
              status: "idle",
              runningVersion: currentVersion,
              currentVersion,
              installedVersion
            }
          });
        }
        return send(res, 404, { ok: false, error: "not found: " + req.method + " " + path });
      } catch (error) {
        ctx.logger.warn("session-manager: api error: " + safeErrorMessage(error) + "; json=" + safeJson(error));
        const status = error?.code === "delete-preview-required" ? 409 : error?.code === "delete-preview-timeout" ? 504 : error?.code === "bad-request" ? 400 : error?.code === "body-too-large" ? 413
          : error?.code === "annotation-conflict" || error?.code === "annotations-busy" ? 409
          : ["working-directory-sync-unsafe", "worktree-move-unsupported", "worktree-state-unavailable", "session-active"].includes(error?.code) ? 409
          : error?.code === "session-not-found" ? 404 : error?.code?.startsWith("annotations-") ? 503
          : error?.code === "workspace-groups-unavailable" ? 503
          : ["workspace-membership-conflict", "workspace-groups-busy", "workspace-groups-conflict", "workspace-changed",
            "workspace-path-unavailable", "workspace-location", "cwd-repair-required", "cwd-repair-unsafe", "cwd-repair-expired"].includes(error?.code) ? 409
          : error?.code === "workspace-attach-unavailable" ? 501 : 500;
        return send(res, status, {
          ok: false,
          error: safeErrorMessage(error),
          ...(typeof error?.code === "string" ? { code: error.code } : {}),
          ...(Array.isArray(error?.deletedSubagentIds) ? { deletedSubagents: error.deletedSubagentIds } : {}),
          ...(Array.isArray(error?.remainingSessionIds) ? { remainingSessions: error.remainingSessionIds } : {}),
          ...(typeof error?.partialFailure === "boolean" ? { partialFailure: error.partialFailure } : {})
        });
      }
      };
      const reqLocaleHeader = typeof req.headers?.["x-sm-locale"] === "string" ? req.headers["x-sm-locale"].trim() : "";
      if (reqLocaleHeader) return runWithHostLanguage(reqLocaleHeader, executeRequest);
      return executeRequest();
    }
  }), "session-manager: http api");
}

export { listSessionHeaders, scanSessionHeaders, candidateSessionDirs, encodeFsSessionSegment, decodeFsSessionSegment, encodeProjectSegment, encodeSessionSegment, compareSemver };
