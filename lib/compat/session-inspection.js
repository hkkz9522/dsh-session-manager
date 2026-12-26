// Inspection never activates an Agent, persists synthetic interruption events,
// or writes a checkpoint. Blank metadata means "no turn/start", not "no input".
import { sameHeader, initializationOnly, ordinaryRoot, physicalLog } from "./blank-log.js";

const keys = ["title", "sessionListMetadata"];

export function canInspect(adapter) {
  return typeof adapter.sessionQuery?.listSessions === "function" &&
    typeof adapter.sessionData?.open === "function" && typeof adapter.persistence?.stat === "function";
}

export function occupied(adapter, id, claimed = false) {
  const tracker = adapter.persistence.tracker;
  return !!(adapter.sessions.get(id) || adapter.agents.get(id) || tracker?.pendingOf?.(id) ||
    (claimed ? tracker.writers.get(id) !== null : tracker?.writers?.has(id)));
}

export async function inspectOne(adapter, row, signal, byteLimit, { claimed = false, cleanup = false } = {}) {
  const header = row?.header;
  if (!row?.persisted || !Number.isFinite(header?.createdAt) ||
      header.origin === "side" || header.origin === "subagent") return { reason: "unsupported" };
  const { id } = header;
  if (row.live || occupied(adapter, id, claimed)) return { reason: "busy" };
  const cached = adapter.sessionProjections?.getProjectionsFromCache?.(header, keys)?.values;
  if (cached?.title && cached.sessionListMetadata?.blank === false) return { reason: "content" };
  const before = await adapter.persistence.stat(id, { signal });
  signal.throwIfAborted();
  if (!before?.revision || before.formatStatus !== "current" || !sameHeader(before.header, header) ||
      !Number.isSafeInteger(before.sizeBytes) || before.sizeBytes < 0 || before.sizeBytes > byteLimit ||
      occupied(adapter, id, claimed)) return { reason: "unavailable" };
  const preflight = cleanup ? await physicalLog(adapter, before, signal) : null;
  const view = await adapter.sessionData.open(id, { mode: "read", signal });
  let result;
  try {
    signal.throwIfAborted();
    const data = view.getStates(keys);
    if (!sameHeader(view.header, header) || !Number.isSafeInteger(view.seq) || view.seq !== view.persistedEventCount ||
        data.error || keys.some(key => !data.meta?.[key]?.registered || data.meta[key].error || data.meta[key].seq !== view.seq - 1)) {
      return { reason: "unavailable" };
    }
    const { title, sessionListMetadata: meta } = data.states;
    if (meta?.blank === false) {
      const known = typeof title === "string" && !!title.trim();
      if (!known && cached?.sessionListMetadata?.blank !== true) return { reason: "untitled" };
      result = { item: { id, title: known ? title : "" } };
    } else if (meta?.blank === true && ordinaryRoot(header) && !title && meta.lastPromptAt == null && view.seq <= 12 &&
        !view.inheritedEventCount && typeof view.readEvents === "function") {
      const events = await view.readEvents();
      if (events?.length !== view.seq || !initializationOnly(events, header)) return { reason: "content" };
      const log = preflight ?? await physicalLog(adapter, before, signal);
      if (log.count !== view.seq) return { reason: "changed" };
      result = { blank: { id, createdAt: header.createdAt }, snapshot: before, log };
    } else return { reason: "content" };
  } finally { await view.close(); }
  signal.throwIfAborted();
  const after = await adapter.persistence.stat(id, { signal });
  signal.throwIfAborted();
  if (occupied(adapter, id, claimed) || after?.revision !== before.revision || !sameHeader(after.header, header)) {
    return { reason: "changed" };
  }
  return result;
}

export async function inspectSessions(adapter, ids, signal, byteLimit) {
  const records = await adapter.sessionQuery.listSessions(signal);
  const byId = new Map(records.map(row => [row.header.id, row]));
  const items = [], blanks = [], skips = [];
  for (const id of ids) {
    signal.throwIfAborted();
    try {
      const result = await inspectOne(adapter, byId.get(id), signal, byteLimit);
      if (result.item) items.push(result.item);
      else if (result.blank) blanks.push(result.blank);
      else skips.push({ id, reason: result.reason });
    } catch (error) {
      signal.throwIfAborted();
      skips.push({ id, reason: error?.reason || "unavailable" });
    }
  }
  return { items, blanks, skips, skipped: skips.length };
}
