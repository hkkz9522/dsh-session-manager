import { test } from "node:test";
import assert from "node:assert/strict";
import { mountClient, nodes, text } from "./helpers/client-harness.mjs";

const sessions = [{ id: "a", displayTitle: "A" }, { id: "b", displayTitle: "B" }, { id: "c", displayTitle: "C" }];
const tags = { a: { tags: ["One"] }, b: { tags: ["one","small talk","答疑"] } };
function chip(tree, label) {
  return nodes(tree, n => n.type === "button" && n.props.className === "sm-tagChoice" && text(n) === label)[0];
}
for (const location of ["panel", "header"]) {
  test("#89 tag suggestions in " + location + " track typed tags and stay local until save", async t => {
    const app = mountClient({ sessions, sessionAnnotations: tags, current: "a" });
    t.after(() => app.dispose());
    await app.flush();
    const edit = "编辑标签、备注和优先级: A";
    if (location === "header") { await app.mountHeader("a"); await app.clickHeader(edit); }
    else await app.clickLabel(edit);
    assert.equal(chip(app.tree, "One").props["aria-pressed"], true);
    assert.equal(chip(app.tree, "one"), undefined);
    await app.change("标签", " ONE，one, 保留");
    chip(app.tree, "One").props.onClick(); await app.flush();
    chip(app.tree, "small talk").props.onClick(); await app.flush();
    assert.equal(app.control("标签").props.value, "保留, small talk");
    assert.equal(app.annotations.a.tags[0], "One");
    await app.click("保存标记");
    assert.deepEqual(app.annotations.a.tags, ["保留", "small talk"]);
  });
}
test("#89 bulk chips toggle only the proposed additions", async t => {
  const app = mountClient({ sessions, sessionAnnotations: tags, current: "a" });
  t.after(() => app.dispose()); await app.flush();
  await app.clickLabel("进入批量管理模式");
  app.control("选择 A").props.onChange({}); await app.flush();
  app.find(n => n.type?.name === "BulkActionBar")[0].props.onOpenTagDialog(); await app.flush();
  const dialog = app.find(n => n.type?.name === "BulkTagInputDialog")[0];
  const mounted = app.mountComponent(dialog.type, dialog.props);
  t.after(() => mounted.dispose());
  for (const key of ["One", "答疑", "One"]) {
    chip(mounted.tree, key).props.onClick(); mounted.render();
  }
  assert.equal(mounted.find(n => n.type === "textarea").props.value, "答疑");
  assert.equal(app.annotations.a.tags[0], "One");
});
