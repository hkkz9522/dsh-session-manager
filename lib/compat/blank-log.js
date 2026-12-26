import * as fs from "node:fs/promises";
import { closeSync, fstatSync, lstatSync, openSync, readdirSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { createHash } from "node:crypto";
import { assertSessionDirectory, encodeProjectSegment, encodeFsSessionSegment } from "../session-files.js";
import { scanZstdFrames, decompressZstdFrame } from "./zstd-frames.js";

export const BLANK_LIMIT = 256 * 1024;
const skip = reason => { throw Object.assign(new Error(reason), { reason }); };
const stamp = (info, dev = info.dev) => [dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join("/");
export const regular = info => info.isFile() && !info.isSymbolicLink() && Number(info.nlink) === 1;

// Windows Node 22.15 can return dev=0 from lstat but a volume number from
// fstat. Keep the actual volume in the preview and recheck it before unlink.
export function logIdentity(path, info, opened) {
  if (!regular(info)) skip("changed");
  const missingDevice = process.platform === "win32" && info.dev === 0n;
  if (!opened && missingDevice) {
    const fd = openSync(path, "r");
    try { opened = fstatSync(fd, { bigint: true }); }
    finally { closeSync(fd); }
  }
  if (!opened) return stamp(info);
  const identity = stamp(opened);
  if (!regular(opened) || stamp(info, missingDevice ? opened.dev : info.dev) !== identity) skip("changed");
  return identity;
}

export const sameHeader = (a, b) => a?.id === b.id && a.createdAt === b.createdAt && a.version === b.version &&
  a.cwd === b.cwd && a.origin === b.origin && a.isSeeded === b.isSeeded && a.parentSession === b.parentSession &&
  a.delegationDepth === b.delegationDepth && a.agentPreset === b.agentPreset;

const initialEvents = new Set(["agent-preset/selected", "permission/preset", "sandbox/mode",
  "approval/policy", "model/selection", "workspace-root/change", "plan/mode", "team/mode"]);

export function initializationOnly(events, header) {
  if (!Array.isArray(events) || events.length > initialEvents.size) return false;
  const seen = new Set();
  for (const [seq, event] of events.entries()) {
    if (!initialEvents.has(event?.type) || seen.has(event.type) || event.seq !== seq ||
        !event.data || typeof event.data !== "object" || Array.isArray(event.data) ||
        event.surfaceOp !== undefined || event.sourceEventSeqs !== undefined) return false;
    if (event.type === "workspace-root/change" && event.data.cwd !== header.cwd) return false;
    if (event.type === "agent-preset/selected" && header.agentPreset && event.data.agentPreset !== header.agentPreset) return false;
    seen.add(event.type);
  }
  return true;
}

export function ordinaryRoot(header) {
  return header?.version === 4 && header.parentSession === undefined && header.isSeeded === false &&
    typeof header.cwd === "string" && isAbsolute(header.cwd) && Number.isSafeInteger(header.createdAt) &&
    (header.delegationDepth ?? 0) === 0 && (header.origin === undefined || header.origin === "user");
}

export function checkEntries(dir, filename) {
  const names = readdirSync(dir);
  if (!names.includes(filename) || names.some(name => name !== filename && name !== "session.lock")) skip("extra");
  if (names.includes("session.lock")) {
    const lock = lstatSync(join(dir, "session.lock"));
    if (!regular(lock) || lock.size !== 0) skip("extra");
  }
}

// Refuse even a trailing partial record that a recovery-oriented host reader
// might elide. Bound both compressed and inflated data for this narrow path.
export async function physicalLog(adapter, snap, signal) {
  const { header, location, sizeBytes } = snap;
  const path = location?.path;
  if (location?.kind !== "jsonl" || typeof path !== "string" ||
      !/^session\.v4\.jsonl(?:\.zstd)?$/.test(basename(path)) ||
      !Number.isSafeInteger(sizeBytes) || sizeBytes <= 0 || sizeBytes > BLANK_LIMIT) skip("unsupported");
  const dir = dirname(path);
  if (basename(dir) !== encodeFsSessionSegment(header.id) ||
      basename(dirname(dir)) !== encodeProjectSegment(header.cwd)) skip("changed");
  await assertSessionDirectory(adapter.homePath("sessions"), dir, header.id);
  checkEntries(dir, basename(path));
  const info = await fs.lstat(path, { bigint: true });
  if (!regular(info) || info.size !== BigInt(sizeBytes)) skip("changed");
  const bytes = Buffer.alloc(sizeBytes);
  const file = await fs.open(path, "r");
  let identity;
  try {
    identity = logIdentity(path, info, await file.stat({ bigint: true }));
    if ((await file.read(bytes, 0, bytes.length, 0)).bytesRead !== sizeBytes) skip("unavailable");
  } finally { await file.close(); }
  let decoded = bytes;
  if (path.endsWith(".zstd")) {
    const scan = scanZstdFrames(bytes, 16);
    if (scan.tornStart !== undefined || !scan.frames.length || scan.frames.length >= 16) skip("unavailable");
    const blocks = [];
    let remaining = BLANK_LIMIT;
    for (const { start, end } of scan.frames) {
      signal.throwIfAborted();
      if (remaining <= 0) skip("unavailable");
      const block = await decompressZstdFrame(bytes.subarray(start, end), { maxOutputLength: remaining });
      if (!blocks.length && (block.length === 0 || block.indexOf(10) !== block.length - 1)) skip("unavailable");
      blocks.push(block);
      remaining -= block.length;
    }
    decoded = Buffer.concat(blocks);
  }
  if (decoded.at(-1) !== 10) skip("unavailable");
  const lines = new TextDecoder("utf-8", { fatal: true }).decode(decoded).slice(0, -1).split("\n");
  if (lines.length > 12) skip("content");
  const [raw, ...events] = lines.map(line => {
    const record = JSON.parse(line);
    // Only canonical JSONL can establish the absence of duplicate fields.
    if (JSON.stringify(record) !== line) skip("unavailable");
    return record;
  });
  if (raw.type !== "session" || !sameHeader(raw, header) || !ordinaryRoot(raw) ||
      raw.inheritedEventCount || !initializationOnly(events, header)) skip("content");
  return { path, identity, digest: createHash("sha256").update(bytes).digest("hex"), count: events.length };
}
