// A plugin-owned, ordered view. No DSH workspace or session is mutated here.
import * as fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { writeTempFile } from "./session-files.js";
import { hostMessage } from "./host-locale.js";

const fail = (code, message) => Object.assign(new Error(message), { code });
const invalid = () => fail("bad-request", hostMessage("无效的工作区分组操作，请刷新后重试"));
const conflict = () => fail("workspace-groups-conflict", hostMessage("分组或工作区已变化，请刷新后重试"));
const unavailable = () => fail("workspace-groups-unavailable", hostMessage("工作区分组文件不可用，请检查文件后重试"));
const validId = id => typeof id === "string" && !!id.trim() && !id.includes("\0");
const cleanName = name => {
  if (!validId(name) || name.trim().length > 80 || /[\x00-\x1f\x7f]/.test(name)) throw invalid();
  return name.trim();
};

function validate(state) {
  if (state?.version !== 1 || !Number.isSafeInteger(state.revision) || state.revision < 0 ||
      !Array.isArray(state.groups)) throw invalid();
  const names = new Set(), ids = new Set(), assigned = new Set();
  for (const group of state.groups) {
    if (!validId(group?.groupId) || ids.has(group.groupId) || !Array.isArray(group.workspaceIds)) throw invalid();
    const name = cleanName(group.name);
    if (name !== group.name || names.has(name.toLowerCase())) throw invalid();
    names.add(name.toLowerCase());
    ids.add(group.groupId);
    for (const id of group.workspaceIds) {
      if (!validId(id) || assigned.has(id)) throw invalid();
      assigned.add(id);
    }
  }
  return state;
}

// The durable order is written before a removal is committed. A partial
// snapshot, including the transient pendingMutation, cannot prove deletion.
function snapshot(registry) {
  const state = registry.requireState?.();
  const items = registry.list();
  if (!Array.isArray(items) || state?.pendingMutation) throw conflict();
  const ids = new Set(items.map(item => item?.id));
  if (ids.size !== items.length || ![...ids].every(validId)) throw conflict();
  const order = state?.workspaceIds;
  if (order !== undefined && (!Array.isArray(order) || order.length !== ids.size ||
      new Set(order).size !== ids.size || !order.every(id => ids.has(id)))) throw conflict();
  return { ids, complete: Array.isArray(order) };
}

function shift(items, index, direction) {
  if (direction !== -1 && direction !== 1) throw invalid();
  const next = index + direction;
  if (index < 0 || next < 0 || next >= items.length) throw invalid();
  [items[index], items[next]] = [items[next], items[index]];
}

const fields = new Map([
  ["create", ["name", "workspaceIds"]], ["rename", ["groupId", "name"]],
  ["dissolve", ["groupId"]], ["assign", ["groupId", "workspaceIds"]],
  ["move-group", ["groupId", "direction"]], ["move-member", ["groupId", "workspaceId", "direction"]]
]);

function applyChange(state, change, ids) {
  const { action, groupId, workspaceIds, direction, expectedRevision } = change;
  const allowed = fields.get(action);
  if (!allowed || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0 ||
      Object.keys(change).some(k => k !== "action" && k !== "expectedRevision" && !allowed.includes(k))) throw invalid();
  if (expectedRevision !== state.revision) throw conflict();
  const groups = state.groups;
  const index = groups.findIndex(g => g.groupId === groupId);
  let group = groups[index];
  if (action === "create" || action === "rename") {
    const name = cleanName(change.name);
    if (groups.some(g => g !== group && g.name.toLowerCase() === name.toLowerCase())) {
      throw fail("bad-request", hostMessage("分组名称已存在"));
    }
    if (action === "create") {
      group = { groupId: randomUUID(), name, workspaceIds: [] };
      groups.push(group);
    } else {
      if (!group) throw invalid();
      group.name = name;
      return;
    }
  }
  if (action === "assign" || action === "create") {
    if (!group && groupId !== null) throw invalid();
    if (workspaceIds === undefined && action === "create") return;
    if (!Array.isArray(workspaceIds) || (!workspaceIds.length && action === "assign") ||
        !workspaceIds.every(id => ids.has(id))) throw invalid();
    const targets = new Set(workspaceIds);
    if (targets.size !== workspaceIds.length) throw invalid();
    for (const item of groups) {
      if (item !== group) item.workspaceIds = item.workspaceIds.filter(id => !targets.has(id));
    }
    if (group) {
      const current = new Set(group.workspaceIds);
      for (const id of targets) if (!current.has(id)) group.workspaceIds.push(id);
    }
    return;
  }
  if (!group) throw invalid();
  if (action === "dissolve") groups.splice(index, 1);
  if (action === "move-group") shift(groups, index, direction);
  if (action === "move-member") shift(group.workspaceIds, group.workspaceIds.indexOf(change.workspaceId), direction);
}

export function createWorkspaceGroupStore(directory, registry, { io = fs, lockWaitMs = 3000 } = {}) {
  if (!directory) throw unavailable();
  const file = join(directory, "workspace-groups.v1.json");
  const lock = join(directory, "workspace-groups.v1.lock");
  const checkDirectory = async () => {
    const info = await io.lstat(directory);
    if (!info.isDirectory() || info.isSymbolicLink()) throw unavailable();
  };
  async function read() {
    try {
      await checkDirectory();
      const info = await io.lstat(file);
      if (!info.isFile() || info.nlink !== 1) throw unavailable();
      return validate(JSON.parse(await io.readFile(file, "utf8")));
    } catch (error) {
      if (error.code === "ENOENT") return { version: 1, revision: 0, groups: [] };
      throw unavailable();
    }
  }
  async function withLock(operation) {
    await io.mkdir(directory, { recursive: true, mode: 0o700 });
    await checkDirectory();
    const deadline = Date.now() + lockWaitMs;
    let handle;
    while (!handle) {
      try { handle = await io.open(lock, "wx", 0o600); }
      catch (error) {
        if (error.code !== "EEXIST") throw error;
        if (Date.now() >= deadline) throw fail("workspace-groups-busy", hostMessage("分组正在保存，请稍后重试"));
        await delay(25);
      }
    }
    const token = randomUUID();
    let stamped = false;
    try {
      await handle.writeFile(token);
      stamped = true;
      return await operation();
    } finally {
      await handle.close();
      if (!stamped || await io.readFile(lock, "utf8").catch(() => null) === token) await io.rm(lock, { force: true });
    }
  }
  async function update(change, removedId) {
    try {
      return await withLock(async () => {
        const state = await read();
        const { ids, complete } = snapshot(registry);
        if (!change && (!complete || ids.has(removedId))) return state;
        let pruned = false;
        if (complete) {
          for (const group of state.groups) {
            const kept = group.workspaceIds.filter(id => ids.has(id));
            if (kept.length !== group.workspaceIds.length) pruned = true;
            group.workspaceIds = kept;
          }
        }
        if (change) applyChange(state, change, ids);
        else if (!pruned) return state;
        state.revision++;
        validate(state);
        const temp = await writeTempFile(file, JSON.stringify(state, null, 2) + "\n", io);
        try {
          await checkDirectory();
          const latest = snapshot(registry);
          if (latest.complete !== complete || latest.ids.size !== ids.size ||
              ![...ids].every(id => latest.ids.has(id))) throw conflict();
          await io.rename(temp, file);
        } catch (error) {
          await io.rm(temp, { force: true });
          throw error;
        }
        return state;
      });
    } catch (error) {
      if (error.code === "bad-request" || error.code?.startsWith("workspace-groups-")) throw error;
      throw unavailable();
    }
  }
  return {
    read, update,
    async removed(id) {
      if (validId(id) && (await read()).groups.some(group => group.workspaceIds.includes(id))) {
        await update(null, id);
      }
    }
  };
}
