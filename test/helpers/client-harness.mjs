import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { DEFAULT_ANNOTATION, normalizeAnnotationPatch } from "../../lib/annotation-store.js";

const source = readFileSync(new URL("../../lib/client.js", import.meta.url), "utf8");
export function nodes(tree, predicate = () => true) {
  const found = [];
  const walk = value => {
    if (Array.isArray(value)) { value.forEach(walk); return; }
    if (!value || typeof value !== "object") return;
    if (predicate(value)) found.push(value);
    walk(value.props?.children);
  };
  walk(tree);
  return found;
}
export function text(tree) {
  if (Array.isArray(tree)) return tree.map(text).join("");
  if (tree === null || tree === undefined || typeof tree === "boolean") return "";
  return typeof tree === "object" ? text(tree.props?.children) : String(tree);
}

// Per-mount clipboard stub shared with the runInNewContext sandbox so
// tests can observe prompt writes without relying on navigator.clipboard.
// mountClient() resets .writes at the start of each test.
const clipboardStub = { writes: [], writeText(text) { this.writes.push(text); return Promise.resolve(); } };

/** Real, unmodified client bundle and registered slots, with a small hook host
 * to keep CI dependency-free. Tests exercise rendered controls, shared-store
 * subscriptions, async responses and the actual annotation editor. */
export function mountClient({ contextMenus, sessions = [], current = "", archivedIds = [], workspaces = [], language = "zh", sessionCreatedAt = {}, fetchWorkspaces, saveWorkspaceRecord, sessionAnnotations = {}, fetchAnnotations, saveAnnotations, fetchUpdateCheck, fetchUpdateInstall, fetchUpdateStatus, fetchNpmLatest, fetchPresetScan, fetchDeletePreview, fetchBatch, customFetch, confirm = () => true, wide = true, initialStorage = {}, innerWidth = 1200, innerHeight = 768, querySelector: customQuerySelector, primitives, baseURI, currentScriptSrc, setTimeout: customSetTimeout, clearTimeout: customClearTimeout } = {}) {
  // Fresh clipboard stub per mount so each test sees only its own writes.
  clipboardStub.writes.length = 0;
  let list = { ids: sessions.map(s => s.id), byId: Object.fromEntries(sessions.map(s => [s.id, s])), current };
  let workspaceSnapshot = { archivedSessionIds: archivedIds };
  let workspaceData = workspaces, response = fetchWorkspaces, annotationFetch = fetchAnnotations, annotationSave = saveAnnotations;
  let annotationData = Object.fromEntries(Object.entries(sessionAnnotations).map(([id, value]) => [id, { ...DEFAULT_ANNOTATION, revision: 1, ...value }]));
  const requests = [], alerts = [], pluginCleanup = [];
  // Portal calls made through React.createPortal. The stub returns the node
  // unchanged (so the rendered tree stays walkable) while recording the target
  // container, which is how tests assert that a document-level surface -- the
  // session manager panel, every dialog -- really leaves its slot subtree and
  // is portaled into the plugin's overlay root instead of rendering in place.
  const portals = [];
  const listeners = new Map();
  const captureListeners = new Map();
  let activeHost;
  const sessionOpenCalls = [];
  const focusCalls = [];
  const clearMainCalls = [];
  const refreshCalls = [];
  const sameDeps = (a, b) => a && b && a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
  const hook = () => {
    if (!activeHost) throw new Error("Hook called outside render");
    const index = activeHost.cursor++;
    return [activeHost, activeHost.hooks[index] ??= {}];
  };
  const React = {
    Component: class { constructor(props) { this.props = props; } }, Fragment: Symbol("Fragment"),
    createElement: (type, props, ...children) => {
      const vnode = { type, props: { ...props, children } };
      if (props?.ref && typeof props.ref === "object" && "current" in props.ref) {
        const refNode = {
          nodeType: 1,
          vnode,
          tagName: typeof type === "string" ? type.toUpperCase() : "DIV",
          disabled: props.disabled === true,
          focus(options) { focusCalls.push({ options }); document.activeElement = this; },
          getBoundingClientRect: () => ({ top: 100, left: 100, bottom: 130, right: 130, width: 30, height: 30 }),
          contains(target) {
            if (!target) return false;
            if (target === this || target === vnode) return true;
            if (target._refNode === this) return true;
            let found = false;
            const search = (node) => {
              if (found || !node) return;
              if (node === target || node === target?.vnode) { found = true; return; }
              if (Array.isArray(node)) { node.forEach(search); return; }
              if (node && typeof node === "object" && node.props?.children) search(node.props.children);
            };
            search(vnode);
            return found;
          },
          closest(sel) {
            if (!sel || typeof sel !== "string") return null;
            const classes = (props.className || "").split(/\s+/);
            if (sel.split(",").some(s => classes.includes(s.trim().replace(/^\./, "")))) {
              return refNode;
            }
            return null;
          },
          querySelector(sel) {
            if (!sel || typeof sel !== "string") return null;
            const targetCls = sel.replace(/^\./, "");
            let found = null;
            const search = (node) => {
              if (found || !node) return;
              if (node && typeof node === "object" && node.props?.className && typeof node.props.className === "string") {
                if (node.props.className.split(/\s+/).includes(targetCls)) {
                  found = {
                    nodeType: 1,
                    vnode: node,
                    getBoundingClientRect: () => ({ top: 100, left: 100, bottom: 130, right: 130, width: 30, height: 30 })
                  };
                  return;
                }
              }
              if (Array.isArray(node)) { node.forEach(search); return; }
              if (node && typeof node === "object" && node.props?.children) search(node.props.children);
            };
            search(vnode);
            return found;
          },
          querySelectorAll() { return []; }
        };
        props.ref.current = refNode;
      }
      return vnode;
    },
    createPortal(node, container) { portals.push({ node, container }); return node; },
    useState(initial) {
      const [host, slot] = hook();
      if (!("value" in slot)) slot.value = typeof initial === "function" ? initial() : initial;
      return [slot.value, next => { const value = typeof next === "function" ? next(slot.value) : next; if (!Object.is(value, slot.value)) { slot.value = value; host.dirty = true; } }];
    },
    useRef(initial) { const [, slot] = hook(); return slot.ref ??= { current: initial }; },
    useMemo(factory, deps) { const [, slot] = hook(); if (!sameDeps(slot.deps, deps)) { slot.value = factory(); slot.deps = deps; } return slot.value; },
    useEffect(effect, deps) { const [host, slot] = hook(); if (sameDeps(slot.deps, deps)) return; slot.deps = deps; host.effects.push(() => { slot.cleanup?.(); slot.cleanup = effect(); }); },
    useSyncExternalStore(subscribe, getSnapshot) {
      const [host, slot] = hook();
      if (slot.subscribe !== subscribe) { slot.cleanup?.(); slot.subscribe = subscribe; slot.cleanup = subscribe(() => { host.dirty = true; }); }
      return getSnapshot();
    },
  };
  function host(component, props) {
    const result = { hooks: [], effects: [], cursor: 0, dirty: true, tree: null, props,
      render() {
        this.dirty = false; this.cursor = 0; activeHost = this;
        try { this.tree = component(this.props); } finally { activeHost = undefined; }
        for (const effect of this.effects.splice(0)) effect();
        return this.tree;
      },
      find(predicate) { return nodes(this.tree, predicate)[0]; },
      findAll(predicate) { return nodes(this.tree, predicate); },
      dispose() { for (const slot of this.hooks) slot.cleanup?.(); },
    };
    result.render(); return result;
  }
  const storage = new Map();
  // Seed persisted preferences before the bundle runs, so tests can cover the
  // "reload keeps the stored value" path.
  for (const [key, value] of Object.entries(initialStorage)) storage.set(key, String(value));
  const localStorageStub = {
    getItem: k => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: k => storage.delete(k),
    clear: () => storage.clear()
  };
  // Plugins publish CSS custom properties through
  // documentElement.style.setProperty (e.g. --sm-panel-left,
  // --sm-dialog-opacity). Record them so tests can assert the live CSS state.
  const rootStyleValues = new Map();
  const documentElement = {
    dataset: {},
    style: {
      setProperty(name, value) { rootStyleValues.set(name, String(value)); },
      removeProperty(name) { rootStyleValues.delete(name); },
    },
    getAttribute: () => "", setAttribute() {}, hasAttribute: () => false,
  };
  const element = (tag = "div") => {
    const children = [];
    const attrs = new Map();
    const classSet = new Set();
    const nodeListeners = new Map();
    const node = {
      tagName: String(tag).toUpperCase(),
      dataset: {},
      style: {
        setProperty(name, value) { node.style[name] = String(value); },
        removeProperty(name) { delete node.style[name]; },
      },
      children,
      parentNode: null,
      classList: {
        add(...cs) { for (const c of cs) classSet.add(c); node.className = [...classSet].join(" "); },
        remove(...cs) { for (const c of cs) classSet.delete(c); node.className = [...classSet].join(" "); },
        contains(c) { return classSet.has(c); },
        toggle(c, force) { if (force ?? !this.contains(c)) { this.add(c); return true; } else { this.remove(c); return false; } }
      },
      get className() { return [...classSet].join(" "); },
      set className(val) {
        classSet.clear();
        for (const c of String(val || "").split(/\s+/).filter(Boolean)) classSet.add(c);
      },
      getAttribute: (k) => attrs.has(k) ? attrs.get(k) : (k === "class" ? node.className : null),
      setAttribute(k, v) {
        attrs.set(k, String(v));
        if (k === "class") node.className = v;
      },
      removeAttribute(k) { attrs.delete(k); },
      hasAttribute: (k) => attrs.has(k),
      appendChild(child) {
        if (!child) return child;
        child.parentNode = node;
        children.push(child);
        return child;
      },
      removeChild(child) {
        const idx = children.indexOf(child);
        if (idx !== -1) {
          children.splice(idx, 1);
          child.parentNode = null;
        }
        return child;
      },
      remove() {
        if (node.parentNode && typeof node.parentNode.removeChild === "function") {
          node.parentNode.removeChild(node);
        }
      },
      querySelector: (sel) => {
        if (typeof sel === "string" && sel.startsWith(".")) {
          const cls = sel.slice(1);
          return children.find(c => c.classList?.contains(cls)) || null;
        }
        return null;
      },
      querySelectorAll: () => [],
      addEventListener(type, fn) {
        if (!nodeListeners.has(type)) nodeListeners.set(type, new Set());
        nodeListeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        nodeListeners.get(type)?.delete(fn);
      },
      dispatchEvent(event) {
        const type = event?.type || event;
        for (const fn of nodeListeners.get(type) ?? []) fn(event);
      }
    };
    return node;
  };
  // Stylesheet tags the bundle appends to <head>. Kept so tests can assert the
  // rules that actually reach the DOM (and that a later load rewrites them
  // rather than reusing a stale tag).
  const styleTags = [];
  const matchPluginCss = (selector) => {
    const match = /^style\[data-plugin-css="(.*)"\]$/.exec(String(selector));
    if (!match) return null;
    return styleTags.find(tag => tag.dataset.pluginCss === match[1]) ?? null;
  };
  const matchSelector = (selector) => {
    if (customQuerySelector) {
      const custom = customQuerySelector(selector);
      if (custom !== undefined) return custom;
    }
    return matchPluginCss(selector);
  };
  const head = { appendChild(node) { if (node && node.dataset) styleTags.push(node); } };
  const body = element("body");
  const document = {
    documentElement,
    body,
    head,
    querySelector: matchSelector,
    querySelectorAll: () => [],
    createElement: element,
    ...(baseURI !== undefined ? { baseURI } : {}),
    ...(currentScriptSrc !== undefined ? { currentScript: { src: currentScriptSrc } } : {}),
  };
  let exports;
  const window = {
    innerWidth, innerHeight, confirm, alert: message => alerts.push(message),
    localStorage: localStorageStub,
    get __DSH_SM_TEST_UPDATE__() { return globalThis.__DSH_SM_TEST_UPDATE__; },
    set __DSH_SM_TEST_UPDATE__(v) { globalThis.__DSH_SM_TEST_UPDATE__ = v; },
    addEventListener(type, handler, options) {
      const isCapture = options === true || Boolean(options && options.capture);
      const targetMap = isCapture ? captureListeners : listeners;
      if (!targetMap.has(type)) targetMap.set(type, new Set());
      targetMap.get(type).add(handler);
    },
    removeEventListener(type, handler, options) {
      const isCapture = options === true || Boolean(options && options.capture);
      const targetMap = isCapture ? captureListeners : listeners;
      targetMap.get(type)?.delete(handler);
    },
    dispatchEvent(event) {
      const type = event?.type || event;
      let stopped = false;
      const e = {
        defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { stopped = true; },
        stopImmediatePropagation() { stopped = true; },
        ...(typeof event === "object" ? event : { type })
      };
      for (const handler of captureListeners.get(type) ?? []) {
        handler(e);
        if (stopped) break;
      }
      if (!stopped) {
        for (const handler of listeners.get(type) ?? []) {
          handler(e);
          if (stopped) break;
        }
      }
      return !e.defaultPrevented;
    },
    __ModuleLoader__: { load(bundle) { exports = bundle.factory(name => name === "react" ? React : name === "@deepseek-ai/dsh-client-ui-primitives" ? { IconArchiveOutline20: () => null, ...(primitives || {}) } : {}); } },
  };
  const navigator = { clipboard: clipboardStub };
  runInNewContext(source, {
    window, document, console, navigator, URL, Error, AbortController, Event: (typeof Event !== "undefined" ? Event : class Event { constructor(t) { this.type = t; } }), localStorage: localStorageStub,
    setInterval: () => 1, clearInterval() {}, setTimeout: customSetTimeout || (() => 1), clearTimeout: customClearTimeout || (() => {}),
    getComputedStyle: () => ({ colorScheme: "light", backgroundColor: "rgb(255,255,255)" }),
    get __DSH_SM_TEST_UPDATE__() { return globalThis.__DSH_SM_TEST_UPDATE__; },
    set __DSH_SM_TEST_UPDATE__(v) { globalThis.__DSH_SM_TEST_UPDATE__ = v; },
    fetch: async (rawUrl, options) => {
      requests.push({ url: rawUrl, options });
      if (typeof customFetch === "function") {
        const customRes = await customFetch(rawUrl, options);
        if (customRes !== undefined) return customRes;
      }
      const apiBase = typeof exports?.resolveApiBase === "function" ? exports.resolveApiBase() : "/session-manager/api";
      const url = typeof rawUrl === "string" && rawUrl.startsWith(apiBase)
        ? "/session-manager/api" + rawUrl.slice(apiBase.length)
        : rawUrl;
      let data;
      if (url === "/session-manager/api/workspaces") data = response ? await response(options) : { ok: true, result: { workspaces: workspaceData, sessionCreatedAt } };
      else if (url === "/session-manager/api/annotations" && options?.method !== "POST") data = annotationFetch ? await annotationFetch() : { ok: true, result: { annotations: structuredClone(annotationData) } };
      else if (url === "/session-manager/api/annotations") {
        const body = JSON.parse(options.body);
        if (annotationSave) data = await annotationSave(body);
        else {
          const previous = Object.hasOwn(annotationData, body.sessionId) ? annotationData[body.sessionId] : DEFAULT_ANNOTATION;
          if (body.expectedRevision !== undefined && body.expectedRevision !== previous.revision) data = { ok: false, code: "annotation-conflict", error: "Annotation conflict: load latest" };
          else {
            try {
              const annotation = { ...previous, ...normalizeAnnotationPatch(body.patch), revision: previous.revision + 1 };
              annotationData = { ...annotationData, [body.sessionId]: annotation };
              data = { ok: true, result: { sessionId: body.sessionId, annotation } };
            } catch (error) { data = { ok: false, code: error.code, error: error.message }; }
          }
        }
      } else if (typeof url === "string" && url.startsWith("/session-manager/api/update/check")) {
        data = fetchUpdateCheck ? await fetchUpdateCheck(options, url) : { ok: true, result: { currentVersion: "1.0.0", latestVersion: "1.0.0", hasUpdate: false } };
      } else if (url === "/session-manager/api/update/install") {
        const body = options?.body ? JSON.parse(options.body) : {};
        data = fetchUpdateInstall ? await fetchUpdateInstall(body) : { ok: true, result: { application: "restart-required", spec: "dsh-session-manager@" + (body.version || "latest") } };
      } else if (typeof url === "string" && (url.startsWith("https://registry.npmjs.org/") || url.startsWith("https://registry.npmmirror.com/"))) {
        data = fetchNpmLatest ? await fetchNpmLatest() : { version: "1.0.0" };
      } else if (url === "/session-manager/api/delete") {
        const body = options?.body ? JSON.parse(options.body) : {};
        data = { ok: true, result: { sessionId: body.sessionId, deleted: true } };
      } else if (typeof url === "string" && url.startsWith("/session-manager/api/delete-preview")) {
        data = fetchDeletePreview ? await fetchDeletePreview(options, url) : { ok: true, result: { subagentCount: 0, previewToken: "fixture-preview-token" } };
      } else if (typeof url === "string" && url.startsWith("/session-manager/api/preset-scan")) {
        data = fetchPresetScan ? await fetchPresetScan(options, url) : {
          ok: true,
          result: {
            rows: [{ sessionId: "s1", finalPreset: "PresetA", headerPreset: "PresetA" }],
            availablePresets: ["PresetA", "PresetB", "PresetC"]
          }
        };
      } else if (url === "/session-manager/api/preset-migrate") {
        const body = JSON.parse(options.body);
        data = { ok: true, result: { sessionId: body.sessionId, newPreset: body.toPreset, migrated: true } };
      } else if (url === "/session-manager/api/workspace-archive") {
        const body = options?.body ? JSON.parse(options.body) : {};
        data = saveWorkspaceRecord ? await saveWorkspaceRecord(body) : { ok: true, result: body };
      } else if (url === "/session-manager/api/workspace-unarchive") {
        const body = options?.body ? JSON.parse(options.body) : {};
        data = saveWorkspaceRecord ? await saveWorkspaceRecord(body) : { ok: true, result: { unarchived: true, workspaceId: body.workspaceId } };
      } else if (url === "/session-manager/api/workspace-archives") {
        data = { ok: true, result: { archives: {} } };
      } else if (url === "/session-manager/api/batch") {
        const body = options?.body ? JSON.parse(options.body) : {};
        const items = (body.sessionIds || []).map(id => ({ sessionId: id, status: "success" }));
        data = fetchBatch ? await fetchBatch(body) : { ok: true, result: { summary: { total: items.length, success: items.length, failed: 0, skipped: 0 }, items, aborted: false } };
      } else if (typeof url === "string" && url.startsWith("/session-manager/api/update/status")) {
        data = fetchUpdateStatus ? await fetchUpdateStatus(options, url) : { ok: true, result: { status: "idle", currentVersion: "1.0.0" } };
      } else throw new Error("Unexpected request: " + url);
      return { ok: true, status: 200, json: async () => data };
    },
  }, { filename: "lib/client.js" });
  const registered = new Map(); let dictionaries;
  const ctx = {
    contextMenus,
    effect(fn) { const cleanup = fn(); if (typeof cleanup === "function") pluginCleanup.push(cleanup); },
    locale: { register(_name, values) { dictionaries = values; } },
    slots: {
      inject(_slot, fn) { fn(); },
      register(options, component) {
        const entry = { options, component };
        registered.set(options.id, entry);
        if (options.key) registered.set(options.key, entry);
      }
    },
    sessions: {
      open(id) { sessionOpenCalls.push(id); },
      retain(id) { sessionOpenCalls.push(id); return { sessionId: id, release() {} }; },
      refresh: async () => { refreshCalls.push("sessions"); },
      clear() { list = { ...list, current: "" }; if (ctx.uiWorkspace) ctx.uiWorkspace.mainReference = undefined; },
      list: { getSnapshot: () => list }
    },
    uiWorkspace: {
      openSession(id) { sessionOpenCalls.push(id); },
      clearMain() { clearMainCalls.push("clearMain"); list = { ...list, current: "" }; ctx.uiWorkspace.mainReference = undefined; },
      startSession() { clearMainCalls.push("startSession"); list = { ...list, current: "" }; ctx.uiWorkspace.mainReference = undefined; },
      archiveSession: async (id) => { clearMainCalls.push("archiveSession:" + id); list = { ...list, current: "" }; ctx.uiWorkspace.mainReference = undefined; },
      unarchiveSession: async (id) => { clearMainCalls.push("unarchiveSession:" + id); },
      mainReference: current ? { sessionId: current } : undefined,
    },
    workspaces: {
      archiveSession: async (id) => { clearMainCalls.push("archiveSession:" + id); },
      unarchiveSession: async (id) => { clearMainCalls.push("unarchiveSession:" + id); },
      refresh: async () => { refreshCalls.push("workspaces"); },
      list: {
        items: workspaceData,
        archivedSessionIds: archivedIds,
        _snapshot: null,
        getSnapshot() {
          if (!this._snapshot || this._snapshot.items !== this.items || this._snapshot.archivedSessionIds !== this.archivedSessionIds) {
            this._snapshot = { items: this.items, archivedSessionIds: this.archivedSessionIds };
          }
          return this._snapshot;
        },
        subscribe(listener) {
          if (!listeners.has("workspaces.list")) listeners.set("workspaces.list", new Set());
          listeners.get("workspaces.list").add(listener);
          return () => listeners.get("workspaces.list")?.delete(listener);
        }
      }
    },
  };
  exports.apply(ctx);
  const t = (key, values = {}) => (dictionaries[language][key] ?? key).replace(/\{(\w+)\}/g, (_, name) => String(values[name] ?? ""));
  const common = { t, useSessions: selector => selector(list), useWorkspaces: selector => selector(workspaceSnapshot) };
  const footer = registered.get("session-manager-footer"), actions = footer.options.inject(); actions.onOpenPanel();
  const footerHost = host(footer.component, { ...actions, ...common, wide });
  const safePanel = nodes(footerHost.tree, node => typeof node.type === "function" && node.type.prototype?.render)[0];
  const panel = new safePanel.type(safePanel.props).render();
  const panelHost = host(panel.type, panel.props);
  let headerHost, dialogHost, dialogKey;
  const control = (tree, label) => { const match = nodes(tree, node => node.props?.["aria-label"] === label)[0]; if (!match) throw new Error("Control not found: " + label); return match; };
  const api = {
    get tree() { return [panelHost.tree, dialogHost?.tree]; },
    get footerTree() { return footerHost.tree; },
    get headerTree() { return headerHost?.tree; },
    get registered() { return registered; },
    get exports() { return exports; },
    get ctx() { return ctx; },
    get window() { return window; },
    get document() { return document; },
    get t() { return t; },
    get localStorage() { return localStorageStub; },
    /** Values written to documentElement.style via setProperty(). */
    get rootStyleValues() { return rootStyleValues; },
    /** <style> tags the bundle appended to <head>. */
    get styleTags() { return styleTags; },
    /** Every React.createPortal(node, container) call, in order. */
    get portals() { return portals; },
    get focusCalls() { return focusCalls; },
    mountComponent(component, props) { return host(component, props); },
    get requests() { return requests; }, get workspaceRequests() { return requests.filter(r => r.url.endsWith("/workspaces")); },
    get sourceIds() { return list.ids; }, get annotations() { return annotationData; }, get alerts() { return alerts; },
    async flush() {
      for (let i = 0; i < 40; i++) {
        await Promise.resolve();
        if (panelHost.dirty) panelHost.render();
        if (headerHost?.dirty) headerHost.render();
        if (footerHost?.dirty) footerHost.render();
        const child = nodes([panelHost.tree, headerHost?.tree], node => node.type?.name === "AnnotationDialog")[0];
        if (!child) { dialogHost?.dispose(); dialogHost = undefined; dialogKey = undefined; }
        else if (!dialogHost || child.props.sessionId !== dialogKey) { dialogHost?.dispose(); dialogKey = child.props.sessionId; dialogHost = host(child.type, child.props); }
        else if (dialogHost.dirty || dialogHost.props !== child.props) { dialogHost.props = child.props; dialogHost.render(); }
      }
      return api;
    },
    find(predicate) { return nodes(api.tree, predicate); },
    // Shared clipboard stub -- reset by each mountClient() call so tests can
    // observe prompt writes without relying on navigator.clipboard in the
    // runInNewContext sandbox.
    get clipboardWrites() { return clipboardStub.writes; },
    control(label) { return control(api.tree, label); },
    async change(label, value) { const item = api.control(label); if (item.props.disabled) throw new Error("Control is disabled: " + label); item.props.onChange({ target: { value, checked: value } }); return api.flush(); },
    async click(label) { const button = api.find(node => node.type === "button" && text(node) === label)[0]; if (!button) throw new Error("Button not found: " + label); if (button.props.disabled) throw new Error("Button is disabled: " + label); button.props.onClick(); return api.flush(); },
    async clickLabel(label) { const button = api.control(label); if (button.props.disabled) throw new Error("Button is disabled: " + label); button.props.onClick(); return api.flush(); },
    async mountHeader(id = current) { const slot = registered.get("session-manager-header"); headerHost = host(slot.component, { ...slot.options.inject(), ...common, sessionId: id, displayTitle: list.byId[id]?.displayTitle || id }); return api.flush(); },
    async clickHeader(label) { const button = control(headerHost.tree, label); if (button.props.disabled) throw new Error("Header button is disabled"); button.props.onClick(); return api.flush(); },
    headerControl(label) { return control(headerHost.tree, label); },
    rowIds() { return nodes(panelHost.tree, node => node.props?.["data-session-id"]).map(node => node.props["data-session-id"]); },
    setSessions(next, nextCurrent = list.current) { list = { ids: next.map(s => s.id), byId: Object.fromEntries(next.map(s => [s.id, s])), current: nextCurrent }; if (ctx.uiWorkspace) ctx.uiWorkspace.mainReference = nextCurrent ? { sessionId: nextCurrent } : undefined; panelHost.dirty = true; },
    setWorkspaces(next, nextArchived = workspaceSnapshot.archivedSessionIds) { workspaceData = next; workspaceSnapshot = { archivedSessionIds: nextArchived }; panelHost.dirty = true; },
    setFetcher(next) { response = next; }, setAnnotationFetcher(next) { annotationFetch = next; }, setAnnotationSaver(next) { annotationSave = next; },
    setAnnotations(next) { annotationData = Object.fromEntries(Object.entries(next).map(([id, value]) => [id, { ...DEFAULT_ANNOTATION, revision: 1, ...value }])); },
    async focus() { for (const fn of listeners.get("focus") ?? []) fn(); return api.flush(); },
    keydown(event) { return api.dispatchWindowEvent("keydown", event); },
    isOpen() { return nodes(footerHost.render(), node => typeof node.type === "function" && node.type.prototype?.render).length > 0; },
    // Spy on ctx.sessions.open() calls triggered by the Session Manager row
    // Open button. Each entry is the session id passed to open().
    sessionOpenCalls: sessionOpenCalls,
    clearMainCalls: clearMainCalls,
    refreshCalls: refreshCalls,
    window: window,
    document: document,
    dispatchWindowEvent(type, event) {
      let immediateStopped = false;
      const e = {
        type,
        defaultPrevented: false,
        stopped: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this.stopped = true; },
        stopImmediatePropagation() { this.stopped = true; immediateStopped = true; },
        ...(event || {})
      };
      for (const handler of captureListeners.get(type) ?? []) {
        handler(e);
        if (immediateStopped) break;
      }
      if (!e.stopped) {
        for (const handler of listeners.get(type) ?? []) {
          handler(e);
          if (immediateStopped) break;
        }
      }
      return e;
    },
    dispatchClick(target, event = {}) {
      let stopped = false;
      const e = {
        type: "click",
        target,
        defaultPrevented: false,
        stopped: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this.stopped = true; stopped = true; },
        stopImmediatePropagation() { this.stopped = true; stopped = true; },
        ...event
      };
      for (const handler of captureListeners.get("click") ?? []) {
        handler(e);
        if (stopped) break;
      }
      if (!stopped) {
        if (typeof target?.onClick === "function") {
          target.onClick(e);
        } else if (typeof target?.props?.onClick === "function") {
          target.props.onClick(e);
        }
      }
      if (!stopped) {
        for (const handler of listeners.get("click") ?? []) {
          handler(e);
          if (stopped) break;
        }
      }
      return e;
    },
    setWindowDimensions(width, height) { if (width !== undefined) window.innerWidth = width; if (height !== undefined) window.innerHeight = height; },
    dispose() { dialogHost?.dispose(); headerHost?.dispose(); panelHost.dispose(); footerHost.dispose(); for (const cleanup of pluginCleanup) cleanup(); },
  };
  return api;
}
