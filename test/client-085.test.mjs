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

test("#90 scan details are collapsed and confirmation stays blocked", async t => {
  const app = mountClient({ sessions, current: "a", fetchDeletePreview: () => ({
    ok: false, error: "raw file paths", scanIssues: { count: 2, details: ["record 1", "record 2"] }
  }) });
  t.after(() => app.dispose());
  await app.flush();
  await app.clickLabel("删除会话: A");
  const node = app.find(n => n.type?.name === "ConfirmDialog")[0];
  assert.ok(node.props.confirmDisabled);
  assert.equal(typeof node.props.onRetry, "function");
  assert.match(node.props.warning, /2 项会话/);
  assert.ok(!node.props.warning.includes("raw file paths"));
  const dialog = app.mountComponent(node.type, node.props);
  t.after(() => dialog.dispose());
  const details = dialog.find(n => n.type === "details");
  assert.ok(details && !details.props.open);
  assert.match(text(details), /record 1.*record 2/);
});

for (const language of ["zh", "en", "ru"]) {
  test("#91 current and occupied blank sessions are visible without prior visits in " + language, async t => {
    const app = mountClient({ language, current:"a", sessions:sessions.map(s => ({...s,blank:true})),
      fetchWorkspaces: async () => ({ ok: true, result: {
        workspaces: [], occupiedSessionIds: ["b"], canInspectSessions: true, canCleanBlanks: true
      } }) });
    t.after(() => app.dispose()); await app.flush();
    assert.deepEqual(app.rowIds(),["a"]);
    const filters = nodes(app.find(n => n.props?.className === "sm-markFilters")[0], n => n.type === "button");
    const index = filters.findIndex(n => text(n) === app.t("marks.filter.review"));
    const toggle = filters[index + 1];
    assert.equal(text(toggle),app.t("blank.filter"));
    assert.equal(toggle.props.title,app.t("blank.count",{count:3}));
    assert.equal(toggle.props["aria-pressed"],false);
    toggle.props.onClick(); await app.flush();
    assert.deepEqual(app.rowIds(), []);
    const group = app.find(n => n.type?.name === "BlankSessions")[0];
    assert.deepEqual(Array.from(group.props.rows, row => row.id), ["a", "b", "c"]);
    assert.ok(group.props.rows[0].current);
    assert.ok(group.props.rows[1].occupied);
    const view = app.mountComponent(group.type, group.props);
    t.after(() => view.dispose());
    await app.flush(); view.render();
    assert.ok(text(view.tree).includes(app.t("panel.current")));
    assert.ok(text(view.tree).includes(app.t("blank.occupied")));
    assert.ok(view.find(n => n.props["aria-label"] === app.t("blank.select", {id:"a"})).props.disabled);
    assert.equal(view.find(n => n.props["aria-label"] === app.t("blank.select", {id:"b"})).props.disabled, false);
    app.setSessions(sessions.map(s => ({...s,blank:true})), "c"); await app.flush();
    assert.deepEqual(app.rowIds(), []);
    const switched = app.find(n => n.type?.name === "BlankSessions")[0].props.rows;
    assert.deepEqual(Array.from(switched, row => row.id), ["a", "b", "c"]);
    assert.deepEqual(Array.from(switched, row => row.current), [false,false,true]);
    await app.click(app.t("blank.filter"));
    assert.deepEqual(app.rowIds(), ["c"]);
  });
}


test("#91 four newly created or already loaded sessions need no restart or log inspection to appear", async t => {
  const rows = ["current","held","loaded","running"].map(id =>
    ({ id, blank: true, createdAt: 100, agentAvailable: id === "loaded", running: id === "running" }));
  const app = mountClient({ sessions:rows, current:"current", fetchWorkspaces: async () => ({
    ok:true, result:{workspaces:[], canInspectSessions:true, canCleanBlanks:true, occupiedSessionIds:["current","held"]}
  }) });
  t.after(() => app.dispose()); await app.flush();
  await app.click("空白会话");
  const child = app.find(n => n.type?.name === "BlankSessions")[0];
  const preview = [];
  const group = app.mountComponent(child.type,{...child.props, onPreview: selected => preview.push(...selected)});
  t.after(() => group.dispose());
  await app.flush(); group.render();
  const boxes = () => nodes(group.tree,n=>n.type==="input");
  assert.equal(boxes().length,4);
  assert.deepEqual(boxes().map(b=>b.props.disabled), [true,false,false,true]);
  assert.equal(nodes(group.tree,n=>n.type==="button" && text(n)==="打开").length,4);
  assert.equal(nodes(group.tree,n=>n.type==="span" && text(n)==="已占用").length,2);
  assert.ok(!app.requests.some(r=>r.url.endsWith("/session-inspect")));
  group.find(n=>n.type==="button" && text(n)==="全选").props.onClick();
  group.render();
  assert.deepEqual(boxes().map(b=>b.props.checked), [false,true,true,false]);
  group.find(n=>n.type==="button" && text(n)==="清理所选（2）").props.onClick();
  assert.deepEqual(preview.map(row=>[row.id,row.reason]), [["held","busy"],["loaded","busy"]]);
  const initialKey = child.props.key;
  app.setSessions(rows.map(s=>s.id === "loaded" ? {...s, running:true} : s), "current");
  await app.flush();
  const next = app.find(n=>n.type?.name==="BlankSessions")[0];
  assert.notEqual(next.props.key,initialKey);
  assert.equal(next.props.rows.find(row=>row.id==="loaded").running, true);
});

test("#91 ungrouped occupied rows stay visible and recheck picks up a released writer", async t => {
  const sessions = ["current", "one", "two", "three"].map(id => ({ id, blank: true }));
  const workspaces = [{ id: "w", title: "Group", sessionIds: ["current"] }];
  let occupiedSessionIds = sessions.map(s => s.id);
  const reads = [];
  const app = mountClient({ current: "current", sessions, workspaces,
    fetchWorkspaces: async () => ({ ok: true, result: { workspaces, occupiedSessionIds, canInspectSessions: true, canCleanBlanks: true } }),
    customFetch: async (url, opts) => {
      if (!url.endsWith("/session-inspect")) return;
      reads.push(JSON.parse(opts.body).sessionIds);
      return { json: async () => ({ ok: true, result: { items: [], blanks: [{ id: "two" }], skips: [] } }) };
    }
  });
  t.after(() => app.dispose()); await app.flush();
  await app.click("空白会话");
  const child = () => app.find(n => n.type?.name === "BlankSessions")[0];
  assert.equal(child().props.rows.length, 4);
  const select = app.find(n => n.type === "select" && nodes(n, o => o.type === "option" && o.props.value === "ungrouped").length)[0];
  select.props.onChange({target:{value:"ungrouped"}}); await app.flush();
  assert.deepEqual(Array.from(child().props.rows, r => r.id), ["one", "two", "three"]);
  const mount = async () => {
    const view = app.mountComponent(child().type, child().props);
    t.after(() => view.dispose());
    await app.flush(); view.render();
    return view;
  };
  const first = await mount();
  assert.deepEqual(reads, []);
  const firstKey = child().props.key;
  occupiedSessionIds = ["current", "one", "three"];
  first.find(n => n.type === "button" && text(n) === "重新核验").props.onClick();
  await app.flush();
  assert.notEqual(child().props.key, firstKey);
  const updated = await mount();
  assert.deepEqual(reads, [["two"]]);
  assert.equal(nodes(updated.tree, n => n.type === "span" && text(n) === "已占用").length, 2);
  assert.match(text(updated.tree), /已确认空白/);
});

test("#91 recheck keeps toolbar and row details stable until a slow result arrives", { timeout: 3500 }, async t => {
  const pending = Promise.withResolvers();
  let requests = 0;
  const app = mountClient({
    sessions: [{ id: "a", blank: true }, { id: "b", blank: true }],
    fetchWorkspaces: async () => ({ ok:true, result: { workspaces: [], canInspectSessions:true, canCleanBlanks:true } }),
    customFetch: async url => {
      if (!url.endsWith("/session-inspect")) return;
      if (++requests === 2) return pending.promise;
      return { json: async () => ({ ok: true, result: {
        items: [{id:"a",title:"Recovered title"}], blanks:[{id:"b",createdAt:123}], skips:[]
      } }) };
    }
  });
  t.after(() => { pending.resolve(); app.dispose(); });
  await app.flush(); await app.click("空白会话");
  const node = app.find(n => n.type?.name === "BlankSessions")[0];
  const view = app.mountComponent(node.type, node.props);
  t.after(() => view.dispose());
  const button = label => view.find(n => n.type === "button" && text(n) === label);
  const details = () => text(view.find(n => n.props?.className === "sm-blankRows"));
  await app.flush(); view.render();
  const original = details();
  assert.match(original, /Recovered title/);
  button("全选").props.onClick(); view.render();
  assert.ok(button("清理所选（2）"));
  button("重新核验").props.onClick(); view.render();
  assert.ok(button("重新核验"), "keep the recheck button mounted");
  assert.equal(button("重新核验").props.disabled, true);
  assert.equal(button("重新核验").props["aria-busy"], true);
  assert.equal(details(), original, "keep row titles, dates and status labels");
  assert.ok(button("全选").props.disabled && button("清理所选（0）").props.disabled);
  assert.ok(view.findAll(n => n.type === "input").every(n => n.props.disabled && !n.props.checked));
  await app.flush(); view.render();
  assert.equal(requests, 2);
  assert.equal(details(), original);
  pending.resolve({ json: async () => ({ ok:true, result:{
    items:[], blanks:[{id:"a",createdAt:123},{id:"b",createdAt:123}], skips:[]
  } }) });
  await app.flush(); view.render();
  assert.equal(button("重新核验").props.disabled, false);
  assert.equal(button("全选").props.disabled, false);
  assert.doesNotMatch(details(), /Recovered title/);
  assert.equal(view.findAll(n => n.props?.className === "sm-blankRow").length, 2);
});

test("#91 blank view replaces ordinary rows, exits batch mode and resets without leaking selection", async t => {
  const app = mountClient({ sessions: [...sessions, { id: "e", blank: true }],
    fetchWorkspaces: async () => ({ ok: true, result: { workspaces: [], canInspectSessions: true } }) });
  t.after(() => app.dispose());
  await app.flush();
  const normal = app.rowIds();
  await app.clickLabel("进入批量管理模式");
  app.control("选择 A").props.onChange({}); await app.flush();
  await app.click("空白会话");
  assert.deepEqual(app.rowIds(), []);
  assert.equal(app.find(n => n.type?.name === "BulkActionBar").length, 0);
  assert.match(text(app.tree), /疑似空白会话 1 条/);
  assert.equal(app.control("进入批量管理模式").props.disabled, true);
  await app.click("空白会话");
  assert.deepEqual(app.rowIds(), normal);
  assert.equal(app.find(n => n.type?.name === "BulkActionBar").length, 0);
  await app.click("空白会话");
  await app.click("全部");
  assert.deepEqual(app.rowIds(), normal);
  await app.click("空白会话");
  app.setSessions(sessions); await app.flush();
  assert.match(text(app.tree), /暂无空白会话/);
  assert.equal(app.find(n => n.type?.name === "BlankSessions").length, 0);
  await app.click("重置筛选");
  assert.deepEqual(app.rowIds(), normal);
});

test("#91 Select all covers every candidate on this page and never initiates cleanup", async t => {
  const rows = Array.from({ length: 21 }, (_, n) => ({ id:"x" + n, blank:true }));
  const app = mountClient({ sessions: rows,
    fetchWorkspaces: async () => ({ ok:true, result:{ workspaces:[], canInspectSessions:true, canCleanBlanks:true } }),
    customFetch: async (url, opts) => {
      if (!url.endsWith("/session-inspect")) return;
      const ids = JSON.parse(opts.body).sessionIds;
      return { json: async () => ({ ok:true, result: {
        items: [{ id:"x1", title:"Recovered" }],
        skips: [{ id:"x2", reason:"content" }],
        blanks: ids.filter(id => !["x1","x2","x20"].includes(id)).map(id=>({ id,createdAt:123 }))
      } }) };
    }
  });
  t.after(() => app.dispose()); await app.flush();
  await app.click("空白会话");
  const node = app.find(n => n.type?.name === "BlankSessions")[0];
  let preview;
  const group = app.mountComponent(node.type, { ...node.props, onPreview: rows => { preview = rows; } });
  t.after(() => group.dispose());
  const button = label => group.find(n => n.type === "button" && text(n) === label);
  const checked = () => nodes(group.tree,n=>n.type==="input" && n.props.checked).map(n=>n.props["aria-label"]);
  const click = label => { const b = button(label); assert.ok(b && !b.props.disabled,label); b.props.onClick(); group.render(); };
  assert.ok(button("全选").props.disabled);
  await app.flush(); group.render();
  assert.equal(nodes(group.tree, n=>n.type==="input").length, 20);
  assert.match(text(group.tree), /Recovered/);
  assert.match(text(group.tree), /有消息、队列/);
  assert.doesNotMatch(text(group.tree), /本页跳过/);
  click("全选");
  assert.equal(checked().length,20);
  assert.ok(checked().some(label=>/ x[12]$/.test(label)));
  assert.equal(preview, undefined);
  click("取消全选");
  assert.equal(checked().length,0);
  click("全选"); click("清理所选（20）");
  assert.deepEqual(Array.from(preview, r=>r.id), rows.slice(0,20).map(r=>r.id));
  click("下一页");
  await app.flush(); group.render();
  assert.equal(checked().length,0);
  assert.ok(!button("全选").props.disabled);
  assert.ok(button("清理所选（0）").props.disabled);
  assert.equal(nodes(group.tree, n=>n.type==="input").length, 1);
  assert.match(text(group.tree), /无法安全读取/);
});

async function warningFixture(t, options = {}) {
  const calls = [];
  const app = mountClient({
    sessions: ["blank","marked","content","unknown"].map(id => ({id, blank:true, createdAt: 10})),
    fetchWorkspaces: async () => ({ok:true, result:{workspaces:[], canInspectSessions:true, canCleanBlanks:true}}),
    customFetch: async (url, opts) => {
      const api = url.split("/").at(-1);
      if (!["session-inspect","blank-preview","blank-cleanup","delete-preview","batch"].includes(api)) return;
      const body = JSON.parse(opts.body);
      calls.push([api,body]);
      if (api === "blank-cleanup") await options.beforeCleanup?.();
      if (options.fail === api) return { json: async () => ({ok:false, error:"scan failed"}) };
      const replies = {
        "session-inspect": {blanks:[{id:"blank"},{id:"marked"}], items:[{id:"content",title:"Old title"}],
          skips:[{id:"unknown",reason:"unavailable"}], skipped:1},
        "blank-preview": {items: body.sessionIds.map(id => id === "blank"
          ? {id,status:"ready", workspaceId:null,createdAt:10} : {id,status:"skipped",reason:"marked"}),previewToken:"guarded"},
        "delete-preview": {subagentCount:1,previewToken:"ordinary"},
        "blank-cleanup": {items:[{id:"blank",status:"skipped",reason:"changed"}]},
        "batch": {items:body.sessionIds.map(sessionId => ({sessionId,status:"success"}))}
      };
      return { json: async () => ({ok:true,result:replies[api]}) };
    }
  });
  t.after(() => app.dispose()); await app.flush();
  await app.click("空白会话");
  const mount = async name => {
    const n = app.find(n=>n.type?.name===name)[0];
    assert.ok(n, name);
    const view = app.mountComponent(n.type,n.props);
    t.after(() => view.dispose());
    await app.flush(); view.render();
    return view;
  };
  const list = await mount("BlankSessions");
  const click = async (view, label) => {
    const b = view.find(n=>n.type==="button" && text(n)===label);
    assert.ok(b && !b.props.disabled,label);
    await b.props.onClick();
    await app.flush(); view.render();
  };
  return { app, calls, mount, list, click };
}

for (const id of ["blank", "content", "unknown"]) {
  test("#91 open " + id + " directly from the blank list without submitting selected rows", async t => {
    const { app, calls, list, click } = await warningFixture(t);
    await click(list, "全选");
    const rows = nodes(list.tree, node => node.props?.className === "sm-blankRow");
    assert.equal(rows.length, 4);
    const buttons = rows.map(row => nodes(row, n => n.type === "button" && text(n) === app.t("row.open"))[0]);
    assert.ok(buttons.every(button => button && !button.props.disabled));
    const open = buttons.find(button => button.props["aria-label"] === app.t("row.open") + ": " + id);
    assert.ok(open);
    open.props.onClick();
    await app.flush();
    assert.deepEqual(app.sessionOpenCalls, [id]);
    assert.equal(nodes(app.footerTree, n => n.type?.name === "SafePanel").length, 0);
    assert.deepEqual(calls.map(([path]) => path), ["session-inspect"]);
  });
}

for (const id of ["blank", "content"]) {
  test("#91 opened candidate " + id + " stays visible across panel remounts and DSH retaining the session", async t => {
    const { app, list, calls } = await warningFixture(t);
    list.find(n => n.props?.["aria-label"] === "打开: " + id).props.onClick();
    await app.flush();
    assert.equal(app.isOpen(), false);
    const entries = [
      { id, blank: true, createdAt: 10, agentAvailable: true },
      { id: "other", blank: true, createdAt: 20 },
      { id: "external", blank: true, createdAt: 30 },
      { id: "normal", blank: false, displayTitle: "Normal" }
    ];
    app.setFetcher(async () => ({ ok:true, result: {
      workspaces: [], occupiedSessionIds: [id, "external"], canInspectSessions:true, canCleanBlanks:true
    } }));
    const reopen = async (rows, current) => {
      app.setSessions(rows, current);
      app.exports.panelStore.set(true);
      await app.flush();
      const safe = nodes(app.footerTree, n => n.type?.name === "SafePanel")[0];
      const panel = new safe.type(safe.props).render();
      const host = app.mountComponent(panel.type, panel.props);
      t.after(() => host.dispose());
      await app.flush(); host.render();
      host.find(n => n.type === "button" && text(n) === "空白会话").props.onClick();
      host.render();
      const child = host.find(n => n.type?.name === "BlankSessions");
      const group = app.mountComponent(child.type, child.props);
      t.after(() => group.dispose());
      await app.flush(); group.render();
      return group;
    };
    const box = group => group.find(n => n.props?.["aria-label"] === "选择空白会话 " + id);
    const current = await reopen(entries, id);
    assert.deepEqual(Array.from(current.props.rows, r => r.id), [id, "other", "external"]);
    assert.match(text(current.tree), /当前/);
    assert.equal(box(current).props.disabled, true);
    current.find(n => n.type === "button" && text(n) === "全选").props.onClick();
    current.render();
    assert.equal(box(current).props.checked, false);
    assert.match(text(current.tree), /清理所选（2）/);
    assert.deepEqual(calls.at(-1)[1].sessionIds, ["other"]);
    const previousCalls = calls.length;
    const single = await reopen([entries[0]], id);
    assert.equal(calls.length, previousCalls);
    assert.ok(box(single).props.disabled);
    assert.ok(single.find(n => n.type === "button" && text(n) === "全选").props.disabled);
    assert.ok(single.find(n => n.type === "button" && text(n) === "清理所选（0）").props.disabled);
    app.exports.panelStore.set(false);
    const switched = await reopen(entries, "normal");
    assert.deepEqual(Array.from(switched.props.rows, r => r.id), [id, "other", "external"]);
    assert.equal(box(switched).props.disabled, false);
    assert.equal(box(switched).props.checked, false);
    assert.ok(calls.every(([endpoint]) => endpoint === "session-inspect"));
    const running = await reopen([{ ...entries[0], running:true }, ...entries.slice(1)], "normal");
    assert.ok(box(running).props.disabled);
    assert.match(text(running.tree), /运行中/);
    const replaced = await reopen([{ ...entries[0], createdAt:11 }, ...entries.slice(1)], "normal");
    assert.equal(replaced.props.rows[0].createdAt,11);
    assert.equal(box(replaced).props.checked,false);
    for (const patch of [{origin:"side"}, {origin:"subagent"}, {parentSessionId:"root"}, {blank:false}]) {
      const changed = await reopen([{ ...entries[0], ...patch }, ...entries.slice(1)], "normal");
      assert.equal(box(changed), undefined);
    }
  });
}

test("#91 mixed preview warns once and routes exactly the confirmed ids through distinct deletion tokens", async t => {
  const {calls,mount,list,click} = await warningFixture(t);
  assert.match(text(list.tree),/Old title/);
  await click(list,"全选");
  await click(list,"清理所选（4）");
  const dialog = await mount("BlankCleanupDialog");
  assert.deepEqual(calls.map(([api])=>api),["session-inspect","blank-preview","delete-preview"]);
  assert.deepEqual(calls.at(-1)[1],{sessionIds:["marked","content","unknown"]});
  assert.match(text(dialog.tree), /3 条.*普通删除/);
  assert.match(text(dialog.tree), /附件/);
  assert.match(text(dialog.tree), /连带删除 1/);
  assert.match(text(dialog.tree), /已置顶或有标记/);
  await click(dialog,"确认删除");
  assert.deepEqual(calls.slice(3),[
    ["blank-cleanup",{sessionIds:["blank"],previewToken:"guarded"}],
    ["batch",{action:"delete",sessionIds:["marked","content","unknown"],previewToken:"ordinary"}]
  ]);
  assert.match(text(dialog.tree),/已删除 3 · 跳过 1 · 失败 0/);
  assert.match(text(dialog.tree),/状态或归属已变化/);
});

test("#91 failed inspection keeps every candidate selectable and explicitly previews a single warned deletion", async t => {
  const {calls,mount,list,click} = await warningFixture(t,{fail:"session-inspect"});
  const boxes = nodes(list.tree,n=>n.type==="input");
  assert.equal(boxes.length,4);
  assert.match(text(list.tree),/无法安全读取/);
  boxes[3].props.onChange({target:{checked:true}}); list.render();
  await click(list,"清理所选（1）");
  const dialog = await mount("BlankCleanupDialog");
  assert.deepEqual(calls.at(-1),["delete-preview",{sessionIds:["unknown"]}]);
  assert.match(text(dialog.tree),/普通删除/);
  await click(dialog,"确认删除");
  assert.deepEqual(calls.at(-1),["batch",{action:"delete",sessionIds:["unknown"],previewToken:"ordinary"}]);
  assert.equal(calls.length,3);
});

test("#91 a failed ordinary preview does not permit a mixed deletion, including its verified portion", async t => {
  const {calls,mount,list,click} = await warningFixture(t,{fail:"delete-preview"});
  await click(list,"全选");
  await click(list,"清理所选（4）");
  const dialog = await mount("BlankCleanupDialog");
  assert.equal(calls.at(-1)[0],"delete-preview");
  assert.equal(nodes(dialog.tree,n=>n.type==="button" && !n.props.disabled && /确认(清理|删除)/.test(text(n))).length,0);
  assert.match(text(dialog.tree), /scan failed/);
  await click(dialog, "取消");
  assert.equal(calls.length,3);
});

test("#91 mixed confirmation preserves the first outcome when ordinary deletion loses its response", async t => {
  const {calls, mount, list, click} = await warningFixture(t,{fail:"batch"});
  await click(list,"全选"); await click(list,"清理所选（4）");
  const dialog = await mount("BlankCleanupDialog");
  await click(dialog,"确认删除");
  assert.match(text(dialog.tree), /未能确认清理结果/);
  assert.match(text(dialog.tree), /状态或归属已变化/);
  assert.match(text(dialog.tree), /结果未知/);
  assert.equal(calls.filter(([path]) => path==="batch").length, 1);
  assert.equal(nodes(dialog.tree,n=>n.type==="button" && text(n)==="确认删除").length,0);
});

test("#91 changing the current candidate during a mixed confirmation blocks the pending ordinary batch", { timeout: 3000 }, async t => {
  let release, started;
  const entered = new Promise(resolve => { started=resolve; });
  const wait = new Promise(resolve => { release=resolve; });
  const {calls, mount, list, click} = await warningFixture(t,{beforeCleanup: () => { started(); return wait; }});
  await click(list,"全选"); await click(list,"清理所选（4）");
  const dialog = await mount("BlankCleanupDialog");
  const task = click(dialog,"确认删除");
  try {
    await Promise.race([entered, task.then(() => assert.fail("confirmation finished too soon"))]);
    dialog.props = { ...dialog.props, eligible:dialog.props.eligible.filter(row => row.id !== "unknown") };
    dialog.render();
  } finally { release(); }
  await task;
  assert.ok(!calls.some(([path]) => path==="batch"));
  assert.match(text(dialog.tree),/跳过 4/);
});

test("#91 hidden list is scoped and opt-in, checked rows require a second preview and confirmation", async t => {
  const workspaces = [{ id: "w", title: "Project", sessionIds: ["a","b"] }];
  const cold = ["a","b","other","current","archived"].map(id => ({ id, blank: true }));
  const seen = [];
  const app = mountClient({ current: "current", workspaces, archivedIds: ["archived"],
    sessions: [...cold, { id:"side",origin:"side",blank:true },{ id:"busy",running:true,blank:true }],
    fetchWorkspaces: async () => ({ ok:true, result:{ workspaces, canInspectSessions:true, canCleanBlanks:true } }),
    customFetch: async (url, opts) => {
      if (!/\/(blank-preview|blank-cleanup|session-inspect)$/.test(url)) return;
      const body = JSON.parse(opts.body);
      seen.push(body);
      const result = url.endsWith("/session-inspect")
        ? { items:[], blanks:body.sessionIds.map(id => ({id,createdAt:100})), skips:[], skipped:0 }
        : url.endsWith("/blank-preview")
          ? { items:[{id:"a",status:"ready",createdAt:100,workspace:"Project",workspaceId:"w"}], previewToken:"confirm" }
          : { items:[{id:"a",status:"success",warnings:[]}] };
      return { json: async () => ({ ok:true,result }) };
    }
  });
  t.after(() => app.dispose()); await app.flush();
  const mount = name => {
    const node = app.find(n => n.type?.name === name)[0];
    assert.ok(node, name);
    const view = app.mountComponent(node.type,node.props);
    t.after(() => view.dispose());
    return view;
  };
  const blankButton = () => app.find(n => n.type === "button" && text(n) === "空白会话")[0];
  assert.equal(blankButton().props.title,app.t("blank.count", { count:5 }));
  const select = app.find(n => n.type==="select" && nodes(n, x=>x.type==="option" && x.props.value==="workspace:w").length)[0];
  select.props.onChange({target:{value:"workspace:w"}}); await app.flush();
  assert.equal(blankButton().props.title,app.t("blank.count", { count:2 }));
  assert.equal(seen.length,0);
  await app.click("检查异常会话");
  const inspect = mount("SessionInspection");
  await app.flush(); inspect.render();
  assert.match(text(inspect.tree), /可恢复 0.*确认空白/);
  inspect.find(n=>n.type==="button" && text(n)==="查看空白会话").props.onClick(); await app.flush();
  assert.equal(blankButton().props["aria-pressed"], true);
  assert.deepEqual(app.rowIds(), []);
  const group = mount("BlankSessions");
  await app.flush(); group.render();
  assert.deepEqual(seen.at(-1).sessionIds,["a","b"]);
  const check = group.find(n=>n.type==="input" && n.props.type==="checkbox");
  assert.equal(check.props.checked,false);
  check.props.onChange({target:{checked:true}}); group.render();
  group.find(n=>n.type==="button" && text(n).includes("清理所选")).props.onClick(); await app.flush();
  const dialog = mount("BlankCleanupDialog");
  await app.flush(); dialog.render();
  assert.deepEqual(seen.at(-1),{sessionIds:["a"]});
  assert.match(text(dialog.tree),/Project/);
  await dialog.find(n=>n.type==="button" && text(n).includes("确认清理")).props.onClick();
  await app.flush(); dialog.render();
  assert.deepEqual(seen.at(-1),{sessionIds:["a"],previewToken:"confirm"});
  assert.match(text(dialog.tree),/已删除 1/);
});
