/** Compatibility boundary for DSH services used by dsh-session-manager.
 *
 * DSH service names are the supported seam. Concrete implementations
 * expose optional surfaces that changed during the 0.1.x line; keep all
 * probes here so route code can fail closed and diagnostics may
 * explain what this build actually provides.
 *
 * @module dsh-session-manager/compat/dsh-adapter
 */
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const require = createRequire(import.meta.url);

/** Expand a leading `~` / `~/` / `~\` against the OS home, matching
 * `@deepseek-ai/dsh-home-paths` `expandHomePath`. */
function expandHomePath(path) {
  if (path === "~") return homedir();
  if (path.startsWith("~/") || path.startsWith("~\\")) return join(homedir(), path.slice(2));
  return path;
}

/**
 * Resolve the DSH home without the `dshHomePath` service. DSH 0.2.x resolves
 * the harness home exclusively through `resolveDshHome()`: `$DSH_HOME` when
 * set and non-blank, otherwise `~/.dsh`; the value is tilde-expanded and
 * resolved to an absolute path. Mirror that order so a plugin scope that
 * cannot see the root-context service still lands on the same directory.
 */
function fallbackDshHome() {
  const raw = typeof process.env.DSH_HOME === "string" ? process.env.DSH_HOME.trim() : "";
  const selected = raw.length > 0 ? expandHomePath(raw) : join(homedir(), ".dsh");
  return resolve(selected);
}

/** Same calling convention as the official `dshHomePath(...segments)`. */
function fallbackHomePath(...segments) {
  return join(fallbackDshHome(), ...segments);
}
/** Pull one service out of the Cordis ctx, tolerating direct property fallbacks. */
export function getService(ctx, name) {
  try {
    if (typeof ctx?.get === "function") {
      const value = ctx.get(name);
      if (value !== undefined) return value;
    }
  } catch { /* ignore */ }
  try {
    return ctx && ctx[name];
  } catch {
    return undefined;
  }
}

/** Read one package's version from its package.json if resolvable from this plugin. */
function packageVersion(name) {
  try {
    const manifest = require(name + "/package.json");
    return typeof manifest?.version === "string" ? manifest.version : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Locate the dsh-cli installation by scanning process.argv for an
 * `apps/cli/` segment and reading its package.json (or the workspace root).
 * Falls back silently when the host is not the dsh CLI (e.g. a test harness).
 */
function versionFromArgv() {
  // process.argv on Windows mixes single backslashes, escaped double backslashes,
  // and forward slashes depending on how the host launched the binary. Match
  // "/apps/cli/" by normalizing any of those separators to a single "/" first,
  // then fall back to checking the parent of bin.js (covers dist bundles that
  // relocate the bin path under lib/bin.js).
  for (const arg of process.argv) {
    const normalized = String(arg).replaceAll("\\\\", "/").replaceAll("\\", "/");
    let at = normalized.indexOf("/apps/cli/");
    if (at < 0) {
      // dist/ build: bin.js sits under apps/cli/lib/ rather than directly
      // under apps/cli/, so anchor on the bin file basename instead.
      const binIdx = normalized.lastIndexOf("/bin.");
      if (binIdx >= 0) at = normalized.indexOf("/apps/cli/", binIdx);
    }
    if (at < 0) continue;
    const root = normalized.slice(0, at);
    for (const file of [join(root, "apps", "cli", "package.json"), join(root, "package.json")]) {
      try {
        const manifest = JSON.parse(readFileSync(file, "utf8"));
        if (typeof manifest.version === "string") return manifest.version;
      } catch { /* try the next candidate */ }
    }
  }
  return undefined;
}

/**
 * Compare two semver strings (e.g. "0.5.4" vs "0.5.5", "0.5.5-beta.10" vs "0.5.5-beta.2").
 * Returns 1 if v1 > v2, -1 if v1 < v2, and 0 if equal.
 */
export function compareSemver(v1, v2) {
  if (typeof v1 !== "string" || typeof v2 !== "string") return 0;
  const parse = (v) => {
    // Strip build metadata (+...)
    const noBuild = v.trim().replace(/^[vV]/, "").split("+")[0];
    const hyphenIdx = noBuild.indexOf("-");
    const core = hyphenIdx === -1 ? noBuild : noBuild.slice(0, hyphenIdx);
    const prerelease = hyphenIdx === -1 ? undefined : noBuild.slice(hyphenIdx + 1);
    const parts = (core || "").split(".").map(n => parseInt(n, 10) || 0);
    while (parts.length < 3) parts.push(0);
    return { parts, prerelease: prerelease !== undefined ? prerelease.trim() : undefined };
  };
  const p1 = parse(v1);
  const p2 = parse(v2);
  for (let i = 0; i < 3; i++) {
    if (p1.parts[i] > p2.parts[i]) return 1;
    if (p1.parts[i] < p2.parts[i]) return -1;
  }
  // When major, minor, patch match: version without prerelease is higher
  if (p1.prerelease && !p2.prerelease) return -1;
  if (!p1.prerelease && p2.prerelease) return 1;
  if (p1.prerelease && p2.prerelease) {
    if (p1.prerelease === p2.prerelease) return 0;
    const id1 = p1.prerelease.split(".");
    const id2 = p2.prerelease.split(".");
    const maxLen = Math.max(id1.length, id2.length);
    for (let i = 0; i < maxLen; i++) {
      if (i >= id1.length) return -1; // fewer identifiers is lower precedence
      if (i >= id2.length) return 1;
      const part1 = id1[i];
      const part2 = id2[i];
      if (part1 === part2) continue;
      const num1 = /^\d+$/.test(part1) ? parseInt(part1, 10) : null;
      const num2 = /^\d+$/.test(part2) ? parseInt(part2, 10) : null;
      if (num1 !== null && num2 !== null) {
        if (num1 > num2) return 1;
        if (num1 < num2) return -1;
      } else if (num1 !== null && num2 === null) {
        return -1; // numeric has lower precedence than non-numeric
      } else if (num1 === null && num2 !== null) {
        return 1;
      } else {
        if (part1 > part2) return 1;
        if (part1 < part2) return -1;
      }
    }
  }
  return 0;
}

/** Normalize a persistence list item from both snapshot (header field) and raw header shapes. **/
export function normalizeSessionHeader(value) {
  if (value === undefined || value === null) return undefined;
  const header = value?.header && typeof value.header === "object" ? value.header : value;
  return header && typeof header.id === "string" ? header : undefined;
}


export function normalizeSessionHeaders(values) {
  if (!Array.isArray(values)) return [];
  const out = [];
  for (const value of values) {
    const header = normalizeSessionHeader(value);
    if (header !== undefined) out.push(header);
  }
  return out;
}

/**
 * Build the adapter. Exposes the public DSH surfaces this plugin needs and a
 * `capabilities()` snapshot for diagnostics.
 */
export function createDshAdapter(ctx) {
  const adapter = {
    get workspaceRegistry() { return getService(ctx, "workspaceRegistry"); },
    get uiWorkspace() {
      try { return getService(ctx, "uiWorkspace"); } catch { return undefined; }
    },
    get sessions() { return getService(ctx, "sessions"); },
    get agents() { return getService(ctx, "agents"); },
    get llm() { return getService(ctx, "llm"); },
    get sessionController() { return getService(ctx, "sessionController"); },
    get sessionData() { return getService(ctx, "sessionData"); },
    get sessionQuery() { return getService(ctx, "sessionQuery"); },
    get persistence() { return getService(ctx, "sessionPersistence"); },
    get agentPresets() { return getService(ctx, "agentPresets"); },
    get projectionCache() { return getService(ctx, "sessionProjectionCache"); },
    get sessionProjections() { return getService(ctx, "sessionProjections"); },
    get homePath() {
      // DSH 0.2.x provides `dshHomePath` on the root context (app-boot), but a
      // plugin scope may not resolve it; without a fallback every disk-backed
      // path (sessions scan, annotation store, workspace archive store) is
      // lost. Fall back to the official home resolution instead.
      const served = getService(ctx, "dshHomePath");
      if (typeof served === "function") return served;
      return fallbackHomePath;
    },
    get pluginManager() { return getService(ctx, "pluginManager"); },

    getSession(id) {
      try { return adapter.sessions && adapter.sessions.get && adapter.sessions.get(id); } catch { return undefined; }
    },
    getAgent(id) {
      try { return adapter.agents && adapter.agents.get && adapter.agents.get(id); } catch { return undefined; }
    },
    getSessionEvents(session) {
      if (Array.isArray(session && session.events)) return session.events;
      return [];
    },
    normalizeSessionHeader,
    normalizeSessionHeaders,
    async listSessionHeaders() {
      const persistence = adapter.persistence;
      if (!persistence || typeof persistence.list !== "function") return [];
      return normalizeSessionHeaders(await persistence.list());
    },
    /** Memory-only metadata for UI sorting. Never calls persistence.list/open. */
    cachedSessionHeaders() {
      const headers = new Map();
      const add = value => {
        const header = normalizeSessionHeader(value);
        if (header) headers.set(header.id, header);
      };
      try {
        const cached = adapter.workspaceRegistry?.headers;
        if (typeof cached?.values === "function") for (const header of cached.values()) add(header);
      } catch { /* optional runtime surface; keep UI usable on older DSH */ }
      try {
        const live = adapter.sessions?.list?.();
        if (Array.isArray(live)) for (const session of live) if (session?.header) add(session.header);
      } catch { /* optional live metadata */ }
      return [...headers.values()];
    },
    capabilities() {
      const persistence = adapter.persistence;
      const registry = adapter.workspaceRegistry;
      const sessions = adapter.sessions;
      let workspaces = [];
      try { workspaces = registry && typeof registry.list === "function" ? registry.list() : []; } catch { /* diagnostic only */ }
      let sampleSession;
      try { sampleSession = sessions && sessions.list && sessions.list() && sessions.list()[0]; } catch { /* diagnostic only */ }
      return {
        sessionList: !!(persistence && typeof persistence.list === "function"),
        sessionStat: !!(persistence && typeof persistence.stat === "function"),
        sessionHandleOpen: !!(persistence && typeof persistence.open === "function"),
        persistenceLocate: !!(persistence && typeof persistence.locate === "function"),
        persistenceResolveLog: !!(persistence && typeof persistence.resolveLog === "function"),
        workspaceList: !!(registry && typeof registry.list === "function"),
        workspaceAttach: !!(workspaces[0] && typeof workspaces[0].attachSession === "function"),
        workspaceDetach: !!(workspaces[0] && typeof workspaces[0].detachSession === "function"),
        sessionStore: !!(sessions && typeof sessions.get === "function"),
        liveSessionEvents: !!(sampleSession && Array.isArray(sampleSession.events)),
        projectionCacheWrite: !!(adapter.projectionCache && typeof adapter.projectionCache.write === "function"),
        projectionCacheColdSnapshot: !!(adapter.projectionCache && typeof adapter.projectionCache.coldSnapshot === "function"),
        sessionProjectionsFromCache: !!(adapter.sessionProjections && typeof adapter.sessionProjections.getProjectionsFromCache === "function"),
      };
    },
    dshVersion() {
      return process.env.DSH_VERSION
        || packageVersion("@deepseek-ai/dsh")
        || packageVersion("@deepseek-ai/dsh-cli")
        || versionFromArgv()
        || "unknown";
    },    async openSessionRead(id) {
      const persistence = adapter.persistence;
      if (!persistence || typeof persistence.open !== "function") {
        throw new Error("dsh-session-manager: SessionPersistence.open is unavailable; the read path will fall back to disk");
      }
      return await persistence.open(id, "read");
    },
    async statSession(id) {
      const persistence = adapter.persistence;
      if (!persistence || typeof persistence.stat !== "function") return undefined;
      return await persistence.stat(id);
    },
    async resolveSessionPath(id) {
      const persistence = adapter.persistence;
      if (!persistence) return undefined;
      if (typeof persistence.resolveLog === "function") {
        try { return await persistence.resolveLog(id); } catch { return undefined; }
      }
      if (typeof persistence.locate === "function") {
        const header = { id: id };
        try {
          const located = persistence.locate(header);
          return located && located.path;
        } catch { return undefined; }
      }
      return undefined;
    },
    async listSessionSnapshots() {
      const persistence = adapter.persistence;
      if (!persistence || typeof persistence.list !== "function") return [];
      try { return await persistence.list(); } catch { return []; }
    },
    workspaceEntityFor(workspaceId) {
      const registry = adapter.workspaceRegistry;
      if (!registry || typeof registry.get !== "function") return undefined;
      try { return registry.get(workspaceId); } catch { return undefined; }
    },
    workspaceList() {
      const registry = adapter.workspaceRegistry;
      if (!registry || typeof registry.list !== "function") return [];
      try { return registry.list(); } catch { return []; }
    },
    async readSessionEvents(id, max) {
      const handle = await adapter.openSessionRead(id);
      try {
        return await handle.read(0, typeof max === "number" ? max : 1024);
      } finally {
        if (typeof handle.close === "function") {
          try { await handle.close(); } catch { /* best-effort */ }
        }
      }
    },
    pluginVersion() {
      const resolved = packageVersion("dsh-session-manager");
      if (resolved) return resolved;
      try {
        const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
        if (typeof pkg.version === "string") return pkg.version;
      } catch { /* best-effort */ }
      return "unknown";
    },
  };
  return adapter;
}

/**
 * Resolve the DSH profile directory from adapter or ctx safely without
 * triggering un-injected property access errors on Cordis context proxies.
 */
export function resolveProfileDir(adapter, ctx) {
  const pm = adapter?.pluginManager || getService(ctx, "pluginManager");
  try {
    if (typeof pm?.profile?.dir === "string") return pm.profile.dir;
  } catch { /* ignore */ }
  try {
    const pCtx = getService(ctx, "profileContext");
    if (typeof pCtx?.dir === "string") return pCtx.dir;
  } catch { /* ignore */ }
  try {
    if (typeof adapter?.homePath === "string") return adapter.homePath;
  } catch { /* ignore */ }
  return undefined;
}

/**
 * Classify an installation specification string into a recognized source:
 * "npm" | "github" | "linked" | "unknown"
 *
 * Implements the specification rules from DSH install-spec.ts & dependencySpec():
 * - Local filesystem paths: file:, link:, absolute paths, or relative path segments.
 * - Git/GitHub repositories: github:, gitlab:, bitbucket:, gist:, git+, git://, git@, or hosted repo URLs.
 * - Registry (npm):
 *   - Bare semver version, range, or dist-tag: "^0.7.3", "~0.7.3", "0.7.3", "latest", "beta"
 *   - Package-prefixed spec from dependencySpec(): "dsh-session-manager@^0.7.3", "dsh-session-manager@0.7.3", "dsh-session-manager@latest"
 *   - npm alias: "npm:dsh-session-manager@^0.7.3" or "dsh-session-manager@npm:..."
 * - Any unrecognized URL, arbitrary protocol, or malformed string falls back to "unknown".
 */
export function classifyInstallSource(spec, packageName = "dsh-session-manager") {
  if (typeof spec !== "string") return "unknown";
  const s = spec.trim();
  if (!s) return "unknown";

  // 1. Local link / filesystem path
  if (/^(?:file|link):/i.test(s)) return "linked";
  if (/^(?:\/|[a-zA-Z]:[\\/]|\\\\|\.{1,2}(?:[\\/]|$))/.test(s)) return "linked";

  // 2. Git / GitHub
  if (/^(?:github|gitlab|bitbucket|gist):/i.test(s)) return "github";
  if (/^git(?:\+[a-z]+)?:\/\/|^git@[^:]+:/i.test(s)) return "github";
  if (/^https?:\/\/(?:www\.)?(?:github\.com|gitlab\.com|bitbucket\.org)\/[^/]+\/[^/#]+(?:\.git)?(?:#.*)?$/i.test(s)) return "github";
  if (/^git\+https?:\/\//i.test(s)) return "github";

  // 3. Registry (npm)
  // Strip package name prefix if present (e.g. "dsh-session-manager@...")
  let target = s;
  const prefix = packageName.toLowerCase() + "@";
  if (target.toLowerCase().startsWith(prefix)) {
    target = target.slice(prefix.length).trim();
  }

  // npm alias or registry protocol (e.g. "registry:npm", "npm:dsh-session-manager@^0.7.3", "npm:...")
  if (
    target.toLowerCase().startsWith("registry:") ||
    target.toLowerCase().startsWith("npm:") ||
    /^npm:(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*@/i.test(target)
  ) {
    return "npm";
  }

  // After stripping package prefix, check if remainder is a local path or git URL (e.g. "pkg@link:...")
  if (/^(?:file|link):/i.test(target) || /^(?:\/|[a-zA-Z]:[\\/]|\\\\|\.{1,2}(?:[\\/]|$))/.test(target)) {
    return "linked";
  }
  if (/^(?:github|gitlab|bitbucket|gist):/i.test(target) || /^git(?:\+[a-z]+)?:\/\/|^git@[^:]+:/i.test(target)) {
    return "github";
  }
  if (/^https?:\/\//i.test(target)) {
    // Arbitrary HTTP URLs are NOT standard npm registry ranges
    return "unknown";
  }

  // Semver versions & ranges:
  // e.g. "0.7.3", "0.7.4-test.1", "^0.7.3", "~0.7.3", ">=0.7.0", "*", "1.x", "=0.7.3"
  if (/^[~^>=<*]/.test(target) || /^\d+\.\d+/.test(target) || /^\d+x/i.test(target)) {
    return "npm";
  }

  // npm dist-tags: lowercase URL-safe tag names like "latest", "beta", "next", "canary", "dev"
  if (/^[a-zA-Z0-9_.-]+$/.test(target)) {
    return "npm";
  }

  return "unknown";
}

/**
 * Detect the installation source of dsh-session-manager ("npm" | "github" | "linked" | "installation" | "unknown").
 * Inspects explicit test/config overrides first, then bundle records from PluginManager,
 * then the host profile package.json dependencies. Never defaults to "npm".
 */
export function detectPluginSource(adapter, ctx, bundles) {
  try {
    if (typeof adapter?.pluginSourceOverride === "string") {
      return adapter.pluginSourceOverride;
    }
  } catch { /* best-effort */ }
  const override = getService(ctx, "pluginSourceOverride");
  if (typeof override === "string") {
    return override;
  }

  // 1. Inspect bundles from PluginManager.listBundles() if provided
  if (Array.isArray(bundles)) {
    const b = bundles.find(item => item?.name === "dsh-session-manager");
    if (b) {
      if (b.availability === "installation") {
        return "installation";
      }
      if (typeof b.source === "string") {
        const source = classifyInstallSource(b.source, "dsh-session-manager");
        if (source !== "unknown") return source;
      }
    }
  }

  // 2. Inspect host profile package.json dependencies
  const profileDir = resolveProfileDir(adapter, ctx);
  if (profileDir) {
    try {
      const pkgFile = join(profileDir, "package.json");
      if (existsSync(pkgFile)) {
        const pkg = JSON.parse(readFileSync(pkgFile, "utf8"));
        const spec = pkg?.dependencies?.["dsh-session-manager"]
          || pkg?.devDependencies?.["dsh-session-manager"];
        if (typeof spec === "string") {
          return classifyInstallSource(spec, "dsh-session-manager");
        }
      }
    } catch { /* best-effort */ }
  }
  return "unknown";
}

/**
 * Check if the runtime is currently executing in HMR (Hot Module Replacement) development mode.
 */
export function isHmrActive(adapter, ctx) {
  try {
    if (typeof ctx?.get === "function" && ctx.get("hmr") !== undefined) return true;
  } catch { /* ignore */ }
  try {
    const pm = adapter?.pluginManager || getService(ctx, "pluginManager");
    if (pm?.hot === true || pm?.hmr !== undefined) return true;
    if (pm?.ownerContext && typeof pm.ownerContext.get === "function" && pm.ownerContext.get("hmr") !== undefined) {
      return true;
    }
  } catch { /* ignore */ }
  try {
    if (ctx && (ctx.hmr !== undefined || ctx.hot === true || ctx.isHmr === true)) return true;
  } catch { /* ignore */ }
  return false;
}
