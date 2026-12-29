import { hostMessage } from "./host-locale.js";
import { randomBytes } from "node:crypto";
import * as fs from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { decompressAllZstdFrames, decompressZstdFirstLine, decompressZstdFrame, firstZstdFrameChunks } from "./compat/zstd-frames.js";

/**
 * Filenames tried in this order to locate a session's durable artifact.
 * V4 first: DSH 0.1.7+ writes V4 by default; existing V3/V2/V1 files remain
 * readable. The list-snapshot reader is version-agnostic (it parses the
 * header JSON regardless of declared version), so we only need the filename
 * in the candidate list — no per-version code paths.
 */
export const ARTIFACT_NAMES = [
  "session.v4.jsonl.zstd",
  "session.v3.jsonl.zstd",
  "session.v2.jsonl.zstd",
  "session.jsonl.zstd",
  "session.jsonl"
];
const MAX_HEADER_BYTES = 1024 * 1024;
const MAX_TAIL_WINDOW_BYTES = 1024 * 1024;
const MAX_TAIL_FRAME_BYTES = 2 * 1024 * 1024;
const ZSTD_FRAME_MAGIC = 0xfd2fb528;

export function assertSessionId(id) {
  if (typeof id !== "string" || id.trim() === "" || id === "." || id === ".."
    || /[\\/\x00-\x1f<>"|?*]/.test(id) || /[. ]$/.test(id)) {
    throw Object.assign(new Error(hostMessage("sessionId 必须是合法的会话标识，不能包含路径或特殊目录名")), { code: "bad-request" });
  }
  return id;
}


/**
 * Canonical durable session artifact filename pattern (derived from the same
 * contract as `parseSessionGenerationFromFilename` and `ARTIFACT_NAMES`).
 */
export const CANONICAL_ARTIFACT_PATTERN = /^session(?:\.v(\d+))?\.jsonl(?:\.zstd)?$/;

/**
 * Matches canonical session artifacts (including future generations such as
 * `session.v5.jsonl.zstd`), DSH/plugin temp/migration files
 * (`session.v4.jsonl.zstd.<hex>.tmp`, `session.migration.<token>.jsonl.zstd.tmp`),
 * and plugin recovery backups (`session.v4.jsonl.zstd.<hex>.bak`,
 * `.session.v4.jsonl.zstd.<hex>.bak`), while excluding `session.lock` and
 * arbitrary non-session files in working folders under `sessions/`.
 */
export const SESSION_ARTIFACT_LIKE_PATTERN = /^\.?session(?:\.(?:v\d+|migration\.[A-Za-z0-9_-]+))?\.jsonl(?:\.zstd)?(?:\.[A-Za-z0-9._-]+)?$/;

export function isSessionArtifactLikeFilename(filename) {
  return typeof filename === "string" && SESSION_ARTIFACT_LIKE_PATTERN.test(filename);
}

/**
 * Extract the JSONL session-format generation from one canonical artifact
 * filename, matching the DSH `generationLogFilename` contract:
 *   `session.v<N>.jsonl[.zstd]` returns N
 *   `session.jsonl[.zstd]`     returns 0 (legacy v0/v1 plaintext / compressed)
 * Returns `undefined` for non-canonical, temporary, or unrelated filenames so
 * callers can fall back explicitly. Used by the host `moveSession` path to
 * keep the on-disk header.version in sync with the filename chosen by
 * `persistence.locate()` (which always returns the latest generation), and
 * exposed for the issue-18 regression test.
 */
export function parseSessionGenerationFromFilename(filename) {
  if (typeof filename !== "string") return undefined;
  const match = filename.match(CANONICAL_ARTIFACT_PATTERN);
  if (match === null) return undefined;
  return match[1] !== undefined ? Number(match[1]) : 0;
}

/**
 * Encode a session ID into its on-disk session directory name,
 * matching DSH kernel's `encodeSegment` contract in
 * packages/session/session-persistence-jsonl/src/format.ts:
 * - "." -> "~002E"
 * - ".." -> "~002E~002E"
 * - Safe chars [A-Za-z0-9._-] (except "~") remain unchanged
 * - Other characters (including ":", "~", non-ASCII) are escaped as ~XXXX (4-digit uppercase hex)
 */
export function encodeFsSessionSegment(raw) {
  if (typeof raw !== "string" || raw.length === 0) {
    throw new Error("cannot encode an empty path segment");
  }
  if (raw === ".") return "~002E";
  if (raw === "..") return "~002E~002E";
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    const ch = String.fromCharCode(code);
    if (ch !== "~" && /^[A-Za-z0-9._-]$/.test(ch)) {
      out += ch;
    } else {
      out += "~" + code.toString(16).toUpperCase().padStart(4, "0");
    }
  }
  return out;
}

/**
 * Decode an on-disk session directory name back to raw session ID.
 */
export function decodeFsSessionSegment(encoded) {
  if (typeof encoded !== "string" || encoded.length === 0) return encoded;
  if (encoded === "~002E") return ".";
  if (encoded === "~002E~002E") return "..";
  return encoded.replace(/~([0-9A-Fa-f]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

/**
 * Encode a project directory path (cwd) into its on-disk project directory key,
 * matching DSH kernel's `projectKey` contract:
 * Wrapping "--...--" markers with path separators collapsed into "-".
 */
export function encodeProjectSegment(path) {
  if (typeof path !== "string") return "--root--";
  let readable = "";
  let separatorRun = false;
  for (let i = 0; i < path.length; i++) {
    const ch = path[i];
    const code = path.charCodeAt(i);
    if (ch === "/" || ch === "\\" || ch === ":") {
      if (!separatorRun) readable += "-";
      separatorRun = true;
    } else if (ch !== "~" && /^[A-Za-z0-9._-]$/.test(ch)) {
      readable += ch;
      separatorRun = false;
    } else {
      readable += "~" + code.toString(16).toUpperCase().padStart(4, "0");
      separatorRun = false;
    }
  }
  return "--" + (readable.replace(/^-+/, "") || "root").slice(0, 251) + "--";
}

/**
 * Legacy alias for `encodeProjectSegment`.
 * @deprecated Use `encodeProjectSegment` for project cwd keys, or `encodeFsSessionSegment` for session directories.
 */
export const encodeSessionSegment = encodeProjectSegment;

/**
 * Return strictly verified candidate directory names for a given session ID.
 * - Primary: DSH's true `encodeFsSessionSegment(id)` (e.g. "im~003Afeishu...")
 * - Raw `id`: matches when raw ID equals encoded ID (common UUIDs), or if raw dir was used
 * - Legacy projectKey format: transitional compatibility for `--id--` created by older plugin versions
 */
export function candidateSessionDirs(id) {
  assertSessionId(id);
  const primary = encodeFsSessionSegment(id);
  const candidates = [primary];
  if (id !== primary) candidates.push(id);
  const legacyProject = encodeProjectSegment(id);
  if (legacyProject !== primary && legacyProject !== id) candidates.push(legacyProject);
  return candidates;
}

/** Only an actual <sessions>/<project>/<session> directory may be mutated.
 * The root itself may be configured through a symlink, but neither child may
 * be a symlink/junction. Check again immediately before destructive cleanup.
 */
export async function assertSessionDirectory(root, directory, id, { allowMissing = false } = {}) {
  assertSessionId(id);
  if (typeof root !== "string" || typeof directory !== "string") {
    throw new Error(hostMessage("无法验证会话目录，已停止文件操作"));
  }
  const base = resolve(root);
  const target = resolve(directory);
  const rel = relative(base, target);
  const parts = rel.split(sep);
  const validDirs = candidateSessionDirs(id);
  if (isAbsolute(rel) || parts.length !== 2 || parts.some(p => p === ".." || p === "." || p === "")
    || !validDirs.includes(parts[1])) {
    throw new Error(hostMessage("会话目录超出允许范围，已停止文件操作"));
  }
  const canonicalRoot = await fs.realpath(base);
  let current = base;
  for (const part of parts) {
    current = join(current, part);
    let info;
    try { info = await fs.lstat(current); }
    catch (error) {
      if (allowMissing && error.code === "ENOENT") return target;
      throw error;
    }
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new Error(hostMessage("会话目录不能是符号链接、junction 或普通文件"));
    }
    const canonical = await fs.realpath(current);
    const child = relative(canonicalRoot, canonical);
    if (isAbsolute(child) || child === "" || child.split(sep).includes("..")) {
      throw new Error(hostMessage("会话目录解析到了允许范围之外"));
    }
  }
  return target;
}

function parseHeader(content) {
  const newline = content.indexOf("\n");
  if (newline < 0) throw new Error(hostMessage("会话工件缺少完整头行"));
  const header = JSON.parse(content.slice(0, newline));
  assertSessionId(header?.id);
  return header;
}

async function assertRegularFile(path) {
  const info = await fs.lstat(path);
  if (info.isSymbolicLink() || !info.isFile()) throw new Error(hostMessage("会话工件必须是普通文件，不能是符号链接"));
}

function createReadAbortError(signal) {
  if (signal?.reason instanceof Error) return signal.reason;
  return Object.assign(new Error("The operation was aborted"), { name: "AbortError", code: "ABORT_ERR" });
}

/** Header-only discovery: never inflate the history just to list an orphan. */
export async function readSessionHeader(path, options = {}) {
  return readHeader(path, options);
}

// This evidence is never a readable session. It can only exclude a verified,
// unrelated hidden child from a deletion. Never cache it or use it for writes.
export async function readDeletionHeader(path, signal, prior) {
  const evidence = {};
  const header = await readHeader(path, { signal }, evidence);
  if (!evidence.missingLF) return { header };
  const after = await fs.lstat(path);
  if (!prior || after.isSymbolicLink() || !after.isFile() || after.nlink !== 1 ||
      ["ino", "dev", "size", "ctimeMs", "mtimeMs"].some(k => prior[k] !== after[k])) {
    throw new Error(hostMessage("会话头行不完整或超过大小限制"));
  }
  return { header, missingLF: evidence.missingLF };
}

function childEvidence(bytes, path) {
  try {
    const json = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    const h = JSON.parse(json);
    // Round-tripping also rejects duplicate keys and trailing data.
    if (JSON.stringify(h) !== json || h.type !== "session" || h.version !== 4 ||
        !["subagent", "side"].includes(h.origin) || !Number.isSafeInteger(h.createdAt) || h.createdAt < 0 ||
        typeof h.isSeeded !== "boolean" || !Number.isSafeInteger(h.delegationDepth) || h.delegationDepth < 0 ||
        typeof h.cwd !== "string" || !isAbsolute(h.cwd) || h.cwd.includes("\0") || h.parentSession === h.id) return;
    assertSessionId(h.id);
    assertSessionId(h.parentSession);
    if (basename(resolve(path, "..")) === encodeFsSessionSegment(h.id) &&
        basename(resolve(path, "../..")) === encodeProjectSegment(h.cwd)) return h;
  } catch { /* incomplete evidence must keep the original failure */ }
}

async function readHeader(path, options, evidence) {
  const signal = options?.signal;
  if (signal?.aborted) throw createReadAbortError(signal);
  await assertRegularFile(path);
  const handle = await fs.open(path, "r");
  try {
    if (path.endsWith(".zstd")) {
      try {
        const decoded = await decompressZstdFirstLine(firstZstdFrameChunks(handle, { signal }),
          MAX_HEADER_BYTES, { signal, captureMissingLF: !!evidence });
        return parseHeader(decoded.toString("utf8"));
      } catch (error) {
        if (evidence && error.headerBytes && basename(path) === "session.v4.jsonl.zstd") {
          const flags = Buffer.alloc(1);
          await handle.read(flags, 0, 1, 4);
          const header = (flags[0] & 4) && childEvidence(error.headerBytes, path);
          if (header) {
            evidence.missingLF = error.message;
            return header;
          }
        }
        throw error;
      }
    }
    let buffer = Buffer.alloc(0);
    while (buffer.length < MAX_HEADER_BYTES) {
      if (signal?.aborted) throw createReadAbortError(signal);
      const chunk = Buffer.alloc(Math.min(64 * 1024, MAX_HEADER_BYTES - buffer.length));
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, buffer.length);
      if (bytesRead === 0) break;
      buffer = Buffer.concat([buffer, chunk.subarray(0, bytesRead)]);
      if (buffer.includes(10)) {
        return parseHeader(buffer.toString("utf8"));
      }
    }
    throw new Error(hostMessage("会话头行不完整或超过大小限制"));
  } finally {
    await handle.close();
  }
}

/** Mutators must never publish a successfully decoded prefix as a full log. */
export async function readSessionFile(path, { preserveFrames, maxOutputLength } = {}) {
  await assertRegularFile(path);
  const bytes = await fs.readFile(path);
  let content, eventFrames;
  const decode = data => preserveFrames ? new TextDecoder("utf-8", { fatal:true, ignoreBOM:true }).decode(data) : data.toString("utf8");
  if (path.endsWith(".zstd")) {
    const decoded = await decompressAllZstdFrames(bytes, { preserveFrames, maxOutputLength });
    if (decoded.torn) throw new Error(hostMessage("会话日志存在截断的 Zstd 帧，拒绝重写；请先备份并修复"));
    content = decode(decoded.content);
    eventFrames = decoded.eventFrames;
  } else {
    content = decode(bytes);
  }
  if (!content.endsWith("\n")) throw new Error(hostMessage("会话日志存在不完整的尾行，拒绝重写"));
  return { meta: parseHeader(content), content, path, filename: basename(path), ...(eventFrames ? { eventFrames } : {}) };
}

function parseLastEventSeqFromLines(text, allowHeaderOnly) {
  let content = text;
  if (!content.endsWith("\n")) {
    const lastNl = content.lastIndexOf("\n");
    content = lastNl === -1 ? "" : content.slice(0, lastNl + 1);
  }
  const lines = content.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === "object") {
        if (Number.isSafeInteger(parsed.seq) && parsed.seq >= 0) return parsed.seq;
        if (allowHeaderOnly && parsed.type === "session") return -1;
      }
    } catch {
      return undefined;
    }
    return undefined;
  }
  return undefined;
}

/**
 * Lightweight tail probe for the last committed logical event `seq` in a
 * session artifact without full-reading or full-decompressing the file.
 * Returns:
 *   - non-negative integer: last logical event `seq`
 *   - `-1`: valid header-only session with no events
 *   - `undefined`: could not determine (torn, corrupt, oversized tail frame, or packed rows without `seq`)
 */
export async function readSessionLastEventSeq(path) {
  await assertRegularFile(path);
  const handle = await fs.open(path, "r");
  try {
    const { size: fileSize } = await handle.stat();
    if (fileSize === 0) return undefined;

    if (!path.endsWith(".zstd")) {
      for (const windowBytes of [64 * 1024, MAX_TAIL_WINDOW_BYTES]) {
        if (windowBytes > 64 * 1024 && fileSize <= 64 * 1024) break;
        const startOffset = Math.max(0, fileSize - windowBytes);
        const readLen = fileSize - startOffset;
        const buf = Buffer.allocUnsafe(readLen);
        let filled = 0;
        while (filled < readLen) {
          const { bytesRead } = await handle.read(buf, filled, readLen - filled, startOffset + filled);
          if (!bytesRead) break;
          filled += bytesRead;
        }
        let text = buf.subarray(0, filled).toString("utf8");
        if (startOffset > 0) {
          const firstNl = text.indexOf("\n");
          if (firstNl === -1) continue;
          text = text.slice(firstNl + 1);
        }
        const seq = parseLastEventSeqFromLines(text, startOffset === 0);
        if (seq !== undefined) return seq;
      }
      return undefined;
    }

    // Zstd concatenated frames: walk frame headers with a 64 KiB read-ahead
    // window (zero payload decompression) to locate the final complete frame.
    const cacheBuf = Buffer.allocUnsafe(64 * 1024);
    let cacheStart = 0;
    let cacheLen = 0;
    const readWindow = async (pos, len) => {
      if (pos + len > fileSize) return undefined;
      if (pos < cacheStart || pos + len > cacheStart + cacheLen) {
        const chunkLen = Math.min(cacheBuf.length, fileSize - pos);
        let filled = 0;
        while (filled < chunkLen) {
          const { bytesRead } = await handle.read(cacheBuf, filled, chunkLen - filled, pos + filled);
          if (!bytesRead) break;
          filled += bytesRead;
        }
        cacheStart = pos;
        cacheLen = filled;
        if (cacheLen < len) return undefined;
      }
      return cacheBuf.subarray(pos - cacheStart, pos - cacheStart + len);
    };

    let offset = 0;
    let lastFrame = null;
    let frameCount = 0;
    while (offset < fileSize) {
      const start = offset;
      const prefix = await readWindow(offset, 5);
      if (!prefix) break;
      if (prefix.readUInt32LE(0) !== ZSTD_FRAME_MAGIC) return undefined;
      const descriptor = prefix[4];
      if ((descriptor & 0x18) !== 0) return undefined;
      offset += 5;

      const contentSizeFlag = descriptor >>> 6;
      const singleSegment = (descriptor & 0x20) !== 0;
      const checksum = (descriptor & 0x04) !== 0;
      const dictionaryFlag = descriptor & 0x03;
      const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag;
      const contentSizeBytes = contentSizeFlag === 0
        ? (singleSegment ? 1 : 0)
        : 1 << contentSizeFlag;
      const remainingHeaderBytes = (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes;
      if (offset + remainingHeaderBytes > fileSize) break;
      offset += remainingHeaderBytes;

      let torn = false;
      for (;;) {
        const bh = await readWindow(offset, 3);
        if (!bh) { torn = true; break; }
        const blockHeader = bh.readUIntLE(0, 3);
        offset += 3;
        const lastBlock = (blockHeader & 1) !== 0;
        const blockType = (blockHeader >>> 1) & 0x03;
        const blockSize = blockHeader >>> 3;
        if (blockType === 0x03) return undefined;
        const payloadBytes = blockType === 0x01 ? 1 : blockSize;
        if (offset + payloadBytes > fileSize) { torn = true; break; }
        offset += payloadBytes;
        if (lastBlock) break;
      }
      if (torn) break;
      if (checksum) {
        if (offset + 4 > fileSize) break;
        offset += 4;
      }
      lastFrame = { start, end: offset };
      frameCount++;
    }

    if (!lastFrame) return undefined;
    const frameLen = lastFrame.end - lastFrame.start;
    if (frameLen <= 0 || frameLen > MAX_TAIL_FRAME_BYTES) return undefined;

    const frameBuf = Buffer.allocUnsafe(frameLen);
    let filled = 0;
    while (filled < frameLen) {
      const { bytesRead } = await handle.read(frameBuf, filled, frameLen - filled, lastFrame.start + filled);
      if (!bytesRead) return undefined;
      filled += bytesRead;
    }
    const decoded = await decompressZstdFrame(frameBuf);
    return parseLastEventSeqFromLines(decoded.toString("utf8"), frameCount === 1);
  } finally {
    await handle.close();
  }
}

/** Inject only filesystem operations for deterministic fault-injection tests. */
export async function writeTempFile(finalPath, data, io = fs) {
  const temp = `${finalPath}.${randomBytes(6).toString("hex")}.tmp`;
  const handle = await io.open(temp, "wx", 0o600);
  try {
    await handle.writeFile(data);
    await handle.sync();
  } catch (error) {
    try { await handle.close(); } catch { /* retain the original write error */ }
    try { await io.rm(temp, { force: true }); } catch { /* uncommitted temp only */ }
    throw error;
  }
  try { await handle.close(); }
  catch (error) {
    try { await io.rm(temp, { force: true }); } catch { /* uncommitted temp only */ }
    throw error;
  }
  return temp;
}

/** Backup, publish, and rollback are distinct phases. Never remove the source
 * when creating its backup failed. A failed rollback leaves the backup intact
 * and reports its exact recovery path rather than silently swallowing failure.
 */
export async function replaceSessionFile(path, bytes, io = fs) {
  const temp = await writeTempFile(path, bytes, io);
  const backup = `${path}.${randomBytes(6).toString("hex")}.bak`;
  try {
    await io.rename(path, backup);
  } catch (error) {
    try { await io.rm(temp, { force: true }); } catch { /* uncommitted temp only */ }
    throw new Error(`${hostMessage("无法备份会话工件，未删除原文件: ")}${error.message}`, { cause: error });
  }
  try {
    await io.rename(temp, path);
  } catch (error) {
    try {
      await io.rename(backup, path);
    } catch (rollbackError) {
      throw new AggregateError([error, rollbackError], `${hostMessage("发布失败且回滚失败；原始会话保留在 ")}${backup}${hostMessage("，新文件保留在 ")}${temp}`);
    }
    try { await io.rm(temp, { force: true }); } catch { /* original already restored */ }
    throw new Error(`${hostMessage("发布失败，原始会话已恢复: ")}${error.message}`, { cause: error });
  }
  try { await io.rm(backup, { force: true }); }
  catch { return { backupPath: backup }; }
  return {};
}
