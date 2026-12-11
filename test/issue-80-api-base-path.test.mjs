/**
 * Regression coverage for Issue #80:
 *   "反向代理子路径部署下所有 /session-manager/api 请求绕过前缀，删除预览报 Unexpected token '<'"
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mountClient, nodes, text } from "./helpers/client-harness.mjs";

test("resolveApiBase resolves root, subpath proxy, deep-link script prefix, and non-HTTP fallbacks", () => {
  const api = mountClient();
  try {
    const { resolveApiBase } = api.exports;
    assert.equal(typeof resolveApiBase, "function");

    // 1. Standard root deployment
    assert.equal(
      resolveApiBase({ baseURI: "http://127.0.0.1:3080/", currentScriptSrc: "" }),
      "/session-manager/api"
    );

    // 2. Reverse-proxy subpath deployment with <base href="./"> or subpath page URL
    assert.equal(
      resolveApiBase({ baseURI: "https://nas.example.com/app/fn-deepseek-harness/", currentScriptSrc: "" }),
      "/app/fn-deepseek-harness/session-manager/api"
    );
    assert.equal(
      resolveApiBase({ baseURI: "https://nas.example.com/app/fn-deepseek-harness/index.html", currentScriptSrc: "" }),
      "/app/fn-deepseek-harness/session-manager/api"
    );

    // 3. Deep SPA route where document.currentScript.src exposes the mounted /plugins/ subpath
    assert.equal(
      resolveApiBase({
        baseURI: "https://nas.example.com/app/fn-deepseek-harness/chat/s-123",
        currentScriptSrc: "https://nas.example.com/app/fn-deepseek-harness/plugins/dsh-session-manager/client.js"
      }),
      "/app/fn-deepseek-harness/session-manager/api"
    );

    // 4. Non-HTTP / stripped environment falls back to root prefix
    assert.equal(
      resolveApiBase({ baseURI: "file:///C:/app/index.html", currentScriptSrc: "" }),
      "/session-manager/api"
    );
    assert.equal(
      resolveApiBase({ baseURI: "about:blank", currentScriptSrc: "" }),
      "/session-manager/api"
    );
  } finally {
    api.dispose();
  }
});

test("client sends /workspaces, /annotations, and /delete-preview requests under reverse-proxy subpath prefix", async () => {
  const api = mountClient({
    baseURI: "https://nas.example.com/app/fn-deepseek-harness/",
    sessions: [{ id: "s1", displayTitle: "Subpath Session" }]
  });
  try {
    await api.flush();
    const deleteBtn = nodes(api.tree, n => n.type === "button" && n.props?.["aria-label"]?.startsWith("删除会话:"))[0];
    assert.ok(deleteBtn);
    deleteBtn.props.onClick({ stopPropagation() {} });
    await api.flush();

    const urls = api.requests.map(r => r.url);
    assert.ok(urls.includes("/app/fn-deepseek-harness/session-manager/api/workspaces"), `missing prefixed workspaces url in ${JSON.stringify(urls)}`);
    assert.ok(urls.includes("/app/fn-deepseek-harness/session-manager/api/annotations"), `missing prefixed annotations url in ${JSON.stringify(urls)}`);
    assert.ok(
      urls.some(u => u === "/app/fn-deepseek-harness/session-manager/api/delete-preview?sessionId=s1"),
      `missing prefixed delete-preview url in ${JSON.stringify(urls)}`
    );
  } finally {
    api.dispose();
  }
});

test("non-JSON HTML proxy 404 surfaces a readable HTTP status error instead of Unexpected token '<'", async () => {
  const api = mountClient({
    baseURI: "https://nas.example.com/app/fn-deepseek-harness/",
    sessions: [{ id: "s1", displayTitle: "HTML Error Session" }],
    customFetch: async (url) => {
      if (String(url).includes("/delete-preview")) {
        return {
          ok: false,
          status: 404,
          json: async () => {
            throw new SyntaxError("Unexpected token '<', \"<!doctype \"... is not valid JSON");
          }
        };
      }
      return undefined;
    }
  });
  try {
    await api.flush();
    const deleteBtn = nodes(api.tree, n => n.type === "button" && n.props?.["aria-label"]?.startsWith("删除会话:"))[0];
    deleteBtn.props.onClick({ stopPropagation() {} });
    await api.flush();

    const dlgEl = nodes(api.tree, n => n.type?.name === "ConfirmDialog" && n.props?.open)[0];
    assert.ok(dlgEl, "ConfirmDialog must open on error");
    const warningText = String(dlgEl.props.warning || "");
    assert.match(warningText, /HTTP 404: non-JSON API response/);
    assert.equal(warningText.includes("Unexpected token '<'"), false);
  } finally {
    api.dispose();
  }
});
