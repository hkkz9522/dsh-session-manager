import { test } from "node:test";
import assert from "node:assert/strict";
import { mountClient, nodes, text } from "./helpers/client-harness.mjs";

const workspaces = [
  { id:"a", title:"Shared", path:"/main", sessionIds:["s"], defaultEnvironmentId:"ea", directories:["/main"], moveRevision:"1" },
  { id:"b", title:"Shared", path:"/main", sessionIds:[], defaultEnvironmentId:"eb", directories:["/main","/additional"], moveRevision:"2" }
];
const button = (tree, label) => nodes(tree, node => node.type === "button" && text(node) === label)[0];

test("#92 v3 workspace filters leave sessions with only a cwd unassigned", async t => {
  const app=mountClient({workspaces,sessions:[{id:"s",cwd:"/main"},{id:"none",cwd:"/main"}]});
  t.after(()=>app.dispose());
  await app.flush();
  await app.change("工作区","ungrouped");
  assert.deepEqual(app.rowIds(),["none"]);
});

test("#92 the move dialog exposes additional directories and submits the chosen environment revision", async t => {
  const app=mountClient({workspaces});
  t.after(()=>app.dispose());
  await app.flush();
  for(const bulk of [true,false]){
    let submitted;
    const dialog=app.mountComponent(app.exports.MoveDialog,{open:true,workspaces,bulk,currentWorkspaceId:"a",t:app.t,
      onConfirm:(id,rev)=>{submitted=[id,rev];}});
    dialog.find(n=>n.props?.["aria-haspopup"]==="tree").props.onClick();
    dialog.render();
    const options=dialog.findAll(n=>n.props?.role==="treeitem");
    assert.notEqual(text(options[0]),text(options[1]));
    options[1].props.onClick();
    dialog.render();
    assert.match(text(dialog.tree), /\/additional/);
    dialog.find(n=>n.props?.className?.includes("sm-nativeDialogConfirm")).props.onClick();
    assert.deepEqual(submitted,["b","2"]);
    dialog.dispose();
  }
});

test("#92 recovery is opt-in, requires confirmation and keeps unavailable candidates read-only",async t=>{
  const requests=[];
  const app=mountClient({workspaces, sessions:[], fetchWorkspaces:async()=>({ok:true,result:{workspaces,canInspectSessions:true,canRecoverCwd:true}}),
    customFetch:(url,opts)=>{
      if (!url.includes("/cwd-"))return;
      requests.push(url.split("/").at(-1));
      if(url.endsWith("/cwd-inspect"))return {json:async()=>({ok:true,result:{items:[
        {id:"lost",title:"Example",workspace:"Shared",path:"/main",directories:["/main","/additional"],archived:true,previewToken:"once"},
        {id:"blocked",reason:"cwd-repair-unsafe"}
      ]}})};
      assert.deepEqual(JSON.parse(opts.body),{sessionId:"lost",previewToken:"once"});
      return {json:async()=>({ok:true,result:{backupPath:"/private/backup.jsonl"}})};
    }});
  t.after(()=>app.dispose());
  await app.flush();
  await app.click("检查异常会话");
  const outer=app.find(n=>n.type?.name==="SessionInspection")[0];
  const view=app.mountComponent(outer.type,outer.props);
  t.after(()=>view.dispose());
  assert.deepEqual(requests,[]);
  button(view.tree,"检查缺失目录").props.onClick();view.render();
  const inner=view.find(n=>n.type?.name==="CwdRecoveryDialog");
  const recovery=app.mountComponent(inner.type,inner.props);
  t.after(()=>recovery.dispose());
  await app.flush();recovery.render();
  assert.match(text(recovery.tree),/blocked/);
  assert.equal(recovery.findAll(n=>n.type==="button"&&text(n)==="恢复").length,1);
  button(recovery.tree,"恢复").props.onClick();recovery.render();
  assert.match(text(recovery.tree),/\/additional/);
  assert.deepEqual(requests,["cwd-inspect"]);
  button(recovery.tree,"确认恢复").props.onClick();recovery.render();await app.flush();recovery.render();
  assert.deepEqual(requests,["cwd-inspect","cwd-restore"]);
  assert.match(text(recovery.tree),/backup.jsonl/);
  assert.equal(button(recovery.tree,"确认恢复"),undefined);
});
