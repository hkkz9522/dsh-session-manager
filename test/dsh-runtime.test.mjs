import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { dshTestRuntime } from "./helpers/dsh-runtime.mjs";

test("the integration default matches the single Desktop target for this release in all READMEs", async () => {
  const { version } = dshTestRuntime({ env: {} });
  assert.equal(version, "0.4.0-rc.2");
  assert.equal(dshTestRuntime({ cacheOnly: true, env: {} }).version, version);
  const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  const release = "`" + pkg.version + "`";
  for (const file of ["README.md", "README.zh.md", "README.ru.md"]) {
    const doc = await readFile(new URL("../" + file, import.meta.url), "utf8");
    const rows = doc.split(/\r?\n/).filter(row => row.startsWith("| **v") && row.includes(release));
    assert.deepEqual(rows, [`| **v${version}** | ${release} | Desktop |`], file);
    assert.ok(doc.includes("| **v0.4.0-rc.1** | `0.8.6` | Desktop |"), file);
    assert.ok(doc.includes("| **v0.3.0-rc.5** | `0.8.5`, `0.8.4` | Desktop |"), file);
  }
});

test("cache and full runtime fixtures remain independently opt-in, including the legacy RC1 cache root", () => {
  const env = { DSH_RC1_MODULE_ROOT: "legacy" };
  assert.equal(dshTestRuntime({ env }).skip, true);
  assert.equal(dshTestRuntime({ cacheOnly: true, env }).skip, false);
  assert.equal(dshTestRuntime({ cacheOnly: true, env }).version, "0.2.2-rc.1");
  const full = { DSH_MOVE_MODULE_ROOT: "full" };
  assert.equal(dshTestRuntime({ env: full }).skip, false);
  assert.equal(dshTestRuntime({ cacheOnly: true, env: full }).skip, true);
  const cache = { ...env, DSH_MODULE_ROOT: "cache" };
  assert.equal(dshTestRuntime({ cacheOnly: true, env: cache }).version, dshTestRuntime({ env: full }).version);
});

test("DSH_TEST_VERSION overrides both fixtures and mismatched packages fail before import", async t => {
  const root = await mkdtemp(join(tmpdir(), "sm-test-version-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, "@deepseek-ai", "dsh-session-store");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "package.json"), JSON.stringify({ version: "1.2.3" }));
  const env = { DSH_TEST_VERSION: "1.2.4", DSH_MODULE_ROOT: root, DSH_MOVE_MODULE_ROOT: root };
  for (const cacheOnly of [false, true]) {
    const runtime = dshTestRuntime({ cacheOnly, env });
    assert.equal(runtime.version, env.DSH_TEST_VERSION);
    await assert.rejects(runtime.load("dsh-session-store"), {
      code: "ERR_ASSERTION", expected: "1.2.4", actual: "1.2.3"
    });
  }
});
