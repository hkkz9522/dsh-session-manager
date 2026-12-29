// Read-only discovery for #92. A missing cwd alone is not evidence of a
// damaged session. Recovery is explicit, one cold log at a time, with backup.
import { createHash, randomBytes } from "node:crypto";
import { dirname, basename, join } from "node:path";
import { lstat, mkdir, open, readdir, readFile } from "node:fs/promises";
import { assertSessionDirectory, assertSessionId, candidateSessionDirs, encodeFsSessionSegment,
  isSessionArtifactLikeFilename, readSessionFile } from "../session-files.js";
import { fileIdentity, moveTarget, planDirectoryChange, rejectMove, workspaceLocation } from "./workspace-move.js";
import { assertWorktreeMoveSafe } from "./worktree-safety.js";

const digest = data => createHash("sha256").update(data).digest("hex");
const unsafe = () => rejectMove("cwd-repair-unsafe");
const expired = () => rejectMove("cwd-repair-expired");
const limit = 128 * 1024 * 1024;

export function supportsRecovery(adapter) {
  const registry = adapter.workspaceRegistry;
  const backend = adapter.persistence;
  return !!registry?.environments && typeof registry.requireState === "function" &&
    typeof backend?.list === "function" && typeof backend.stat === "function" &&
    typeof backend.locate === "function" && typeof backend.acquireLease === "function" &&
    typeof backend.tracker?.claimWrite === "function" && typeof backend.tracker.releaseClaim === "function";
}

async function assertOnlyCopy(root, id, path) {
  const dir = dirname(path);
  await assertSessionDirectory(root, dir, id);
  for (const project of await readdir(root, { withFileTypes: true })) {
    if (project.name === ".segments") continue;
    if (project.isSymbolicLink()) unsafe();
    if (!project.isDirectory()) continue;
    for (const name of candidateSessionDirs(id)) {
      const candidate = join(root, project.name, name);
      try {
        const info = await lstat(candidate);
        if (!info.isDirectory() || info.isSymbolicLink()) unsafe();
        for (const file of await readdir(candidate)) {
          if (file === "session.lock") continue;
          if (candidate === dir ? file !== basename(path) : isSessionArtifactLikeFilename(file)) unsafe();
        }
      } catch (error) { if (error.code !== "ENOENT") throw error; }
    }
  }
}

async function saveBackup(root, path, expected) {
  let parent = dirname(root);
  for (const segment of ["dsh-session-manager", "cwd-backups"]) {
    parent = join(parent, segment);
    try { await mkdir(parent, { mode: 0o700 }); } catch (error) { if (error.code !== "EEXIST") throw error; }
    const info = await lstat(parent);
    if (!info.isDirectory() || info.isSymbolicLink()) unsafe();
  }
  const bytes = await readFile(path);
  if (digest(bytes) !== expected) expired();
  const backup = join(parent, Date.now() + "-" + randomBytes(12).toString("hex") + "-" + basename(path));
  const handle = await open(backup, "wx", 0o600);
  try { await handle.writeFile(bytes); await handle.sync(); }
  finally { await handle.close(); }
  if (digest(await readFile(backup)) !== expected) unsafe();
  return backup;
}

export function createCwdRecovery(ctx, adapter) {
  const tokens = new Map();
  const root = () => adapter.homePath("sessions");
  function owner(id) {
    const registry = adapter.workspaceRegistry;
    const state = registry.requireState(), workspaces = registry.list();
    if (state.pendingMutation || !Array.isArray(state.workspaceIds) || state.workspaceIds.length !== workspaces.length ||
        !state.workspaceIds.every(key => workspaces.some(w => w.id === key && Array.isArray(w.record?.sessionIds)))) unsafe();
    const matches = workspaces.filter(w => w.record.sessionIds.includes(id));
    if (matches.length !== 1 || matches[0].record.sessionIds.filter(key => key === id).length !== 1) unsafe();
    return matches[0];
  }
  function idle(id) {
    const tracker = adapter.persistence.tracker;
    if (adapter.sessions.get(id) || adapter.agents.get(id) || tracker.pendingOf?.(id) || tracker.writers.has(id)) unsafe();
  }
  async function snapshot(header, signal) {
    const { id } = header;
    assertSessionId(id);
    idle(id);
    const registry = adapter.workspaceRegistry;
    const ws = owner(id);
    const location = workspaceLocation(registry, ws);
    const target = await moveTarget(registry, ws, location.moveRevision);
    const info = await adapter.persistence.stat(id, { signal });
    if (!info?.revision || info.formatStatus !== "current" || info.header?.id !== id ||
        info.header.createdAt !== header.createdAt || info.header.cwd !== undefined ||
        info.location?.kind !== "jsonl" || typeof info.location.path !== "string") unsafe();
    const path = info.location.path;
    if (!/^session\.v4\.jsonl(?:\.zstd)?$/.test(basename(path)) ||
        dirname(path) !== join(root(), "_no-cwd", encodeFsSessionSegment(id))) unsafe();
    await assertOnlyCopy(root(), id, path);
    const identity = await fileIdentity(path);
    if ((await lstat(path)).size > limit) unsafe();
    const raw = await readSessionFile(path, { preserveFrames: true, maxOutputLength: limit });
    const meta = raw.meta;
    // A duplicate header field could conceal a different session identity.
    if (JSON.stringify(meta) !== raw.content.slice(0, raw.content.indexOf("\n")) ||
        meta.id !== id || meta.type !== "session" || meta.version !== 4 || meta.isSeeded !== false ||
        !Number.isSafeInteger(meta.createdAt) || meta.createdAt !== header.createdAt || meta.cwd !== undefined ||
        meta.parentSession != null || meta.delegationDepth || meta.inheritedEventCount ||
        (meta.origin !== undefined && meta.origin !== "user")) unsafe();
    const plan = planDirectoryChange(raw.content.slice(raw.content.indexOf("\n") + 1), target, { recovery:true });
    await assertWorktreeMoveSafe(ctx, id, meta, raw.content);
    const hash = digest(await readFile(path));
    if (identity !== await fileIdentity(path)) expired();
    idle(id);
    signal.throwIfAborted();
    return { id, identity, path, hash, revision:info.revision, workspaceId:ws.id,
      moveRevision:target.moveRevision, previousEnvironment:plan.environment };
  }
  return {
    async inspect(peer, signal) {
      const items = [];
      const list = await adapter.persistence.list({ signal });
      if (!Array.isArray(list)) unsafe();
      const counts = new Map();
      for (const record of list) {
        const key = (record.header ?? record).id;
        counts.set(key, (counts.get(key) || 0) + 1);
      }
      for (const [key, value] of tokens) if (value.until <= Date.now()) tokens.delete(key);
      for (const row of list) {
        const header = row.header ?? row;
        if (header.cwd !== undefined || header.origin === "subagent" || header.origin === "side") continue;
        signal.throwIfAborted();
        const { id, createdAt } = header;
        const item = { id, createdAt };
        try {
          const ws = owner(id);
          const location = workspaceLocation(adapter.workspaceRegistry, ws);
          Object.assign(item, { workspaceId:ws.id, workspace:ws.title || ws.id, path:location.path,
            directories:location.directories, archived:adapter.workspaceRegistry.archivedSessionIds?.includes(id) ??
              adapter.workspaceRegistry.requireState().archivedSessionIds.includes(id) });
          const title = adapter.sessionProjections?.getProjectionsFromCache?.(header, ["title"])?.values?.title;
          if (typeof title === "string") item.title = title;
          if (counts.get(id) !== 1) unsafe();
          const proof = await snapshot(header, signal);
          if (ws.id !== proof.workspaceId || location.moveRevision !== proof.moveRevision) expired();
          const token = randomBytes(32).toString("hex");
          if (tokens.size >= 256) tokens.delete(tokens.keys().next().value);
          tokens.set(token, { peer:peer.id, proof, until:Date.now()+120000 });
          item.previewToken = token;
        } catch (error) {
          signal.throwIfAborted();
          item.reason = error.code || "cwd-repair-unsafe";
        }
        items.push(item);
      }
      return { items };
    },
    async restore(peer, id, token, signal, move) {
      const entry = tokens.get(token);
      if (!entry || entry.peer !== peer.id || entry.proof.id !== id || entry.until <= Date.now()) expired();
      tokens.delete(token);
      const listed = await adapter.persistence.list({ signal });
      const rows = listed.map(row => row.header ?? row).filter(row => row.id === id);
      if (rows.length !== 1 || rows[0].cwd !== undefined) expired();
      const proof = await snapshot(rows[0], signal);
      if (JSON.stringify(proof) !== JSON.stringify(entry.proof)) expired();
      let backupPath;
      const guard = () => {
        signal.throwIfAborted();
        if (entry.until <= Date.now() || owner(id).id !== proof.workspaceId) expired();
      };
      guard();
      const result = await move(id, proof.workspaceId, proof.moveRevision, {
        path: proof.path, maxBytes: limit, guard,
        async backup(raw, identity) {
          guard();
          if (raw.path !== proof.path || proof.identity !== identity) expired();
          await assertOnlyCopy(root(), id, raw.path);
          backupPath = await saveBackup(root(), raw.path, proof.hash);
          guard();
        }
      });
      return { ...result, backupPath };
    }
  };
}
