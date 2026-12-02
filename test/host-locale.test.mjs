import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { fileURLToPath } from "node:url";
import {
  HOST_LOCALE_DICTIONARIES,
  getHostLanguage,
  hostMessage,
  normalizeHostLanguage,
  runWithHostLanguage,
  setHostLanguage
} from "../lib/host-locale.js";
import { mountPlugin } from "./helpers/plugin-harness.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

function collectHostJsFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectHostJsFiles(full));
    else if (entry.name.endsWith(".js") && entry.name !== "client.js" && entry.name !== "host-locale.js") {
      out.push(full);
    }
  }
  return out;
}

function extractClientDictionary(src, name) {
  const m = src.match(new RegExp(`const ${name} = (\\{[\\s\\S]*?\\n    \\});`));
  assert.ok(m, `client dictionary "${name}" must exist in lib/client.js`);
  return runInNewContext(`(${m[1]})`, {});
}

test("host-locale: every hostMessage() literal exists in both en and ru dictionaries with no unused keys", () => {
  const files = collectHostJsFiles(join(ROOT, "lib"));
  const used = new Set();
  for (const file of files) {
    const content = readFileSync(file, "utf8");
    for (const match of content.matchAll(/hostMessage\(\s*(["'])((?:\\.|(?!\1)[^\\])*)\1/g)) {
      const raw = match[1] === "'"
        ? match[2].replace(/\\'/g, "'").replace(/"/g, '\\"')
        : match[2];
      used.add(JSON.parse(`"${raw}"`));
    }
  }

  for (const lang of ["en", "ru"]) {
    const dict = HOST_LOCALE_DICTIONARIES[lang];
    assert.ok(dict && typeof dict === "object", `${lang} host dictionary must exist`);
    const dictKeys = new Set(Object.keys(dict));
    const missing = [...used].filter(k => !dictKeys.has(k));
    const unused = [...dictKeys].filter(k => !used.has(k));
    assert.deepEqual(missing, [], `${lang} host dictionary missing keys`);
    assert.deepEqual(unused, [], `${lang} host dictionary has unused keys`);
    for (const [k, v] of Object.entries(dict)) {
      assert.equal(typeof v, "string", `${lang} host translation for ${k} must be string`);
      assert.ok(v.length > 0, `${lang} host translation for ${k} must be non-empty`);
    }
  }
});

test("client-locale: zh, en, and ru dictionaries share identical keys and placeholders", () => {
  const clientSrc = readFileSync(join(ROOT, "lib", "client.js"), "utf8");
  const zh = extractClientDictionary(clientSrc, "zh");
  const en = extractClientDictionary(clientSrc, "en");
  const ru = extractClientDictionary(clientSrc, "ru");

  const zhKeys = Object.keys(zh).sort();
  assert.deepEqual(Object.keys(en).sort(), zhKeys, "en keys must match zh");
  assert.deepEqual(Object.keys(ru).sort(), zhKeys, "ru keys must match zh");

  const placeholders = str => [...String(str).matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort();
  for (const key of zhKeys) {
    assert.deepEqual(placeholders(en[key]), placeholders(zh[key]), `en placeholder mismatch for ${key}`);
    assert.deepEqual(placeholders(ru[key]), placeholders(zh[key]), `ru placeholder mismatch for ${key}`);
  }
});

test("host-locale: normalizeHostLanguage, hostMessage, and AsyncLocalStorage request isolation", async t => {
  t.after(() => setHostLanguage("zh"));

  assert.equal(normalizeHostLanguage("zh-CN"), "zh");
  assert.equal(normalizeHostLanguage("ru-RU"), "ru");
  assert.equal(normalizeHostLanguage("en-US"), "en");
  assert.equal(normalizeHostLanguage("fr-FR"), "en");
  assert.equal(normalizeHostLanguage(""), "zh");

  setHostLanguage("zh");
  assert.equal(hostMessage("请求体必须是 JSON 对象"), "请求体必须是 JSON 对象");
  setHostLanguage("en");
  assert.equal(hostMessage("请求体必须是 JSON 对象"), "Request body must be a JSON object");
  setHostLanguage("ru");
  assert.equal(hostMessage("请求体必须是 JSON 对象"), "Тело запроса должно быть объектом JSON");

  setHostLanguage("zh");
  const [enRes, ruRes] = await Promise.all([
    runWithHostLanguage("en", async () => {
      await new Promise(r => setTimeout(r, 10));
      return hostMessage("标记更新不能为空");
    }),
    runWithHostLanguage("ru", async () => {
      await new Promise(r => setTimeout(r, 5));
      return hostMessage("标记更新不能为空");
    })
  ]);
  assert.equal(enRes, "Annotation update cannot be empty");
  assert.equal(ruRes, "Обновление заметки не может быть пустым");
  assert.equal(getHostLanguage(), "zh");
});

test("host HTTP API: POST /language and X-SM-Locale header localize auth and validation errors", async t => {
  t.after(() => setHostLanguage("zh"));

  const plugin = mountPlugin({
    workspaceRegistry: { list: () => [] },
    sessions: { get: () => undefined },
    agents: { get: () => undefined },
    connection: {
      admit(req) {
        if (req.headers["x-deny"]) return { rejection: 403 };
        return { peer: { id: "owner-1", principal: { kind: "owner" } } };
      }
    }
  });

  // Per-request X-SM-Locale isolates auth and validation messages without mutating global language
  const enAuth = await plugin.request("/annotations", {}, "GET", undefined, { "x-deny": "1", "x-sm-locale": "en" });
  assert.equal(enAuth.status, 403);
  assert.match(enAuth.data.error, /Forbidden:/);
  assert.equal(getHostLanguage(), "zh");

  const ruBad = await plugin.request("/batch", { action: "archive", sessionIds: [] }, "POST", undefined, { "x-sm-locale": "ru" });
  assert.equal(ruBad.status, 400);
  assert.match(ruBad.data.error, /sessionIds должен быть непустым массивом/);
  assert.equal(getHostLanguage(), "zh");

  // Explicit POST /language updates global fallback and can be switched back to zh
  const setRu = await plugin.request("/language", { language: "ru" }, "POST");
  assert.equal(setRu.status, 200);
  assert.equal(setRu.data.language, "ru");
  const ruAfterPost = await plugin.request("/move", { sessionId: "s1", targetWorkspaceId: "" }, "POST");
  assert.equal(ruAfterPost.status, 400);
  assert.match(ruAfterPost.data.error, /targetWorkspaceId обязателен/);

  const setZh = await plugin.request("/language", { language: "zh" }, "POST");
  assert.equal(setZh.status, 200);
  assert.equal(setZh.data.language, "zh");
});

test("client-locale: keeps zh default fallback and syncs live locale/change to host", async () => {
  const clientSrc = readFileSync(join(ROOT, "lib", "client.js"), "utf8");
  const posted = [];
  const listeners = new Map();
  let currentLocale = "en-US";
  let registeredDicts;
  let loadedDef;

  const reactStub = {
    Component: class Component {},
    createElement: () => null,
    useState: v => [typeof v === "function" ? v() : v, () => {}],
    useEffect: () => {},
    useMemo: fn => fn(),
    useRef: v => ({ current: v }),
    useCallback: fn => fn,
    useSyncExternalStore: (_s, g) => g()
  };

  const sandboxWindow = {
    addEventListener() {},
    removeEventListener() {},
    __ModuleLoader__: { load(def) { loadedDef = def; } }
  };
  const sandbox = {
    window: sandboxWindow,
    document: { createElement: () => ({ style: {}, dataset: {}, setAttribute() {}, textContent: "" }), head: { appendChild() {} }, getElementById: () => null, documentElement: {} },
    localStorage: { getItem: () => null, setItem() {} },
    getComputedStyle: () => ({ colorScheme: "light", backgroundColor: "rgb(255,255,255)" }),
    fetch: async (url, opts) => {
      posted.push({ url, opts });
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
    AbortController,
    console,
    setInterval: () => 1,
    clearInterval() {},
    setTimeout: () => 1,
    clearTimeout() {},
    URLSearchParams
  };
  sandbox.globalThis = sandbox;

  runInNewContext(clientSrc, sandbox);
  assert.ok(loadedDef && typeof loadedDef.factory === "function");
  const mod = loadedDef.factory(name => {
    if (name === "react") return reactStub;
    if (name === "@deepseek-ai/dsh-client-ui-slots") return { __esModule: true };
    return {};
  });

  // Verify smTranslate fallback stays Chinese when __smActiveLanguage is unset
  assert.match(clientSrc, /\|\| "zh"/);
  assert.doesNotMatch(clientSrc, /__smActiveLanguage\)\s*\|\|\s*"ru"/);

  const cleanups = [];
  mod.apply({
    effect(fn) {
      const cleanup = fn();
      if (typeof cleanup === "function") cleanups.push(cleanup);
    },
    on(evt, fn) {
      listeners.set(evt, fn);
      return () => listeners.delete(evt);
    },
    locale: {
      register(_ns, dicts) { registeredDicts = dicts; },
      getLocale: () => currentLocale,
      bind: () => k => registeredDicts.ru[k]
    },
    slots: { register() {}, inject() {} },
    sessions: { list: { subscribe: () => () => {}, getSnapshot: () => ({ ids: [], byId: {} }) } },
    workspaces: { list: { subscribe: () => () => {}, getSnapshot: () => ({ items: [] }) } }
  });

  const langPosts = () => posted.filter(p => p.url === "/session-manager/api/language");
  assert.ok(registeredDicts.zh && registeredDicts.en && registeredDicts.ru, "must register zh, en, and ru");
  assert.equal(sandboxWindow.__smActiveLanguage, "en");
  assert.equal(langPosts().length, 1);
  assert.equal(JSON.parse(langPosts()[0].opts.body).language, "en");

  // Simulate runtime locale change to Russian
  listeners.get("locale/change")({ active: "ru" });
  assert.equal(sandboxWindow.__smActiveLanguage, "ru");
  assert.equal(langPosts().length, 2);
  assert.equal(JSON.parse(langPosts()[1].opts.body).language, "ru");
  assert.equal(langPosts()[1].opts.headers["x-sm-locale"], "ru");

  for (const fn of cleanups) fn();
});
