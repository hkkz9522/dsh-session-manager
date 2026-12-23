// Read the same inventory as DSH's session list. Never activate an Agent,
// persist synthetic interruption events, or write a projection checkpoint.
const keys = ["title", "sessionListMetadata"];
const same = (a, b) => a?.id === b.id && a.createdAt === b.createdAt && a.version === b.version &&
  a.cwd === b.cwd && a.origin === b.origin && a.isSeeded === b.isSeeded && a.parentSession === b.parentSession;

export function canInspect(adapter) {
  return typeof adapter.sessionQuery?.listSessions === "function" &&
    typeof adapter.sessionData?.open === "function" && typeof adapter.persistence?.stat === "function";
}

export async function inspectSessions(adapter, ids, signal, byteLimit) {
  const records = await adapter.sessionQuery.listSessions(signal);
  const byId = new Map(records.map(row => [row.header.id, row]));
  const items = [];
  let skipped = 0;
  for (const id of ids) {
    signal.throwIfAborted();
    const row = byId.get(id);
    const header = row?.header;
    if (!row?.persisted || row.live || !Number.isFinite(header?.createdAt) ||
        header.origin === "side" || header.origin === "subagent") continue;
    const occupied = () => adapter.sessions.get(id) || adapter.agents.get(id) || adapter.persistence.tracker?.writers?.has(id);
    try {
      if (occupied()) continue;
      const cached = adapter.sessionProjections?.getProjectionsFromCache?.(header, keys)?.values;
      if (cached?.title && cached.sessionListMetadata?.blank === false) continue;
      const before = await adapter.persistence.stat(id, { signal });
      signal.throwIfAborted();
      if (!before?.revision || before.formatStatus !== "current" || !same(before.header, header) ||
          !Number.isSafeInteger(before.sizeBytes) || before.sizeBytes < 0 || before.sizeBytes > byteLimit || occupied()) {
        skipped++;
        continue;
      }
      const view = await adapter.sessionData.open(id, { mode: "read", signal });
      let title;
      try {
        signal.throwIfAborted();
        const data = view.getStates(keys);
        if (!same(view.header, header) || !Number.isSafeInteger(view.seq) || view.seq !== view.persistedEventCount ||
            data.error || keys.some(key => !data.meta?.[key]?.registered || data.meta[key].error || data.meta[key].seq !== view.seq - 1)) {
          skipped++;
          continue;
        }
        if (data.states.sessionListMetadata?.blank !== false) continue;
        title = data.states.title;
        if (typeof title !== "string" || !title.trim()) {
          // A nonblank untitled session is still worth surfacing if hidden as blank.
          if (cached?.sessionListMetadata?.blank !== true) continue;
          title = "";
        }
      } finally { await view.close(); }
      signal.throwIfAborted();
      const after = await adapter.persistence.stat(id, { signal });
      signal.throwIfAborted();
      if (occupied() || after?.revision !== before.revision || !same(after.header, header)) { skipped++; continue; }
      items.push({ id, title });
    } catch {
      signal.throwIfAborted();
      skipped++;
    }
  }
  return { items, skipped };
}
