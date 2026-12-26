// Blank cleanup never stops an Agent, opens a write session, cascades,
// unarchives, or recursively removes a directory.
import * as fs from "node:fs/promises";
import { lstatSync, unlinkSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { assertSessionDirectory } from "../session-files.js";
import { BLANK_LIMIT, sameHeader, ordinaryRoot, regular, logIdentity, checkEntries } from "./blank-log.js";
import { inspectOne, occupied } from "./session-inspection.js";
import { assertProjectionCachePath, beginProjectionCacheDeletion } from "./projection-cache-delete.js";

const skip = reason => { throw Object.assign(new Error(reason), { reason }); };

export function canCleanBlanks(ctx, adapter) {
  const backend = adapter.persistence, tracker = backend?.tracker;
  return typeof backend?.acquireLease === "function" && typeof tracker?.claimWrite === "function" &&
    typeof tracker.releaseClaim === "function" && typeof tracker.writers?.has === "function" &&
    typeof tracker.writers?.get === "function" && typeof adapter.sessions?.list === "function" &&
    typeof adapter.workspaceRegistry?.enqueueOperation === "function" &&
    typeof adapter.workspaceRegistry?.requireState === "function" && typeof ctx.waterfall === "function";
}

function workspace(registry, id, archives, annotations) {
  const state = registry.requireState();
  if (state.pendingMutation || !Array.isArray(state.archivedSessionIds) ||
      !Array.isArray(state.pinnedSessionIds) || !Array.isArray(state.workspaceIds)) skip("unavailable");
  if (state.archivedSessionIds.includes(id)) skip("archived");
  if (state.pinnedSessionIds.includes(id) || Object.hasOwn(annotations, id)) skip("marked");
  const entities = registry.list();
  if (entities.length !== state.workspaceIds.length ||
      !state.workspaceIds.every(key => entities.some(w => w.id === key && Array.isArray(w.record?.sessionIds)))) skip("changed");
  const owners = entities.filter(w => w.record.sessionIds.includes(id));
  if (owners.length > 1) skip("changed");
  const owner = owners[0];
  if (owner && typeof owner.detachSession !== "function") skip("unsupported");
  if (Object.values(archives).some(w => w.sessionIds.includes(id) || w.pending.includes(id) ||
      (owner && w.workspaceId === owner.id && (w.archived || w.pending.length)))) skip("archived");
  return { workspaceId: owner?.id ?? null, workspace: owner?.title || owner?.path || owner?.id || "" };
}

// rc.5 keeps an in-memory header/path index alongside durable membership.
// A new session may already have reused the ID when teardown completes.
export function forgetSessionIndex(registry, expected) {
  if (!Number.isSafeInteger(expected?.createdAt)) return;
  const id = expected.id;
  if (!sameHeader(registry.headers?.get?.(id), expected)) return;
  for (const key of ["headers", "sessionPaths", "missingSessionPaths", "invalidSessionPaths"]) {
    registry[key]?.delete?.(id);
  }
}

function checkCold(adapter, id, claimed) {
  if (occupied(adapter, id, claimed)) skip("busy");
  const sessions = adapter.sessions.list();
  if (!Array.isArray(sessions) || sessions.some(s => s.id === id || s.header?.parentSession === id)) skip("busy");
}

async function candidate(deps, id, signal, claimed, inventory) {
  const { adapter, ctx } = deps;
  checkCold(adapter, id, claimed);
  const rows = inventory?.rows ?? await adapter.sessionQuery.listSessions(signal);
  const row = rows.find(r => r.header.id === id);
  if (!row?.persisted || row.live || !ordinaryRoot(row.header)) skip("unsupported");
  const cached = adapter.sessionProjections?.getProjectionsFromCache?.(row.header, ["sessionListMetadata", "title"])?.values;
  if (cached?.sessionListMetadata?.blank !== true || cached.sessionListMetadata.lastPromptAt != null || cached.title) skip("changed");
  const checked = await inspectOne(adapter, row, signal, BLANK_LIMIT, { claimed, cleanup: true });
  if (!checked.blank) skip(checked.reason || "content");
  const { log, snapshot: before } = checked;
  // Include ordinary forks too. No kind of child may become orphaned.
  const scan = inventory?.scan ?? await deps.scan(signal);
  if (!scan.complete || !scan.persisted || scan.errors.length) skip("unavailable");
  if (!scan.headers.some(h => sameHeader(h, row.header))) skip("changed");
  if (scan.headers.some(h => h.parentSession === id) || rows.some(r => r.header.parentSession === id) ||
      adapter.cachedSessionHeaders().some(h => h.parentSession === id)) skip("child");
  const activity = await deps.untilAbort(ctx.waterfall("workspace/session-activity", { sessionId: id }, async () => []), signal);
  if (!Array.isArray(activity) || activity.length) skip("busy");
  signal.throwIfAborted();
  checkCold(adapter, id, claimed);
  const now = await adapter.persistence.stat(id, { signal });
  if (now?.revision !== before.revision || now.location?.path !== log.path || !sameHeader(now.header, row.header)) skip("changed");
  const info = await fs.lstat(log.path, { bigint: true });
  if (logIdentity(log.path, info) !== log.identity) skip("changed");
  return { ...log, header: { ...row.header }, revision: before.revision };
}

const reasonOf = error => error?.reason || (error?.name === "SessionAlreadyOwnedError" ? "busy" : "unavailable");

export async function previewBlanks(deps, ids, signal) {
  const items = [], snapshots = new Map();
  const rows = await deps.adapter.sessionQuery.listSessions(signal);
  const scan = await deps.scan(signal);
  const inventory = { rows, scan };
  for (const id of ids) {
    signal.throwIfAborted();
    try {
      const record = await candidate(deps, id, signal, false, inventory);
      const owner = workspace(deps.adapter.workspaceRegistry, id, await deps.archives.getAll(), await deps.annotations.list());
      checkCold(deps.adapter, id, false);
      snapshots.set(id, { ...record, ...owner });
      items.push({ id, ...owner, createdAt: record.header.createdAt, status: "ready" });
    } catch (error) {
      signal.throwIfAborted();
      items.push({ id, status: "skipped", reason: reasonOf(error) });
    }
  }
  return { items, snapshots };
}

// Acquire the same in-process claim and cross-process lease as the rc.5
// JSONL writer without opening it for write (which can migrate a log).
async function removeOne(deps, id, expected, signal) {
  const { adapter, annotations, archives } = deps;
  const backend = adapter.persistence, registry = adapter.workspaceRegistry;
  const { tracker } = backend;
  const warnings = [];
  let committed = false, claimed = false, lease, projection;
  const dir = dirname(expected.path);
  let failure;
  try {
    signal.throwIfAborted();
    checkCold(adapter, id, false);
    await assertSessionDirectory(adapter.homePath("sessions"), dir, id);
    checkEntries(dir, basename(expected.path));
    signal.throwIfAborted();
    tracker.claimWrite(id);
    claimed = true;
    lease = await backend.acquireLease(id, undefined, dir);
    if (typeof lease?.release !== "function") skip("unsupported");
    signal.throwIfAborted();
    const fresh = await deps.untilAbort(candidate(deps, id, signal, true), signal);
    if (!sameHeader(fresh.header, expected.header) || ["revision","path","identity","digest"].some(k => fresh[k] !== expected[k])) skip("changed");
    await assertProjectionCachePath(dirname(adapter.homePath("storages")), id);
    // Wait for the registry before taking either file lock. An abandoned
    // queue slot must not acquire locks or delete anything when it finally runs.
    await deps.untilAbort(registry.enqueueOperation(async () => {
      signal.throwIfAborted();
      return annotations.withLockedSnapshot(marks => archives.withLockedSnapshot(async records => {
        signal.throwIfAborted();
        await assertSessionDirectory(adapter.homePath("sessions"), dir, id);
        const owner = workspace(registry, id, records, marks);
        if (owner.workspaceId !== expected.workspaceId || owner.workspace !== expected.workspace) skip("changed");
        if (tracker.writers !== adapter.persistence.tracker.writers) skip("changed");
        checkCold(adapter, id, true);
        checkEntries(dir, basename(fresh.path));
        const current = lstatSync(fresh.path, { bigint: true });
        if (logIdentity(fresh.path, current) !== expected.identity) skip("changed");
        // No await between the final guard and unlink. Never delete extras.
        signal.throwIfAborted();
        projection = beginProjectionCacheDeletion(adapter.projectionCache, id, fresh.header);
        try { unlinkSync(fresh.path); }
        catch (error) { failure = "remove"; throw error; }
        committed = true;
      }));
    }), signal);
  } catch (error) {
    if (committed) warnings.push("lock");
    else {
      projection?.rollback();
      if (!failure) failure = signal.aborted ? "changed" : reasonOf(error);
    }
  } finally {
    if (committed) {
      try {
        await deps.detach(id);
        forgetSessionIndex(registry, expected.header);
      } catch { warnings.push("workspace"); }
      try {
        if (lease?.held?.kind === "posix") {
          const lock = join(dir, "session.lock");
          const held = await lease.held.handle.stat({ bigint: true });
          const current = await fs.lstat(lock, { bigint: true });
          if (regular(current) && current.size === 0n && held.dev === current.dev && held.ino === current.ino) await fs.unlink(lock);
        }
        await fs.rmdir(dir);
      } catch (error) { if (error.code !== "ENOENT") warnings.push("folder"); }
    }
    try { await lease?.release(); } catch { warnings.push("lock"); }
    if (claimed && tracker.writers.get(id) === null) tracker.releaseClaim(id);
  }
  if (!committed) return { id, status: failure === "remove" ? "failed" : "skipped", reason: failure, warnings };
  await deps.finish(id, projection, warnings);
  return { id, status: "success", warnings };
}

export async function cleanBlanks(deps, snapshots, signal) {
  const items = [];
  for (const [id, expected] of snapshots) {
    signal.throwIfAborted();
    items.push(await deps.mutate(id, () => removeOne(deps, id, expected, signal)));
  }
  return { items };
}
