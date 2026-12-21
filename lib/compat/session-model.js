// Session-only model changes for DSH's event-backed selection. The GUI
// selectModel command would resume cold agents and save a profile default.
import { basename, dirname } from "node:path";
import { lstat } from "node:fs/promises";
import { assertSessionDirectory, readSessionHeader } from "../session-files.js";
import { awaitWithTimeout } from "./session-lifecycle.js";

const keys = ["modelSelection", "sessionListMetadata", "inbox"];
const skip = reason => ({ status: "skipped", reason });
const failed = code => ({ status: "failed", code, error: code });
const success = () => ({ status: "success" });

export function validModelSelection(payload) {
  const validId = value => typeof value === "string" && value.length > 0 && value.length <= 512 &&
    value.trim() === value && !/[\x00-\x1f\x7f]/.test(value);
  if (!validId(payload.provider) || !validId(payload.model)) return false;
  const hasEffort = Object.hasOwn(payload, "reasoningEffort");
  return Object.keys(payload).length === (hasEffort ? 3 : 2) &&
    (!hasEffort || ["low", "medium", "high", "xhigh", "max"].includes(payload.reasoningEffort));
}

function sameSession(header, expected) {
  return header?.id === expected.id && header.version === expected.version &&
    header.createdAt === expected.createdAt && header.cwd === expected.cwd &&
    header.origin === expected.origin;
}

function eligible(header, id) {
  if (header?.id !== id || header.version !== 4 || !Number.isFinite(header.createdAt)) return skip("unsupported");
  if (header.blank || header.origin === "side" || header.origin === "subagent") return skip("skip");
}

function sameSelection(current, selection) {
  return current?.provider === selection.provider && current.model === selection.model &&
    current.reasoningEffort === selection.reasoningEffort;
}

// Use the host's complete replay, including any inherited fork history and
// queued input. A stale or failed projection cannot establish eligibility.
function inspect(view, selection) {
  const snapshot = view?.getStates?.(keys);
  if (!Number.isSafeInteger(view?.seq) || !snapshot || snapshot.error || keys.some(key => {
    const meta = snapshot.meta?.[key];
    return !meta?.registered || meta.error || meta.seq !== view.seq - 1;
  })) return skip("unsupported");
  const { modelSelection, sessionListMetadata, inbox } = snapshot.states;
  if (sessionListMetadata?.blank !== false) return skip("skip");
  const queues = [inbox?.queues?.["next-turn"], inbox?.queues?.["next-step"], inbox?.claim?.pending, inbox?.claim?.interrupted];
  if (queues.some(q => !Array.isArray(q) || q.length)) return skip("busy");
  if (!modelSelection || !("pending" in modelSelection) || !("lastUsed" in modelSelection)) return skip("unsupported");
  if (sameSelection(modelSelection.pending ?? modelSelection.lastUsed, selection)) return skip("unchanged");
}

// Third-party catalog providers may ignore AbortSignal. Abandon only pure
// reads. An acquired writer or an outstanding commit must finish cleanup.
async function readUntilAborted(signal, read) {
  signal.throwIfAborted();
  const { promise, reject } = Promise.withResolvers();
  const abort = () => reject(signal.reason);
  signal.addEventListener("abort", abort, { once: true });
  try { return await Promise.race([promise, read()]); }
  finally { signal.removeEventListener("abort", abort); }
}

async function checkModel(llm, selection, signal) {
  try {
    if (!await readUntilAborted(signal, () => llm.isModelInCatalog(selection.provider, selection.model))) return failed("unavailable");
    signal.throwIfAborted();
    // DSH validates explicit effort against the provider's current model capabilities.
    // Only persist the requested fields, never copy provider defaults into the event.
    const resolved = await readUntilAborted(signal, () => llm.resolveCallConfig({ ...selection }, signal));
    if (selection.reasoningEffort !== undefined && resolved?.reasoningEffort !== selection.reasoningEffort) {
      return failed("effortUnavailable");
    }
    signal.throwIfAborted();
  } catch (error) {
    return failed(error?.code === "UNSUPPORTED_REASONING_EFFORT" ? "effortUnavailable" : "unavailable");
  }
}

async function changeLive(adapter, id, session, agent, selection, signal) {
  const blocked = eligible(session.header, id);
  if (blocked) return blocked;
  const admissions = adapter.sessionController?.agents;
  const store = adapter.sessions;
  const writers = adapter.persistence?.tracker?.writers;
  const writer = writers?.get(id);
  if (!agent || !writer || writer.access !== "write" || !sameSession(writer.header, session.header) ||
      typeof admissions?.serializeImageAdmission !== "function" || typeof agent.runMaintenance !== "function" ||
      typeof agent.model?.select !== "function" || typeof store.flush !== "function") return skip("unsupported");
  const seq = session.seq;
  const check = () => {
    signal.throwIfAborted();
    if (store.get(id) !== session || adapter.agents.get(id) !== agent || agent.session !== session ||
        adapter.persistence?.tracker?.writers !== writers || writers.get(id) !== writer || session.seq !== seq || !sameSession(writer.header, session.header)) return skip("changed");
    if (session.activeTurn != null || agent.status !== "idle" || agent.busy || agent.inbox?.hasPending !== false) return skip("busy");
    const view = session.readonlyView?.();
    if (view?.seq !== seq || !sameSession(view.header, session.header)) return skip("changed");
    return inspect(view, selection);
  };
  const initial = check();
  if (initial) return initial;
  return admissions.serializeImageAdmission(agent, async () => {
    const error = await checkModel(adapter.llm, selection, signal);
    if (error) return error;
    const stale = check();
    if (stale) return stale;
    let entered = false;
    try {
      return await agent.runMaintenance(async cancel => {
        entered = true;
        const reject = check();
        if (reject || cancel?.aborted) return reject || skip("busy");
        agent.model.select({ ...selection });
        await store.flush(session);
        if (session.seq !== seq + 1 || store.get(id) !== session || writers.get(id) !== writer ||
            inspect(session.readonlyView(), selection)?.reason !== "unchanged") return failed("failed");
        try { await adapter.projectionCache?.write(session); }
        catch { return { ...success(), warnings: ["cache"] }; }
        return success();
      });
    } catch (error) {
      if (!entered) return skip("busy");
      throw error;
    }
  });
}

async function verifyArtifact(adapter, id, signal) {
  const snap = await readUntilAborted(signal, () => adapter.persistence.stat(id, { signal }));
  const path = snap?.location?.path;
  if (snap?.formatStatus !== "current" || snap.location?.kind !== "jsonl" || !snap.revision ||
      typeof path !== "string" || !/^session\.v4\.jsonl(?:\.zstd)?$/.test(basename(path))) return null;
  await assertSessionDirectory(adapter.homePath("sessions"), dirname(path), id);
  const info = await lstat(path);
  if (!info.isFile() || info.nlink !== 1) return null;
  const header = await readSessionHeader(path, { signal });
  if (!snap.header || !sameSession(header, snap.header) || header.id !== id) return null;
  return snap;
}

async function changeCold(adapter, id, selection, signal) {
  const backend = adapter.persistence;
  const service = adapter.sessionData;
  if (typeof service?.open !== "function" || typeof backend?.open !== "function" ||
      typeof backend.stat !== "function" || !backend.tracker?.writers) return skip("unsupported");
  const occupied = () => adapter.sessions.get(id) || adapter.agents.get(id) || backend.tracker.writers.has(id);
  if (occupied()) return skip("changed");
  const before = await verifyArtifact(adapter, id, signal);
  if (!before) return skip("unsupported");
  const blocked = eligible(before.header, id);
  if (blocked) return blocked;

  // Read mode validates replay without persisting interrupted-turn closers.
  const view = await readUntilAborted(signal, () => service.open(id, { mode: "read", signal }));
  if (view.seq !== view.persistedEventCount || !sameSession(view.header, before.header)) return skip("changed");
  const reject = inspect(view, selection);
  if (reject) return reject;
  const error = await checkModel(adapter.llm, selection, signal);
  if (error) return error;
  const unchanged = async () => {
    const now = await verifyArtifact(adapter, id, signal);
    return now?.revision === before.revision && now.location.path === before.location.path &&
      // Cordis scopes wrap the same service in fresh proxies. Compare the
      // backend's actual ownership registry, not the service wrapper.
      sameSession(now.header, before.header) && adapter.persistence?.tracker === backend.tracker;
  };
  if (!await unchanged() || occupied()) return skip("changed");
  signal.throwIfAborted();
  // An exclusive backend handle avoids agent activation and session/end-seed.
  const handle = await backend.open(id, "write", { signal });
  try {
    const state = handle.state;
    if (!await unchanged() || adapter.sessions.get(id) || adapter.agents.get(id) ||
        backend.tracker.writers.get(id) !== handle || handle.access !== "write" || !sameSession(handle.header, before.header) ||
        state?.cursor !== view.seq || state.tornTruncateTo !== undefined || state.recoveredTail?.length ||
        typeof handle.flush !== "function" || typeof handle.read !== "function") return skip("changed");
    signal.throwIfAborted();
    await handle.append([{ type: "model/selection", seq: view.seq, time: Date.now(), data: { ...selection } }]);
    await handle.flush();
    const { events } = await handle.read(view.seq, 1);
    const last = events[0];
    if (last?.seq !== view.seq || last.type !== "model/selection" || !sameSelection(last.data, selection)) return failed("failed");
    try {
      const cache = adapter.projectionCache;
      if (cache) await cache.requireTable().delete(id);
    } catch { return { ...success(), warnings: ["cache"] }; }
    return success();
  } finally { await handle.close(); }
}

async function changeModel(ctx, adapter, id, selection, signal) {
  signal.throwIfAborted();
  if (typeof adapter.llm?.isModelInCatalog !== "function" || typeof adapter.llm.resolveCallConfig !== "function" ||
      typeof ctx.waterfall !== "function") return skip("unsupported");
  const session = adapter.sessions.get(id);
  const agent = adapter.agents.get(id);
  const seq = session?.seq;
  const activities = await readUntilAborted(signal, () => ctx.waterfall("workspace/session-activity", { sessionId: id }, async () => []));
  if (!Array.isArray(activities) || activities.length) return skip("busy");
  signal.throwIfAborted();
  if (session?.seq !== seq || adapter.sessions.get(id) !== session || adapter.agents.get(id) !== agent) return skip("changed");
  if (session) return changeLive(adapter, id, session, agent, selection, signal);
  if (agent) return skip("changed");
  return changeCold(adapter, id, selection, signal);
}

// Keep the per-ID mutation lock through settlement, even if the HTTP caller
// times out. A late admission must check the abort signal before committing.
export async function selectModels(ctx, adapter, ids, selection, mutate, timeoutMs = 15000) {
  const items = [];
  let stop;
  for (const sessionId of ids) {
    if (stop) { items.push({ sessionId, ...stop }); continue; }
    const controller = new AbortController();
    const deadline = new Error("model change timed out");
    let result;
    try {
      const task = mutate(sessionId, () => changeModel(ctx, adapter, sessionId, selection, controller.signal));
      result = await awaitWithTimeout(task, timeoutMs, deadline);
      if (result.code === "unavailable" || result.code === "effortUnavailable") stop = result;
    } catch (error) {
      if (error === deadline) {
        controller.abort();
        stop = skip("stopped");
        result = failed("timeout");
      } else {
        result = error?.name === "SessionAlreadyOwnedError" ? skip("changed") : failed("failed");
      }
    }
    items.push({ sessionId, ...result });
  }
  return items;
}
