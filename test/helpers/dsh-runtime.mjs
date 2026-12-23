import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// The cache fixture needs only three packages. Keep it independently opt-in
// and retain the original default for the legacy RC1-only directory.
export function dshTestRuntime({ cacheOnly = false, env = process.env } = {}) {
  const legacy = cacheOnly && !env.DSH_MODULE_ROOT && env.DSH_RC1_MODULE_ROOT;
  const root = cacheOnly ? env.DSH_MODULE_ROOT || legacy : env.DSH_MOVE_MODULE_ROOT;
  const version = env.DSH_TEST_VERSION ?? (legacy ? "0.2.2-rc.1" : "0.3.0-rc.5");

  async function load(name, file = "lib/index.js") {
    const dir = join(root, "@deepseek-ai", name);
    // Cordis is versioned separately from DSH.
    if (name !== "cordis") {
      const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
      assert.equal(pkg.version, version, `@deepseek-ai/${name}: expected DSH ${version}, found ${pkg.version}`);
    }
    return import(pathToFileURL(join(dir, file)).href);
  }

  return { version, load, skip: !root };
}
