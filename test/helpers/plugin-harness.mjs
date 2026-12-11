import { Readable } from "node:stream";
import { apply } from "../../lib/index.js";

/** Exercise the actual exported plugin and registered handler; no copied code. */
export function mountPlugin(context) {
  let handler;
  const bootEffects = [];
  const connection = context.connection !== undefined
    ? context.connection
    : {
      admit(req) {
        return { peer: { principal: { kind: "owner" } } };
      },
      requestRejection(req) {
        return undefined;
      }
    };
  let config;
  try { config = Object.getOwnPropertyDescriptor(context, "config")?.value; } catch {}
  apply({
    ...context,
    connection,
    webServer: { register(route) { handler = route.handler; } },
    effect(fn, label) {
      if (label === "session-manager: http api") fn();
      else bootEffects.push(fn);
    },
  }, config);
  return {
    async boot() { for (const effect of bootEffects) await effect(); },
    async confirmedDelete(path, body) {
      const preview = path === "/delete"
        ? await this.request("/delete-preview?sessionId=" + encodeURIComponent(body.sessionId), null, "GET")
        : await this.request("/delete-preview", { sessionIds: body.sessionIds });
      if (!preview.data?.result?.previewToken) throw new Error("Test preview failed: " + JSON.stringify(preview.data));
      return this.request(path, { ...body, previewToken: preview.data.result.previewToken });
    },
    openRequest(path, body, method = "POST", raw, headers = {}, ...hostPeer) {
      const req = Readable.from([raw ?? JSON.stringify(body ?? {})]);
      req.method = method;
      req.url = "/session-manager/api" + path;
      req.headers = { host: "localhost", ...headers };
      const closeHandlers = new Set();
      let status;
      let data;
      const res = {
        writableEnded: false,
        on(event, fn) { if (event === "close" && typeof fn === "function") closeHandlers.add(fn); return this; },
        off(event, fn) { if (event === "close") closeHandlers.delete(fn); return this; },
        removeListener(event, fn) { if (event === "close") closeHandlers.delete(fn); return this; },
        writeHead(code) { status = code; },
        end(text) {
          this.writableEnded = true;
          if (text) {
            try { data = JSON.parse(text); } catch { data = text; }
          }
        }
      };
      const promise = Promise.resolve(handler(req, res, ...hostPeer)).then(() => ({ status, data }));
      return {
        promise,
        disconnect() {
          for (const fn of [...closeHandlers]) fn();
        }
      };
    },
    async request(path, body, method = "POST", raw, headers = {}, ...hostPeer) {
      return this.openRequest(path, body, method, raw, headers, ...hostPeer).promise;
    },
  };
}
