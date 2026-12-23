import { test } from "node:test";
import assert from "node:assert/strict";
import { mountPlugin } from "./helpers/plugin-harness.mjs";

function setup() {
  const ids = ["missing", "blank", "stale", "live", "side", "subagent", "big", "changed", "healthy", "error", "bad-header"];
  const records = ids.map(id => ({ persisted: true, live: id === "live",
    header: { id, createdAt: 1, version: 4, cwd: "/tmp", isSeeded: false, origin: ["side", "subagent"].includes(id) ? id : "user" } }));
  const opened = [], closed = [];
  const services = {
    sessionQuery: { listSessions: async () => records },
    sessionPersistence: { stat: async id => ({ header: records.find(r => r.header.id === id)?.header,
      formatStatus: "current", revision: id === "changed" && opened.includes(id) ? "new" : "old",
      sizeBytes: id === "big" ? 40 * 1024 * 1024 : 8000 }) },
    sessionProjections: {
      getProjectionsFromCache: header => header.id === "missing" ? undefined : {
        values: { title: header.id === "healthy" ? "OK" : null, sessionListMetadata: { blank: header.id !== "healthy" } }
      }
    },
    sessionData: {
      async open(id, opts) {
        assert.equal(opts.mode, "read");
        assert.ok(opts.signal);
        opened.push(id);
        const row = records.find(r => r.header.id === id);
        return {
          header: id === "bad-header" ? { ...row.header, createdAt: 2 } : row.header, seq: 10, persistedEventCount: 10,
          getStates(keys) {
            if (id === "error") throw Error("corrupt");
            const meta = Object.fromEntries(keys.map(k => [k, { registered: true, seq: 9, error: false }]));
            return { meta, states: { title: "Recovered " + id, sessionListMetadata: { blank: id === "blank" } } };
          },
          close() { closed.push(id); }
        };
      }
    }
  };
  const plugin = mountPlugin({ get: k => services[k], agents: { get() {} }, sessions: { get() {} },
    workspaceRegistry: { list: () => [] }, logger: { info() {}, warn() {} } });
  const inspect = sessionIds => plugin.request("/session-inspect", { sessionIds });
  return { plugin, inspect, services, ids, opened, closed };
}

test("#87 inspection uses only cold listed sessions, rejects drift and closes even on invalid data", async () => {
  const f = setup();
  const r = await f.inspect([...f.ids, "unknown"]);
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.result.items, [
    { id: "missing", title: "Recovered missing" }, { id: "stale", title: "Recovered stale" }
  ]);
  assert.deepEqual(f.opened, ["missing", "blank", "stale", "changed", "error", "bad-header"]);
  assert.deepEqual(f.closed, f.opened);
  assert.ok(r.data.result.skipped > 0);
  assert.equal((await f.inspect(["bad/id"])).status, 400);
  assert.equal((await f.inspect(Array.from({length: 21}, (_, i) => String(i)))).status, 400);
  assert.equal((await f.plugin.openRequest("/session-inspect", { sessionIds: ["missing"] }, "POST", undefined, {},
    { principal: { kind: "guest" } }).promise).status, 403);
});

test("#87 cancel and timeout stop inspection and release even a late view", { timeout: 2500 }, async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const cancel of [true, false]) {
    const f = setup();
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    const original = f.services.sessionData.open;
    f.services.sessionData.open = async (...args) => {
      entered.resolve(args[1].signal);
      await release.promise;
      return original(...args);
    };
    const req = f.plugin.openRequest("/session-inspect", { sessionIds: ["missing", "stale"] });
    try {
      const signal = await Promise.race([entered.promise, req.promise.then(() => assert.fail("early response"))]);
      if (cancel) req.disconnect();
      else t.mock.timers.tick(15000);
      assert.equal(signal.aborted, true);
    } finally { release.resolve(); }
    if (!cancel) assert.equal((await req.promise).status, 504);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(f.opened, ["missing"]);
    assert.deepEqual(f.closed, ["missing"]);
  }
});
