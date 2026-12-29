import { createHash } from "node:crypto";
import { lstat, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, normalize, relative, resolve, sep } from "node:path";
import { encodeFsSessionSegment, encodeProjectSegment } from "../session-files.js";
import { hostMessage } from "../host-locale.js";

export function rejectMove(code = "workspace-changed") {
  const reason = {
    "workspace-path-unavailable": hostMessage("目标工作区主目录不可用，已停止移动"),
    "workspace-changed": hostMessage("工作区目录、环境或归属已变化，请刷新后重试"),
    "working-directory-sync-unsafe": hostMessage("无法安全同步会话目录和环境，请检查远程主机、工作树或日志格式"),
    "session-active": hostMessage("会话正在使用或有待处理的输入，请先停止任务或关闭会话"),
    "workspace-location": hostMessage("会话文件位置与工作区或会话标识不符，已停止操作"),
    "cwd-repair-required": hostMessage("会话缺少工作目录，请使用检查异常会话中的恢复功能"),
    "cwd-repair-unsafe": hostMessage("无法安全恢复工作目录，请检查归属、占用状态和日志"),
    "cwd-repair-expired": hostMessage("恢复预览已失效，请重新检查"),
    "move-flush-failed": hostMessage("工作区记录已更新，但无法确认日志写入完成。请保留备份并重新检查")
  }[code];
  throw Object.assign(new Error(reason), { code });
}

export const usesEnvironments = (registry, entity) =>
  registry?.environments != null || entity?.defaultEnvironmentId !== undefined;

function absolute(path) {
  return typeof path === "string" && !path.includes("\0") && isAbsolute(path) &&
    (process.platform !== "win32" || /^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+)/.test(path));
}

// v3 membership is by ID. The main directory can change independently of
// the workspace and may be shared by more than one entity.
export function workspaceLocation(registry, entity) {
  if (!usesEnvironments(registry, entity)) return { path: entity.path };
  const id = entity.defaultEnvironmentId;
  const unavailable = { defaultEnvironmentId: id, directories: [] };
  if (typeof id !== "string" || !id) return unavailable;
  try {
    const service = registry.environments;
    const path = service.mainDirectory(id);
    if (!absolute(path)) return unavailable;
    const resources = typeof service.get === "function" ? service.get(id)?.resources : [{ kind: "dir", path }];
    if (!Array.isArray(resources) || resources[0]?.path !== path ||
        !resources.every(r => r?.kind === "dir" && absolute(r.path))) return unavailable;
    const directories = resources.map(r => r.path);
    if (new Set(directories).size !== directories.length) return unavailable;
    const moveRevision = createHash("sha256").update(JSON.stringify([entity.id, id, directories])).digest("hex");
    return { defaultEnvironmentId: id, path, directories, moveRevision };
  } catch { return unavailable; }
}

export async function moveTarget(registry, entity, expectedRevision) {
  const initial = workspaceLocation(registry, entity);
  const { path, moveRevision } = initial;
  if (!absolute(path)) rejectMove("workspace-path-unavailable");
  if (expectedRevision !== undefined && expectedRevision !== moveRevision) rejectMove();
  if (!usesEnvironments(registry, entity)) return { ...initial, check: async () => entity };
  if (initial.directories?.length > 1 && !expectedRevision) rejectMove();
  const inspect = async () => {
    try {
      const identities = [];
      for (const folder of initial.directories) {
        const canonical = await realpath(folder);
        const info = await stat(folder, { bigint: true });
        if (!info.isDirectory() || canonical !== folder) rejectMove("workspace-path-unavailable");
        identities.push(info.dev, info.ino);
      }
      return identities.join("/");
    } catch { rejectMove("workspace-path-unavailable"); }
  };
  const identity = await inspect();
  const check = async () => {
    if (identity !== await inspect()) rejectMove();
    const current = registry.list().find(w => w.id === entity.id);
    if (!current) rejectMove();
    const next = workspaceLocation(registry, current);
    if (next.path !== path || next.moveRevision !== moveRevision) rejectMove();
    return current;
  };
  return { ...initial, check };
}

export function checkDestination(root, location, id, cwd, strict) {
  const path = location?.path;
  if (!absolute(path) || !absolute(root) || normalize(path) !== path ||
      (strict && location.kind !== undefined && location.kind !== "jsonl") ||
      !/^session(?:\.v[1-9]\d*)?\.jsonl(?:\.zstd)?$/.test(basename(path))) rejectMove("workspace-location");
  const parts = relative(resolve(root), dirname(path)).split(sep);
  if (parts.length !== 2 || parts[0] === "_no-cwd" || parts[0] === ".." ||
      (strict && (parts[0] !== encodeProjectSegment(cwd) || parts[1] !== encodeFsSessionSegment(id)))) {
    rejectMove("workspace-location");
  }
}

export async function fileIdentity(path) {
  const info = await lstat(path, { bigint: true });
  if (!info.isFile() || info.nlink !== 1n) rejectMove("workspace-location");
  return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join("/");
}

// V4 logs fold workspace-root/change, and since 0.4 also follow the last
// environment/change. Preserve every original event, including inherited ones.
export function planDirectoryChange(rest, target, { live, recovery = false } = {}) {
  let root, environment, remote;
  let seq = 0, modern = false, opaque = false;
  const v3 = !!target.defaultEnvironmentId;
  for (const line of rest.split("\n")) {
    if (!line) continue;
    let row;
    try { row = JSON.parse(line); } catch { opaque = true; continue; }
    if (!row || row.seq !== seq || typeof row.type !== "string") opaque = true;
    seq++;
    if (row?.type === "workspace-root/change") {
      modern = true;
      root = row.data?.cwd;
      remote = row.data?.host;
      if (!absolute(root)) opaque = true;
    } else if (row?.type === "environment/change") {
      environment = row.data?.id;
      if (typeof environment !== "string" || !environment) opaque = true;
    }
  }
  if (remote != null || (opaque && (modern || v3)) || (environment && !v3)) rejectMove("working-directory-sync-unsafe");
  if (recovery && !modern && !environment) rejectMove("cwd-repair-unsafe");
  const changes = [];
  if ((modern && root !== target.path) || (live && v3)) changes.push(["workspace-root/change", { cwd: target.path }]);
  if (v3 && environment && environment !== target.defaultEnvironmentId) changes.push(["environment/change", { id: target.defaultEnvironmentId }]);
  if (live && v3 && (!Number.isSafeInteger(live.seq) || live.seq !== seq || typeof live.append !== "function")) {
    rejectMove("working-directory-sync-unsafe");
  }
  let next = rest;
  if (!live) {
    for (const [type, data] of changes) next += JSON.stringify({ type, seq: seq++, time: Date.now(), data }) + "\n";
  }
  return { modern, environment, changes, rest: next, status: changes.length ? "recorded" : modern ? "already-target" : "header-only" };
}
