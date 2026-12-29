/**
 * @dsh-session-manager — Client half.
 *
 * Renders the title-bar action cluster (Archive / Unarchive, Move to
 * workspace, Delete session) and the sidebar-foot Session manager panel
 * (Open / Archive / Unarchive / Move / Migrate preset / Delete per row,
 * plus search, workspace/archive/annotation filters, sorting and toggle-close behaviour).
 * Favorites, review-later flags, tags, notes and priority share a separate metadata store. No build
 * step: DSH loads the file as a Cordis client bundle via its inject
 * declaration in package.json.
 */
window.__ModuleLoader__.load({
  id: "dsh-session-manager",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

    const React = require("react");
    const { useState, useEffect, useMemo, useRef, useSyncExternalStore } = React;
    let P;
    try { P = require("@deepseek-ai/dsh-client-ui-primitives/client"); } catch (_) {}
    if (!P || (typeof P.IconArchiveOutlineRegular !== "function" && typeof P.Tooltip !== "function")) {
      try { P = require("@deepseek-ai/dsh-client-ui-primitives"); } catch (_) {}
    }
    if (typeof window !== "undefined") {
      window.__smReact = React;
      let rdomModule = null;
      try { rdomModule = require("react-dom"); } catch (_) {}
      if (!rdomModule) {
        try { rdomModule = require("react-dom/client"); } catch (_) {}
      }
      if (!rdomModule && typeof window.ReactDOM !== "undefined") {
        rdomModule = window.ReactDOM;
      }
      window.__smReactDOM = (rdomModule && typeof rdomModule.createPortal === "function")
        ? rdomModule
        : (typeof React.createPortal === "function" ? React : null);
      // Tiny imperative portal helper: takes a React element + a host
      // DOM node, creates a React root on the host (lazily), and re-renders
      // the element into it on each call. Used by ConfirmDialog to escape
      // the sidebar overflow:hidden ancestor.
      try {
        const RDOM = require("react-dom/client");
        if (RDOM && typeof RDOM.createRoot === "function") {
          window.__smRenderInto = (tree, host) => {
            if (!tree || !host) return;
            try {
              if (!host.__smRoot) host.__smRoot = RDOM.createRoot(host);
              host.__smRoot.render(tree);
            } catch (_) { /* ignore render failure */ }
          };
        }
      } catch (_) { /* react-dom/client not available */ }
    }
// Monotonically-increasing z-index for popup dialogs so the most-recently
// opened popup always sits on top of any previously opened popup. The
// CSS-defined z-index values (confirm 10000 / migrate 10001 / annotation +
// bulk 10002) are static; without a counter the user can open an
// annotation popup (10002) after a confirm popup (10000) and the older
// confirm stays below. Each dialog component claims a fresh slot from
// this counter on mount, writes it to inline style.zIndex, and never
// recycles within a session, so the most-recently opened popup is
// always the topmost one.
// These values are all resolved INSIDE the #dsh-session-manager-overlay-root
// stacking context (see the layering contract in the stylesheet): the root
// itself sits at 1050, below DSH's 1100 floating tier, so the absolute size of
// the numbers here never competes with DSH's own tooltips and menus.
let dialogZStackCounter = 100000;
function nextDialogZ() { return ++dialogZStackCounter; }
const activeDialogZStack = [];
function registerDialogZ(z) {
  if (typeof z === "number" && z > 0 && !activeDialogZStack.includes(z)) {
    activeDialogZStack.push(z);
  }
}
function unregisterDialogZ(z) {
  if (typeof z === "number" && z > 0) {
    const idx = activeDialogZStack.indexOf(z);
    if (idx !== -1) activeDialogZStack.splice(idx, 1);
  }
}
function isTopmostDialog(z) {
  if (!activeDialogZStack.length) return true;
  const maxZ = Math.max(...activeDialogZStack);
  return typeof z === "number" && z >= maxZ;
}

    // Wrap an anchor in DSH's own Tooltip primitive (falls back to the bare
    // node when the primitive is unavailable).
    //
    // `portal: true` renders the bubble under document.body, which escapes the
    // plugin dialog's own overflow clipping -- but DSH's bubble paints at a
    // hard-coded z-index 1100 and exposes no class hook, so it can only stay
    // visible while every plugin surface stays BELOW 1100. Keep the panel
    // (1020) and the overlay root (1050) inside that gap; see the layering
    // contract in the stylesheet.
    function renderTip(label, node, side = "bottom", portal = true) {
      if (!label || !node) return node;
      if (P && typeof P.Tooltip === "function") {
        return h(P.Tooltip, { label, side, portal, align: "center" }, node);
      }
      return node;
    }

    const NS = "session-manager";
    function resolveApiBase(env) {
      const candidates = [];
      const parseHttpUrl = (raw) => {
        if (typeof raw !== "string" || !raw) return null;
        if (typeof URL === "function") {
          try {
            const parsed = new URL(raw);
            if (parsed.protocol === "http:" || parsed.protocol === "https:") return parsed;
            return null;
          } catch (_) { return null; }
        }
        const m = /^(https?:)\/\/[^/?#]+(\/[^?#]*)?/i.exec(raw);
        if (!m) return null;
        return { protocol: m[1].toLowerCase(), pathname: m[2] || "/" };
      };
      try {
        const scriptSrc = env && "currentScriptSrc" in env
          ? env.currentScriptSrc
          : (typeof document !== "undefined" ? document.currentScript?.src : "");
        const parsed = parseHttpUrl(scriptSrc);
        if (parsed) {
          const m = /^(.*?)\/plugins(?:\/|$)/.exec(parsed.pathname);
          if (m) candidates.push(((m[1] || "") + "/session-manager/api").replace(/\/{2,}/g, "/"));
        }
      } catch (_) {}
      try {
        const baseUri = env && "baseURI" in env
          ? env.baseURI
          : (typeof document !== "undefined" ? document.baseURI : "");
        const parsed = parseHttpUrl(baseUri);
        if (parsed) {
          let resolved = "";
          if (typeof URL === "function") {
            resolved = new URL("session-manager/api", parsed).pathname.replace(/\/+$/, "");
          } else {
            const dir = parsed.pathname.endsWith("/") ? parsed.pathname : parsed.pathname.replace(/[^/]*$/, "");
            resolved = ((dir === "/" ? "" : dir.replace(/\/+$/, "")) + "/session-manager/api").replace(/\/{2,}/g, "/");
          }
          if (resolved) candidates.push(resolved);
        }
      } catch (_) {}
      for (const path of candidates) {
        if (typeof path === "string" && path.startsWith("/")) return path;
      }
      return "/session-manager/api";
    }
    const API = resolveApiBase();

    const zh = {
      "workspace.visibility.hide": "在侧边栏隐藏“{name}”",
      "workspace.visibility.show": "在侧边栏显示“{name}”",
      "workspace.visibility.group": "“{name}”所在分组已隐藏，请先显示分组",
      "workspace.visibility.archived": "“{name}”已归档，请先移出归档",
      "group.hide": "在侧边栏隐藏“{name}”中的所有工作区",
      "group.show": "在侧边栏显示“{name}”中的所有工作区",
      "group.hideAll": "在侧边栏隐藏全部工作区",
      "group.showAll": "在侧边栏显示全部工作区",
      "group.hidden": "侧边栏已隐藏",
      "group.list": "列表",
      "group.view": "分组",
      "group.directories": "目录树",
      "group.create": "新建分组",
      "group.edit": "管理分组",
      "group.editName": "管理分组 {name}",
      "group.save": "保存",
      "group.name": "分组名称",
      "group.search": "搜索工作区、路径或分组",
      "group.pick": "选择工作区（可选）",
      "group.change": "设置分组",
      "group.changeOne": "设置 {name} 的分组",
      "group.members": "已选 {count} 个工作区",
      "group.remove": "移出分组",
      "group.dissolve": "解散分组",
      "group.confirm": "解散“{name}”后，{count} 个工作区将回到未分组。所有会话和目录都会保留。",
      "group.manual": "手动排序",
      "group.up": "上移",
      "group.down": "下移",
      "group.orderHelp": "选择手动排序并清除筛选后可调整顺序。",
      "group.unassigned": "未分组工作区",
      "group.noWorkspace": "无所属工作区",
      "group.empty": "分组内还没有工作区",
      "group.failed": "分组不可用，已显示工作区列表。",
      "group.conflict": "分组或工作区已变化，已请求刷新。请重新选择。",
      "group.noResponse": "暂时无法确认保存结果，请刷新后重试。",
      "scan.summary": "有 {count} 项会话信息无法安全核对。未删除任何文件。",
      "scan.details": "查看错误详情",
      "blank.count": "疑似空白会话 {count} 条",
      "blank.view": "查看空白会话",
      "blank.verified": "已确认空白",
      "blank.page": "第 {page} / {pages} 页",
      "blank.prev": "上一页",
      "blank.next": "下一页",
      "blank.select": "选择空白会话 {id}",
      "blank.clean": "清理所选（{count}）",
      "blank.preview": "清理空白会话",
      "blank.warning": "将永久删除以下 {count} 条空白会话，无法撤销。确认前请核对工作区和创建时间。",
      "blank.confirm": "确认清理",
      "blank.verifying": "正在核验日志…",
      "blank.removing": "正在重新核验并清理…",
      "blank.result": "已删除 {ok} · 跳过 {skip} · 失败 {fail}",
      "blank.unknown": "未能确认清理结果，请刷新列表后重新检查。",
      "blank.success": "已删除",
      "blank.warningAfter": "已删除，部分清理或同步未完成",
      "blank.skipped": "跳过",
      "blank.expired": "预览已过期，请重新核验。",
      "blank.busy": "正在使用或被占用",
      "blank.content": "有消息、队列或其他记录",
      "blank.changed": "状态或归属已变化",
      "blank.unsupported": "不符合检查条件",
      "blank.archived": "会话或工作区已归档",
      "blank.marked": "已置顶或有标记",
      "blank.extra": "目录中有其他文件",
      "blank.child": "有关联会话",
      "blank.untitled": "没有可恢复的标题",
      "blank.unavailable": "文件过大或无法安全读取",
      "blank.remove": "删除失败",
      "blank.lock": "释放锁失败",
      "blank.folder": "目录未清空",
      "blank.workspace": "工作区登记清理失败",
      "blank.recheck": "重新核验",
      "blank.filter": "空白会话",
      "blank.empty": "暂无空白会话",
      "blank.selectAll": "全选",
      "blank.deselectAll": "取消全选",
      "blank.selectPage": "选择或取消选择本页除当前和运行中会话外的全部候选",
      "blank.occupied": "已占用",
      "blank.occupiedHint": "DSH 仍持有此会话，暂时无法核验内容。清理时将按普通删除处理。",
      "blank.currentHint": "切换到其他会话后可以选择此项",
      "blank.caution": "未确认空白，删除可能移除对话、标记和附件。",
      "blank.deleteWarning": "将永久删除 {total} 条会话，其中 {count} 条将按普通删除处理，可能包含消息、排队输入、标记或附件。会话目录内的文件将一并删除，无法撤销。",
      "blank.cascade": "还将连带删除 {count} 条子智能体或侧边会话。",
      "blank.uncertain": "结果未知",
      "inspect.title": "检查异常会话",
      "move.envSource": "当前工作区",
      "move.envTarget": "目标主目录",
      "move.envExtra": "附加目录",
      "move.envWarning": "移动会切换会话的工作目录和环境。目标环境的附加目录可能允许写入。",
      "move.envMissing": "目标主目录不可用，请刷新后重试。",
      "cwd.check": "检查缺失目录",
      "cwd.title": "恢复会话工作目录",
      "cwd.info": "仅检查缺少工作目录的会话。请先核对工作区和目录，恢复前会备份原始日志。",
      "cwd.none": "没有发现缺少工作目录的会话。",
      "cwd.restore": "恢复",
      "cwd.confirm": "确认恢复",
      "cwd.busy": "正在备份并恢复，请稍候…",
      "cwd.blocked": "暂不能恢复，请检查工作区归属、目录、会话占用和日志。",
      "cwd.success": "已恢复。原日志备份保存在 {path}",
      "cwd.timeout": "无法确认恢复结果，请刷新后重新检查。",
      "cwd.archived": "已归档，恢复后保留归档状态",
      "cwd.review": "请确认这条会话应属于下方工作区。当前主目录可能与移动时不同。",
      "inspect.info": "只读检查未命名或标为空白的会话。点击结果可打开会话，由 DSH 在后续保存时更新缓存。",
      "inspect.progress": "正在检查 {done} / {total}…",
      "inspect.summary": "已处理 {done} / {total} · 可恢复 {count} / 确认空白 {blank} / 跳过 {skip}",
      "inspect.skipped": "查看跳过原因（{count}）",
      "inspect.more": "继续检查",
      "inspect.error": "检查失败或超时，请重试。",
      "inspect.untitled": "无标题的非空会话",
      "inspect.archived": "请先移出归档再打开",
      "inspect.none": "未发现可恢复的标题或误标为空白的会话。",
      "marks.filter.favorite": "收藏",
      "marks.filter.favorite.aria": "收藏筛选",
      "marks.filter.review": "待回看",
      "marks.filter.review.aria": "待回看筛选",
      "marks.filter.tags": "按标签筛选",
      "marks.filter.priority": "按优先级筛选",
      "marks.favorite.add": "收藏会话",
      "marks.favorite.remove": "取消收藏",
      "marks.review.add": "标记待回看",
      "marks.review.remove": "取消待回看",
      "marks.edit": "标签/备注",
      "marks.header.edit": "标签/备注",
      "marks.edit.aria": "编辑标签、备注和优先级",
      "marks.title": "会话标记",
      "marks.desc": "「{title}」：编辑标记与备注",
      "marks.favorite": "收藏",
      "marks.review": "待回看",
      "marks.tags": "标签",
      "marks.tags.existing": "已有标签",
      "marks.tags.placeholder": "用逗号分隔，最多 20 个标签，每个 32 字符（重复自动合并）。例如：排障，方案",
      "marks.tags.help": "最多 20 个标签，每个 32 字符；重复标签会自动合并",
      "marks.note": "备注",
      "marks.note.placeholder": "例如：等待 Windows 环境验证；下次继续检查回滚逻辑（最多 2000 字符）",
      "marks.privacy": "仅用于会话整理，不写入聊天记录，也不会自动发送给模型。",
      "marks.priority": "优先级",
      "marks.priority.all": "全部优先级",
      "marks.priority.1": "1 · 最高",
      "marks.priority.2": "2 · 高",
      "marks.priority.3": "3 · 普通",
      "marks.priority.4": "4 · 低",
      "marks.priority.5": "5 · 最低",
      "marks.priority.help": "1 最高，5 最低，默认 3（普通）",
      "marks.tags.all": "全部标签",
      "marks.tags.none": "无标签",
      "marks.tags.missing": "{tag}（无匹配）",
      "marks.save": "保存标记",
      "marks.saving": "保存中…",
      "marks.cancel": "取消",
      "marks.loading": "正在加载会话标记…",
      "marks.error": "会话标记加载失败：{message}",
      "marks.retry": "重试标记加载",
      "marks.conflict": "标记已在其他窗口更新。当前输入仍保留；请载入最新内容后再编辑。",
      "marks.reload": "载入最新内容",
      "marks.discard": "放弃当前未保存的标记修改？",
      "marks.note.exists": "有备注",
      "marks.sort": "优先级（1 → 5）",
"marks.note.exists": "有备注",
      "marks.import.copy": "复制 Prompt",
      "marks.import.copy.copied": "已复制，请粘贴到当前对话生成结果",
      "marks.import.copy.failed": "复制失败：{message}",
      "marks.import.paste": "导入",
      "marks.import.paste.label": "AI 返回结果",
      "marks.import.paste.help": "把模型返回的 JSON 粘贴到下方输入框，再点击“导入”",
      "marks.import.paste.aria": "AI 返回的 JSON",
      "marks.import.paste.placeholder": "支持 json 代码块或纯 JSON，例如: { \"tags\": [\"标签1\", \"标签2\"], \"note\": \"会话备注\" }",
      "marks.import.paste.clear": "清空输入框",
      "marks.import.empty": "请先把 AI 返回的 JSON 粘贴到上方输入框",
      "marks.import.unknown": "未知字段",
      "marks.import.discard": "导入将覆盖当前未保存的修改，是否继续？",
      "marks.import.failure": "导入失败：{message}",
      "marks.import.warnings": "已导入，但有以下调整：",
      "marks.import.success": "已从剪贴板导入 AI 结果",
      "marks.tags.clear": "清空标签",
      "marks.note.clear": "清空备注",
      "header.aria": "会话操作",
      "header.more": "更多操作",
      "menu.open": "打开",
      "menu.archive": "归档会话",
      "menu.unarchive": "移出归档",
      "menu.delete": "删除会话…",
      "menu.move": "移动到工作区…",
      "menu.manage": "打开会话管理…",
      "footer.aria": "会话与工作区",
      "footer.archived": "查看已归档会话",
      "footer.manageTip": "管理会话与工作区",
      "footer.archivedTip": "查看所有工作区的已归档会话",
      "row.restoreOpen": "恢复并打开",
      "settings.sidebarMarks": "侧边栏：会话标记",
      "settings.sidebarMarks.hint": "显示收藏、待回看和非默认优先级",
      "settings.archiveShortcut": "侧边栏入口：已归档快捷入口",
      "settings.archiveShortcut.hint": "在侧边栏底部一键查看已归档会话",
      "footer.label": "会话与工作区",
      "panel.title": "会话管理",
      "panel.github.title": "欢迎Star和提交Issue",
      "panel.update.title": "检查更新",
      "panel.update.badge": "有新版本可用",
      "panel.settings.title": "插件设置",
      "update.title": "检查更新",
      "update.done.title": "升级成功",
      "update.newVersion": "发现新版本",
      "update.currentVersion": "当前版本",
      "update.runningVersion": "当前运行版本",
      "update.installedVersion": "已安装版本",
      "update.latestVersion": "最新版本",
      "update.isLatest": "当前已是最新版本",
      "update.checking": "正在检查更新…",
      "update.installing": "正在通过插件管理器安装新版本…",
      "update.btn.check": "检查更新",
      "update.btn.update": "更新到 v{version}",
      "update.btn.updating": "更新中…",
      "update.btn.later": "稍后",
      "update.btn.done": "好的",
      "update.btn.close": "关闭",
      "update.btn.retry": "重试",
      "update.done.restart": "升级成功！已安装 v{to}（当前运行 v{from}）。请重启 DSH 使新版本生效。",
      "update.done.refresh": "升级成功！已安装 v{to}。请刷新界面使新版本生效。",
      "update.done.applied": "升级成功！新版本已立即生效。",
      "update.rolledBack.title": "已安全回滚",
      "update.rolledBack": "升级未成功，已安全回滚至旧版本 v{version}。",
      "update.rolledBack.reason": "原因：{reason}",
      "update.source.linked": "开发模式（本地链接），请手动修改或拉取代码。",
      "update.source.github": "通过 Git/GitHub 安装，请通过 DSH 插件市场或 git 更新。",
      "update.source.installation": "系统内置插件，无法独立更新。",
      "update.source.unknown": "无法确认插件安装来源，为保证安全已禁止自动更新。",
      "update.hmrUnsupported": "当前处于 HMR 开发环境，无法在运行中直接自我更新。请使用 DSH 插件市场或命令行执行更新。",
      "update.error": "更新遇到问题",
      "update.autoCheck": "自动检查更新",
      "settings.registry": "安装源",
      "settings.registry.npm": "npm 官方源 (npmjs.org)",
      "settings.registry.china": "国内镜像源 (npmmirror.com)",
      "settings.registry.local": "本地测试源 (127.0.0.1:4873)",
      "settings.title": "会话管理",
      "settings.pluginName": "dsh-session-manager",
      "settings.versionSection": "插件版本",
      "settings.prefSection": "偏好设置",
      "settings.dialogOpacity": "弹窗透明度",
      "settings.dialogOpacity.hint": "仅调整插件弹窗的背景透明度",
      "settings.dialogOpacity.value": "{value}%",
      "settings.dialogOpacity.reset": "恢复默认",
      "settings.footerIconOnly": "侧边栏入口：仅图标",
      "settings.footerIconOnly.hint": "展开侧边栏时仅显示图标，节省底部空间",
      "settings.projectSection": "项目",
      "settings.github": "GitHub 仓库",
      "settings.star": "感谢Star",
      "settings.star.tip": "Star on GitHub",
      "settings.feedback": "欢迎反馈",
      "settings.feedback.tip": "GitHub Issues",
      "panel.search": "搜索标题、ID、标签或备注",
      "panel.workspace": "工作区",
      "panel.workspace.all": "全部工作区",
      "panel.workspace.ungrouped": "未分组",
      "panel.workspace.loading": "正在加载工作区…",
      "panel.workspace.error": "工作区加载失败：{message}",
      "panel.workspace.retry": "重试",
      "panel.sort": "排序",
      "panel.sort.unavailable": "当前 DSH 未提供创建时间，暂按原顺序显示",
      "panel.sort.updated-desc": "最近更新",
      "panel.sort.updated-asc": "最早更新",
      "panel.sort.created-desc": "最新创建",
      "panel.sort.created-asc": "最早创建",
      "panel.sort.name-asc": "名称升序",
      "panel.sort.name-desc": "名称降序",
      "panel.count": "显示 {shown} / {total} 个会话",
      "panel.reset": "重置筛选",
      "panel.empty.filtered": "没有匹配的会话，请调整搜索或筛选条件",
      "panel.filter.all": "全部",
      "panel.filter.active": "未归档",
      "panel.filter.archived": "已归档",
      "panel.runFilter.label": "运行状态",
      "panel.runFilter.all": "不限",
      "panel.runFilter.running": "运行中",
      "panel.runFilter.idle": "未运行",
      "panel.runFilter.hint": "运行状态为{current}，点击切换为{next}",
      "panel.empty": "暂无会话",
      "panel.empty.archived": "归档为空",
      "panel.archived": "已归档",
      "panel.workspaceArchived": "工作区已归档",
      "notice.workspaceReAdded": "工作区已恢复显示，但旧会话继续归档",
      "error.workspaceArchived": "所属工作区已归档，无法取消归档该会话。请先在工作区管理中恢复工作区。",
      "panel.running": "运行中",
      "panel.current": "当前",
      "panel.session.new": "新建会话",
      "panel.close": "关闭",
      "row.open": "打开",
      "row.archive": "归档",
      "row.unarchive": "移出归档",
      "row.move": "移动至工作区",
      "row.delete": "删除会话",
      "row.migrate": "迁移预设",
      "migrate.header": "切换预设",
      "migrate.running": "会话正在运行，请先停止任务或等待本轮结束",
      "migrate.title": "迁移 Agent 预设",
      "migrate.desc": "「{title}」：迁移至目标预设",
      "migrate.current": "当前预设",
      "migrate.target": "选择预设",
      "migrate.scanFailed": "无法读取预设，请关闭窗口后重试。",
      "migrate.loadingPresets": "正在读取预设…",
      "migrate.noPresets": "没有可用的目标预设",
      "migrate.same": "请选择与当前预设不同的目标预设",
      "migrate.confirm": "确认迁移",
      "migrate.completed": "Agent 预设已迁移为 {preset}",
      "migrate.hint": "切换后下一轮对话生效；已有历史上下文会保留，部分插件状态需重启 DSH 才完全生效。",
      "migrate.restartRequired": "预设已写入会话记录，但当前运行中的会话无法原地重组合，请重启 DSH 后生效。",
      "confirm.delete.title": "删除会话",
      "confirm.delete.desc": "「{title}」：删除，不可恢复",
      "confirm.delete.running": "该会话正在运行，删除将立即中断它。",
      "confirm.delete.subagents": "将连带删除 {count} 个关联的子智能体会话。",
      "confirm.delete.previewLoading": "正在检查关联的子智能体会话…",
      "confirm.delete.noSubagents": "未发现关联的子智能体会话。",
      "confirm.delete.failedDetails": "检查失败，查看详情",
      "confirm.delete.issueDetails": "{count} 项异常，查看详情",
      "confirm.delete.timeoutDetails": "检查超时，查看详情",
      "confirm.delete.previewError": "检查关联子智能体会话失败，无法确认删除安全，请稍后重试。",
      "confirm.delete.previewTimeout": "检查关联子智能体会话超时，请点击重试或稍后再试。",
      "confirm.delete.previewRetry": "重试检查",
      "confirm.delete.confirm": "确认删除",
      "confirm.move.title": "移动会话到工作区",
      "confirm.move.desc": "「{title}」：移动至目标工作区",
      "confirm.move.running": "该会话正在运行，移动会中断并关闭它；之后可在目标工作区重新打开继续。",
      "confirm.move.empty": "没有可移动到的其他工作区。",
      "confirm.move.select": "选择工作区",
      "confirm.move.current": "当前工作区：{name}",
      "confirm.move.same": "请选择与当前工作区不同的目标工作区",
      "confirm.move.confirm": "确认移动",
      "move.restartRequired": "会话已成功移动至目标工作区，但当前工作目录需要在重启 DSH 后生效。",
      "confirm.cancel": "取消",
      "busy.processing": "处理中…",
      "error.operation": "操作失败：{message}",
      "workspace.default": "默认工作区",
      "workspace.sessions": "{count} 个会话",
      "panel.tab.sessions": "会话管理",
      "panel.tab.workspaces": "工作区管理",
      "workspace.search": "搜索工作区名称或路径",
      "workspace.filter.all": "全部",
      "workspace.filter.active": "未归档",
      "workspace.filter.archived": "已归档",
      "workspace.sort.updated-desc": "最近更新",
      "workspace.sort.updated-asc": "最早更新",
      "workspace.sort.name-asc": "名称升序",
      "workspace.sort.name-desc": "名称降序",
      "workspace.bulk.archive": "归档",
      "workspace.bulk.unarchive": "取消归档",
      "workspace.count": "显示 {shown} / {total} 个工作区",
      "workspace.reset": "重置筛选",
      "workspace.empty.filtered": "没有匹配的工作区，请调整搜索或筛选条件",
      "workspace.empty": "暂无工作区",
      "workspace.badge.archived": "已归档",
      "workspace.lastUpdated": "最近更新：{time}",
      "workspace.archive.confirm.title": "归档工作区",
      "workspace.archive.confirm.desc": "确认归档工作区「{name}」？此操作将同时归档该工作区下的 {count} 个未归档会话并在原生侧边栏隐藏该工作区。",
      "workspace.archive.unknown": "无法读取会话归档状态，请刷新工作区后重试。",
      "workspace.archive.running": "工作区「{workspace}」中的会话「{session}」正在运行，结束后可归档。",
      "workspace.restore.pending": "以下会话恢复失败，请重试：{ids}",
      "workspace.save.failed": "工作区归档记录未保存到宿主。请在工作区管理中重试保存。{message}",
      "workspace.save.retry": "重试保存",
      "workspace.restore.retry": "重试恢复",
      "workspace.archive.failed": "归档工作区失败：{message}",
      "workspace.unarchive.failed": "恢复工作区失败：{message}",
      "panel.search.clear": "清空搜索",
      "panel.status.pending": "待确认",
      "panel.status.failed": "出错",
      "panel.status.unread": "有新回复",
      "bulk.title": "批量管理",
      "bulk.selectedFiltered": "已选 {selected} / {filtered} 项",
      "bulk.selectAllFiltered": "全选筛选",
      "bulk.clear": "清空选择",
      "bulk.archive": "归档",
      "bulk.undo": "取消",
      "bulk.reset": "清除",
      "bulk.clearPriority": "清除优先级",
      "bulk.shortArchive": "归档",
      "bulk.shortFavorite": "收藏",
      "bulk.shortReview": "待回看",
      "bulk.shortPriority": "优先级",
      "bulk.model": "更换模型",
      "bulk.model.target": "选择目标模型",
      "bulk.model.loading": "正在加载模型…",
      "bulk.model.empty": "暂无可用模型，请检查 DSH 模型设置。",
      "bulk.model.error": "模型目录不可用，请检查 DSH 版本和连接后重试。",
      "bulk.model.partial": "部分服务商的模型未能加载。",
      "bulk.model.hint": "仅更改所选会话，下次请求生效。后续请求可能会将已有上下文发送给所选服务商。",
      "bulk.model.effort": "思考等级",
      "bulk.model.effortUnavailable": "目标模型不支持所选思考等级，请重新选择",
      "bulk.model.restart": "插件已更新，部分功能尚未生效，请重启 DSH 后重试。",
      "bulk.model.confirm": "确认更换",
      "bulk.model.skip": "会话状态不支持更换模型",
      "bulk.model.unavailable": "目标模型不可用，请重新选择",
      "bulk.model.unsupported": "当前 DSH 版本或存储格式不支持安全更换模型",
      "bulk.model.busy": "会话正在运行、等待输入或有待处理任务",
      "bulk.model.unchanged": "模型和思考等级未变化",
      "bulk.model.changed": "会话已变化或被其他操作占用，请刷新后重试",
      "bulk.model.timeout": "操作超时，请核对当前模型后再重试",
      "bulk.model.stopped": "前一项超时，未执行后续操作",
      "bulk.model.failed": "无法验证会话或写入结果，请刷新核对后重试",
      "bulk.model.cache": "模型已更换，缓存刷新失败，请重启 DSH 后核对",
      "bulk.unarchive": "取消归档",
      "bulk.delete": "删除会话",
      "bulk.move": "移动至工作区",
      "bulk.moveBtn": "移动至工作区",
      "bulk.presetMigrate": "迁移预设",
      "bulk.favorite": "收藏",
      "bulk.unfavorite": "取消收藏",
      "bulk.review": "待回看",
      "bulk.unreview": "取消待回看",
      "bulk.tagsAdd": "添加标签",
      "bulk.tagsRemove": "清空标签",
      "bulk.priority": "设置优先级",
      "bulk.tags.placeholder": "用逗号分隔，例如：排障, 方案",
      "bulk.priority.aria": "选择优先级",
      "bulk.workspace.aria": "选择目标工作区",
      "bulk.preset.aria": "选择目标 preset",
      "bulk.dialog.title": "批量操作：{action}",
      "bulk.dialog.summary": "「{count}条会话」：{action}",
      "bulk.dialog.warning.delete": "删除操作不可撤销，请确认后再继续。",
      "bulk.delete.actionText": "删除，不可恢复",
      "bulk.move.actionText": "移动至目标工作区",
      "bulk.presetMigrate.actionText": "迁移至目标预设",
      "bulk.priority.actionText": "设置优先级",
      "bulk.tagsAdd.actionText": "添加标签",
      "bulk.tagsRemove.actionText": "移除全部标签",
      "bulk.archive.actionText": "归档",
      "bulk.unarchive.actionText": "取消归档",
      "bulk.favorite.actionText": "添加星标",
      "bulk.unfavorite.actionText": "取消星标",
      "bulk.review.actionText": "设为待回看",
      "bulk.unreview.actionText": "取消待回看",
      "bulk.confirm.archive": "确认归档",
      "bulk.confirm.unarchive": "确认还原",
      "bulk.confirm.favorite": "确认收藏",
      "bulk.confirm.unfavorite": "确认移除",
      "bulk.confirm.review": "确认标记",
      "bulk.confirm.unreview": "确认清除",
      "bulk.confirm.tagsAdd": "确认添加",
      "bulk.confirm.tagsRemove": "确认清空",
      "bulk.confirm.priority": "确认设置",
      "bulk.confirm.move": "确认移动",
      "bulk.confirm.presetMigrate": "确认迁移",
      "bulk.confirm.delete": "确认删除",
      "bulk.dialog.execute": "执行",
      "bulk.dialog.cancel": "取消",
      "bulk.progress.title": "正在执行：{action}",
      "bulk.progress.current": "处理 {done} / {total}",
      "bulk.progress.host": "宿主正在处理 {total} 个会话…",
      "bulk.progress.cancel": "停止后续操作",
      "bulk.progress.completed": "已完成 {done} / {total}",
      "bulk.result.title": "批量操作完成：{action}",
      "bulk.result.successGroup": "成功 ({count})",
      "bulk.result.failedGroup": "失败 ({count})",
      "bulk.result.skippedGroup": "跳过 ({count})",
      "bulk.result.retry": "重试失败项",
      "bulk.result.close": "关闭",
      "bulk.error.tooMany": "批量操作最多支持 200 项，请缩小筛选范围后重试",
      "bulk.checkbox.aria": "选择 {title}",
      "bulk.heading": "批量操作",
      "panel.selectMode": "批量处理",
      "panel.selectMode.exit": "退出批量处理",
      "panel.selectMode.aria": "进入批量管理模式",
      "panel.selectMode.active.aria": "退出批量管理模式",
    };
    const en = {
      "workspace.visibility.hide": "Hide “{name}” from the sidebar",
      "workspace.visibility.show": "Show “{name}” in the sidebar",
      "workspace.visibility.group": "Show the group before changing visibility for “{name}”.",
      "workspace.visibility.archived": "Unarchive “{name}” before changing its visibility.",
      "group.hide": "Hide all workspaces in “{name}” from the sidebar",
      "group.show": "Show all workspaces in “{name}” in the sidebar",
      "group.hideAll": "Hide all from sidebar",
      "group.showAll": "Show all in sidebar",
      "group.hidden": "Hidden in sidebar",
      "group.list": "List",
      "group.view": "Groups",
      "group.directories": "Folders",
      "group.create": "New group",
      "group.edit": "Manage group",
      "group.editName": "Manage group {name}",
      "group.save": "Save",
      "group.name": "Group name",
      "group.search": "Search workspaces, paths or groups",
      "group.pick": "Choose workspaces (optional)",
      "group.change": "Set group",
      "group.changeOne": "Set group for {name}",
      "group.members": "{count} workspaces selected",
      "group.remove": "Remove from group",
      "group.dissolve": "Dissolve group",
      "group.confirm": "Dissolve “{name}” and ungroup its {count} workspaces? All sessions and folders will be kept.",
      "group.manual": "Manual order",
      "group.up": "Move up",
      "group.down": "Move down",
      "group.orderHelp": "Select manual order and clear filters to reorder.",
      "group.unassigned": "Ungrouped workspaces",
      "group.noWorkspace": "No workspace",
      "group.empty": "No workspaces in this group",
      "group.failed": "Groups unavailable. Showing the workspace list.",
      "group.conflict": "Groups or workspaces changed. Refreshing the list. Select again.",
      "group.noResponse": "Could not confirm the save. Refresh and try again.",
      "scan.summary": "Could not verify {count} session records. No files were deleted.",
      "scan.details": "Show error details",
      "blank.count": "Possibly blank sessions: {count}",
      "blank.view": "View blank sessions",
      "blank.verified": "Verified blank",
      "blank.page": "Page {page} of {pages}",
      "blank.prev": "Previous",
      "blank.next": "Next",
      "blank.select": "Select blank session {id}",
      "blank.clean": "Clean up selected ({count})",
      "blank.preview": "Clean up blank sessions",
      "blank.warning": "Permanently delete {count} blank sessions? Check the workspaces and creation times. This cannot be undone.",
      "blank.confirm": "Confirm cleanup",
      "blank.verifying": "Checking logs…",
      "blank.removing": "Rechecking and deleting…",
      "blank.result": "Deleted {ok} · Skipped {skip} · Failed {fail}",
      "blank.unknown": "Cleanup result unavailable. Refresh and check again.",
      "blank.success": "Deleted",
      "blank.warningAfter": "Deleted with cleanup or sync warnings",
      "blank.skipped": "Skipped",
      "blank.expired": "Preview expired. Check again.",
      "blank.busy": "In use or locked",
      "blank.content": "Messages, queued input or other activity",
      "blank.changed": "Session or workspace changed",
      "blank.unsupported": "Not eligible",
      "blank.archived": "Archived session or workspace",
      "blank.marked": "Pinned or annotated",
      "blank.extra": "Additional files in the directory",
      "blank.child": "Has child sessions",
      "blank.untitled": "No title to recover",
      "blank.unavailable": "Too large or could not be read safely",
      "blank.remove": "Deletion failed",
      "blank.lock": "Lock release failed",
      "blank.folder": "Directory retained",
      "blank.workspace": "Workspace entry could not be removed",
      "blank.recheck": "Check again",
      "blank.filter": "Blank sessions",
      "blank.empty": "No blank sessions",
      "blank.selectAll": "Select all",
      "blank.deselectAll": "Deselect all",
      "blank.selectPage": "Select or deselect all candidates except current and running sessions",
      "blank.occupied": "In use",
      "blank.occupiedHint": "DSH still holds this session. Its contents cannot be verified. Cleanup will use regular deletion.",
      "blank.currentHint": "Switch to another session to select this one",
      "blank.caution": "Not verified blank. Deleting may remove messages, annotations and attachments.",
      "blank.deleteWarning": "Permanently delete {total} sessions? {count} will use regular deletion and may contain messages, queued input, annotations or attachments. Files in their session directories will also be deleted. This cannot be undone.",
      "blank.cascade": "This will also delete {count} subagent or side sessions.",
      "blank.uncertain": "Outcome unknown",
      "inspect.title": "Check session titles",
      "move.envSource": "Current workspace",
      "move.envTarget": "Destination folder",
      "move.envExtra": "Additional folders",
      "move.envWarning": "Moving changes the working directory and environment. Additional folders may allow writes.",
      "move.envMissing": "Destination folder unavailable. Refresh and try again.",
      "cwd.check": "Check missing folders",
      "cwd.title": "Restore working directories",
      "cwd.info": "Check sessions with a missing working directory. Verify the workspace and folders before restoring. The original log will be backed up.",
      "cwd.none": "No sessions with missing working directories found.",
      "cwd.restore": "Restore",
      "cwd.confirm": "Confirm restore",
      "cwd.busy": "Backing up and restoring…",
      "cwd.blocked": "Cannot restore. Check membership, directories, open sessions and the log.",
      "cwd.success": "Restored. The original log was saved to {path}",
      "cwd.timeout": "Could not confirm the result. Refresh and check again.",
      "cwd.archived": "Archived. Restoring keeps it archived.",
      "cwd.review": "Confirm that the workspace below is correct. Its main folder may have changed since the move.",
      "inspect.info": "Check untitled or blank sessions without editing them. Open a result to let DSH refresh its cache on a later save.",
      "inspect.progress": "Checking {done} of {total}…",
      "inspect.summary": "Checked {done} of {total} · Recoverable {count} / Blank {blank} / Skipped {skip}",
      "inspect.skipped": "Why {count} were skipped",
      "inspect.more": "Check more",
      "inspect.error": "Check failed or timed out. Try again.",
      "inspect.untitled": "Session with content but no title",
      "inspect.archived": "Unarchive before opening",
      "inspect.none": "No recoverable titles or incorrectly blank sessions found.",
      "marks.filter.favorite": "Favorites",
      "marks.filter.favorite.aria": "Favorites filter",
      "marks.filter.review": "Review later",
      "marks.filter.review.aria": "Review later filter",
      "marks.filter.tags": "Filter by tag",
      "marks.filter.priority": "Filter by priority",
      "marks.favorite.add": "Favorite session",
      "marks.favorite.remove": "Remove favorite",
      "marks.review.add": "Mark for review",
      "marks.review.remove": "Clear review flag",
      "marks.edit": "Tags/Notes",
      "marks.header.edit": "Tags/Notes",
      "marks.edit.aria": "Edit tags, notes and priority",
      "marks.title": "Session annotations",
      "marks.desc": "\"{title}\": Edit tags and notes",
      "marks.favorite": "Favorite",
      "marks.review": "Review later",
      "marks.tags": "Tags",
      "marks.tags.existing": "Existing tags",
      "marks.tags.placeholder": "Separate with commas. Up to 20 tags, 32 chars each (duplicates merged). e.g. bug, design",
      "marks.tags.help": "Up to 20 tags, 32 characters each; duplicates are merged",
      "marks.note": "Note",
      "marks.note.placeholder": "For example: awaiting Windows verification; check rollback next (up to 2000 characters)",
      "marks.privacy": "For organization only. Not written into chat history or automatically sent to the model.",
      "marks.priority": "Priority",
      "marks.priority.all": "All priorities",
      "marks.priority.1": "1 · Highest",
      "marks.priority.2": "2 · High",
      "marks.priority.3": "3 · Normal",
      "marks.priority.4": "4 · Low",
      "marks.priority.5": "5 · Lowest",
      "marks.priority.help": "1 is highest, 5 is lowest. Default is 3 (Normal).",
      "marks.tags.all": "All tags",
      "marks.tags.none": "No tags",
      "marks.tags.missing": "{tag} (no matches)",
      "marks.save": "Save annotations",
      "marks.saving": "Saving…",
      "marks.cancel": "Cancel",
      "marks.loading": "Loading session annotations…",
      "marks.error": "Could not load annotations: {message}",
      "marks.retry": "Retry annotations",
      "marks.conflict": "Another window changed these annotations. Your draft is preserved; load the latest version before editing again.",
      "marks.reload": "Load latest",
      "marks.discard": "Discard unsaved annotation changes?",
      "marks.note.exists": "Has note",
      "marks.sort": "Priority (1 → 5)",
      "marks.import.copy": "Copy Prompt",
      "marks.import.copy.copied": "Copied. Paste it into the current conversation to generate the result.",
      "marks.import.copy.failed": "Copy failed: {message}",
      "marks.import.paste": "Import",
      "marks.import.paste.label": "AI response",
      "marks.import.paste.help": "Paste the JSON returned by the model into the box below, then click Import.",
      "marks.import.paste.aria": "JSON returned by the model",
      "marks.import.paste.placeholder": "Supports json code fences or plain JSON, e.g. { \"tags\": [\"tag1\", \"tag2\"], \"note\": \"session note\" }",
      "marks.import.paste.clear": "Clear input",
      "marks.import.empty": "Paste the JSON returned by the model into the box above first.",
      "marks.import.unknown": "unknown field",
      "marks.import.discard": "Importing will overwrite your unsaved edits. Continue?",
      "marks.import.failure": "Import failed: {message}",
      "marks.import.warnings": "Imported, with adjustments:",
      "marks.import.success": "Imported AI result from the clipboard",
      "marks.tags.clear": "Clear tags",
      "marks.note.clear": "Clear note",
      "header.aria": "Session actions",
      "header.more": "More actions",
      "menu.open": "Open",
      "menu.archive": "Archive session",
      "menu.unarchive": "Unarchive session",
      "menu.delete": "Delete session…",
      "menu.move": "Move to workspace…",
      "menu.manage": "Open session manager…",
      "footer.aria": "Sessions & Workspaces",
      "footer.archived": "View archived sessions",
      "footer.manageTip": "Manage sessions and workspaces",
      "footer.archivedTip": "View archived sessions across all workspaces",
      "row.restoreOpen": "Restore and open",
      "settings.sidebarMarks": "Sidebar session markers",
      "settings.sidebarMarks.hint": "Show favorites, review flags and non-default priorities",
      "settings.archiveShortcut": "Sidebar archive shortcut",
      "settings.archiveShortcut.hint": "Show archived sessions from the sidebar footer",
      "footer.label": "Sessions & Workspaces",
      "panel.title": "Session manager",
      "panel.github.title": "Star the project or open an issue",
      "panel.update.title": "Check for updates",
      "panel.update.badge": "New version available",
      "panel.settings.title": "Plugin settings",
      "update.title": "Check for Updates",
      "update.done.title": "Upgrade Succeeded",
      "update.newVersion": "New Version Available",
      "update.currentVersion": "Current Version",
      "update.runningVersion": "Running Version",
      "update.installedVersion": "Installed Version",
      "update.latestVersion": "Latest Version",
      "update.isLatest": "Up to date",
      "update.checking": "Checking for updates…",
      "update.installing": "Installing update via plugin manager…",
      "update.btn.check": "Check for Updates",
      "update.btn.update": "Update to v{version}",
      "update.btn.updating": "Updating…",
      "update.btn.later": "Later",
      "update.btn.done": "OK",
      "update.btn.close": "Close",
      "update.btn.retry": "Retry",
      "update.done.restart": "Upgrade succeeded! Installed v{to} (running v{from}). Please restart DSH to apply.",
      "update.done.refresh": "Upgrade succeeded! Installed v{to}. Please refresh the UI to apply.",
      "update.done.applied": "Upgrade succeeded! Update applied and active now.",
      "update.rolledBack.title": "Safely Rolled Back",
      "update.rolledBack": "Upgrade was not completed. Safely rolled back to previous version v{version}.",
      "update.rolledBack.reason": "Reason: {reason}",
      "update.source.linked": "Development mode (linked package). Please update local code directly.",
      "update.source.github": "Installed via Git/GitHub. Please update via DSH Market or git.",
      "update.source.installation": "Built-in package. Cannot be updated independently.",
      "update.source.unknown": "Unknown installation source. Self-update disabled for safety.",
      "update.hmrUnsupported": "Running under HMR development mode; self-update cannot proceed while active. Please update via DSH Market or CLI.",
      "update.error": "Update Error",
      "update.autoCheck": "Automatically check for updates",
      "settings.registry": "Install Source",
      "settings.registry.npm": "Official npm (npmjs.org)",
      "settings.registry.china": "China mirror (npmmirror.com)",
      "settings.registry.local": "Local test registry (127.0.0.1:4873)",
      "settings.title": "Session Manager",
      "settings.pluginName": "dsh-session-manager",
      "settings.versionSection": "Plugin Version",
      "settings.prefSection": "Preferences",
      "settings.dialogOpacity": "Dialog opacity",
      "settings.dialogOpacity.hint": "Adjusts dialog background opacity only",
      "settings.dialogOpacity.value": "{value}%",
      "settings.dialogOpacity.reset": "Reset to default",
      "settings.footerIconOnly": "Icon-only sidebar buttons",
      "settings.footerIconOnly.hint": "Show icon only even when the sidebar is expanded",
      "settings.projectSection": "Project",
      "settings.github": "GitHub Repository",
      "settings.star": "Star on GitHub",
      "settings.star.tip": "Star on GitHub",
      "settings.feedback": "Feedback / Issues",
      "settings.feedback.tip": "GitHub Issues",
      "panel.search": "Search title, ID, tags or notes",
      "panel.workspace": "Workspace",
      "panel.workspace.all": "All workspaces",
      "panel.workspace.ungrouped": "Ungrouped",
      "panel.workspace.loading": "Loading workspaces…",
      "panel.workspace.error": "Could not load workspaces: {message}",
      "panel.workspace.retry": "Retry",
      "panel.sort": "Sort by",
      "panel.sort.unavailable": "Creation times are unavailable in this DSH version; showing source order.",
      "panel.sort.updated-desc": "Recently updated",
      "panel.sort.updated-asc": "Least recently updated",
      "panel.sort.created-desc": "Newest created",
      "panel.sort.created-asc": "Oldest created",
      "panel.sort.name-asc": "Name (A-Z)",
      "panel.sort.name-desc": "Name (Z-A)",
      "panel.count": "Showing {shown} / {total} sessions",
      "panel.reset": "Reset filters",
      "panel.empty.filtered": "No matching sessions. Adjust your search or filters.",
      "bulk.title": "Bulk management",
      "bulk.selectedFiltered": "Selected {selected} / {filtered}",
      "bulk.selectAllFiltered": "Select all in filter",
      "bulk.clear": "Clear selection",
      "bulk.archive": "Archive",
      "bulk.undo": "Undo",
      "bulk.reset": "Clear",
      "bulk.clearPriority": "Clear priority",
      "bulk.shortArchive": "Archive",
      "bulk.shortFavorite": "Favorite",
      "bulk.shortReview": "Review",
      "bulk.shortPriority": "Priority",
      "bulk.model": "Change model",
      "bulk.model.target": "Select a model",
      "bulk.model.loading": "Loading models…",
      "bulk.model.empty": "No models available. Check DSH model settings.",
      "bulk.model.error": "Model catalog unavailable. Check the DSH version and connection, then retry.",
      "bulk.model.partial": "Some providers could not be loaded.",
      "bulk.model.hint": "Changes apply to the selected sessions on their next request. Future requests may share existing context with the chosen provider.",
      "bulk.model.effort": "Reasoning effort",
      "bulk.model.effortUnavailable": "The chosen model does not support this reasoning effort. Choose another level.",
      "bulk.model.restart": "The plugin has been updated, but some features are not active yet. Restart DSH and try again.",
      "bulk.model.confirm": "Change model",
      "bulk.model.skip": "Session not eligible for a model change",
      "bulk.model.unavailable": "Model unavailable. Choose again.",
      "bulk.model.unsupported": "Unsupported DSH version or session storage format",
      "bulk.model.busy": "Running, waiting for input, or has pending tasks",
      "bulk.model.unchanged": "Model and reasoning effort unchanged",
      "bulk.model.changed": "Session changed or locked. Refresh and retry.",
      "bulk.model.timeout": "Timed out. Check the current model before retrying.",
      "bulk.model.stopped": "Skipped after an earlier timeout.",
      "bulk.model.failed": "Could not verify the session or the result. Refresh and check before retrying.",
      "bulk.model.cache": "Model changed, but cache refresh failed. Restart DSH and verify.",
      "bulk.unarchive": "Unarchive",
      "bulk.delete": "Delete session",
      "bulk.move": "Move to workspace",
      "bulk.moveBtn": "Move",
      "bulk.presetMigrate": "Migrate preset",
      "bulk.favorite": "Favorite",
      "bulk.unfavorite": "Unfavorite",
      "bulk.review": "Mark for review",
      "bulk.unreview": "Clear review flag",
      "bulk.tagsAdd": "Add tags",
      "bulk.tagsRemove": "Clear tags",
      "bulk.priority": "Set priority",
      "bulk.tags.placeholder": "Comma-separated, e.g. bug, design",
      "bulk.priority.aria": "Select priority",
      "bulk.workspace.aria": "Choose target workspace",
      "bulk.preset.aria": "Choose target preset",
      "bulk.dialog.title": "Bulk action: {action}",
      "bulk.dialog.summary": "Sessions ({count}): {action}",
      "bulk.dialog.warning.delete": "Deletion is permanent and cannot be undone.",
      "bulk.delete.actionText": "Delete, cannot be undone",
      "bulk.move.actionText": "Move to target workspace",
      "bulk.presetMigrate.actionText": "Migrate to target preset",
      "bulk.priority.actionText": "Set priority",
      "bulk.tagsAdd.actionText": "Add tags",
      "bulk.tagsRemove.actionText": "Remove all tags",
      "bulk.archive.actionText": "Archive",
      "bulk.unarchive.actionText": "Unarchive",
      "bulk.favorite.actionText": "Favorite",
      "bulk.unfavorite.actionText": "Unfavorite",
      "bulk.review.actionText": "Mark for review",
      "bulk.unreview.actionText": "Unmark review",
      "bulk.confirm.archive": "Archive",
      "bulk.confirm.unarchive": "Unarchive",
      "bulk.confirm.favorite": "Favorite",
      "bulk.confirm.unfavorite": "Unfavorite",
      "bulk.confirm.review": "Mark review",
      "bulk.confirm.unreview": "Clear review",
      "bulk.confirm.tagsAdd": "Add tags",
      "bulk.confirm.tagsRemove": "Clear tags",
      "bulk.confirm.priority": "Set priority",
      "bulk.confirm.move": "Move",
      "bulk.confirm.presetMigrate": "Migrate",
      "bulk.confirm.delete": "Delete",
      "bulk.dialog.execute": "Execute",
      "bulk.dialog.cancel": "Cancel",
      "bulk.progress.title": "Running: {action}",
      "bulk.progress.current": "Processing {done} / {total}",
      "bulk.progress.host": "Waiting for the host to process {total} sessions…",
      "bulk.progress.cancel": "Stop remaining actions",
      "bulk.progress.completed": "Finished {done} / {total}",
      "bulk.result.title": "Bulk action finished: {action}",
      "bulk.result.successGroup": "Success ({count})",
      "bulk.result.failedGroup": "Failed ({count})",
      "bulk.result.skippedGroup": "Skipped ({count})",
      "bulk.result.retry": "Retry failed",
      "bulk.result.close": "Close",
      "bulk.error.tooMany": "Batch actions support at most 200 sessions; please narrow the filter.",
      "bulk.checkbox.aria": "Select {title}",
      "bulk.heading": "Bulk actions",
      "panel.selectMode": "Batch process",
      "panel.selectMode.exit": "Exit batch process",
      "panel.selectMode.aria": "Enter bulk selection mode",
      "panel.selectMode.active.aria": "Exit bulk selection mode",
      "panel.filter.all": "All",
      "panel.filter.active": "Active",
      "panel.filter.archived": "Archived",
      "panel.runFilter.label": "Run status",
      "panel.runFilter.all": "Any",
      "panel.runFilter.running": "Running",
      "panel.runFilter.idle": "Not running",
      "panel.runFilter.hint": "Run status is {current}. Click to switch to {next}.",
      "panel.empty": "No sessions",
      "panel.empty.archived": "No archived sessions",
      "panel.archived": "Archived",
      "panel.workspaceArchived": "Workspace Archived",
      "notice.workspaceReAdded": "Workspace restored to view, but previous sessions remain archived.",
      "error.workspaceArchived": "The workspace for this session is archived. Please restore the workspace in Workspace Management first.",
      "panel.running": "Running",
      "panel.current": "Current",
      "panel.session.new": "New session",
      "panel.close": "Close",
      "row.open": "Open",
      "row.archive": "Archive",
      "row.unarchive": "Unarchive",
      "row.move": "Move to workspace",
      "row.delete": "Delete session",
      "row.migrate": "Migrate preset",
      "migrate.header": "Switch preset",
      "migrate.running": "This session is running. Stop the task or wait for the turn to finish.",
      "migrate.title": "Migrate Agent preset",
      "migrate.desc": "\"{title}\": Migrate to target preset",
      "migrate.current": "Current preset",
      "migrate.target": "Select preset",
      "migrate.scanFailed": "Could not load presets. Close the dialog and try again.",
      "migrate.loadingPresets": "Loading presets…",
      "migrate.noPresets": "No target presets are available",
      "migrate.same": "Choose a target preset different from the current preset",
      "migrate.confirm": "Migrate",
      "migrate.completed": "Agent preset migrated to {preset}",
      "migrate.hint": "Applies on the next turn; existing chat context is preserved, and some plugin state may require restarting DSH.",
      "migrate.restartRequired": "Preset saved to the session log, but the live session could not be recomposed in place. Restart DSH for it to take effect.",
      "confirm.delete.title": "Delete session",
      "confirm.delete.desc": "\"{title}\": Delete, cannot be undone",
      "confirm.delete.running": "This session is running; deleting will interrupt it immediately.",
      "confirm.delete.subagents": "Will also delete {count} associated subagent session(s).",
      "confirm.delete.previewLoading": "Checking for associated subagent sessions...",
      "confirm.delete.noSubagents": "No associated subagent sessions found.",
      "confirm.delete.failedDetails": "Check failed · Details",
      "confirm.delete.issueDetails": "Errors ({count}) · Details",
      "confirm.delete.timeoutDetails": "Check timed out · Details",
      "confirm.delete.previewError": "Failed to check associated subagents. Cannot verify deletion safety. Please try again later.",
      "confirm.delete.previewTimeout": "Timed out while checking associated subagent sessions. Retry or try again later.",
      "confirm.delete.previewRetry": "Retry check",
      "confirm.delete.confirm": "Delete",
      "confirm.move.title": "Move session to workspace",
      "confirm.move.desc": "\"{title}\": Move to target workspace",
      "confirm.move.running": "This session is running; moving will interrupt and close it; you can reopen it from the target workspace to continue.",
      "confirm.move.empty": "No other workspaces to move to.",
      "confirm.move.select": "Select workspace",
      "confirm.move.current": "Current workspace: {name}",
      "confirm.move.same": "Choose a target workspace different from the current workspace",
      "confirm.move.confirm": "Move",
      "move.restartRequired": "Session moved to target workspace successfully, but working directory will take effect after restarting DSH.",
      "confirm.cancel": "Cancel",
      "busy.processing": "Working…",
      "error.operation": "Operation failed: {message}",
      "workspace.default": "Default workspace",
      "workspace.sessions": "Sessions: {count}",
      "panel.tab.sessions": "Sessions",
      "panel.tab.workspaces": "Workspaces",
      "workspace.search": "Search by name or path",
      "workspace.filter.all": "All",
      "workspace.filter.active": "Active",
      "workspace.filter.archived": "Archived",
      "workspace.sort.updated-desc": "Recently updated",
      "workspace.sort.updated-asc": "Earliest updated",
      "workspace.sort.name-asc": "Name (A-Z)",
      "workspace.sort.name-desc": "Name (Z-A)",
      "workspace.bulk.archive": "Archive",
      "workspace.bulk.unarchive": "Unarchive",
      "workspace.count": "Showing {shown} / {total} workspaces",
      "workspace.reset": "Reset filters",
      "workspace.empty.filtered": "No matching workspaces",
      "workspace.empty": "No workspaces",
      "workspace.badge.archived": "Archived",
      "workspace.lastUpdated": "Updated: {time}",
      "workspace.archive.confirm.title": "Archive Workspace",
      "workspace.archive.confirm.desc": "Archive workspace \"{name}\"? This will also archive {count} active sessions in this workspace and hide it from the sidebar.",
      "workspace.archive.unknown": "Session archive status is unavailable. Refresh the workspace and try again.",
      "workspace.archive.running": "Session “{session}” is running in “{workspace}”. Archive the workspace after the session stops.",
      "workspace.restore.pending": "Sessions still awaiting restore: {ids}",
      "workspace.save.failed": "The host did not confirm saving the workspace archive record. Retry saving in workspace management. {message}",
      "workspace.save.retry": "Retry save",
      "workspace.restore.retry": "Retry restore",
      "workspace.archive.failed": "Failed to archive workspace: {message}",
      "workspace.unarchive.failed": "Failed to restore workspace: {message}",
      "panel.search.clear": "Clear search",
      "panel.status.pending": "Waiting",
      "panel.status.failed": "Failed",
      "panel.status.unread": "Unread"
    };

    const ru = {
      "workspace.visibility.hide": "Скрыть «{name}» на боковой панели",
      "workspace.visibility.show": "Показать «{name}» на боковой панели",
      "workspace.visibility.group": "Сначала покажите группу, в которой находится «{name}».",
      "workspace.visibility.archived": "Сначала разархивируйте «{name}».",
      "group.hide": "Скрыть все рабочие области группы «{name}» на боковой панели",
      "group.show": "Показать все рабочие области группы «{name}» на боковой панели",
      "group.hideAll": "Скрыть все на боковой панели",
      "group.showAll": "Показать все на боковой панели",
      "group.hidden": "Скрыто на боковой панели",
      "group.list": "Список",
      "group.view": "Группы",
      "group.directories": "Каталоги",
      "group.create": "Новая группа",
      "group.edit": "Управление группой",
      "group.editName": "Управление группой «{name}»",
      "group.save": "Сохранить",
      "group.name": "Название группы",
      "group.search": "Поиск по названию, пути или группе",
      "group.pick": "Выберите рабочие области (необязательно)",
      "group.change": "В группу",
      "group.changeOne": "Выбрать группу для «{name}»",
      "group.members": "Выбрано рабочих областей: {count}",
      "group.remove": "Убрать из группы",
      "group.dissolve": "Расформировать",
      "group.confirm": "Расформировать группу «{name}»? Рабочие области ({count}) останутся без группы. Все сессии и каталоги сохранятся.",
      "group.manual": "Вручную",
      "group.up": "Выше",
      "group.down": "Ниже",
      "group.orderHelp": "Для изменения порядка выберите ручную сортировку и сбросьте фильтры.",
      "group.unassigned": "Области без группы",
      "group.noWorkspace": "Без рабочей области",
      "group.empty": "В этой группе нет рабочих областей",
      "group.failed": "Группы недоступны. Показан список рабочих областей.",
      "group.conflict": "Список изменился и обновляется. Повторите выбор.",
      "group.noResponse": "Не удалось подтвердить сохранение. Обновите список и повторите попытку.",
      "scan.summary": "Не удалось проверить записей сессий: {count}. Файлы не удалены.",
      "scan.details": "Показать подробности",
      "blank.count": "Возможно пустые сессии: {count}",
      "blank.view": "Посмотреть пустые сессии",
      "blank.verified": "Пустая",
      "blank.page": "Страница {page} из {pages}",
      "blank.prev": "Назад",
      "blank.next": "Далее",
      "blank.select": "Выбрать пустую сессию {id}",
      "blank.clean": "Очистить выбранные ({count})",
      "blank.preview": "Очистка пустых сессий",
      "blank.warning": "Навсегда удалить пустые сессии ({count})? Проверьте рабочие области и время создания. Действие необратимо.",
      "blank.confirm": "Подтвердить очистку",
      "blank.verifying": "Проверка журналов…",
      "blank.removing": "Повторная проверка и удаление…",
      "blank.result": "Удалено {ok} · Пропущено {skip} · Ошибок {fail}",
      "blank.unknown": "Результат очистки неизвестен. Обновите список и проверьте снова.",
      "blank.success": "Удалено",
      "blank.warningAfter": "Удалено с предупреждением об очистке или синхронизации",
      "blank.skipped": "Пропущено",
      "blank.expired": "Срок предпросмотра истёк. Проверьте снова.",
      "blank.busy": "Используется или заблокирована",
      "blank.content": "Есть сообщения, очередь или другие записи",
      "blank.changed": "Сессия или рабочая область изменилась",
      "blank.unsupported": "Не соответствует условиям",
      "blank.archived": "Сессия или рабочая область в архиве",
      "blank.marked": "Закреплена или отмечена",
      "blank.extra": "Есть дополнительные файлы",
      "blank.child": "Есть дочерние сессии",
      "blank.untitled": "Нет заголовка для восстановления",
      "blank.unavailable": "Слишком большой файл или ошибка чтения",
      "blank.remove": "Не удалось удалить",
      "blank.lock": "Ошибка снятия блокировки",
      "blank.folder": "Папка сохранена",
      "blank.workspace": "Не удалось удалить запись рабочей области",
      "blank.recheck": "Проверить снова",
      "blank.filter": "Пустые сессии",
      "blank.empty": "Нет пустых сессий",
      "blank.selectAll": "Выбрать все",
      "blank.deselectAll": "Снять выбор",
      "blank.selectPage": "Выбрать все сессии, кроме текущей и выполняющихся, или снять выбор",
      "blank.occupied": "Занята",
      "blank.occupiedHint": "DSH удерживает сессию. Содержимое пока нельзя проверить. При очистке применяется обычное удаление.",
      "blank.currentHint": "Чтобы выбрать эту сессию, переключитесь на другую",
      "blank.caution": "Пустота сессии не подтверждена. Удаление может затронуть сообщения, отметки и вложения.",
      "blank.deleteWarning": "Удалить сессии навсегда ({total})? Для {count} будет применено обычное удаление. Они могут содержать сообщения, очередь, отметки и вложения. Файлы в папках сессий также будут удалены. Отменить действие нельзя.",
      "blank.cascade": "Также будут удалены связанные сессии субагентов или боковые сессии ({count}).",
      "blank.uncertain": "Результат неизвестен",
      "inspect.title": "Проверить заголовки",
      "move.envSource": "Текущая рабочая область",
      "move.envTarget": "Основная папка назначения",
      "move.envExtra": "Дополнительные папки",
      "move.envWarning": "При перемещении изменятся рабочая папка и окружение. Дополнительные папки могут быть доступны для записи.",
      "move.envMissing": "Основная папка недоступна. Обновите список и повторите попытку.",
      "cwd.check": "Проверить пути",
      "cwd.title": "Восстановить рабочие папки",
      "cwd.info": "Проверьте рабочую область и папки сессий без рабочего пути. Перед восстановлением создаётся резервная копия журнала.",
      "cwd.none": "Сессий без рабочей папки не найдено.",
      "cwd.restore": "Восстановить",
      "cwd.confirm": "Подтвердить восстановление",
      "cwd.busy": "Создаём копию и восстанавливаем…",
      "cwd.blocked": "Проверьте принадлежность, каталоги, занятость сессии и журнал.",
      "cwd.success": "Готово. Исходный журнал сохранён в {path}",
      "cwd.timeout": "Не удалось подтвердить результат. Обновите и проверьте снова.",
      "cwd.archived": "В архиве. После восстановления останется в архиве.",
      "cwd.review": "Убедитесь, что выбрана верная рабочая область. Её основная папка могла измениться.",
      "inspect.info": "Проверка пустых сессий и сессий без названия в режиме чтения. При открытии результата DSH обновит кэш при следующем сохранении.",
      "inspect.progress": "Проверка {done} из {total}…",
      "inspect.summary": "Проверено {done} из {total} · Восстановимо {count} / Пустых {blank} / Пропущено {skip}",
      "inspect.skipped": "Причины пропуска ({count})",
      "inspect.more": "Продолжить",
      "inspect.error": "Ошибка проверки или истекло время ожидания. Повторите попытку.",
      "inspect.untitled": "Сессия с данными без названия",
      "inspect.archived": "Сначала разархивируйте сессию",
      "inspect.none": "Не найдено заголовков для восстановления или ошибочно пустых сессий.",
      "marks.filter.favorite": "Избранное",
      "marks.filter.favorite.aria": "Фильтр «Избранное»",
      "marks.filter.review": "Посмотреть позже",
      "marks.filter.review.aria": "Фильтр «Посмотреть позже»",
      "marks.filter.tags": "Фильтр по тегу",
      "marks.filter.priority": "Фильтр по приоритету",
      "marks.favorite.add": "В избранное",
      "marks.favorite.remove": "Убрать из избранного",
      "marks.review.add": "Отметить «посмотреть позже»",
      "marks.review.remove": "Снять отметку «посмотреть позже»",
      "marks.edit": "Теги/Заметки",
      "marks.header.edit": "Теги/Заметки",
      "marks.edit.aria": "Изменить теги, заметки и приоритет",
      "marks.title": "Заметки сессии",
      "marks.desc": "\"{title}\": изменить теги и заметки",
      "marks.favorite": "Избранное",
      "marks.review": "Посмотреть позже",
      "marks.tags": "Теги",
      "marks.tags.existing": "Существующие теги",
      "marks.tags.placeholder": "Разделяйте запятыми. До 20 тегов по 32 символа (дубликаты объединяются). Например: bug, design",
      "marks.tags.help": "До 20 тегов по 32 символа; дубликаты объединяются",
      "marks.note": "Заметка",
      "marks.note.placeholder": "Например: ожидается проверка в Windows; затем проверить откат (до 2000 символов)",
      "marks.privacy": "Только для организации. Не записывается в историю чата и не отправляется модели автоматически.",
      "marks.priority": "Приоритет",
      "marks.priority.all": "Все приоритеты",
      "marks.priority.1": "1 · Самый высокий",
      "marks.priority.2": "2 · Высокий",
      "marks.priority.3": "3 · Обычный",
      "marks.priority.4": "4 · Низкий",
      "marks.priority.5": "5 · Самый низкий",
      "marks.priority.help": "1 — самый высокий, 5 — самый низкий. По умолчанию 3 (обычный).",
      "marks.tags.all": "Все теги",
      "marks.tags.none": "Без тегов",
      "marks.tags.missing": "{tag} (нет совпадений)",
      "marks.save": "Сохранить заметки",
      "marks.saving": "Сохранение…",
      "marks.cancel": "Отмена",
      "marks.loading": "Загрузка заметок сессии…",
      "marks.error": "Не удалось загрузить заметки: {message}",
      "marks.retry": "Повторить загрузку заметок",
      "marks.conflict": "Эти заметки изменены в другом окне. Ваш черновик сохранён; перед повторным редактированием загрузите последнюю версию.",
      "marks.reload": "Загрузить последнюю версию",
      "marks.discard": "Отменить несохранённые изменения заметок?",
      "marks.note.exists": "Есть заметка",
      "marks.sort": "Приоритет (1 → 5)",
      "marks.import.copy": "Копировать промпт",
      "marks.import.copy.copied": "Скопировано. Вставьте в текущую беседу, чтобы получить результат.",
      "marks.import.copy.failed": "Не удалось скопировать: {message}",
      "marks.import.paste": "Импорт",
      "marks.import.paste.label": "Ответ ИИ",
      "marks.import.paste.help": "Вставьте JSON, возвращённый моделью, в поле ниже и нажмите «Импорт».",
      "marks.import.paste.aria": "JSON, возвращённый моделью",
      "marks.import.paste.placeholder": "Поддерживаются блоки кода json и обычный JSON, например: { \"tags\": [\"tag1\", \"tag2\"], \"note\": \"session note\" }",
      "marks.import.paste.clear": "Очистить поле",
      "marks.import.empty": "Сначала вставьте JSON, возвращённый моделью, в поле выше.",
      "marks.import.unknown": "неизвестное поле",
      "marks.import.discard": "Импорт перезапишет ваши несохранённые изменения. Продолжить?",
      "marks.import.failure": "Ошибка импорта: {message}",
      "marks.import.warnings": "Импортировано с изменениями:",
      "marks.import.success": "Импортирован результат ИИ из буфера обмена",
      "marks.tags.clear": "Очистить теги",
      "marks.note.clear": "Очистить заметку",
      "header.aria": "Действия с сессией",
      "header.more": "Ещё действия",
      "menu.open": "Открыть",
      "menu.archive": "Архивировать сессию",
      "menu.unarchive": "Разархивировать сессию",
      "menu.delete": "Удалить сессию…",
      "menu.move": "Переместить в рабочую область…",
      "menu.manage": "Открыть менеджер сессий…",
      "footer.aria": "Сессии и рабочие области",
      "footer.archived": "Показать архивные сессии",
      "footer.manageTip": "Управление сессиями и рабочими областями",
      "footer.archivedTip": "Показать архивные сессии всех рабочих областей",
      "row.restoreOpen": "Восстановить и открыть",
      "settings.sidebarMarks": "Метки сессий на боковой панели",
      "settings.sidebarMarks.hint": "Избранное, «Посмотреть позже» и приоритеты, отличные от P3",
      "settings.archiveShortcut": "Кнопка архива на боковой панели",
      "settings.archiveShortcut.hint": "Показать архивные сессии внизу боковой панели",
      "footer.label": "Сессии и рабочие области",
      "panel.title": "Менеджер сессий",
      "panel.github.title": "Поставить звезду проекту или открыть issue",
      "panel.update.title": "Проверить обновления",
      "panel.update.badge": "Доступна новая версия",
      "panel.settings.title": "Настройки плагина",
      "update.title": "Проверка обновлений",
      "update.done.title": "Обновление выполнено",
      "update.newVersion": "Доступна новая версия",
      "update.currentVersion": "Текущая версия",
      "update.runningVersion": "Запущенная версия",
      "update.installedVersion": "Установленная версия",
      "update.latestVersion": "Последняя версия",
      "update.isLatest": "Актуальная версия",
      "update.checking": "Проверка обновлений…",
      "update.installing": "Установка обновления через менеджер плагинов…",
      "update.btn.check": "Проверить обновления",
      "update.btn.update": "Обновить до v{version}",
      "update.btn.updating": "Обновление…",
      "update.btn.later": "Позже",
      "update.btn.done": "ОК",
      "update.btn.close": "Закрыть",
      "update.btn.retry": "Повторить",
      "update.done.restart": "Обновление выполнено! Установлена v{to} (запущена v{from}). Перезапустите DSH, чтобы применить изменения.",
      "update.done.refresh": "Обновление выполнено! Установлена v{to}. Обновите интерфейс, чтобы применить изменения.",
      "update.done.applied": "Обновление выполнено! Изменения применены и уже активны.",
      "update.rolledBack.title": "Откат выполнен безопасно",
      "update.rolledBack": "Обновление не завершилось. Выполнен безопасный откат к предыдущей версии v{version}.",
      "update.rolledBack.reason": "Причина: {reason}",
      "update.source.linked": "Режим разработки (связанный пакет). Обновляйте локальный код напрямую.",
      "update.source.github": "Установлено через Git/GitHub. Обновляйте через DSH Market или git.",
      "update.source.installation": "Встроенный пакет. Нельзя обновить отдельно.",
      "update.source.unknown": "Неизвестный источник установки. Самообновление отключено из соображений безопасности.",
      "update.hmrUnsupported": "Приложение работает в режиме разработки HMR; самообновление недоступно, пока он активен. Обновите через DSH Market или CLI.",
      "update.error": "Ошибка обновления",
      "update.autoCheck": "Проверять обновления автоматически",
      "settings.registry": "Источник установки",
      "settings.registry.npm": "Официальный npm (npmjs.org)",
      "settings.registry.china": "Китайское зеркало (npmmirror.com)",
      "settings.registry.local": "Локальный тестовый реестр (127.0.0.1:4873)",
      "settings.title": "Диспетчер сессий",
      "settings.pluginName": "dsh-session-manager",
      "settings.versionSection": "Версия плагина",
      "settings.prefSection": "Настройки",
      "settings.dialogOpacity": "Прозрачность диалога",
      "settings.dialogOpacity.hint": "Изменяет только прозрачность фона диалога",
      "settings.dialogOpacity.value": "{value}%",
      "settings.dialogOpacity.reset": "Сбросить по умолчанию",
      "settings.footerIconOnly": "Только значки на боковой панели",
      "settings.footerIconOnly.hint": "Показывать только значок даже при развёрнутой боковой панели",
      "settings.projectSection": "Проект",
      "settings.github": "Репозиторий GitHub",
      "settings.star": "Поставить звезду на GitHub",
      "settings.star.tip": "Поставить звезду на GitHub",
      "settings.feedback": "Отзывы и ошибки",
      "settings.feedback.tip": "Ошибки на GitHub",
      "panel.search": "Поиск по названию, ID, тегам и заметкам",
      "panel.workspace": "Рабочая область",
      "panel.workspace.all": "Все рабочие области",
      "panel.workspace.ungrouped": "Без группы",
      "panel.workspace.loading": "Загрузка рабочих областей…",
      "panel.workspace.error": "Не удалось загрузить рабочие области: {message}",
      "panel.workspace.retry": "Повторить",
      "panel.sort": "Сортировка",
      "panel.sort.unavailable": "В этой версии DSH нет времени создания; показан исходный порядок.",
      "panel.sort.updated-desc": "Сначала недавно обновлённые",
      "panel.sort.updated-asc": "Сначала давно не обновлённые",
      "panel.sort.created-desc": "Сначала новые",
      "panel.sort.created-asc": "Сначала старые",
      "panel.sort.name-asc": "Название (А–Я)",
      "panel.sort.name-desc": "Название (Я–А)",
      "panel.count": "Показано {shown} из {total} сессий",
      "panel.reset": "Сбросить фильтры",
      "panel.empty.filtered": "Сессии не найдены. Измените поиск или фильтры.",
      "bulk.title": "Пакетное управление",
      "bulk.selectedFiltered": "Выбрано {selected} из {filtered}",
      "bulk.selectAllFiltered": "Выбрать все по фильтру",
      "bulk.clear": "Очистить выбор",
      "bulk.archive": "Архивировать",
      "bulk.undo": "Снять",
      "bulk.reset": "Сброс",
      "bulk.clearPriority": "Сбросить приоритет",
      "bulk.shortArchive": "Архив",
      "bulk.shortFavorite": "Избр.",
      "bulk.shortReview": "Позже",
      "bulk.shortPriority": "Приор.",
      "bulk.model": "Сменить модель",
      "bulk.model.target": "Выберите модель",
      "bulk.model.loading": "Загрузка моделей…",
      "bulk.model.empty": "Нет доступных моделей. Проверьте настройки DSH.",
      "bulk.model.error": "Каталог моделей недоступен. Проверьте версию и подключение DSH.",
      "bulk.model.partial": "Некоторые поставщики недоступны.",
      "bulk.model.hint": "Изменения вступят в силу при следующем запросе в выбранных сессиях. Контекст может быть передан выбранному поставщику.",
      "bulk.model.effort": "Уровень рассуждения",
      "bulk.model.effortUnavailable": "Модель не поддерживает выбранный уровень рассуждения. Выберите другой уровень.",
      "bulk.model.restart": "Плагин обновлён, но некоторые функции ещё не активны. Перезапустите DSH и повторите попытку.",
      "bulk.model.confirm": "Сменить модель",
      "bulk.model.skip": "Нельзя сменить модель для этой сессии",
      "bulk.model.unavailable": "Модель недоступна. Выберите другую.",
      "bulk.model.unsupported": "Версия DSH или формат сессии не поддерживается",
      "bulk.model.busy": "Сессия активна, ожидает ввода или имеет задачи в очереди",
      "bulk.model.unchanged": "Модель и уровень рассуждения не изменились",
      "bulk.model.changed": "Сессия изменилась или занята. Обновите список и повторите попытку.",
      "bulk.model.timeout": "Время ожидания истекло. Перед повтором проверьте текущую модель.",
      "bulk.model.stopped": "Пропущено после истечения времени ожидания предыдущей операции.",
      "bulk.model.failed": "Не удалось проверить сессию или результат. Обновите список перед повтором.",
      "bulk.model.cache": "Модель изменена, но кэш не обновлён. Перезапустите DSH и проверьте результат.",
      "bulk.unarchive": "Восстановить",
      "bulk.delete": "Удалить сессию",
      "bulk.move": "Переместить в рабочую область",
      "bulk.moveBtn": "Переместить",
      "bulk.presetMigrate": "Сменить пресет",
      "bulk.favorite": "В избранное",
      "bulk.unfavorite": "Убрать из избранного",
      "bulk.review": "Отметить для просмотра",
      "bulk.unreview": "Снять отметку",
      "bulk.tagsAdd": "Добавить теги",
      "bulk.tagsRemove": "Очистить теги",
      "bulk.priority": "Задать приоритет",
      "bulk.tags.placeholder": "Через запятую, например: bug, design",
      "bulk.priority.aria": "Выбрать приоритет",
      "bulk.workspace.aria": "Выбрать целевую рабочую область",
      "bulk.preset.aria": "Выбрать целевой пресет",
      "bulk.dialog.title": "Пакетная операция: {action}",
      "bulk.dialog.summary": "Сессии ({count}): {action}",
      "bulk.dialog.warning.delete": "Удаление безвозвратно.",
      "bulk.delete.actionText": "Удалить, безвозвратно",
      "bulk.move.actionText": "Переместить в целевую рабочую область",
      "bulk.presetMigrate.actionText": "Перейти на целевой пресет",
      "bulk.priority.actionText": "Задать приоритет",
      "bulk.tagsAdd.actionText": "Добавить теги",
      "bulk.tagsRemove.actionText": "Удалить все теги",
      "bulk.archive.actionText": "Архивировать",
      "bulk.unarchive.actionText": "Восстановить",
      "bulk.favorite.actionText": "В избранное",
      "bulk.unfavorite.actionText": "Убрать из избранного",
      "bulk.review.actionText": "Отметить для просмотра",
      "bulk.unreview.actionText": "Снять отметку",
      "bulk.confirm.archive": "Архивировать",
      "bulk.confirm.unarchive": "Восстановить",
      "bulk.confirm.favorite": "В избранное",
      "bulk.confirm.unfavorite": "Убрать из избранного",
      "bulk.confirm.review": "Отметить",
      "bulk.confirm.unreview": "Снять отметку",
      "bulk.confirm.tagsAdd": "Добавить теги",
      "bulk.confirm.tagsRemove": "Очистить теги",
      "bulk.confirm.priority": "Задать приоритет",
      "bulk.confirm.move": "Переместить",
      "bulk.confirm.presetMigrate": "Сменить",
      "bulk.confirm.delete": "Удалить",
      "bulk.dialog.execute": "Выполнить",
      "bulk.dialog.cancel": "Отмена",
      "bulk.progress.title": "Выполняется: {action}",
      "bulk.progress.current": "Обработано {done} из {total}",
      "bulk.progress.host": "Ожидание обработки {total} сессий хостом…",
      "bulk.progress.cancel": "Остановить остальные операции",
      "bulk.progress.completed": "Завершено {done} из {total}",
      "bulk.result.title": "Пакетная операция завершена: {action}",
      "bulk.result.successGroup": "Успешно ({count})",
      "bulk.result.failedGroup": "Ошибки ({count})",
      "bulk.result.skippedGroup": "Пропущено ({count})",
      "bulk.result.retry": "Повторить неудачные",
      "bulk.result.close": "Закрыть",
      "bulk.error.tooMany": "Пакетные операции поддерживают не более 200 сессий; сузьте фильтр.",
      "bulk.checkbox.aria": "Выбрать {title}",
      "bulk.heading": "Пакетные операции",
      "panel.selectMode": "Пакетная обработка",
      "panel.selectMode.exit": "Выйти из пакетной обработки",
      "panel.selectMode.aria": "Войти в режим пакетного выбора",
      "panel.selectMode.active.aria": "Выйти из режима пакетного выбора",
      "panel.filter.all": "Все",
      "panel.filter.active": "Активные",
      "panel.filter.archived": "В архиве",
      "panel.runFilter.label": "Статус выполнения",
      "panel.runFilter.all": "Любой",
      "panel.runFilter.running": "Выполняется",
      "panel.runFilter.idle": "Не выполняется",
      "panel.runFilter.hint": "Сейчас: {current}. Нажмите, чтобы переключить на {next}.",
      "panel.empty": "Нет сессий",
      "panel.empty.archived": "Нет архивных сессий",
      "panel.archived": "В архиве",
      "panel.workspaceArchived": "Рабочая область в архиве",
      "notice.workspaceReAdded": "Рабочая область снова отображается, но прежние сессии остаются в архиве.",
      "error.workspaceArchived": "Рабочая область этой сессии заархивирована. Сначала восстановите её в управлении рабочими областями.",
      "panel.running": "Выполняется",
      "panel.current": "Текущая",
      "panel.session.new": "Новая сессия",
      "panel.close": "Закрыть",
      "row.open": "Открыть",
      "row.archive": "Архивировать",
      "row.unarchive": "Восстановить",
      "row.move": "Переместить в рабочую область",
      "row.delete": "Удалить сессию",
      "row.migrate": "Сменить пресет",
      "migrate.header": "Сменить пресет",
      "migrate.running": "Сессия выполняется. Остановите задачу или дождитесь завершения хода.",
      "migrate.title": "Смена пресета агента",
      "migrate.desc": "\"{title}\": перейти на целевой пресет",
      "migrate.current": "Текущий пресет",
      "migrate.target": "Выберите пресет",
      "migrate.scanFailed": "Не удалось загрузить пресеты. Закройте окно и попробуйте снова.",
      "migrate.loadingPresets": "Загрузка пресетов…",
      "migrate.noPresets": "Нет доступных целевых пресетов",
      "migrate.same": "Выберите пресет, отличный от текущего",
      "migrate.confirm": "Сменить",
      "migrate.completed": "Пресет агента изменён на {preset}",
      "migrate.hint": "Применяется со следующего хода; текущий контекст диалога сохраняется, а для части состояния плагинов может потребоваться перезапуск DSH.",
      "migrate.restartRequired": "Пресет сохранён в журнал сессии, но активную сессию не удалось пересобрать на месте. Перезапустите DSH, чтобы изменения вступили в силу.",
      "confirm.delete.title": "Удалить сессию",
      "confirm.delete.desc": "\"{title}\": удаление безвозвратно",
      "confirm.delete.running": "Сессия выполняется; удаление немедленно прервёт её.",
      "confirm.delete.subagents": "Также будут удалены связанные сессии субагентов ({count}).",
      "confirm.delete.previewLoading": "Проверка связанных сессий субагентов…",
      "confirm.delete.noSubagents": "Связанных сессий субагентов нет.",
      "confirm.delete.failedDetails": "Ошибка проверки · Подробнее",
      "confirm.delete.issueDetails": "Ошибки ({count}) · Подробнее",
      "confirm.delete.timeoutDetails": "Время вышло · Подробнее",
      "confirm.delete.previewError": "Не удалось проверить субагентов. Безопасность удаления не подтверждена. Повторите позже.",
      "confirm.delete.previewTimeout": "Превышено время ожидания проверки связанных сессий субагентов. Повторите попытку.",
      "confirm.delete.previewRetry": "Повторить проверку",
      "confirm.delete.confirm": "Удалить",
      "confirm.move.title": "Переместить сессию в рабочую область",
      "confirm.move.desc": "\"{title}\": переместить в целевую рабочую область",
      "confirm.move.running": "Сессия выполняется; перемещение прервёт и закроет её. Вы сможете открыть её заново из целевой рабочей области.",
      "confirm.move.empty": "Нет других рабочих областей для перемещения.",
      "confirm.move.select": "Выберите рабочую область",
      "confirm.move.current": "Текущая рабочая область: {name}",
      "confirm.move.same": "Выберите рабочую область, отличную от текущей",
      "confirm.move.confirm": "Переместить",
      "move.restartRequired": "Сессия перемещена, но рабочая директория вступит в силу после перезапуска DSH.",
      "confirm.cancel": "Отмена",
      "busy.processing": "Работаем…",
      "error.operation": "Операция не выполнена: {message}",
      "workspace.default": "Рабочая область по умолчанию",
      "workspace.sessions": "Сессий: {count}",
      "panel.tab.sessions": "Сессии",
      "panel.tab.workspaces": "Рабочие области",
      "workspace.search": "Поиск по названию или пути",
      "workspace.filter.all": "Все",
      "workspace.filter.active": "Активные",
      "workspace.filter.archived": "В архиве",
      "workspace.sort.updated-desc": "Сначала недавно обновлённые",
      "workspace.sort.updated-asc": "Сначала давно не обновлённые",
      "workspace.sort.name-asc": "Название (А–Я)",
      "workspace.sort.name-desc": "Название (Я–А)",
      "workspace.bulk.archive": "Архивировать",
      "workspace.bulk.unarchive": "Восстановить",
      "workspace.count": "Показано {shown} из {total} рабочих областей",
      "workspace.reset": "Сбросить фильтры",
      "workspace.empty.filtered": "Рабочие области не найдены",
      "workspace.empty": "Нет рабочих областей",
      "workspace.badge.archived": "В архиве",
      "workspace.lastUpdated": "Обновлено: {time}",
      "workspace.archive.confirm.title": "Архивировать рабочую область",
      "workspace.archive.confirm.desc": "Архивировать рабочую область \"{name}\"? Это также архивирует {count} активных сессий в ней и скроет область из боковой панели.",
      "workspace.archive.unknown": "Состояние архивации сессий недоступно. Обновите рабочую область и попробуйте снова.",
      "workspace.archive.running": "Сессия «{session}» выполняется в «{workspace}». Архивируйте рабочую область после остановки сессии.",
      "workspace.restore.pending": "Сессии, ожидающие восстановления: {ids}",
      "workspace.save.failed": "Хост не подтвердил сохранение записи архива рабочей области. Повторите сохранение в управлении рабочими областями. {message}",
      "workspace.save.retry": "Повторить сохранение",
      "workspace.restore.retry": "Повторить восстановление",
      "workspace.archive.failed": "Не удалось архивировать рабочую область: {message}",
      "workspace.unarchive.failed": "Не удалось восстановить рабочую область: {message}",
      "panel.search.clear": "Очистить поиск",
      "panel.status.pending": "Ожидает",
      "panel.status.failed": "Ошибка",
      "panel.status.unread": "Непрочитано"
    };

    const normalizeClientLocale = (raw) => {
      if (typeof raw !== "string") return undefined;
      const lower = raw.trim().toLowerCase();
      if (!lower) return undefined;
      if (lower === "zh" || lower.startsWith("zh-") || lower.startsWith("zh_")) return "zh";
      if (lower === "ru" || lower.startsWith("ru-") || lower.startsWith("ru_")) return "ru";
      return "en";
    };

    const smTranslate = (k, vars) => {
      const lang = (typeof window !== "undefined" && window.__smActiveLanguage) || "zh";
      const dict = lang === "en" ? (en[k] || zh[k] || k)
        : lang === "ru" ? (ru[k] || en[k] || zh[k] || k)
        : (zh[k] || en[k] || k);
      if (!vars || typeof dict !== "string") return dict;
      return dict.replace(/\{(\w+)\}/g, (_, key) => vars[key] !== undefined ? vars[key] : "{" + key + "}");
    };

    const showNotice = (msg) => {
      if (!msg) return;
      try {
        if (activeClientCtx?.notifications?.info && typeof activeClientCtx.notifications.info === "function") {
          activeClientCtx.notifications.info(msg);
          return;
        }
      } catch (_) {}
      if (typeof window !== "undefined" && typeof window.alert === "function") {
        window.alert(msg);
      }
    };

    const css = [
      ".sm-header{display:inline-flex;align-items:center;gap:6px;flex-wrap:nowrap}",
      ".sm-header{flex-shrink:0}",
      ".sm-headerBtn{display:inline-flex;align-items:center;justify-content:center;gap:4px;min-height:28px;height:28px;box-sizing:border-box;color:var(--dsw-alias-label-secondary);background:transparent;border:0;border-radius:6px;cursor:pointer;padding:0 6px;font-size:12px;line-height:18px;white-space:nowrap;transition:background .12s,color .12s;flex-shrink:0}",
      ".sm-header .sm-headerBtn{width:28px;min-width:28px;padding:0;justify-content:center;position:relative}",
      ".sm-header .sm-headerBtnLabel{display:none}",
      ".sm-header .sm-priorityBadge{position:absolute;top:0;right:0;font-size:8px;line-height:9px;padding:0 2px;border-radius:3px;pointer-events:none}",
      ".sm-headerBtn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}",
      ".sm-headerBtn:focus-visible{outline:2px solid var(--sm-accent);outline-offset:1px}",
      ".sm-headerBtn:disabled{opacity:.5;cursor:not-allowed}",
      ".sm-headerBtn.sm-headerBtnActive{background:var(--dsw-alias-button-ghost-active-fill,rgba(0,0,0,.06));color:var(--dsw-alias-label-primary)}",
      ".sm-headerBtn svg{width:14px;height:14px;display:block;margin:auto;flex-shrink:0}",
      ".sm-headerBtn:hover{background:var(--dsw-alias-interactive-bg-hover)}",
      ".sm-busy{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:28px;margin-left:4px}",
      ".sm-footer{display:flex}",
      ".sm-footerBtn{min-height:28px;color:var(--dsw-alias-label-tertiary);cursor:pointer;background:0 0;border:0;border-radius:6px;align-items:center;gap:6px;padding:3px 8px;font-size:12px;line-height:18px;display:inline-flex}",
      ".sm-footerBtn:hover,.sm-footerBtn:focus-visible{color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-interactive-bg-hover)}",
      ".sm-footerBtn svg{flex:none}",
      ".sm-panel{display:flex;flex-direction:column;gap:10px;min-height:280px;max-height:min(70vh,640px);min-width:480px}",
      ".sm-filter{display:flex;gap:4px;flex-wrap:wrap}",
      ".sm-filterBtn{cursor:pointer;display:inline-flex;align-items:center;color:var(--dsw-alias-label-secondary);background:0 0;border:1px solid var(--dsw-alias-border-l2);border-radius:999px;height:28px;padding:3px 10px;font-size:12px;line-height:18px;white-space:nowrap;box-sizing:border-box;transition:all .15s ease}",
      ".sm-filterBtn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}",
      ".sm-filterBtn:disabled{opacity:.4;cursor:not-allowed}",
      ".sm-filterBtn.sm-on{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-module-platform);border-color:transparent}",
      ".sm-list{display:flex;flex-direction:column;gap:4px;min-height:0;overflow:auto;flex:1;scrollbar-gutter:stable}",
      ".sm-list::-webkit-scrollbar{width:6px;height:6px}",
      ".sm-list::-webkit-scrollbar-track{background:transparent}",
      ".sm-list::-webkit-scrollbar-thumb{background:var(--dsw-alias-scrollbar-bg-l1,rgba(128,128,128,.2));border-radius:999px}",
      ".sm-list::-webkit-scrollbar-thumb:hover{background:var(--dsw-alias-scrollbar-hover-l1,rgba(128,128,128,.35))}",
      ".sm-row{box-sizing:border-box;display:flex;align-items:center;gap:10px;padding:8px 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px}",
      ".sm-row:hover{background:var(--dsw-alias-interactive-bg-hover)}",
      ".sm-rowCurrent{border-color:var(--sm-accent,var(--dsw-alias-label-secondary))}",
      ".sm-rowMain{min-width:0;display:flex;flex-direction:column;gap:2px;flex:1 1 280px}",
      ".sm-rowTitle{color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px;display:flex;align-items:center;gap:6px;min-width:0}",
      ".sm-rowTitle>span:first-child{text-overflow:ellipsis;white-space:nowrap;overflow:hidden}.sm-rowTitleButton{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;border:0;padding:0;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}.sm-rowTitleButton:hover{text-decoration:underline}",
      ".sm-rowMeta{color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px;white-space:nowrap;text-overflow:ellipsis;overflow:hidden}",
      ".sm-rowActions{display:flex;gap:4px;flex:none;flex-wrap:wrap;justify-content:flex-end}",
      ".sm-badge{flex:none;border-radius:999px;padding:0 6px;font-size:10px;line-height:16px}",
      ".sm-badgeArchived{color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-markdown-tag)}",
      ".sm-badgeWorkspaceArchived{color:var(--sm-warn-label);background:var(--sm-warn-soft)}",
      ".sm-badgeRunning{color:var(--sm-warn-label);background:var(--sm-warn-soft)}",
      ".sm-badgeCurrent{color:var(--sm-accent);background:var(--sm-accent-soft);font-weight:500}",
      ".sm-badgePending{color:var(--sm-warn-label);background:var(--sm-warn-soft);font-weight:500}",
      ".sm-badgeFailed{color:var(--sm-danger);background:var(--sm-danger-soft);font-weight:500}",
      ".sm-unreadDot{width:6px;height:6px;border-radius:50%;background:var(--sm-accent);flex:none;display:inline-block}",
      // The former .sm-danger / .sm-dangerText rules were removed: no element
      // ever carried those classes (dead CSS) and they were the only colour
      // !important declarations that could have fought a theme. Danger-coloured
      // affordances use .sm-headerBtnDanger / .sm-rowBtnDanger /
      // .sm-nativeDialogDanger / .sm-bulkBtnDanger, all plain DSH tokens.
      ".sm-warn{display:flex;align-items:flex-start;gap:8px;color:var(--dsw-alias-label-secondary);background:var(--sm-warn-soft);border:1px solid var(--sm-warn-border);border-radius:8px;padding:8px 10px;margin-top:4px}",
      ".sm-warn svg{flex:none;margin-top:1px}",
      ".sm-error{color:var(--sm-danger);font-size:12px;line-height:18px;min-height:0;margin-top:4px}",
      ".sm-foot{display:flex;justify-content:flex-end;align-items:center;gap:8px;width:100%}",
      ".sm-footError{color:var(--sm-danger);font-size:12px;line-height:18px;margin-right:auto}",
      ".sm-empty{color:var(--dsw-alias-label-tertiary);font-size:13px;line-height:20px;text-align:center;padding:24px 0}",
      ".sm-moveSection{display:flex;flex-direction:column;gap:8px}",
      ".sm-moveLabel{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}",
      ".sm-moveList{display:flex;flex-direction:column;gap:4px;max-height:200px;overflow:auto}",
      ".sm-moveItem{box-sizing:border-box;display:flex;align-items:center;justify-content:space-between;padding:8px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;cursor:pointer;transition:all .15s}",
      ".sm-moveItem:hover{background:var(--dsw-alias-interactive-bg-hover)}",
      ".sm-moveItemSelected{border-color:var(--sm-accent);background:var(--sm-accent-soft)}",
      ".sm-moveItemName{color:var(--dsw-alias-label-primary);font-size:13px;line-height:18px}",
      ".sm-moveItemMeta{color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px}.sm-migrateHint{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary,#888)}.sm-panelModal{width:760px;max-width:92vw}.sm-panelModal .sm-rowActions{flex-wrap:wrap;justify-content:flex-end}.sm-headerMenu{position:fixed;right:8px;top:8px;margin:0;max-width:calc(100vw - 16px);max-height:calc(100vh - 16px);overflow-y:auto;pointer-events:auto;z-index:100005;display:flex;flex-direction:column;min-width:140px;padding:4px;background:var(--dsw-alias-bg-layer-2,#fff);border:1px solid var(--dsw-alias-border-l2,#ddd);border-radius:8px;box-shadow:0 4px 16px rgba(0,0,0,.15)}.sm-headerMenuItem{display:flex;align-items:center;gap:8px;width:100%;text-align:left;background:0 0;border:0;border-radius:6px;color:var(--dsw-alias-label-primary,#111);cursor:pointer;padding:6px 10px;font-size:13px;line-height:18px;white-space:nowrap}.sm-headerMenuItem:hover{background:var(--dsw-alias-interactive-bg-hover)}.sm-headerMenuItem:disabled{opacity:.5;cursor:not-allowed}.sm-headerMenuItem .sm-headerBtnIcon{width:14px;min-width:14px;text-align:center;flex-shrink:0}.sm-headerMenuItemDanger{color:var(--sm-danger)}.sm-headerMenuItemDanger:hover{background:var(--dsw-alias-interactive-bg-hover-danger)}.sm-migratePanel{display:flex;flex-direction:column;gap:14px;min-width:480px}.sm-migrateRow{display:flex;flex-direction:column;gap:8px}.sm-migrateRow>label{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:16px;font-weight:500}.sm-migrateChips{display:flex;flex-wrap:wrap;gap:6px}.sm-migrateChip{padding:6px 12px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2);background:transparent;cursor:pointer;font-size:13px;line-height:18px;color:var(--dsw-alias-label-primary);white-space:nowrap}.sm-migrateChip:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}.sm-migrateChip:disabled{opacity:.5;cursor:not-allowed}.sm-migrateChipOn{background:var(--sm-accent);color:var(--dsw-alias-label-primary-foreground,#fff);border-color:var(--sm-accent)}.sm-migrateEmpty{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}.sm-migratePreview{padding:10px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-size:13px;line-height:18px}.sm-migrateWarn{padding:10px 12px;border:1px solid var(--sm-warn-border);border-radius:8px;background:var(--sm-warn-soft);color:var(--dsw-alias-label-secondary);font-size:13px;line-height:18px}.sm-migrateList{max-height:200px;overflow:auto;border:1px solid var(--dsw-alias-border-l2);border-radius:8px}.sm-headerBtnDanger{background:transparent;color:var(--sm-danger);border:0;font-weight:500}.sm-headerBtnDanger:hover:not(:disabled){background:var(--sm-danger);color:var(--dsw-alias-label-primary-foreground,#fff);border-color:var(--sm-danger)}.sm-headerSecondaryActions{display:inline-flex;align-items:center;gap:6px;flex-wrap:nowrap}.sm-headerCompactMenu{display:none;position:relative}.sm-headerCompactMenu.sm-headerCompactMenuOpen{position:relative;z-index:100004}.sm-headerCompactMenuBtn{width:28px;min-width:28px;height:28px;padding:0;justify-content:center;font-size:14px;line-height:1}.sm-headerBtnIcon{display:inline-flex;align-items:center;justify-content:center;width:14px;height:14px;font-size:14px;line-height:1;vertical-align:middle;flex-shrink:0}.sm-headerBtn.sm-markIcon{width:28px;min-width:28px;height:28px;padding:0;justify-content:center}.sm-headerBtn.sm-markIcon .sm-headerBtnIcon{width:14px;height:14px;font-size:14px;line-height:1}.sm-headerCompactMenuBtn .sm-headerBtnIcon{width:14px;height:14px;font-size:14px;line-height:1}.sm-annotationToggleOpen{position:relative;z-index:100004}@container (max-width:1000px){.sm-headerBtn{width:28px;min-width:28px;height:28px;padding:0;justify-content:center}.sm-headerBtnLabel,.sm-priorityText,.sm-header .sm-priorityBadge{display:none}.sm-headerBtn.sm-headerBtn-withBadge{width:auto;min-width:28px;padding:0 6px}}@container (max-width:520px){.sm-headerSecondaryActions,.sm-headerSecondaryAction{display:none!important}.sm-headerCompactMenu{display:inline-flex}}@container (max-width:420px){.sm-header>:not(.sm-headerCompactMenu){display:none!important}.sm-header .sm-headerBtn:not(.sm-headerCompactMenuBtn){display:none!important}.sm-headerCompactMenu{display:inline-flex!important}}",
      ".sm-panelDialog{position:fixed;inset:0;margin:auto;transform:none;width:680px;max-width:calc(100vw - 32px);height:560px;max-height:calc(100vh - 32px);box-sizing:border-box;display:flex;flex-direction:column;gap:0;background:var(--sm-dialog-fill);color:var(--dsw-alias-label-primary,#111);border:1px solid var(--dsw-alias-border-l2,#ddd);border-radius:12px;box-shadow:0 16px 48px rgba(0,0,0,.25);overflow:hidden;z-index:1020}.sm-panelDialog .sm-nativeDialogHeader{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 16px;border-bottom:1px solid var(--dsw-alias-border-l2,#eee);flex:none;position:relative;min-height:46px;box-sizing:border-box}.sm-panelDialog .sm-nativeDialogTitle{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);margin:0;font-size:14px;line-height:20px;font-weight:600;min-width:0;max-width:calc(100% - 140px);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:center;pointer-events:auto;z-index:0}.sm-panelDialog .sm-nativeDialogHeaderActions{display:flex;align-items:center;gap:6px;flex:none;position:relative;z-index:1;margin-left:auto}.sm-nativeDialogFooter,.sm-bulkDialog .sm-nativeDialogFooter,.sm-confirmDialog .sm-nativeDialogFooter,.sm-migrateDialog .sm-nativeDialogFooter{display:flex;padding:10px 16px;border-top:1px solid var(--dsw-alias-border-l2,#eee);flex:none;flex-wrap:wrap;justify-content:space-between;gap:6px;margin-top:0}.sm-panelDialog .sm-panel{display:flex;flex-direction:column;gap:6px;min-height:0;flex:1 1 auto;overflow:auto;padding:8px 12px}.sm-panelDialog .sm-list{display:flex;flex-direction:column;gap:2px;flex:1 1 auto;min-height:0;overflow:auto;scrollbar-gutter:stable}.sm-panelDialog .sm-row{display:flex;align-items:center;gap:8px;padding:6px 10px;min-height:36px;border:1px solid transparent;border-radius:8px;background:transparent;flex-shrink:0;transition:background .12s ease,border-color .12s ease}.sm-panelDialog .sm-row:hover{background:var(--dsw-alias-interactive-bg-hover)}.sm-panelDialog .sm-rowCurrent{background:var(--dsw-alias-bg-module-platform);border-color:color-mix(in srgb,var(--sm-accent) 42%,transparent);box-shadow:inset 2.5px 0 0 var(--sm-accent)}.sm-panelDialog .sm-rowMain{display:flex;align-items:stretch!important;gap:8px;min-width:0;flex:1 1 auto;overflow:visible;text-align:left!important}.sm-panelDialog .sm-rowTitle{min-width:0;flex:1 1 0%;width:100%;align-self:stretch;display:flex;align-items:center;justify-content:flex-start;gap:6px;font-size:12px;line-height:16px;overflow:hidden;text-align:left!important;direction:ltr!important;unicode-bidi:plaintext}.sm-confirmDialog{z-index:10000}.sm-confirmDialog.sm-nativeDialogLayer{position:fixed;left:calc(50vw + 184px);top:calc(50vh - 90px);width:360px;max-width:calc(100vw - 32px);max-height:calc(100vh - 32px);display:block;align-items:initial;justify-content:initial;box-sizing:border-box;background:transparent;border:0;box-shadow:none;padding:0;inset:calc(50vh - 90px) auto auto calc(50vw + 308px)}.sm-confirmDialog.sm-nativeDialogLayer .sm-nativeDialogBackdrop{display:none}.sm-confirmDialog.sm-nativeDialogLayer .sm-nativeDialog{position:relative;left:auto;top:auto;transform:none;width:auto;max-width:calc(100vw - 32px);max-height:calc(100vh - 32px);display:flex;flex-direction:column;box-sizing:border-box;background:var(--sm-dialog-fill);color:var(--dsw-alias-label-primary,#111);border:1px solid var(--dsw-alias-border-l2,#ddd);border-radius:12px;box-shadow:0 16px 48px rgba(0,0,0,.25);padding:0;overflow:hidden;animation:sm-confirmPop .14s ease-out}.sm-confirmDialog .sm-nativeDialogHeader{position:relative;padding:12px 16px;border-bottom:1px solid var(--dsw-alias-border-l2,#eee);display:flex;align-items:center;justify-content:center;min-height:44px;box-sizing:border-box}.sm-confirmDialog .sm-nativeDialogTitle{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);margin:0;font-size:14px;line-height:20px;font-weight:600;text-align:center;width:auto;max-width:calc(100% - 32px);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.sm-confirmDialog .sm-nativeDialogBody{padding:10px 16px;display:flex;flex-direction:column;gap:8px;min-height:0;max-height:calc(100vh - 120px);overflow-y:auto}.sm-confirmDialog .sm-nativeDialogDescription{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);white-space:pre-wrap}.sm-confirmDialog .sm-warn{display:flex;align-items:flex-start;gap:8px;color:var(--sm-danger);font-size:12px;line-height:18px;background:var(--sm-danger-soft);border:1px solid var(--sm-danger-border);border-radius:8px;padding:8px 10px;margin-top:0}.sm-confirmDialog .sm-nativeDialogFooter{padding:10px 16px;border-top:1px solid var(--dsw-alias-border-l2,#eee);flex-wrap:wrap;justify-content:space-between;gap:6px;margin-top:0}.sm-confirmDialog .sm-nativeDialogButton{min-height:28px;padding:3px 14px;font-size:12px;line-height:20px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;cursor:pointer;background:transparent;color:var(--dsw-alias-label-primary);text-align:center}.sm-confirmDialog .sm-nativeDialogCancel:hover:not(:disabled),.sm-migrateDialog .sm-nativeDialogCancel:hover:not(:disabled),.sm-updateDialog .sm-nativeDialogCancel:hover:not(:disabled),.sm-bulkDialog .sm-nativeDialogCancel:hover:not(:disabled),.sm-panelDialog .sm-nativeDialogCancel:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}.sm-confirmDialog .sm-nativeDialogConfirm{background:var(--sm-accent);color:var(--dsw-alias-label-primary-foreground,#fff);border-color:var(--sm-accent)}.sm-confirmDialog .sm-nativeDialogConfirm:hover:not(:disabled){filter:brightness(.94)}@keyframes sm-confirmPop{from{opacity:0;transform:translateY(-4px)}to{opacity:1;transform:translateY(0)}}.sm-confirmDialog.sm-nativeDialog{padding:0;width:auto;max-width:none}.sm-panelDialog .sm-rowTitle>span:first-child{display:block;min-width:0;text-overflow:ellipsis;white-space:nowrap;overflow:hidden;flex:1 1 auto;width:auto;text-align:left!important;direction:ltr!important;unicode-bidi:plaintext}.sm-panelDialog .sm-rowMeta{display:none}.sm-panelDialog .sm-rowActions{display:flex;gap:4px;flex:none;align-items:center;justify-content:flex-end}.sm-panelDialog .sm-rowActions .sm-rowBtn{display:inline-flex;align-items:center;justify-content:center;min-height:22px;height:22px;box-sizing:border-box;padding:0 7px;font-size:11px;line-height:18px;border-radius:6px;border:1px solid transparent;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;white-space:nowrap;transition:background .12s,color .12s,opacity .14s ease}.sm-panelDialog .sm-rowActions .sm-rowBtn.sm-rowBtnIcon,.sm-panelDialog .sm-rowActions .sm-rowBtn.sm-markIcon{width:22px;min-width:22px;padding:0;justify-content:center}.sm-panelDialog .sm-rowActions .sm-rowBtn.sm-markIcon .sm-headerBtnIcon,.sm-panelDialog .sm-rowActions .sm-rowBtn.sm-rowBtnIcon .sm-headerBtnIcon{width:14px;height:14px;font-size:14px;line-height:1}.sm-panelDialog .sm-rowActions .sm-rowBtn.sm-rowBtnIcon svg,.sm-panelDialog .sm-rowActions .sm-rowBtn.sm-markIcon svg{width:14px;height:14px;display:block;margin:auto;flex-shrink:0}.sm-rowActions .sm-rowBtnLabel{display:none}.sm-rowBtn.sm-markIcon{padding:0 6px;font-size:13px;line-height:18px}.sm-panelDialog .sm-rowActions .sm-rowBtn:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}.sm-panelDialog .sm-rowActions .sm-rowBtnActive{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}.sm-panelDialog .sm-row .sm-rowActions .sm-rowBtn:disabled{opacity:.35}.sm-panelDialog .sm-rowActions .sm-rowBtnDanger{color:var(--sm-danger)}.sm-panelDialog .sm-rowActions .sm-rowBtnDanger:hover{background:var(--dsw-alias-interactive-bg-hover-danger);color:var(--sm-danger)}.sm-panelDialog .sm-filter{flex:none;padding:6px 12px 4px;gap:4px;display:flex;flex-wrap:wrap}.sm-panelDialog .sm-filterBtn{height:28px;min-height:28px;padding:3px 10px;font-size:12px;line-height:18px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;box-sizing:border-box;white-space:nowrap;flex-shrink:0;transition:all .15s ease}.sm-panelDialog .sm-filterBtn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}.sm-panelDialog .sm-filterBtn:disabled{opacity:.4;cursor:not-allowed}.sm-panelDialog .sm-filterBtn.sm-on{background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-primary)}.sm-panelDialog .sm-badge{font-size:10px;line-height:14px;padding:0 5px;border-radius:6px;flex:none}.sm-panelDialog .sm-error{padding:6px 10px;margin:0;font-size:12px;line-height:16px}.sm-panelDialog .sm-nativeDialogButton{min-height:28px;padding:3px 14px;font-size:12px;line-height:20px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:transparent;color:var(--dsw-alias-label-primary);cursor:pointer;text-align:center}.sm-panelDialog .sm-nativeDialogCancel{background:transparent}.sm-panelDialog .sm-nativeDialogConfirm,.sm-annotationDialog .sm-nativeDialogConfirm{background:var(--sm-accent);color:var(--dsw-alias-label-primary-foreground,#fff);border-color:var(--sm-accent)}.sm-panelDialog .sm-nativeDialogConfirm:hover:not(:disabled),.sm-annotationDialog .sm-nativeDialogConfirm:hover:not(:disabled){filter:brightness(.94)}.sm-nativeDialogDanger{background:var(--sm-danger);color:var(--dsw-alias-label-primary-foreground,#fff);border-color:var(--sm-danger)}.sm-nativeDialogDanger:hover:not(:disabled){filter:brightness(.92)}.sm-confirmDialog .sm-nativeDialogDanger,.sm-migrateDialog .sm-nativeDialogDanger,.sm-bulkDialog .sm-nativeDialogDanger{background:var(--sm-danger);color:var(--dsw-alias-label-primary-foreground,#fff);border-color:var(--sm-danger)}.sm-confirmDialog .sm-nativeDialogDanger:hover:not(:disabled),.sm-migrateDialog .sm-nativeDialogDanger:hover:not(:disabled),.sm-bulkDialog .sm-nativeDialogDanger:hover:not(:disabled){filter:brightness(.92)}.sm-panelDialog .sm-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;padding:36px 16px;font-size:12px;color:var(--dsw-alias-label-tertiary);text-align:center}.sm-emptyIcon{opacity:.42;color:var(--dsw-alias-label-tertiary,#888)}.sm-emptyResetBtn{margin-top:2px;height:26px;padding:0 12px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2,#ddd);background:transparent;color:var(--sm-accent);font:inherit;font-size:12px;cursor:pointer;transition:background .12s,border-color .12s}.sm-emptyResetBtn:hover{background:var(--sm-accent-soft);border-color:color-mix(in srgb,var(--sm-accent) 40%,transparent)}.sm-panelDialog .sm-footError{font-size:11px;color:var(--sm-danger);margin-right:auto;line-height:20px}.sm-panelDialog .sm-moveLabel{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}.sm-migrateDialog .sm-nativeDialogFooter{flex-wrap:wrap;justify-content:space-between;gap:6px;margin-top:0}.sm-migrateDialog .sm-migrateChip{cursor:pointer;pointer-events:auto;position:relative;z-index:1}.sm-migrateDialog .sm-migrateChip[disabled]{opacity:.5;cursor:not-allowed}.sm-migrateDialog.sm-nativeDialogLayer{position:fixed;left:50vw;top:auto;bottom:48px;transform:translateX(-50%);width:min(560px,calc(100vw - 32px));max-height:none;display:block;align-items:initial;justify-content:initial;box-sizing:border-box;background:transparent;border:0;box-shadow:none;padding:0;inset:auto;z-index:10001}.sm-migrateDialog.sm-nativeDialogLayer .sm-nativeDialogBackdrop{display:none}.sm-migrateDialog.sm-nativeDialogLayer .sm-nativeDialog{position:relative;left:auto;top:auto;transform:none;width:360px;max-width:calc(100vw - 32px);max-height:min(70vh,520px);box-sizing:border-box;background-color:var(--sm-dialog-fill);color:var(--dsw-alias-label-primary,#111);border:1px solid var(--dsw-alias-border-l2,#ddd);border-radius:12px;box-shadow:0 16px 48px rgba(0,0,0,.25);overflow:hidden;padding:0;display:flex;flex-direction:column;gap:0}.sm-migrateDialog{position:fixed;left:50vw;top:auto;bottom:48px;transform:translateX(-50%);width:min(560px,calc(100vw - 32px));max-height:min(70vh,520px);box-sizing:border-box;display:flex;flex-direction:column;gap:0;background-color:var(--sm-dialog-fill);color:var(--dsw-alias-label-primary,#111);border:1px solid var(--dsw-alias-border-l2,#ddd);border-radius:12px;box-shadow:0 16px 48px rgba(0,0,0,.25);overflow:hidden;z-index:10001}.sm-migrateDialog .sm-nativeDialogHeader{padding:12px 18px;border-bottom:1px solid var(--dsw-alias-border-l2,#eee);flex:none;position:relative;display:flex;align-items:center;justify-content:center;min-height:44px;box-sizing:border-box}.sm-migrateDialog .sm-nativeDialogTitle{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);margin:0;font-size:14px;line-height:20px;font-weight:600;color:var(--dsw-alias-label-primary,#111);text-align:center;width:auto;max-width:calc(100% - 36px);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.sm-migrateDialog .sm-migratePanel{padding:12px 18px;display:flex;flex-direction:column;gap:14px}.sm-migrateDialog .sm-nativeDialogBody{padding:0}.sm-migrateDialog .sm-nativeDialogFooter{padding:10px 16px;border-top:1px solid var(--dsw-alias-border-l2,#eee);flex:none;flex-wrap:wrap;justify-content:space-between;gap:6px;margin-top:0;gap:8px}.sm-migrateDialog .sm-migrateRow>label{color:var(--dsw-alias-label-secondary,#444)}.sm-migrateDialog .sm-migrateChip{padding:6px 12px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2,#ddd);background-color:var(--dsw-alias-markdown-tag,#f1f3f5);color:var(--dsw-alias-label-primary,#111);font-size:13px;line-height:18px;cursor:pointer;pointer-events:auto;position:relative;z-index:1;white-space:nowrap}.sm-migrateDialog .sm-migrateChip:hover:not(:disabled){background-color:var(--dsw-alias-interactive-bg-hover,#e8e8e8)}.sm-migrateDialog .sm-migrateChipOn{background-color:var(--sm-accent);color:var(--dsw-alias-label-primary-foreground,#fff);border-color:var(--sm-accent)}.sm-migrateDialog .sm-migrateChip.sm-migrateChipOn:hover:not(:disabled){background-color:var(--sm-accent-hover);color:var(--dsw-alias-label-primary-foreground,#fff);border-color:var(--sm-accent-hover);filter:none}.sm-migrateDialog .sm-migrateChipOn:hover:not(:disabled){filter:brightness(.92)}.sm-migrateDialog .sm-migrateChip[disabled]{opacity:.5;cursor:not-allowed}.sm-migrateDialog .sm-migrateEmpty{color:var(--dsw-alias-label-tertiary,#888)}.sm-migrateDialog .sm-migratePreview{padding:10px 12px;border:1px solid var(--dsw-alias-border-l2,#ddd);border-radius:8px;background-color:var(--dsw-alias-bg-layer-2,#fff);color:var(--dsw-alias-label-primary,#111);font-size:13px;line-height:18px}.sm-migrateDialog .sm-migrateWarn{padding:10px 12px;border:1px solid var(--sm-warn-border);border-radius:8px;background-color:var(--sm-warn-soft);color:var(--dsw-alias-label-secondary,#444);font-size:13px;line-height:18px}.sm-migrateDialog .sm-nativeDialogButton{min-height:28px;padding:3px 14px;font-size:12px;line-height:20px;border:1px solid var(--dsw-alias-border-l2,#ddd);border-radius:8px;cursor:pointer;background-color:transparent;color:var(--dsw-alias-label-primary,#111);text-align:center}.sm-migrateDialog .sm-nativeDialogButton:hover:not(:disabled){background-color:var(--dsw-alias-interactive-bg-hover,#e8e8e8)}.sm-migrateDialog .sm-nativeDialogConfirm{background-color:var(--sm-accent);color:var(--dsw-alias-label-primary-foreground,#fff);border-color:var(--sm-accent)}.sm-migrateDialog .sm-nativeDialogConfirm:hover:not(:disabled){filter:brightness(.94)}",
      // The .sm-tooltip rule below deliberately keeps !important: it targets
      // DSH's Tooltip primitive (used through renderTip), which ships its own
      // inline styles, so a plugin rule cannot win on specificity alone
      // (Issue #21 regression guard). It overrides DSH's primitive rather than
      // DSH's theme tokens -- and it only sets a token-based border plus
      // z-index/shadow -- so it does not block theming.
      // NOTE: DSH's bubble uses a hard-coded hashed class and forwards no
      // className, so this rule matches nothing today (the class is never
      // applied). Tooltip visibility is governed by the layering contract
      // above, not by this rule; it is kept as the scoped replacement for the
      // unscoped selector Issue #21 removed.
      ".sm-panelHeaderClose{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;min-height:26px;padding:0;border:1px solid var(--dsw-alias-border-l2,#ddd);border-radius:7px;background:transparent;color:var(--dsw-alias-label-secondary,#555);cursor:pointer;flex:none;box-sizing:border-box;outline:none}.sm-panelHeaderClose:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,#eee);color:var(--dsw-alias-label-primary,#111)}.sm-panelHeaderClose svg{display:block;width:14px;height:14px;margin:auto}.sm-panelHeaderGithub{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;border-radius:6px;color:var(--dsw-alias-label-secondary,#555);text-decoration:none;flex:none;transition:background .15s,color .15s;cursor:pointer}.sm-panelHeaderGithub:hover{background:var(--dsw-alias-interactive-bg-hover,#eee);color:var(--dsw-alias-label-primary,#111)}.sm-panelHeaderGithub svg{display:block;width:16px;height:16px;fill:currentColor}.sm-panelHeaderLeft{display:flex;align-items:center;gap:4px;flex:none;position:relative;z-index:1}.sm-panelHeaderWhale{display:inline-flex;align-items:center;justify-content:center;position:relative;width:26px;height:26px;border-radius:6px;color:var(--dsw-alias-label-secondary,#555);text-decoration:none;flex:none;transition:background .15s,color .15s;cursor:pointer}.sm-panelHeaderWhale:hover{background:var(--dsw-alias-interactive-bg-hover,#eee);color:var(--dsw-alias-label-primary,#111)}.sm-panelHeaderWhale svg{display:block;width:16px;height:16px;margin:auto}.sm-panelHeaderWhale .sm-updateDot{position:absolute;top:2px;right:2px;width:7px;height:7px;border-radius:50%;background:var(--sm-danger);border:1.5px solid var(--dsw-alias-bg-layer-1,#fff)}.sm-panelHeaderWhale .sm-updateSpinner{position:absolute;inset:2px;border:2px solid transparent;border-top-color:var(--sm-accent);border-radius:50%;animation:sm-spin .8s linear infinite}@keyframes sm-spin{to{transform:rotate(360deg)}}.sm-updateDialogLayer{display:flex!important;align-items:center!important;justify-content:center!important;position:fixed;inset:0;padding:16px;box-sizing:border-box;background:transparent;border:0;box-shadow:none;z-index:10010;pointer-events:none}.sm-updateDialogLayer .sm-nativeDialog{position:relative;width:380px;max-width:calc(100vw - 32px);height:248px!important;min-height:248px!important;max-height:248px!important;box-sizing:border-box;background:var(--sm-dialog-fill);color:var(--dsw-alias-label-primary,#111);border:1px solid var(--dsw-alias-border-l2,#ddd);border-radius:12px;box-shadow:0 16px 48px rgba(0,0,0,.25);overflow:hidden;animation:none!important;pointer-events:auto}.sm-updateDialog .sm-nativeDialogHeader{position:relative;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:12px 16px;border-bottom:1px solid var(--dsw-alias-border-l2,#eee);flex:none;height:46px;min-height:46px;max-height:46px;box-sizing:border-box}.sm-updateDialog .sm-nativeDialogTitle{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);margin:0;font-size:15px;line-height:20px;font-weight:600;text-align:center;width:auto;max-width:calc(100% - 80px);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;z-index:0}.sm-updateDialog .sm-nativeDialogHeader .sm-panelHeaderClose{position:relative;z-index:1;margin-left:auto}.sm-updateDialog .sm-nativeDialogBody{padding:14px 16px;display:flex;flex-direction:column;gap:10px;height:152px!important;min-height:152px!important;max-height:152px!important;box-sizing:border-box;font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary,#111);overflow:hidden}.sm-updateDialog .sm-nativeDialogFooter{display:flex;padding:10px 16px;border-top:1px solid var(--dsw-alias-border-l2,#eee);flex:none;height:50px;min-height:50px;max-height:50px;box-sizing:border-box;flex-wrap:nowrap;justify-content:space-between;align-items:center;gap:8px;margin-top:0}.sm-updateDialog .sm-nativeDialogFooter .sm-nativeDialogConfirm:only-child{margin-left:auto}.sm-updateDialog .sm-nativeDialogButton{min-height:28px;padding:3px 14px;font-size:12px;line-height:20px;border:1px solid var(--dsw-alias-border-l2,#ddd);border-radius:8px;cursor:pointer;background:transparent;color:var(--dsw-alias-label-primary,#111);text-align:center;white-space:nowrap}.sm-nativeDialogButton:disabled{opacity:.5!important;cursor:not-allowed!important}.sm-updateDialog .sm-nativeDialogButton:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}.sm-updateDialog .sm-nativeDialogConfirm,.sm-updateDialog .sm-nativeDialogButton.sm-nativeDialogConfirm,.sm-settingsCard .sm-nativeDialogConfirm,.sm-settingsCard .sm-nativeDialogButton.sm-nativeDialogConfirm{background:var(--sm-accent)!important;color:var(--dsw-alias-label-primary-foreground,#fff)!important;border-color:var(--sm-accent)!important}.sm-updateDialog .sm-nativeDialogCancel,.sm-updateDialog .sm-nativeDialogButton.sm-nativeDialogCancel{background:transparent!important;color:var(--dsw-alias-label-primary,#111)!important;border-color:var(--dsw-alias-border-l2,#ddd)!important}.sm-updateDialog .sm-nativeDialogConfirm:hover:not(:disabled),.sm-updateDialog .sm-nativeDialogButton.sm-nativeDialogConfirm:hover:not(:disabled),.sm-settingsCard .sm-nativeDialogConfirm:hover:not(:disabled),.sm-settingsCard .sm-nativeDialogButton.sm-nativeDialogConfirm:hover:not(:disabled){background:var(--sm-accent)!important;color:var(--dsw-alias-label-primary-foreground,#fff)!important;border-color:var(--sm-accent)!important;filter:brightness(.94)!important}.sm-updateDialog .sm-nativeDialogCancel:hover:not(:disabled),.sm-updateDialog .sm-nativeDialogButton.sm-nativeDialogCancel:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)!important;color:var(--dsw-alias-label-primary,#111)!important}.sm-updateVersionGrid{display:grid;grid-template-columns:auto 1fr;gap:6px 12px;padding:12px;background:var(--dsw-alias-bg-layer-2,#fff);border:1px solid var(--dsw-alias-border-l2,#eee);border-radius:8px;font-size:13px;line-height:20px;box-sizing:border-box;flex:none}.sm-updateVersionLabel{color:var(--dsw-alias-label-secondary,#666);font-weight:500}.sm-updateVersionValue{color:var(--dsw-alias-label-primary,#111);font-family:monospace;font-size:13px}.sm-updateStatusBox{margin-top:10px;box-sizing:border-box;min-height:38px;height:38px;padding:8px 10px;border-radius:6px;border:1px solid transparent;font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary,#111);display:flex;align-items:center;flex:none;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.sm-updateDialog .sm-updateStatusBox{margin-top:0}.sm-updateStatusBox.sm-checking{color:var(--dsw-alias-label-secondary,#666);background:var(--dsw-alias-bg-layer-2,#f5f5f5);border:1px solid var(--dsw-alias-border-l2,#eee)}.sm-updateStatusBox.sm-warn{color:var(--sm-warn-label);background:var(--sm-warn-soft);padding:8px 10px;border-radius:6px;border:1px solid var(--sm-warn-border)}.sm-updateStatusBox.sm-error{color:var(--sm-danger);background:var(--sm-danger-soft);padding:8px 10px;border-radius:6px;border:1px solid var(--sm-danger-border)}.sm-updateStatusBox.sm-success{color:var(--sm-success);background:var(--sm-success-soft);padding:8px 10px;border-radius:6px;border:1px solid var(--sm-success-border)}.sm-settingsCard{background:var(--sm-dialog-surface);border:1px solid var(--dsw-alias-border-l2,#ddd);border-radius:12px;padding:16px 20px;font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary,#111);box-sizing:border-box;width:100%}.sm-settingsHeader{display:flex;align-items:center;justify-content:space-between;margin-bottom:14px;padding-bottom:10px;border-bottom:1px solid var(--dsw-alias-border-l2,#eee)}.sm-settingsTitle{margin:0;font-size:16px;line-height:22px;font-weight:600;display:flex;align-items:center;gap:8px}.sm-settingsTag{font-size:12px;padding:2px 8px;border-radius:999px;background:var(--dsw-alias-markdown-tag,#f1f3f5);color:var(--dsw-alias-label-secondary,#666);font-family:monospace}.sm-settingsSection{margin-top:14px;padding-top:12px;border-top:1px solid var(--dsw-alias-border-l2,#eee)}.sm-settingsSectionTitle{font-size:13px;font-weight:600;color:var(--dsw-alias-label-secondary,#666);margin-bottom:8px;text-transform:uppercase;letter-spacing:.5px}.sm-settingsRow{display:flex;align-items:center;justify-content:space-between;gap:16px;min-height:36px;margin-top:8px}.sm-settingsRow:first-of-type{margin-top:0}.sm-settingsRow>span:first-child{white-space:nowrap;flex-shrink:0}.sm-settingsActions{display:flex;align-items:center;gap:8px;margin-top:10px}.sm-settingsLink{color:var(--sm-accent);text-decoration:none;font-size:12px;line-height:16px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;display:block;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.sm-settingsLink:hover{text-decoration:underline;text-underline-offset:2px}.sm-settingsCheckbox{display:inline-flex;align-items:center;gap:8px;cursor:pointer;user-select:none}.sm-settingsCheckbox input[type=\"checkbox\"]{position:relative;-webkit-appearance:none;appearance:none;width:34px;height:19px;margin:0;border-radius:999px;border:1px solid var(--dsw-alias-border-l2,#ddd);background:var(--dsw-alias-bg-layer-2,rgba(128,128,128,.25));cursor:pointer;flex:none;transition:background .18s cubic-bezier(.4,0,.2,1),border-color .18s cubic-bezier(.4,0,.2,1);box-sizing:border-box}.sm-settingsCheckbox input[type=\"checkbox\"]::after{content:\"\";position:absolute;top:2px;left:2px;width:13px;height:13px;border-radius:50%;background:var(--dsw-alias-switch-thumb,#fff);box-shadow:0 1px 2px rgba(0,0,0,.22);transition:transform .18s cubic-bezier(.4,0,.2,1)}.sm-settingsCheckbox input[type=\"checkbox\"]:checked{background:var(--sm-accent);border-color:var(--sm-accent)}.sm-settingsCheckbox input[type=\"checkbox\"]:checked::after{transform:translateX(15px)}.sm-settingsCheckbox input[type=\"checkbox\"]:hover:not(:disabled){border-color:var(--dsw-alias-border-l1,#bbb)}.sm-settingsCheckbox input[type=\"checkbox\"]:focus-visible{outline:2px solid var(--sm-accent);outline-offset:2px}.sm-settingsVersionBox{background:var(--dsw-alias-bg-layer-2,#fff);border:1px solid var(--dsw-alias-border-l2,#eee);border-radius:8px;padding:6px 12px}.sm-settingsVersionBox .sm-settingsRow{min-height:26px;margin-top:4px}.sm-settingsVersionBox .sm-settingsRow:first-of-type{margin-top:0}.sm-settingsSelect{min-height:30px;height:30px;width:280px;min-width:280px;max-width:280px;flex:0 0 280px;box-sizing:border-box;font-size:12px;line-height:20px;padding:4px 26px 4px 10px;border-radius:8px;background:var(--dsw-alias-bg-layer-2,#fff);color:var(--dsw-alias-label-primary,#111);cursor:pointer}.sm-settingsRowLeft{display:flex;flex-direction:column;align-items:flex-start;justify-content:center;gap:2px;min-width:0;flex:1 1 auto}.sm-settingsRowLeft>span:first-child{white-space:nowrap;flex-shrink:0}.sm-panelHeaderClose:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,#eee);color:var(--dsw-alias-label-primary,#111)}.sm-panelHeaderClose:disabled{opacity:.5;cursor:not-allowed}.sm-migrateCurrent{padding:8px 10px;border:1px solid var(--dsw-alias-border-l2,#ddd);border-radius:8px;background:var(--dsw-alias-bg-layer-2,#fff);font-size:13px;line-height:18px;color:var(--dsw-alias-label-primary,#111)}.sm-migrateConfirmLayer.sm-confirmDialog.sm-nativeDialogLayer{width:360px;max-width:calc(100vw - 32px);max-height:calc(100vh - 32px);inset:calc(50vh - 90px) auto auto calc(50vw + 308px)}.sm-migrateConfirmLayer.sm-confirmDialog.sm-nativeDialogLayer .sm-migrateDialog{position:relative;left:auto;top:auto;bottom:auto;transform:none;width:100%;max-width:calc(100vw - 32px);max-height:min(70vh,calc(100vh - 32px));z-index:auto;display:flex;flex-direction:column;overflow:hidden}.sm-migrateConfirmLayer .sm-migratePanel{min-width:0;max-height:calc(100vh - 120px);overflow-y:auto}.sm-migrateConfirmLayer .sm-nativeDialogButton.sm-nativeDialogConfirm:hover:not(:disabled){background-color:var(--sm-accent);color:var(--dsw-alias-label-primary-foreground,#fff);border-color:var(--sm-accent);filter:brightness(.94)}.sm-settingsSectionHeader{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px}.sm-settingsSectionHeader .sm-settingsSectionTitle{margin-bottom:0}.sm-settingsVersionActions{display:flex;align-items:center;gap:8px}.sm-settingsCheckBtn{min-height:26px;padding:2px 12px;font-size:12px;line-height:18px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,#ddd);background:transparent;color:var(--dsw-alias-label-primary,#111);cursor:pointer;white-space:nowrap}.sm-settingsCheckBtn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}.sm-settingsRowInline{justify-content:flex-start;flex-wrap:wrap;gap:8px;align-items:center}.sm-settingsProjectLeft{display:flex;flex-direction:column;align-items:flex-start;justify-content:center;gap:2px;min-width:0;flex:1 1 auto}.sm-settingsProjectLabel{display:inline-flex;align-items:center;gap:6px;color:var(--dsw-alias-label-primary,#111);font-size:13px;line-height:18px;white-space:nowrap;flex-shrink:0}.sm-settingsProjectLabel svg{color:var(--dsw-alias-label-secondary,#555);flex:none}.sm-settingsBadgeActions{display:flex;align-items:center;gap:8px;margin-left:auto;flex:0 0 280px;width:280px;min-width:280px;max-width:280px;box-sizing:border-box;justify-content:flex-end}.sm-settingsBadgeActions>*{display:inline-flex;flex:1 1 0;min-width:0}.sm-settingsBadgeLink{display:inline-flex;align-items:center;justify-content:center;gap:6px;width:100%;padding:0 10px;min-height:28px;height:28px;box-sizing:border-box;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,#ddd);background:var(--dsw-alias-markdown-tag,#f1f3f5);color:var(--dsw-alias-label-primary,#111);font-size:12px;font-weight:500;line-height:18px;text-decoration:none;cursor:pointer;white-space:nowrap;overflow:hidden;transition:background .15s,color .15s,border-color .15s}.sm-settingsBadgeLink>span{overflow:hidden;text-overflow:ellipsis;min-width:0}.sm-settingsBadgeLink:hover{background:var(--dsw-alias-interactive-bg-hover,#eee);color:var(--sm-accent);border-color:color-mix(in srgb,var(--sm-accent) 45%,var(--dsw-alias-border-l2,#ddd))}.sm-settingsBadgeLink svg{flex:none}.sm-panelFooter{display:flex;align-items:center;justify-content:space-between;gap:4px;padding:6px 12px;border-top:1px solid var(--dsw-alias-border-l2,#eee);flex:none;box-sizing:border-box}.sm-panelFooterSettings{border:0;background:transparent;padding:0}.sm-panelFooterSettings svg{fill:none}.sm-settingsDialogLayer{display:flex!important;align-items:center!important;justify-content:center!important;position:fixed;inset:0;padding:16px;box-sizing:border-box;background:transparent;border:0;box-shadow:none;z-index:10005;pointer-events:none}.sm-settingsDialogLayer .sm-nativeDialog{position:relative;width:580px;max-width:calc(100vw - 32px);height:auto;max-height:min(560px,calc(100vh - 32px));box-sizing:border-box;display:flex;flex-direction:column;background:var(--sm-dialog-fill);color:var(--dsw-alias-label-primary,#111);border:1px solid var(--dsw-alias-border-l2,#ddd);border-radius:12px;box-shadow:0 16px 48px rgba(0,0,0,.25);overflow:hidden;animation:none!important;pointer-events:auto}.sm-settingsDialog .sm-nativeDialogHeader{position:relative;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:12px 16px;border-bottom:1px solid var(--dsw-alias-border-l2,#eee);flex:none;height:46px;min-height:46px;max-height:46px;box-sizing:border-box}.sm-settingsDialog .sm-nativeDialogTitle{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);margin:0;font-size:15px;line-height:20px;font-weight:600;text-align:center;width:auto;max-width:calc(100% - 80px);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;z-index:0}.sm-settingsDialog .sm-nativeDialogHeader .sm-panelHeaderClose{position:relative;z-index:1;margin-left:auto}.sm-settingsDialogBody{flex:1 1 auto;min-height:0;overflow:auto;scrollbar-gutter:stable;padding:12px 16px}.sm-settingsDialog .sm-settingsCard{border:0;padding:0;background:transparent;border-radius:0}.sm-settingsDialog .sm-settingsSection:first-child{margin-top:0;padding-top:0;border-top:0}.sm-tooltip{z-index:1100!important;box-shadow:none!important;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.15))!important;filter:none!important}",

      // Issue #23 — dialog opacity.
      //
      // The fill is the DSH surface token itself, with the user's opacity used
      // only as that token's weight inside color-mix(). At the default 100%
      // the mix is `color-mix(in srgb, <token> 100%, transparent)`, which
      // reproduces the token VERBATIM -- including whatever alpha the token (or
      // a theme that republished it) already carries. The plugin therefore
      // never forces an originally translucent DSH surface opaque, and only
      // adds translucency when the user lowers the slider.
      //
      // Only the dialog *fill* is affected, so text, buttons, icons, borders
      // and hover states stay fully opaque, and inside controls read their own
      // DSH tokens rather than inheriting this setting. The static --sm-dialog-
      // surface-fallback below is used only when the DSH token is missing; the
      // plugin detects and names no theme plugin at all.
      ":root{--sm-dialog-opacity:100%}",
      ":root{--sm-accent:color-mix(in srgb,var(--dsw-alias-state-business-primary,#356ae6) 68%,var(--dsw-alias-label-secondary,#666));--sm-accent-hover:color-mix(in srgb,var(--dsw-alias-state-business-primary,#356ae6) 80%,var(--dsw-alias-label-secondary,#666));--sm-accent-soft:color-mix(in srgb,var(--sm-accent) 10%,transparent);--sm-danger:color-mix(in srgb,var(--dsw-alias-state-error-primary,#d92d20) 76%,var(--dsw-alias-label-secondary,#666));--sm-danger-hover:color-mix(in srgb,var(--dsw-alias-state-error-primary,#d92d20) 86%,var(--dsw-alias-label-secondary,#666));--sm-danger-soft:color-mix(in srgb,var(--sm-danger) 9%,transparent);--sm-danger-border:color-mix(in srgb,var(--sm-danger) 28%,transparent);--sm-warn:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#f59e0b) 72%,var(--dsw-alias-label-secondary,#666));--sm-warn-label:color-mix(in srgb,var(--dsw-alias-state-warn-label,#dd8629) 76%,var(--dsw-alias-label-secondary,#666));--sm-warn-soft:color-mix(in srgb,var(--sm-warn) 10%,transparent);--sm-warn-border:color-mix(in srgb,var(--sm-warn) 26%,transparent);--sm-success:color-mix(in srgb,var(--dsw-alias-state-success-primary,#22c55e) 72%,var(--dsw-alias-label-secondary,#666));--sm-success-soft:color-mix(in srgb,var(--sm-success) 10%,transparent);--sm-success-border:color-mix(in srgb,var(--sm-success) 26%,transparent)}",
      "html[data-sm-theme=light]{--sm-dialog-surface-fallback:#fff}",
      "html[data-sm-theme=dark]{--sm-dialog-surface-fallback:#1f1f23}",
      // Native UA chrome (a <select> dropdown list, scrollbars, checkbox
      // internals) is painted by the browser, not by DSH tokens. DSH owns the
      // palette for it: ui-layout's ThemePresenter subscribes to the official
      // `theme/change` event and writes `documentElement.style.colorScheme`
      // ("html { color-scheme } for native UA chrome"), which every plugin
      // surface inherits. The plugin must NOT override it -- an earlier revision
      // forced `color-scheme` from this plugin's own theme mirror and could then
      // pin the native chrome to the opposite scheme (dark dropdown lists in
      // light mode) while the tokens had already moved on. DSH stays the single
      // authority; the plugin only themes the list *items*, which is something
      // color-scheme alone does not cover.
      // The items use the *layer-3* surface, not the control's layer-2: a
      // floating list must stay opaque, and a theme may give layer-2 an alpha,
      // which composites over the UA's default popup backdrop and still reads as
      // white. layer-3 is opaque in DSH's palette (#fff light / #353638 dark)
      // and sits above the dialog (layer-1) and the control (layer-2). The
      // checked row is marked with the accent text colour instead of a fill so
      // no translucent token can wash it out either.
      ".sm-panelDialog option,.sm-nativeDialog option,.sm-settingsCard option,.sm-headerMenu option{background-color:var(--dsw-alias-bg-layer-3,#fff);color:var(--dsw-alias-label-primary,#111)}",
      ".sm-panelDialog option:checked,.sm-nativeDialog option:checked,.sm-settingsCard option:checked,.sm-headerMenu option:checked{background-color:var(--dsw-alias-bg-layer-3,#fff);color:var(--sm-accent)}",
      ".sm-panelDialog option:disabled,.sm-nativeDialog option:disabled,.sm-settingsCard option:disabled,.sm-headerMenu option:disabled{color:var(--dsw-alias-label-tertiary,#888)}",
      ".sm-nativeDialog,.sm-panelDialog,.sm-migrateDialog,.sm-settingsCard{--sm-dialog-surface:var(--dsw-alias-bg-layer-1,var(--sm-dialog-surface-fallback,#fff));--sm-dialog-fill:color-mix(in srgb,var(--sm-dialog-surface) var(--sm-dialog-opacity,100%),transparent)}",
      ".sm-settingsSlider{display:flex;align-items:center;gap:8px;flex:0 0 280px;width:280px;min-width:280px;max-width:280px;box-sizing:border-box;justify-content:flex-end}",
      ".sm-settingsCard{container:sm-settings / inline-size}.sm-settingsCard .sm-updateStatusBox{height:auto;white-space:normal;overflow-wrap:anywhere}",
      "@container sm-settings (max-width:420px){.sm-settingsRow,.sm-settingsSectionHeader,.sm-settingsVersionActions,.sm-settingsTitle{flex-wrap:wrap;row-gap:6px}.sm-settingsSelect,.sm-settingsSlider,.sm-settingsBadgeActions{flex:1 1 100%;width:100%;min-width:0;max-width:100%}.sm-settingsRowLeft>span:first-child,.sm-settingsRow>span:first-child{white-space:normal}}",
      ".sm-settingsRange{--sm-range-fill:var(--sm-accent);flex:1 1 auto;min-width:70px;height:18px;margin:0;padding:0;background:transparent;appearance:none;-webkit-appearance:none;cursor:pointer;outline:none}",
      ".sm-settingsRange:hover:not(:disabled),.sm-settingsRange:focus-visible:not(:disabled){--sm-range-fill:var(--sm-accent-hover)}",
      ".sm-settingsRange::-webkit-slider-runnable-track{height:4px;border-radius:999px;background:linear-gradient(to right,var(--sm-range-fill) 0%,var(--sm-range-fill) var(--sm-range-pct,100%),var(--dsw-alias-border-l2,#d8dce3) var(--sm-range-pct,100%),var(--dsw-alias-border-l2,#d8dce3) 100%)}",
      ".sm-settingsRange::-webkit-slider-thumb{-webkit-appearance:none;appearance:none;box-sizing:border-box;width:12px;height:12px;margin-top:-4px;border-radius:50%;background:var(--dsw-alias-switch-thumb,#fff);border:1.5px solid var(--sm-range-fill);box-shadow:0 1px 2px rgba(0,0,0,.18);transition:transform .12s ease,border-color .15s ease,box-shadow .15s ease}",
      ".sm-settingsRange:hover:not(:disabled)::-webkit-slider-thumb{transform:scale(1.1);box-shadow:0 0 0 3px color-mix(in srgb,var(--sm-accent) 16%,transparent)}",
      ".sm-settingsRange:active:not(:disabled)::-webkit-slider-thumb,.sm-settingsRange:focus-visible:not(:disabled)::-webkit-slider-thumb{transform:scale(1.14);box-shadow:0 0 0 4px color-mix(in srgb,var(--sm-accent) 22%,transparent)}",
      ".sm-settingsRange::-moz-range-track{height:4px;border-radius:999px;border:0;background:var(--dsw-alias-border-l2,#d8dce3)}",
      ".sm-settingsRange::-moz-range-progress{height:4px;border-radius:999px;background:var(--sm-range-fill)}",
      ".sm-settingsRange::-moz-range-thumb{box-sizing:border-box;width:12px;height:12px;border-radius:50%;background:var(--dsw-alias-switch-thumb,#fff);border:1.5px solid var(--sm-range-fill);box-shadow:0 1px 2px rgba(0,0,0,.18);transition:transform .12s ease,border-color .15s ease,box-shadow .15s ease}",
      ".sm-settingsRange:hover:not(:disabled)::-moz-range-thumb{transform:scale(1.1);box-shadow:0 0 0 3px color-mix(in srgb,var(--sm-accent) 16%,transparent)}",
      ".sm-settingsRange:active:not(:disabled)::-moz-range-thumb,.sm-settingsRange:focus-visible:not(:disabled)::-moz-range-thumb{transform:scale(1.14);box-shadow:0 0 0 4px color-mix(in srgb,var(--sm-accent) 22%,transparent)}",
      ".sm-settingsRange:disabled{cursor:not-allowed;opacity:.5}",
      ".sm-settingsRangeValue{min-width:38px;text-align:right;font-size:12px;line-height:18px;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-secondary,#666);flex-shrink:0}",
      ".sm-settingsResetBtn{min-height:28px;height:28px;padding:2px 10px;font-size:12px;line-height:18px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,#ddd);background:transparent;color:var(--dsw-alias-label-secondary,#666);cursor:pointer;white-space:nowrap;flex:0 0 auto;box-sizing:border-box}",
      ".sm-settingsResetBtn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary,#111)}",
      ".sm-settingsResetBtn:disabled{opacity:.5;cursor:not-allowed}",
      ".sm-settingsHint{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary,#888)}.sm-settingsHintInline{margin-left:0;font-weight:normal}",

      // DSH's own theme is the single source of colour. Every rule above reads
      // --dsw-alias-* tokens directly and none of them is redefined here: the
      // plugin only *reads* DSH's theme, so a theme (or a third-party theme
      // plugin) that republishes those tokens is picked up automatically.
      // The only thing these two rules still provide is the token-less
      // fallback surface colour required by the dialog-opacity fill. The
      // light/dark state itself is mirrored onto <html data-sm-theme> by
      // smApplyTheme(), which reads body[data-ds-dark-theme].
      "[data-sm-theme=light] .sm-nativeDialog,[data-sm-theme=light] .sm-panelDialog,[data-sm-theme=light] .sm-migrateDialog,[data-sm-theme=light] .sm-settingsCard{--sm-dialog-surface-fallback:#fff}",
      "[data-sm-theme=dark] .sm-nativeDialog,[data-sm-theme=dark] .sm-panelDialog,[data-sm-theme=dark] .sm-migrateDialog,[data-sm-theme=dark] .sm-settingsCard{--sm-dialog-surface-fallback:#1f1f23}",
      ".sm-panelDialog{max-height:min(640px,calc(100vh - 32px))}.sm-panelDialog .sm-panel{min-width:0;overflow:hidden}",
      ".sm-panelTools{display:flex;flex-direction:column;gap:8px;flex:none;padding:2px 0 6px}",
      ".sm-queryInput,.sm-viewSelect{box-sizing:border-box;width:100%;min-width:0;height:32px;padding:5px 9px;border:1px solid var(--dsw-alias-border-l2,#ddd);border-radius:8px;background:var(--dsw-alias-bg-layer-2,#fff);color:var(--dsw-alias-label-primary,#111);font:inherit;font-size:12px;line-height:20px;transition:border-color .15s ease,box-shadow .15s ease}",
      ".sm-searchWrap{position:relative;display:flex;align-items:center;width:100%}",
      ".sm-searchIcon{position:absolute;left:10px;display:inline-flex;align-items:center;justify-content:center;color:var(--dsw-alias-label-tertiary,#888);pointer-events:none}",
      ".sm-searchWrap .sm-queryInput{padding-left:30px;padding-right:28px}",
      ".sm-queryInput::-webkit-search-cancel-button{-webkit-appearance:none;appearance:none}",
      ".sm-searchClear{position:absolute;right:6px;width:20px;height:20px;padding:0;border:0;border-radius:4px;background:transparent;color:var(--dsw-alias-label-tertiary,#888);display:inline-flex;align-items:center;justify-content:center;cursor:pointer;transition:background .12s,color .12s}",
      ".sm-searchClear:hover,.sm-searchClear:focus-visible{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary,#111);outline:none}",
      ".sm-viewSelect,.sm-settingsSelect,.sm-wsSortSelect,.sm-prioritySelectInline,.sm-panelDialog select,.sm-nativeDialog select,.sm-settingsCard select{box-sizing:border-box!important;appearance:none;-webkit-appearance:none;-moz-appearance:none;border:1px solid var(--dsw-alias-border-l2,#ddd)!important;border-radius:8px!important;background-color:var(--dsw-alias-bg-layer-2,#fff)!important;color:var(--dsw-alias-label-primary,#111)!important;background-image:url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='10' viewBox='0 0 24 24' fill='none' stroke='%23888888' stroke-width='2.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E\")!important;background-repeat:no-repeat!important;background-position:right 8px center!important;background-size:10px 10px!important;padding-right:26px!important;cursor:pointer!important;outline:none!important;font:inherit;transition:border-color .15s ease,box-shadow .15s ease!important}",
      ".sm-viewSelect:hover:not(:disabled),.sm-settingsSelect:hover:not(:disabled),.sm-wsSortSelect:hover:not(:disabled),.sm-prioritySelectInline:hover:not(:disabled),.sm-panelDialog select:hover:not(:disabled),.sm-nativeDialog select:hover:not(:disabled),.sm-settingsCard select:hover:not(:disabled){border-color:var(--dsw-alias-border-l1,#aaa)!important}",
      ".sm-queryInput::placeholder{color:var(--dsw-alias-label-tertiary,#888)}.sm-queryInput:focus-visible,.sm-viewSelect:focus-visible,.sm-settingsSelect:focus-visible,.sm-wsSortSelect:focus-visible,.sm-prioritySelectInline:focus-visible,.sm-panelDialog select:focus-visible,.sm-nativeDialog select:focus-visible,.sm-settingsCard select:focus-visible,.sm-resetFilters:focus-visible,.sm-emptyResetBtn:focus-visible{outline:2px solid var(--sm-accent)!important;outline-offset:1px!important}.sm-viewSelect:disabled,.sm-settingsSelect:disabled,.sm-wsSortSelect:disabled,.sm-prioritySelectInline:disabled,.sm-panelDialog select:disabled,.sm-nativeDialog select:disabled,.sm-settingsCard select:disabled{opacity:.5!important;cursor:not-allowed!important}",
      ".sm-selectExpanded{border-color:var(--sm-accent)!important;box-shadow:0 0 0 1px var(--sm-accent)!important;background-image:url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='10' viewBox='0 0 24 24' fill='none' stroke='%234469bd' stroke-width='2.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m18 15-6-6-6 6'/%3E%3C/svg%3E\")!important}",
      ".sm-customSelectMenu{position:fixed;z-index:100030;box-sizing:border-box;min-width:120px;max-height:260px;overflow-y:auto;overflow-x:hidden;padding:4px;background:var(--dsw-alias-bg-layer-3,var(--dsw-alias-bg-layer-2,#fff));border:1px solid var(--dsw-alias-border-l2,#ddd);border-radius:8px;box-shadow:none!important;font-family:inherit;font-size:12px;line-height:18px;color:var(--dsw-alias-label-primary,#111);user-select:none;scrollbar-width:thin;scrollbar-color:var(--dsw-alias-scrollbar-bg-l1,var(--dsw-alias-border-l1,rgba(128,128,128,.3))) transparent}.sm-customSelectMenu-dropUp{box-shadow:none!important}.sm-customSelectOption{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 10px;border-radius:6px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-primary,#111);cursor:pointer;white-space:nowrap;user-select:none;transition:background-color .1s ease,color .1s ease}.sm-customSelectOption:hover:not(.sm-customSelectOptionDisabled){background-color:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.05))}.sm-customSelectOptionSelected{background-color:var(--dsw-alias-interactive-bg-active,rgba(53,106,230,.08));color:var(--sm-accent);font-weight:500}.sm-customSelectOptionDisabled{opacity:.45;cursor:not-allowed;color:var(--dsw-alias-label-tertiary,#888)!important}.sm-customSelectOptionLabel{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1 1 auto}.sm-customSelectOptionCheck{font-size:11px;font-weight:bold;color:var(--sm-accent);margin-left:6px;flex-shrink:0}",
      ".sm-wsSortSelect,.sm-prioritySelectInline,.sm-panelSelects .sm-viewSelect{pointer-events:none!important}",
      ".sm-wsSortField,.sm-annotationPriority,.sm-viewField,.sm-moveSection,.sm-settingsRow{cursor:pointer}",
      ".sm-panelSelects{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px}.sm-panelSelects .sm-viewField>span{display:none}.sm-panelSelects .sm-viewField .sm-viewSelect{font-size:11px;padding:4px 24px 4px 8px;height:28px;line-height:18px;background-position:right 6px center}.sm-viewField{display:flex;flex-direction:column;gap:3px;min-width:0;color:var(--dsw-alias-label-secondary,#666);font-size:11px;line-height:16px}.sm-wsSortField{display:inline-flex;margin:0;vertical-align:middle}.sm-wsSortSelect{height:28px;font-size:11px;padding:3px 24px 3px 8px;width:auto;min-width:120px;border-radius:8px;line-height:18px;background-position:right 6px center;cursor:pointer}",
      ".sm-filterBar{display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap}.sm-resultSummary{display:flex;align-items:center;gap:8px;flex-wrap:nowrap;flex:none;min-height:20px;line-height:20px;font-size:11px;color:var(--dsw-alias-label-tertiary,#888);box-sizing:border-box}.sm-resultSummary>.sm-emptyResetBtn{margin-top:0;white-space:nowrap;flex:none}.sm-resetFilters{padding:0 4px;height:20px;line-height:20px;border:0;background:none;color:var(--sm-accent);font:inherit;font-size:11px;cursor:pointer;display:inline-flex;align-items:center;white-space:nowrap;border-radius:4px;box-sizing:border-box}.sm-resetFilters:hover{text-decoration:underline}.sm-workspaceNotice{display:flex;gap:8px;align-items:center;font-size:12px;color:var(--dsw-alias-label-secondary,#666)}",
      "@media(max-width:540px){.sm-panelSelects{grid-template-columns:minmax(0,1fr)}.sm-panelDialog .sm-row{height:auto;min-height:36px;flex-shrink:0;flex-wrap:wrap;padding:6px 8px}.sm-panelDialog .sm-rowMain{flex-basis:100%}.sm-panelDialog .sm-rowActions{width:100%;min-width:0;flex:1 1 100%;justify-content:flex-start}}",
      ".sm-panelDialog:not(.sm-annotationSurface){position:fixed;inset:0;margin:auto;transform:none;width:680px;height:560px;max-height:calc(100vh - 32px)}.sm-panelDialog .sm-row{flex-shrink:0;padding:5px 8px}.sm-panelDialog .sm-rowMain{flex:1 1 200px;flex-direction:column;gap:4px}.sm-panelDialog .sm-rowActions{max-width:100%}.sm-rowSecondary{display:flex;flex-wrap:nowrap;align-items:center;gap:6px;min-width:0;line-height:18px}.sm-rowBadges{display:flex;align-items:center;gap:5px;min-width:0;flex:1 1 auto;flex-wrap:wrap;font-size:11px;line-height:18px}.sm-rowMeta{color:var(--dsw-alias-label-tertiary,#888);font-size:11px;line-height:18px;white-space:nowrap;text-overflow:ellipsis;overflow:hidden;flex:none}.sm-rowAnnotations{display:flex;align-items:center;gap:5px;min-width:0;font-size:10px;line-height:16px}",
      // .sm-markIcon.sm-markOn keeps !important because the generic
      // `.sm-panelDialog .sm-rowActions .sm-rowBtn` colour rule (3 classes)
      // outranks this 2-class selector; it overrides the plugin's own rule,
      // not DSH's theme. The .sm-priority-1/2 colours below are plugin
      // semantics (priority levels have no DSH token); they and their dark
      // branch are the only intentional data-driven theme branch left.
      ".sm-markIcon{min-width:25px;padding-left:5px;padding-right:5px;font-size:15px}.sm-markIcon.sm-markOn{color:var(--sm-accent)!important;box-shadow:none}.sm-priorityBadge{padding:0 5px;border-radius:4px;background:var(--dsw-alias-markdown-tag,#f1f3f5);color:var(--dsw-alias-label-secondary,#666)}.sm-priority-1{color:#b44c26;background:rgba(180,76,38,.11)}.sm-priority-2{color:#9a6c1f;background:rgba(154,108,31,.11)}.sm-priority-3{background:transparent;color:var(--dsw-alias-label-tertiary,#888);border:1px solid var(--dsw-alias-border-l2,#ddd);opacity:.72}",
      "[data-sm-theme=dark] .sm-priority-1{color:#e5a67c}[data-sm-theme=dark] .sm-priority-2{color:#e2c885}",
      ".sm-tagChip,.sm-noteBadge{max-width:88px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;border:0;border-radius:4px;background:var(--dsw-alias-markdown-tag,#f1f3f5);color:var(--dsw-alias-label-secondary,#666);font:inherit;line-height:16px;padding:0 5px;cursor:pointer}.sm-noteBadge{background:transparent;display:inline-flex;align-items:center;justify-content:center;padding:1px 4px;height:16px;box-sizing:border-box}.sm-tagChip:hover,.sm-noteBadge:hover{color:var(--sm-accent)}",
      ".sm-markFilters{display:flex;flex-wrap:wrap;align-items:center;gap:8px}.sm-markFiltersGroup{display:flex;flex-wrap:wrap;align-items:center;gap:6px}.sm-markFiltersSpacer{flex:1 1 auto;min-width:12px}.sm-markFilterToggle{height:28px;padding:3px 10px;white-space:nowrap}.sm-markFilterToggle:disabled{opacity:.5;cursor:not-allowed}.sm-bulkSelectBtn{height:28px;padding:3px 10px;white-space:nowrap}.sm-bulkSelectBtn:disabled{opacity:.5;cursor:not-allowed}.sm-segmentedGroup{display:inline-flex;align-items:center;height:28px;box-sizing:border-box;padding:2px;gap:2px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,#ddd);background:var(--dsw-alias-bg-layer-2,rgba(128,128,128,.1))}.sm-panelDialog .sm-segmentedGroup .sm-filterBtn{height:22px;min-height:22px;padding:0 9px;border:0;border-radius:6px;background:transparent}.sm-panelDialog .sm-segmentedGroup .sm-filterBtn:hover:not(:disabled):not(.sm-on){color:var(--dsw-alias-label-primary,#111);background:var(--dsw-alias-interactive-bg-hover)}.sm-panelDialog .sm-segmentedGroup .sm-filterBtn.sm-on{background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#111);box-shadow:0 1px 2px rgba(0,0,0,.1)}.sm-panelDialog .sm-filterBtn.sm-filterAccent.sm-on{background:var(--sm-accent-soft);color:var(--sm-accent);border-color:color-mix(in srgb,var(--sm-accent) 38%,transparent)}.sm-filterBtnIcon{display:inline-flex;align-items:center;justify-content:center;width:13px;height:13px;margin-right:4px;flex:none}.sm-filterBtnIcon svg{width:13px;height:13px;display:block}",
      // Layering contract (do not raise these above 1100).
      // DSH's own scale is: 1000 = modal backdrop / full-viewport overlay,
      // 1100 = floating tier shared by menus, popovers, dialogs AND the
      // Tooltip bubble this plugin renders through renderTip(). DSH's Tooltip
      // bubble has a hard-coded z-index (100 inline, 1100 when portaled) and
      // exposes no class hook, so a plugin surface stacked above 1100 always
      // hides its own tooltips.
      // The plugin therefore keeps its two document-level layers inside the
      // 1000..1100 gap -- the panel at 1020 and this overlay root at 1050 --
      // and everything portaled into this root is relative to its context.
      "#dsh-session-manager-overlay-root{position:fixed!important;inset:0!important;width:100%!important;height:100%!important;z-index:1050!important;pointer-events:none!important;overflow:visible!important}.sm-annotationDialog.sm-nativeDialogLayer{position:fixed;display:block;pointer-events:none;z-index:100002;background:transparent}.sm-annotationDialog .sm-nativeDialogBackdrop{display:none}.sm-annotationDialog.sm-annotationDialog-anchored.sm-nativeDialogLayer,.sm-confirmDialog.sm-confirmDialog-anchored.sm-nativeDialogLayer,.sm-bulkDialog.sm-bulkDialog-anchored.sm-nativeDialogLayer{inset:auto;background:transparent}.sm-annotationDialog.sm-confirmDialog.sm-nativeDialogLayer:not(.sm-annotationDialog-anchored){inset:50% auto auto calc(50vw + 308px);transform:translateY(-50%);max-height:calc(100vh - 32px)}.sm-panelDialog.sm-annotationSurface{position:absolute;width:360px;max-height:min(680px,calc(100vh - 32px));pointer-events:auto;z-index:100003;box-shadow:0 16px 48px rgba(0,0,0,.25)}.sm-panelDialog.sm-annotationSurface.sm-annotationSurface-anchored{position:relative;transform:none;left:auto;top:auto;margin:0}.sm-annotationCloseHint{margin:0 16px 8px;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}",
      ".sm-annotationBody{padding:14px 16px;display:flex;flex-direction:column;gap:12px;min-height:0;overflow:auto;flex:1 1 auto}.sm-annotationTarget{font-size:12px;line-height:18px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary,#666)}.sm-annotationChecks{display:grid;grid-template-columns:auto 1fr;column-gap:14px;row-gap:4px;align-items:center;font-size:13px}.sm-annotationChecks input[type=\"checkbox\"]{accent-color:var(--sm-accent)}.sm-annotationChecks>label{display:flex;gap:6px;align-items:center;cursor:pointer}.sm-annotationChecks .sm-annotationPriority{display:inline-flex;align-items:center;gap:6px;font-size:13px;line-height:18px;color:inherit}.sm-annotationChecks .sm-prioritySelectInline{height:26px;padding:2px 24px 2px 8px;font-size:12px;line-height:18px;min-width:104px;width:auto;border-radius:8px!important;background-position:right 6px center!important;color:var(--dsw-alias-label-primary,#111)}.sm-annotationChecks>small{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary,#888);justify-self:start}.sm-annotationHint,.sm-annotationBody small{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary,#888)}",
      ".sm-noteInput{box-sizing:border-box;width:100%;min-height:60px;resize:vertical;border:1px solid var(--dsw-alias-border-l2,#ddd);border-radius:7px;padding:8px;background:var(--dsw-alias-bg-layer-2,#fff);color:var(--dsw-alias-label-primary,#111);font:inherit;font-size:13px;line-height:19px}.sm-noteInput:focus-visible{outline:2px solid var(--sm-accent);outline-offset:2px}.sm-markConflict{display:flex;flex-direction:column;gap:5px;font-size:12px;padding:8px;border:1px solid var(--dsw-alias-border-l2,#ddd);border-radius:6px}.sm-fieldWithClear .sm-fieldRow{position:relative;display:flex;align-items:flex-start;gap:4px}.sm-fieldRow .sm-queryInput{flex:1 1 auto;min-width:0}.sm-fieldRowNote{align-items:stretch}.sm-fieldClear{position:absolute;top:5px;right:6px;width:22px;height:22px;border:0;background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer;border-radius:4px;font-size:14px;line-height:18px;display:inline-flex;align-items:center;justify-content:center;padding:0}.sm-fieldClear:hover,.sm-fieldClear:focus-visible{color:var(--sm-accent);background:var(--dsw-alias-interactive-bg-hover);outline:none}.sm-fieldClearNote{top:6px}.sm-importGroup{display:flex;flex-direction:column;gap:8px;padding:12px 16px;border-top:1px solid var(--dsw-alias-border-l2,#eee);background:color-mix(in srgb,var(--dsw-alias-bg-layer-2,#f5f5f5) 55%,transparent)}.sm-importGroupHeader{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:20px}.sm-importLabel{color:var(--dsw-alias-label-secondary,#666);font-size:11px;line-height:16px}.sm-importGroupButtons{display:flex;align-items:center;gap:6px;flex:none}.sm-importBtn{cursor:pointer;color:var(--dsw-alias-label-primary,#111);background:transparent;border:1px solid var(--dsw-alias-border-l2,#ddd);border-radius:8px;min-height:28px;padding:3px 14px;font-size:12px;line-height:20px;text-align:center}.sm-importBtn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}.sm-importBtn:disabled{opacity:.5;cursor:not-allowed}.sm-importStatus{margin:0;padding:8px 10px;font-size:12px;line-height:18px;background:var(--sm-accent-soft);color:var(--dsw-alias-label-secondary);border-radius:6px;white-space:pre-wrap;word-break:break-word}",
      ".sm-markFilters:not(.sm-wsFilters)>.sm-markFiltersSpacer{min-width:0}.sm-markFilters:not(.sm-wsFilters)>.sm-markFiltersGroup:last-child{margin-inline-start:auto}",
      ".sm-panelDialog .sm-panel:has([data-sm-run-labels]){scrollbar-gutter:stable}",
      ".sm-markFilters:not(.sm-wsFilters)+.sm-resultSummary{height:26px}.sm-markFilters:not(.sm-wsFilters)+.sm-resultSummary>span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-variant-numeric:tabular-nums}",
      ".sm-panelDialog .sm-markFilters:not(.sm-wsFilters) .sm-filterBtn{font-weight:400;transition-property:color,background-color,border-color,box-shadow}",
      // An invisible grid item reserves the widest localized label from the
      // first render. Each line contributes width without adding row height.
      ".sm-panelDialog .sm-filterBtn:is([data-sm-exit-label],[data-sm-run-labels]){display:inline-grid;place-items:center}.sm-filterBtn:is([data-sm-exit-label],[data-sm-run-labels])>span,.sm-filterBtn:is([data-sm-exit-label],[data-sm-run-labels])::after{grid-area:1/1}",
      ".sm-filterBtn[data-sm-exit-label]::after{content:attr(data-sm-exit-label)}.sm-filterBtn[data-sm-run-labels]::after{content:attr(data-sm-run-labels);white-space:pre}.sm-filterBtn:is([data-sm-exit-label],[data-sm-run-labels])::after{visibility:hidden;pointer-events:none;line-height:0}",
      ".sm-bulkBar{box-sizing:border-box;display:grid;grid-template-columns:repeat(5,minmax(0,1fr));align-items:stretch;gap:7px;padding:8px 10px;border:1px solid var(--dsw-alias-border-l2,#ddd);border-radius:10px;background:var(--dsw-alias-bg-layer-2,#fff)}",
      ".sm-bulkBar .sm-bulkSummary{grid-column:1/-1;display:flex;align-items:center;flex-wrap:wrap;gap:6px;color:var(--dsw-alias-label-primary,#111);font-size:12px;line-height:18px;font-weight:500}.sm-bulkSummary>span{margin-inline-end:4px;white-space:nowrap}",
      "",
      ".sm-panelDialog button,.sm-panelDialog a,.sm-panelHeaderGithub,.sm-panelHeaderWhale,.sm-panelHeaderClose,.sm-headerBtn,.sm-headerMenuItem,.sm-updateDialog button,.sm-settingsCard button,.sm-settingsCard a,.sm-rowBtn,.sm-bulkBtn{outline:none;box-shadow:none;-webkit-appearance:none;-moz-appearance:none;appearance:none}.sm-panelDialog button:hover,.sm-panelDialog a:hover,.sm-panelHeaderGithub:hover,.sm-panelHeaderWhale:hover,.sm-panelHeaderClose:hover,.sm-headerBtn:hover,.sm-headerMenuItem:hover,.sm-updateDialog button:hover,.sm-settingsCard button:hover,.sm-rowBtn:hover,.sm-bulkBtn:hover{outline:none;box-shadow:none}",
      ".sm-bulkBar .sm-bulkBtn{cursor:pointer;color:var(--dsw-alias-label-secondary,#666);background:transparent;border:1px solid var(--dsw-alias-border-l2,#ddd);border-radius:8px;min-width:0;min-height:30px;padding:4px 3px;font:inherit;font-size:12px;line-height:16px;display:inline-flex;align-items:center;justify-content:center;gap:4px;white-space:normal;overflow-wrap:anywhere;text-align:center;transition:background .12s,color .12s,border-color .12s}",
      ".sm-bulkBar .sm-bulkBtn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary,#111)}",
      ".sm-bulkBar .sm-bulkBtn:disabled{opacity:.5;cursor:not-allowed}",
      ".sm-bulkBar .sm-bulkBtn:focus-visible{outline:2px solid var(--sm-accent);outline-offset:-2px}",
      ".sm-bulkPair,.sm-bulkSpacer{display:flex;align-items:stretch;min-width:0;border:1px solid var(--dsw-alias-border-l2,#ddd);border-radius:8px;overflow:hidden}.sm-bulkSpacer{opacity:.4;pointer-events:none}",
      ".sm-bulkPair .sm-bulkBtn{border:none;border-radius:0;min-height:28px;flex:1 1 0}.sm-bulkPair .sm-bulkBtn:last-child{color:var(--dsw-alias-label-secondary,#666)}",
      ".sm-bulkDivider{align-self:center;pointer-events:none;flex:none;width:1px;height:16px;background:var(--dsw-alias-label-tertiary,#999);opacity:.55}",
      ".sm-panelDialog:has(.sm-bulkBar) .sm-panel{overflow-y:auto;max-height:none}.sm-panelDialog:has(.sm-bulkBar) .sm-list{min-height:96px}.sm-bulkBar{flex:none}",
      "@media(min-width:541px) and (max-width:660px){.sm-bulkBar:is(:lang(en),:lang(ru)){gap:4px;padding-inline:6px}.sm-bulkBar:is(:lang(en),:lang(ru)) .sm-bulkBtn{font-size:11px;padding-inline:1px}}",
      "@media(max-width:540px){.sm-panelDialog:has([data-sm-exit-label]){height:min(760px,calc(100vh - 32px))}.sm-panelDialog:has([data-sm-exit-label]) .sm-panel{max-height:none;overflow-y:auto}.sm-bulkBar{grid-template-columns:repeat(2,minmax(0,1fr));gap:4px;padding:6px}.sm-bulkSpacer{display:none}.sm-bulkBar .sm-bulkPair:nth-child(6){grid-column:1/-1}}",
      ".sm-bulkBar .sm-bulkBtnDanger{color:var(--sm-danger);background:var(--sm-danger-soft);border-color:color-mix(in srgb,var(--sm-danger) 45%,transparent)}",
      ".sm-bulkBar .sm-bulkBtnDanger:hover:not(:disabled){color:var(--dsw-alias-label-primary-foreground,#fff);background:var(--sm-danger);border-color:var(--sm-danger)}",
      "",
      ".sm-bulkRowCheckbox{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;flex:none}",
      ".sm-bulkRowCheckbox input{width:14px;height:14px;cursor:pointer;margin:0;accent-color:var(--sm-accent)}",
      ".sm-bulkRowCheckbox input:disabled{cursor:not-allowed}",
      ".sm-rowBulkSelected{border-color:var(--sm-accent);background:var(--sm-accent-soft)}",
      ".sm-bulkDialog.sm-nativeDialogLayer{position:fixed;left:calc(50vw + 184px);top:calc(50vh - 90px);width:360px;max-width:calc(100vw - 32px);max-height:calc(100vh - 32px);display:block;align-items:initial;justify-content:initial;box-sizing:border-box;background:transparent;border:0;box-shadow:none;padding:0;inset:calc(50vh - 90px) auto auto calc(50vw + 308px);z-index:10002}.sm-bulkDialog.sm-nativeDialogLayer .sm-nativeDialogBackdrop{display:none}.sm-bulkDialog.sm-nativeDialogLayer .sm-nativeDialog{position:relative;left:auto;top:auto;transform:none;width:auto;max-width:calc(100vw - 32px);max-height:calc(100vh - 32px);display:flex;flex-direction:column;box-sizing:border-box;background:var(--sm-dialog-fill);color:var(--dsw-alias-label-primary,#111);border:1px solid var(--dsw-alias-border-l2,#ddd);border-radius:12px;box-shadow:0 16px 48px rgba(0,0,0,.25);padding:0;overflow:hidden;animation:sm-confirmPop .14s ease-out}.sm-bulkDialog .sm-nativeDialogHeader{padding:10px 16px;border-bottom:1px solid var(--dsw-alias-border-l2,#eee);flex:none;position:relative;display:flex;align-items:center;justify-content:center;min-height:44px;box-sizing:border-box}.sm-bulkDialog .sm-nativeDialogTitle{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);margin:0;font-size:14px;line-height:20px;font-weight:600;text-align:center;width:auto;max-width:calc(100% - 32px);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.sm-bulkDialog .sm-nativeDialogBody{padding:12px 16px;display:flex;flex-direction:column;gap:10px;font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary,#111);min-height:0;max-height:calc(100vh - 120px);overflow-y:auto}.sm-bulkDialog .sm-nativeDialogFooter{padding:10px 16px;display:flex;flex-wrap:wrap;justify-content:space-between;gap:6px}.sm-bulkDialog .sm-nativeDialogButton{min-height:28px;padding:3px 14px;font-size:12px;line-height:20px;border:1px solid var(--dsw-alias-border-l2,#ddd);border-radius:8px;cursor:pointer;background:transparent;color:var(--dsw-alias-label-primary,#111);text-align:center}.sm-bulkDialog .sm-nativeDialogConfirm{background:var(--sm-accent);color:var(--dsw-alias-label-primary-foreground,#fff);border-color:var(--sm-accent)}.sm-bulkDialog .sm-nativeDialogConfirm:hover:not(:disabled){filter:brightness(.94)}.sm-bulkDialog .sm-nativeDialogDanger{background:var(--sm-danger);color:var(--dsw-alias-label-primary-foreground,#fff);border-color:var(--sm-danger)}.sm-bulkDialog .sm-nativeDialogDanger:hover:not(:disabled){filter:brightness(.92)}.sm-bulkDialog .sm-nativeDialog select.sm-viewSelect{font-size:13px;line-height:20px;height:32px;padding:5px 26px 5px 10px}",
      ".sm-bulkDialog .sm-nativeDialog{width:100%;max-height:min(640px,calc(100vh - 32px))}",
      ".sm-bulkDialogBody{display:flex;flex-direction:column;gap:12px;min-height:0}",
      ".sm-bulkDialogSummary{font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary,#111)}",
      ".sm-bulkDialogWarn{display:flex;align-items:flex-start;gap:8px;color:var(--sm-danger);font-size:12px;line-height:18px;background:var(--sm-danger-soft);border:1px solid var(--sm-danger-border);border-radius:8px;padding:8px 10px;white-space:pre-line}",
      // Overlay non-interactive samples in the same grid cell. The active locale,
      // font and available width determine the height, even when text wraps.
      ".sm-bulkDialogWarn.sm-deleteNotice{display:block;overflow-wrap:anywhere;flex:none}",
      ".sm-deleteStatus{display:grid;grid-template-columns:minmax(0,1fr)}.sm-deleteStatus>*{grid-area:1/1;min-width:0}",
      ".sm-deleteReserve{visibility:hidden;pointer-events:none;user-select:none}",
      ".sm-deleteFailure{display:flex;align-items:flex-start;gap:8px}.sm-deleteFailure>:first-child{min-width:0;flex:1}",
      ".sm-deleteFailure summary{cursor:pointer;list-style:none;text-decoration:underline;text-underline-offset:2px}",
      ".sm-deleteFailure .sm-deleteRetry{flex:none;max-width:45%;font:inherit;white-space:normal;overflow-wrap:anywhere;color:inherit;background:none;border:0;padding:0;margin:0;text-decoration:underline;text-underline-offset:2px;cursor:pointer}",
      ".sm-deleteDiagnostics{max-height:min(144px,25vh);overflow:auto;white-space:pre-wrap;margin-top:4px;color:var(--dsw-alias-label-primary)}",
      ".sm-bulkSessionList{display:flex;flex-direction:column;gap:4px;max-height:200px;overflow:auto;border:1px solid var(--dsw-alias-border-l2,#eee);border-radius:8px;padding:6px}",
      ".sm-bulkSessionItem{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary,#666);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
      ".sm-bulkProgressBar{position:relative;height:8px;background:var(--dsw-alias-bg-skeleton,#0000000a);border-radius:4px;overflow:hidden}",
      ".sm-bulkProgressFill{position:absolute;top:0;left:0;bottom:0;background:var(--sm-accent);transition:width .2s ease}",
      ".sm-bulkResultGroup{display:flex;flex-direction:column;gap:6px}",
      ".sm-bulkResultHeader{font-size:12px;line-height:18px;font-weight:500;color:var(--dsw-alias-label-secondary,#666)}",
      ".sm-bulkResultList{display:flex;flex-direction:column;gap:2px;max-height:160px;overflow:auto;border:1px solid var(--dsw-alias-border-l2,#eee);border-radius:8px;padding:6px}",
      ".sm-bulkResultItem{display:flex;flex-direction:column;gap:2px;padding:4px 6px;font-size:12px;line-height:18px;border-radius:6px;cursor:default}",
      ".sm-bulkResultItem:hover{background:var(--dsw-alias-interactive-bg-hover)}",
      ".sm-bulkResultItemTitle{color:var(--dsw-alias-label-primary,#111);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
      ".sm-bulkResultItemReason{color:var(--sm-danger);font-size:11px;line-height:16px;word-break:break-word}",
      ".sm-bulkResultItemReasonSkip{color:var(--dsw-alias-label-tertiary,#888)}",
      ".sm-bulkResultFooter{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap}",
      "[class*=footerActions]:has(.sm-footerBtn-wide),[class*=footer-actions]:has(.sm-footerBtn-wide),[class*=footer]:has(> .sm-footerBtn-wide),[class*=footer] > div:has(> .sm-footerBtn-wide){flex-wrap:wrap;align-content:flex-start;height:auto}",
      "[data-slot=\"sidebar.footer.action\"]:has(.sm-footerBtn-wide),[class*=footer]:has(> [data-slot=\"sidebar.footer.action\"] .sm-footerBtn-wide),[class*=footer] > div:has(> [data-slot=\"sidebar.footer.action\"] .sm-footerBtn-wide){flex-wrap:wrap;align-content:flex-start;height:auto}",
      ".sm-footerBtn-wide{flex:0 0 auto;min-width:0;display:flex;align-items:center;gap:var(--dsh-sidebar-label-gap,6px);width:100%;height:34px;margin:4px 0;padding:0 calc(var(--dsh-sidebar-row-padding,12px) - var(--dsh-sidebar-paint-inset,3px));box-sizing:border-box;border:none;border-inline:var(--dsh-sidebar-paint-inset,3px) solid transparent;border-radius:12px;cursor:pointer;overflow:hidden;background-clip:padding-box}",
      ".sm-footerBtn-wide:hover,.sm-footerBtn-wide:focus-visible{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}",
      ".sm-footerBtn-rail{width:36px;height:36px;padding:0;justify-content:center;border-radius:12px;color:var(--dsw-alias-label-secondary);cursor:pointer;background:0 0;border:0;display:inline-flex;align-items:center}",
      ".sm-footerBtn-rail:hover,.sm-footerBtn-rail:focus-visible{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}",
      ".sm-footerBtn-rail.sm-footerBtn-compact{flex:0 0 auto;width:auto;height:34px;margin:4px 0;padding:0 calc(var(--dsh-sidebar-row-padding,12px) - var(--dsh-sidebar-paint-inset,3px));box-sizing:border-box;border:none;border-inline:var(--dsh-sidebar-paint-inset,3px) solid transparent;border-radius:12px;background-clip:padding-box}",
      ".sm-footerBtn-label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;max-width:100%}",
      ".sm-entryPair{display:flex;align-items:center;min-width:0;gap:2px}.sm-entryPair-wide{flex:0 0 100%;width:100%}.sm-entryPair-wide .sm-footerBtn-wide{flex:1 1 auto;width:auto}.sm-entryPair-rail{flex-direction:column}",
      ".sm-archiveShortcut{display:inline-flex;align-items:center;justify-content:center;gap:var(--dsh-sidebar-label-gap,6px);height:34px;padding:0 8px;background:transparent;border:0;border-radius:10px;cursor:pointer;white-space:nowrap;flex:none}",
      ".sm-footerBtn-wide,.sm-archiveShortcut{font:inherit;font-size:14px;line-height:22px;color:var(--dsw-alias-label-tertiary)}",
      ".sm-archiveShortcut:hover,.sm-archiveShortcut:focus-visible{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}.sm-entryPair-rail .sm-archiveShortcut{width:36px;height:36px}.sm-entryPair-compact .sm-archiveShortcut{width:34px}",
      "@container (max-width:230px){.sm-archiveShortcut span{display:none}}",
      ".sm-overlayLayer{position:fixed;inset:0;pointer-events:none}",
      ".sm-overlayLayer>*{pointer-events:auto}",
      // Electron counts even a pointer-events:none body child as no-drag on macOS.
      'html[data-platform="darwin"] #dsh-session-manager-overlay-root{-webkit-app-region:initial!important}',
      'html[data-platform="darwin"] #dsh-session-manager-overlay-root :is(.sm-nativeDialog,.sm-headerMenu){-webkit-app-region:no-drag}',
      ".sm-sidebarDeleteId{margin-top:4px;font-size:11px;overflow-wrap:anywhere;color:var(--dsw-alias-label-secondary,#666)}",
      ".sm-modelProvider{padding:6px 6px 3px;font-size:11px;font-weight:600;color:var(--dsw-alias-label-secondary,#666);overflow-wrap:anywhere}",
      ".sm-modelEffort{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px;font-size:12px;color:var(--dsw-alias-label-secondary,#666)}.sm-modelEffort .sm-segmentedGroup{height:30px;max-width:100%}.sm-modelEffort label{position:relative;cursor:pointer;display:block;flex:1 1 auto}.sm-modelEffort label span{display:block;box-sizing:border-box;min-width:44px;padding:0 6px;line-height:24px;border-radius:5px;text-align:center}",
      ".sm-modelEffort input{position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:pointer;margin:0}.sm-modelEffort input:hover+span{background:var(--dsw-alias-interactive-bg-hover)}.sm-modelEffort input:checked+span{color:var(--sm-accent);background:var(--dsw-alias-bg-layer-1,#fff);box-shadow:0 1px 2px rgba(0,0,0,.1)}.sm-modelEffort input:focus-visible+span{outline:2px solid var(--sm-accent);outline-offset:-2px}",
      ".sm-targetDropdown{display:grid;gap:4px;min-width:0;cursor:default}",
      ".sm-targetDropdownTrigger{display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;min-height:32px;padding:5px 10px;border:1px solid var(--dsw-alias-border-l2,#ddd);border-radius:8px;background:var(--dsw-alias-bg-layer-2,#fff);color:inherit;text-align:start;font:inherit;cursor:pointer}.sm-targetDropdownTrigger:disabled{opacity:.5;cursor:not-allowed}",
      ".sm-targetDropdownTrigger:focus-visible,.sm-targetDropdownOptions:focus-visible{outline:2px solid var(--sm-accent);outline-offset:-2px}",
      ".sm-targetDropdownOptions{max-height:min(180px,30vh);overflow:auto;padding:4px;border:1px solid var(--dsw-alias-border-l2,#ddd);border-radius:8px;background:var(--dsw-alias-bg-layer-2,#fff)}",
      ".sm-targetDropdownItem{display:flex;align-items:center;gap:4px;min-height:28px;padding:2px 6px;border-radius:6px;cursor:pointer}.sm-targetDropdownItem:hover,.sm-targetDropdownItemActive{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.18))}",
      ".sm-targetDropdownLabel{flex:1;min-width:0}.sm-targetDropdownLabel>span{display:block;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}.sm-targetDropdownPath{color:var(--dsw-alias-label-secondary,#666);font-size:11px}.sm-moveTreeToggle{flex:0 0 22px;text-align:center}",
      ".sm-overlayBackdrop{position:fixed;inset:0;background:transparent;pointer-events:auto}",
      ".sm-panelNav{display:inline-flex;align-items:center;background:var(--dsw-alias-bg-layer-2,rgba(128,128,128,0.12));border:1px solid var(--dsw-alias-border-l2,#ddd);border-radius:8px;padding:2px;gap:2px;position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);z-index:0}",
      ".sm-panelNavTab{border:0;background:transparent;color:var(--dsw-alias-label-secondary,#666);font-size:13px;line-height:20px;font-weight:500;padding:2px 14px;border-radius:6px;cursor:pointer;transition:all .15s ease;white-space:nowrap;outline:none}",
      ".sm-panelNavTab:hover:not(:disabled){color:var(--dsw-alias-label-primary,#111)}",
      ".sm-panelNavTab.sm-on{background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#111);box-shadow:0 1px 3px rgba(0,0,0,0.12),0 1px 2px rgba(0,0,0,0.06);font-weight:600}",
      ".sm-panelDialog .sm-workspaceRow{transition:background .12s ease,border-color .12s ease,opacity .18s ease}",
      ".sm-rowArchived{opacity:0.72}",
      ".sm-workspaceRow .sm-rowMeta{display:block!important}",
      ".sm-workspaceRow .sm-rowSecondary{flex-wrap:wrap}.sm-workspaceMarks,.sm-sidebarMarks,.sm-workspaceMarks>span{display:inline-flex;align-items:center;gap:3px;white-space:nowrap;line-height:16px;font-size:11px;font-variant-numeric:tabular-nums;color:var(--sm-accent)}",
      ".sm-workspaceMarks{flex-wrap:wrap;gap:4px 8px}.sm-workspaceMarks>span{gap:2px}.sm-sidebarMarks{pointer-events:none;vertical-align:middle}.sm-sidebarMarks .sm-priorityBadge{font-size:10px;padding:0 3px;line-height:14px}",
      ".sm-sidebarMarkDetails{display:block;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}",
      "@container (max-width:230px){.sm-sidebarMarks:has(.sm-priorityBadge) svg,.sm-sidebarMarks>svg+svg{display:none}}",
      ".sm-wsFilters{display:flex;flex-wrap:wrap;align-items:center;gap:6px;width:100%;min-width:0;box-sizing:border-box}",
      ".sm-wsFilters .sm-markFiltersGroup{display:flex;flex-wrap:wrap;align-items:center;gap:6px}",
      ".sm-wsFilters .sm-markFiltersSpacer{flex:1 1 auto;min-width:8px}",
      ".sm-wsFilters .sm-wsSortSelect{height:28px;min-height:28px;font-size:11px;padding:3px 24px 3px 8px;line-height:18px;width:auto;min-width:120px;border-radius:8px;box-sizing:border-box;background-position:right 6px center;cursor:pointer}",
      ".sm-wsSortSelect-en{min-width:138px}",
      ".sm-wsFiltersBulk{display:flex;flex-wrap:wrap;align-items:center;gap:6px}",
      "@media(max-width:720px){.sm-wsFilters .sm-markFiltersSpacer{display:none}.sm-wsFilters .sm-wsFiltersBulk{width:100%}}",
      ".sm-visuallyHidden{position:absolute!important;width:1px!important;height:1px!important;padding:0!important;margin:-1px!important;overflow:hidden!important;clip:rect(0,0,0,0)!important;white-space:nowrap!important;border:0!important}",
      "@media(max-width:720px){.sm-panelSelects{grid-template-columns:minmax(0,1fr) minmax(0,1fr)}.sm-panelDialog .sm-row{flex-wrap:wrap}.sm-panelDialog .sm-rowMain{flex-basis:100%}.sm-panelDialog .sm-rowActions{width:100%;min-width:0;flex:1 1 100%;justify-content:flex-start}}@media(max-width:540px){.sm-panelSelects{grid-template-columns:minmax(0,1fr)}}",
      ".sm-groupToolbar{display:flex;flex-wrap:wrap;align-items:center;gap:8px;min-width:0}",
      ".sm-groupToolbar .sm-searchWrap{flex:1 1 190px;min-width:0;width:auto}",
      "@media(max-width:370px){.sm-panelDialog .sm-panelNavTab{padding:2px 6px;font-size:12px}.sm-panelDialog .sm-nativeDialogHeader{padding-inline:9px}}",
      ".sm-wsFiltersBulk:not(.sm-wsSelecting)>button:not(:first-child){display:none}",
      ".sm-auxOption small{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}",
      ".sm-groupViews{align-self:center;display:inline-flex;align-items:center;border:1px solid var(--dsw-alias-border-l2,#ddd);border-radius:9px;padding:2px;gap:2px;box-sizing:border-box}",
      ".sm-groupViews button,.sm-groupMenu,.sm-groupToggle,.sm-inspectBtn{background:transparent;color:var(--dsw-alias-label-secondary,#666);font:inherit;font-size:12px;line-height:18px;padding:3px 10px;border:0;border-radius:6px;cursor:pointer}",
      ".sm-tagChoices{display:flex;align-items:center;flex-wrap:wrap;gap:5px;max-height:92px;overflow:auto;flex:none;padding:2px 0;font-size:12px;color:var(--dsw-alias-label-secondary)}.sm-tagChoices>span{margin-right:2px}.sm-tagChoice{display:inline-flex;align-items:center;gap:3px;max-width:100%;overflow-wrap:anywhere;padding:2px 8px;border:1px solid var(--dsw-alias-border-l2,#ddd);border-radius:12px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;line-height:17px;cursor:pointer}.sm-tagChoice:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}.sm-tagChoice[aria-pressed=true]{color:var(--sm-accent);background:var(--sm-accent-soft);border-color:color-mix(in srgb,var(--sm-accent) 48%,transparent)}.sm-tagChoice:disabled{opacity:.5;cursor:default}.sm-tagChoice svg{flex:none}",
      ".sm-scanDetails{font-size:12px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere;line-height:1.5}.sm-scanDetails summary{cursor:pointer;color:var(--dsw-alias-label-primary)}.sm-scanDetails>div{margin-top:5px}",
      ".sm-blankList{display:flex;flex-direction:column;min-height:100px;flex:1 1 auto;gap:6px;font-size:12px}.sm-blankRows{overflow:auto;min-height:0;scrollbar-gutter:stable;padding:0 8px}.sm-blankTools,.sm-blankActions{display:flex;flex-wrap:wrap;align-items:center;gap:6px;flex:none;max-width:100%}.sm-blankTools{padding:6px 8px;border:1px solid var(--dsw-alias-border-l2,#ddd);border-radius:8px}.sm-blankActions{margin-inline-start:auto;justify-content:flex-end}.sm-blankTools button,.sm-blankOpen{font:inherit;background:transparent;border:1px solid var(--dsw-alias-border-l2,#ddd);border-radius:6px;padding:3px 7px;color:inherit;cursor:pointer}.sm-blankTools button:hover:not(:disabled),.sm-blankOpen:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}.sm-blankTools .sm-nativeDialogDanger{color:var(--sm-danger);border-color:var(--sm-danger-border);background:var(--sm-danger-soft)}.sm-blankTools button:disabled,.sm-blankOpen:disabled{opacity:.5;cursor:default}.sm-blankTools button[aria-busy=true]{cursor:progress}.sm-blankTools[aria-busy=true] button:disabled{transition:opacity .1s .15s}.sm-blankTools>span{color:var(--dsw-alias-label-secondary)}.sm-blankTools button[data-width-label]{display:inline-grid;place-items:center;font-variant-numeric:tabular-nums}.sm-blankTools button[data-width-label]>span,.sm-blankTools button[data-width-label]::after{grid-area:1/1}.sm-blankTools button[data-width-label]::after{content:attr(data-width-label);visibility:hidden;pointer-events:none;line-height:0;white-space:pre}",
      ".sm-blankRows .sm-blankRow{display:grid;grid-template-columns:auto minmax(0,1fr) fit-content(36%) auto}.sm-blankOpen{white-space:nowrap;color:var(--dsw-alias-label-primary)}",
      "@media(max-width:540px){.sm-blankRows .sm-blankRow{grid-template-columns:auto minmax(0,1fr) auto;row-gap:3px}.sm-blankRows .sm-blankRow>input{grid-row:1/3}.sm-blankRows .sm-blankOpen{grid-column:3;grid-row:1/3}}",
      ".sm-blankGroup{font-size:12px;overflow-wrap:anywhere}.sm-blankGroup>strong{display:block;padding:5px 0;font-weight:600}.sm-blankRow{display:flex;align-items:center;gap:6px 10px;padding:5px 0;border-top:1px solid var(--dsw-alias-border-l2,#ddd);color:var(--dsw-alias-label-secondary);flex-wrap:wrap}.sm-blankRow input{accent-color:var(--sm-accent);margin:0}.sm-blankIdentity{flex:1 1 140px;min-width:0;color:var(--dsw-alias-label-primary)}.sm-blankIdentity strong{display:block;overflow-wrap:anywhere}.sm-blankCaution{display:inline-flex;gap:4px;align-items:baseline;color:var(--sm-danger);overflow-wrap:anywhere}.sm-blankCaution:before{content:'⚠';font-size:13px}.sm-blankIdentity small{display:block;font-size:11px;color:var(--dsw-alias-label-secondary);margin-top:2px}.sm-blankRow .sm-scanDetails{flex-basis:100%}",
      ".sm-groupViews button:hover,.sm-groupMenu:hover,.sm-inspectBtn:hover{background:var(--dsw-alias-interactive-bg-hover,#eee);color:var(--dsw-alias-label-primary)}",
      ".sm-groupViews button[aria-pressed=true]{background:var(--sm-accent-soft);color:var(--sm-accent);font-weight:500}",
      ".sm-groupViews button{min-width:54px;text-align:center;white-space:nowrap}",
      ".sm-panelDialog .sm-filterBtn.sm-newGroup{border-radius:9px;height:30px;color:var(--sm-accent);display:flex;gap:5px;align-items:center}",
      ".sm-newGroup::before{content:'+';font-size:16px;line-height:1}",
      ".sm-groupHeader{display:flex;align-items:center;gap:8px;margin:4px 0 1px;min-width:0;flex:none;background:var(--dsw-alias-bg-module-platform,rgba(128,128,128,.07));border-radius:8px;padding-right:9px}",
      ".sm-groupToggle{display:flex;align-items:center;gap:8px;text-align:left;color:var(--dsw-alias-label-primary);font-weight:600;padding:7px 9px;flex:1 1 auto;min-width:0}",
      ".sm-groupToggle:disabled{cursor:default}",
      ".sm-groupToggle span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
      ".sm-groupToggle svg{flex:none;transition:transform .12s ease}",
      ".sm-groupToggle[aria-expanded=true] svg{transform:rotate(90deg)}",
      ".sm-groupToggle small{color:var(--dsw-alias-label-secondary);font-size:11px;font-weight:400;font-variant-numeric:tabular-nums}",
      ".sm-groupMenu{width:26px;height:24px;display:inline-flex;align-items:center;justify-content:center;padding:0;flex:none}",
      ".sm-groupMenu svg{width:16px;height:16px}",
      ".sm-groupMenu.sm-hiddenGroup{color:var(--sm-accent);background:var(--sm-accent-soft)}.sm-groupMenu:disabled{opacity:.5;cursor:default}",
      ".sm-groupToggle .sm-hiddenGroupLabel{font-size:11px;font-weight:400;color:var(--sm-accent);flex:none}@media(max-width:460px){.sm-groupToggle .sm-hiddenGroupLabel{display:none}}",
      ".sm-panelDialog .sm-groupList .sm-workspaceRow{padding-left:21px}",
      ".sm-emptyGroup{margin:5px 0 10px 31px;font-size:12px;color:var(--dsw-alias-label-secondary)}",
      ".sm-panelDialog .sm-row.sm-workspaceRow{flex-wrap:nowrap}",
      ".sm-panelDialog .sm-row.sm-workspaceRow .sm-rowMain{flex:1 1 auto;min-width:0}",
      ".sm-panelDialog .sm-workspaceRow .sm-workspaceRowActions{flex:none;min-width:0;width:auto;max-width:none;gap:8px}",
      ".sm-panelDialog .sm-row.sm-workspaceRow .sm-workspaceRowActions .sm-rowBtn.sm-workspaceArchive{width:26px;min-width:26px;height:24px;opacity:1}",
      ".sm-workspaceRowActions .sm-workspaceVisibility[aria-disabled=true]{opacity:.48;cursor:not-allowed;background:transparent;color:var(--dsw-alias-label-secondary,#666)}",
      ".sm-panelDialog .sm-workspaceRowActions .sm-workspaceArchive[aria-busy=true]{opacity:1;cursor:progress}",
      ".sm-panelDialog .sm-row.sm-workspaceRow .sm-workspaceRowActions .sm-workspaceArchive:disabled:not([aria-busy]){opacity:.35}",
      ".sm-workspaceSpinner{display:block;box-sizing:border-box;width:14px;height:14px;border:1.5px solid var(--sm-accent-soft);border-top-color:var(--sm-accent);border-radius:50%;animation:sm-spin .7s linear infinite}",
      ".sm-workspaceRetry{font:inherit;font-size:11px;cursor:pointer;color:var(--sm-accent);border:0;background:transparent;padding:0;max-width:88px}",
      ".sm-auxLayer.sm-overlayLayer{display:grid;place-items:center;pointer-events:auto;background:rgba(0,0,0,.12);padding:12px;box-sizing:border-box}",
      ".sm-auxLayer .sm-auxDialog{position:relative;inset:auto;transform:none;margin:0;max-height:min(580px,calc(100vh - 40px));width:min(404px,calc(100vw - 32px));display:flex;flex-direction:column;box-sizing:border-box;padding:0;gap:0;outline:none;overflow:hidden;color:var(--dsw-alias-label-primary,#111);background:var(--sm-dialog-fill);border:1px solid var(--dsw-alias-border-l2,#ddd);border-radius:12px;box-shadow:0 16px 48px #0003;font:inherit;font-size:13px;line-height:1.5}",
      ".sm-auxTitle{text-align:center;font-size:14px;font-weight:600;margin:0;padding:12px 16px;border-bottom:1px solid var(--dsw-alias-border-l2,#ddd)}",
      ".sm-moveDirectories{overflow-wrap:anywhere;max-height:min(26vh,176px);overflow:auto;font-size:12px;line-height:1.5;display:grid;gap:2px;padding-block:4px}.sm-moveDirectories strong{font-weight:600}.sm-cwdWarning{flex:none;margin:0 16px 10px}.sm-cwdCandidate small{display:block}.sm-cwdCandidate{overflow-wrap:anywhere}",
      ".sm-auxContent{display:flex;flex-direction:column;padding:16px;gap:10px;overflow-y:auto;min-height:0;overflow-wrap:anywhere}",
      ".sm-auxInput{border:1px solid var(--dsw-alias-border-l2,#ddd);padding:7px 10px;width:100%;box-sizing:border-box;font:inherit;color:inherit;background:transparent;border-radius:8px;flex:none}",
      ".sm-auxInput:focus{outline:1px solid var(--sm-accent)}",
      ".sm-auxHint,.sm-auxOption small{display:block;color:var(--dsw-alias-label-secondary,#666);font-size:12px;line-height:1.5}",
      ".sm-auxOptions{display:flex;flex-direction:column;gap:2px;max-height:270px;min-height:58px;overflow:auto}",
      ".sm-auxOption{display:flex;align-items:center;gap:9px;flex:none;text-align:left;background:transparent;cursor:pointer;border:0;border-radius:7px;padding:7px 9px;font:inherit;color:inherit;overflow-wrap:anywhere;white-space:normal}",
      ".sm-auxOption>span{min-width:0}",
      ".sm-auxOption small{font-size:11px}",
      ".sm-auxOption input{accent-color:var(--sm-accent);flex:none}",
      ".sm-auxOption:hover:not(:disabled),.sm-auxDialog .sm-nativeDialogCancel:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,#eee)}",
      ".sm-auxDialog button:disabled{opacity:.55;cursor:default}",
      ".sm-auxFooter,.sm-auxOrder{display:flex;align-items:center;gap:8px;flex-wrap:wrap}",
      ".sm-auxOrder .sm-auxHint{flex:1 1 135px}",
      ".sm-auxFooter{padding:10px 16px;border-top:1px solid var(--dsw-alias-border-l2,#ddd);flex:none}",
      ".sm-auxFooter>:first-child{margin-right:auto}",
      ".sm-auxDialog .sm-nativeDialogButton{cursor:pointer;border:1px solid var(--dsw-alias-border-l2,#ddd);border-radius:8px;font:inherit;font-size:12px;padding:5px 12px;background:transparent;color:inherit}",
      ".sm-auxDialog .sm-nativeDialogConfirm{background:var(--sm-accent);color:var(--dsw-alias-label-primary-foreground,#fff);border-color:var(--sm-accent)}",
      ".sm-auxDialog .sm-nativeDialogDanger,.sm-auxDialog .sm-error{color:var(--sm-danger)}",
      ".sm-auxDialog .sm-nativeDialogDanger{border-color:var(--sm-danger-border);background:var(--sm-danger-soft)}",
      "@media(max-width:560px){.sm-groupToolbar .sm-searchWrap{flex-basis:100%}.sm-groupToolbar .sm-newGroup{margin-left:auto}.sm-panelDialog .sm-groupList .sm-workspaceRow{padding-left:8px}.sm-groupViews button{min-width:0;padding:3px 8px}.sm-auxFooter .sm-nativeDialogButton{padding:5px 8px}}",
    ].join("");

    // Auto-follow DSH's theme. We detect DSH's current theme from
    // body[data-ds-dark-theme] / color-scheme / data-theme / class tokens and
    // mirror it onto <html data-sm-theme>. The scoped CSS rules above consume
    // that attribute (light/dark fallback surface colour, local alias tokens).
    // Deliberately no inline colour is written onto the dialogs any more:
    // inline `!important` backgrounds/colors used to hard-code white / #1f1f23
    // onto the dialog roots, which overrode any theme — including third-party
    // themes that only publish --dsw-alias-* tokens.
    const SM_THEME_ATTR = "data-sm-theme";
    function smReadDshTheme() {
      try {
        const html = document.documentElement;
        const body = document.body;
        if (body && body.hasAttribute("data-ds-dark-theme")) return "dark";
        const elements = [html, body].filter(Boolean);
        const dark = /\b(dark|dim)\b/i;
        const light = /\b(light|bright)\b/i;
        for (const el of elements) {
          const value = ["theme", "data-theme", "data-bs-theme", "color-scheme", "data-color-mode", "data-mode"]
            .map((name) => String(el.getAttribute(name) || ""))
            .join(" ");
          if (dark.test(value)) return "dark";
          if (light.test(value)) return "light";
        }
        for (const el of elements) {
          const scheme = String(getComputedStyle(el).colorScheme || "").toLowerCase();
          if (scheme.includes("dark")) return "dark";
          if (scheme.includes("light")) return "light";
        }
        const bg = body ? getComputedStyle(body).backgroundColor : "";
        const match = bg.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
        if (match) {
          const luminance = (Number(match[1]) * 299 + Number(match[2]) * 587 + Number(match[3]) * 114) / 1000;
          return luminance < 128 ? "dark" : "light";
        }
      } catch (_) { /* ignore */ }
      return "light";
    }
    function smApplyTheme() {
      try {
        const theme = smReadDshTheme();
        document.documentElement.setAttribute(SM_THEME_ATTR, theme);
      } catch (_) { /* ignore */ }
    }
    function useSyncDshTheme(useTheme) {
      const scheme = typeof useTheme === "function"
        ? useTheme(s => s?.active?.colorScheme ?? s?.colorScheme)
        : undefined;
      useEffect(() => {
        if (scheme === "dark" || scheme === "light") {
          try { document.documentElement.setAttribute(SM_THEME_ATTR, scheme); } catch (_) {}
        } else {
          smApplyTheme();
        }
      }, [scheme]);
    }
    smApplyTheme();
    if (typeof MutationObserver === "function") {
      try {
        const observer = new MutationObserver(() => smApplyTheme());
        const options = { attributes: true, attributeFilter: ["class", "theme", "data-theme", "data-bs-theme", "data-ds-dark-theme", "data-color-mode", "data-mode", "color-scheme", "style"] };
        if (document.documentElement) observer.observe(document.documentElement, options);
        if (document.body) observer.observe(document.body, options);
        observer.observe(document.body || document.documentElement, { childList: true, subtree: true });
      } catch (_) { /* ignore */ }
    }

    // "Dialog opacity" preference (Issue #23).
    //
    // Generic, theme-agnostic escape hatch for third-party themes whose
    // dialog surface does not match the plugin's own fill: the user tunes how
    // much of *this plugin's* dialog background is painted, and whatever sits
    // behind it (the theme's own surface) shows through. No theme plugin is
    // detected or named, and no third-party CSS variable is read.
    //
    // The value is stored as a percentage in the plugin's own CSS variable on
    // <html>; the CSS rules above turn it into the alpha channel of the dialog
    // fill only, leaving text, buttons, inputs, borders and hover states
    // opaque.
    const SM_DIALOG_OPACITY = { min: 50, max: 100, step: 5, default: 100 };
    const SM_DIALOG_OPACITY_KEY = "dsh-session-manager-dialog-opacity";
    const SM_DIALOG_OPACITY_VAR = "--sm-dialog-opacity";
    function smNormalizeDialogOpacity(value) {
      const numeric = Number(value);
      if (!Number.isFinite(numeric)) return SM_DIALOG_OPACITY.default;
      const { min, max, step } = SM_DIALOG_OPACITY;
      if (numeric <= min) return min;
      if (numeric >= max) return max;
      const snapped = min + Math.round((numeric - min) / step) * step;
      return Math.min(max, Math.max(min, snapped));
    }
    function smReadDialogOpacity() {
      try {
        if (typeof localStorage !== "undefined") {
          const raw = localStorage.getItem(SM_DIALOG_OPACITY_KEY);
          if (raw !== null && raw !== "") return smNormalizeDialogOpacity(raw);
        }
      } catch (_) { /* storage unavailable: fall back to the default */ }
      return SM_DIALOG_OPACITY.default;
    }
    function applyDialogOpacity(value) {
      const percent = smNormalizeDialogOpacity(value);
      try {
        if (typeof document !== "undefined" && document.documentElement && document.documentElement.style) {
          document.documentElement.style.setProperty(SM_DIALOG_OPACITY_VAR, percent + "%");
        }
      } catch (_) { /* ignore */ }
      return percent;
    }
    applyDialogOpacity(smReadDialogOpacity());

    const SM_FOOTER_ICON_ONLY_KEY = "dsh-session-manager-footer-icon-only";
    function smReadFooterIconOnly() {
      try {
        if (typeof localStorage !== "undefined") {
          return localStorage.getItem(SM_FOOTER_ICON_ONLY_KEY) === "1";
        }
      } catch (_) {}
      return false;
    }

    const CSS_ID = "dsh-session-manager/session-manager";
    const SM_CSS_SELECTOR = "style[data-plugin-css=" + JSON.stringify(CSS_ID) + "]";
    if (typeof document !== "undefined" && typeof document.createElement === "function") {
      let styleTag = typeof document.querySelector === "function" ? document.querySelector(SM_CSS_SELECTOR) : null;
      if (!styleTag) {
        styleTag = document.createElement("style");
        styleTag.dataset.plugin = "dsh-session-manager";
        styleTag.dataset.pluginCss = CSS_ID;
        if (document.head && typeof document.head.appendChild === "function") document.head.appendChild(styleTag);
      }
      // Always rewrite the contents. A client-plugin hot reload re-executes the
      // bundle inside the same page but leaves the <style> tag it created
      // earlier in place; skipping the write there would silently keep the
      // previous version's rules while the new JS (e.g. a new setting) is
      // already live -- exactly the "setting present but has no effect" bug.
      styleTag.textContent = css;
    }


    // Anchor the session manager panel to the sidebar right edge so it
    // always fits within the sidebar area, regardless of viewport size.
    const SM_PANEL_CSS_ID = "dsh-session-manager/session-manager-anchor";
    const getSidebarRight = () => {
      if (typeof document === "undefined") return 0;
      const candidates = [
        "[data-dsh-sidebar]",
        "[data-testid=sidebar]",
        "[aria-label=会话][role=navigation]",
        "aside",
        ".dsw-sidebar"
      ];
      for (const sel of candidates) {
        const el = document.querySelector(sel);
        if (el !== null) {
          try {
            const rect = el.getBoundingClientRect();
            if (rect.right > 80 && rect.right < (window.innerWidth || 1024) - 40) {
              return Math.round(rect.right);
            }
          } catch (_) {}
        }
      }
      return 0;
    };
    const installAnchor = () => {
      if (typeof document === "undefined") return;
      if (document.querySelector("style[data-plugin-css=" + JSON.stringify(SM_PANEL_CSS_ID) + "]") !== null) return;
      const tag = document.createElement("style");
      tag.dataset.plugin = "dsh-session-manager";
      tag.dataset.pluginCss = SM_PANEL_CSS_ID;
      tag.textContent = ":root{--sm-panel-left:8px}";
      document.head.appendChild(tag);
      const updateLeft = () => {
        const sbRight = getSidebarRight();
        const right = sbRight > 0 ? sbRight + 8 : 8;
        document.documentElement.style.setProperty("--sm-panel-left", right + "px");
      };
      updateLeft();
      window.addEventListener("resize", updateLeft);
    };
    try { installAnchor(); } catch (_) {}

    const h = (type, props, ...children) => React.createElement(type, props, ...children);

    let overlayRootElement = null;
    function getOverlayRoot() {
      if (typeof document === "undefined" || !document.body) return null;
      if (typeof document.createElement !== "function") return null;
      const contains = typeof document.body.contains === "function" ? (el) => document.body.contains(el) : () => true;
      if (!overlayRootElement || !contains(overlayRootElement)) {
        let el = typeof document.getElementById === "function"
          ? document.getElementById("dsh-session-manager-overlay-root")
          : (typeof document.querySelector === "function" ? document.querySelector("#dsh-session-manager-overlay-root") : null);
        if (!el) {
          el = document.createElement("div");
          el.id = "dsh-session-manager-overlay-root";
          el.style.position = "fixed";
          el.style.top = "0";
          el.style.left = "0";
          el.style.width = "100%";
          el.style.height = "100%";
          el.style.zIndex = "1050";
          el.style.overflow = "visible";
          el.style.pointerEvents = "none";
          if (typeof document.body.appendChild === "function") {
            document.body.appendChild(el);
          }
        }
        // Re-assert the z-index on an element created by an earlier version
        // (a client-plugin hot reload re-executes this module in the same page
        // and reuses the existing node, whose inline style would otherwise keep
        // the old value). Must stay below DSH's 1100 floating/tooltip tier and
        // above its 1000 backdrop tier -- see the layering contract in the
        // stylesheet.
        if (el.style && el.style.zIndex !== "1050") el.style.zIndex = "1050";
        overlayRootElement = el;
      }
      try {
        if (document.documentElement && typeof document.documentElement.getAttribute === "function") {
          const currentTheme = document.documentElement.getAttribute(SM_THEME_ATTR);
          if (currentTheme && overlayRootElement && typeof overlayRootElement.setAttribute === "function") {
            if (overlayRootElement.getAttribute(SM_THEME_ATTR) !== currentTheme) {
              overlayRootElement.setAttribute(SM_THEME_ATTR, currentTheme);
            }
          }
        }
      } catch (_) {}
      return overlayRootElement;
    }

    function getPortalFn() {
      if (typeof React.createPortal === "function") return React.createPortal;
      if (typeof window !== "undefined") {
        if (window.__smReactDOM && typeof window.__smReactDOM.createPortal === "function") return window.__smReactDOM.createPortal;
        if (window.ReactDOM && typeof window.ReactDOM.createPortal === "function") return window.ReactDOM.createPortal;
        if (window.React && typeof window.React.createPortal === "function") return window.React.createPortal;
      }
      try {
        const RDOM = require("react-dom");
        if (RDOM && typeof RDOM.createPortal === "function") return RDOM.createPortal;
      } catch (_) {}
      try {
        const RDOMC = require("react-dom/client");
        if (RDOMC && typeof RDOMC.createPortal === "function") return RDOMC.createPortal;
      } catch (_) {}
      return null;
    }

    function renderInOverlay(vnode) {
      if (!vnode) return null;
      const root = getOverlayRoot();
      const portal = getPortalFn();
      if (portal && root) {
        return portal(vnode, root);
      }
      return vnode;
    }

    function OverlayLayer({ children, className, style, onBackdropClick, role = "presentation", onKeyDown }) {
      const zRef = useRef(null);
      if (zRef.current === null) {
        zRef.current = nextDialogZ();
      }
      useEffect(() => {
        registerDialogZ(zRef.current);
        return () => unregisterDialogZ(zRef.current);
      }, []);
      const root = getOverlayRoot();
      const portal = getPortalFn();

      const layerStyle = {
        position: "fixed",
        inset: "0",
        zIndex: zRef.current,
        pointerEvents: "none",
        ...(style || {})
      };

      const content = h("div", {
        className: "sm-overlayLayer " + (className || ""),
        style: layerStyle,
        role: role,
        onKeyDown: onKeyDown
      },
        onBackdropClick ? h("div", {
          className: "sm-nativeDialogBackdrop sm-overlayBackdrop",
          style: {
            position: "fixed",
            inset: "0",
            background: "transparent",
            pointerEvents: "auto",
            zIndex: -1
          },
          onClick: (e) => {
            if (e && typeof e.stopPropagation === "function") e.stopPropagation();
            if (e && typeof e.stopImmediatePropagation === "function") e.stopImmediatePropagation();
            if (e.target === e.currentTarget && onBackdropClick) {
              onBackdropClick(e);
            }
          }
        }) : null,
        children
      );

      if (portal && root) {
        return portal(content, root);
      }
      return content;
    }

    const raf = typeof requestAnimationFrame === "function"
      ? requestAnimationFrame
      : (fn) => {
          if (typeof fn === "function") {
            try { fn(); } catch (_) {}
          }
          return 0;
        };
    const caf = typeof cancelAnimationFrame === "function" ? cancelAnimationFrame : (id) => clearTimeout(id);

    function computeFloatingCoords(anchor, options = {}) {
      const {
        placement = "bottom-end",
        dialogWidth = 360,
        dialogHeight = 220,
        gap = 8,
        margin = 16
      } = options;

      const winW = (typeof window !== "undefined" && window.innerWidth) ? window.innerWidth : 1024;
      const winH = (typeof window !== "undefined" && window.innerHeight) ? window.innerHeight : 768;
      const m = typeof margin === "number" ? margin : 16;
      const g = typeof gap === "number" ? gap : 8;
      const w = Math.min(dialogWidth || 360, Math.max(100, winW - m * 2));
      const h = Math.min(dialogHeight || 220, Math.max(100, winH - m * 2));

      // Case 1: Static coordinate anchor
      if (anchor && typeof anchor.top === "number" && typeof anchor.left === "number" && typeof anchor.getBoundingClientRect !== "function") {
        const sbRight = getSidebarRight();
        const minLeft = Math.max(m, sbRight > 0 ? sbRight + 8 : m);
        return { top: anchor.top, left: Math.max(minLeft, anchor.left) };
      }

      // Find Session Management Panel if mounted
      let panelEl = null;
      if (typeof document !== "undefined") {
        panelEl = document.querySelector(".sm-panelDialog:not(.sm-annotationSurface)");
      }

      // Case 2: Anchor element outside panel (e.g. SessionManagerHeader actions in title bar)
      const getAnchorDomNode = (a) => {
        if (!a) return null;
        if (typeof Node !== "undefined" && a instanceof Node) return a;
        if (a.nodeType === 1 && typeof a.contains === "function") return a;
        if (a.current) {
          if (typeof Node !== "undefined" && a.current instanceof Node) return a.current;
          if (a.current.nodeType === 1 && typeof a.current.contains === "function") return a.current;
        }
        return null;
      };

      let isAnchorInsidePanel = false;
      const anchorNode = getAnchorDomNode(anchor);
      if (panelEl && anchorNode) {
        try {
          isAnchorInsidePanel = typeof panelEl.contains === "function" && Boolean(panelEl.contains(anchorNode));
        } catch (_) {
          isAnchorInsidePanel = false;
        }
      }

      const getAnchorRect = (a) => {
        if (!a) return null;
        if (typeof a.getBoundingClientRect === "function") {
          try { return a.getBoundingClientRect(); } catch (_) {}
        }
        if (a.current && typeof a.current.getBoundingClientRect === "function") {
          try { return a.current.getBoundingClientRect(); } catch (_) {}
        }
        return null;
      };

      const r = getAnchorRect(anchor);
      if (r && !isAnchorInsidePanel && (r.width > 0 || r.height > 0 || r.top !== 0 || r.bottom !== 0)) {
        let left;
        if (placement.endsWith("-end")) {
          left = r.right - w;
        } else if (placement.endsWith("-start")) {
          left = r.left;
        } else {
          left = r.left + (r.width - w) / 2;
        }
        const sbRight = getSidebarRight();
        const minLeft = Math.max(m, sbRight > 0 ? sbRight + 8 : m);
        left = Math.max(minLeft, Math.min(left, Math.max(minLeft, winW - w - m)));

        let top;
        const fitsBelow = (r.bottom + g + h) <= (winH - m);
        const fitsAbove = (r.top - g - h) >= m;

        if (placement.startsWith("top")) {
          if (fitsAbove || !fitsBelow) {
            top = r.top - h - g;
          } else {
            top = r.bottom + g;
          }
          top = Math.max(m, Math.min(top, winH - h - m));
        } else {
          if (!fitsBelow && fitsAbove && r.top > h + g + m) {
            top = r.top - h - g;
          } else {
            top = r.bottom + g;
          }
          top = Math.max(m, top);
        }
        if (options.constrainHeight) top = Math.max(m, Math.min(top, winH - h - m));
        return { top: Math.round(top), left: Math.round(left) };
      }

      // Case 3: Secondary dialog in Session Management Panel -> centered horizontally and vertically, following panel
      if (panelEl && typeof panelEl.getBoundingClientRect === "function") {
        const pr = panelEl.getBoundingClientRect();
        if (pr && (pr.width > 0 || pr.height > 0)) {
          // Centered horizontally and vertically relative to Session Management Panel
          const panelCenterX = pr.left + pr.width / 2;
          const panelCenterY = pr.top + pr.height / 2;

          // Clamped within viewport to prevent overflow and keep safe margin
          const centerLeft = Math.max(m + w / 2, Math.min(panelCenterX, winW - m - w / 2));
          const centerTop = Math.max(m + h / 2, Math.min(panelCenterY, winH - m - h / 2));

          return { top: Math.round(centerTop), left: Math.round(centerLeft), centered: true };
        }
      }

      // Case 4: Viewport center fallback (shifted away from sidebar if visible)
      const sbRight = getSidebarRight();
      let centerLeft = Math.round(winW / 2);
      if (sbRight > 0) {
        const contentCenterX = Math.round(sbRight + (winW - sbRight) / 2);
        const minCenterLeft = Math.round(sbRight + 8 + w / 2);
        centerLeft = Math.max(minCenterLeft, contentCenterX);
      }
      const centerTop = Math.round(winH / 2);
      return { top: centerTop, left: centerLeft, centered: true };
    }

    function useFloatingPosition(anchor, open, options = {}) {
      const {
        placement = "bottom-end",
        dialogWidth = 360,
        dialogHeight = 220,
        gap = 8,
        margin = 16
      } = options;

      const [coords, setCoords] = useState(() => {
        if (!open) return null;
        return computeFloatingCoords(anchor, options);
      });

      const anchorRef = useRef(anchor);
      anchorRef.current = anchor;
      const optionsRef = useRef(options);
      optionsRef.current = options;

      useEffect(() => {
        if (!open) return;

        let frameId = 0;
        const update = () => {
          caf(frameId);
          frameId = raf(() => {
            const nextCoords = computeFloatingCoords(anchorRef.current, optionsRef.current);
            if (nextCoords) {
              setCoords((prev) => {
                if (prev && prev.top === nextCoords.top && prev.left === nextCoords.left && prev.centered === nextCoords.centered) {
                  return prev;
                }
                return nextCoords;
              });
            }
          });
        };

        update();

        if (typeof window !== "undefined") {
          window.addEventListener("resize", update);
          window.addEventListener("scroll", update, true);
          if (window.visualViewport) {
            window.visualViewport.addEventListener("resize", update);
            window.visualViewport.addEventListener("scroll", update);
          }
        }

        const pollTimer = setInterval(update, 100);

        let ro = null;
        if (typeof ResizeObserver === "function") {
          try {
            ro = new ResizeObserver(update);
            const a = anchorRef.current;
            const aEl = a && (a.nodeType === 1 ? a : (a.current && a.current.nodeType === 1 ? a.current : null));
            if (aEl) {
              ro.observe(aEl);
              if (aEl.parentElement) ro.observe(aEl.parentElement);
            }
            if (typeof document !== "undefined") {
              const panelEl = document.querySelector(".sm-panelDialog:not(.sm-annotationSurface)");
              if (panelEl) ro.observe(panelEl);
              if (document.body) ro.observe(document.body);
            }
          } catch (_) {}
        }

        return () => {
          caf(frameId);
          clearInterval(pollTimer);
          if (typeof window !== "undefined") {
            window.removeEventListener("resize", update);
            window.removeEventListener("scroll", update, true);
            if (window.visualViewport) {
              window.visualViewport.removeEventListener("resize", update);
              window.visualViewport.removeEventListener("scroll", update);
            }
          }
          if (ro) ro.disconnect();
        };
      }, [open, placement, dialogWidth, dialogHeight, gap, margin]);

      return coords;
    }

    const parseApiJsonResponse = async (response) => {
      try {
        return await response.json();
      } catch (_) {
        const status = typeof response?.status === "number" ? response.status : 0;
        throw new Error(status ? `HTTP ${status}: non-JSON API response` : "Non-JSON API response");
      }
    };
    const callApi = (path, payload, options) => {
      const loc = typeof window !== "undefined" && typeof window.__smActiveLanguage === "string" && window.__smActiveLanguage
        ? window.__smActiveLanguage
        : null;
      const opts = {
        method: "POST",
        headers: { "content-type": "application/json", ...(options?.headers || {}) },
        body: JSON.stringify(payload || {})
      };
      if (options?.signal) opts.signal = options.signal;
      if (loc) opts.headers["x-sm-locale"] = loc;
      return fetch(API + path, opts).then(parseApiJsonResponse);
    };
    const fetchApi = (path, options) => {
      const loc = typeof window !== "undefined" && typeof window.__smActiveLanguage === "string" && window.__smActiveLanguage
        ? window.__smActiveLanguage
        : null;
      if (!loc) return fetch(API + path, options).then(parseApiJsonResponse);
      const merged = options ? { ...options, headers: { ...(options.headers || {}), "x-sm-locale": loc } } : { headers: { "x-sm-locale": loc } };
      return fetch(API + path, merged).then(parseApiJsonResponse);
    };
    // Run a bulk action across many sessionIds. /batch already does per-id
    // error reporting, so partial failures come back as {summary, items}
    // with per-id success/failed/skipped status. Cancellation is best-effort
    // because the v0.1.7 host does not reliably support req.on("close").
    async function runBatch(args, onProgress) {
      const { action, sessionIds } = args || {};
      // Keep the clear label in the dialog. On the wire P3 also works with
      // older hosts that accept only numbers from 1 to 5.
      const payload = action === "set-priority" && args.payload?.priority === null
        ? { priority: 3 } : args?.payload;
      const controller = new AbortController();
      try {
        const reqInit = {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action, sessionIds: sessionIds || [], payload: payload || {}, previewToken: args?.previewToken }),
          signal: controller.signal
        };
        if (typeof window !== "undefined" && typeof window.__smActiveLanguage === "string" && window.__smActiveLanguage) {
          reqInit.headers["x-sm-locale"] = window.__smActiveLanguage;
        }
        const response = await fetch(API + "/batch", reqInit);
        let data;
        try {
          data = await response.json();
        } catch (_) {
          const status = typeof response?.status === "number" ? response.status : 0;
          const parseErr = new Error(status ? `HTTP ${status}: non-JSON API response` : "Non-JSON API response");
          parseErr.code = "bad-request";
          throw parseErr;
        }
        if (data && data.ok) {
          const result = data.result || {};
          const items = Array.isArray(result.items) ? result.items : [];
          if (typeof onProgress === "function") onProgress({ done: items.length, total: (sessionIds || []).length, lastItem: items[items.length - 1] || null });
          return { summary: result.summary || { total: items.length, success: 0, failed: 0, skipped: 0 }, items, aborted: !!result.aborted };
        }
        const error = new Error((data && data.error) || "batch failed");
        error.code = (data && data.code) || "bad-request";
        throw error;
      } catch (error) {
        if (error && error.name === "AbortError") return { summary: { total: 0, success: 0, failed: 0, skipped: 0 }, items: [], aborted: true };
        throw error;
      }
    }

    // Archive/unarchive are *client-state* commands in DSH: the official entry
    // point receives the complete resulting archive set and installs it into the
    // client workspace model, drops the session from the pin set, and (through
    // uiWorkspace, its UI-facing wrapper) clears the main view when the archived
    // session was the main one. It also enforces the host's own activity rule:
    // archiving a session with running activity fails as `workspace/session-active`
    // unless the caller passes `stopActivity`, and the command facade underneath
    // throws on that failure rather than reporting success.
    //
    // Writing `workspaceRegistry.archivedSessionIds` from this plugin's own
    // endpoint (the legacy path below) skips every one of those steps, so other
    // surfaces -- including the requesting browser's own sidebar -- kept showing
    // the session until some unrelated refresh replaced the baseline (issue #26).
    // The legacy endpoints stay as the fallback for host builds that expose
    // neither command, so the plugin keeps working on older DSH versions.
    let activeClientCtx = null;
    let loadModelCatalog = null;

    const workspaceCommandName = action => (action === "archive" ? "archiveSession" : "unarchiveSession");
    const findWorkspaceCommand = (name) => {
      const ui = activeClientCtx?.uiWorkspace;
      if (ui && typeof ui[name] === "function") return { run: (sessionId, options) => ui[name](sessionId, options), via: "uiWorkspace" };
      const workspaces = activeClientCtx?.workspaces;
      if (workspaces && typeof workspaces[name] === "function") return { run: (sessionId, options) => workspaces[name](sessionId, options), via: "workspaces" };
      return null;
    };
    /** Whether the host exposes DSH's own archive/unarchive command. */
    const hasWorkspaceCommand = action => findWorkspaceCommand(workspaceCommandName(action)) !== null;

    /**
     * Archive or unarchive one session.
     * Uses DSH's own command when the host provides it; otherwise falls back to
     * this plugin's host endpoints. Throws on failure in both paths, so bulk
     * reporting never turns a rejected archive into a silent success.
     * `options` is forwarded to the official command only (the plugin's own
     * endpoints have no equivalent), and stays empty by default: the plugin must
     * never stop a running session's activity without an explicit decision.
     */
    async function runArchiveCommand(action, sessionId, options) {
      const command = findWorkspaceCommand(workspaceCommandName(action));
      if (command) {
        await command.run(sessionId, options);
        return { sessionId, status: "success", via: command.via };
      }
      if (action === "archive") {
        const response = await callApi("/batch", { action: "archive", sessionIds: [sessionId], payload: options || {} });
        if (!response || response.ok !== true) throw new Error((response && response.error) || "archive failed");
        const item = (response.result && Array.isArray(response.result.items) ? response.result.items[0] : null) || null;
        if (item && item.status === "failed") throw new Error(item.error || "archive failed");
        return item || { sessionId, status: "success", via: "endpoint" };
      }
      const response = await callApi("/unarchive", { sessionId });
      if (!response || response.ok !== true) throw new Error((response && response.error) || "unarchive failed");
      return { sessionId, status: "success", via: "endpoint" };
    }

    const WORKSPACE_ARCHIVE_STORAGE_KEY = "dsh-session-manager-workspace-archive-v1";
    const WORKSPACE_ARCHIVE_LEGACY_KEY = "dsh-workspace-hide.hidden.v2";
    const WORKSPACE_MODEL_MARK = "__dshSmWorkspaceModel";
    const WORKSPACE_CREATE_MARK = "__dshSmWorkspaceCreate";
    const WORKSPACE_ORIGINAL_CREATE = "__dshSmWorkspaceOrigCreate";
    const UI_CONNECT_MARK = "__dshSmUiConnect";
    const UI_ORIGINAL_CONNECT = "__dshSmUiOrigConnect";

    const pathKey = (value) => {
      if (typeof value !== "string" || value === "") return "";
      const path = value.replace(/\\/g, "/").replace(/\/+$/, "") || "/";
      return /^[a-z]:(?:\/|$)/i.test(path) || path.startsWith("//") ? path.toLowerCase() : path;
    };

    const workspaceArchiveStore = (() => {
      const archives = new Map();
      const busyWorkspaces = new Set();
      const listeners = new Set();
      const modelListeners = new Set();
      let version = 0;
      let archiveViewVersion = 0;
      let readRaw = null;
      let viewCache = null;
      let viewRaw = null;
      let viewVersion = -1;

      const isId = v => typeof v === "string" && v !== "";
      const sameList = (a, b) => a === b || (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]));

      function loadLocal() {
        try {
          if (typeof localStorage === "undefined") return;
          const text = localStorage.getItem(WORKSPACE_ARCHIVE_STORAGE_KEY);
          if (text) {
            const parsed = JSON.parse(text);
            if (parsed && typeof parsed.archives === "object" && !Array.isArray(parsed.archives)) {
              for (const [wsId, rec] of Object.entries(parsed.archives)) {
                if (!isId(wsId) || !rec) continue;
                archives.set(wsId, {
                  workspaceId: wsId,
                  archived: rec.archived === true,
                  ...(rec.needsSave === true ? { needsSave: true } : {}),
                  archivedAt: typeof rec.archivedAt === "number" ? rec.archivedAt : Date.now(),
                  sessionIds: Array.isArray(rec.sessionIds) ? rec.sessionIds.filter(isId) : [],
                  pending: Array.isArray(rec.pending) ? rec.pending.filter(isId) : []
                });
              }
              return;
            }
          }
          const legacy = localStorage.getItem(WORKSPACE_ARCHIVE_LEGACY_KEY);
          if (legacy) {
            const parsed = JSON.parse(legacy);
            if (parsed && typeof parsed.hidden === "object" && !Array.isArray(parsed.hidden)) {
              for (const [wsId, ids] of Object.entries(parsed.hidden)) {
                if (!isId(wsId)) continue;
                archives.set(wsId, {
                  workspaceId: wsId,
                  archived: true,
                  archivedAt: Date.now(),
                  needsSave: true,
                  sessionIds: Array.isArray(ids) ? ids.filter(isId) : [],
                  pending: []
                });
              }
              saveLocal(archives.keys());
            }
          }
        } catch (_) {}
      }

      function saveLocal(ids, { fromHost = false } = {}) {
        try {
          if (typeof localStorage === "undefined") return;
          const cached = JSON.parse(localStorage.getItem(WORKSPACE_ARCHIVE_STORAGE_KEY) || "{}");
          const obj = Object.assign(Object.create(null), cached?.archives);
          for (const wsId of ids) {
            // Another window may have a host write awaiting manual retry.
            if (fromHost && obj[wsId]?.needsSave) continue;
            const record = archives.get(wsId);
            if (record) obj[wsId] = record;
            else delete obj[wsId];
          }
          localStorage.setItem(WORKSPACE_ARCHIVE_STORAGE_KEY, JSON.stringify({ version: 1, archives: obj }));
        } catch (_) {}
      }

      const EMPTY_WORKSPACES_SNAPSHOT = Object.freeze({ items: Object.freeze([]) });
      let snapshotCache = { archives, version, busyWorkspaces };

      loadLocal();

      function notify(options = {}) {
        const viewChanged = options?.viewChanged !== false;
        version += 1;
        snapshotCache = { archives, version, busyWorkspaces };
        if (viewChanged) {
          archiveViewVersion += 1;
        }
        let shouldNotifyModel = false;
        if (viewChanged && modelListeners.size > 0) {
          if (viewCache === null) {
            shouldNotifyModel = true;
          } else {
            const prevView = viewCache;
            const nextView = getViewSnapshot();
            shouldNotifyModel = nextView !== prevView;
          }
        }
        for (const listener of [...listeners]) {
          try { listener(); } catch (_) {}
        }
        if (shouldNotifyModel) {
          for (const listener of [...modelListeners]) {
            try { listener(); } catch (_) {}
          }
        }
      }

      function rawSnapshot() {
        if (typeof readRaw === "function") {
          try { return readRaw() ?? EMPTY_WORKSPACES_SNAPSHOT; } catch (_) {}
        }
        return EMPTY_WORKSPACES_SNAPSHOT;
      }

      function getViewSnapshot() {
        const raw = rawSnapshot();
        if (viewCache !== null && viewRaw === raw && viewVersion === archiveViewVersion) {
          return viewCache;
        }
        const prevCache = viewCache;
        const prevRaw = viewRaw;
        viewRaw = raw;
        viewVersion = archiveViewVersion;

        const items = Array.isArray(raw?.items) ? raw.items : [];
        const baseArchived = Array.isArray(raw?.archivedSessionIds) ? raw.archivedSessionIds : [];

        const hasArchived = [...archives.values()].some(r => r.archived === true);
        if (!hasArchived) {
          viewCache = raw;
          return viewCache;
        }

        const visible = items.filter(item => {
          const rec = archives.get(item.workspaceId || item.id);
          return !rec || rec.archived !== true;
        });

        const archivedSet = new Set(baseArchived);
        let changed = false;

        for (const item of items) {
          const wsId = item.workspaceId || item.id;
          const rec = archives.get(wsId);
          if (rec && rec.archived === true) {
            const sids = Array.isArray(item.sessionIds) ? item.sessionIds : [];
            for (const sid of sids) {
              if (!archivedSet.has(sid)) {
                archivedSet.add(sid);
                changed = true;
              }
            }
          }
        }
        for (const rec of archives.values()) {
          if (rec.archived === true && Array.isArray(rec.sessionIds)) {
            for (const sid of rec.sessionIds) {
              if (!archivedSet.has(sid)) {
                archivedSet.add(sid);
                changed = true;
              }
            }
          }
        }

        const finalArchived = changed ? [...archivedSet] : baseArchived;
        const nextView = (visible.length === items.length && finalArchived === baseArchived)
          ? raw
          : { ...raw, items: visible, archivedSessionIds: finalArchived };
        if (prevCache !== null && prevRaw === raw && prevCache !== raw && nextView !== raw
          && sameList(prevCache.items, nextView.items)
          && sameList(prevCache.archivedSessionIds, nextView.archivedSessionIds)) {
          viewCache = prevCache;
          return viewCache;
        }
        viewCache = nextView;
        return viewCache;
      }

      function revealWorkspace(wsId, options = {}) {
        if (!isId(wsId)) return null;
        const existing = archives.get(wsId);
        if (!existing || existing.archived !== true) return null;
        const record = {
          ...existing,
          workspaceId: wsId,
          archived: false,
          sessionIds: Array.isArray(existing.sessionIds) ? [...existing.sessionIds] : [],
          pending: Array.isArray(existing.pending) ? [...existing.pending] : []
        };
        if (busyWorkspaces.has(wsId)) return existing;
        workspaceArchiveStore.markBusy(wsId, true);
        void persistWorkspaceRecord(record).finally(() => workspaceArchiveStore.markBusy(wsId, false));
        if (options && options.silent === false) {
          const msg = smTranslate("notice.workspaceReAdded");
          showNotice(msg);
        }
        return record;
      }

      function installWorkspaceCreate(workspacesService) {
        if (!workspacesService || typeof workspacesService.create !== "function") return null;

        let originalCreate = workspacesService[WORKSPACE_ORIGINAL_CREATE] || workspacesService.create;
        while (originalCreate && (originalCreate.__dshSmWrapper || originalCreate[WORKSPACE_CREATE_MARK])) {
          if (originalCreate.__dshSmUnderlying) originalCreate = originalCreate.__dshSmUnderlying;
          else break;
        }
        workspacesService[WORKSPACE_ORIGINAL_CREATE] = originalCreate;

        const wrappedCreate = async function (...args) {
          const options = args[0];
          const targetPath = typeof options === "string" ? options : (options && typeof options.path === "string" ? options.path : "");
          let knownArchivedId = null;
          if (targetPath) {
            const raw = rawSnapshot();
            const items = Array.isArray(raw?.items) ? raw.items : [];
            const match = !items.some(item => item.defaultEnvironmentId) && items.find(item => item.path && pathKey(item.path) === pathKey(targetPath));
            if (match) {
              const id = match.workspaceId || match.id;
              if (id && archives.get(id)?.archived === true) {
                knownArchivedId = id;
                revealWorkspace(id, { silent: false });
              }
            }
          }

          const res = await originalCreate.apply(this, args);

          const createdId = typeof res === "string" ? res : (res && (res.id || res.workspaceId));
          const targetId = createdId || knownArchivedId;
          if (targetId && archives.get(targetId)?.archived === true) {
            revealWorkspace(targetId, { silent: false });
          }

          return res;
        };
        wrappedCreate.__dshSmWrapper = true;
        wrappedCreate.__dshSmUnderlying = originalCreate;

        const ownCreate = Object.getOwnPropertyDescriptor(workspacesService, "create");
        try {
          workspacesService.create = wrappedCreate;
          Object.defineProperty(workspacesService, WORKSPACE_CREATE_MARK, { value: true, configurable: true, writable: true });
        } catch (err) {
          console.warn("[session-manager] Failed to wrap workspaces.create:", err);
          return null;
        }

        return function dispose() {
          try {
            if (workspacesService.create === wrappedCreate) {
              if (ownCreate !== undefined) Object.defineProperty(workspacesService, "create", ownCreate);
              else workspacesService.create = originalCreate;
            }
            delete workspacesService[WORKSPACE_CREATE_MARK];
            delete workspacesService[WORKSPACE_ORIGINAL_CREATE];
          } catch (_) {}
        };
      }

      function installConnectWorkspace(uiWorkspaceService) {
        if (!uiWorkspaceService || typeof uiWorkspaceService.connectWorkspace !== "function") return null;

        let originalConnect = uiWorkspaceService[UI_ORIGINAL_CONNECT] || uiWorkspaceService.connectWorkspace;
        while (originalConnect && (originalConnect.__dshSmWrapper || originalConnect[UI_CONNECT_MARK])) {
          if (originalConnect.__dshSmUnderlying) originalConnect = originalConnect.__dshSmUnderlying;
          else break;
        }
        uiWorkspaceService[UI_ORIGINAL_CONNECT] = originalConnect;

        const wrappedConnect = async function (workspaceId, ...rest) {
          if (typeof workspaceId === "string" && archives.get(workspaceId)?.archived === true) {
            revealWorkspace(workspaceId, { silent: true });
          }
          return await originalConnect.call(this, workspaceId, ...rest);
        };
        wrappedConnect.__dshSmWrapper = true;
        wrappedConnect.__dshSmUnderlying = originalConnect;

        const ownConnect = Object.getOwnPropertyDescriptor(uiWorkspaceService, "connectWorkspace");
        try {
          uiWorkspaceService.connectWorkspace = wrappedConnect;
          Object.defineProperty(uiWorkspaceService, UI_CONNECT_MARK, { value: true, configurable: true, writable: true });
        } catch (err) {
          console.warn("[session-manager] Failed to wrap uiWorkspace.connectWorkspace:", err);
          return null;
        }

        return function dispose() {
          try {
            if (uiWorkspaceService.connectWorkspace === wrappedConnect) {
              if (ownConnect !== undefined) Object.defineProperty(uiWorkspaceService, "connectWorkspace", ownConnect);
              else uiWorkspaceService.connectWorkspace = originalConnect;
            }
            delete uiWorkspaceService[UI_CONNECT_MARK];
            delete uiWorkspaceService[UI_ORIGINAL_CONNECT];
          } catch (_) {}
        };
      }

      return {
        getSnapshot: () => snapshotCache,
        getVersion: () => version,
        subscribe(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        isArchived(wsId) {
          const rec = archives.get(wsId);
          return rec ? rec.archived === true : false;
        },
        isBusy(wsId) {
          return busyWorkspaces.has(wsId);
        },
        getRecord(wsId) {
          return archives.get(wsId) || null;
        },
        getAllRecords() {
          return archives;
        },
        rawSnapshot,
        getViewSnapshot,
        setReadRaw(fn) {
          readRaw = fn;
          viewCache = null;
          viewRaw = null;
          viewVersion = -1;
        },
        notify,
        syncFromHost(hostArchives) {
          if (!hostArchives || typeof hostArchives !== "object" || Array.isArray(hostArchives)) return;
          const changed = [];
          const ids = new Set([...archives.keys(), ...Object.keys(hostArchives)]);
          for (const wsId of ids) {
            const existing = archives.get(wsId);
            if (existing?.needsSave || busyWorkspaces.has(wsId)) continue;
            if (!Object.hasOwn(hostArchives, wsId)) {
              archives.delete(wsId);
              changed.push(wsId);
              continue;
            }
            const rec = hostArchives[wsId];
            if (!isId(wsId) || !rec) continue;
            const next = {
              workspaceId: wsId,
              archived: rec.archived === true,
              archivedAt: rec.archivedAt,
              sessionIds: Array.isArray(rec.sessionIds) ? rec.sessionIds.filter(isId) : [],
              pending: Array.isArray(rec.pending) ? rec.pending.filter(isId) : []
            };
            if (JSON.stringify(existing) === JSON.stringify(next)) continue;
            archives.set(wsId, next);
            changed.push(wsId);
          }
          if (changed.length) {
            saveLocal(changed, { fromHost: true });
            notify();
          }
        },
        markBusy(wsId, busy) {
          const nextBusy = Boolean(busy);
          if (nextBusy === busyWorkspaces.has(wsId)) return;
          if (nextBusy) busyWorkspaces.add(wsId);
          else busyWorkspaces.delete(wsId);
          notify({ viewChanged: false });
        },
        saveArchiveRecord(wsId, record) {
          archives.set(wsId, record);
          saveLocal([wsId]);
          notify();
        },
        removeArchiveRecord(wsId) {
          archives.delete(wsId);
          saveLocal([wsId]);
          notify();
        },
        revealWorkspace,
        installWorkspaceCreate,
        installConnectWorkspace,
        installWorkspaceModel(model) {
          if (!model || model[WORKSPACE_MODEL_MARK] === true) return null;
          const originalGetSnapshot = model.getSnapshot;
          const originalSubscribe = model.subscribe;
          if (typeof originalGetSnapshot !== "function" || typeof originalSubscribe !== "function") return null;

          readRaw = () => {
            try { return originalGetSnapshot.call(model); }
            catch (err) { console.warn("[session-manager] Failed to read raw workspaces snapshot:", err); return { items: [] }; }
          };

          const wrappedGetSnapshot = function () {
            return getViewSnapshot();
          };
          const wrappedSubscribe = function (listener) {
            const off = originalSubscribe.call(model, listener);
            modelListeners.add(listener);
            return () => {
              modelListeners.delete(listener);
              if (typeof off === "function") off();
            };
          };

          const ownGetSnapshot = Object.getOwnPropertyDescriptor(model, "getSnapshot");
          const ownSubscribe = Object.getOwnPropertyDescriptor(model, "subscribe");

          try {
            model.getSnapshot = wrappedGetSnapshot;
            model.subscribe = wrappedSubscribe;
            Object.defineProperty(model, WORKSPACE_MODEL_MARK, { value: true, configurable: true });
          } catch (err) {
            console.warn("[session-manager] Failed to wrap workspaces.list:", err);
            return null;
          }

          return function dispose() {
            try {
              if (model.getSnapshot === wrappedGetSnapshot) {
                if (ownGetSnapshot !== undefined) Object.defineProperty(model, "getSnapshot", ownGetSnapshot);
                else delete model.getSnapshot;
              }
              if (model.subscribe === wrappedSubscribe) {
                if (ownSubscribe !== undefined) Object.defineProperty(model, "subscribe", ownSubscribe);
                else delete model.subscribe;
              }
              if (model[WORKSPACE_MODEL_MARK] === true) delete model[WORKSPACE_MODEL_MARK];
            } catch (_) {}
            listeners.clear();
            modelListeners.clear();
            viewCache = null;
            viewRaw = null;
            viewVersion = -1;
          };
        }
      };
    })();

    if (typeof window !== "undefined") {
      window.revealWorkspace = (id, opts) => workspaceArchiveStore.revealWorkspace(id, opts);
    }
    if (typeof globalThis !== "undefined") {
      globalThis.revealWorkspace = (id, opts) => workspaceArchiveStore.revealWorkspace(id, opts);
    }

    const SM_SELECT_SELECTOR = ".sm-viewSelect, .sm-settingsSelect, .sm-wsSortSelect, .sm-prioritySelectInline, .sm-panelDialog select, .sm-nativeDialog select, .sm-settingsCard select";

    let activeCustomSelect = null;
    let activeCustomMenu = null;

    function closeCustomSelect() {
      if (activeCustomMenu) {
        try { activeCustomMenu.remove(); } catch (_) {}
        activeCustomMenu = null;
      }
      if (typeof document !== "undefined") {
        try {
          const oldMenus = document.querySelectorAll(".sm-customSelectMenu");
          for (let i = 0; i < oldMenus.length; i++) {
            try { oldMenus[i].remove(); } catch (_) {}
          }
        } catch (_) {}
      }
      if (activeCustomSelect) {
        try { activeCustomSelect.classList.remove("sm-selectExpanded"); } catch (_) {}
        activeCustomSelect = null;
      }
    }

    function applyCustomSelection(select, val) {
      closeCustomSelect();
      if (!select) return;
      if (select.value !== val) {
        try {
          const descriptor = Object.getOwnPropertyDescriptor(window.HTMLSelectElement?.prototype || {}, "value");
          if (descriptor && descriptor.set) {
            descriptor.set.call(select, val);
          } else {
            select.value = val;
          }
        } catch (_) {
          select.value = val;
        }
        try {
          const Evt = typeof Event !== "undefined" ? Event : (typeof window !== "undefined" ? window.Event : null);
          if (Evt) {
            select.dispatchEvent(new Evt("input", { bubbles: true }));
            select.dispatchEvent(new Evt("change", { bubbles: true }));
          } else if (typeof select.dispatchEvent === "function") {
            select.dispatchEvent({ type: "input", bubbles: true });
            select.dispatchEvent({ type: "change", bubbles: true });
          }
        } catch (_) {
          try {
            select.dispatchEvent({ type: "input", bubbles: true });
            select.dispatchEvent({ type: "change", bubbles: true });
          } catch (_) {}
        }
        try {
          const key = Object.keys(select).find(k => k.startsWith("__reactProps") || k.startsWith("__reactEventHandlers"));
          if (key && typeof select[key]?.onChange === "function") {
            select[key].onChange({ target: select, currentTarget: select });
          }
        } catch (_) {}
      }
    }

    function openCustomSelect(select) {
      if (!select || select.disabled) return;
      if (activeCustomSelect === select && activeCustomMenu) {
        closeCustomSelect();
        return;
      }
      closeCustomSelect();

      const options = Array.from(select.options || []);
      if (options.length === 0) return;

      const doc = select.ownerDocument || (typeof document !== "undefined" ? document : null);
      if (!doc || !doc.body) return;

      activeCustomSelect = select;
      select.classList.add("sm-selectExpanded");

      const menu = doc.createElement("div");
      menu.className = "sm-customSelectMenu";
      menu.setAttribute("role", "listbox");
      const ariaLabel = select.getAttribute("aria-label");
      if (ariaLabel) menu.setAttribute("aria-label", ariaLabel);

      try {
        const theme = doc.documentElement?.getAttribute?.("data-sm-theme") || (doc.body?.getAttribute?.("data-ds-dark-theme") === "true" ? "dark" : null);
        if (theme && typeof menu.setAttribute === "function") menu.setAttribute("data-sm-theme", theme);
        const cs = typeof window !== "undefined" && typeof window.getComputedStyle === "function" ? window.getComputedStyle(select) : null;
        if (cs) {
          if (cs.colorScheme) menu.style.colorScheme = cs.colorScheme;
          if (cs.fontFamily) menu.style.fontFamily = cs.fontFamily;
        }
      } catch (_) {}

      options.forEach((opt) => {
        const item = doc.createElement("div");
        const isSelected = opt.value === select.value || opt.selected;
        item.className = "sm-customSelectOption" +
          (isSelected ? " sm-customSelectOptionSelected" : "") +
          (opt.disabled ? " sm-customSelectOptionDisabled" : "");
        item.setAttribute("role", "option");
        item.setAttribute("aria-selected", isSelected ? "true" : "false");
        item.title = opt.title || opt.text || opt.label || opt.value || "";

        const labelSpan = doc.createElement("span");
        labelSpan.className = "sm-customSelectOptionLabel";
        labelSpan.textContent = opt.text || opt.label || opt.value;
        if (typeof item.appendChild === "function") {
          item.appendChild(labelSpan);
        } else if (item.children && Array.isArray(item.children)) {
          item.children.push(labelSpan);
        }

        if (isSelected) {
          const checkSpan = doc.createElement("span");
          checkSpan.className = "sm-customSelectOptionCheck";
          checkSpan.textContent = "✓";
          if (typeof item.appendChild === "function") {
            item.appendChild(checkSpan);
          } else if (item.children && Array.isArray(item.children)) {
            item.children.push(checkSpan);
          }
        }

        const handleOptClick = (e) => {
          if (e && e.preventDefault) e.preventDefault();
          if (e && e.stopPropagation) e.stopPropagation();
          if (opt.disabled) return;
          applyCustomSelection(select, opt.value);
        };
        if (typeof item.addEventListener === "function") {
          item.addEventListener("mousedown", handleOptClick);
        } else {
          item.onmousedown = handleOptClick;
        }

        if (typeof menu.appendChild === "function") {
          menu.appendChild(item);
        } else if (menu.children && Array.isArray(menu.children)) {
          menu.children.push(item);
        }
      });

      if (typeof doc.body?.appendChild === "function") {
        doc.body.appendChild(menu);
      }
      activeCustomMenu = menu;

      const clientRect = select.getBoundingClientRect();
      const viewport = window.visualViewport;
      const viewportLeft = viewport?.offsetLeft || 0;
      const viewportTop = viewport?.offsetTop || 0;
      const viewportWidth = viewport?.width || window.innerWidth || 1200;
      const viewportHeight = viewport?.height || window.innerHeight || 800;
      // Match rc.2+ Menu.anchorPoint: WebKit reports client coordinates in the
      // visual viewport, while fixed-position overlays use layout coordinates.
      const webkit = typeof window.CSS?.supports === "function" && window.CSS.supports("-webkit-backdrop-filter", "none");
      const rect = {
        left: clientRect.left + (webkit ? viewportLeft : 0),
        top: clientRect.top + (webkit ? viewportTop : 0),
        bottom: clientRect.bottom + (webkit ? viewportTop : 0),
        width: clientRect.width
      };
      const spaceBelow = viewportTop + viewportHeight - rect.bottom;
      const spaceAbove = rect.top - viewportTop;
      const estimatedHeight = Math.min(260, Math.max(36, options.length * 30 + 8));
      const dropUp = spaceBelow < estimatedHeight && spaceAbove > spaceBelow;
      menu.style.maxHeight = Math.max(0, Math.min(260, (dropUp ? spaceAbove : spaceBelow) - 12)) + "px";

      if (dropUp) {
        menu.style.bottom = ((typeof window !== "undefined" ? window.innerHeight : 800) - rect.top + 4) + "px";
        menu.style.top = "auto";
        menu.classList.add("sm-customSelectMenu-dropUp");
      } else {
        menu.style.top = (rect.bottom + 4) + "px";
        menu.style.bottom = "auto";
      }

      const selectWidth = Math.min(rect.width || 120, Math.max(1, viewportWidth - 16));
      if (selectWidth > 0) {
        menu.style.width = selectWidth + "px";
        menu.style.minWidth = selectWidth + "px";
        menu.style.maxWidth = selectWidth + "px";
        menu.style.boxSizing = "border-box";
      } else {
        menu.style.minWidth = "120px";
      }
      menu.style.left = Math.max(viewportLeft + 8, Math.min(rect.left, viewportLeft + viewportWidth - selectWidth - 8)) + "px";
      menu.style.right = "auto";

      const selectedEl = typeof menu.querySelector === "function" ? menu.querySelector(".sm-customSelectOptionSelected") : null;
      if (selectedEl && typeof selectedEl.scrollIntoView === "function") {
        selectedEl.scrollIntoView({ block: "nearest" });
      }
    }

    function getTargetSmSelect(target) {
      if (!target || typeof target.closest !== "function") return null;
      const direct = target.closest(SM_SELECT_SELECTOR);
      if (direct && direct.tagName === "SELECT") return direct;
      const container = target.closest(".sm-wsSortField, .sm-annotationPriority, .sm-viewField, .sm-moveSection, .sm-settingsRow, .sm-customSelectWrapper");
      if (container) {
        const sel = container.querySelector("select");
        if (sel && sel.tagName === "SELECT") return sel;
      }
      return null;
    }

    function installCustomDropdownInterceptor() {
      if (typeof document === "undefined" || typeof document.addEventListener !== "function") {
        return () => {};
      }

      if (typeof window !== "undefined" && typeof window.__dshSmDropdownInterceptorOff === "function") {
        try { window.__dshSmDropdownInterceptorOff(); } catch (_) {}
      }

      const onMouseDown = (e) => {
        if (activeCustomMenu && activeCustomMenu.contains(e.target)) return;
        if (e.target?.closest?.("button, input, textarea, a")) return;

        const select = getTargetSmSelect(e.target);
        if (select) {
          e.preventDefault();
          e.stopPropagation();
          if (select.disabled) return;
          try { select.focus(); } catch (_) {}
          openCustomSelect(select);
          return;
        }

        if (activeCustomMenu) {
          closeCustomSelect();
        }
      };

      const onClick = (e) => {
        if (e.target?.closest?.("button, input, textarea, a")) return;
        const select = getTargetSmSelect(e.target);
        if (select) {
          e.preventDefault();
          e.stopPropagation();
        }
      };

      const onKeyDown = (e) => {
        if (e.key === "Escape") {
          if (activeCustomMenu) {
            e.preventDefault();
            e.stopPropagation();
            closeCustomSelect();
          }
          return;
        }

        const focused = document.activeElement;
        const targetSelect = activeCustomSelect || getTargetSmSelect(focused);
        if (!targetSelect || targetSelect.tagName !== "SELECT") return;

        if (e.key === "Enter" || e.key === " ") {
          if (!activeCustomMenu) {
            e.preventDefault();
            e.stopPropagation();
            openCustomSelect(targetSelect);
          } else {
            e.preventDefault();
            e.stopPropagation();
            closeCustomSelect();
          }
        } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          e.stopPropagation();
          const opts = Array.from(targetSelect.options || []).filter(o => !o.disabled);
          if (opts.length === 0) return;
          const currentIdx = opts.findIndex(o => o.value === targetSelect.value);
          const step = e.key === "ArrowDown" ? 1 : -1;
          const nextIdx = (currentIdx + step + opts.length) % opts.length;
          applyCustomSelection(targetSelect, opts[nextIdx].value);
          openCustomSelect(targetSelect);
        }
      };

      const onResizeOrScroll = (e) => {
        // Ignore scrolls that originate inside the open menu: the listener is bound on
        // window with capture=true, so scrolling the menu's own option list (wheel or
        // scrollbar drag) would otherwise close it immediately.
        // Reference: PR #37
        if (activeCustomMenu && e && e.type === "scroll" && e.target && typeof activeCustomMenu.contains === "function" && activeCustomMenu.contains(e.target)) {
          return;
        }
        if (activeCustomMenu) closeCustomSelect();
      };

      document.addEventListener("mousedown", onMouseDown, true);
      document.addEventListener("click", onClick, true);
      document.addEventListener("keydown", onKeyDown, true);
      if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
        window.addEventListener("resize", onResizeOrScroll, { passive: true });
        window.addEventListener("scroll", onResizeOrScroll, { passive: true, capture: true });
      }
      const visualViewport = typeof window !== "undefined" ? window.visualViewport : null;
      visualViewport?.addEventListener?.("resize", onResizeOrScroll, { passive: true });
      visualViewport?.addEventListener?.("scroll", onResizeOrScroll, { passive: true });

      const dispose = function dispose() {
        visualViewport?.removeEventListener?.("resize", onResizeOrScroll);
        visualViewport?.removeEventListener?.("scroll", onResizeOrScroll);
        closeCustomSelect();
        document.removeEventListener("mousedown", onMouseDown, true);
        document.removeEventListener("click", onClick, true);
        document.removeEventListener("keydown", onKeyDown, true);
        if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
          window.removeEventListener("resize", onResizeOrScroll);
          window.removeEventListener("scroll", onResizeOrScroll, true);
        }
        if (typeof window !== "undefined" && window.__dshSmDropdownInterceptorOff === dispose) {
          window.__dshSmDropdownInterceptorOff = null;
        }
      };
      if (typeof window !== "undefined") {
        window.__dshSmDropdownInterceptorOff = dispose;
      }
      return dispose;
    }

    async function persistWorkspaceRecord(record, t = smTranslate) {
      const { workspaceId, archived, archivedAt, sessionIds, pending } = record;
      const next = { workspaceId, archived, archivedAt, sessionIds, pending };
      workspaceArchiveStore.saveArchiveRecord(workspaceId, { ...next, needsSave: true });
      try {
        const response = archived
          ? await callApi("/workspace-archive", next)
          : await callApi("/workspace-unarchive", { workspaceId, sessionIds, pending, retainSessionIds: sessionIds.length > 0 });
        if (response?.ok !== true) throw new Error(response?.error || "Invalid workspace response");
        if (archived || pending.length || sessionIds.length) workspaceArchiveStore.saveArchiveRecord(workspaceId, next);
        else workspaceArchiveStore.removeArchiveRecord(workspaceId);
        return true;
      } catch (error) {
        showNotice(t("workspace.save.failed", { message: error?.message || String(error) }));
        return false;
      }
    }

    async function retryWorkspaceSave(record, t) {
      if (workspaceArchiveStore.isBusy(record.workspaceId)) return false;
      workspaceArchiveStore.markBusy(record.workspaceId, true);
      try { return await persistWorkspaceRecord(record, t); }
      finally { workspaceArchiveStore.markBusy(record.workspaceId, false); }
    }

    async function executeArchiveWorkspace(workspaceId, { allWorkspaces, t = smTranslate } = {}) {
      if (workspaceArchiveStore.isBusy(workspaceId)) return false;
      const previous = workspaceArchiveStore.getRecord(workspaceId);
      if (previous?.needsSave || previous?.pending?.length || previous?.archived) return false;
      const raw = workspaceArchiveStore.rawSnapshot();
      const rawItems = Array.isArray(raw?.items) ? raw.items : [];
      const rawItem = rawItems.find(w => (w.workspaceId || w.id) === workspaceId);
      const ws = (Array.isArray(allWorkspaces) ? allWorkspaces.find(w => w.id === workspaceId) : null) || rawItem;
      if (!ws) return false;

      const allSessionIds = Array.isArray(ws.sessionIds) ? ws.sessionIds : [];
      if (allSessionIds.length && !Array.isArray(raw?.archivedSessionIds)) {
        showNotice(t("workspace.archive.unknown"));
        return false;
      }
      const hostArchivedSet = new Set(raw?.archivedSessionIds || []);
      const toArchive = allSessionIds.filter(id => !hostArchivedSet.has(id));

      workspaceArchiveStore.markBusy(workspaceId, true);
      const succeeded = [];
      let failureError = null;

      try {
        for (const sid of toArchive) {
          try {
            const item = await runArchiveCommand("archive", sid, { stopActivity: false });
            if (item.status === "success") succeeded.push(sid);
          } catch (err) {
            failureError = err;
            break;
          }
        }

        if (failureError) {
          const pending = [];
          for (const sid of succeeded) {
            try { await runArchiveCommand("unarchive", sid); }
            catch { pending.push(sid); }
          }
          const messages = [t("workspace.archive.failed", { message: failureError.message || String(failureError) })];
          if (pending.length) {
            await persistWorkspaceRecord({
              workspaceId, archived: false, archivedAt: previous?.archivedAt ?? Date.now(),
              sessionIds: previous?.sessionIds || [], pending
            }, t);
            messages.push(t("workspace.restore.pending", { ids: pending.join(", ") }));
          }
          showNotice(messages.join("\n"));
          return false;
        }

        const combinedSessionIds = Array.from(new Set([...(previous?.sessionIds || []), ...succeeded]));
        const record = {
          workspaceId,
          archived: true,
          archivedAt: Date.now(),
          sessionIds: combinedSessionIds,
          pending: []
        };
        const saved = await persistWorkspaceRecord(record, t);

        const currentId = activeClientCtx?.sessions?.list?.getSnapshot?.()?.current
          || activeClientCtx?.uiWorkspace?.mainReference?.sessionId;
        if (currentId && succeeded.includes(currentId)) {
          try {
            activeClientCtx?.uiWorkspace?.clearMain?.();
          } catch (_) {}
        }

        try { await activeClientCtx?.sessions?.refresh?.(); } catch (_) {}
        try { await activeClientCtx?.workspaces?.refresh?.(); } catch (_) {}
        return saved;
      } finally {
        workspaceArchiveStore.markBusy(workspaceId, false);
      }
    }

    async function executeUnarchiveWorkspace(workspaceId, { t = smTranslate } = {}) {
      if (workspaceArchiveStore.isBusy(workspaceId)) return false;
      const record = workspaceArchiveStore.getRecord(workspaceId);
      if (!record) return true;
      if (record.needsSave) return false;
      workspaceArchiveStore.markBusy(workspaceId, true);
      try {
        const raw = workspaceArchiveStore.rawSnapshot();
        const hostArchivedSet = new Set(Array.isArray(raw?.archivedSessionIds) ? raw.archivedSessionIds : []);
        const idsToRestore = new Set(record.pending?.length ? record.pending : record.sessionIds);
        const failed = [];

        for (const sid of idsToRestore) {
          if (!record.pending?.length && Array.isArray(raw?.archivedSessionIds) && !hostArchivedSet.has(sid)) continue;
          try {
            await runArchiveCommand("unarchive", sid);
          } catch (err) {
            failed.push(sid);
          }
        }

        const saved = await persistWorkspaceRecord({
          ...record,
          archived: record.archived && failed.length > 0,
          sessionIds: record.archived && !failed.length ? [] : record.sessionIds,
          pending: failed
        }, t);
        if (failed.length) {
          showNotice(t("workspace.restore.pending", { ids: failed.join(", ") }));
          return false;
        }
        if (!saved) return false;

        try { await activeClientCtx?.sessions?.refresh?.(); } catch (_) {}
        try { await activeClientCtx?.workspaces?.refresh?.(); } catch (_) {}
        return true;
      } finally {
        workspaceArchiveStore.markBusy(workspaceId, false);
      }
    }

    function WorkspaceArchiveIcon({ unarchive, loading }) {
      const [showSpinner, setShowSpinner] = useState(false);
      useEffect(() => {
        setShowSpinner(false);
        if (!loading) return;
        const timer = setTimeout(() => setShowSpinner(true), 300);
        return () => clearTimeout(timer);
      }, [loading]);
      return loading && showSpinner
        ? h("span", { className: "sm-workspaceSpinner", "aria-hidden": true })
        : HeaderArchiveIcon({ unarchive });
    }

    const EMPTY_ANNOTATION = Object.freeze({ favorite: false, reviewLater: false, tags: Object.freeze([]), note: "", priority: 3, revision: 0 });
    const validAnnotation = value => value && typeof value.favorite === "boolean" && typeof value.reviewLater === "boolean" && Array.isArray(value.tags) && value.tags.every(tag => typeof tag === "string") && typeof value.note === "string" && (value.priority === null || Number.isInteger(value.priority) && value.priority >= 1 && value.priority <= 5) && Number.isSafeInteger(value.revision) && value.revision >= 0;
    const annotationOf = (state, id) => Object.hasOwn(state.entries, id) ? state.entries[id] : EMPTY_ANNOTATION;
    const annotationStore = (() => {
      let state = { entries: {}, loaded: false, loading: false, error: null, pending: new Set() };
      const listeners = new Set();
      let tail = Promise.resolve(); let loading; let refreshAgain = false;
      const publish = patch => { state = { ...state, ...patch }; for (const listener of [...listeners]) listener(); };
      const enqueue = operation => { const result = tail.then(operation); tail = result.catch(() => {}); return result; };
      const apiError = data => Object.assign(new Error(data?.error || "Annotation request failed"), { code: data?.code });
      const store = {
        notify: null,
        getSnapshot: () => state,
        subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
        hasSubscribers: () => listeners.size > 0,
        load(force = false) {
          if (loading) { if (force) refreshAgain = true; return loading; }
          if (state.loaded && !force) return Promise.resolve();
          publish({ loading: true, error: null });
          loading = enqueue(async () => {
            const data = await fetchApi("/annotations", { cache: "no-store" });
            if (!data?.ok) throw apiError(data);
            const entries = data.result?.annotations;
            if (!entries || typeof entries !== "object" || Array.isArray(entries)
              || Object.values(entries).some(value => !validAnnotation(value))) throw new Error("Invalid annotation response");
            publish({ entries, loaded: true, error: null });
          }).catch(error => { publish({ error: error instanceof Error ? error.message : String(error) }); })
            .finally(() => { loading = null; publish({ loading: false }); if (refreshAgain) { refreshAgain = false; void store.load(true); } });
          return loading;
        },
        save(id, patch, expectedRevision) {
          if (state.pending.has(id)) return Promise.reject(new Error("This session's annotations are being saved"));
          if (!state.loaded || state.error) return Promise.reject(new Error(state.error || "Annotations have not loaded yet"));
          publish({ pending: new Set([...state.pending, id]) });
          return enqueue(async () => {
            const data = await callApi("/annotations", { sessionId: id, patch, ...(expectedRevision !== undefined ? { expectedRevision } : {}) });
            if (!data?.ok) throw apiError(data);
            const annotation = data.result?.annotation;
            if (!validAnnotation(annotation)) throw new Error("Invalid annotation response");
            publish({ entries: { ...state.entries, [id]: annotation } });
            try { store.notify?.(); } catch (_) { /* cross-tab sync is best-effort */ }
            return annotation;
          }).finally(() => { const pending = new Set(state.pending); pending.delete(id); publish({ pending }); });
        }
      };
      return store;
    })();
    const useAnnotations = (refreshOnMount = false) => {
      const state = useSyncExternalStore(annotationStore.subscribe, annotationStore.getSnapshot, annotationStore.getSnapshot);
      useEffect(() => { void annotationStore.load(refreshOnMount); }, [refreshOnMount]);
      return state;
    };

const nonDefaultPriority = value => value != null && value !== 3;
    const subscribeSidebarOptions = notify => updateStore.subscribe(notify);
    const showSidebarMarks = () => updateStore.getSidebarOption("sidebarMarks");
    const noSubscription = () => () => {};

    // Read the shared annotation snapshot by id. Sidebar rows never retain or
    // open a session, and a missing or unchanged mark has a stable identity.
    function SidebarMarks({ sessionId, t, details = false }) {
      const enabled = useSyncExternalStore(subscribeSidebarOptions, showSidebarMarks, showSidebarMarks);
      const read = () => {
        const state = annotationStore.getSnapshot();
        return enabled && state.loaded && !state.error ? annotationOf(state, sessionId) : EMPTY_ANNOTATION;
      };
      const mark = useSyncExternalStore(enabled ? annotationStore.subscribe : noSubscription, read, read);
      useEffect(() => {
        if (enabled && !annotationStore.getSnapshot().error) void annotationStore.load();
      }, [enabled]);
      const priority = nonDefaultPriority(mark.priority) ? mark.priority : null;
      if (!mark.favorite && !mark.reviewLater && !priority) return null;
      const label = [
        mark.favorite && t("marks.favorite"), mark.reviewLater && t("marks.review"),
        priority && ("P" + priority + " · " + t("marks.priority." + priority))
      ].filter(Boolean).join("  ·  ");
      if (details) return h("span", { className: "sm-sidebarMarkDetails" }, label);
      return h("span", { className: "sm-sidebarMarks", role: "img", "aria-label": label },
        mark.favorite ? HeaderStarIcon({ size: 12, filled: true }) : null,
        mark.reviewLater ? HeaderClockIcon({ size: 12, active: true }) : null,
        priority ? h("span", { className: "sm-priorityBadge sm-priority-" + priority }, "P" + priority) : null
      );
    }

    function workspaceMarks(counts, t) {
      if (!counts) return null;
      const badges = [];
      const add = (key, label, icon = null) => {
        const count = counts[key];
        if (!count) return;
        const title = label + " · " + count;
        badges.push(h("span", { key, "data-sm-mark": key, role: "img", "aria-label": title, title },
          icon, icon ? count : key + "×" + count));
      };
      add("favorite", t("marks.favorite"), HeaderStarIcon({ size: 12, filled: true }));
      add("reviewLater", t("marks.review"), HeaderClockIcon({ size: 12, active: true }));
      for (const p of [1, 2, 4, 5]) add("P" + p, t("marks.priority." + p));
      return badges.length ? h("span", { className: "sm-workspaceMarks" }, badges) : null;
    }

    function HeaderStarIcon(props = {}) {
      const size = props.size || 14;
      const filled = !!props.filled;
      return h("svg", {
        viewBox: "0 0 24 24",
        width: size,
        height: size,
        fill: "none",
        stroke: filled ? "var(--sm-accent)" : "currentColor",
        strokeWidth: "1.5",
        strokeLinecap: "round",
        strokeLinejoin: "round",
        "aria-hidden": "true",
        style: { display: "block" }
      },
        h("polygon", { points: "12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" })
      );
    }

    function HeaderClockIcon(props = {}) {
      const size = props.size || 14;
      const active = !!props.active;
      return h("svg", {
        viewBox: "0 0 24 24",
        width: size,
        height: size,
        fill: "none",
        stroke: active ? "var(--sm-accent)" : "currentColor",
        strokeWidth: "1.5",
        strokeLinecap: "round",
        strokeLinejoin: "round",
        "aria-hidden": "true",
        style: { display: "block" }
      },
        h("circle", { cx: 12, cy: 12, r: 9 }),
        h("polyline", { points: "12 7 12 12 15 14" })
      );
    }

    function HeaderTagIcon(props = {}) {
      const size = props.size || 14;
      return h("svg", {
        viewBox: "0 0 24 24",
        width: size,
        height: size,
        fill: "none",
        stroke: "currentColor",
        strokeWidth: "1.5",
        strokeLinecap: "round",
        strokeLinejoin: "round",
        "aria-hidden": "true",
        style: { display: "block" }
      },
        h("path", { d: "M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z" }),
        h("line", { x1: 7, y1: 7, x2: 7.01, y2: 7 })
      );
    }

    function HeaderArchiveIcon(props = {}) {
      const size = props.size || 14;
      const isUnarchive = !!props.unarchive;
      return h("svg", {
        viewBox: "0 0 24 24",
        width: size,
        height: size,
        fill: "none",
        stroke: "currentColor",
        strokeWidth: "1.5",
        strokeLinecap: "round",
        strokeLinejoin: "round",
        "aria-hidden": "true",
        style: { display: "block" }
      },
        h("polyline", { points: "21 8 21 21 3 21 3 8" }),
        h("rect", { x: 1, y: 3, width: 22, height: 5, rx: 1 }),
        isUnarchive
          ? h(React.Fragment, null,
              h("polyline", { points: "10 12 12 10 14 12" }),
              h("line", { x1: 12, y1: 10, x2: 12, y2: 16 })
            )
          : h(React.Fragment, null,
              h("polyline", { points: "10 14 12 16 14 14" }),
              h("line", { x1: 12, y1: 16, x2: 12, y2: 10 })
            )
      );
    }

    function HeaderMoveIcon(props = {}) {
      const size = props.size || 14;
      return h("svg", {
        viewBox: "0 0 24 24",
        width: size,
        height: size,
        fill: "none",
        stroke: "currentColor",
        strokeWidth: "1.5",
        strokeLinecap: "round",
        strokeLinejoin: "round",
        "aria-hidden": "true",
        style: { display: "block" }
      },
        h("polyline", { points: "17 4 21 8 17 12" }),
        h("line", { x1: 3, y1: 8, x2: 21, y2: 8 }),
        h("polyline", { points: "7 20 3 16 7 12" }),
        h("line", { x1: 21, y1: 16, x2: 3, y2: 16 })
      );
    }

    function HeaderTrashIcon(props = {}) {
      const size = props.size || 14;
      return h("svg", {
        viewBox: "0 0 24 24",
        width: size,
        height: size,
        fill: "none",
        stroke: "currentColor",
        strokeWidth: "1.5",
        strokeLinecap: "round",
        strokeLinejoin: "round",
        "aria-hidden": "true",
        style: { display: "block" }
      },
        h("polyline", { points: "3 6 5 6 21 6" }),
        h("path", { d: "M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" })
      );
    }

    function PresetIcon() {
      return h("svg", {
        viewBox: "0 0 24 24", width: 14, height: 14,
        fill: "none", stroke: "currentColor", strokeWidth: "1.5",
        strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": "true",
        style: { display: "block" }
      },
        h("path", { d: "M3 6h3m4 0h11M3 12h11m4 0h3M3 18h5m4 0h9" }),
        h("circle", { cx: 8, cy: 6, r: 2 }),
        h("circle", { cx: 16, cy: 12, r: 2 }),
        h("circle", { cx: 10, cy: 18, r: 2 })
      );
    }

    function SearchIcon(props = {}) {
      const size = props.size || 14;
      return h("svg", {
        viewBox: "0 0 24 24",
        width: size,
        height: size,
        fill: "none",
        stroke: "currentColor",
        strokeWidth: "1.8",
        strokeLinecap: "round",
        strokeLinejoin: "round",
        "aria-hidden": "true",
        style: { display: "block" }
      },
        h("circle", { cx: 11, cy: 11, r: 7 }),
        h("path", { d: "m20 20-3.5-3.5" })
      );
    }

    function NoteIcon(props = {}) {
      const size = props.size || 12;
      return h("svg", {
        viewBox: "0 0 24 24",
        width: size,
        height: size,
        fill: "none",
        stroke: "currentColor",
        strokeWidth: "1.8",
        strokeLinecap: "round",
        strokeLinejoin: "round",
        "aria-hidden": "true",
        style: { display: "block" }
      },
        h("path", { d: "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" }),
        h("path", { d: "M14 3v5h5M9 13h6M9 17h4" })
      );
    }

    function EmptyIcon(props = {}) {
      const size = props.size || 28;
      return h("svg", {
        viewBox: "0 0 24 24",
        width: size,
        height: size,
        fill: "none",
        stroke: "currentColor",
        strokeWidth: "1.5",
        strokeLinecap: "round",
        strokeLinejoin: "round",
        "aria-hidden": "true",
        style: { display: "block" }
      },
        h("path", { d: "M22 12h-6l-2 3h-4l-2-3H2" }),
        h("path", { d: "M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" })
      );
    }

    function HeaderEllipsisIcon(props = {}) {
      const size = props.size || 14;
      return h("svg", {
        viewBox: "0 0 24 24",
        width: size,
        height: size,
        fill: "currentColor",
        stroke: "none",
        "aria-hidden": "true",
        style: { display: "block" }
      },
        h("circle", { cx: 12, cy: 12, r: 2 }),
        h("circle", { cx: 19, cy: 12, r: 2 }),
        h("circle", { cx: 5, cy: 12, r: 2 })
      );
    }

    const annotationButtons = (id, title, t, state, className, onToggle, onEdit, disabled = false, editorOpen = false) => {
      const value = annotationOf(state, id);
      const busy = disabled || !state.loaded || !!state.error || state.pending.has(id);
      const favoriteDesc = t(value.favorite ? "marks.favorite.remove" : "marks.favorite.add");
      const reviewDesc = t(value.reviewLater ? "marks.review.remove" : "marks.review.add");
      const favoriteLabel = favoriteDesc + ": " + title;
      const reviewLabel = reviewDesc + ": " + title;
      const isHeader = className === "sm-headerBtn";
      const priorityInfo = ` (P${value.priority ?? 3})`;
      return h(React.Fragment, null,
        renderTip(favoriteDesc, h("button", { type: "button", className: className + " sm-markIcon" + (value.favorite ? " sm-markOn" : ""), disabled: busy, "aria-label": favoriteLabel, "aria-pressed": value.favorite, onClick: () => onToggle({ favorite: !value.favorite }) },
          h("span", { className: "sm-headerBtnIcon" }, HeaderStarIcon({ filled: value.favorite }))
        )),
        renderTip(reviewDesc, h("button", { type: "button", className: className + " sm-markIcon" + (value.reviewLater ? " sm-markOn" : ""), disabled: busy, "aria-label": reviewLabel, "aria-pressed": value.reviewLater, onClick: () => onToggle({ reviewLater: !value.reviewLater }) },
          h("span", { className: "sm-headerBtnIcon" }, HeaderClockIcon({ active: value.reviewLater }))
        )),
        renderTip(t("marks.edit.aria") + priorityInfo, h("button", {
          type: "button",
          className: className + (isHeader ? " sm-headerSecondaryAction" : " sm-rowBtnIcon") + (editorOpen ? " sm-annotationToggleOpen sm-headerBtnActive sm-rowBtnActive" : ""),
          disabled: busy,
          "aria-label": t("marks.edit.aria") + ": " + title,
          ...(isHeader ? { "aria-expanded": editorOpen } : {}),
          onClick: e => onEdit(e)
        },
          h("span", { className: "sm-headerBtnIcon" }, HeaderTagIcon()),
          h("span", { className: isHeader ? "sm-headerBtnLabel" : "sm-rowBtnLabel" }, isHeader ? t("marks.header.edit") : t("marks.edit")),
          isHeader ? h("span", { className: "sm-priorityBadge sm-priority-" + (value.priority ?? 3) }, "P" + (value.priority ?? 3)) : null
        ))
      );
    };


    // Inline clipboard parser mirroring lib/clipboard-parser.js. The server
    // re-validates the patch via annotationStore.save, so this helper only
    // needs to be permissive enough to surface obvious mistakes early.
    const TAG_LIMITS = { tags: 20, tagLength: 32, noteLength: 2000 };
    const TAG_REJECT_RE = /[,，\x00-\x1f]/;
    // Recover the most useful JSON object from a possibly noisy
    // clipboard string. Tries, in order:
    //   1. JSON.parse on the trimmed text.
    //   2. JSON.parse inside a Markdown \`\`\`json ... \`\`\` fence.
    //   3. JSON.parse on the first balanced {...} the scanner finds.
    //   4. JSON.parse after repairing common AI mistakes
    //      (smart quotes, full-width punctuation, stray backslashes,
    //       trailing commas).
    // Every failing attempt appends the underlying error so the user can
    // see what actually went wrong.
    const parseImportedAnnotation = raw => {
      if (typeof raw !== "string" || raw.trim() === "") return { ok: false, error: "剪贴板为空 / Clipboard is empty" };
      let work = raw.charCodeAt(0) === 0xFEFF ? raw.slice(1) : raw;
      work = work.replace(/^\s+|\s+$/g, "");
      const fence = work.match(/^```(?:json|JSON)?\s*([\s\S]*?)\s*```$/);
      const scanForObject = text => {
        const len = text.length;
        for (let i = 0; i < len; i++) {
          if (text[i] !== "{") continue;
          let depth = 0, inString = false, escape = false;
          for (let j = i; j < len; j++) {
            const c = text[j];
            if (inString) {
              if (escape) escape = false;
              else if (c === String.fromCharCode(92)) escape = true;
              else if (c === String.fromCharCode(34)) inString = false;
              continue;
            }
            if (c === String.fromCharCode(34)) inString = true;
            else if (c === "{") depth++;
            else if (c === "}") { depth--; if (depth === 0) return text.slice(i, j + 1); }
          }
        }
        return null;
      };
      const repairLooseJson = text => text
        // Smart quotes from Chinese / English typography.
        .replace(/[“”]/g, "\"")
        .replace(/[‘’]/g, "'")
        // Stray single backslashes that aren't part of a valid JSON escape.
        // Walk the string char-by-char to avoid touching \", \, \/, \n etc.
        .replace(/\\(?![\\"/bfnrtu])/g, "\\\\");
      const attempts = [];
      const tryParse = (label, value) => {
        try { return JSON.parse(value); }
        catch (error) { attempts.push(label + ": " + error.message); return null; }
      };
      let parsed;
      const primary = fence ? fence[1] : work;
      parsed = tryParse("原始", primary) || tryParse("修复引号/反斜杠", repairLooseJson(primary));
      if (parsed === null) {
        const scanned = scanForObject(work);
        if (scanned !== null) {
          parsed = tryParse("扫描对象", scanned) || tryParse("扫描对象+修复", repairLooseJson(scanned));
        }
      }
      if (parsed === null) {
        return { ok: false, error: "剪贴板中的 JSON 无法解析 — " + attempts.join("；") };
      }
      if (typeof parsed !== "object" || Array.isArray(parsed)) {
        return { ok: false, error: "剪贴板内容不是 JSON 对象" };
      }
      const allowed = new Set(["tags", "note", "priority"]);
      const warnings = [];
      for (const key of Object.keys(parsed)) if (!allowed.has(key)) warnings.push({ field: key, kind: "ignored" });
      let tags = [];
      if ("tags" in parsed) {
        if (!Array.isArray(parsed.tags)) return { ok: false, error: "tags must be an array of strings" };
        const seen = new Set();
        for (const item of parsed.tags) {
          if (typeof item !== "string") { warnings.push({ field: "tags", kind: "rejected" }); continue; }
          const tag = item.trim();
          if (!tag) continue;
          if (tag.length > TAG_LIMITS.tagLength || TAG_REJECT_RE.test(tag)) {
            warnings.push({ field: "tags", kind: "rejected", value: tag });
            continue;
          }
          const key = tag.toLowerCase();
          if (seen.has(key)) continue;
          seen.add(key);
          if (tags.length >= TAG_LIMITS.tags) { warnings.push({ field: "tags", kind: "truncated" }); continue; }
          tags.push(tag);
        }
      }
      let note = "";
      if ("note" in parsed) {
        if (typeof parsed.note !== "string") return { ok: false, error: "note must be a string" };
        if (parsed.note.includes(String.fromCharCode(0))) return { ok: false, error: "note must not contain NUL characters" };
        if (parsed.note.length > TAG_LIMITS.noteLength) {
          warnings.push({ field: "note", kind: "truncated", from: parsed.note.length, to: TAG_LIMITS.noteLength });
          note = parsed.note.slice(0, TAG_LIMITS.noteLength);
        } else note = parsed.note;
      }
      let priority;
      if ("priority" in parsed) {
        // AI-returned null is treated as the default priority (3 = Normal) so
        // the UI never has to special-case unset entries.
        if (parsed.priority === null) priority = 3;
        else if (Number.isInteger(parsed.priority) && parsed.priority >= 1 && parsed.priority <= 5) priority = parsed.priority;
        else warnings.push({ field: "priority", kind: "rejected", value: parsed.priority });
      }
      const annotation = { tags, note };
      if (priority !== undefined) annotation.priority = priority;
      return { ok: true, annotation, warnings };
    };
    const CLIPBOARD_PROMPT_TEXT = {
      zh: [
        "请根据当前对话内容写一条会话标记，让我过段时间能搜到这次讨论，也能看出事情进展到了哪一步。",
        "",
        "tags：选几个你认为我以后会搜索的短词，优先用对话里的项目名、功能名或具体问题。保留原有拼写，合并同义词。一个标签只写一个词组，不含逗号或换行；最多 20 个，每个不超过 32 个字符。",
        "note：用对话的主要语言写一到三句话，先说讨论对象和已确认的结果。如果事情尚未解决，写清卡在哪里，以及已经商定的下一步。只写有依据的信息，区分建议与已完成的工作；不超过 2000 个字符。",
        "priority：仅在我明确指定本会话优先级时填写整数（1 最高、2 高、3 普通、4 低、5 最低）。否则省略此字段，以保留现有优先级。",
        "",
        "只输出一个可直接导入的 JSON 对象，使用双引号，省去代码围栏和说明。返回格式示例（内容请换成本次对话的实际信息）：",
        "{\"tags\":[\"批量删除\",\"子会话预览\"],\"note\":\"已复现切换会话后，旧预览提前启用删除按钮的问题。下一步是让确认按钮只接受当前预览的结果。\"}",
      ].join("\n"),
      en: [
        "Summarize this conversation so I can find it later and pick up where I left off.",
        "",
        "tags: Choose a few short phrases I would search for, such as the project name, a feature, or a specific issue discussed here. Keep the original spelling of names and merge synonyms. Use one phrase per tag without commas or line breaks. At most 20 tags, each at most 32 characters.",
        "note: In one to three sentences in the main language of the conversation, name the subject and state what was established. If something is unresolved, describe the blocker and any agreed next step. Distinguish suggestions from completed work and use only details supported by the conversation. Limit the note to 2000 characters.",
        "priority: Include an integer only if I explicitly assigned this session a priority (1 highest, 2 high, 3 normal, 4 low, 5 lowest). Otherwise omit the field to keep the existing priority.",
        "",
        "Output a single JSON object with double quotes, ready to import. Omit code fences and commentary. Return shape (replace the example content with details from this conversation):",
        "{\"tags\":[\"batch deletion\",\"subagent preview\"],\"note\":\"Switching sessions reproduced a bug where the old preview enabled deletion too early. The agreed next step is to enable confirmation only when the current preview returns.\"}",
      ].join("\n"),
      ru: [
        "Напиши одну заметку о текущем разговоре, чтобы позже можно было найти эту дискуссию и понять, на каком этапе она находится.",
        "",
        "tags: Выбери несколько коротких фраз, которые я мог бы искать: название проекта, функция или конкретная проблема. Сохраняй исходное написание имён и объединяй синонимы. Один тег — одна фраза без запятых и переводов строк; не более 20 тегов, каждый не длиннее 32 символов.",
        "note: В одном-трёх предложениях на основном языке разговора укажи тему и то, что удалось установить. Если вопрос не решён, опиши, где застряли и о чём договорились дальше. Только проверенные факты; отделяй предложения от сделанного; не более 2000 символов.",
        "priority: Указывай целое число, только если я явно задал приоритет этой сессии (1 — высший, 2 — высокий, 3 — обычный, 4 — низкий, 5 — самый низкий). Иначе не заполняй это поле, чтобы сохранить текущий приоритет.",
        "",
        "Выведи один JSON-объект с двойными кавычками, готовый к импорту. Без блоков кода и пояснений. Пример структуры (замени содержимое на сведения из этого разговора):",
        "{\"tags\":[\"пакетное удаление\",\"просмотр субагента\"],\"note\":\"При переключении сессий воспроизвёлся баг: старый предварительный просмотр слишком рано включал кнопку удаления. Договорились включать подтверждение только после ответа текущего просмотра.\"}",
      ].join("\n"),
    };
    const promptFor = lang => CLIPBOARD_PROMPT_TEXT[lang] || CLIPBOARD_PROMPT_TEXT.zh;
    function isClickInsideDialog(e, dialogRef, layerRef) {
      if (!e || !e.target) return false;
      const target = e.target;
      if (dialogRef && dialogRef.current && typeof dialogRef.current.contains === "function" && dialogRef.current.contains(target)) {
        return true;
      }
      if (layerRef && layerRef.current && typeof layerRef.current.contains === "function" && layerRef.current.contains(target)) {
        return true;
      }
      if (typeof target.closest === "function") {
        if (dialogRef && dialogRef.current && target.closest(".sm-nativeDialog") === dialogRef.current) {
          return true;
        }
        if (layerRef && layerRef.current && target.closest(".sm-nativeDialogLayer") === layerRef.current) {
          return true;
        }
      }
      if (activeCustomMenu && typeof activeCustomMenu.contains === "function" && activeCustomMenu.contains(target)) {
        if (activeCustomSelect) {
          if (dialogRef && dialogRef.current && typeof dialogRef.current.contains === "function" && dialogRef.current.contains(activeCustomSelect)) {
            return true;
          }
          if (layerRef && layerRef.current && typeof layerRef.current.contains === "function" && layerRef.current.contains(activeCustomSelect)) {
            return true;
          }
        }
      }
      return false;
    }

    function deleteWarningProps(t, preview, running) {
      const warning = preview.loading ? t("confirm.delete.previewLoading")
        : preview.error || (preview.subagentCount > 0
          ? t("confirm.delete.subagents", { count: preview.subagentCount })
          : t("confirm.delete.noSubagents"));
      return {
        warning,
        deleteNotice: { t, running, failed: Boolean(preview.error), timedOut: preview.timedOut, issueCount: preview.issueCount },
        details: preview.details,
        retryLabel: t("confirm.delete.previewRetry"),
        onRetry: preview.error ? preview.retry : undefined
      };
    }

    function deleteWarning(props) {
      const { t, running, failed, timedOut, issueCount } = props.deleteNotice;
      const issueLabel = count => t("confirm.delete.issueDetails", { count });
      // Array lengths returned by the host have at most ten decimal digits.
      const sampleCount = "8888888888";
      const errorLabel = t("confirm.delete.failedDetails");
      const timeoutLabel = t("confirm.delete.timeoutDetails");
      // Match the real summary/retry layout without extra controls or live text.
      const reserveFailure = label => h("span", { className: "sm-deleteFailure sm-deleteReserve", "aria-hidden": true },
        h("span", null, label), h("span", { className: "sm-deleteRetry" }, props.retryLabel));
      const reserve = message => h("span", { className: "sm-deleteReserve", "aria-hidden": true }, message);
      return h("div", { className: "sm-bulkDialogWarn sm-deleteNotice" },
        h("div", { className: "sm-deleteStatus" },
          reserve(t("confirm.delete.previewLoading")),
          reserve(t("confirm.delete.noSubagents")),
          reserve(t("confirm.delete.subagents", { count: sampleCount })),
          reserveFailure(errorLabel), reserveFailure(timeoutLabel), reserveFailure(issueLabel(sampleCount)),
          h("div", { role: "status", "aria-atomic": true },
            failed ? h("div", { className: "sm-deleteFailure" },
              h("details", null,
                h("summary", null, issueCount ? issueLabel(issueCount) : timedOut ? timeoutLabel : errorLabel),
                h("div", { className: "sm-deleteDiagnostics" }, [props.warning, ...(props.details || [])].map((line, i) => h("div", { key: i }, line)))),
              h("button", { type: "button", className: "sm-deleteRetry", disabled: props.busy,
                onClick: () => { if (!props.busy) props.onRetry(); } }, props.retryLabel)
            ) : props.warning)),
        running ? h("div", null, t("confirm.delete.running")) : null,
        h("div", null, t("bulk.dialog.warning.delete")));
    }

    function BatchPreviewDialog(props) {
      const t = typeof props.t === "function" ? props.t : (key) => key;
      const open = props.open === true;
      const onCancel = typeof props.onCancel === "function" ? props.onCancel : () => {};
      const onExecute = typeof props.onExecute === "function" ? props.onExecute : () => {};
      const danger = props.danger === true;
      const actionLabel = props.actionLabel || "";
      const summaryAction = props.summaryAction || actionLabel;
      const title = props.title || (props.action === "delete" ? (props.t ? t("confirm.delete.title") : "删除会话") : t("bulk.dialog.title", { action: actionLabel }));
      const sessions = Array.isArray(props.sessions) ? props.sessions : [];
      const warning = typeof props.warning === "string" ? props.warning : "";
      const confirmLabel = props.confirmLabel || t("bulk.dialog.execute");
      const cancelLabel = props.cancelLabel || t("bulk.dialog.cancel");
      const dialogRef = useRef(null);
      const layerRef = useRef(null);
      const [expanded, setExpanded] = useState(false);
      const [zIndex] = useState(() => open ? nextDialogZ() : 0);
      const floatingCoords = useFloatingPosition(props.anchor, open, { placement: "bottom-end", dialogWidth: 360, dialogHeight: 320 });
      const escStateRef = useRef({});
      escStateRef.current = { onCancel };
      useEffect(() => {
        if (!open) return;
        registerDialogZ(zIndex);
        const handler = (e) => {
          if (e.key !== "Escape" || e.defaultPrevented) return;
          if (!isTopmostDialog(zIndex)) return;
          if (props.busy) return;
          e.preventDefault(); e.stopPropagation(); escStateRef.current.onCancel();
        };
        window.addEventListener("keydown", handler);
        const mountTime = Date.now();
        const clickHandler = (e) => {
          if (Date.now() - mountTime < 50) return;
          if (e.defaultPrevented) return;
          if (props.busy) return;
          if (!isTopmostDialog(zIndex)) return;
          if (isClickInsideDialog(e, dialogRef, layerRef)) return;
          if (e && typeof e.preventDefault === "function") e.preventDefault();
          if (e && typeof e.stopPropagation === "function") e.stopPropagation();
          if (e && typeof e.stopImmediatePropagation === "function") e.stopImmediatePropagation();
          escStateRef.current.onCancel();
        };
        window.addEventListener("click", clickHandler, true);
        return () => {
          unregisterDialogZ(zIndex);
          window.removeEventListener("keydown", handler);
          window.removeEventListener("click", clickHandler, true);
        };
      }, [open, zIndex]);
      if (!open) return null;
      const loading = props.loading === true;
      const hasError = Boolean(props.error);
      const confirmDisabled = loading || hasError;
      const showExpand = sessions.length > 12;
      const visible = expanded ? sessions : sessions.slice(0, 12);
      const topPx = floatingCoords ? floatingCoords.top : null;
      const leftPx = floatingCoords ? floatingCoords.left : null;
      const isCentered = Boolean(floatingCoords && floatingCoords.centered);
      const hasCoords = topPx !== null && leftPx !== null;
      const layerStyle = {
        zIndex: zIndex || undefined,
        ...(hasCoords
          ? {
              position: "fixed",
              top: topPx + "px",
              left: leftPx + "px",
              right: "auto",
              bottom: "auto",
              inset: `${topPx}px auto auto ${leftPx}px`,
              ...(isCentered ? { transform: "translate(-50%, -50%)" } : {})
            }
          : {})
      };
      const portalOverlay = renderInOverlay;
      return portalOverlay(h("div", { ref: layerRef, className: "sm-nativeDialogLayer sm-bulkDialog" + (hasCoords ? " sm-bulkDialog-anchored" : ""), role: "presentation", style: layerStyle },
        h("section", { ref: dialogRef, className: "sm-nativeDialog", style: { pointerEvents: "auto" }, role: "dialog", "aria-modal": "true", "aria-labelledby": "sm-batch-preview-title" },
          h("div", { className: "sm-nativeDialogHeader" }, h("h2", { id: "sm-batch-preview-title", className: "sm-nativeDialogTitle" }, title)),
          h("div", { className: "sm-nativeDialogBody" },
            h("div", { className: "sm-bulkDialogSummary" }, t("bulk.dialog.summary", { count: sessions.length, action: actionLabel })),
            props.deleteNotice ? deleteWarning(props) : warning ? h("div", { className: "sm-bulkDialogWarn" }, warning) : null,
            h("div", { className: "sm-bulkSessionList" },
              visible.map((s, i) => h("div", { key: (s.id || i) + "-" + i, className: "sm-bulkSessionItem", title: s.id || "" }, s.displayTitle || s.id || "—"))
            ),
            showExpand ? h("button", { type: "button", className: "sm-resetFilters", onClick: () => setExpanded(value => !value) }, expanded ? t("panel.reset") : "…（+" + (sessions.length - 12) + "）") : null
          ),
          h("div", { className: "sm-nativeDialogFooter" },
            h("button", { type: "button", className: "sm-nativeDialogButton sm-nativeDialogCancel", onClick: onCancel }, cancelLabel),
            h("button", {
              type: "button",
              className: "sm-nativeDialogButton" + (danger ? " sm-nativeDialogDanger" : " sm-nativeDialogConfirm"),
              disabled: props.busy || confirmDisabled,
              onClick: () => { if (!props.busy && !confirmDisabled) onExecute(); }
            }, confirmLabel)
          )
        )
      ));
    }

    function BatchProgressDialog(props) {
      const t = typeof props.t === "function" ? props.t : (key) => key;
      const open = props.open === true;
      const [zIndex] = useState(() => open ? nextDialogZ() : 0);
      useEffect(() => {
        if (!open) return;
        registerDialogZ(zIndex);
        return () => unregisterDialogZ(zIndex);
      }, [open, zIndex]);
      const actionLabel = props.actionLabel || "";
      const done = Number.isInteger(props.done) ? props.done : 0;
      const total = Number.isInteger(props.total) ? props.total : 0;
      const completed = props.completed === true;
      const onCancel = typeof props.onCancel === "function" ? props.onCancel : () => {};
      const cancelLabel = props.cancelLabel || t("bulk.progress.cancel");
      const floatingCoords = useFloatingPosition(props.anchor, open, { placement: "bottom-end", dialogWidth: 360, dialogHeight: 180 });
      if (!open) return null;
      const determinate = typeof props.onCancel === "function";
      const pct = total > 0 ? Math.max(0, Math.min(100, Math.round((done / total) * 100))) : 0;
      const topPx = floatingCoords ? floatingCoords.top : null;
      const leftPx = floatingCoords ? floatingCoords.left : null;
      const isCentered = Boolean(floatingCoords && floatingCoords.centered);
      const hasCoords = topPx !== null && leftPx !== null;
      const layerStyle = {
        zIndex: zIndex || undefined,
        ...(hasCoords
          ? {
              position: "fixed",
              top: topPx + "px",
              left: leftPx + "px",
              right: "auto",
              bottom: "auto",
              inset: `${topPx}px auto auto ${leftPx}px`,
              ...(isCentered ? { transform: "translate(-50%, -50%)" } : {})
            }
          : {})
      };
      const portalOverlay = renderInOverlay;
      return portalOverlay(h("div", { className: "sm-nativeDialogLayer sm-bulkDialog" + (hasCoords ? " sm-bulkDialog-anchored" : ""), role: "presentation", style: layerStyle },
        h("section", { className: "sm-nativeDialog", style: { pointerEvents: "auto" }, role: "dialog", "aria-modal": "true", "aria-labelledby": "sm-batch-progress-title" },
          h("div", { className: "sm-nativeDialogHeader" }, h("h2", { id: "sm-batch-progress-title", className: "sm-nativeDialogTitle" }, t("bulk.progress.title", { action: actionLabel }))),
          h("div", { className: "sm-nativeDialogBody" },
            determinate ? h("div", { className: "sm-bulkDialogSummary" }, completed ? t("bulk.progress.completed", { done, total }) : t("bulk.progress.current", { done, total }))
              : h("div", { className: "sm-bulkDialogSummary", role: "status" }, t("bulk.progress.host", { total })),
            determinate ? h("div", { className: "sm-bulkProgressBar", role: "progressbar", "aria-label": actionLabel, "aria-valuemin": 0, "aria-valuemax": total, "aria-valuenow": done },
              h("div", { className: "sm-bulkProgressFill", style: { width: pct + "%" } })
            ) : null
          ),
          determinate ? h("div", { className: "sm-nativeDialogFooter" },
            h("button", { type: "button", className: "sm-nativeDialogButton sm-nativeDialogCancel", disabled: completed, onClick: onCancel }, cancelLabel)
          ) : null
        )
      ));
    }

    function BatchResultDialog(props) {
      const t = typeof props.t === "function" ? props.t : (key) => key;
      const open = props.open === true;
      const dialogRef = useRef(null);
      const layerRef = useRef(null);
      const [zIndex] = useState(() => open ? nextDialogZ() : 0);
      const actionLabel = props.actionLabel || "";
      const items = Array.isArray(props.items) ? props.items : [];
      const onClose = typeof props.onClose === "function" ? props.onClose : () => {};
      const onRetry = typeof props.onRetry === "function" ? props.onRetry : () => {};
      const closeLabel = props.closeLabel || t("bulk.result.close");
      const retryLabel = props.retryLabel || t("bulk.result.retry");
      const floatingCoords = useFloatingPosition(props.anchor, open, { placement: "bottom-end", dialogWidth: 360, dialogHeight: 320 });
      const escStateRef = useRef({});
      escStateRef.current = { onClose };
      useEffect(() => {
        if (!open) return;
        registerDialogZ(zIndex);
        const handler = (e) => {
          if (e.key !== "Escape" || e.defaultPrevented) return;
          if (!isTopmostDialog(zIndex)) return;
          e.preventDefault(); e.stopPropagation(); escStateRef.current.onClose();
        };
        window.addEventListener("keydown", handler);
        const mountTime = Date.now();
        const clickHandler = (e) => {
          if (Date.now() - mountTime < 50) return;
          if (e.defaultPrevented) return;
          if (!isTopmostDialog(zIndex)) return;
          if (isClickInsideDialog(e, dialogRef, layerRef)) return;
          if (e && typeof e.preventDefault === "function") e.preventDefault();
          if (e && typeof e.stopPropagation === "function") e.stopPropagation();
          if (e && typeof e.stopImmediatePropagation === "function") e.stopImmediatePropagation();
          escStateRef.current.onClose();
        };
        window.addEventListener("click", clickHandler, true);
        return () => {
          unregisterDialogZ(zIndex);
          window.removeEventListener("keydown", handler);
          window.removeEventListener("click", clickHandler, true);
        };
      }, [open, zIndex]);
      if (!open) return null;
      const groups = { success: [], failed: [], skipped: [] };
      for (const item of items) {
        const status = item && item.status;
        if (status === "success") groups.success.push(item);
        else if (status === "skipped") groups.skipped.push(item);
        else groups.failed.push(item);
      }
      const renderGroup = (labelKey, group, reasonClass) => {
        if (group.length === 0) return null;
        return h("div", { key: labelKey, className: "sm-bulkResultGroup" },
          h("div", { className: "sm-bulkResultHeader" }, t(labelKey, { count: group.length })),
          h("div", { className: "sm-bulkResultList" },
            group.map((item, i) => h("div", { key: (item.sessionId || i) + "-" + i, className: "sm-bulkResultItem", title: item.sessionId || "" },
              h("div", { className: "sm-bulkResultItemTitle" }, item.displayTitle || item.sessionId || "—"),
              item.restartRequired ? h("div", { className: "sm-warn", role: "status" }, t("move.restartRequired")) : null,
              reasonClass && (item.reason || item.error) ? h("div", { className: reasonClass }, item.reason || item.error) : null,
              Array.isArray(item.warnings) && item.warnings.length > 0
                ? h("div", { className: "sm-warn", role: "status" }, item.warnings.filter(warning => typeof warning === "string").join("\n")) : null
            ))
          )
        );
      };
      const topPx = floatingCoords ? floatingCoords.top : null;
      const leftPx = floatingCoords ? floatingCoords.left : null;
      const isCentered = Boolean(floatingCoords && floatingCoords.centered);
      const hasCoords = topPx !== null && leftPx !== null;
      const layerStyle = {
        zIndex: zIndex || undefined,
        ...(hasCoords
          ? {
              position: "fixed",
              top: topPx + "px",
              left: leftPx + "px",
              right: "auto",
              bottom: "auto",
              inset: `${topPx}px auto auto ${leftPx}px`,
              ...(isCentered ? { transform: "translate(-50%, -50%)" } : {})
            }
          : {})
      };
      const portalOverlay = renderInOverlay;
      return portalOverlay(h("div", { ref: layerRef, className: "sm-nativeDialogLayer sm-bulkDialog" + (hasCoords ? " sm-bulkDialog-anchored" : ""), role: "presentation", style: layerStyle },
        h("section", { ref: dialogRef, className: "sm-nativeDialog", style: { pointerEvents: "auto" }, role: "dialog", "aria-modal": "true", "aria-labelledby": "sm-batch-result-title" },
          h("div", { className: "sm-nativeDialogHeader" }, h("h2", { id: "sm-batch-result-title", className: "sm-nativeDialogTitle", title: t("bulk.result.title", { action: actionLabel }) }, t("bulk.result.title", { action: actionLabel }))),
          h("div", { className: "sm-nativeDialogBody" },
            renderGroup("bulk.result.successGroup", groups.success),
            renderGroup("bulk.result.failedGroup", groups.failed, "sm-bulkResultItemReason"),
            renderGroup("bulk.result.skippedGroup", groups.skipped, "sm-bulkResultItemReasonSkip")
          ),
          h("div", { className: "sm-nativeDialogFooter" },
            h("button", { type: "button", className: "sm-nativeDialogButton sm-nativeDialogCancel", onClick: onClose }, closeLabel),
            groups.failed.length > 0 ? h("button", { type: "button", className: "sm-nativeDialogButton sm-nativeDialogConfirm", onClick: () => onRetry(groups.failed.map(item => item.sessionId)) }, retryLabel) : null
          )
        )
      ));
    }

    function BulkActionBar(props) {
      const t = props.t;
      const selectedCount = props.selectedCount || 0;
      const filteredCount = props.filteredCount || 0;
      const busy = props.busy === true;
      const onAction = props.onAction;
      const onOpenTagDialog = props.onOpenTagDialog;
      const onOpenPriorityDialog = props.onOpenPriorityDialog;
      const onOpenMoveDialog = props.onOpenMoveDialog;
      const onOpenPresetDialog = props.onOpenPresetDialog;
      const disableNonDestructive = selectedCount === 0 || busy;
      const destructiveBusy = selectedCount === 0 || busy;
      const half = (label, full, onClick) => {
        const name = t(full);
        return renderTip(name, h("button", {
          type: "button", className: "sm-bulkBtn", disabled: disableNonDestructive,
          "aria-label": name, title: typeof P?.Tooltip === "function" ? undefined : name, onClick
        }, t(label)));
      };
      const pair = (left, right) => h("div", { className: "sm-bulkPair" },
        left, h("span", { className: "sm-bulkDivider", "aria-hidden": "true" }), right);
      return h("div", { className: "sm-bulkBar", role: "toolbar", "aria-label": t("bulk.heading") },
        h("div", { className: "sm-bulkSummary" },
          h("span", { role: "status", "aria-atomic": "true" }, t("bulk.selectedFiltered", { selected: selectedCount, filtered: filteredCount })),
          h("button", {
            type: "button", className: "sm-filterBtn sm-bulkSelectBtn",
            disabled: busy || filteredCount === 0 || selectedCount === filteredCount,
            onClick: props.onSelectAll, "aria-label": t("bulk.selectAllFiltered")
          }, t("bulk.selectAllFiltered")),
          h("button", {
            type: "button", className: "sm-filterBtn sm-bulkSelectBtn",
            disabled: busy || selectedCount === 0,
            onClick: props.onClear, "aria-label": t("bulk.clear")
          }, t("bulk.clear"))
        ),
        pair(half("bulk.shortArchive", "bulk.archive", () => onAction("archive")),
          half("bulk.undo", "bulk.unarchive", () => onAction("unarchive"))),
        pair(half("bulk.shortFavorite", "bulk.favorite", () => onAction("favorite")),
          half("bulk.undo", "bulk.unfavorite", () => onAction("unfavorite"))),
        pair(half("bulk.shortReview", "bulk.review", () => onAction("review")),
          half("bulk.undo", "bulk.unreview", () => onAction("unreview"))),
        pair(half("marks.tags", "bulk.tagsAdd", onOpenTagDialog),
          half("bulk.reset", "bulk.tagsRemove", () => onAction("remove-tags", { tags: [] }))),
        pair(half("bulk.shortPriority", "bulk.priority", onOpenPriorityDialog),
          half("bulk.reset", "bulk.clearPriority", () => onAction("set-priority", { priority: null }))),
        h("button", { type: "button", className: "sm-bulkBtn", disabled: disableNonDestructive, onClick: onOpenMoveDialog }, t("bulk.moveBtn")),
        h("button", { type: "button", className: "sm-bulkBtn", disabled: disableNonDestructive, onClick: onOpenPresetDialog }, t("bulk.presetMigrate")),
        h("button", { type: "button", className: "sm-bulkBtn", disabled: disableNonDestructive, onClick: props.onOpenModelDialog }, t("bulk.model")),
        h("span", { className: "sm-bulkSpacer", "aria-hidden": "true" }),
        h("button", { type: "button", className: "sm-bulkBtn sm-bulkBtnDanger", disabled: destructiveBusy, onClick: () => onAction("delete", null, true) }, t("bulk.delete"))
      );
    }

    const subscribeMainSession = notify => activeClientCtx?.uiWorkspace?.selection?.subscribe?.(notify) ?? (() => {});
    const readMainSession = () => activeClientCtx?.uiWorkspace?.mainReference?.sessionId ||
      activeClientCtx?.uiWorkspace?.selection?.getSnapshot?.()?.sessionId || null;
    function manageableSessions(list) {
      return (list?.ids || []).map(id => list.byId?.[id]).filter(s =>
        s && s.origin !== "subagent" && s.origin !== "side" && (!s.blank || s.id === list.current));
    }
    function collectTags(sessions, annotations) {
      const tags = new Map();
      for (const session of sessions) for (const tag of annotationOf(annotations, session.id).tags) {
        const key = tag.toLowerCase();
        if (!tags.has(key)) tags.set(key, tag);
      }
      return [...tags].sort((a, b) => a[1].localeCompare(b[1]));
    }
    const splitTags = value => value.split(/[,，\n]/).map(s => s.trim()).filter(Boolean);
    function tagChoices(t, choices, value, setValue, busy) {
      if (!choices?.length) return null;
      const tokens = splitTags(value);
      const selected = new Set(tokens.map(tag => tag.toLowerCase()));
      return h("div", { className: "sm-tagChoices", role: "group", "aria-label": t("marks.tags.existing") },
        h("span", null, t("marks.tags.existing")),
        choices.map(([key, tag]) => {
          const active = selected.has(key);
          return h("button", { type: "button", className: "sm-tagChoice", key, title: tag,
            "aria-pressed": active, disabled: busy || (!active && selected.size >= TAG_LIMITS.tags),
            onClick: () => {
              if (active) setValue(tokens.filter(item => item.toLowerCase() !== key).join(", "));
              else setValue(value + (value && !/[,，\n]\s*$/.test(value) ? ", " : "") + tag);
            }
          }, active ? h("svg", { width: 12, height: 12, viewBox: "0 0 16 16", "aria-hidden": true },
            h("path", { d: "M3 8l3 3 7-7", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round" })) : null, tag);
        })
      );
    }

    function BulkTagInputDialog(props) {
      const t = typeof props.t === "function" ? props.t : (key) => key;
      const open = props.open === true;
      const dialogRef = useRef(null);
      const layerRef = useRef(null);
      const [zIndex] = useState(() => open ? nextDialogZ() : 0);
      const title = props.title || t("bulk.tagsAdd");
      const description = props.description || "";
      const placeholder = props.placeholder || t("bulk.tags.placeholder");
      const onCancel = typeof props.onCancel === "function" ? props.onCancel : () => {};
      const onApply = typeof props.onApply === "function" ? props.onApply : () => {};
      const confirmLabel = props.confirmLabel || t("bulk.confirm.tagsAdd");
      const floatingCoords = useFloatingPosition(props.anchor, open, { placement: "bottom-end", dialogWidth: 360, dialogHeight: 220 });
      const [value, setValue] = useState("");
      useEffect(() => { if (open) setValue(""); }, [open]);
      const escStateRef = useRef({});
      escStateRef.current = { onCancel };
      useEffect(() => {
        if (!open) return;
        registerDialogZ(zIndex);
        const handler = (e) => {
          if (e.key !== "Escape" || e.defaultPrevented) return;
          if (!isTopmostDialog(zIndex)) return;
          e.preventDefault(); e.stopPropagation(); escStateRef.current.onCancel();
        };
        window.addEventListener("keydown", handler);
        const mountTime = Date.now();
        const clickHandler = (e) => {
          if (Date.now() - mountTime < 50) return;
          if (e.defaultPrevented) return;
          if (!isTopmostDialog(zIndex)) return;
          if (isClickInsideDialog(e, dialogRef, layerRef)) return;
          if (e && typeof e.preventDefault === "function") e.preventDefault();
          if (e && typeof e.stopPropagation === "function") e.stopPropagation();
          if (e && typeof e.stopImmediatePropagation === "function") e.stopImmediatePropagation();
          escStateRef.current.onCancel();
        };
        window.addEventListener("click", clickHandler, true);
        return () => {
          unregisterDialogZ(zIndex);
          window.removeEventListener("keydown", handler);
          window.removeEventListener("click", clickHandler, true);
        };
      }, [open, zIndex]);
      if (!open) return null;
      const submit = () => {
        const tags = splitTags(value || "");
        onApply(tags);
      };
      const topPx = floatingCoords ? floatingCoords.top : null;
      const leftPx = floatingCoords ? floatingCoords.left : null;
      const isCentered = Boolean(floatingCoords && floatingCoords.centered);
      const hasCoords = topPx !== null && leftPx !== null;
      const layerStyle = {
        zIndex: zIndex || undefined,
        ...(hasCoords
          ? {
              position: "fixed",
              top: topPx + "px",
              left: leftPx + "px",
              right: "auto",
              bottom: "auto",
              inset: `${topPx}px auto auto ${leftPx}px`,
              ...(isCentered ? { transform: "translate(-50%, -50%)" } : {})
            }
          : {})
      };
      const portalOverlay = renderInOverlay;
      return portalOverlay(h("div", { ref: layerRef, className: "sm-nativeDialogLayer sm-bulkDialog" + (hasCoords ? " sm-bulkDialog-anchored" : ""), role: "presentation", style: layerStyle },
        h("section", { ref: dialogRef, className: "sm-nativeDialog", style: { pointerEvents: "auto" }, role: "dialog", "aria-modal": "true", "aria-labelledby": "sm-bulk-tags-title" },
          h("div", { className: "sm-nativeDialogHeader" }, h("h2", { id: "sm-bulk-tags-title", className: "sm-nativeDialogTitle" }, title)),
          h("div", { className: "sm-nativeDialogBody" },
            description ? h("div", { className: "sm-bulkDialogSummary" }, description) : null,
            h("textarea", { className: "sm-noteInput", "aria-label": placeholder, value, placeholder, rows: 3, onChange: (e) => setValue(e.target.value), autoFocus: true }),
            tagChoices(t, props.choices, value, setValue, false)
          ),
          h("div", { className: "sm-nativeDialogFooter" },
            h("button", { type: "button", className: "sm-nativeDialogButton sm-nativeDialogCancel", onClick: onCancel }, t("bulk.dialog.cancel")),
            h("button", { type: "button", className: "sm-nativeDialogButton sm-nativeDialogConfirm", onClick: submit }, confirmLabel)
          )
        )
      ));
    }

    function BulkChoiceDialog(props) {
      const t = typeof props.t === "function" ? props.t : (key) => key;
      const open = props.open === true;
      const dialogRef = useRef(null);
      const layerRef = useRef(null);
      const [zIndex] = useState(() => open ? nextDialogZ() : 0);
      const title = props.title || "";
      const description = props.description || "";
      const options = Array.isArray(props.options) ? props.options : [];
      const onCancel = typeof props.onCancel === "function" ? props.onCancel : () => {};
      const onApply = typeof props.onApply === "function" ? props.onApply : () => {};
      const confirmLabel = props.confirmLabel || t("bulk.dialog.execute");
      const floatingCoords = useFloatingPosition(props.anchor, open, { placement: "bottom-end", dialogWidth: 360, dialogHeight: 320 });
      const [value, setValue] = useState("");
      const [effort, setEffort] = useState();
      useEffect(() => { if (open) { setValue(""); setEffort(undefined); } }, [open]);
      const selected = options.find(opt => opt.value === value);
      const efforts = selected?.efforts;
      const selectedEffort = efforts?.includes(effort) ? effort : selected?.defaultEffort;
      const triggerRef = useRef(null);
      const targetDropdown = useTargetDropdown({
        id: "sm-bulk-target-" + zIndex, label: props.targetLabel || title,
        options: options.map(opt => ({ id: opt.value, title: opt.label, group: opt.group })),
        value, onChange: next => {
          if (next !== value) setEffort(undefined);
          setValue(next);
        }, disabled: !open, triggerRef, autoFocus: true
      });
      const ready = value !== "" && !!selected && (!efforts?.length || efforts.includes(selectedEffort));
      const escStateRef = useRef({});
      escStateRef.current = { onCancel };
      useEffect(() => {
        if (!open) return;
        registerDialogZ(zIndex);
        const handler = (e) => {
          if (e.key !== "Escape" || e.defaultPrevented) return;
          if (!isTopmostDialog(zIndex)) return;
          e.preventDefault(); e.stopPropagation(); escStateRef.current.onCancel();
        };
        window.addEventListener("keydown", handler);
        const mountTime = Date.now();
        const clickHandler = (e) => {
          if (Date.now() - mountTime < 50) return;
          if (e.defaultPrevented) return;
          if (!isTopmostDialog(zIndex)) return;
          if (isClickInsideDialog(e, dialogRef, layerRef)) return;
          if (e && typeof e.preventDefault === "function") e.preventDefault();
          if (e && typeof e.stopPropagation === "function") e.stopPropagation();
          if (e && typeof e.stopImmediatePropagation === "function") e.stopImmediatePropagation();
          escStateRef.current.onCancel();
        };
        window.addEventListener("click", clickHandler, true);
        return () => {
          unregisterDialogZ(zIndex);
          window.removeEventListener("keydown", handler);
          window.removeEventListener("click", clickHandler, true);
        };
      }, [open, zIndex]);
      if (!open) return null;
      const topPx = floatingCoords ? floatingCoords.top : null;
      const leftPx = floatingCoords ? floatingCoords.left : null;
      const isCentered = Boolean(floatingCoords && floatingCoords.centered);
      const hasCoords = topPx !== null && leftPx !== null;
      const layerStyle = {
        zIndex: zIndex || undefined,
        ...(hasCoords
          ? {
              position: "fixed",
              top: topPx + "px",
              left: leftPx + "px",
              right: "auto",
              bottom: "auto",
              inset: `${topPx}px auto auto ${leftPx}px`,
              ...(isCentered ? { transform: "translate(-50%, -50%)" } : {})
            }
          : {})
      };
      const portalOverlay = renderInOverlay;
      return portalOverlay(h("div", { ref: layerRef, className: "sm-nativeDialogLayer sm-bulkDialog" + (hasCoords ? " sm-bulkDialog-anchored" : ""), role: "presentation", style: layerStyle },
        h("section", { ref: dialogRef, className: "sm-nativeDialog", style: { pointerEvents: "auto" }, role: "dialog", "aria-modal": "true", "aria-labelledby": "sm-bulk-choice-title" },
          h("div", { className: "sm-nativeDialogHeader" }, h("h2", { id: "sm-bulk-choice-title", className: "sm-nativeDialogTitle" }, title)),
          h("div", { className: "sm-nativeDialogBody" },
            description ? h("div", { className: "sm-bulkDialogSummary" }, description) : null,
            options.length === 0
              ? h("div", { className: "sm-empty", role: "status" }, props.emptyMessage || t("migrate.noPresets"))
              : targetDropdown,
            efforts?.length ? h("div", { className: "sm-modelEffort" },
              h("span", null, t("bulk.model.effort")),
              h("div", { className: "sm-segmentedGroup", role: "radiogroup", "aria-label": t("bulk.model.effort") },
                efforts.map(level => h("label", { key: level },
                  h("input", {
                    type: "radio", name: "sm-model-effort-" + zIndex, value: level,
                    checked: selectedEffort === level, onChange: () => setEffort(level)
                  }),
                  h("span", null, level)
                ))
              )
            ) : null,
            props.hint ? h("div", { className: "sm-migrateHint" }, props.hint) : null
          ),
          h("div", { className: "sm-nativeDialogFooter" },
            h("button", { type: "button", className: "sm-nativeDialogButton sm-nativeDialogCancel", onClick: onCancel }, t("bulk.dialog.cancel")),
            h("button", { type: "button", className: "sm-nativeDialogButton sm-nativeDialogConfirm", disabled: !ready, onClick: () => { if (ready) onApply(value, selectedEffort); } }, confirmLabel)
          )
        )
      ));
    }
    function AnnotationDialog({ sessionId, displayTitle, t, onClose, anchor, choices }) {
      const annotations = useAnnotations();
      const latest = annotationOf(annotations, sessionId);
      const [base, setBase] = useState(() => latest);
      const [favorite, setFavorite] = useState(() => latest.favorite);
      const [reviewLater, setReviewLater] = useState(() => latest.reviewLater);
      const [tagsText, setTagsText] = useState(() => latest.tags.join(", "));
      const [note, setNote] = useState(() => latest.note);
      const [priority, setPriority] = useState(() => String(latest.priority ?? 3));
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState(null);
      const dialogRef = useRef(null);
      // Claim a fresh z-index so this popup always sits above any earlier
      // popup the user may have opened (annotation popup typically opens on
      // top of a confirm/move/migrate dialog, so we need a guaranteed-
      // higher z-index than those static CSS values).
      const [zIndex] = useState(() => nextDialogZ());
      const dirty = favorite !== base.favorite || reviewLater !== base.reviewLater || tagsText !== base.tags.join(", ") || note !== base.note || priority !== String(base.priority ?? 3);
      const cancel = () => { if (busy || dirty && !window.confirm(t("marks.discard"))) return false; onClose(); return true; };
      const reload = () => {
        if (dirty && !window.confirm(t("marks.discard"))) return;
        setBase(latest); setFavorite(latest.favorite); setReviewLater(latest.reviewLater);
        setTagsText(latest.tags.join(", ")); setNote(latest.note); setPriority(String(latest.priority ?? 3)); setError(null);
      };
      const save = async () => {
        if (busy || annotations.pending.has(sessionId)) return;
        setBusy(true); setError(null);
        try {
          await annotationStore.save(sessionId, { favorite, reviewLater, tags: splitTags(tagsText), note, priority: Number(priority) }, base.revision);
          onClose();
        } catch (error) {
          setError(error instanceof Error ? error.message : String(error));
          if (error?.code === "annotation-conflict") await annotationStore.load(true);
        } finally { setBusy(false); }
      };
      const escStateRef = useRef({}); escStateRef.current = { busy, cancel };
      useEffect(() => {
        registerDialogZ(zIndex);
        const handler = e => {
          if (e.key !== "Escape" || e.isComposing || e.keyCode === 229) return;
          if (e.defaultPrevented) return;
          if (!isTopmostDialog(zIndex)) return;
          if (escStateRef.current.busy) return;
          e.preventDefault(); e.stopPropagation();
          if (escStateRef.current.cancel()) {
            const ae = document.activeElement;
            if (ae && typeof ae.blur === "function" && ae !== document.body) ae.blur();
          }
        };
        window.addEventListener("keydown", handler);
        return () => {
          unregisterDialogZ(zIndex);
          window.removeEventListener("keydown", handler);
        };
      }, [zIndex]);

      const onKeyDown = e => {
        if (e.key !== "Tab" || !dialogRef.current) return;
        const controls = [...dialogRef.current.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled)')];
        if (!controls.length) return;
        const first = controls[0], last = controls[controls.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      };
      const [importStatus, setImportStatus] = useState(null);
      const copyPrompt = async () => {
        if (busy) return;
        const text = promptFor(activeLanguage);
        try {
          if (navigator && navigator.clipboard && typeof navigator.clipboard.writeText === "function") await navigator.clipboard.writeText(text);
          else { const ta = document.createElement("textarea"); ta.value = text; ta.setAttribute("readonly", ""); ta.style.position = "absolute"; ta.style.left = "-9999px"; document.body.appendChild(ta); ta.select(); document.execCommand("copy"); document.body.removeChild(ta); }
          setImportStatus(t("marks.import.copy.copied"));
        } catch (err) { setImportStatus(t("marks.import.copy.failed", { message: err instanceof Error ? err.message : String(err) })); }
      };
      const [importText, setImportText] = useState("");
      const pasteFromInput = () => {
        if (busy) return;
        const text = (importText || "").trim();
        if (!text) { setImportStatus(t("marks.import.failure", { message: t("marks.import.empty") })); return; }
        if (dirty && !window.confirm(t("marks.import.discard"))) { setImportStatus(null); return; }
        const result = parseImportedAnnotation(text);
        if (!result.ok) { setImportStatus(t("marks.import.failure", { message: result.error })); return; }
        const ann = result.annotation;
        if (Array.isArray(ann.tags)) setTagsText(ann.tags.join(", "));
        if (typeof ann.note === "string") setNote(ann.note);
        if ("priority" in ann) setPriority(String(ann.priority ?? 3));
        setError(null);
        const warningLines = (result.warnings || []).map(w => {
          const field = w.field || t("marks.import.unknown");
          const detail = w.kind === "truncated" && typeof w.from === "number" && typeof w.to === "number"
            ? field + ": " + w.from + " -> " + w.to
            : w.kind === "rejected" && w.value !== undefined ? field + ": " + JSON.stringify(w.value)
            : w.kind ? field + " (" + w.kind + ")" : field;
          return "  - " + detail + (w.reason ? " - " + w.reason : "");
        });
        if (warningLines.length) setImportStatus(t("marks.import.warnings") + String.fromCharCode(10) + warningLines.join(String.fromCharCode(10)));
        else setImportStatus(t("marks.import.success"));
      };
      // Detect the active UI language by probing a key both dictionaries define.
      // Falls back to the cached window flag (set elsewhere if available) and ultimately
      // to "zh" so the prompt never reads empty.
      const detectLanguage = (translator) => {
        if (typeof window !== "undefined" && window.__smActiveLanguage) return window.__smActiveLanguage;
        try {
          const official = normalizeClientLocale(activeClientCtx?.locale?.getLocale?.());
          if (official) return official;
        } catch (_) {}
        const sample = translator("marks.favorite");
        if (typeof sample === "string") {
          if (sample === "Favorite") return "en";
          if (sample === "收藏") return "zh";
          if (sample === "Избранное") return "ru";
        }
        return "zh";
      };
      const activeLanguage = detectLanguage(t);
      const floatingCoords = useFloatingPosition(anchor, true, { placement: "bottom-end", dialogWidth: 360, dialogHeight: 460 });
      const hasCoords = floatingCoords !== null || (anchor && typeof anchor.top === "number" && typeof anchor.left === "number");
      const computedTop = floatingCoords ? floatingCoords.top : (anchor && typeof anchor.top === "number" ? anchor.top : null);
      const computedLeft = floatingCoords ? floatingCoords.left : (anchor && typeof anchor.left === "number" ? anchor.left : null);
      const isCentered = Boolean(floatingCoords && floatingCoords.centered);
      const layerClass = "sm-nativeDialogLayer sm-annotationDialog sm-confirmDialog" + (hasCoords ? " sm-annotationDialog-anchored" : "");
      const surfaceClass = "sm-nativeDialog sm-panelDialog sm-annotationSurface" + (hasCoords ? " sm-annotationSurface-anchored" : "");
      const layerStyle = {
        zIndex: zIndex || undefined,
        ...(hasCoords
          ? {
              position: "fixed",
              top: computedTop + "px",
              left: computedLeft + "px",
              right: "auto",
              bottom: "auto",
              inset: `${computedTop}px auto auto ${computedLeft}px`,
              ...(isCentered ? { transform: "translate(-50%, -50%)" } : {})
            }
          : {})
      };
      return renderInOverlay(
        h("div", { className: layerClass, style: layerStyle, role: "presentation" },
          h("section", { className: surfaceClass, style: { pointerEvents: "auto" }, role: "dialog", "aria-labelledby": "sm-annotation-title", ref: dialogRef, onKeyDown },
          h("div", { className: "sm-nativeDialogHeader" }, h("h2", { id: "sm-annotation-title", className: "sm-nativeDialogTitle" }, t("marks.title"))),
          h("div", { className: "sm-annotationBody" },
            (() => {
              const targetTitle = displayTitle || sessionId || "";
              const targetDesc = t ? t("marks.desc", { title: targetTitle }) : `「${targetTitle}」：编辑标记与备注`;
              return h("div", { className: "sm-annotationTarget", title: targetDesc }, targetDesc);
            })(),
            h("div", { className: "sm-annotationChecks" },
              h("label", null, h("input", { type: "checkbox", "aria-label": t("marks.favorite"), checked: favorite, disabled: busy, onChange: e => setFavorite(e.target.checked) }), t("marks.favorite")),
              h("label", { className: "sm-annotationPriority" },
                h("span", null, t("marks.priority")),
                h("select", { className: "sm-viewSelect sm-prioritySelectInline", "aria-label": t("marks.priority"), value: priority, disabled: busy, onChange: e => setPriority(e.target.value) },
                  [1,2,3,4,5].map(value => h("option", { key: value, value: String(value) }, t("marks.priority." + value)))
                )
              ),
              h("label", null, h("input", { type: "checkbox", "aria-label": t("marks.review"), checked: reviewLater, disabled: busy, onChange: e => setReviewLater(e.target.checked) }), t("marks.review")),
              h("small", null, t("marks.priority.help"))
            ),
            h("label", { className: "sm-viewField sm-fieldWithClear" }, h("span", null, t("marks.tags")), h("div", { className: "sm-fieldRow sm-fieldRowNote" }, h("textarea", { className: "sm-noteInput", "aria-label": t("marks.tags"), value: tagsText, maxLength: 1000, autoFocus: true, rows: 3, placeholder: t("marks.tags.placeholder"), disabled: busy, onChange: e => setTagsText(e.target.value) }), tagsText && !busy ? h("button", { type: "button", className: "sm-fieldClear sm-fieldClearNote", "aria-label": t("marks.tags.clear"), title: t("marks.tags.clear"), onClick: () => setTagsText("") }, h(CloseIcon, { size: 12 })) : null)),
            tagChoices(t, choices, tagsText, setTagsText, busy),
            h("label", { className: "sm-viewField sm-fieldWithClear" }, h("span", null, t("marks.note")), h("div", { className: "sm-fieldRow sm-fieldRowNote" }, h("textarea", { className: "sm-noteInput", "aria-label": t("marks.note"), value: note, maxLength: 2000, rows: 3, placeholder: t("marks.note.placeholder"), disabled: busy, onChange: e => setNote(e.target.value) }), note && !busy ? h("button", { type: "button", className: "sm-fieldClear sm-fieldClearNote", "aria-label": t("marks.note.clear"), title: t("marks.note.clear"), onClick: () => setNote("") }, h(CloseIcon, { size: 12 })) : null)),
            latest.revision !== base.revision ? h("div", { className: "sm-markConflict", role: "status" }, t("marks.conflict"), h("button", { type: "button", className: "sm-resetFilters", disabled: busy, onClick: reload }, t("marks.reload"))) : null,
            annotations.error ? h("div", { className: "sm-error", role: "alert" }, t("marks.error", { message: annotations.error }), h("button", { type: "button", className: "sm-resetFilters", disabled: busy || annotations.loading, onClick: () => annotationStore.load(true) }, t("marks.retry"))) : null,
            error ? h("div", { className: "sm-error", role: "alert" }, error) : null
          ),
          h("div", { className: "sm-importGroup" },
            h("div", { className: "sm-importGroupHeader" },
              h("span", { className: "sm-importLabel" }, t("marks.import.paste.label")),
              h("div", { className: "sm-importGroupButtons" },
                h("button", { type: "button", className: "sm-importBtn", disabled: busy || !importText.trim(), onClick: pasteFromInput }, t("marks.import.paste")),
                h("button", { type: "button", className: "sm-importBtn", disabled: busy, onClick: copyPrompt }, t("marks.import.copy")))),
            h("div", { className: "sm-fieldWithClear" },
              h("div", { className: "sm-fieldRow sm-fieldRowNote" },
                h("textarea", { className: "sm-noteInput", "aria-label": t("marks.import.paste.aria"), value: importText, placeholder: t("marks.import.paste.placeholder"), disabled: busy, rows: 3, onChange: e => setImportText(e.target.value) }),
                importText && !busy ? h("button", { type: "button", className: "sm-fieldClear sm-fieldClearNote", "aria-label": t("marks.import.paste.clear"), title: t("marks.import.paste.clear"), onClick: () => setImportText("") }, h(CloseIcon, { size: 12 })) : null))),
            importStatus ? h("div", { className: "sm-importStatus", role: "status" }, importStatus) : null,
          h("div", { className: "sm-nativeDialogFooter" },
            h("button", { type: "button", className: "sm-nativeDialogButton sm-nativeDialogCancel", disabled: busy, onClick: cancel }, t("marks.cancel")),
            h("button", { type: "button", className: "sm-nativeDialogButton sm-nativeDialogConfirm", disabled: busy || !annotations.loaded || !!annotations.error || latest.revision !== base.revision, onClick: save }, t(busy ? "marks.saving" : "marks.save"))
          )
        )
      ));
    }


    const formatRelative = (ts, now) => {
      const timestamp = sessionTime(ts);
      if (timestamp === null) return "—";
      const diff = Math.max(0, now - timestamp);
      const s = Math.floor(diff / 1000);
      if (s < 60) return s + "s";
      const m = Math.floor(s / 60);
      if (m < 60) return m + "m";
      const hr = Math.floor(m / 60);
      if (hr < 24) return hr + "h";
      const d = Math.floor(hr / 24);
      if (d < 30) return d + "d";
      const mo = Math.floor(d / 30);
      if (mo < 12) return mo + "mo";
      return Math.floor(mo / 12) + "y";
    };
    const shortPath = (cwd) => {
      if (!cwd) return "";
      const parts = cwd.replace(/[\\\/]+$/, "").split(/[\\\/]/);
      const last = parts[parts.length - 1] || "";
      return last.length > 26 ? last.slice(0, 24) + "\u2026" : last;
    };

    function ConfirmDialog(props) {
      const open = props.open === true;
      const onCancel = typeof props.onCancel === "function" ? props.onCancel : () => {};
      const onConfirm = typeof props.onConfirm === "function" ? props.onConfirm : () => {};
      const busy = props.busy === true;
      const danger = props.danger === true;
      const dialogRef = useRef(null);
      const layerRef = useRef(null);
      // Claim a fresh z-index so this popup sits above any earlier popup.
      const [zIndex] = useState(() => open ? nextDialogZ() : 0);
      const title = props.title || "";
      const description = props.description || "";
      const warning = props.warning || "";
      const confirmLabel = props.confirmLabel || "确认";
      const cancelLabel = props.cancelLabel || "取消";
      // Esc is handled at window level (issue #7): the layer-bound
      // onKeyDown was unreachable when the row button that opened
      // the dialog stayed focused. ConfirmDialog's portal to body
      // makes it a separate subtree from the panel section, so
      // keydown never bubbles through it. Enter was previously on
      // the layer too, but that races with the focused Cancel /
      // Confirm button's native Enter handler -- removing the layer
      // Enter leaves Enter handling purely to the focused button.
      const escStateRef = useRef({});
      escStateRef.current = { busy, onCancel };
      useEffect(() => {
        if (!open) return;
        const effectiveZ = zIndex || nextDialogZ();
        registerDialogZ(effectiveZ);
        const handler = (e) => {
          if (e.key !== "Escape") return;
          if (e.defaultPrevented) return;
          if (!isTopmostDialog(effectiveZ)) return;
          const s = escStateRef.current;
          if (s.busy) return;
          e.preventDefault();
          e.stopPropagation();
          s.onCancel();
          // See SessionManagerPanel for the rationale.
          const ae = document.activeElement;
          if (ae && typeof ae.blur === "function" && ae !== document.body) ae.blur();
        };
        window.addEventListener("keydown", handler);
        const mountTime = Date.now();
        const clickHandler = (e) => {
          if (Date.now() - mountTime < 50) return;
          if (e.defaultPrevented) return;
          if (escStateRef.current.busy) return;
          if (!isTopmostDialog(effectiveZ)) return;
          if (isClickInsideDialog(e, dialogRef, layerRef)) return;
          if (e && typeof e.preventDefault === "function") e.preventDefault();
          if (e && typeof e.stopPropagation === "function") e.stopPropagation();
          if (e && typeof e.stopImmediatePropagation === "function") e.stopImmediatePropagation();
          escStateRef.current.onCancel();
        };
        window.addEventListener("click", clickHandler, true);
        return () => {
          unregisterDialogZ(effectiveZ);
          window.removeEventListener("keydown", handler);
          window.removeEventListener("click", clickHandler, true);
        };
      }, [open, zIndex]);

      const floatingCoords = useFloatingPosition(props.anchor, open, {
        placement: "bottom-end", dialogWidth: 360, dialogHeight: props.deleteNotice ? 220 : 180,
        constrainHeight: Boolean(props.deleteNotice)
      });

      if (!open) return null;

      const topPx = floatingCoords ? floatingCoords.top : (props.anchor && typeof props.anchor.top === "number" ? props.anchor.top : null);
      const leftPx = floatingCoords ? floatingCoords.left : (props.anchor && typeof props.anchor.left === "number" ? props.anchor.left : null);
      const isCentered = Boolean(floatingCoords && floatingCoords.centered);
      const hasCoords = topPx !== null && leftPx !== null;
      // The header anchor consumes part of a short viewport. Leave both
      // footer buttons visible and let the body scroll for long diagnostics.
      const dialogStyle = { pointerEvents: "auto" };
      if (props.deleteNotice && hasCoords && !isCentered) {
        dialogStyle.maxHeight = `calc(100vh - ${topPx + 16}px)`;
      }

      const layerStyle = {
        zIndex: zIndex || undefined,
        ...(hasCoords
          ? {
              position: "fixed",
              top: topPx + "px",
              left: leftPx + "px",
              right: "auto",
              bottom: "auto",
              inset: `${topPx}px auto auto ${leftPx}px`,
              ...(isCentered ? { transform: "translate(-50%, -50%)" } : {})
            }
          : {})
      };

      const confirmDisabled = props.confirmDisabled === true;

      return renderInOverlay(
        h("div", {
          ref: layerRef,
          className: "sm-nativeDialogLayer sm-confirmDialog" + (hasCoords ? " sm-confirmDialog-anchored" : ""),
          style: layerStyle,
          role: "presentation"
        },
          h("section", {
            ref: dialogRef,
            className: "sm-nativeDialog",
            style: dialogStyle,
          role: "dialog",
          "aria-modal": "true",
          "aria-labelledby": "sm-confirm-dialog-title"
        },
          h("div", { className: "sm-nativeDialogHeader" },
            h("h2", { id: "sm-confirm-dialog-title", className: "sm-nativeDialogTitle" }, title)
          ),
          h("div", { className: "sm-nativeDialogBody" },
            description ? h("div", { className: "sm-nativeDialogDescription" }, description) : null,
            props.deleteNotice ? deleteWarning(props) : warning ? h("div", { className: "sm-warn sm-bulkDialogWarn" }, warning) : null
          ),
          h("div", { className: "sm-nativeDialogFooter" },
            h("button", {
              type: "button",
              className: "sm-nativeDialogButton sm-nativeDialogCancel",
              disabled: busy,
              onClick: () => { if (!busy) onCancel(); }
            }, cancelLabel),
            h("button", {
              type: "button",
              className: "sm-nativeDialogButton" + (danger ? " sm-nativeDialogDanger" : " sm-nativeDialogConfirm"),
              disabled: busy || confirmDisabled,
              onClick: () => { if (!busy && !confirmDisabled) onConfirm(); }
            }, confirmLabel)
          )
        )
      ));
    }

    // A local view preference, separate from workspace archives. Never
    // alter the workspace/session snapshots: DSH uses those for navigation,
    // manual order, archive checks and determining "ungrouped" sessions.
    const sidebarVisibility = (() => {
      const groupKey = "dsh-session-manager.sidebar-hidden-groups.v1";
      const workspaceKey = "dsh-session-manager.sidebar-hidden-workspaces.v1";
      const listeners = new Set();
      let state = { groups: new Map(), workspaces: new Set() };
      let revision = -1;
      let repaint = () => {};
      const valid = id => typeof id === "string" && id.length > 0;
      function readLocal(key) {
        try {
          const entries = JSON.parse(localStorage.getItem(key) || "[]");
          if (Array.isArray(entries)) {
            if (key === workspaceKey) return new Set(entries.filter(valid));
            return new Map(entries.filter(pair =>
              Array.isArray(pair) && valid(pair[0]) && Array.isArray(pair[1]) && pair[1].every(valid)));
          }
        } catch { /* unavailable or malformed client preference */ }
        return key === workspaceKey ? new Set() : new Map();
      }
      function publish(key, next, persist = true) {
        const field = key === workspaceKey ? "workspaces" : "groups";
        const data = JSON.stringify([...next]);
        if (data === JSON.stringify([...state[field]])) return;
        state = { ...state, [field]: next };
        if (persist) {
          try {
            if (next.size) localStorage.setItem(key, data);
            else localStorage.removeItem(key);
          } catch { /* keep the preference for this window */ }
        }
        repaint();
        for (const listener of listeners) listener();
      }
      function sync(snapshot) {
        if (!Array.isArray(snapshot?.groups) || !Number.isSafeInteger(snapshot.revision) || snapshot.revision < revision) return;
        revision = snapshot.revision;
        if (state.groups.size) publish(groupKey, new Map(snapshot.groups.filter(group => state.groups.has(group.groupId))
          .map(group => [group.groupId, group.workspaceIds])));
      }
      function toggleGroup(group) {
        const next = new Map(state.groups);
        if (!next.delete(group.groupId)) next.set(group.groupId, group.workspaceIds);
        publish(groupKey, next);
      }
      function toggleWorkspace(id) {
        const next = new Set(state.workspaces);
        if (!next.delete(id)) next.add(id);
        publish(workspaceKey, next);
      }

      // Match only the exact row keys in DSH's list. Never use path or title
      // text. Group sections can also contain unrelated nested workspaces.
      const escape = value => value.replace(/[^a-zA-Z0-9_-]/gu, c => "\\" + c.codePointAt(0).toString(16) + " ");
      function rules(items) {
        const ids = new Set(state.workspaces);
        for (const members of state.groups.values()) for (const id of members) ids.add(id);
        if (!ids.size) return "";
        const sessions = new Set();
        const visibleSessions = new Set();
        const rows = [];
        for (const item of items) {
          const id = item.workspaceId || item.id;
          const hide = ids.has(id);
          if (hide) {
            rows.push("workspace:" + escape(id), "overflow:" + escape(id));
          }
          for (const sid of item.sessionIds || []) {
            if (valid(sid)) (hide ? sessions : visibleSessions).add(sid);
          }
        }
        for (const sid of sessions) if (!visibleSessions.has(sid)) rows.push("session:" + escape(sid));
        if (!rows.length) return "";
        const match = "[data-row-key]:is(" + rows.map(row => '[data-row-key="' + row + '"]').join(",") + ")";
        const area = "[data-sidebar-list-area] ";
        return area + match + "," + area + "span:has(>" + match + "){display:none!important}";
      }
      function install(model) {
        if (!model?.subscribe || !model.getSnapshot) return;
        state = { groups: readLocal(groupKey), workspaces: readLocal(workspaceKey) };
        const style = document.createElement("style");
        style.dataset.smGroupVisibility = "true";
        document.head.appendChild(style);
        let latestItems, latestHidden;
        repaint = () => {
          const items = workspaceArchiveStore.rawSnapshot().items || [];
          if (items === latestItems && latestHidden === state) return;
          latestItems = items;
          latestHidden = state;
          const css = rules(items);
          if (style.textContent !== css) style.textContent = css;
        };
        const update = () => { if (state.groups.size || state.workspaces.size) repaint(); };
        const off = model.subscribe(update);
        const onStorage = event => {
          for (const key of [groupKey, workspaceKey]) {
            if (event.key === key || event.key === null) publish(key, readLocal(key), false);
          }
        };
        window.addEventListener("storage", onStorage);
        let controller, timer;
        update();
        if (state.groups.size) {
          // The saved IDs allow immediate hiding before the first panel open.
          // Reconcile edits made by a different client since the last launch.
          controller = new AbortController();
          timer = setTimeout(() => controller.abort(), 8000);
          fetchApi("/workspaces", { signal: controller.signal }).then(data => {
            if (!controller.signal.aborted && data?.ok) sync(data.result?.workspaceGroups);
          }).catch(() => {}).finally(() => clearTimeout(timer));
        }
        return () => {
          controller?.abort();
          clearTimeout(timer);
          off?.();
          window.removeEventListener("storage", onStorage);
          style.textContent = "";
          style.remove?.();
          repaint = () => {};
          revision = -1;
        };
      }
      return {
        install, sync, toggleGroup, toggleWorkspace, read: () => state,
        subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }
      };
    })();

    function SidebarVisibilityIcon({ hidden }) {
      return h("svg", { width: 16, height: 16, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor",
        strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true },
        hidden ? h("path", { d: "M3 3l18 18M9.5 5.4A10 10 0 0 1 12 5c6 0 10 7 10 7a20 20 0 0 1-3.3 4.1M6.4 6.4A20 20 0 0 0 2 12s4 7 10 7a10 10 0 0 0 5.6-1.4M10 10a3 3 0 0 0 4 4" })
          : h("path", { d: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Zm13 0a3 3 0 1 1-6 0 3 3 0 1 1 6 0" })
      );
    }

    const groupViewKey = "dsh-session-manager.groups.v1";
    function groupPreferences() {
      try {
        const saved = JSON.parse(localStorage.getItem(groupViewKey));
        if (saved && Array.isArray(saved.closed) && typeof saved.grouped === "boolean") return saved;
      } catch { /* preferences are optional */ }
      return { closed: [], grouped: true };
    }

    function workspaceSections(rows, groups, unassigned, manual) {
      const byId = new Map(rows.map(row => [row.id, row]));
      const sections = groups.map(group => ({ group, name: group.name, rows: [] }));
      const rest = { group: null, name: unassigned, rows: [] };
      const owners = new Map();
      for (const section of sections) {
        for (const id of section.group.workspaceIds) {
          if (!byId.has(id) || owners.has(id)) continue;
          owners.set(id, section);
          if (manual) section.rows.push(byId.get(id));
        }
      }
      for (const row of rows) {
        const section = owners.get(row.id);
        if (!section) rest.rows.push(row);
        else if (!manual) section.rows.push(row);
      }
      if (rest.rows.length) sections.push(rest);
      return sections;
    }

    function groupViewToggle(t, grouped, change, moving = false) {
      return h("div", { className: "sm-groupViews" },
        [false, true].map(value => h("button", {
          type: "button", key: String(value), "aria-pressed": value === grouped,
          onClick: () => change(value)
        }, t(value ? "group.view" : moving ? "group.directories" : "group.list")))
      );
    }

    // Keep nested dialogs inside the plugin's overlay. The window listeners
    // for the main panel consult the same stack before handling Escape.
    function PanelDialog({ title, busy, onClose, children }) {
      const [z] = useState(nextDialogZ);
      const body = useRef(null);
      const close = useRef(null);
      close.current = busy ? null : onClose;
      useEffect(() => {
        registerDialogZ(z);
        const previous = document.activeElement;
        const root = body.current;
        (root?.querySelector?.("[data-initial-focus]") || root)?.focus?.();
        const handler = e => {
          if (!isTopmostDialog(z) || e.defaultPrevented || e.isComposing) return;
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            close.current?.();
          } else if (e.key === "Tab") {
            const controls = root?.querySelectorAll?.("button:enabled,input:enabled");
            const first = controls?.[0], last = controls?.[controls.length - 1];
            if (!first || !root.contains(document.activeElement) || document.activeElement === root ||
                (e.shiftKey ? first : last) === document.activeElement) {
              e.preventDefault();
              (e.shiftKey ? last : first)?.focus();
            }
          }
        };
        window.addEventListener("keydown", handler, true);
        return () => {
          window.removeEventListener("keydown", handler, true);
          unregisterDialogZ(z);
          previous?.focus?.({ preventScroll: true });
        };
      }, [z]);
      return renderInOverlay(h("div", {
        className: "sm-overlayLayer sm-auxLayer", style: { zIndex: z },
        onClick: e => { e.stopPropagation(); if (e.target === e.currentTarget) close.current?.(); }
      }, h("section", {
        ref: body, className: "sm-nativeDialog sm-auxDialog", role: "dialog", tabIndex: -1,
        "aria-modal": "true", "aria-labelledby": "sm-aux-" + z
      }, h("h2", { className: "sm-auxTitle", id: "sm-aux-" + z }, title), children)));
    }

    function dialogButton(label, onClick, disabled, style = "Cancel") {
      return h("button", { type: "button", className: "sm-nativeDialogButton sm-nativeDialog" + style, onClick, disabled }, label);
    }

    function WorkspaceGroupDialog({ t, draft, workspaces, snapshot, onSaved, onClose, onRefresh }) {
      const { mode, group, ids = [], canOrder, revision } = draft;
      const { groups: hidden } = useSyncExternalStore(sidebarVisibility.subscribe, sidebarVisibility.read, sidebarVisibility.read);
      const [name, setName] = useState(group?.name || "");
      const [chosen, setChosen] = useState(() => new Set(ids));
      const [search, setSearch] = useState("");
      const [confirm, setConfirm] = useState(false);
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState("");
      const request = useRef(null);
      useEffect(() => () => { request.current?.abort(); request.current = null; }, []);
      const stale = revision !== snapshot?.revision;
      const groups = snapshot?.groups || [];
      const creating = mode === "create";
      const assigning = mode === "assign";
      const submit = async change => {
        if (request.current || stale) return;
        const ctrl = new AbortController();
        request.current = ctrl;
        const timer = setTimeout(() => ctrl.abort(), 10000);
        setBusy(true);
        setError("");
        try {
          const data = await callApi("/workspace-groups", { ...change, expectedRevision: revision }, { signal: ctrl.signal });
          if (request.current !== ctrl) return;
          if (!data?.ok || !data.result?.workspaceGroups) {
            if (data?.code === "workspace-groups-conflict") {
              onRefresh(t("group.conflict"));
              onClose();
            } else setError(data?.error || t("group.noResponse"));
            return;
          }
          onSaved(data.result.workspaceGroups, change);
        } catch {
          if (request.current === ctrl) {
            onRefresh(t("group.noResponse"));
            onClose();
          }
        } finally {
          clearTimeout(timer);
          if (request.current === ctrl) { request.current = null; setBusy(false); }
        }
      };
      const disabled = busy || stale;
      const save = () => {
        if (name.trim()) submit(creating ? { action: "create", name, workspaceIds: [...chosen] } :
          { action: "rename", name, groupId: group.groupId });
      };
      const shift = (direction, index, total) => dialogButton(t(direction < 0 ? "group.up" : "group.down"), () =>
        submit({ action: assigning ? "move-member" : "move-group", groupId: group.groupId,
          ...(assigning ? { workspaceId: ids[0] } : {}), direction }),
        disabled || !canOrder || index < 0 || index + direction < 0 || index + direction >= total);
      const position = group && (assigning ? group.workspaceIds.indexOf(ids[0]) : groups.findIndex(g => g.groupId === group.groupId));
      const total = group && (assigning ? group.workspaceIds.length : groups.length);
      const assign = groupId => submit({ action: "assign", groupId, workspaceIds: ids });
      const title = t(confirm ? "group.dissolve" : assigning ? "group.change" : "group." + mode);
      const needle = search.trim().toLowerCase();
      return h(PanelDialog, { title, busy, onClose },
        h("div", { className: "sm-auxContent" },
          confirm ? h("p", null, t("group.confirm", { name: group.name, count: group.workspaceIds.length }))
          : assigning ? h(React.Fragment, null,
            h("div", { className: "sm-auxHint" }, ids.length === 1 ? draft.title : t("group.members", { count: ids.length })),
            h("div", { className: "sm-auxOptions" }, groups.map(target => h("button", {
              className: "sm-auxOption", type: "button", key: target.groupId,
              disabled: disabled || target.groupId === group?.groupId, onClick: () => assign(target.groupId)
            }, target.name, target.groupId === group?.groupId ? " ✓" : null)),
            h("button", { className: "sm-auxOption sm-auxRemove", type: "button",
              disabled: disabled || !groups.some(g => g.workspaceIds.some(id => ids.includes(id))),
              onClick: () => assign(null) }, t("group.remove")))
          ) : h(React.Fragment, null,
            h("input", { type: "text", className: "sm-auxInput", "data-initial-focus": true,
              value: name, placeholder: t("group.name"), "aria-label": t("group.name"), maxLength: 80,
              disabled, onChange: e => setName(e.target.value),
              onKeyDown: e => { if (e.key === "Enter" && !e.nativeEvent?.isComposing && !e.isComposing) save(); } }),
            creating && workspaces.length ? h(React.Fragment, null,
              h("div", { className: "sm-auxHint" }, t("group.pick"), " · ", chosen.size),
              workspaces.length > 6 ? h("input", { type: "search", className: "sm-auxInput", value: search,
                disabled, placeholder: t("workspace.search"), "aria-label": t("workspace.search"), onChange: e => setSearch(e.target.value) }) : null,
              h("div", { className: "sm-auxOptions" }, workspaces.map(ws => {
                const label = ws.title || ws.name || ws.id;
                if (needle && !(label + " " + (ws.path || "")).toLowerCase().includes(needle)) return null;
                const owner = groups.find(g => g.workspaceIds.includes(ws.id));
                return h("label", { className: "sm-auxOption", key: ws.id, title: ws.path },
                  h("input", { type: "checkbox", checked: chosen.has(ws.id), disabled, onChange: () => setChosen(prev => {
                    const next = new Set(prev);
                    if (!next.delete(ws.id)) next.add(ws.id);
                    return next;
                  }) }),
                  h("span", null, label, h("small", null, [owner?.name, ws.path].filter(Boolean).join(" · ")))
                );
              }))
            ) : null
          ),
          !confirm && !creating && group && (!assigning || ids.length === 1) ? h("div", { className: "sm-auxOrder" },
            shift(-1, position, total), shift(1, position, total),
            !canOrder ? h("span", { className: "sm-auxHint" }, t("group.orderHelp")) : null
          ) : null,
          !confirm && mode === "edit" ? dialogButton(t(hidden.has(group.groupId) ? "group.showAll" : "group.hideAll"),
            () => { sidebarVisibility.toggleGroup(group); onClose(); },
            disabled || (!group.workspaceIds.length && !hidden.has(group.groupId)) || name.trim() !== group.name) : null,
          stale || error ? h("div", { className: "sm-error", role: "alert" }, stale ? t("group.conflict") : error) : null
        ),
        h("div", { className: "sm-auxFooter" },
          dialogButton(t("confirm.cancel"), confirm ? () => setConfirm(false) : onClose, busy),
          confirm ? dialogButton(title, () => submit({ action: "dissolve", groupId: group.groupId }), disabled, "Danger")
            : assigning ? null : h(React.Fragment, null,
              creating ? null : dialogButton(t("group.dissolve"), () => setConfirm(true), disabled, "Danger"),
              dialogButton(t(creating ? "group.create" : "group.save"), save,
                disabled || !name.trim() || (!creating && name.trim() === group.name), "Confirm"))
        )
      );
    }

    const blankReason = (t, reason) => t("blank." + (reason || "unavailable"));
    const createdLabel = time => Number.isFinite(time) ? new Date(time).toLocaleString() : "—";
    function groupBlankRows(t, rows, render) {
      const groups = new Map();
      for (const row of rows) {
        const key = row.workspaceId || "";
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(row);
      }
      return [...groups].map(([key, entries]) => h("div", { className: "sm-blankGroup", key },
        h("strong", null, entries[0].workspace || t("panel.workspace.ungrouped")),
        entries.map(render)));
    }

    function blankIdentity(row) {
      return h("span", { className: "sm-blankIdentity", title: row.id },
        row.title ? h("strong", null, row.title) : null,
        createdLabel(row.createdAt), h("small", null, row.id));
    }

    const canPickBlank = row => !row.current && !row.running;
    function blankStatus(t, row) {
      if (row.current) return h("span", { className: "sm-badge sm-badgeCurrent", title: t("blank.currentHint") }, t("panel.current"));
      if (row.running) return h("span", { className: "sm-badge sm-badgeRunning" }, t("panel.running"));
      if (row.reason === "busy") return h("span", { className: "sm-blankCaution", title: t("blank.occupiedHint") }, t("blank.occupied"));
      if (row.checking) return h("span", null, t("blank.verifying"));
      return row.reason
        ? h("span", { className: "sm-blankCaution", title: t("blank.caution") }, blankReason(t, row.reason))
        : h("span", null, t("blank.verified"));
    }

    function BlankSessions({ t, rows, canClean, busy, onPreview, onOpen, onRecheck }) {
      const [page, setPage] = useState(0);
      const [nonce, setNonce] = useState(0);
      const [verification, setVerification] = useState(null);
      // Retain previous details only on this page. A pending check cannot
      // authorize selection or cleanup, even when its old result is visible.
      const checked = verification?.page === page ? verification.result : null;
      const checking = !checked || verification.nonce !== nonce;
      const [selected, setSelected] = useState([]);
      const batch = rows.slice(page * 20, page * 20 + 20);
      const pages = Math.ceil(rows.length / 20);
      // A blank flag only identifies candidates. Keep the complete page,
      // including missed or failed reads, and flag anything not proven blank.
      const visible = batch.map(row => {
        if (!canPickBlank(row)) return row;
        if (row.occupied) return { ...row, reason: "busy" };
        if (!checked) return { ...row, checking: true };
        const verified = checked.blanks?.find(item => item.id === row.id);
        const recovered = checked.items?.find(item => item.id === row.id);
        const skipped = checked.skips?.find(item => item.id === row.id);
        const reason = recovered ? "content" : skipped?.reason ||
          (!verified ? "unavailable" : !canClean ? "unsupported" : null);
        return { ...row, title: recovered?.title || row.title, reason, createdAt: verified?.createdAt ?? row.createdAt };
      });
      const selectable = checking ? [] : visible.filter(canPickBlank);
      const picks = selectable.filter(row => selected.includes(row.id));
      const allSelected = picks.length > 0 && picks.length === selectable.length;
      const retry = () => { setSelected([]); setNonce(n => n + 1); };
      useEffect(() => {
        const sessionIds = batch.filter(row => canPickBlank(row) && !row.occupied).map(row => row.id);
        const finish = result => setVerification({ page, nonce, result });
        if (!sessionIds.length) { finish({}); return; }
        const ctrl = new AbortController();
        let active = true;
        const timer = setTimeout(() => ctrl.abort(), 12000);
        callApi("/session-inspect", { sessionIds }, { signal: ctrl.signal }).then(data => {
          if (!data?.ok || !Array.isArray(data.result?.blanks) ||
              !Array.isArray(data.result?.items) || (data.result.skips != null && !Array.isArray(data.result.skips))) throw Error();
          if (active) finish(data.result);
        }).catch(() => { if (active) finish({ error: true }); }).finally(() => clearTimeout(timer));
        return () => { active = false; clearTimeout(timer); ctrl.abort(); };
      }, [page, nonce]);
      return h("section", { className: "sm-blankList", "aria-label": t("blank.view") },
        h("div", { className: "sm-blankTools", "aria-busy": checking },
          pages > 1 ? h(React.Fragment, null,
            dialogButton(t("blank.prev"), () => { retry(); setPage(page - 1); }, !page),
            h("span", null, t("blank.page", { page: page + 1, pages })),
            dialogButton(t("blank.next"), () => { retry(); setPage(page + 1); }, page + 1 === pages)) : null,
          h("button", {
            type: "button", className: "sm-nativeDialogButton sm-nativeDialogCancel",
            "data-width-label": [t("blank.recheck"), t("panel.workspace.retry")].join("\n"),
            "aria-busy": checking, "aria-label": checking ? t("blank.verifying") : undefined,
            disabled: busy || checking,
            onClick: () => { retry(); onRecheck(); }
          }, h("span", null, t(checked?.error ? "panel.workspace.retry" : "blank.recheck"))),
          h("div", { className: "sm-blankActions" },
            h("button", {
              type: "button", disabled: busy || !selectable.length, title: t("blank.selectPage"),
              "data-width-label": [t("blank.selectAll"), t("blank.deselectAll")].join("\n"),
              onClick: () => setSelected(allSelected ? [] : selectable.map(row => row.id))
            }, h("span", null, t(allSelected ? "blank.deselectAll" : "blank.selectAll"))),
            h("button", { type: "button", className: "sm-nativeDialogDanger",
              "data-width-label": t("blank.clean", { count: 20 }),
              disabled: busy || !picks.length, onClick: () => onPreview(picks)
            }, h("span", null, t("blank.clean", { count: picks.length })))
          )
        ),
        checked?.error ? h("div", { role: "alert", className: "sm-error" }, t("inspect.error")) : null,
        h("div", { className: "sm-blankRows" },
          groupBlankRows(t, visible, row =>
            h("div", { key: row.id, className: "sm-blankRow" },
              h("input", { type: "checkbox", disabled: busy || checking || !canPickBlank(row), checked: canPickBlank(row) && selected.includes(row.id),
                title: row.current ? t("blank.currentHint") : undefined,
                "aria-label": t("blank.select", { id: row.id }),
                onChange: e => {
                  const add = e.target.checked;
                  setSelected(prev => add ? [...prev, row.id] : prev.filter(id => id !== row.id));
                }
              }),
              blankIdentity(row),
              blankStatus(t, row),
              h("button", {
                type: "button", className: "sm-blankOpen", disabled: busy,
                "aria-label": t("row.open") + ": " + row.id,
                onClick: () => onOpen(row.id)
              }, t("row.open"))
            )
          ))
      );
    }

    // Keep separate, ordered ID sets and receipts. Only the preview may
    // propose ordinary deletion. Execution never promotes a rejected cleanup.
    async function previewBlankSelection(draft, signal) {
      const verifiedIds = draft.filter(row => !row.reason).map(row => row.id);
      const checks = new Map();
      let cleanupToken;
      if (verifiedIds.length) {
        const data = await callApi("/blank-preview", { sessionIds: verifiedIds }, { signal });
        const items = data?.result?.items;
        if (!data?.ok || !Array.isArray(items) || items.length !== verifiedIds.length ||
            !items.every((row, i) => row?.id === verifiedIds[i] && ["ready", "skipped"].includes(row.status))) {
          throw Error(data?.error || "");
        }
        for (const row of items) checks.set(row.id, row);
        cleanupToken = data.result.previewToken;
      }
      const items = draft.map(row => {
        const checked = checks.get(row.id);
        if (checked?.status === "ready") return { ...row, ...checked, reason: null };
        return { ...row, status: "ordinary", reason: row.reason || checked?.reason || "unavailable" };
      });
      const cleanupIds = items.filter(row => row.status === "ready").map(row => row.id);
      const deleteIds = items.filter(row => row.status === "ordinary").map(row => row.id);
      if (cleanupIds.length && (typeof cleanupToken !== "string" || !cleanupToken)) throw Error();
      let ordinary;
      if (deleteIds.length) {
        signal.throwIfAborted();
        ordinary = parseDeletePreview(await callApi("/delete-preview", { sessionIds: deleteIds }, { signal }));
      }
      return { items, cleanupIds, cleanupToken, deleteIds, ordinary };
    }

    async function deleteBlankSelection(preview, signal, stillEligible) {
      const results = [];
      const { cleanupIds, cleanupToken, deleteIds, ordinary } = preview;
      const execute = async (path, body) => {
        signal.throwIfAborted();
        const data = await callApi(path, body, { signal });
        const items = data?.result?.items;
        if (!data?.ok || !Array.isArray(items) || items.length !== body.sessionIds.length ||
            !items.every((row, i) => (path === "/batch" ? row?.sessionId : row?.id) === body.sessionIds[i] &&
              ["success", "failed", "skipped"].includes(row.status))) {
          if (data?.code === "delete-preview-required") {
            if (!results.length) throw Error("expired");
            for (const id of body.sessionIds) results.push({ id, status: "skipped", reason: "expired" });
            return;
          }
          throw Error();
        }
        for (const row of items) results.push(path === "/batch"
          ? { ...row, id: row.sessionId, reason: row.status === "success" ? null : "remove" }
          : row);
      };
      if (cleanupIds.length) await execute("/blank-cleanup", { sessionIds: cleanupIds, previewToken: cleanupToken });
      if (deleteIds.length && !stillEligible()) {
        for (const id of deleteIds) results.push({ id, status: "skipped", reason: "changed" });
      } else if (deleteIds.length) {
        try {
          await execute("/batch", { action: "delete", sessionIds: deleteIds, previewToken: ordinary.previewToken });
        } catch (err) {
          if (!results.length) throw err;
          for (const id of deleteIds) results.push({ id, status: "unknown", reason: "unknown" });
        }
      }
      return results;
    }

    function BlankCleanupDialog({ t, draft, eligible, onClose, onRefresh }) {
      const [preview, setPreview] = useState(null);
      const [result, setResult] = useState(null);
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState(null);
      const [nonce, setNonce] = useState(0);
      const current = useRef(eligible);
      current.current = eligible;
      const matches = row => current.current.some(s => s.id === row.id && s.workspaceId === row.workspaceId &&
        s.occupied === row.occupied &&
        (s.createdAt == null || row.createdAt == null || s.createdAt === row.createdAt));
      const changed = preview?.items.some(row => !matches(row));
      const request = useRef(null);
      const submit = async confirm => {
        if (request.current || !draft.length || (confirm && (!preview || changed || result || error))) return;
        const ctrl = new AbortController();
        request.current = ctrl;
        const timer = setTimeout(() => ctrl.abort(), confirm ? 85000 : 35000);
        setError(null);
        setBusy(true);
        try {
          const data = confirm
            ? await deleteBlankSelection(preview, ctrl.signal, () => preview.items.every(row => row.status !== "ordinary" || matches(row)))
            : await previewBlankSelection(draft, ctrl.signal);
          if (request.current !== ctrl) return;
          if (confirm) setResult(data);
          else setPreview(data);
        } catch (err) {
          if (request.current !== ctrl) return;
          if (confirm) setError({ key: err?.message === "expired" ? "blank.expired" : "blank.unknown" });
          else setError({ key: "inspect.error", message: !ctrl.signal.aborted && err?.message, details: err?.details });
        } finally {
          clearTimeout(timer);
          if (request.current === ctrl) {
            request.current = null;
            setBusy(false);
            if (confirm) onRefresh();
          }
        }
      };
      useEffect(() => {
        setPreview(null);
        void submit(false);
        return () => { request.current?.abort(); request.current = null; };
      }, [nonce]);
      const items = (preview?.items || []).map(row => ({ ...row, ...result?.find(item => item.id === row.id) }));
      const final = result || error?.key === "blank.unknown";
      const warned = preview?.deleteIds.length || 0;
      const count = status => items.filter(item => item.status === status).length;
      return h(PanelDialog, { title: t("blank.preview"), busy: busy && !!preview, onClose },
        h("div", { className: "sm-auxContent" },
          busy ? h("div", { role: "status" }, t(preview ? "blank.removing" : "blank.verifying")) : null,
          error ? h("div", { role: "alert", className: "sm-error" }, error.message || t(error.key), scanDetails(error.details)) : null,
          result ? h("strong", { role: "status" }, t("blank.result", { ok: count("success"), skip: count("skipped"), fail: count("failed") })) :
            !busy && !error && preview ? h("div", { className: "sm-error", role: "alert" },
              changed ? t("blank.changed") : warned
                ? t("blank.deleteWarning", { total: items.length, count: warned }) +
                  (preview.ordinary.subagentCount ? " " + t("blank.cascade", { count: preview.ordinary.subagentCount }) : "")
                : t("blank.warning", { count: items.length })) : null,
          result && count("unknown") ? h("div", { role: "alert", className: "sm-error" }, t("blank.unknown")) : null,
          groupBlankRows(t, items, row => h("div", { className: "sm-blankRow", key: row.id },
            blankIdentity(row),
            !result ? blankStatus(t, row) : h("span", null,
              row.status === "success" ? t(row.warnings?.length ? "blank.warningAfter" : "blank.success") :
              row.status === "unknown" ? t("blank.uncertain") :
              (row.status === "skipped" ? t("blank.skipped") + " · " : "") + blankReason(t, row.reason)),
            row.error ? scanDetails([row.error, ...(row.deletedSubagents || [])]) : null,
            row.warnings?.length ? scanDetails(row.warnings.map(w => ["folder","workspace","lock"].includes(w) ? blankReason(t,w) : w)) : null))
        ),
        h("div", { className: "sm-auxFooter" },
          dialogButton(t(final ? "panel.close" : "confirm.cancel"), onClose, busy && !!preview),
          final || changed ? null : error
            ? dialogButton(t("blank.recheck"), () => setNonce(n => n + 1), busy)
            : dialogButton(t(warned ? "confirm.delete.confirm" : "blank.confirm"), () => submit(true),
              busy || !preview, "Danger")
        )
      );
    }

    function directorySummary(t, row) {
      return h(React.Fragment, null,
        h("strong", null, t("move.envTarget")), h("div", null, row.path),
        row.directories?.length > 1 ? h(React.Fragment, null,
          h("strong", null, t("move.envExtra")),
          row.directories.slice(1).map(path => h("div", { key: path }, path))) : null);
    }

    function CwdRecoveryDialog({ t, onClose, onRefresh }) {
      const [rows, setRows] = useState([]);
      const [chosen, setChosen] = useState(null);
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState("");
      const [backup, setBackup] = useState("");
      const request = useRef(null);
      const run = async (row) => {
        if (request.current || (row && (!row.previewToken || row !== chosen || backup || error))) return;
        const ctrl = new AbortController();
        request.current = ctrl;
        const timeout = setTimeout(() => ctrl.abort(), row ? 65000 : 35000);
        setBusy(true);
        setError("");
        try {
          const data = row
            ? await callApi("/cwd-restore", { sessionId: row.id, previewToken: row.previewToken }, { signal: ctrl.signal })
            : await fetchApi("/cwd-inspect", { signal: ctrl.signal });
          if (request.current !== ctrl) return;
          if (!data?.ok || (row ? !data.result?.backupPath : !Array.isArray(data.result?.items))) {
            throw Error(data?.error || t(row ? "cwd.timeout" : "inspect.error"));
          }
          if (row) setBackup(data.result.backupPath);
          else setRows(data.result.items);
        } catch (err) {
          if (request.current === ctrl) setError(ctrl.signal.aborted ? t(row ? "cwd.timeout" : "inspect.error") : err.message);
        } finally {
          clearTimeout(timeout);
          if (request.current === ctrl) {
            request.current = null;
            setBusy(false);
            if (row) onRefresh();
          }
        }
      };
      useEffect(() => {
        void run();
        return () => { request.current?.abort(); request.current = null; };
      }, []);
      const locked = !!chosen && busy;
      const exit = () => {
        if (locked) return;
        if (chosen && !backup && !error) setChosen(null);
        else onClose();
      };
      return h(PanelDialog, { title: t("cwd.title"), busy: locked, onClose: exit },
        h("div", { className: "sm-auxContent" },
          h("div", { className: "sm-auxHint" }, t(chosen ? "cwd.review" : "cwd.info")),
          busy ? h("div", { role: "status" }, t(chosen ? "cwd.busy" : "blank.verifying")) : null,
          error ? h("div", { className: "sm-error", role: "alert" }, error) : null,
          backup ? h("strong", { role: "status" }, t("cwd.success", { path: backup })) : null,
          !busy && !error && !rows.length ? h("div", null, t("cwd.none")) : null,
          !error && !backup ? (chosen ? [chosen] : rows).map(row =>
            h("div", { key: row.id, className: "sm-cwdCandidate" },
              h("div", { className: "sm-blankRow" }, blankIdentity(row),
                !chosen && row.previewToken ? dialogButton(t("cwd.restore"), () => setChosen(row), busy) : null),
              h("strong", null, row.workspace || t("panel.workspace.ungrouped")),
              row.workspaceId ? h("small", { className: "sm-auxHint" }, row.workspaceId) : null,
              row.archived ? h("div", { className: "sm-auxHint" }, t("cwd.archived")) : null,
              chosen ? h("div", { className: "sm-moveDirectories" }, directorySummary(t, row)) : h("div", { className: "sm-auxHint" }, row.path),
              row.previewToken ? null : h("div", { className: "sm-migrateWarn" }, t("cwd.blocked")))) : null),
        chosen && !error && !backup ? h("div", { className: "sm-migrateWarn sm-cwdWarning" }, t("move.envWarning")) : null,
        h("div", { className: "sm-auxFooter" },
          dialogButton(t(chosen && !backup && !error ? "confirm.cancel" : "panel.close"), exit, locked),
          chosen && !backup && !error ? dialogButton(t("cwd.confirm"), () => run(chosen), busy, "Confirm") : null,
          (error || backup) ? dialogButton(t("blank.recheck"), () => {
            setChosen(null); setBackup(""); setRows([]); void run();
          }, busy) : null));
    }

    function SessionInspection({ t, list, blocked, onOpen, onClose, onBlanks, visibleBlanks, occupiedIds, canRecoverCwd, onRefresh }) {
      const [recovering, setRecovering] = useState(false);
      // Use the unfiltered list, including hidden blank sessions. Host rechecks
      // eligibility, persisted identity, and state before returning any title.
      const [ids] = useState(() => (list.ids || []).filter(id => {
        const s = list.byId?.[id];
        return s && s.id !== list.current && !occupiedIds?.has(id) && s.origin !== "side" && s.origin !== "subagent" && !s.running && (s.blank || !s.title);
      }));
      const [done, setDone] = useState(0);
      const [items, setItems] = useState([]);
      const [skips, setSkips] = useState([]);
      const [blanks, setBlanks] = useState([]);
      const [busy, setBusy] = useState(false);
      const [failed, setFailed] = useState(false);
      const request = useRef(null);
      const next = async () => {
        if (request.current || done >= ids.length) return;
        const ctrl = new AbortController();
        request.current = ctrl;
        const timer = setTimeout(() => ctrl.abort(), 12000);
        const sessionIds = ids.slice(done, done + 20);
        setBusy(true);
        setFailed(false);
        try {
          const data = await callApi("/session-inspect", { sessionIds }, { signal: ctrl.signal });
          if (request.current !== ctrl) return;
          if (!data?.ok || !Array.isArray(data.result?.items)) throw Error();
          setItems(prev => prev.concat(data.result.items.filter(row => sessionIds.includes(row.id))));
          const verified = (data.result.blanks || []).filter(row => sessionIds.includes(row.id));
          const counted = new Set([...verified, ...data.result.items].map(row => row.id));
          setBlanks(prev => prev.concat(verified));
          setSkips(prev => prev.concat(sessionIds.filter(id => !counted.has(id)).map(id =>
            data.result.skips?.find(row => row.id === id) || { id, reason: "unavailable" })));
          setDone(done + sessionIds.length);
        } catch {
          if (request.current === ctrl) setFailed(true);
        } finally {
          clearTimeout(timer);
          if (request.current === ctrl) { request.current = null; setBusy(false); }
        }
      };
      useEffect(() => {
        void next();
        return () => { request.current?.abort(); request.current = null; };
      }, []);
      if (recovering) return h(CwdRecoveryDialog, { t, onClose: () => setRecovering(false), onRefresh });
      const results = items.filter(row => {
        const s = list.byId?.[row.id];
        return s && s.origin !== "side" && s.origin !== "subagent" && (s.blank || !s.title);
      });
      return h(PanelDialog, { title: t("inspect.title"), onClose },
        h("div", { className: "sm-auxContent" },
          h("div", { className: "sm-auxHint" }, t("inspect.info")),
          h("div", { role: "status" }, t(busy ? "inspect.progress" : "inspect.summary", { done, total: ids.length, count: items.length, blank: blanks.length, skip: skips.length })),
          skips.length ? h("details", { className: "sm-scanDetails" },
            h("summary", null, t("inspect.skipped", { count: skips.length })),
            skips.map(row => h("div", { key: row.id }, row.id + " · " + blankReason(t, row.reason)))) : null,
          failed ? h("div", { className: "sm-error", role: "alert" }, t("inspect.error")) : null,
          !busy && done === ids.length && !items.length && !skips.length && !blanks.length ? t("inspect.none") : null,
          results.length ? h("div", { className: "sm-auxOptions" }, results.map(row => {
            const disabled = blocked(list.byId[row.id]);
            return h("button", { type: "button", key: row.id, className: "sm-auxOption", disabled,
              onClick: () => { if (!disabled) { onClose(); onOpen(row.id); } } },
              h("span", null, row.title || t("inspect.untitled"), h("small", null,
                disabled ? t("inspect.archived") + " · " + row.id : row.id)));
          })) : null
        ),
        h("div", { className: "sm-auxFooter" },
          dialogButton(t(busy ? "confirm.cancel" : "panel.close"), onClose, false),
          canRecoverCwd ? dialogButton(t("cwd.check"), () => setRecovering(true), busy) : null,
          visibleBlanks?.length > 0
            ? dialogButton(t("blank.view"), onBlanks, busy) : null,
          done < ids.length ? dialogButton(t(failed ? "panel.workspace.retry" : "inspect.more"), next, busy, "Confirm") : null
        )
      );
    }

    function buildWorkspaceForest(workspaces) {
      const normalizePath = (path) => {
        if (typeof path !== "string") return "";
        if (/^(?:[a-z]:[\\/]|\\\\|\/\/[^/]+\/[^/]+)/i.test(path)) {
          return path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
        }
        return path.startsWith("/") ? (path.replace(/\/+/g, "/").replace(/\/$/, "") || "/") : "";
      };
      const entries = workspaces.map((workspace, index) => ({
        workspace, index, path: normalizePath(workspace.path), parent: null, children: []
      }));
      const bySection = new Map();
      for (const entry of entries) {
        const section = entry.workspace.groupKey;
        if (!bySection.has(section)) bySection.set(section, new Map());
        const byPath = bySection.get(section);
        if (entry.path) byPath.set(entry.path, byPath.has(entry.path) ? null : entry);
      }
      const roots = [];
      for (const entry of entries) {
        const byPath = bySection.get(entry.workspace.groupKey);
        const { path } = entry;
        // Keep UNC paths separate from the POSIX root.
        const firstSeparator = path.startsWith("//") ? 2 : 0;
        for (let end = path.lastIndexOf("/"); end >= firstSeparator && path !== "/"; end = path.lastIndexOf("/", end - 1)) {
          entry.parent = byPath.get(path.slice(0, end) || "/") || null;
          if (entry.parent || end === 0) break;
        }
        if (entry.parent) entry.parent.children.push(entry);
        else roots.push(entry);
      }
      return { entries, roots };
    }

    function useTargetDropdown({
      id, label, options, value, onChange, initialActiveId, hierarchical = false,
      disabled, triggerRef, placeholder = label, autoFocus
    }) {
      const fieldRef = useRef(null);
      const listRef = useRef(null);
      const [expanded, setExpanded] = useState(false);
      const [expandedIds, setExpandedIds] = useState(() => new Set());
      const [activeId, setActiveId] = useState("");
      const { entries, roots } = useMemo(() => buildWorkspaceForest(options), [options]);
      const selected = entries.find(entry => entry.workspace.id === value);
      const listOpen = expanded && !disabled && entries.length > 0;
      const popupRole = hierarchical ? "tree" : "listbox";
      const optionLabel = ws => String(ws.title || ws.name || ws.id);
      const fullLabel = ws => ws.group ? ws.group + " / " + optionLabel(ws) : optionLabel(ws);
      const titleCounts = new Map();
      if (hierarchical) {
        for (const { workspace } of entries) {
          const name = optionLabel(workspace);
          titleCounts.set(name, (titleCounts.get(name) || 0) + 1);
        }
      }
      const renderLabel = (ws, trigger = false) => h("span", { className: "sm-targetDropdownLabel" },
        h("span", null, ws ? (trigger ? fullLabel(ws) : optionLabel(ws)) : placeholder),
        ws?.path && titleCounts.get(optionLabel(ws)) > 1
          ? h("span", { className: "sm-targetDropdownPath" }, ws.path,
            options.some(other => other.id !== ws.id && other.path === ws.path && optionLabel(other) === optionLabel(ws)) ? " · " + ws.id : "") : null
      );
      const rows = [];
      const appendRows = (siblings, level) => {
        siblings.forEach((entry, index) => {
          rows.push({ entry, level, position: index + 1, size: siblings.length });
          if (expandedIds.has(entry.workspace.id)) appendRows(entry.children, level + 1);
        });
      };
      if (listOpen) appendRows(roots, 1);
      const activeIndex = Math.max(rows.findIndex(row => row.entry.workspace.id === activeId), 0);
      const active = rows[activeIndex]?.entry;
      const itemId = entry => id + "-" + entry.index;
      const activeItemId = active && itemId(active);
      useEffect(() => {
        if (listOpen) listRef.current?.focus({ preventScroll: true });
      }, [listOpen]);
      useEffect(() => {
        if (activeItemId) listRef.current?.querySelector("#" + activeItemId)?.scrollIntoView?.({ block: "nearest" });
      }, [activeItemId]);
      useEffect(() => {
        if (disabled || entries.length === 0) setExpanded(false);
      }, [disabled, entries.length]);

      const openList = () => {
        if (disabled || !roots.length) return;
        const initial = selected || entries.find(entry => entry.workspace.id === initialActiveId) || roots[0];
        const ancestors = new Set();
        for (let parent = initial.parent; parent; parent = parent.parent) ancestors.add(parent.workspace.id);
        setExpandedIds(ancestors);
        setActiveId(initial.workspace.id);
        setExpanded(true);
      };
      const closeList = () => {
        setExpanded(false);
        triggerRef.current?.focus({ preventScroll: true });
      };
      const choose = (entry) => {
        onChange(entry.workspace.id);
        closeList();
      };
      const toggleBranch = (entry) => {
        const workspaceId = entry.workspace.id;
        setExpandedIds(previous => {
          const next = new Set(previous);
          if (next.has(workspaceId)) next.delete(workspaceId);
          else next.add(workspaceId);
          return next;
        });
        setActiveId(workspaceId);
      };
      const onOptionsKeyDown = (e) => {
        if (e.isComposing || !active) return;
        let next;
        switch (e.key) {
          case "ArrowDown": next = rows[Math.min(activeIndex + 1, rows.length - 1)].entry; break;
          case "ArrowUp": next = rows[Math.max(activeIndex - 1, 0)].entry; break;
          case "Home": next = rows[0].entry; break;
          case "End": next = rows[rows.length - 1].entry; break;
          case "ArrowRight":
            if (!hierarchical) return;
            if (active.children.length) {
              if (expandedIds.has(active.workspace.id)) next = active.children[0];
              else toggleBranch(active);
            }
            break;
          case "ArrowLeft":
            if (!hierarchical) return;
            if (expandedIds.has(active.workspace.id)) toggleBranch(active);
            else next = active.parent;
            break;
          case " ":
          case "Enter": choose(active); break;
          case "Escape": closeList(); break;
          default: return;
        }
        e.preventDefault();
        e.stopPropagation();
        if (next) setActiveId(next.workspace.id);
      };
      return h("div", {
        ref: fieldRef,
        className: "sm-targetDropdown",
        onBlur: (e) => {
          if (listOpen && !fieldRef.current?.contains(e.relatedTarget)) setExpanded(false);
        }
      },
        h("button", {
          ref: triggerRef,
          type: "button",
          className: "sm-targetDropdownTrigger",
          disabled: disabled || entries.length === 0,
          autoFocus,
          "aria-label": selected ? label + ": " + fullLabel(selected.workspace) : label,
          "aria-haspopup": popupRole,
          "aria-expanded": listOpen,
          "aria-controls": listOpen ? id : undefined,
          title: selected?.workspace.group ? fullLabel(selected.workspace) : selected?.workspace.path,
          onClick: () => { if (listOpen) closeList(); else openList(); },
          onKeyDown: (e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              if (!listOpen) openList();
            }
          }
        }, renderLabel(selected?.workspace, true), h("span", { "aria-hidden": "true" }, listOpen ? "▴" : "▾")),
        listOpen ? h("div", {
          ref: listRef,
          id,
          className: "sm-targetDropdownOptions",
          role: popupRole,
          tabIndex: -1,
          "aria-label": label,
          "aria-activedescendant": activeItemId,
          onKeyDown: onOptionsKeyDown,
          onMouseDown: (e) => { if (e.target.closest?.(".sm-targetDropdownItem")) e.preventDefault(); }
        }, rows.map(({ entry, level, position, size }, index) => {
          const ws = entry.workspace;
          const canExpand = entry.children.length > 0;
          const branchOpen = expandedIds.has(ws.id);
          const chosen = ws.id === value;
          const item = h("div", {
            key: ws.id,
            id: itemId(entry),
            className: "sm-targetDropdownItem" + (entry === active ? " sm-targetDropdownItemActive" : ""),
            role: hierarchical ? "treeitem" : "option",
            "aria-level": hierarchical ? level : undefined,
            "aria-posinset": hierarchical ? position : undefined,
            "aria-setsize": hierarchical ? size : undefined,
            "aria-selected": chosen,
            "aria-expanded": canExpand ? branchOpen : undefined,
            title: ws.group ? fullLabel(ws) : ws.path,
            "aria-label": ws.group ? fullLabel(ws) : undefined,
            style: hierarchical ? { paddingInlineStart: (6 + (level - 1) * 16) + "px" } : undefined,
            onClick: () => choose(entry)
          },
            hierarchical ? h("span", {
              className: "sm-moveTreeToggle",
              "aria-hidden": "true",
              onClick: canExpand ? (e) => { e.stopPropagation(); toggleBranch(entry); } : undefined
            }, canExpand ? (branchOpen ? "▾" : "▸") : "") : null,
            renderLabel(ws),
            chosen ? h("span", { "aria-hidden": "true" }, "✓") : null
          );
          const prev = rows[index - 1]?.entry.workspace;
          return ws.group && (prev?.group !== ws.group || prev?.groupKey !== ws.groupKey)
            ? h(React.Fragment, { key: ws.id }, h("div", { className: "sm-modelProvider", role: "presentation" }, ws.group), item)
            : item;
        })) : null
      );
    }

    function MoveDialog(props) {
      const t = typeof props.t === "function" ? props.t : (key) => key;
      const open = props.open === true;
      const onCancel = typeof props.onCancel === "function" ? props.onCancel : () => {};
      const onConfirm = typeof props.onConfirm === "function" ? props.onConfirm : () => {};
      const busy = props.busy === true;
      const dialogRef = useRef(null);
      const layerRef = useRef(null);
      const triggerRef = useRef(null);
      const title = props.title || t("confirm.move.title");
      const description = props.description || "";
      const currentWorkspaceId = props.currentWorkspaceId || "";
      const bulk = props.bulk === true;
      const confirmLabel = props.confirmLabel || t("confirm.move.confirm");
      const cancelLabel = props.cancelLabel || t("confirm.cancel");
      const error = props.error || "";
      // Claim a fresh z-index so this popup sits above any earlier popup.
      const [zIndex] = useState(() => open ? nextDialogZ() : 0);
      const workspaces = useMemo(() => {
        const rawList = Array.isArray(props.workspaces) ? props.workspaces : [];
        const list = rawList.filter(ws => ws && typeof ws.id === "string" && ws.id);
        if (currentWorkspaceId && !list.some(ws => ws.id === currentWorkspaceId)) {
          list.unshift({ id: currentWorkspaceId, title: currentWorkspaceId });
        }
        return list;
      }, [props.workspaces, currentWorkspaceId]);
      const [selectedWorkspaceId, setSelection] = useState("");
      const [byGroup, setByGroup] = useState(() => groupPreferences().grouped);
      const groups = props.groups;
      const grouped = byGroup && groups?.length > 0;
      const targets = useMemo(() => {
        if (!grouped) return workspaces;
        return workspaceSections(workspaces, groups, t("group.unassigned"), true).flatMap(section =>
          section.rows.map(ws => ({ ...ws, group: section.name, groupKey: section.group?.groupId || "" })));
      }, [workspaces, groups, grouped, t]);
      const hasWorkspaces = workspaces.length > 0;
      useEffect(() => { setSelection(""); }, [open, currentWorkspaceId]);
      useEffect(() => {
        if (open && hasWorkspaces && !busy) triggerRef.current?.focus({ preventScroll: true });
      }, [open, hasWorkspaces, busy]);
      const dropdown = useTargetDropdown({
        id: "sm-move-target-" + zIndex, label: t("confirm.move.select"), options: targets,
        value: selectedWorkspaceId, onChange: setSelection, initialActiveId: currentWorkspaceId,
        disabled: busy || !open, hierarchical: true, triggerRef
      });
      // Esc is handled at window level so it works from any focused control.
      const escStateRef = useRef({});
      escStateRef.current = { busy, onCancel };
      useEffect(() => {
        if (!open) return;
        const effectiveZ = zIndex || nextDialogZ();
        registerDialogZ(effectiveZ);
        const handler = (e) => {
          if (e.key !== "Escape") return;
          if (e.defaultPrevented) return;
          if (!isTopmostDialog(effectiveZ)) return;
          const s = escStateRef.current;
          if (s.busy) return;
          e.preventDefault();
          e.stopPropagation();
          s.onCancel();
          // See SessionManagerPanel for the rationale.
          const ae = document.activeElement;
          if (ae && typeof ae.blur === "function" && ae !== document.body) ae.blur();
        };
        window.addEventListener("keydown", handler);
        const mountTime = Date.now();
        const clickHandler = (e) => {
          if (Date.now() - mountTime < 50) return;
          if (e.defaultPrevented) return;
          if (escStateRef.current.busy) return;
          if (!isTopmostDialog(effectiveZ)) return;
          if (isClickInsideDialog(e, dialogRef, layerRef)) return;
          if (e && typeof e.preventDefault === "function") e.preventDefault();
          if (e && typeof e.stopPropagation === "function") e.stopPropagation();
          if (e && typeof e.stopImmediatePropagation === "function") e.stopImmediatePropagation();
          escStateRef.current.onCancel();
        };
        window.addEventListener("click", clickHandler, true);
        return () => {
          unregisterDialogZ(effectiveZ);
          window.removeEventListener("keydown", handler);
          window.removeEventListener("click", clickHandler, true);
        };
      }, [open, zIndex]);
      const floatingCoords = useFloatingPosition(props.anchor, open, { placement: "bottom-end", dialogWidth: 360, dialogHeight: 320 });
      if (!open) return null;

      const isSame = Boolean(selectedWorkspaceId && currentWorkspaceId && selectedWorkspaceId === currentWorkspaceId);
      const selected = workspaces.find(ws => ws.id === selectedWorkspaceId);
      const unavailable = selected && Array.isArray(selected.directories) && !selected.moveRevision;
      const isReady = !busy && !isSame && !!selected && !unavailable;
      const sources = selected?.moveRevision ? workspaces.filter(ws =>
        ws.id === currentWorkspaceId || ws.sessionIds?.some(id => props.sourceIds?.includes(id))) : [];
      const body = h("div", { className: "sm-nativeDialogBody" },
        description ? h("div", { className: bulk ? "sm-bulkDialogSummary" : "sm-nativeDialogDescription" }, description) : null,
        groups?.length ? groupViewToggle(t, grouped, setByGroup, true) : null,
        hasWorkspaces ? dropdown : h("div", { className: "sm-moveLabel", role: "status" }, t("confirm.move.empty")),
        isSame ? h("div", { className: "sm-migrateWarn" }, t("confirm.move.same")) : null,
        unavailable ? h("div", { className: "sm-error" }, t("move.envMissing")) : null,
        !isSame && selected?.moveRevision ? h("div", { className: "sm-moveDirectories" },
          sources.length ? h("strong", null, t("move.envSource")) : null,
          sources.map(ws => h("div", { key: ws.id }, [ws.title || ws.id, ...(ws.directories || [])].join(" · "))),
          directorySummary(t, selected)) : null,
        !isSame && selected?.moveRevision ? h("div", { className: "sm-migrateWarn" }, t("move.envWarning")) : null,
        error ? h("div", { className: "sm-error", role: "alert" }, String(error)) : null
      );
      // Single cancel button (footer) + ESC handler. No "x" close button so the
      // user only sees one cancel entry point.
      const topPx = floatingCoords ? floatingCoords.top : (props.anchor && typeof props.anchor.top === "number" ? props.anchor.top : null);
      const leftPx = floatingCoords ? floatingCoords.left : (props.anchor && typeof props.anchor.left === "number" ? props.anchor.left : null);
      const isCentered = Boolean(floatingCoords && floatingCoords.centered);
      const hasCoords = topPx !== null && leftPx !== null;

      const layerStyle = {
        zIndex: zIndex || undefined,
        ...(hasCoords
          ? {
              position: "fixed",
              top: topPx + "px",
              left: leftPx + "px",
              right: "auto",
              bottom: "auto",
              inset: `${topPx}px auto auto ${leftPx}px`,
              ...(isCentered ? { transform: "translate(-50%, -50%)" } : {})
            }
          : {})
      };
      const dialogClass = bulk ? "sm-bulkDialog" : "sm-confirmDialog";
      const titleId = "sm-move-dialog-title-" + zIndex;
      return renderInOverlay(
        h("div", {
          ref: layerRef,
          className: "sm-nativeDialogLayer " + dialogClass + (hasCoords ? " " + dialogClass + "-anchored" : ""),
          style: layerStyle,
          role: "presentation"
        },
          h("section", {
            ref: dialogRef,
            className: "sm-nativeDialog",
            style: { pointerEvents: "auto" },
            role: "dialog",
            "aria-modal": "true",
            "aria-labelledby": titleId
          },
            h("div", { className: "sm-nativeDialogHeader" },
              h("h2", { id: titleId, className: "sm-nativeDialogTitle" }, title)
            ),
            body,
            h("div", { className: "sm-nativeDialogFooter" },
              h("button", {
                type: "button",
                className: "sm-nativeDialogButton sm-nativeDialogCancel",
                disabled: busy,
                onClick: onCancel
              }, cancelLabel),
              h("button", {
                type: "button",
                className: "sm-nativeDialogButton sm-nativeDialogConfirm",
                disabled: !isReady,
                onClick: () => { if (isReady) onConfirm(selectedWorkspaceId, selected.moveRevision); }
              }, confirmLabel)
            )
          )
        )
      );
    }

    function usePresetPreparation(open, onError) {
      const [migrateFor, setMigrateFor] = useState(null);
      const [migrateLoadingId, setMigrateLoadingId] = useState(null);
      const migrateRequestRef = useRef(null);
      const errorRef = useRef(onError);
      errorRef.current = onError;
      const ownerRef = useRef(open);
      ownerRef.current = open;
      const close = () => {
        migrateRequestRef.current?.abort();
        migrateRequestRef.current = null;
        setMigrateLoadingId(null);
        setMigrateFor(null);
      };
      useEffect(() => {
        setMigrateFor(null);
        setMigrateLoadingId(null);
        return () => { migrateRequestRef.current?.abort(); migrateRequestRef.current = null; };
      }, [open]);
      const prepare = async session => {
        if (!open) return;
        const owner = open;
        const focusOrigin = typeof document !== "undefined" ? document.activeElement : null;
        migrateRequestRef.current?.abort();
        migrateRequestRef.current = null;
        setMigrateLoadingId(null);
        if (migrateFor?.id === session.id || migrateLoadingId === session.id) {
          setMigrateFor(null);
          return;
        }
        const controller = new AbortController();
        migrateRequestRef.current = controller;
        setMigrateFor(null);
        setMigrateLoadingId(session.id);
        errorRef.current(null);
        try {
          const data = await fetchApi("/preset-scan?sessionId=" + encodeURIComponent(session.id), { signal: controller.signal });
          if (controller.signal.aborted || migrateRequestRef.current !== controller || ownerRef.current !== owner) return;
          if (!data?.ok) throw new Error(data?.error || "scan failed");
          const result = data.result || {};
          const rows = Array.isArray(result.rows) ? result.rows : (Array.isArray(result.rows?.rows) ? result.rows.rows : []);
          const availablePresets = Array.isArray(result.availablePresets) ? result.availablePresets : (Array.isArray(result.rows?.availablePresets) ? result.rows.availablePresets : []);
          setMigrateFor({ ...session, focusOrigin, presetScan: { ok: true, row: rows.find(row => row?.sessionId === session.id) || null, availablePresets } });
        } catch (error) {
          if (!controller.signal.aborted && migrateRequestRef.current === controller && ownerRef.current === owner) errorRef.current(error instanceof Error ? error.message : String(error));
        } finally {
          if (migrateRequestRef.current === controller) {
            migrateRequestRef.current = null;
            setMigrateLoadingId(null);
          }
        }
      };
      return { session: migrateFor, setSession: setMigrateFor, loadingId: migrateLoadingId, prepare, close };
    }
    function MigratePresetDialog(props) {
      const t = typeof props.t === "function" ? props.t : (key) => key;
      const open = props.open === true;
      const onCancel = typeof props.onCancel === "function" ? props.onCancel : () => {};
      const onRun = typeof props.onRun === "function" ? props.onRun : () => {};
      const busy = props.busy === true;
      const dialogRef = useRef(null);
      const layerRef = useRef(null);
      const description = props.description || "";
      const fallbackPreset = props.currentPreset || "";
      const triggerRef = useRef(null);
      const initialFocusRef = useRef(props.focusOrigin ?? (typeof document !== "undefined" ? document.activeElement : null));
      const scan = props.scan;
      const [selectedTarget, setTarget] = useState("");
      useEffect(() => { setTarget(""); }, [open, props.sessionId]);
      // Claim a fresh z-index so this popup sits above any earlier popup.
      const [zIndex] = useState(() => open ? nextDialogZ() : 0);
      const floatingCoords = useFloatingPosition(props.anchor, open, { placement: "bottom-end", dialogWidth: 360, dialogHeight: 320 });
      useEffect(() => {
        if (!open || !scan?.ok || !triggerRef.current || triggerRef.current.disabled) return;
        const active = document.activeElement;
        if (active !== initialFocusRef.current && active !== document.body && active !== triggerRef.current) return;
        triggerRef.current.focus?.({ preventScroll: true });
      }, [open, scan]);
      // Esc handled at window level (issue #7). MigratePresetDialog is
      // a sibling of the panel layer in the panel's render tree, so
      // the layer-bound onKeyDown (which the dialog relied on for
      // Esc) was dead code -- focus never reached the dialog's own
      // subtree because the row Migrate button stayed focused.
      const escStateRef = useRef({});
      escStateRef.current = { busy, onCancel };
      useEffect(() => {
        if (!open) return;
        const effectiveZ = zIndex || nextDialogZ();
        registerDialogZ(effectiveZ);
        const handler = (e) => {
          if (e.key !== "Escape") return;
          if (e.defaultPrevented) return;
          if (!isTopmostDialog(effectiveZ)) return;
          const s = escStateRef.current;
          if (s.busy) return;
          e.preventDefault();
          e.stopPropagation();
          s.onCancel();
          // See SessionManagerPanel for the rationale.
          const ae = document.activeElement;
          if (ae && typeof ae.blur === "function" && ae !== document.body) ae.blur();
        };
        window.addEventListener("keydown", handler);
        const mountTime = Date.now();
        const clickHandler = (e) => {
          if (Date.now() - mountTime < 50) return;
          if (e.defaultPrevented) return;
          if (escStateRef.current.busy) return;
          if (!isTopmostDialog(effectiveZ)) return;
          if (isClickInsideDialog(e, dialogRef, layerRef)) return;
          if (e && typeof e.preventDefault === "function") e.preventDefault();
          if (e && typeof e.stopPropagation === "function") e.stopPropagation();
          if (e && typeof e.stopImmediatePropagation === "function") e.stopImmediatePropagation();
          escStateRef.current.onCancel();
        };
        window.addEventListener("click", clickHandler, true);
        return () => {
          unregisterDialogZ(effectiveZ);
          window.removeEventListener("keydown", handler);
          window.removeEventListener("click", clickHandler, true);
        };
      }, [open, zIndex]);
      const currentPreset = (scan && scan.ok && scan.row && (scan.row.finalPreset || scan.row.headerPreset)) || fallbackPreset || "—";
      const presets = scan && scan.ok
        ? Array.from(new Set((scan.availablePresets || []).filter((preset) => typeof preset === "string" && preset.length > 0))).sort()
        : [];
      const allPresets = Array.from(new Set([
        ...(currentPreset && currentPreset !== "—" ? [currentPreset] : []),
        ...presets
      ])).sort();
      const isSame = Boolean(selectedTarget && currentPreset && selectedTarget === currentPreset && currentPreset !== "—");
      const presetsReady = Boolean(scan?.ok && allPresets.length > 0);
      const ready = Boolean(presetsReady && !busy && !props.blocked && selectedTarget && !isSame && allPresets.includes(selectedTarget));
      const targetDropdown = useTargetDropdown({
        id: "sm-preset-target-" + zIndex, label: t("migrate.target"),
        options: presetsReady ? allPresets.map(preset => ({ id: preset, title: preset })) : [],
        value: selectedTarget, onChange: setTarget, initialActiveId: currentPreset,
        disabled: busy || !open || !presetsReady || props.blocked === true,
        triggerRef, placeholder: presetsReady ? t("migrate.target") : t("migrate.noPresets")
      });
      if (!open) return null;
      const body = h("div", { className: "sm-nativeDialogBody" },
        description ? h("div", { className: "sm-nativeDialogDescription" }, description) : null,
        targetDropdown,
        h("div", { className: "sm-migrateHint" }, t("migrate.hint")),
        scan && !scan.ok ? h("div", { className: "sm-error", role: "alert" }, scan.error || "scan failed") : null,
        props.blocked ? h("div", { className: "sm-error", role: "status" }, t("migrate.running")) : null
      );
      const topPx = floatingCoords ? floatingCoords.top : (props.anchor && typeof props.anchor.top === "number" ? props.anchor.top : null);
      const leftPx = floatingCoords ? floatingCoords.left : (props.anchor && typeof props.anchor.left === "number" ? props.anchor.left : null);
      const isCentered = Boolean(floatingCoords && floatingCoords.centered);
      const hasCoords = topPx !== null && leftPx !== null;
      const layerStyle = {
        zIndex: zIndex || undefined,
        ...(hasCoords
          ? {
              position: "fixed",
              top: topPx + "px",
              left: leftPx + "px",
              right: "auto",
              bottom: "auto",
              inset: `${topPx}px auto auto ${leftPx}px`,
              ...(isCentered ? { transform: "translate(-50%, -50%)" } : {})
            }
          : {})
      };
      return renderInOverlay(
        h("div", {
          ref: layerRef,
          className: "sm-nativeDialogLayer sm-confirmDialog" + (hasCoords ? " sm-confirmDialog-anchored" : ""),
          role: "presentation",
          style: layerStyle
        },
          h("section", {
            ref: dialogRef,
            className: "sm-nativeDialog",
            style: { pointerEvents: "auto" },
            role: "dialog",
            "aria-modal": "true",
            "aria-labelledby": "sm-migrate-dialog-title"
          },
          h("div", { className: "sm-nativeDialogHeader" },
            h("h2", { id: "sm-migrate-dialog-title", className: "sm-nativeDialogTitle" }, t("migrate.title"))
          ),
          body,
          h("div", { className: "sm-nativeDialogFooter" },
            h("button", {
              type: "button",
              className: "sm-nativeDialogButton sm-nativeDialogCancel",
              disabled: busy,
              onClick: onCancel
            }, t("confirm.cancel")),
            h("button", {
              type: "button",
              className: "sm-nativeDialogButton sm-nativeDialogConfirm",
              disabled: busy || !ready,
              onClick: () => { if (ready) onRun(selectedTarget); }
            }, busy ? t("busy.processing") : t("migrate.confirm"))
          )
        )
      ));
    }

    const CURRENT_VERSION = "0.8.7";

    function compareSemver(v1, v2) {
      if (typeof v1 !== "string" || typeof v2 !== "string") return 0;
      const parse = (v) => {
        // Strip build metadata (+...)
        const noBuild = v.trim().replace(/^[vV]/, "").split("+")[0];
        const hyphenIdx = noBuild.indexOf("-");
        const core = hyphenIdx === -1 ? noBuild : noBuild.slice(0, hyphenIdx);
        const prerelease = hyphenIdx === -1 ? undefined : noBuild.slice(hyphenIdx + 1);
        const parts = (core || "").split(".").map(n => parseInt(n, 10) || 0);
        while (parts.length < 3) parts.push(0);
        return { parts, prerelease: prerelease !== undefined ? prerelease.trim() : undefined };
      };
      const p1 = parse(v1);
      const p2 = parse(v2);
      for (let i = 0; i < 3; i++) {
        if (p1.parts[i] > p2.parts[i]) return 1;
        if (p1.parts[i] < p2.parts[i]) return -1;
      }
      // When major, minor, patch match: version without prerelease is higher
      if (p1.prerelease && !p2.prerelease) return -1;
      if (!p1.prerelease && p2.prerelease) return 1;
      if (p1.prerelease && p2.prerelease) {
        if (p1.prerelease === p2.prerelease) return 0;
        const id1 = p1.prerelease.split(".");
        const id2 = p2.prerelease.split(".");
        const maxLen = Math.max(id1.length, id2.length);
        for (let i = 0; i < maxLen; i++) {
          if (i >= id1.length) return -1;
          if (i >= id2.length) return 1;
          const part1 = id1[i];
          const part2 = id2[i];
          if (part1 === part2) continue;
          const num1 = /^\d+$/.test(part1) ? parseInt(part1, 10) : null;
          const num2 = /^\d+$/.test(part2) ? parseInt(part2, 10) : null;
          if (num1 !== null && num2 !== null) {
            if (num1 > num2) return 1;
            if (num1 < num2) return -1;
          } else if (num1 !== null && num2 === null) {
            return -1;
          } else if (num1 === null && num2 !== null) {
            return 1;
          } else {
            if (part1 > part2) return 1;
            if (part1 < part2) return -1;
          }
        }
      }
      return 0;
    }

    const isUpdateVersion = value => typeof value === "string" && value.length <= 256
      && /^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/.test(value);

    // A successful install verifies the files. Even "applied" can leave the
    // previous module in memory, so only live status can confirm activation.
    function updateActivation(report, previous, target, hint) {
      const running = isUpdateVersion(report?.runningVersion) ? report.runningVersion
        : isUpdateVersion(report?.currentVersion) ? report.currentVersion : null;
      const installed = isUpdateVersion(report?.installedVersion) ? report.installedVersion : null;
      const runningVersion = running || previous;
      let application = "restart-required";
      if (running && installed) {
        if (running === installed) application = "applied";
      } else if ((report?.application || hint) === "refresh-required") {
        // Older hosts can provide only a client refresh instruction.
        application = "refresh-required";
      }
      return { runningVersion, currentVersion: runningVersion, installedVersion: installed || target, application };
    }

    function updateDoneMessage(t, state) {
      const from = state.currentVersion || state.runningVersion || CURRENT_VERSION;
      const to = state.installedVersion || state.latestVersion || from;
      if (state.application === "applied" && from === to) return t("update.done.applied");
      return t(state.application === "refresh-required" ? "update.done.refresh" : "update.done.restart", { from, to });
    }

    // Stop waiting even when a WebView transport ignores AbortSignal while
    // reading the response body. The registry request is always made by Host.
    async function fetchUpdateInfo(path, timeoutMs, { controller = new AbortController(), body } = {}) {
      const { signal } = controller;
      let onAbort;
      const aborted = new Promise((_, reject) => {
        onAbort = () => reject(signal.reason || new Error("检查更新超时"));
        signal.addEventListener("abort", onAbort, { once: true });
      });
      const timer = setTimeout(() => controller.abort(new Error("检查更新超时")), timeoutMs);
      try {
        const request = body ? callApi(path, body, { signal }) : fetchApi(path, { signal, cache: "no-store" });
        return await Promise.race([request, aborted]);
      } finally {
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
      }
    }

    const updateStore = {
      state: {
        status: "idle",
        currentVersion: CURRENT_VERSION,
        runningVersion: CURRENT_VERSION,
        installedVersion: null,
        latestVersion: null,
        error: null,
        application: null,
        dialogOpen: false,
        settingsDialogOpen: false,
        checkedAt: null,
        lastAttemptAt: null,
        source: null,
        notes: null,
        channelSwitch: null,
        rollbackInfo: null,
        taskId: null,
      },
      CHECK_INTERVAL_MS: 24 * 60 * 60 * 1000,
      RETRY_COOLDOWN_MS: 30 * 60 * 1000,
      CHECK_CACHE_KEY: "dsh-session-manager-update-cache-v1",
      scheduledCheck: null,
      activeCheck: null,
      lastFailedAt: null,
      listeners: new Set(),
      _statusPromise: null,
      getSnapshot() { return this.state; },
      subscribe(cb) {
        this.listeners.add(cb);
        return () => this.listeners.delete(cb);
      },
      _notify() {
        this.state = { ...this.state };
        for (const fn of [...this.listeners]) fn();
      },
      openDialog() {
        this.state.dialogOpen = true;
        this._notify();
      },
      openSettingsDialog() {
        this.state.settingsDialogOpen = true;
        this._notify();
      },
      closeSettingsDialog() {
        this.state.settingsDialogOpen = false;
        this._notify();
      },
      closeDialog() {
        try {
          if (typeof localStorage !== "undefined") {
            const currentTaskId = this.state.taskId || this.state.rollbackInfo?.taskId;
            if (currentTaskId && this.state.status !== "updating") {
              localStorage.setItem("dsh-sm-ack-task", currentTaskId);
            }
          }
        } catch (_) {}
        this.state.dialogOpen = false;
        if (this.state.status !== "updating") {
          this.state.status = "idle";
        }
        this._notify();
      },
      async checkRecentStatus() {
        if (this._statusPromise) return this._statusPromise;
        if (this.state.status === "updating") return;
        this._statusPromise = (async () => {
          try {
            const taskAtStart = this.state.taskId;
            const statusData = await fetchUpdateInfo("/update/status", 8000);
            if (this.state.status === "updating" || this.state.taskId !== taskAtStart) return;
            if (statusData && statusData.ok && statusData.result) {
              const r = statusData.result;
              const ackTaskId = (typeof localStorage !== "undefined") ? localStorage.getItem("dsh-sm-ack-task") : null;
              const acknowledged = r.taskId && r.taskId === ackTaskId;
              if (acknowledged && r.status !== "completed") return;
              const activation = updateActivation(r, this.state.runningVersion || CURRENT_VERSION,
                r.status === "completed" ? r.targetVersion : null);
              const runningV = activation.runningVersion;
              const installedV = activation.installedVersion || runningV;
              const changed = runningV !== this.state.runningVersion ||
                (activation.installedVersion && installedV !== this.state.installedVersion);
              if (r.taskId && this.state.taskId === r.taskId && !changed &&
                (acknowledged || this.state.status === "done" || this.state.status === "error")) return;
              if (["completed", "rolled-back", "recovery-required"].includes(r.status)
                || (r.status === "failed" && r.rolledBack) || compareSemver(installedV, runningV) > 0) {
                this.cancelScheduledCheck();
                this.cancelCheck();
                this.saveCheck(this.getRegistryUrl(), null);
              }
              this.state.runningVersion = runningV;
              this.state.currentVersion = runningV;
              if (activation.installedVersion) this.state.installedVersion = installedV;

              if (r.status === "rolled-back" || (r.status === "failed" && r.rolledBack)) {
                this.state.status = "error";
                this.state.taskId = r.taskId;
                this.state.rollbackInfo = {
                  rolledBack: true,
                  currentVersion: r.currentVersion || runningV,
                  reason: r.error || "未知原因",
                  taskId: r.taskId
                };
                this.state.error = (r.error || "升级未成功") + "（已安全回滚至旧版本 v" + (r.currentVersion || runningV) + "）";
                this.state.dialogOpen = true;
                this._notify();
              } else if (r.status === "completed") {
                this.state.taskId = r.taskId;
                this.state.latestVersion = installedV;
                this.state.application = activation.application;

                // The task can outlive the process it updated. Acknowledge
                // already active builds without reopening the success dialog.
                if (compareSemver(runningV, installedV) >= 0) {
                  try {
                    if (typeof localStorage !== "undefined" && r.taskId) {
                      localStorage.setItem("dsh-sm-ack-task", r.taskId);
                    }
                  } catch (_) {}
                  this._notify();
                  return;
                }

                if (!acknowledged) {
                  this.state.status = "done";
                  this.state.dialogOpen = true;
                }
                this._notify();
              } else if (r.status === "recovery-required") {
                this.state.status = "error";
                this.state.taskId = r.taskId;
                this.state.error = "更新失败且自动恢复旧版本失败: " + (r.rollbackError || r.error) + "。请手动重新安装插件。";
                this.state.dialogOpen = true;
                this._notify();
              } else if (changed) {
                this._notify();
              }
            }
          } catch (_) {}
          finally {
            this._statusPromise = null;
          }
        })();
        return this._statusPromise;
      },
      getAutoCheck() {
        try {
          if (typeof localStorage !== "undefined") {
            return localStorage.getItem("dsh-session-manager-auto-check") !== "false";
          }
        } catch (_) {}
        return true;
      },
      setAutoCheck(enabled) {
        try {
          if (typeof localStorage !== "undefined") {
            localStorage.setItem("dsh-session-manager-auto-check", enabled ? "true" : "false");
          }
        } catch (_) {}
        if (enabled) this.scheduleAutoCheck();
        else {
          this.cancelScheduledCheck();
          if (this.activeCheck && !this.activeCheck.manual) this.cancelCheck();
        }
        this._notify();
      },
      cancelScheduledCheck() {
        const task = this.scheduledCheck;
        this.scheduledCheck = null;
        if (!task) return;
        clearTimeout(task.timer);
        if (task.idle != null) window.cancelIdleCallback?.(task.idle);
      },
      scheduleAutoCheck() {
        if (this.scheduledCheck || !this.shouldAutoCheck()) return;
        const task = this.scheduledCheck = {};
        const run = () => {
          if (this.scheduledCheck !== task) return;
          this.scheduledCheck = null;
          this.maybeAutoCheck().catch(() => {});
        };
        task.timer = setTimeout(() => {
          if (this.scheduledCheck !== task) return;
          if (typeof window.requestIdleCallback === "function") {
            task.idle = window.requestIdleCallback(run, { timeout: 3500 });
          } else {
            task.timer = setTimeout(run, 3500);
          }
        }, 1500);
      },
      cancelCheck() {
        const check = this.activeCheck;
        this.activeCheck = null;
        check?.controller?.abort();
        if (this.state.status === "checking") this.state.status = "idle";
      },
      saveCheck(registry, result) {
        // Only keep the result for the selected built-in source. Do not persist
        // custom URLs or use cached values as installation authorization.
        try {
          if (!Object.values(this.REGISTRY_OPTIONS).includes(registry) || !result) {
            localStorage.removeItem(this.CHECK_CACHE_KEY);
            return;
          }
          localStorage.setItem(this.CHECK_CACHE_KEY, JSON.stringify({
            registry, clientVersion: CURRENT_VERSION,
            installedVersion: this.state.installedVersion || this.state.currentVersion,
            ...result
          }));
        } catch (_) {}
      },
      restoreCheck(now) {
        let saved;
        try { saved = JSON.parse(localStorage.getItem(this.CHECK_CACHE_KEY)); } catch (_) { return; }
        if (!saved || saved.clientVersion !== CURRENT_VERSION || saved.registry !== this.getRegistryUrl()
          || !Object.values(this.REGISTRY_OPTIONS).includes(saved.registry)
          || saved.installedVersion !== (this.state.installedVersion || this.state.currentVersion)) return;
        const fresh = (at, ttl) => Number.isSafeInteger(at) && at > 0 && at <= now && now - at < ttl;
        if (fresh(saved.failedAt, this.RETRY_COOLDOWN_MS)) {
          this.lastFailedAt = saved.failedAt;
        } else if (fresh(saved.checkedAt, this.CHECK_INTERVAL_MS) && isUpdateVersion(saved.latestVersion)) {
          this.state.checkedAt = saved.checkedAt;
          this.state.latestVersion = saved.latestVersion;
          this.state.source = "npm";
          this.state.status = compareSemver(saved.latestVersion, saved.installedVersion) > 0 ? "available" : "idle";
          this._notify();
        }
      },
      shouldAutoCheck(now = Date.now()) {
        if (!this.getAutoCheck()) return false;
        if (this.state.status === "checking" || this.state.status === "updating") return false;
        if (this.state.status === "available" && !this.state.checkedAt) return false;
        if (this.state.status === "done" || this.state.rollbackInfo || this.state.dialogOpen) return false;
        if (this.state.installedVersion && compareSemver(this.state.installedVersion, this.state.currentVersion) > 0) {
          return false;
        }
        if (this.lastFailedAt && now >= this.lastFailedAt && (now - this.lastFailedAt < this.RETRY_COOLDOWN_MS)) {
          return false;
        }
        if (this.state.checkedAt && now >= this.state.checkedAt && (now - this.state.checkedAt < this.CHECK_INTERVAL_MS)) {
          return false;
        }
        return true;
      },
      async maybeAutoCheck(options = {}) {
        const now = typeof options.now === "number" ? options.now : Date.now();
        if (this.shouldAutoCheck(now)) this.restoreCheck(now);
        if (!this.shouldAutoCheck(now)) return this.state;
        return this.checkForUpdate({
          silent: true,
          openOnFound: false,
          openDialog: false,
          ...options,
          manual: false
        });
      },
      // Dialog opacity preference (Issue #23). Reuses the same localStorage
      // backed preference store as autoCheck / registry instead of adding a
      // second storage mechanism.
      DIALOG_OPACITY: SM_DIALOG_OPACITY,
      DIALOG_OPACITY_KEY: SM_DIALOG_OPACITY_KEY,
      getDialogOpacity() {
        return smReadDialogOpacity();
      },
      setDialogOpacity(value) {
        const next = applyDialogOpacity(value);
        try {
          if (typeof localStorage !== "undefined") {
            localStorage.setItem(SM_DIALOG_OPACITY_KEY, String(next));
          }
        } catch (_) {}
        this._notify();
        return next;
      },
      resetDialogOpacity() {
        return this.setDialogOpacity(SM_DIALOG_OPACITY.default);
      },
      FOOTER_ICON_ONLY_KEY: SM_FOOTER_ICON_ONLY_KEY,
      sidebarOptions: {
        archiveShortcut: "dsh-session-manager-archive-shortcut",
        sidebarMarks: "dsh-session-manager-sidebar-marks"
      },
      sidebarValues: {},
      getSidebarOption(key) {
        if (!Object.hasOwn(this.sidebarValues, key)) {
          try { this.sidebarValues[key] = localStorage.getItem(this.sidebarOptions[key]) !== "0"; }
          catch (_) { this.sidebarValues[key] = true; }
        }
        return this.sidebarValues[key];
      },
      setSidebarOption(key, value) {
        this.sidebarValues[key] = Boolean(value);
        try { localStorage.setItem(this.sidebarOptions[key], value ? "1" : "0"); } catch (_) {}
        this._notify();
      },
      getFooterIconOnly() {
        return smReadFooterIconOnly();
      },
      setFooterIconOnly(value) {
        const next = Boolean(value);
        try {
          if (typeof localStorage !== "undefined") {
            localStorage.setItem(SM_FOOTER_ICON_ONLY_KEY, next ? "1" : "0");
          }
        } catch (_) {}
        this._notify();
        return next;
      },
      REGISTRY_OPTIONS: {
        "registry.npmjs.org": "https://registry.npmjs.org",
        "registry.npmmirror.com": "https://registry.npmmirror.com",
        "127.0.0.1:4873": "http://127.0.0.1:4873",
      },
      DEFAULT_REGISTRY: "registry.npmjs.org",
      getRegistry() {
        try {
          if (typeof localStorage !== "undefined") {
            const v = localStorage.getItem("dsh-session-manager-registry");
            if (v && (this.REGISTRY_OPTIONS[v] || /^https?:\/\//i.test(v))) return v;
          }
        } catch (_) {}
        return this.DEFAULT_REGISTRY;
      },
      setRegistry(key) {
        const previous = this.getRegistryUrl();
        try {
          if (typeof localStorage !== "undefined") {
            if (this.REGISTRY_OPTIONS[key] || (key && /^https?:\/\//i.test(key))) {
              localStorage.setItem("dsh-session-manager-registry", key);
            } else {
              localStorage.setItem("dsh-session-manager-registry", this.DEFAULT_REGISTRY);
            }
          }
        } catch (_) {}
        if (previous !== this.getRegistryUrl()) this.resetCheckSource();
        this._notify();
      },
      resetCheckSource() {
        this.cancelScheduledCheck();
        this.cancelCheck();
        this.lastFailedAt = null;
        Object.assign(this.state, { latestVersion: null, source: null, checkedAt: null, notes: null });
        if (this.state.status === "available" || (this.state.status === "error" && !this.state.taskId)) {
          this.state.status = "idle";
          this.state.error = null;
        }
        this.scheduleAutoCheck();
      },
      getRegistryUrl() {
        const reg = this.getRegistry();
        if (/^https?:\/\//i.test(reg)) return reg;
        return this.REGISTRY_OPTIONS[reg] || this.REGISTRY_OPTIONS[this.DEFAULT_REGISTRY];
      },
      async checkForUpdate(options = {}) {
        const { silent = false, openOnFound = true, manual = false } = options;
        const shouldOpenDialog = options.openDialog ?? (manual && !silent && options.openOnFound !== false);
        if (this.activeCheck) {
          if (manual) this.activeCheck.manual = true;
          if (shouldOpenDialog) this.openDialog();
          return this.state;
        }
        if (this.state.status === "checking" || this.state.status === "updating") return this.state;

        this.cancelScheduledCheck();
        const registryUrl = this.getRegistryUrl();
        const abortController = new AbortController();
        const check = this.activeCheck = { manual, controller: abortController };
        this.state.status = "checking";
        this.state.error = null;
        this.state.notes = null;
        if (shouldOpenDialog) {
          this.state.dialogOpen = true;
        }
        this._notify();

        const timeoutMs = options.timeoutMs ?? (manual ? 10000 : 4000);

        try {
          let res = null;
          if (typeof window !== "undefined" && window.__DSH_SM_TEST_UPDATE__) {
            const testOverride = window.__DSH_SM_TEST_UPDATE__;
            if (testOverride.error) {
              throw new Error(testOverride.error);
            }
            const cur = testOverride.currentVersion || this.state.currentVersion;
            const lat = testOverride.latestVersion || "9.9.9";
            const src = testOverride.source || "npm";
            const hasUpdate = typeof testOverride.hasUpdate === "boolean"
              ? testOverride.hasUpdate
              : (src === "npm" && compareSemver(lat, cur) > 0);
            res = { ok: true, result: { currentVersion: cur, latestVersion: lat, hasUpdate, source: src } };
          } else {
            const registryParam = encodeURIComponent(registryUrl);
            const query = "/update/check?registry=" + registryParam + (manual ? "" : "&auto=1");
            res = await fetchUpdateInfo(query, timeoutMs, { controller: abortController });
          }
          if (this.activeCheck !== check || registryUrl !== this.getRegistryUrl()) return this.state;
          if (abortController?.signal.aborted) throw abortController.signal.reason;
          if (!res || !res.ok) {
            throw new Error(res?.error || "检查更新失败");
          }

          const result = res.result || {};
          const runningVersion = result.runningVersion || result.currentVersion || this.state.runningVersion || CURRENT_VERSION;
          const installedVersion = result.installedVersion || (this.state.installedVersion && compareSemver(this.state.installedVersion, runningVersion) > 0 ? this.state.installedVersion : runningVersion);
          const latestVersion = result.latestVersion || installedVersion;
          const source = result.source || "npm";
          const hasUpdate = typeof result.hasUpdate === "boolean" ? result.hasUpdate : compareSemver(latestVersion, installedVersion) > 0;

          this.state.runningVersion = runningVersion;
          this.state.currentVersion = runningVersion;
          this.state.installedVersion = installedVersion;
          this.state.latestVersion = latestVersion;
          this.state.source = source;
          this.state.channelSwitch = result.channelSwitch || null;
          const now = Date.now();
          this.state.checkedAt = Number.isSafeInteger(result.checkedAt) && result.checkedAt <= now ? result.checkedAt : now;
          this.state.lastAttemptAt = now;
          this.lastFailedAt = null;
          this.saveCheck(registryUrl, source === "npm" ? { checkedAt: this.state.checkedAt, latestVersion } : null);

          if (source === "linked") {
            this.state.notes = "update.source.linked";
            this.state.status = "idle";
          } else if (source === "github" && !hasUpdate) {
            this.state.notes = "update.source.github";
            this.state.status = "idle";
          } else if (source === "installation") {
            this.state.notes = "update.source.installation";
            this.state.status = "idle";
          } else if (source === "unknown") {
            this.state.notes = "update.source.unknown";
            this.state.status = "idle";
          } else if (compareSemver(installedVersion, runningVersion) > 0) {
            this.state.status = "done";
            this.state.application = "restart-required";
            this.state.notes = null;
            if (shouldOpenDialog) {
              this.state.dialogOpen = true;
            }
          } else if (hasUpdate) {
            this.state.status = "available";
            this.state.notes = null;
            if (openOnFound && !silent) {
              this.state.dialogOpen = true;
            }
          } else {
            this.state.status = "idle";
            this.state.notes = null;
            if (shouldOpenDialog) {
              this.state.dialogOpen = true;
            }
          }
          this._notify();
          return this.state;
        } catch (err) {
          if (this.activeCheck !== check || registryUrl !== this.getRegistryUrl()) return this.state;
          const now = Date.now();
          const quiet = silent && !check.manual;
          this.state.status = quiet ? "idle" : "error";
          this.state.error = quiet ? null : (abortController?.signal?.aborted ? "检查更新超时" : (err.message || "检查更新失败"));
          this.state.checkedAt = null;
          this.state.latestVersion = null;
          this.state.lastAttemptAt = now;
          this.lastFailedAt = now;
          this.saveCheck(registryUrl, { failedAt: now });
          if (shouldOpenDialog) {
            this.state.dialogOpen = true;
          }
          this._notify();
          return this.state;
        } finally {
          if (this.activeCheck === check) {
            this.activeCheck = null;
            if (registryUrl !== this.getRegistryUrl()) {
              this.resetCheckSource();
              this._notify();
            }
          }
        }
      },
      async startUpdate(options = {}) {
        const { openDialog = true } = options;
        if (this.state.status === "updating") return this.state;
        this.cancelScheduledCheck();
        this.cancelCheck();
        this.state.status = "updating";
        this.state.error = null;
        this.state.application = null;
        if (openDialog) {
          this.state.dialogOpen = true;
        }
        this._notify();

        const targetVersion = this.state.latestVersion || "latest";
        const spec = "dsh-session-manager@" + targetVersion;
        const registryUrl = this.getRegistryUrl();
        const clientTaskId = "update-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8);
        let activeTaskId = clientTaskId;
        this.state.taskId = activeTaskId;

        try {
          let outcome = null, report = null;
          if (typeof window !== "undefined" && window.__DSH_SM_TEST_UPDATE__) {
            const testOverride = window.__DSH_SM_TEST_UPDATE__;
            if (testOverride.error) {
              throw new Error(testOverride.error);
            }
            if (typeof testOverride.installBundle === "function") {
              outcome = await testOverride.installBundle(spec);
            } else {
              await new Promise(r => setTimeout(r, 100));
              outcome = { application: testOverride.application || "restart-required" };
            }
          } else {
            let res = null;
            let shouldPoll = false;
            try {
              res = await fetchUpdateInfo("/update/install", 90000, {
                body: { version: targetVersion, registry: registryUrl, taskId: clientTaskId }
              });
            } catch (_) {
              shouldPoll = true;
            }

            if (res && res.ok) {
              outcome = res.result;
              activeTaskId = outcome?.taskId || clientTaskId;
              this.state.taskId = activeTaskId;
            } else if (res && !res.ok) {
              if (res.code === "update-in-progress" && res.taskId) {
                // Another update task is already running: adopt its taskId and poll
                activeTaskId = res.taskId;
                this.state.taskId = activeTaskId;
                shouldPoll = true;
              } else {
                const errObj = new Error(res.error || "安装更新失败");
                if (res.rolledBack) {
                  errObj.rolledBack = true;
                  errObj.reason = res.error;
                  errObj.currentVersion = this.state.currentVersion;
                }
                throw errObj;
              }
            }

            // Read the same task once after a successful POST. Only a lost
            // response or an adopted task needs the longer polling loop.
            const limit = typeof window !== "undefined" && window.__DSH_SM_POLL_TIMEOUT_MS__;
            const maxPollMs = Number.isFinite(limit) ? Math.min(90000, limit) : 90000;
            const deadline = Date.now() + (shouldPoll ? maxPollMs : 8000);
            while (Date.now() < deadline) {
              if (shouldPoll) {
                await new Promise(resolve => setTimeout(resolve, Math.min(1500, deadline - Date.now())));
              }
              const remaining = deadline - Date.now();
              if (remaining <= 0) break;
              let statusData;
              try {
                statusData = await fetchUpdateInfo("/update/status?taskId=" + encodeURIComponent(activeTaskId), Math.min(8000, remaining));
              } catch (_) {
                if (!shouldPoll) break;
                continue;
              }
              const r = statusData?.ok && statusData.result;
              if (r && (r.status === "superseded" || (r.taskId && r.taskId !== activeTaskId))) {
                this.state.latestVersion = null;
                throw new Error("更新任务已被其他操作覆盖，请重新检查更新");
              }
              if (r?.status === "completed") {
                report = r;
                outcome ??= { spec, taskId: activeTaskId, version: r.targetVersion || r.installedVersion || targetVersion,
                  alreadyInstalled: !!r.alreadyInstalled };
                break;
              }
              if (r?.status === "rolled-back" || (r?.status === "failed" && r.rolledBack)) {
                const rollErr = new Error((r.error || "安装更新失败") + "（已自动恢复旧版本 v" + (r.currentVersion || "") + "）");
                rollErr.rolledBack = true;
                rollErr.currentVersion = r.currentVersion || this.state.currentVersion;
                rollErr.reason = r.error;
                throw rollErr;
              }
              if (r?.status === "recovery-required") {
                throw new Error("更新失败且自动恢复旧版本失败: " + (r.rollbackError || r.error || "未知原因") + "。请手动重新安装插件。");
              }
              if (r?.status === "failed") throw new Error(r.error || "安装更新失败");
              if (!shouldPoll) break;
            }
            if (!outcome) {
              this.state.latestVersion = null;
              throw new Error("更新结果尚未确认，请刷新页面或重启 DSH 查看状态");
            }
          }

          const expected = outcome?.version || targetVersion;
          const activation = updateActivation(report, this.state.runningVersion || CURRENT_VERSION, expected, outcome?.application);
          if (isUpdateVersion(expected) && (activation.installedVersion !== expected ||
              (report?.targetVersion && report.targetVersion !== expected))) {
            this.state.latestVersion = null;
            throw new Error("更新结果尚未确认，请刷新页面或重启 DSH 查看状态");
          }
          this.saveCheck(registryUrl, null);
          Object.assign(this.state, activation, { status: "done", taskId: activeTaskId, latestVersion: activation.installedVersion });
          this.state.rollbackInfo = null;
          this.state.error = null;
          if (openDialog || this.state.dialogOpen) {
            this.state.dialogOpen = true;
          }
          this._notify();
          return { ...outcome, application: activation.application };
        } catch (err) {
          this.state.status = "error";
          if (err.rolledBack) {
            this.state.rollbackInfo = {
              rolledBack: true,
              currentVersion: err.currentVersion || this.state.currentVersion,
              reason: err.reason || err.message,
              taskId: activeTaskId
            };
            this.state.error = err.message || ("安装更新失败（已自动恢复旧版本 v" + (err.currentVersion || this.state.currentVersion) + "）");
          } else {
            this.state.rollbackInfo = null;
            this.state.error = err.message || "更新安装失败";
          }
          if (openDialog || this.state.dialogOpen) {
            this.state.dialogOpen = true;
          }
          this._notify();
          return { ok: false, error: this.state.error, rolledBack: !!err.rolledBack };
        }
      }
    };

    const panelStore = {
      open: false,
      initialFilter: "all",
      archiveListeners: new Set(),
      openArchived() {
        if (!this.open) this.set(true, "archived");
        else for (const show of this.archiveListeners) show();
      },
      listeners: new Set(),
      getSnapshot() { return this.open; },
      subscribe(cb) { this.listeners.add(cb); return () => this.listeners.delete(cb); },
      set(v, initialFilter = "all") {
        if (this.open === v) return;
        this.initialFilter = initialFilter;
        this.open = v;
        if (this.open) {
          updateStore.scheduleAutoCheck();
        }
        for (const fn of [...this.listeners]) fn();
      },
      toggle() { this.set(!this.open); },
      // Pending action queued by the title-bar buttons (e.g. 移动至工作区).
      // The SessionManagerPanel consumes this on mount so it can pre-open
      // the matching inner dialog (move / delete / migrate) next to itself.
      pendingMove: null,
      pendingListeners: new Set(),
      _emitPending() { for (const fn of [...this.pendingListeners]) fn(); },
      subscribePending(cb) { this.pendingListeners.add(cb); return () => this.pendingListeners.delete(cb); },
      setPendingMove(v) { this.pendingMove = v; this._emitPending(); },
      consumePendingMove() { const v = this.pendingMove; this.pendingMove = null; return v; }
    };

    const DEFAULT_SORT = "updated-desc";
    const NEXT_RUN_FILTER = { all: "running", running: "idle", idle: "all" };
    // 0.8.2 reports unsupported batch actions as localized bad-request messages.
    const UNSUPPORTED_MODEL_ACTION = new Set([
      "action 不支持: model-select",
      "Unsupported action: model-select",
      "action не поддерживается: model-select"
    ]);
    const SORT_ORDERS = ["updated-desc", "updated-asc", "created-desc", "created-asc", "name-asc", "name-desc", "priority"];
    const workspaceValue = (id) => "workspace:" + id;
    const sessionTime = (value) => {
      if (typeof value !== "number" && typeof value !== "string") return null;
      if (typeof value === "string" && value.trim() === "") return null;
      const time = typeof value === "number" || /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : Date.parse(value);
      return Number.isFinite(time) ? time : null;
    };
    const indexWorkspaces = (workspaces) => {
      const bySession = new Map();
      const byPath = new Map();
      const ids = new Set();
      for (const workspace of workspaces) {
        ids.add(workspace.id);
        const key = pathKey(workspace.path);
        if (key) {
          if (!byPath.has(key)) byPath.set(key, new Set());
          byPath.get(key).add(workspace.id);
        }
        for (const id of Array.isArray(workspace.sessionIds) ? workspace.sessionIds : []) {
          if (!bySession.has(id)) bySession.set(id, new Set());
          bySession.get(id).add(workspace.id);
        }
      }
      return { bySession, byPath, ids, byIdOnly: workspaces.some(ws => ws.defaultEnvironmentId || ws.directories) };
    };
    const rowWorkspaces = (session, index) => {
      // Registry membership includes archived sessions and takes precedence
      // over a stale cwd. Older metadata can fall back to workspaceId/cwd.
      if (index.bySession.has(session.id)) return index.bySession.get(session.id);
      if (index.ids.has(session.workspaceId)) return new Set([session.workspaceId]);
      return index.byIdOnly ? new Set() : index.byPath.get(pathKey(session.cwd)) ?? new Set();
    };

    function scanDetails(issues) {
      if (!issues?.length) return null;
      return h("details", { className: "sm-scanDetails" },
        h("summary", null, smTranslate("scan.details")),
        issues.map((detail, i) => h("div", { key: i }, detail)));
    }

    function parseDeletePreview(response) {
      const count = response?.result?.subagentCount;
      if (response?.ok !== true || !Number.isSafeInteger(count) || count < 0) {
        const issues = response?.scanIssues;
        if (Number.isSafeInteger(issues?.count) && issues.count > 0 && Array.isArray(issues.details)) {
          throw Object.assign(new Error(smTranslate("scan.summary", { count: issues.count })),
            { issueCount: issues.count, details: issues.details.filter(line => typeof line === "string") });
        }
        throw Object.assign(new Error(response?.error || smTranslate("confirm.delete.previewError")), { code: response?.code });
      }
      const previewToken = response.result.previewToken;
      if (typeof previewToken !== "string" || !previewToken.trim()) throw new Error(smTranslate("confirm.delete.previewError"));
      return { subagentCount: count, previewToken };
    }

    const DELETE_PREVIEW_CLIENT_TIMEOUT_MS = 20000;

    // Both dialogs must leave the loading state at the deadline even if a
    // transport ignores abort. Once settled, a late response cannot unlock it.
    function requestDeletePreview(request, onResult) {
      const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
      let active = true;
      const finish = result => {
        if (!active) return;
        active = false;
        clearTimeout(timer);
        onResult({ loading: false, ...result });
      };
      const timer = setTimeout(() => {
        finish({ error: smTranslate("confirm.delete.previewTimeout"), timedOut: true });
        controller?.abort();
      }, DELETE_PREVIEW_CLIENT_TIMEOUT_MS);
      request(controller ? { signal: controller.signal } : undefined)
        .then(parseDeletePreview)
        .then(finish, error => finish({
          error: error?.message || smTranslate("confirm.delete.previewError"),
          timedOut: error?.code === "delete-preview-timeout",
          issueCount: error?.issueCount, details: error?.details
        }));
      return () => {
        active = false;
        clearTimeout(timer);
        controller?.abort();
      };
    }

    function useDeletePreview(target) {
      const [result, setResult] = useState(null);
      const [retryNonce, setRetryNonce] = useState(0);
      const retry = () => setRetryNonce((n) => n + 1);
      useEffect(() => {
        if (!target) return;
        return requestDeletePreview(
          options => fetchApi("/delete-preview?sessionId=" + encodeURIComponent(target.id), options),
          preview => setResult({ target, retryNonce, ...preview })
        );
      }, [target, retryNonce]);
      // Also guard the first render, before the request effect has run.
      const current = result && result.target === target && result.retryNonce === retryNonce
        ? result
        : { loading: true, error: null, subagentCount: 0 };
      return { ...current, retry };
    }

    function SessionManagerPanel(props) {
      const t = typeof props.t === "function" ? props.t : (k => k);
      const open = props.open;
      const onClose = props.onClose;
      const onOpen = props.onOpen;
      const onArchive = props.onArchive;
      const onUnarchive = props.onUnarchive;
      const onRemove = props.onRemove;
      const onMove = props.onMove;
      const onMigrate = props.onMigrate;
      const defaultUseSessions = (selector = s => s) => {
        const model = activeClientCtx?.sessions?.list;
        return useSyncExternalStore(
          (cb) => (model?.subscribe ? model.subscribe(cb) : () => {}),
          () => (model?.getSnapshot ? selector(model.getSnapshot()) : selector({ ids: [], byId: {} })),
          () => (model?.getSnapshot ? selector(model.getSnapshot()) : selector({ ids: [], byId: {} }))
        );
      };
      const defaultUseWorkspaces = (selector = s => s) => {
        const model = activeClientCtx?.workspaces?.list;
        return useSyncExternalStore(
          (cb) => (model?.subscribe ? model.subscribe(cb) : () => {}),
          () => (model?.getSnapshot ? selector(model.getSnapshot()) : selector({ items: [] })),
          () => (model?.getSnapshot ? selector(model.getSnapshot()) : selector({ items: [] }))
        );
      };
      const useSessions = typeof props.useSessions === "function" ? props.useSessions : defaultUseSessions;
      const useWorkspaces = typeof props.useWorkspaces === "function" ? props.useWorkspaces : defaultUseWorkspaces;
      const useSessionStatus = typeof props.useSessionStatus === "function" ? props.useSessionStatus : null;
      const sessionStatusMap = useSessionStatus ? useSessionStatus((s) => s) : null;
      const statusOf = (id) => (sessionStatusMap && typeof sessionStatusMap.get === "function") ? sessionStatusMap.get(id) : undefined;
      const isSessionRunning = (session) => {
        const st = session ? statusOf(session.id) : undefined;
        if (typeof st?.running === "boolean") return st.running;
        return session?.running === true;
      };
      const annotations = useAnnotations(true);
      const marksReady = annotations.loaded && !annotations.error;
      const updateState = useSyncExternalStore(
        (cb) => updateStore.subscribe(cb),
        () => updateStore.getSnapshot(),
        () => updateStore.getSnapshot()
      );
      const [onlyFavorite, setOnlyFavorite] = useState(false);
      const [onlyReview, setOnlyReview] = useState(false);
      const [runFilter, setRunFilter] = useState("all");
      const [tagFilter, setTagFilter] = useState("all");
      const [priorityFilter, setPriorityFilter] = useState("all");
      const [annotationFor, setAnnotationFor] = useState(null);
      const [annotationAnchor, setAnnotationAnchor] = useState(null);
      const snapshot = (typeof useSessions === "function" ? useSessions((s) => s) : null);
      const mainId = useSyncExternalStore(subscribeMainSession, readMainSession, readMainSession);
      const list = useMemo(() => {
        if (!snapshot) return { ids: [], byId: {} };
        return mainId && mainId !== snapshot.current ? { ...snapshot, current: mainId } : snapshot;
      }, [snapshot, mainId]);
      const workspaceSnapshot = (typeof useWorkspaces === "function" ? useWorkspaces((s) => s) : null) || { items: [] };
      const archivedIds = workspaceSnapshot.archivedSessionIds || [];
      const [panelTab, setPanelTab] = useState("sessions");
      const [wsQuery, setWsQuery] = useState("");
      const [wsFilter, setWsFilter] = useState("all");
      const [prefs, setPrefs] = useState(groupPreferences);
      const [wsSort, setWsSort] = useState(() => prefs.grouped && prefs.manual ? "manual" : "updated-desc");
      const [wsSelectedIds, setWsSelectedIds] = useState(() => new Set());
      const [wsSelectModeEnabled, setWsSelectModeEnabled] = useState(false);
      const [wsBulkBusy, setWsBulkBusy] = useState(false);
      const [wsLastClickedRank, setWsLastClickedRank] = useState(null);
      const archiveVersion = useSyncExternalStore(
        (cb) => workspaceArchiveStore.subscribe(cb),
        () => workspaceArchiveStore.getVersion(),
        () => workspaceArchiveStore.getVersion()
      );
      const [filter, setFilter] = useState(props.initialFilter === "archived" ? "archived" : "all");
      const [query, setQuery] = useState("");
      const [workspaceFilter, setWorkspaceFilter] = useState("all");
      const [sortOrder, setSortOrder] = useState(DEFAULT_SORT);
      const [busyId, setBusyId] = useState(null);
      const [error, setError] = useState(null);
      const [now, setNow] = useState(() => Date.now());
      const [moveFor, setMoveFor] = useState(null);
      const [confirmFor, setConfirmFor] = useState(null);
      const confirmPreviewState = useDeletePreview(confirmFor);
      const [workspaces, setWorkspaces] = useState([]);
      const [createdTimes, setCreatedTimes] = useState({});
      const [updatedTimes, setUpdatedTimes] = useState({});
      const [workspacesLoading, setWorkspacesLoading] = useState(true);
      const [workspacesError, setWorkspacesError] = useState(null);
      const [workspaceRefresh, setWorkspaceRefresh] = useState(0);
      const [groupState, setGroupState] = useState(undefined);
      const [groupDraft, setGroupDraft] = useState(null);
      const [canInspectSessions, setCanInspectSessions] = useState(false);
      const [inspecting, setInspecting] = useState(false);
      const [canClean, setCanClean] = useState(false);
      const [canRecoverCwd, setCanRecoverCwd] = useState(false);
      const [occupiedIds, setOccupiedIds] = useState(() => new Set());
      const [occupancyRefresh, setOccupancyRefresh] = useState(0);
      const [showBlanks, setShowBlanks] = useState(false);
      const [blankDraft, setBlankDraft] = useState(null);
      const groupRequest = useRef(0);
      const groups = groupState?.groups;
      const { groups: hiddenGroups, workspaces: hiddenWorkspaces } = useSyncExternalStore(
        sidebarVisibility.subscribe, sidebarVisibility.read, sidebarVisibility.read);
      const hiddenByGroup = useMemo(() => new Set([...hiddenGroups.values()].flat()), [hiddenGroups]);
      const grouped = !!groups?.length && prefs.grouped;
      const savePrefs = patch => {
        const next = { ...prefs, ...patch };
        setPrefs(next);
        try { localStorage.setItem(groupViewKey, JSON.stringify(next)); } catch { /* local only */ }
      };
      const showGroups = enabled => {
        if (enabled && prefs.manual) setWsSort("manual");
        else if (!enabled && wsSort === "manual") setWsSort("updated-desc");
        savePrefs({ grouped: enabled });
      };
      const syncGroups = snapshot => {
        sidebarVisibility.sync(snapshot);
        setGroupState(prev => prev && snapshot && snapshot.revision < prev.revision ? prev : snapshot);
        if (!snapshot?.groups?.length) setWsSort(sort => sort === "manual" ? "updated-desc" : sort);
      };
      const savedGroups = (snapshot, change) => {
        groupRequest.current++;
        syncGroups(snapshot);
        setGroupDraft(null);
        setError(null);
        const closed = prefs.closed.filter(id => id === "" || snapshot.groups.some(g => g.groupId === id));
        if (change.action === "create" || change.action === "assign") {
          setWsSelectedIds(new Set());
          setWsLastClickedRank(null);
          savePrefs({ grouped: true, closed: closed.filter(id => id !== (change.groupId || "")) });
          if (change.action === "create") { setWsQuery(""); setWsFilter("all"); }
        } else savePrefs({ closed });
      };
      const [migrating, setMigrating] = useState(false);
      const presetPreparation = usePresetPreparation(open, setError);
      const { session: migrateFor, setSession: setMigrateFor, loadingId: migrateLoadingId, prepare: openPresetDialog } = presetPreparation;
      const sessionMembershipKey = useMemo(() => (Array.isArray(list?.ids) ? [...list.ids].sort().join("\0") : ""), [list?.ids]);
      let isSessionWorkspaceArchived = () => false;
      // ----- Bulk-action selection state -----
      const [selectedIds, setSelectedIds] = useState(() => new Set());
      const [lastClickedRank, setLastClickedRank] = useState(null);
      const [bulkPreview, setBulkPreview] = useState(null);
      const bulkPreviewAbortRef = useRef(null);
      const abortBulkPreview = () => {
        bulkPreviewAbortRef.current?.();
        bulkPreviewAbortRef.current = null;
      };
      useEffect(() => () => abortBulkPreview(), []);
      const [bulkProgress, setBulkProgress] = useState(null);
      const [bulkResult, setBulkResult] = useState(null);
      const [bulkBusy, setBulkBusy] = useState(false);
      const [bulkTagDraft, setBulkTagDraft] = useState(null);
      // Select-mode is the user-controlled switch that reveals the row
      // checkboxes and the bulk action bar. It lives outside selectedIds
      // so the row checkboxes can be visible even before anything is
      // ticked (otherwise the BulkActionBar's own "select all" button
      // is unreachable).
      const [selectModeEnabled, setSelectModeEnabled] = useState(false);
      // Closing the panel resets everything bulk-related.
      useEffect(() => {
        if (!open) {
          setSelectedIds(new Set());
          setLastClickedRank(null);
          setBulkPreview(null);
          setBulkProgress(null);
          setBulkResult(null);
          setBulkTagDraft(null);
          setBulkPresetDraft(null);
          setBulkBusy(false);
          setSelectModeEnabled(false);
          setWsSelectedIds(new Set());
          setWsSelectModeEnabled(false);
          setWsBulkBusy(false);
          setWsLastClickedRank(null);
          setGroupDraft(null);
          setInspecting(false);
          setShowBlanks(false);
          setBlankDraft(null);
        }
      }, [open]);
      const toggleSelectMode = () => {
        setSelectModeEnabled(value => {
          if (value) clearSelection();
          return !value;
        });
      };
      const toggleSelect = (id, shift, currentIndex) => {
        setSelectedIds(prev => {
          const next = new Set(prev);
          if (shift && lastClickedRank !== null && Number.isInteger(currentIndex)) {
            const lo = Math.min(lastClickedRank, currentIndex);
            const hi = Math.max(lastClickedRank, currentIndex);
            const allInRange = rows.slice(lo, hi + 1).every(r => next.has(r.id));
            for (let i = lo; i <= hi; i++) {
              const rowId = rows[i] && rows[i].id;
              if (!rowId) continue;
              if (allInRange) next.delete(rowId); else next.add(rowId);
            }
          } else {
            if (next.has(id)) next.delete(id); else next.add(id);
          }
          return next;
        });
        if (!shift) setLastClickedRank(Number.isInteger(currentIndex) ? currentIndex : null);
      };
      const clearSelection = () => { setSelectedIds(new Set()); setLastClickedRank(null); };
      const openBlankView = () => {
        clearSelection();
        setSelectModeEnabled(false);
        setShowBlanks(true);
      };
      const selectAllFiltered = () => {
        if (rows.length > 200) { setError(t("bulk.error.tooMany")); return; }
        setSelectedIds(new Set(rows.map(r => r.id)));
      };
      const selectedSessions = useMemo(() => {
        const out = [];
        for (const id of selectedIds) {
          const s = list.byId[id];
          if (!s) continue;
          out.push({ id, displayTitle: s.blank ? t("panel.session.new") : (s.displayTitle || id) });
        }
        return out;
      }, [selectedIds, list.byId, t]);
      const executeBulk = async ({ action, payload, actionLabel, ids, sessions, previewToken }) => {
        if (ids.length === 0) return;
        if (ids.length > 200) { setError(t("bulk.error.tooMany")); return; }
        const canCancel = (action === "archive" || action === "unarchive") && hasWorkspaceCommand(action);
        const cancelController = { aborted: false, abort() { this.aborted = true; } };
        setBulkProgress({ action, actionLabel, done: 0, total: ids.length, completed: false, cancel: canCancel ? () => cancelController.abort() : null });
        setBulkBusy(true);
        let result;
        try {
          // Archive/unarchive reject or accept per session through DSH's own
          // client-state command, so a bulk run drives exactly the same command
          // as the single-row buttons: the sidebar updates per reply, pins are
          // dropped by DSH, and a rejected archive (for example an active
          // session, which the host reports as workspace/session-active) becomes
          // a failed item instead of a registry write that only disk agrees with.
          if (canCancel) {
            const items = [];
            let processed = 0;
            for (const [index, id] of ids.entries()) {
              if (cancelController.aborted) break;
              try { items.push(await runArchiveCommand(action, id)); }
              catch (error) { items.push({ sessionId: id, status: "failed", error: error instanceof Error ? error.message : String(error) }); }
              processed++;
              setBulkProgress(prev => prev ? { ...prev, done: index + 1, completed: false } : prev);
            }
            if (cancelController.aborted) {
              for (let i = processed; i < ids.length; i++) {
                items.push({ sessionId: ids[i], status: "skipped", reason: "aborted" });
              }
            }
            const success = items.filter(item => item.status === "success").length;
            const skipped = items.filter(item => item.status === "skipped").length;
            const failed = items.length - success - skipped;
            result = {
              summary: { total: ids.length, success, failed, skipped },
              items,
              aborted: cancelController.aborted
            };
          } else {
            result = await runBatch({ action, sessionIds: ids, payload, previewToken }, ({ done }) => {
              setBulkProgress(prev => prev ? { ...prev, done, completed: false } : prev);
            });
          }
        } catch (error) {
          setBulkProgress(null);
          setBulkBusy(false);
          const oldModelHost = action === "model-select" && error?.code === "bad-request" && (
            UNSUPPORTED_MODEL_ACTION.has(error.message) ||
            (payload?.reasoningEffort && error.message === "Invalid model selection")
          );
          setError(oldModelHost ? t("bulk.model.restart") : error instanceof Error ? error.message : String(error));
          return;
        }
        const items = (result.items || []).map(item => {
          const session = sessions.find(s => s.id === item.sessionId);
          const displayTitle = session ? session.displayTitle : (item.sessionId || "—");
          if (action !== "model-select") return { ...item, displayTitle };
          const message = code => t("bulk.model." + code);
          return { ...item, displayTitle, error: item.code && message(item.code), reason: item.reason && message(item.reason),
            warnings: item.warnings?.map(message) };
        });
        setBulkProgress(null);
        setBulkResult({ action, actionLabel, payload, items });
        setBulkBusy(false);
        try { await annotationStore.load(true); } catch (_) { /* ignore */ }
        if (typeof props.onRefreshAfterBulk === "function") {
          try { await props.onRefreshAfterBulk(action, { items }); } catch (_) { /* ignore */ }
        }
      };
      const runBulk = ({ action, payload, actionLabel, needsConfirm, sessions = selectedSessions }) => {
        if (bulkBusy) return;
        const ids = sessions.map(session => session.id);
        if (ids.length === 0) return;
        if (ids.length > 200) { setError(t("bulk.error.tooMany")); return; }
        if (action === "unarchive") {
          const hasBlocked = sessions.some(s => isSessionWorkspaceArchived(s));
          if (hasBlocked) {
            if (typeof window !== "undefined" && typeof window.alert === "function") {
              window.alert(t("error.workspaceArchived"));
            }
            return;
          }
        }
        const resolvedLabel = actionLabel || ({
          archive: t("bulk.archive"), unarchive: t("bulk.unarchive"), delete: t("bulk.delete"),
          move: t("bulk.move"), "preset-migrate": t("bulk.presetMigrate"),
          favorite: t("bulk.favorite"), unfavorite: t("bulk.unfavorite"),
          review: t("bulk.review"), unreview: t("bulk.unreview"),
          "add-tags": t("bulk.tagsAdd"), "remove-tags": t("bulk.tagsRemove"),
          "set-priority": t(payload?.priority === null ? "bulk.clearPriority" : "bulk.priority"),
          "model-select": t("bulk.model")
        })[action] || action;
        const actionSummaryMap = {
          delete: t("bulk.delete.actionText"),
          move: t("bulk.move.actionText"),
          "preset-migrate": t("bulk.presetMigrate.actionText"),
          "set-priority": payload?.priority === null ? t("bulk.clearPriority") : t("bulk.priority.actionText"),
          "add-tags": t("bulk.tagsAdd.actionText"),
          "remove-tags": t("bulk.tagsRemove.actionText"),
          archive: t("bulk.archive.actionText"),
          unarchive: t("bulk.unarchive.actionText"),
          favorite: t("bulk.favorite.actionText"),
          unfavorite: t("bulk.unfavorite.actionText"),
          review: t("bulk.review.actionText"),
          unreview: t("bulk.unreview.actionText")
        };
        const summaryAction = actionSummaryMap[action] || resolvedLabel;
        if (needsConfirm) {
          const baseWarning = action === "model-select" ? t("bulk.model.hint") : "";
          if (action === "delete") {
            abortBulkPreview();
            const pendingPreview = { action, payload, actionLabel: summaryAction, sessions, loading: true };
            setBulkPreview(pendingPreview);
            bulkPreviewAbortRef.current = requestDeletePreview(
              options => callApi("/delete-preview", { sessionIds: ids }, options),
              result => {
                bulkPreviewAbortRef.current = null;
                // Reopening the same selection also starts a distinct preview.
                setBulkPreview(current => current === pendingPreview ? { ...pendingPreview, ...result } : current);
              }
            );
            return;
          }
          setBulkPreview({ action, payload, actionLabel: summaryAction, sessions, warning: baseWarning });
          return;
        }
        void executeBulk({ action, payload, actionLabel: resolvedLabel, ids, sessions });
      };
      const retryFailedBulk = (failedIds, action, payload, actionLabel) => {
        setBulkResult(null);
        const filtered = (failedIds || []).filter(id => typeof id === "string" && id !== "");
        setSelectedIds(new Set(filtered));
        if (filtered.length === 0) return;
        const needsConfirm = action === "delete" || action === "move" || action === "preset-migrate" || action === "add-tags" || action === "remove-tags" || action === "set-priority" || action === "model-select";
        const sessions = filtered.map(id => ({ id, displayTitle: list.byId[id]?.displayTitle || id }));
        runBulk({ action, payload, actionLabel, needsConfirm, sessions });
      };
      const needsConfirmFor = (action) => action === "delete";
      const onBulkAction = (action, payload, forceNeedsConfirm) => {
        // Toggle: if a preview or result dialog is already open for this
        // same action, click the button again to close it.
        if (bulkPreview && bulkPreview.action === action) { abortBulkPreview(); setBulkPreview(null); return; }
        if (bulkResult && bulkResult.action === action) { setBulkResult(null); return; }
        const needsConfirm = forceNeedsConfirm === true || needsConfirmFor(action);
        runBulk({ action, payload, needsConfirm });
      };
      const onBulkTagsAdd = () => { if (bulkTagDraft && bulkTagDraft.mode === "add") { setBulkTagDraft(null); return; } setBulkTagDraft({ mode: "add" }); };
      const onBulkModel = () => {
        if (bulkBusy || !selectedSessions.length) return;
        setBulkTagDraft({ mode: "model", sessions: selectedSessions, loading: true, options: [] });
      };
      useEffect(() => {
        if (bulkTagDraft?.mode !== "model" || !bulkTagDraft.loading) return;
        const pending = bulkTagDraft;
        let active = true;
        const finish = result => {
          if (!active) return;
          active = false;
          clearTimeout(timer);
          setBulkTagDraft(current => current === pending ? { ...pending, loading: false, ...result } : current);
        };
        const fail = () => finish({ error: true });
        const timer = setTimeout(fail, 12000);
        Promise.resolve().then(() => loadModelCatalog?.()).then(response => {
          if (!active) return;
          if (!response?.ok || !Array.isArray(response.value?.groups)) return fail();
          const options = [];
          const seen = new Set();
          const groups = response.value.groups;
          for (const group of groups) {
            if (typeof group?.id !== "string" || !group.id || !Array.isArray(group.models)) continue;
            const name = group.name || group.id;
            const provider = groups.some(g => g !== group && g?.name === name) ? name + " (" + group.id + ")" : name;
            for (const model of group.models) {
              if (typeof model?.id !== "string" || !model.id) continue;
              const value = JSON.stringify([group.id, model.id]);
              if (seen.has(value)) continue;
              seen.add(value);
              const label = model.name || model.id;
              const title = group.models.some(m => m !== model && m?.name === label) ? label + " (" + model.id + ")" : label;
              const catalogEfforts = model.reasoning?.efforts;
              const efforts = Array.isArray(catalogEfforts)
                ? ["low", "medium", "high", "xhigh", "max"].filter(level => catalogEfforts.some(item => item?.id === level))
                : [];
              const defaultEffort = efforts.includes(model.reasoning?.defaultEffort) ? model.reasoning.defaultEffort : undefined;
              options.push({ value, label: title, group: provider, payload: { provider: group.id, model: model.id }, efforts, defaultEffort });
            }
          }
          finish({ options, partial: response.value.failures?.length > 0 });
        }).catch(fail);
        return () => { active = false; clearTimeout(timer); };
      }, [bulkTagDraft]);
      const onBulkPriority = () => { if (bulkTagDraft && bulkTagDraft.mode === "priority") { setBulkTagDraft(null); return; } setBulkTagDraft({ mode: "priority" }); };
      const onBulkMove = () => { if (bulkTagDraft && bulkTagDraft.mode === "move") { setBulkTagDraft(null); return; } setBulkTagDraft({ mode: "move" }); };
      const onBulkTagApply = (tags) => {
        const mode = bulkTagDraft && bulkTagDraft.mode;
        setBulkTagDraft(null);
        if (mode === "add") onBulkAction("add-tags", { tags }, false);
      };
      const onBulkPriorityApply = (value) => {
        const priority = Number(value);
        setBulkTagDraft(null);
        if (Number.isInteger(priority) && priority >= 1 && priority <= 5) onBulkAction("set-priority", { priority }, false);
      };
      const onBulkMoveApply = (value, targetRevision) => {
        setBulkTagDraft(null);
        if (value) onBulkAction("move", { targetWorkspaceId: value, ...(targetRevision ? { targetRevision } : {}) }, false);
      };
      const [bulkPresetDraft, setBulkPresetDraft] = useState(null);
      const onBulkPreset = () => {
        if (selectedIds.size === 0) return;
        // Toggle: close the dialog if it is already open.
        if (bulkPresetDraft) { setBulkPresetDraft(null); return; }

        // Scan using the first selected session; /preset-scan returns
        // the global available preset list regardless of session, so any
        // selected id works.
        const firstId = [...selectedIds][0];
        const pending = { loading: true, options: [] };
        setBulkPresetDraft(pending);
        fetchApi("/preset-scan?sessionId=" + encodeURIComponent(firstId)).then(data => {
          if (!data?.ok) throw new Error(data?.error || t("migrate.scanFailed"));
          const presets = data.result?.availablePresets ?? data.result?.rows?.availablePresets;
          if (!Array.isArray(presets)) throw new Error(t("migrate.scanFailed"));
          const options = presets.filter(p => typeof p === "string" && p.length).map(p => ({ value: p, label: p }));
          setBulkPresetDraft(current => current === pending ? { options } : current);
        }).catch(error => {
          setBulkPresetDraft(current => current === pending ? { options: [], error: error.message || String(error) } : current);
        });
      };
      const onBulkPresetApply = (value) => {
        setBulkPresetDraft(null);
        if (value) onBulkAction("preset-migrate", { toPreset: value }, false);
      };
      const bulkPriorityOptions = useMemo(() => [1, 2, 3, 4, 5].map(value => ({ value: String(value), label: t("marks.priority." + value) })), [t]);
      useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 30000);
        return () => clearInterval(timer);
      }, []);
      useEffect(() => {
        if (!open) return;
        let alive = true;
        const controller = new AbortController();
        if (workspaces.length === 0) setWorkspacesLoading(true);
        setWorkspacesError(null);
        const archiveVersion = workspaceArchiveStore.getVersion();
        const requestId = ++groupRequest.current;
        fetchApi("/workspaces", { signal: controller.signal }).then((data) => {
          if (!data?.ok || !Array.isArray(data.result?.workspaces)) throw new Error(data?.error || "Invalid workspace response");
          const next = data.result.workspaces.filter(workspace => workspace && typeof workspace.id === "string");
          if (!alive) return;
          if (data.result.workspaceArchives && archiveVersion === workspaceArchiveStore.getVersion()) {
            workspaceArchiveStore.syncFromHost(data.result.workspaceArchives);
          }
          setWorkspaces(next);
          if (groupRequest.current === requestId) syncGroups(data.result.workspaceGroups);
          setCanInspectSessions(data.result.canInspectSessions === true && data.result.workspaceArchives !== null);
          setCanClean(data.result.canCleanBlanks === true);
          setCanRecoverCwd(data.result.canRecoverCwd === true);
          setOccupiedIds(new Set(data.result.occupiedSessionIds || []));
          const times = data.result.sessionCreatedAt;
          setCreatedTimes(times && typeof times === "object" && !Array.isArray(times) ? times : {});
          const updated = data.result.sessionUpdatedAt;
          setUpdatedTimes(updated && typeof updated === "object" && !Array.isArray(updated) ? updated : {});
          setWorkspaceFilter(value => value.startsWith("workspace:") && !next.some(workspace => workspaceValue(workspace.id) === value) ? "all" : value);
        }).catch(error => {
          if (alive) setWorkspacesError(error instanceof Error ? error.message : String(error));
        }).finally(() => {
          if (alive) setWorkspacesLoading(false);
        });
        return () => { alive = false; controller.abort(); };
      }, [open, workspaceSnapshot, Boolean(moveFor), workspaceRefresh, occupancyRefresh, sessionMembershipKey, list.current]);
      // Drain any pending action queued by a header button. The panel is
      // the single owner of every inner dialog, so opening it with a
      // pending action pre-populates the corresponding dialog state.
      useEffect(() => {
        if (!open) return;
        const pending = panelStore.consumePendingMove();
        if (pending && pending.sessionId) {
          setMoveFor({ id: pending.sessionId, displayTitle: pending.displayTitle || pending.sessionId, workspaceId: pending.workspaceId || "" });
        }
      }, [open]);
      const archived = useMemo(() => {
        const ids = new Set(archivedIds);
        for (const [id, record] of workspaceArchiveStore.getAllRecords()) {
          if (!record.archived) continue;
          for (const sid of record.sessionIds || []) ids.add(sid);
        }
        for (const ws of workspaces) {
          if (workspaceArchiveStore.isArchived(ws.id)) for (const sid of ws.sessionIds || []) ids.add(sid);
        }
        return ids;
      }, [archivedIds, archiveVersion, workspaces]);
      const workspaceIndex = useMemo(() => indexWorkspaces(workspaces), [workspaces]);
      isSessionWorkspaceArchived = (session) => {
        if (!session) return false;
        if (session.workspaceId && workspaceArchiveStore.isArchived(session.workspaceId)) return true;
        const memberships = rowWorkspaces(session, workspaceIndex);
        for (const wsId of memberships) {
          if (workspaceArchiveStore.isArchived(wsId)) return true;
        }
        for (const [, rec] of workspaceArchiveStore.getAllRecords()) {
          if (rec.archived === true && Array.isArray(rec.sessionIds) && rec.sessionIds.includes(session.id)) {
            return true;
          }
        }
        return false;
      };
      const hiddenBlanks = [];
      if (canInspectSessions && !workspacesError && panelTab === "sessions") {
        for (const id of list.ids || []) {
          const s = list.byId?.[id];
          if (!s?.blank || s.placeholder || s.parentSessionId ||
              s.origin === "side" || s.origin === "subagent" || s.origin === "rewind" ||
              archived.has(id) || isSessionWorkspaceArchived(s)) continue;
          // rc.5 retains idle sessions after switching away. Occupancy affects
          // verification and actions, never whether a blank row is visible.
          const createdAt = sessionTime(s.createdAt) ?? sessionTime(createdTimes[id]);
          const current = id === list.current;
          const running = isSessionRunning(s);
          const occupied = occupiedIds.has(id) || s.agentAvailable === true;
          const owners = rowWorkspaces(s, workspaceIndex);
          if (workspaceFilter !== "all" && (workspaceFilter === "ungrouped" ? owners.size :
              !owners.has(workspaceFilter.slice("workspace:".length)))) continue;
          const workspaceId = owners.values().next().value || null;
          const ws = workspaces.find(w => w.id === workspaceId);
          hiddenBlanks.push({ id, title: s.title, workspaceId, workspace: ws?.title || ws?.name || ws?.path,
            createdAt, current, running, occupied });
        }
      }
      const blankScope = JSON.stringify([workspaceRefresh, workspaceFilter, hiddenBlanks.map(b => [b.id, b.workspaceId, b.createdAt, b.current, b.running, b.occupied])]);
      const refreshBlanks = () => {
        setWorkspaceRefresh(n => n + 1);
        void annotationStore.load(true);
        void Promise.resolve(activeClientCtx?.sessions?.refresh?.()).catch(() => {});
        void Promise.resolve(activeClientCtx?.workspaces?.refresh?.()).catch(() => {});
      };
      const allRows = useMemo(() => manageableSessions(list), [list]);
      const availableTags = useMemo(() => collectTags(allRows, annotations), [allRows, annotations.entries]);
      useEffect(() => {
        // A removed last tag must not leave an invisible active filter while
        // the select falls back to displaying "All tags".
        if (annotations.loaded && !annotations.error && tagFilter.startsWith("tag:")
          && !availableTags.some(([key]) => key === tagFilter.slice(4))) setTagFilter("all");
      }, [availableTags, tagFilter, annotations.loaded, annotations.error]);
      const rows = useMemo(() => {
        const needle = query.trim().toLowerCase();
        const selected = allRows.filter(session => {
          if (filter === "active" && archived.has(session.id)) return false;
          if (filter === "archived" && !archived.has(session.id)) return false;
          const isRunning = isSessionRunning(session);
          if (runFilter === "running" && !isRunning) return false;
          if (runFilter === "idle" && isRunning) return false;
          const mark = annotationOf(annotations, session.id);
          if (onlyFavorite && !mark.favorite || onlyReview && !mark.reviewLater) return false;
          if (tagFilter === "none" && mark.tags.length !== 0) return false;
          if (tagFilter.startsWith("tag:") && !mark.tags.some(tag => tag.toLowerCase() === tagFilter.slice(4))) return false;
          if (priorityFilter !== "all" && (mark.priority ?? 3) !== Number(priorityFilter)) return false;
          const title = session.blank ? t("panel.session.new") : session.displayTitle || session.id;
          if (needle && ![title, session.id, mark.note, ...mark.tags].some(value => value.toLowerCase().includes(needle))) return false;
          if (workspaceFilter !== "all") {
            const memberships = rowWorkspaces(session, workspaceIndex);
            if (workspaceFilter === "ungrouped" ? memberships.size !== 0 : !memberships.has(workspaceFilter.slice("workspace:".length))) return false;
          }
          return true;
        });
        if (sortOrder.startsWith("name-")) {
          const dir = sortOrder === "name-asc" ? 1 : -1;
          const nameOf = s => (s.blank ? t("panel.session.new") : (s.displayTitle || s.id || "")).toLowerCase();
          return selected.map((session, rank) => ({ session, rank, name: nameOf(session) }))
            .sort((a, b) => {
              const cmp = a.name.localeCompare(b.name);
              return cmp !== 0 ? dir * cmp : a.rank - b.rank;
            })
            .map(item => item.session);
        }
        const field = sortOrder.startsWith("created-") ? "createdAt" : "updatedAt";
        const direction = sortOrder === "priority" || sortOrder.endsWith("-asc") ? 1 : -1;
        // Sort a derived array only. Equal timestamps preserve source order;
        // missing/invalid timestamps stay last in either direction. Priority
        // is normalized to 1-5 (legacy null treated as 3) so unset rows sort
        // alongside priority 3.
        const timeFor = session => {
          if (sortOrder === "priority") return annotationOf(annotations, session.id).priority ?? 3;
          return field === "createdAt" ? sessionTime(session.createdAt) ?? sessionTime(createdTimes[session.id]) : sessionTime(session.updatedAt);
        };
        return selected.map((session, rank) => ({ session, rank, time: timeFor(session) }))
          .sort((a, b) => a.time === b.time ? a.rank - b.rank : a.time === null ? 1 : b.time === null ? -1 : direction * (a.time - b.time))
          .map(item => item.session);
      }, [allRows, archived, filter, query, workspaceFilter, workspaceIndex, sortOrder, createdTimes, annotations.entries, onlyFavorite, onlyReview, runFilter, sessionStatusMap, tagFilter, priorityFilter, t]);
      // The set of ids that survive the current filter; bulk-selection
      // bookkeeping reads from this so it stays in sync with row visibility.
      const currentFilterIds = useMemo(() => rows.map(r => r.id), [rows]);
      const currentFilterRank = useMemo(() => {
        const m = new Map();
        rows.forEach((r, i) => m.set(r.id, i));
        return m;
      }, [rows]);
      // Drop ids from the selection that no longer match the current filter
      // (e.g. user narrowed the workspace filter or hid archived rows).
      useEffect(() => {
        const allowed = new Set(currentFilterIds);
        setSelectedIds(prev => {
          let changed = false;
          const next = new Set();
          for (const id of prev) if (allowed.has(id)) next.add(id); else changed = true;
          return changed ? next : prev;
        });
      }, [currentFilterIds]);
      const creationTimeUnavailable = sortOrder.startsWith("created-") && allRows.length > 0
        && !allRows.some(session => (sessionTime(session.createdAt) ?? sessionTime(createdTimes[session.id])) !== null);
      const runRow = async (sessionId, fn) => {
        if (busyId !== null) return;
        setBusyId(sessionId);
        setError(null);
        try {
          await fn();
        } catch (e) {
          setError(e instanceof Error ? e.message : String(e));
        } finally {
          setBusyId(null);
        }
      };
      const filterBtn = (id, label) => h("button", {
        type: "button",
        key: id,
        className: "sm-filterBtn" + (!showBlanks && filter === id ? " sm-on" : ""),
        "aria-pressed": !showBlanks && filter === id,
        onClick: () => { setShowBlanks(false); setFilter(id); }
      }, label);
      const runFilterActive = !showBlanks && runFilter !== "all";
      const runFilterLabels = [t("panel.runFilter.label"), t("panel.runFilter.running"), t("panel.runFilter.idle")];
      const runFilterStatus = t("panel.runFilter." + runFilter);
      const runFilterHint = t("panel.runFilter.hint", {
        current: runFilterStatus,
        next: t("panel.runFilter." + NEXT_RUN_FILTER[runFilter])
      });
      const hasViewChanges = showBlanks || query !== "" || filter !== "all" || workspaceFilter !== "all" || sortOrder !== DEFAULT_SORT || onlyFavorite || onlyReview || runFilterActive || tagFilter !== "all" || priorityFilter !== "all";
      const resetView = () => {
        setShowBlanks(false);
        setQuery("");
        setFilter("all");
        setWorkspaceFilter("all");
        setSortOrder(DEFAULT_SORT);
        setOnlyFavorite(false);
        setOnlyReview(false);
        setRunFilter("all");
        setTagFilter("all");
        setPriorityFilter("all");
      };
      const renderRow = (s, rank) => {
        const isArchived = archived.has(s.id);
        const isCurrent = s.id === list.current;
        const st = statusOf(s.id);
        const running = isSessionRunning(s);
        const busy = busyId === s.id;
        const mark = annotationOf(annotations, s.id);
        const isSelected = selectedIds.has(s.id);
        const isWsArchived = isSessionWorkspaceArchived(s);
        const openLabel = isWsArchived ? t("error.workspaceArchived") : t(isArchived ? "row.restoreOpen" : "row.open");
        const openRow = () => {
          if (isArchived) {
            if (isWsArchived) {
              if (typeof window !== "undefined" && typeof window.alert === "function") window.alert(t("error.workspaceArchived"));
              return;
            }
            runRow(s.id, async () => { await onUnarchive(s.id); await onOpen(s.id); });
          } else onOpen(s.id);
        };
        const checkbox = (selectedIds.size === 0 && !selectModeEnabled)
          ? null
          : h("label", { className: "sm-bulkRowCheckbox", onClick: (e) => e.stopPropagation() },
              h("input", {
                type: "checkbox",
                checked: isSelected,
                disabled: busy || bulkBusy,
                "aria-label": t("bulk.checkbox.aria", { title: s.displayTitle || s.id }),
                onChange: (e) => toggleSelect(s.id, e.shiftKey === true, rank)
              })
            );
        return h("div", {
          key: s.id,
          "data-session-id": s.id,
          className: "sm-row" + (isCurrent ? " sm-rowCurrent" : "") + (isSelected ? " sm-rowBulkSelected" : "")
        },
          h("div", { className: "sm-rowCheckboxSlot" + ((selectedIds.size > 0 || selectModeEnabled) ? " sm-rowCheckboxSlot-visible" : "") }, checkbox),
          h("div", { className: "sm-rowMain" },
            h("div", { className: "sm-rowTitle" },
              h("button", { type: "button", className: "sm-rowTitleButton", title: openLabel, "aria-label": openLabel + ": " + (s.blank ? t("panel.session.new") : (s.displayTitle || s.id)), disabled: busy || bulkBusy, onClick: openRow }, s.blank ? t("panel.session.new") : (s.displayTitle || s.id)),
              isWsArchived ? h("span", { className: "sm-badge sm-badgeWorkspaceArchived" }, t("panel.workspaceArchived")) : null,
              isArchived ? h("span", { className: "sm-badge sm-badgeArchived" }, t("panel.archived")) : null,
              running ? h("span", { className: "sm-badge sm-badgeRunning" }, t("panel.running")) : null,
              st?.pendingInteraction ? h("span", { className: "sm-badge sm-badgePending" }, t("panel.status.pending")) : null,
              (!st?.pendingInteraction && st?.completionFailed) ? h("span", { className: "sm-badge sm-badgeFailed" }, t("panel.status.failed")) : null,
              (!st?.pendingInteraction && !st?.completionFailed && st?.completionUnread && !isCurrent) ? renderTip(t("panel.status.unread"), h("span", { className: "sm-unreadDot", "aria-label": t("panel.status.unread") })) : null,
              isCurrent ? h("span", { className: "sm-badge sm-badgeCurrent" }, t("panel.current")) : null
            ),
            h("div", { className: "sm-rowSecondary" },
              h("div", { className: "sm-rowBadges" },
                renderTip(t("marks.priority." + (mark.priority ?? 3)), h("span", { className: "sm-priorityBadge sm-priority-" + (mark.priority ?? 3), "aria-label": t("marks.priority." + (mark.priority ?? 3)) }, "P" + (mark.priority ?? 3))),
                mark.tags.slice(0, 2).map(tag => h("button", { key: tag, type: "button", className: "sm-tagChip", title: tag, onClick: () => setTagFilter("tag:" + tag.toLowerCase()) }, tag)),
                mark.tags.length > 2 ? h("span", { title: mark.tags.join(", ") }, "+" + (mark.tags.length - 2)) : null,
                mark.note ? h("button", { type: "button", className: "sm-noteBadge", title: t("marks.note.exists"), "aria-label": t("marks.note.exists"), onClick: () => { setAnnotationAnchor(null); setAnnotationFor(current => current?.id === s.id ? null : s); } }, NoteIcon({ size: 12 })) : null
              ),
              h("div", { className: "sm-rowMeta" }, shortPath(s.cwd) + (s.cwd ? " · " : "") + formatRelative(s.updatedAt, now)),
              h("div", { className: "sm-rowActions" },
                renderTip(t(isArchived ? "row.unarchive" : "row.archive"), h("button", {
                  type: "button",
                  className: "sm-rowBtn sm-rowBtnIcon" + (isArchived ? " sm-markIcon sm-markOn" : ""),
                  disabled: busy,
                  "aria-label": t(isArchived ? "row.unarchive" : "row.archive") + ": " + (s.displayTitle || s.id),
                  onClick: () => runRow(s.id, () => {
                    if (isArchived) {
                      if (isWsArchived) {
                        if (typeof window !== "undefined" && typeof window.alert === "function") {
                          window.alert(t("error.workspaceArchived"));
                        }
                        return;
                      }
                      return onUnarchive(s.id);
                    }
                    return onArchive(s.id);
                  })
                },
                  h("span", { className: "sm-headerBtnIcon" }, HeaderArchiveIcon({ unarchive: isArchived })),
                  h("span", { className: "sm-rowBtnLabel" }, t(isArchived ? "row.unarchive" : "row.archive"))
                )),
                annotationButtons(s.id, s.displayTitle || s.id, t, annotations, "sm-rowBtn", patch => runRow(s.id, () => annotationStore.save(s.id, patch)), () => { setAnnotationAnchor(null); setAnnotationFor(current => current?.id === s.id ? null : s); }, busy),
                renderTip(t("row.move"), h("button", {
                  type: "button",
                  className: "sm-rowBtn sm-rowBtnIcon" + (moveFor && moveFor.id === s.id ? " sm-rowBtnActive" : ""),
                  disabled: busy,
                  "aria-label": t("row.move") + ": " + (s.displayTitle || s.id),
                  onClick: () => { if (moveFor && moveFor.id === s.id) setMoveFor(null); else setMoveFor(s); }
                },
                  h("span", { className: "sm-headerBtnIcon" }, HeaderMoveIcon()),
                  h("span", { className: "sm-rowBtnLabel" }, t("row.move"))
                )),
                renderTip(t(running ? "migrate.running" : migrateLoadingId === s.id ? "busy.processing" : "row.migrate"), h("button", {
                  type: "button",
                  className: "sm-rowBtn sm-rowBtnIcon" + (migrateFor?.id === s.id || migrateLoadingId === s.id ? " sm-rowBtnActive" : ""),
                  disabled: busy || migrating || running,
                  "aria-label": t("row.migrate") + ": " + (s.displayTitle || s.id),
                  "aria-busy": migrateLoadingId === s.id,
                  onClick: () => { void openPresetDialog({ ...s, running }); }
                },
                  h("span", { className: "sm-headerBtnIcon" }, PresetIcon()),
                  h("span", { className: "sm-rowBtnLabel" }, t("row.migrate"))
                )),
                renderTip(t("row.delete"), h("button", {
                  type: "button",
                  className: "sm-rowBtn sm-rowBtnDanger sm-rowBtnIcon" + (confirmFor && confirmFor.id === s.id ? " sm-rowBtnActive" : ""),
                  disabled: busy,
                  "aria-label": t("row.delete") + ": " + (s.displayTitle || s.id),
                  onClick: () => { if (confirmFor && confirmFor.id === s.id) setConfirmFor(null); else setConfirmFor({ ...s, running }); }
                },
                  h("span", { className: "sm-headerBtnIcon" }, HeaderTrashIcon()),
                  h("span", { className: "sm-rowBtnLabel" }, t("row.delete"))
                ))
              )
            )
          )
        );
      };
      const rowsList = rows.length === 0
        ? h("div", { className: "sm-empty" },
            h("span", { className: "sm-emptyIcon" }, EmptyIcon({ size: 28 })),
            h("span", null, allRows.length > 0 ? t("panel.empty.filtered") : filter === "archived" ? t("panel.empty.archived") : t("panel.empty")),
            (allRows.length > 0 && hasViewChanges)
              ? h("button", { type: "button", className: "sm-emptyResetBtn", onClick: resetView }, t("panel.reset"))
              : null
          )
        : h("div", { className: "sm-list" }, rows.map((s, i) => renderRow(s, i)));

      const allWorkspaceRows = useMemo(() => {
        const hasSessionList = Array.isArray(list?.ids);
        const sessionsByWorkspace = new Map();
        for (const ws of workspaces) {
          sessionsByWorkspace.set(ws.id, []);
        }
        if (hasSessionList) {
          for (const s of allRows) {
            const matchedWsIds = rowWorkspaces(s, workspaceIndex);
            for (const wsId of matchedWsIds) {
              const wsList = sessionsByWorkspace.get(wsId);
              if (wsList) wsList.push(s);
            }
          }
        }
        return workspaces.map(ws => {
          const wsSessions = sessionsByWorkspace.get(ws.id) || [];
          const markCounts = marksReady ? { favorite: 0, reviewLater: 0, P1: 0, P2: 0, P4: 0, P5: 0 } : null;
          let sessionCount = 0;
          let latestSessionTime = null;
          if (hasSessionList) {
            sessionCount = wsSessions.length;
            const counted = new Set();
            for (const s of wsSessions) {
              if (markCounts && !s.blank && !counted.has(s.id)) {
                counted.add(s.id);
                const mark = annotationOf(annotations, s.id);
                if (mark.favorite) markCounts.favorite++;
                if (mark.reviewLater) markCounts.reviewLater++;
                if (nonDefaultPriority(mark.priority)) markCounts["P" + mark.priority]++;
              }
              const st = sessionTime(s?.updatedAt) ?? sessionTime(s?.createdAt);
              if (st !== null) {
                if (latestSessionTime === null || st > latestSessionTime) {
                  latestSessionTime = st;
                }
              }
            }
          } else {
            const sids = Array.isArray(ws.sessionIds) ? ws.sessionIds : [];
            const byId = list?.byId || {};
            for (const sid of sids) {
              const s = byId[sid];
              if (s && (s.origin === "subagent" || s.origin === "side" || (s.blank && s.id !== list?.current))) continue;
              sessionCount++;
              const st = sessionTime(s?.updatedAt) ?? sessionTime(s?.createdAt);
              if (st !== null) {
                if (latestSessionTime === null || st > latestSessionTime) {
                  latestSessionTime = st;
                }
              }
            }
          }
          return {
            ...ws,
            sessionCount,
            markCounts,
            latestUpdatedAt: latestSessionTime
          };
        });
      }, [workspaces, allRows, workspaceIndex, list?.ids, list?.byId, list?.current, marksReady, annotations.entries]);

      const matchedWorkspaces = useMemo(() => {
        const needle = wsQuery.trim().toLowerCase();
        const inMatchingGroups = new Set();
        if (needle && groups?.length) {
          for (const section of workspaceSections(allWorkspaceRows, groups, t("group.unassigned"), false)) {
            if (section.name.toLowerCase().includes(needle)) {
              for (const ws of section.rows) inMatchingGroups.add(ws.id);
            }
          }
        }
        const selected = allWorkspaceRows.filter(ws => {
          const isArchived = workspaceArchiveStore.isArchived(ws.id);
          if (wsFilter === "active" && isArchived) return false;
          if (wsFilter === "archived" && !isArchived) return false;
          if (needle) {
            const title = ws.title || ws.name || ws.id;
            const path = ws.path || "";
            const matchesTitle = title.toLowerCase().includes(needle);
            const matchesPath = path.toLowerCase().includes(needle);
            const matchesId = ws.id.toLowerCase().includes(needle);
            if (!matchesTitle && !matchesPath && !matchesId && !inMatchingGroups.has(ws.id)) return false;
          }
          return true;
        });

        if (wsSort === "manual") return selected;
        if (wsSort.startsWith("name-")) {
          const dir = wsSort === "name-asc" ? 1 : -1;
          return selected.map((ws, rank) => {
            const name = (ws.title || ws.name || ws.id || "").toLowerCase();
            return { ws, rank, name };
          }).sort((a, b) => {
            const cmp = a.name.localeCompare(b.name);
            return cmp !== 0 ? dir * cmp : a.rank - b.rank;
          }).map(item => item.ws);
        }

        const direction = wsSort === "updated-asc" ? 1 : -1;
        return selected.map((ws, rank) => ({ ws, rank, time: ws.latestUpdatedAt }))
          .sort((a, b) => {
            if (a.time === b.time) return a.rank - b.rank;
            if (a.time === null) return 1;
            if (b.time === null) return -1;
            return direction * (a.time - b.time);
          })
          .map(item => item.ws);
      }, [allWorkspaceRows, wsQuery, wsFilter, wsSort, archiveVersion, groups, t]);

      const wsSections = useMemo(() => {
        if (!grouped) return [];
        const needle = wsQuery.trim().toLowerCase();
        return workspaceSections(matchedWorkspaces, groups, t("group.unassigned"), wsSort === "manual")
          .filter(section => section.rows.length || (wsFilter === "all" && !needle))
          .map(section => {
            const key = section.group?.groupId || "";
            return { ...section, key, expanded: !!needle || !prefs.closed.includes(key) };
          });
      }, [grouped, groups, matchedWorkspaces, wsQuery, wsFilter, wsSort, prefs, t]);
      // Rendering, Shift ranges, select-all and the actual command share one
      // flattened order. Hidden workspaces and group headers never participate.
      const filteredWorkspaceRows = useMemo(() => grouped
        ? wsSections.flatMap(section => section.expanded ? section.rows : [])
        : matchedWorkspaces, [grouped, wsSections, matchedWorkspaces]);

      const currentWsFilterIds = useMemo(() => filteredWorkspaceRows.map(ws => ws.id), [filteredWorkspaceRows]);
      const visibleWsKey = JSON.stringify(currentWsFilterIds);
      useEffect(() => { setWsLastClickedRank(null); }, [visibleWsKey]);
      useEffect(() => {
        const allowed = new Set(currentWsFilterIds);
        setWsSelectedIds(prev => {
          let changed = false;
          const next = new Set();
          for (const id of prev) if (allowed.has(id)) next.add(id); else changed = true;
          return changed ? next : prev;
        });
      }, [currentWsFilterIds]);

      const toggleWsSelectMode = () => {
        if (wsSelectModeEnabled) {
          setWsSelectModeEnabled(false);
          setWsSelectedIds(new Set());
          setWsLastClickedRank(null);
        } else {
          setWsSelectModeEnabled(true);
        }
      };

      const toggleWsSelect = (id, isRange, rank) => {
        if (wsBulkBusy) return;
        setWsSelectedIds(prev => {
          const next = new Set(prev);
          if (isRange && wsLastClickedRank !== null && typeof rank === "number") {
            const low = Math.min(wsLastClickedRank, rank);
            const high = Math.max(wsLastClickedRank, rank);
            for (let i = low; i <= high; i++) {
              const row = filteredWorkspaceRows[i];
              if (row) next.add(row.id);
            }
          } else {
            if (next.has(id)) next.delete(id); else next.add(id);
          }
          return next;
        });
        setWsLastClickedRank(rank);
      };

      const onWsBulkSelectAll = () => {
        setWsSelectModeEnabled(true);
        setWsSelectedIds(new Set(filteredWorkspaceRows.map(ws => ws.id)));
      };

      const onWsBulkClear = () => {
        setWsSelectedIds(new Set());
        setWsLastClickedRank(null);
      };

      const blockRunningWorkspace = ws => {
        const record = workspaceArchiveStore.getRecord(ws.id);
        if (record?.needsSave || record?.pending?.length) return false;
        const archived = new Set(workspaceSnapshot.archivedSessionIds || []);
        const running = (ws.sessionIds || []).filter(id => !archived.has(id)).map(id => list.byId[id]).find(s => isSessionRunning(s));
        if (!running) return false;
        showNotice(t("workspace.archive.running", { workspace: ws.title || ws.name || ws.id, session: running.displayTitle || running.id }));
        return true;
      };

      const selectedWorkspaces = filteredWorkspaceRows.filter(ws => {
        if (!wsSelectedIds.has(ws.id) || workspaceArchiveStore.isBusy(ws.id)) return false;
        const record = workspaceArchiveStore.getRecord(ws.id);
        return !record?.needsSave && !record?.pending?.length;
      });
      const toArchive = selectedWorkspaces.filter(ws => !workspaceArchiveStore.isArchived(ws.id));
      const toRestore = selectedWorkspaces.filter(ws => workspaceArchiveStore.isArchived(ws.id));
      const runWorkspaceBatch = async (targets, operation) => {
        if (wsBulkBusy || !wsSelectModeEnabled || !targets.length) return;
        setWsBulkBusy(true);
        try {
          const remaining = new Set(wsSelectedIds);
          for (const ws of targets) {
            if (await operation(ws.id)) remaining.delete(ws.id);
          }
          setWsSelectedIds(remaining);
        } catch (err) {
          setError(err?.message || String(err));
        } finally {
          setWsBulkBusy(false);
        }
      };
      const onWsBulkArchive = () => {
        if (toArchive.some(blockRunningWorkspace)) return;
        return runWorkspaceBatch(toArchive, id => executeArchiveWorkspace(id, { allWorkspaces: workspaces, t }));
      };
      const onWsBulkUnarchive = () => runWorkspaceBatch(toRestore, id => executeUnarchiveWorkspace(id, { t }));

      const hasWsViewChanges = wsQuery !== "" || wsFilter !== "all" || wsSort !== "updated-desc";
      const resetWsView = () => {
        setWsQuery(""); setWsFilter("all"); setWsSort("updated-desc");
        if (grouped && prefs.manual) savePrefs({ manual: false });
      };
      const wsIsEn = typeof t === "function" && (t("workspace.filter.all") === "All" || t("marks.favorite") === "Favorite");

      const canOrder = wsFilter === "all" && !wsQuery.trim();
      const openGroup = (mode, props = {}) => {
        if (!groupState || wsBulkBusy || workspacesError) return;
        setGroupDraft({ mode, revision: groupState.revision, canOrder, ...props });
      };
      const assignWorkspaces = selected => {
        if (!selected.length || !groups) return;
        if (!groups.length) return openGroup("create", { ids: selected.map(ws => ws.id) });
        const single = selected.length === 1 ? selected[0] : null;
        const group = single && groups.find(g => g.workspaceIds.includes(single.id));
        openGroup("assign", { ids: selected.map(ws => ws.id), group,
          title: single && (single.title || single.name || single.id),
          canOrder: canOrder && grouped && wsSort === "manual" });
      };
      const groupMenu = (label, onClick, disabled = false) => renderTip(label, h("button", {
        type: "button", className: "sm-groupMenu", "aria-label": label, disabled: disabled || wsBulkBusy || !!workspacesError,
        onClick
      }, h(HeaderEllipsisIcon, { size: 16 })));

      const renderWorkspaceRow = (ws, rank) => {
        const isArchived = workspaceArchiveStore.isArchived(ws.id);
        const isBusy = workspaceArchiveStore.isBusy(ws.id);
        const title = ws.title || ws.name || ws.id;
        const path = ws.path || "";
        const sessionCount = typeof ws.sessionCount === "number" ? ws.sessionCount : (Array.isArray(ws.sessionIds) ? ws.sessionIds.length : 0);
        const timeFormatted = ws.latestUpdatedAt !== null
          ? t("workspace.lastUpdated", { time: formatRelative(ws.latestUpdatedAt, now) })
          : "—";

        const isWsSelected = wsSelectedIds.has(ws.id);
        const checkbox = (wsSelectedIds.size === 0 && !wsSelectModeEnabled)
          ? null
          : h("label", { className: "sm-bulkRowCheckbox", onClick: (e) => e.stopPropagation() },
              h("input", {
                type: "checkbox",
                checked: isWsSelected,
                disabled: isBusy || wsBulkBusy,
                "aria-label": t("bulk.checkbox.aria", { title: title }),
                onChange: (e) => toggleWsSelect(ws.id, e.shiftKey === true || e.nativeEvent?.shiftKey === true, rank)
              })
            );

        const handleToggleArchive = () => {
          if (isBusy || wsBulkBusy) return;
          if (isArchived) return executeUnarchiveWorkspace(ws.id, { t });
          if (!blockRunningWorkspace(ws)) return executeArchiveWorkspace(ws.id, { allWorkspaces: workspaces, t });
        };
        const record = workspaceArchiveStore.getRecord(ws.id);
        const retryLabel = !isBusy
          ? (record?.needsSave ? "workspace.save.retry" : record?.pending?.length ? "workspace.restore.retry" : null)
          : null;
        const archiveLabel = t(isArchived ? "row.unarchive" : "row.archive");
        const archiveButton = retryLabel ? h("button", {
          type: "button", className: "sm-workspaceRetry", disabled: wsBulkBusy,
          onClick: () => record.needsSave ? retryWorkspaceSave(record, t) : executeUnarchiveWorkspace(ws.id, { t })
        }, t(retryLabel)) : renderTip(archiveLabel, h("button", {
          type: "button", className: "sm-rowBtn sm-rowBtnIcon sm-workspaceArchive" + (isArchived ? " sm-markIcon sm-markOn" : ""),
          "aria-label": archiveLabel + ": " + title, "aria-busy": isBusy || undefined,
          disabled: isBusy || wsBulkBusy, onClick: handleToggleArchive
        }, h("span", { className: "sm-headerBtnIcon" }, h(WorkspaceArchiveIcon, { unarchive: isArchived, loading: isBusy })),
        h("span", { className: "sm-rowBtnLabel" }, archiveLabel)));

        const inherited = hiddenByGroup.has(ws.id);
        const hidden = hiddenWorkspaces.has(ws.id) || inherited || isArchived;
        const visibilityBlocked = inherited || isArchived || isBusy || wsBulkBusy;
        const visibilityLabel = t(isArchived ? "workspace.visibility.archived" : inherited ? "workspace.visibility.group"
          : hidden ? "workspace.visibility.show" : "workspace.visibility.hide", { name: title });
        const visibilityButton = renderTip(visibilityLabel, h("button", {
          type: "button", className: "sm-groupMenu sm-workspaceVisibility" + (hidden ? " sm-hiddenGroup" : ""),
          "aria-label": visibilityLabel, "aria-disabled": visibilityBlocked,
          onClick: () => { if (!visibilityBlocked) sidebarVisibility.toggleWorkspace(ws.id); }
        }, h(SidebarVisibilityIcon, { hidden })));

        return h("div", {
          key: ws.id,
          "data-workspace-id": ws.id,
          className: "sm-row sm-workspaceRow" + (isArchived ? " sm-rowArchived" : "") + (isWsSelected ? " sm-rowBulkSelected" : "")
        },
          h("div", { className: "sm-rowCheckboxSlot" + ((wsSelectedIds.size > 0 || wsSelectModeEnabled) ? " sm-rowCheckboxSlot-visible" : "") }, checkbox),
          h("div", { className: "sm-rowMain" },
            h("div", { className: "sm-rowTitle", title: path || title },
              h("button", { type: "button", className: "sm-rowTitleButton sm-workspaceTitle",
                disabled: wsBulkBusy, onClick: () => {
                  setShowBlanks(false);
                  setWorkspaceFilter(workspaceValue(ws.id));
                  setPanelTab("sessions");
                } }, title),
              isArchived ? h("span", { className: "sm-badge sm-badgeArchived" }, t("workspace.badge.archived")) : null
            ),
            h("div", { className: "sm-rowSecondary" },
              h("div", { className: "sm-rowMeta" },
                t("workspace.sessions", { count: sessionCount }) +
                " · " +
                timeFormatted
              ),
              workspaceMarks(ws.markCounts, t)
            )
          ),
          h("div", { className: "sm-rowActions sm-workspaceRowActions" },
            archiveButton,
            visibilityButton,
            groupMenu(t("group.changeOne", { name: title }), () => assignWorkspaces([ws]), !groupState)
          )
        );
      };
      const groupVisibility = group => {
        const hidden = hiddenGroups.has(group.groupId);
        const label = t(hidden ? "group.show" : "group.hide", { name: group.name });
        return renderTip(label, h("button", {
          type: "button", className: "sm-groupMenu sm-groupVisibility" + (hidden ? " sm-hiddenGroup" : ""),
          "aria-label": label, disabled: wsBulkBusy || !!workspacesError || (!group.workspaceIds.length && !hidden),
          onClick: () => sidebarVisibility.toggleGroup(group)
        }, h(SidebarVisibilityIcon, { hidden })));
      };
      const renderSections = () => {
        let rank = 0;
        return wsSections.map(({ key, group, name, rows: members, expanded }) =>
          h(React.Fragment, { key: "section-" + key },
            h("div", { className: "sm-groupHeader" },
              h("button", {
                type: "button", className: "sm-groupToggle", "aria-expanded": expanded,
                disabled: !!wsQuery.trim() || wsBulkBusy, title: name,
                onClick: () => savePrefs({ closed: expanded ? [...prefs.closed, key] : prefs.closed.filter(id => id !== key) })
              }, h("svg", { width: 14, height: 14, viewBox: "0 0 16 16", fill: "none", "aria-hidden": true },
                h("path", { d: "m6 3 5 5-5 5", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round", strokeLinejoin: "round" })),
              h("span", null, name), h("small", null, members.length),
              group && hiddenGroups.has(key) ? h("span", { className: "sm-hiddenGroupLabel" }, t("group.hidden")) : null),
              group ? groupVisibility(group) : null,
              group ? groupMenu(t("group.editName", { name }), () => openGroup("edit", { group })) : null
            ),
            expanded && (members.length ? members.map(ws => renderWorkspaceRow(ws, rank++))
              : h("div", { className: "sm-emptyGroup" }, t("group.empty")))
          ));
      };
      const workspaceRowsList = grouped && wsSections.length
        ? h("div", { className: "sm-list sm-groupList" }, renderSections())
        : filteredWorkspaceRows.length === 0
        ? h("div", { className: "sm-empty" },
            h("span", { className: "sm-emptyIcon" }, EmptyIcon({ size: 28 })),
            h("span", null, allWorkspaceRows.length > 0 ? t("workspace.empty.filtered") : t("workspace.empty")),
            (allWorkspaceRows.length > 0 && hasWsViewChanges)
              ? h("button", { type: "button", className: "sm-emptyResetBtn", onClick: resetWsView }, t("workspace.reset"))
              : null
          )
        : h("div", { className: "sm-list" }, filteredWorkspaceRows.map((ws, rank) => renderWorkspaceRow(ws, rank)));

      const onPanelClose = () => {
        if (busyId !== null || wsBulkBusy) return;
        presetPreparation.close();
        setConfirmFor(null);
        setMoveFor(null);
        setMigrateFor(null);
        onClose();
      };
      // Esc is handled at window level (issue #7): the original layer-
      // bound onKeyDown was unreachable when focus stayed on the sidebar
      // toggle button that opened the panel -- that button is a sibling
      // of the panel layer, so keydown never bubbles into the panel
      // subtree. The state ref lets the listener see the latest values
      // without re-subscribing on every render. The panel listener
      // returns early when any inner dialog is open so the child
      // dialog's own window listener gets the first shot at Esc.
      const panelRef = useRef(null);
      const escStateRef = useRef({});
      escStateRef.current = {
        busyId,
        confirmFor,
        moveFor,
        migrateFor,
        annotationFor,
        bulkPreview,
        bulkProgress,
        bulkResult,
        bulkBusy,
        bulkTagDraft,
        bulkPresetDraft,
        wsBulkBusy,
        showArchive() {
          resetView();
          setPanelTab("sessions");
          setFilter("archived");
          clearSelection();
          setSelectModeEnabled(false);
          setWsSelectedIds(new Set());
          setWsSelectModeEnabled(false);
          setWsLastClickedRank(null);
        },
        onPanelClose
      };
      useEffect(() => {
        if (!open) return;
        const show = () => {
          const s = escStateRef.current;
          if (s.busyId !== null || s.wsBulkBusy || s.bulkBusy || s.annotationFor || s.confirmFor
            || s.moveFor || s.migrateFor || s.bulkPreview || s.bulkProgress || s.bulkResult
            || s.bulkTagDraft || s.bulkPresetDraft || activeDialogZStack.length) return;
          s.showArchive();
        };
        panelStore.archiveListeners.add(show);
        return () => panelStore.archiveListeners.delete(show);
      }, [open]);
      useEffect(() => {
        if (!open) return;
        const handler = (e) => {
          if (e.key !== "Escape") return;
          if (e.defaultPrevented) return;
          if (e.isComposing || e.keyCode === 229) return;
          const s = escStateRef.current;
          if (s.busyId !== null || s.wsBulkBusy || s.bulkBusy) return;
          if (s.confirmFor || s.moveFor || s.migrateFor || s.annotationFor || s.bulkPreview || s.bulkProgress || s.bulkResult || s.bulkTagDraft || s.bulkPresetDraft) return;
          if (typeof updateStore !== "undefined" && updateStore && typeof updateStore.getSnapshot === "function" && (updateStore.getSnapshot()?.dialogOpen || updateStore.getSnapshot()?.settingsDialogOpen)) return;
          if (activeDialogZStack && activeDialogZStack.length > 0) return;
          e.preventDefault();
          e.stopPropagation();
          s.onPanelClose();
          // Esc after a keyboard-driven close leaves the originally-
          // focused trigger button (sidebar toggle / row button) with
          // :focus-visible still active -- blur it so no focus ring
          // lingers after the panel closes. Mouse-driven closes are
          // not affected: :focus-visible only activates for keyboard
          // focus, so the ring never shows in that path.
          const ae = document.activeElement;
          if (ae && typeof ae.blur === "function" && ae !== document.body) ae.blur();
        };
        window.addEventListener("keydown", handler);
        const mountTime = Date.now();
        const clickHandler = (e) => {
          if (Date.now() - mountTime < 50) return;
          if (e.defaultPrevented) return;
          const s = escStateRef.current;
          if (s.busyId !== null || s.wsBulkBusy || s.bulkBusy) return;
          if (s.annotationFor !== null) return;
          if (s.confirmFor || s.moveFor || s.migrateFor) return;
          if (s.bulkPreview || s.bulkProgress || s.bulkResult || s.bulkTagDraft || s.bulkPresetDraft) return;
          if (typeof updateStore !== "undefined" && updateStore && typeof updateStore.getSnapshot === "function" && (updateStore.getSnapshot()?.dialogOpen || updateStore.getSnapshot()?.settingsDialogOpen)) return;
          if (activeDialogZStack && activeDialogZStack.length > 0) return;
          const panel = panelRef.current;
          // Resetting filters can unmount the clicked button before the event reaches window.
          if (panel && (e.composedPath?.().includes(panel) || panel.contains?.(e.target))) return;
          if (e.target && typeof e.target.closest === "function") {
            if (e.target.closest(".sm-nativeDialog, .sm-panelDialog, .sm-bulkDialog, .sm-annotationDialog, .sm-annotationSurface, .sm-tooltip, .sm-footerBtn, .sm-archiveShortcut")) return;
          }
          s.onPanelClose();
        };
        window.addEventListener("click", clickHandler);
        return () => {
          window.removeEventListener("keydown", handler);
          window.removeEventListener("click", clickHandler);
        };
      }, [open]);
      // The panel is a document-level floating window, so it is portaled into
      // the plugin's overlay root like every other dialog here (issue #28).
      // Rendering it inside the sidebar slot confined it: the sidebar -- and,
      // with a translucent theme, any ancestor carrying transform / filter /
      // backdrop-filter / contain -- becomes the containing block for
      // `position:fixed`, so the panel was clipped by that subtree and its
      // z-index only competed inside that subtree's stacking context. The
      // conversation area then painted over it (overlapping text, clicks
      // landing on the conversation instead of the panel).
      // The `sm-overlayLayer` wrapper is required too: the overlay root is
      // `pointer-events:none`, and `.sm-overlayLayer>*{pointer-events:auto}` is
      // the hook that makes its direct child -- and therefore the panel inside
      // it -- interactive again.
      const panelModal = renderInOverlay(h("div", {
        className: "sm-overlayLayer"
      },
        h("div", {
          className: "sm-nativeDialogLayer",
          role: "presentation"
        },
        h("section", {
          ref: panelRef,
          className: "sm-nativeDialog sm-panelDialog",
          role: "dialog",
          "aria-modal": "true",
          "aria-labelledby": "sm-panel-dialog-title"
        },
          h("div", { className: "sm-nativeDialogHeader" },
            h("div", { className: "sm-panelHeaderLeft" },
              renderTip(updateState.status === "available"
                ? t("panel.update.badge")
                : updateState.status === "checking"
                  ? t("update.checking")
                  : updateState.status === "done"
                    ? updateDoneMessage(t, updateState)
                    : updateState.status === "error"
                      ? (updateState.error || t("update.error"))
                      : t("panel.update.title"),
              h("a", {
                role: "button",
                tabIndex: 0,
                className: "sm-panelHeaderGithub sm-panelHeaderWhale" + (updateState.status === "available" ? " sm-hasUpdate" : ""),
                "aria-label": updateState.status === "available"
                  ? t("panel.update.badge")
                  : updateState.status === "checking"
                    ? t("update.checking")
                    : t("panel.update.title"),
                onClick: (e) => {
                  if (e && typeof e.preventDefault === "function") e.preventDefault();
                  if (updateState.status === "available" || updateState.status === "done" || updateState.status === "updating") {
                    updateStore.openDialog();
                  } else {
                    updateStore.openDialog();
                    updateStore.checkForUpdate({ manual: true, silent: false, openDialog: true });
                  }
                },
                onKeyDown: (e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    if (e && typeof e.preventDefault === "function") e.preventDefault();
                    if (updateState.status === "available" || updateState.status === "done" || updateState.status === "updating") {
                      updateStore.openDialog();
                    } else {
                      updateStore.openDialog();
                      updateStore.checkForUpdate({ manual: true, silent: false, openDialog: true });
                    }
                  }
                }
              },
                h(NpmIcon, { size: 16 }),
                updateState.status === "available" ? h("span", { className: "sm-updateDot", "aria-hidden": "true" }) : null,
                updateState.status === "checking" ? h("span", { className: "sm-updateSpinner", "aria-hidden": "true" }) : null
              )),
            ),
            h("h2", { id: "sm-panel-dialog-title", className: "sm-nativeDialogTitle sm-visuallyHidden" }, t("panel.title")),
            h("nav", { className: "sm-panelNav", "aria-label": t("panel.tab.sessions") || "页面切换" },
              h("button", {
                type: "button",
                role: "tab",
                "aria-selected": panelTab === "sessions",
                className: "sm-panelNavTab" + (panelTab === "sessions" ? " sm-on" : ""),
                onClick: () => setPanelTab("sessions")
              }, t("panel.tab.sessions")),
              h("button", {
                type: "button",
                role: "tab",
                "aria-selected": panelTab === "workspaces",
                className: "sm-panelNavTab" + (panelTab === "workspaces" ? " sm-on" : ""),
                onClick: () => setPanelTab("workspaces")
              }, t("panel.tab.workspaces"))
            ),
            h("div", { className: "sm-nativeDialogHeaderActions" },
              renderTip(t("panel.close") || "关闭", h("button", {
                type: "button",
                className: "sm-panelHeaderClose",
                disabled: busyId !== null || migrating || wsBulkBusy,
                onClick: onPanelClose,
                "aria-label": t("panel.close")
              }, h(CloseIcon, { size: 14 })))
            )
          ),
          h("div", { className: "sm-panel" },
            panelTab === "workspaces" ? h(React.Fragment, null,
              h("div", { className: "sm-panelTools" },
                h("div", { className: "sm-groupToolbar" },
                  h("div", { className: "sm-searchWrap" },
                    h("span", { className: "sm-searchIcon" }, SearchIcon({ size: 14 })),
                    h("input", {
                      type: "search", className: "sm-queryInput", value: wsQuery,
                      placeholder: t(groups?.length ? "group.search" : "workspace.search"), "aria-label": t("workspace.search"), autoComplete: "off",
                      onChange: event => setWsQuery(event.target.value)
                    }),
                    wsQuery ? h("button", {
                      type: "button", className: "sm-searchClear", "aria-label": t("panel.search.clear"),
                      onClick: () => setWsQuery("")
                    }, h(CloseIcon, { size: 12 })) : null
                  ),
                  groups?.length ? groupViewToggle(t, grouped, showGroups) : null,
                  groupState ? h("button", {
                    type: "button", className: "sm-filterBtn sm-newGroup", disabled: wsBulkBusy || !!workspacesError,
                    onClick: () => openGroup("create", { ids: filteredWorkspaceRows.filter(ws => wsSelectedIds.has(ws.id)).map(ws => ws.id) })
                  }, t("group.create")) : null
                ),
                groupState === null ? h("div", { className: "sm-workspaceNotice", role: "alert" },
                  t("group.failed"), h("button", { type: "button", className: "sm-resetFilters",
                    onClick: () => setWorkspaceRefresh(n => n + 1) }, t("panel.workspace.retry"))) : null,
                h("div", { className: "sm-markFilters sm-wsFilters" },
                  h("div", { className: "sm-markFiltersGroup" },
                    h("button", {
                      type: "button", key: "all",
                      className: "sm-filterBtn" + (wsFilter === "all" ? " sm-on" : ""),
                      "aria-pressed": wsFilter === "all",
                      onClick: () => setWsFilter("all")
                    }, t("workspace.filter.all")),
                    h("button", {
                      type: "button", key: "active",
                      className: "sm-filterBtn" + (wsFilter === "active" ? " sm-on" : ""),
                      "aria-pressed": wsFilter === "active",
                      onClick: () => setWsFilter("active")
                    }, t("workspace.filter.active")),
                    h("button", {
                      type: "button", key: "archived",
                      className: "sm-filterBtn" + (wsFilter === "archived" ? " sm-on" : ""),
                      "aria-pressed": wsFilter === "archived",
                      onClick: () => setWsFilter("archived")
                    }, t("workspace.filter.archived")),
                    h("div", { className: "sm-viewField sm-wsSortField" },
                      h("select", {
                        className: "sm-viewSelect sm-wsSortSelect" + (wsIsEn ? " sm-wsSortSelect-en" : ""), "aria-label": t("panel.sort"), value: wsSort,
                        onMouseDown: e => e.stopPropagation(),
                        onClick: e => e.stopPropagation(),
                        onChange: event => {
                          const value = event.target.value;
                          setWsSort(value);
                          if (grouped) savePrefs({ manual: value === "manual" });
                        }
                      },
                        h("option", { value: "updated-desc" }, t("workspace.sort.updated-desc")),
                        h("option", { value: "updated-asc" }, t("workspace.sort.updated-asc")),
                        h("option", { value: "name-asc" }, t("workspace.sort.name-asc")),
                        h("option", { value: "name-desc" }, t("workspace.sort.name-desc")),
                        grouped ? h("option", { value: "manual" }, t("group.manual")) : null
                      )
                    )
                  ),
                  h("div", { className: "sm-markFiltersSpacer" }),
                  h("div", { className: "sm-markFiltersGroup sm-wsFiltersBulk" + (wsSelectModeEnabled ? " sm-wsSelecting" : "") },
                    h("button", {
                      type: "button",
                      className: "sm-filterBtn" + (wsSelectModeEnabled ? " sm-on" : ""),
                      disabled: busyId !== null || migrating || wsBulkBusy,
                      "aria-pressed": wsSelectModeEnabled,
                      "aria-label": t(wsSelectModeEnabled ? "panel.selectMode.exit" : "panel.selectMode.aria"),
                      onClick: toggleWsSelectMode
                    }, wsSelectModeEnabled ? t("panel.selectMode.exit") : t("panel.selectMode")),
                    h("button", {
                      type: "button",
                      className: "sm-filterBtn sm-bulkSelectBtn",
                      disabled: filteredWorkspaceRows.length === 0 || wsSelectedIds.size === filteredWorkspaceRows.length || wsBulkBusy,
                      onClick: onWsBulkSelectAll,
                      "aria-label": t("bulk.selectAllFiltered")
                    }, t("bulk.selectAllFiltered")),
                    h("button", {
                      type: "button",
                      className: "sm-filterBtn sm-bulkSelectBtn",
                      disabled: wsSelectedIds.size === 0 || wsBulkBusy,
                      onClick: onWsBulkClear,
                      "aria-label": t("bulk.clear")
                    }, t("bulk.clear")),
                    h("button", {
                      type: "button",
                      className: "sm-filterBtn",
                      disabled: !wsSelectModeEnabled || !toArchive.length || wsBulkBusy,
                      onClick: onWsBulkArchive,
                      "aria-label": t("workspace.bulk.archive")
                    }, t("workspace.bulk.archive")),
                    h("button", {
                      type: "button",
                      className: "sm-filterBtn",
                      disabled: !wsSelectModeEnabled || !toRestore.length || wsBulkBusy,
                      onClick: onWsBulkUnarchive,
                      "aria-label": t("workspace.bulk.unarchive")
                    }, t("workspace.bulk.unarchive")),
                    groups?.length && wsSelectModeEnabled ? h("button", {
                      type: "button", className: "sm-filterBtn", disabled: wsBulkBusy || !wsSelectedIds.size || !!workspacesError,
                      onClick: () => assignWorkspaces(filteredWorkspaceRows.filter(ws => wsSelectedIds.has(ws.id)))
                    }, t("group.change")) : null
                  )
                ),
                h("div", { className: "sm-resultSummary" },
                  h("span", { role: "status", "aria-live": "polite", "aria-atomic": "true" },
                    (wsSelectModeEnabled || wsSelectedIds.size > 0)
                      ? t("bulk.selectedFiltered", { selected: wsSelectedIds.size, filtered: filteredWorkspaceRows.length })
                      : t("workspace.count", { shown: filteredWorkspaceRows.length, total: allWorkspaceRows.length })
                  ),
                  hasWsViewChanges ? h("button", { type: "button", className: "sm-resetFilters", onClick: resetWsView }, t("workspace.reset")) : null
                ),
                (workspacesLoading && workspaces.length === 0) ? h("div", { className: "sm-workspaceNotice", role: "status" }, t("panel.workspace.loading")) : null,
                workspacesError ? h("div", { className: "sm-workspaceNotice", role: "alert" },
                  h("span", null, t("panel.workspace.error", { message: workspacesError })),
                  h("button", { type: "button", className: "sm-resetFilters", onClick: () => setWorkspaceRefresh(value => value + 1) }, t("panel.workspace.retry"))
                ) : null
              ),
              error ? h("div", { className: "sm-error", role: "alert" }, t("error.operation", { message: error })) : null,
              workspaceRowsList
            ) : h(React.Fragment, null,
              h("div", { className: "sm-panelTools" },
                h("div", { className: "sm-searchWrap" },
                  h("span", { className: "sm-searchIcon" }, SearchIcon({ size: 14 })),
                  h("input", {
                    type: "search", className: "sm-queryInput", disabled: showBlanks, value: showBlanks ? "" : query,
                    placeholder: t("panel.search"), "aria-label": t("panel.search"), autoComplete: "off",
                    onChange: event => setQuery(event.target.value)
                  }),
                  !showBlanks && query ? h("button", {
                    type: "button", className: "sm-searchClear", "aria-label": t("panel.search.clear"),
                    onClick: () => setQuery("")
                  }, h(CloseIcon, { size: 12 })) : null
                ),
                h("div", { className: "sm-panelSelects" },
                  h("div", { className: "sm-viewField" },
                    h("span", null, t("panel.workspace")),
                    h("select", {
                      className: "sm-viewSelect", "aria-label": t("panel.workspace"), value: workspaceFilter,
                      disabled: workspacesLoading || workspacesError !== null,
                      onMouseDown: e => e.stopPropagation(),
                      onClick: e => e.stopPropagation(),
                      onChange: event => setWorkspaceFilter(event.target.value)
                    },
                      h("option", { value: "all" }, t("panel.workspace.all")),
                      h("option", { value: "ungrouped" }, t(groups?.length ? "group.noWorkspace" : "panel.workspace.ungrouped")),
                      workspaces.map(workspace => h("option", { key: workspace.id, value: workspaceValue(workspace.id), title: workspace.path || workspace.id }, workspace.title || workspace.name || workspace.id))
                    )
                  ),
                  h("div", { className: "sm-viewField" },
                    h("span", null, t("panel.sort")),
                    h("select", {
                      className: "sm-viewSelect", "aria-label": t("panel.sort"), value: sortOrder, disabled: showBlanks,
                      onMouseDown: e => e.stopPropagation(),
                      onClick: e => e.stopPropagation(),
                      onChange: event => setSortOrder(event.target.value)
                    }, SORT_ORDERS.map(value => h("option", { key: value, value, disabled: value === "priority" && !marksReady }, t(value === "priority" ? "marks.sort" : "panel.sort." + value))))
                  ),
                  h("div", { className: "sm-viewField" },
                    h("span", null, t("marks.tags")),
                    h("select", {
                      className: "sm-viewSelect", "aria-label": t("marks.filter.tags"), value: showBlanks ? "all" : tagFilter, disabled: showBlanks || !marksReady,
                      onMouseDown: e => e.stopPropagation(),
                      onClick: e => e.stopPropagation(),
                      onChange: e => setTagFilter(e.target.value)
                    },
                      h("option", { value: "all" }, t("marks.tags.all")), h("option", { value: "none" }, t("marks.tags.none")),
                      availableTags.map(([key, tag]) => h("option", { key, value: "tag:" + key }, tag)),
                      tagFilter.startsWith("tag:") && !availableTags.some(([key]) => "tag:" + key === tagFilter) ? h("option", { value: tagFilter }, t("marks.tags.missing", { tag: tagFilter.slice(4) })) : null
                    )
                  ),
                  h("div", { className: "sm-viewField" },
                    h("span", null, t("marks.priority")),
                    h("select", {
                      className: "sm-viewSelect", "aria-label": t("marks.filter.priority"), value: showBlanks ? "all" : priorityFilter, disabled: showBlanks || !marksReady,
                      onMouseDown: e => e.stopPropagation(),
                      onClick: e => e.stopPropagation(),
                      onChange: e => setPriorityFilter(e.target.value)
                    },
                      h("option", { value: "all" }, t("marks.priority.all")),
                      [1,2,3,4,5].map(value => h("option", { key: value, value: String(value) }, t("marks.priority." + value)))
                    )
                  )
                ),
                h("div", { className: "sm-markFilters" },
                  h("div", { className: "sm-markFiltersGroup" },
                    h("div", { className: "sm-segmentedGroup", role: "group" },
                      filterBtn("all", t("panel.filter.all")),
                      filterBtn("active", t("panel.filter.active")),
                      filterBtn("archived", t("panel.filter.archived"))
                    ),
                    h("button", {
                      type: "button",
                      className: "sm-filterBtn sm-filterAccent" + (runFilterActive ? " sm-on" : ""),
                      "data-sm-run-labels": runFilterLabels.join("\n"),
                      title: runFilterHint, disabled: showBlanks,
                      "aria-label": runFilterHint,
                      onClick: () => setRunFilter(value => NEXT_RUN_FILTER[value])
                    }, h("span", null, runFilterActive ? runFilterStatus : runFilterLabels[0])),
                    h("button", { type: "button", className: "sm-filterBtn sm-filterAccent sm-markFilterToggle" + (!showBlanks && onlyFavorite ? " sm-on" : ""), "aria-label": t("marks.filter.favorite.aria"), "aria-pressed": !showBlanks && onlyFavorite, disabled: showBlanks || !marksReady, onClick: () => setOnlyFavorite(value => !value) },
                      h("span", { className: "sm-filterBtnIcon" }, HeaderStarIcon({ filled: !showBlanks && onlyFavorite })),
                      h("span", null, t("marks.filter.favorite"))
                    ),
                    h("button", { type: "button", className: "sm-filterBtn sm-filterAccent sm-markFilterToggle" + (!showBlanks && onlyReview ? " sm-on" : ""), "aria-label": t("marks.filter.review.aria"), "aria-pressed": !showBlanks && onlyReview, disabled: showBlanks || !marksReady, onClick: () => setOnlyReview(value => !value) },
                      h("span", { className: "sm-filterBtnIcon" }, HeaderClockIcon({ active: !showBlanks && onlyReview })),
                      h("span", null, t("marks.filter.review"))
                    ),
                    canInspectSessions ? h("button", {
                      type: "button", className: "sm-filterBtn sm-filterAccent sm-markFilterToggle" + (showBlanks ? " sm-on" : ""),
                      "aria-pressed": showBlanks, title: t("blank.count", { count: hiddenBlanks.length }),
                      disabled: busyId !== null || migrating || bulkBusy || workspacesLoading || !!workspacesError,
                      onClick: showBlanks ? () => setShowBlanks(false) : openBlankView
                    }, h("span", { className: "sm-filterBtnIcon" }, EmptyIcon({ size: 14 })),
                      h("span", null, t("blank.filter"))) : null
                  ),
                  h("div", { className: "sm-markFiltersSpacer" }),
                  h("div", { className: "sm-markFiltersGroup" },
                    h("button", {
                      type: "button",
                      "data-sm-exit-label": t("panel.selectMode.exit"),
                      className: "sm-filterBtn" + (selectModeEnabled ? " sm-on" : ""),
                      disabled: showBlanks || busyId !== null || migrating || bulkBusy,
                      "aria-pressed": selectModeEnabled,
                      "aria-label": t(selectModeEnabled ? "panel.selectMode.active.aria" : "panel.selectMode.aria"),
                      onClick: toggleSelectMode
                    }, h("span", null, t(selectModeEnabled ? "panel.selectMode.exit" : "panel.selectMode")))
                  )
                ),
                h("div", { className: "sm-resultSummary" },
                  h("span", { role: "status", "aria-live": "polite", "aria-atomic": "true" },
                    showBlanks ? t("blank.count", { count: hiddenBlanks.length })
                      : t("panel.count", { shown: rows.length, total: allRows.length })),
                  hasViewChanges ? h("button", { type: "button", className: "sm-emptyResetBtn", onClick: resetView }, t("panel.reset")) : null
                ),
                annotations.loading && !annotations.loaded ? h("div", { className: "sm-workspaceNotice", role: "status" }, t("marks.loading")) : null,
                annotations.error ? h("div", { className: "sm-workspaceNotice", role: "alert" }, t("marks.error", { message: annotations.error }), h("button", { type: "button", className: "sm-resetFilters", onClick: () => annotationStore.load(true) }, t("marks.retry"))) : null,
                !showBlanks && creationTimeUnavailable && !(workspacesLoading && workspaces.length === 0) ? h("div", { className: "sm-workspaceNotice", role: "status" }, t("panel.sort.unavailable")) : null,
                (!showBlanks && workspacesLoading && workspaces.length === 0) ? h("div", { className: "sm-workspaceNotice", role: "status" }, t("panel.workspace.loading")) : null,
                workspacesError ? h("div", { className: "sm-workspaceNotice", role: "alert" },
                  h("span", null, t("panel.workspace.error", { message: workspacesError })),
                  h("button", { type: "button", className: "sm-resetFilters", onClick: () => setWorkspaceRefresh(value => value + 1) }, t("panel.workspace.retry"))
                ) : null
              ),
              error ? h("div", { className: "sm-error", role: "alert" }, t("error.operation", { message: error })) : null,
              (selectedIds.size > 0 || selectModeEnabled) ? h(BulkActionBar, {
                t, selectedCount: selectedIds.size, filteredCount: rows.length, busy: bulkBusy,
                onSelectAll: selectAllFiltered, onClear: clearSelection,
                onAction: onBulkAction,
                onOpenTagDialog: onBulkTagsAdd,
                onOpenPriorityDialog: onBulkPriority,
                onOpenMoveDialog: onBulkMove,
                onOpenPresetDialog: onBulkPreset,
                onOpenModelDialog: onBulkModel
              }) : null,
              !showBlanks ? rowsList : hiddenBlanks.length
                ? h(BlankSessions, { key: blankScope, t, rows: hiddenBlanks,
                    canClean, busy: bulkBusy || !!busyId || workspacesLoading || !!blankDraft, onPreview: setBlankDraft, onOpen,
                    onRecheck: () => setOccupancyRefresh(n => n + 1) })
                : !workspacesError && !workspacesLoading ? h("div", { className: "sm-empty" }, t("blank.empty")) : null
            )
          ),
          h("div", { className: "sm-panelFooter" },
            renderTip(t("panel.settings.title"), h("button", {
              type: "button",
              className: "sm-panelHeaderGithub sm-panelFooterSettings",
              "aria-label": t("panel.settings.title"),
              onClick: () => updateStore.openSettingsDialog()
            }, h(SettingsIcon, { size: 16 })), "top"),
            canInspectSessions && panelTab === "sessions" ? h("button", { className: "sm-inspectBtn", type: "button",
              disabled: busyId !== null || bulkBusy || workspacesLoading || !!workspacesError, onClick: () => setInspecting(true)
            }, t("inspect.title")) : null,
            renderTip(t("panel.github.title"), h("a", {
              href: "https://github.com/hkkz9522/dsh-session-manager",
              target: "_blank",
              rel: "noopener noreferrer",
              className: "sm-panelHeaderGithub",
              "aria-label": t("panel.github.title")
            },
              h("svg", { viewBox: "0 0 16 16", width: 16, height: 16, "aria-hidden": "true" },
                h("path", {
                  fill: "currentColor",
                  d: "M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8z"
                })
              )
            ), "top")
          )
        )
      )));

      const deleteDialog = confirmFor === null ? null : h(ConfirmDialog, {
        open: true,
        onClose: () => { if (busyId === null) setConfirmFor(null); },
        title: t("confirm.delete.title"),
        description: (confirmFor.displayTitle && t("confirm.delete.desc", { title: confirmFor.displayTitle })) || "",
        ...deleteWarningProps(t, confirmPreviewState, confirmFor.running),
        confirmDisabled: confirmPreviewState.loading || Boolean(confirmPreviewState.error),
        confirmLabel: t("confirm.delete.confirm"),
        cancelLabel: t("confirm.cancel"),
        busy: busyId !== null,
        danger: true,
        onCancel: () => { if (busyId === null) setConfirmFor(null); },
        onConfirm: () => {
          if (confirmPreviewState.loading || confirmPreviewState.error) return;
          const target = confirmFor;
          setConfirmFor(null);
          runRow(target.id, () => onRemove(target.id, confirmPreviewState.previewToken));
        }
      });
      const moveDialog = moveFor === null ? null : h(MoveDialog, {
        open: true,
        onClose: () => { if (busyId === null) setMoveFor(null); },
        /* Forward the locale function so the inner labels (e.g. confirm.move.select, confirm.move.empty) get translated; without this they render as raw keys. (issue #17.2) */
        t: t,
        title: t("confirm.move.title"),
        /* Show the real session display title only (no raw id); falls back to empty so the description
           stays blank when the name is unknown instead of leaking the id into the dialog body. (issue #17.2 follow-up) */
        description: (moveFor.displayTitle && t("confirm.move.desc", { title: moveFor.displayTitle })) || "",
        currentWorkspaceId: moveFor.workspaceId, sourceIds: [moveFor.id],
        groups,
        workspaces: workspaces,
        confirmLabel: t("confirm.move.confirm"),
        cancelLabel: t("confirm.cancel"),
        busy: busyId !== null,
        onCancel: () => { if (busyId === null) setMoveFor(null); },
        onConfirm: (targetWorkspaceId, targetRevision) => {
          const target = moveFor;
          setMoveFor(null);
          runRow(target.id, async () => {
            await onMove(target.id, targetWorkspaceId, targetRevision);
            setWorkspaceRefresh(value => value + 1);
          });
        }
      });
      const migrateDialog = migrateFor === null ? null : h(MigratePresetDialog, {
        key: migrateFor.id,
        scan: migrateFor.presetScan,
        blocked: migrateFor ? isSessionRunning(list?.byId[migrateFor.id] || migrateFor) : false,
        focusOrigin: migrateFor.focusOrigin,
        open: true,
        t: t,
        sessionId: migrateFor.id,
        currentPreset: migrateFor.agentPreset || "",
        description: (migrateFor.displayTitle && t("migrate.desc", { title: migrateFor.displayTitle })) || (migrateFor.id && t("migrate.desc", { title: migrateFor.id })) || "",
        onCancel: () => { if (!migrating) setMigrateFor(null); },
        busy: migrating,
        onRun: async (targetPreset) => {
          const target = migrateFor;
          setMigrating(true);
          setError(null);
          try {
            const result = await onMigrate(target.id, targetPreset);
            setMigrateFor(null);
            if (!result?.restartRequired) {
              try { window.alert(t("migrate.completed", { preset: targetPreset })); } catch (_) {}
            }
          } catch (error) {
            setError(error instanceof Error ? error.message : String(error));
            setMigrateFor(null);
          } finally {
            setMigrating(false);
          }
        }
      });
      // Render the panel AND the inner dialog as siblings so React keeps
      // both mounted. CSS z-index keeps the right ordering: the inner
      // dialog (.sm-confirmDialog / .sm-moveDialog / .sm-migrateDialog)
      // lives in the #dsh-session-manager-overlay-root context (1050) and
      // therefore sits ON TOP OF the panel (1020, in DSH's own document
      // context). Clicking inside the panel that the inner dialog
      // blocks is not possible because the inner backdrop covers the
      // panel area entirely (the inner modal is centered).
      const annotationDialog = annotationFor ? h(AnnotationDialog, { key: annotationFor.id, sessionId: annotationFor.id, displayTitle: annotationFor.displayTitle || annotationFor.id, t, choices: availableTags, anchor: annotationAnchor, onClose: () => { setAnnotationFor(null); setAnnotationAnchor(null); } }) : null;
      // Render panel + ALL inner dialogs together; z-index ordering puts
      // whichever dialog is open above the panel. The bulk dialogs are
      // appended here so destructive actions get a preview, in-flight
      // operations get a progress bar, and finished runs show per-id
      // success / failed / skipped counts.
      // Map bulk action -> 4-char confirm label ("确认<verb>"). Delete is
      // the only destructive action routed through BatchPreviewDialog, so it
      // also gets danger: true so the confirm button paints red.
      const bulkConfirmLabelFor = (action) => ({
        archive: t("bulk.confirm.archive"),
        unarchive: t("bulk.confirm.unarchive"),
        favorite: t("bulk.confirm.favorite"),
        unfavorite: t("bulk.confirm.unfavorite"),
        review: t("bulk.confirm.review"),
        unreview: t("bulk.confirm.unreview"),
        "add-tags": t("bulk.confirm.tagsAdd"),
        "remove-tags": t("bulk.confirm.tagsRemove"),
        "set-priority": bulkPreview?.payload?.priority === null ? t("bulk.clearPriority") : t("bulk.confirm.priority"),
        "model-select": t("bulk.model.confirm"),
        move: t("bulk.confirm.move"),
        "preset-migrate": t("bulk.confirm.presetMigrate"),
        delete: t("bulk.confirm.delete")
      })[action] || t("bulk.dialog.execute");
      const bulkPreviewDialog = bulkPreview ? h(BatchPreviewDialog, {
        open: true, t, action: bulkPreview.action, actionLabel: bulkPreview.actionLabel,
        title: bulkPreview.action === "delete" ? t("confirm.delete.title") : undefined,
        sessions: bulkPreview.sessions,
        confirmLabel: bulkConfirmLabelFor(bulkPreview.action),
        danger: bulkPreview.action === "delete",
        loading: bulkPreview.loading === true,
        error: bulkPreview.error || null,
        ...(bulkPreview.action === "delete" ? deleteWarningProps(t, {
          ...bulkPreview,
          retry: () => runBulk({ ...bulkPreview, needsConfirm: true })
        }) : { warning: bulkPreview.warning }),
        onCancel: () => { abortBulkPreview(); setBulkPreview(null); },
        onExecute: () => {
          if (bulkPreview.loading || bulkPreview.error) return;
          const preview = bulkPreview;
          setBulkPreview(null);
          void executeBulk({
            action: preview.action, previewToken: preview.previewToken, payload: preview.payload,
            actionLabel: preview.actionLabel,
            ids: preview.sessions.map(s => s.id), sessions: preview.sessions
          });
        }
      }) : null;
      const bulkProgressDialog = bulkProgress ? h(BatchProgressDialog, {
        open: true, t, actionLabel: bulkProgress.actionLabel,
        done: bulkProgress.done, total: bulkProgress.total, completed: false,
        onCancel: bulkProgress.cancel
      }) : null;
      const bulkResultDialog = bulkResult ? h(BatchResultDialog, {
        open: true, t, actionLabel: bulkResult.actionLabel,
        items: bulkResult.items,
        onClose: () => { setBulkResult(null); clearSelection(); },
        onRetry: (failedIds) => {
          const last = bulkResult;
          setBulkResult(null);
          retryFailedBulk(failedIds, last.action, last.payload, last.actionLabel);
        }
      }) : null;
      const bulkTagDialog = bulkTagDraft && bulkTagDraft.mode === "add" ? h(BulkTagInputDialog, {
        open: true, t, choices: availableTags, title: t("bulk.tagsAdd"),
        description: t("bulk.dialog.summary", { count: selectedIds.size, action: t("bulk.tagsAdd.actionText") }),
        confirmLabel: t("bulk.confirm.tagsAdd"),
        onCancel: () => setBulkTagDraft(null),
        onApply: onBulkTagApply
      }) : null;
      const bulkPriorityDialog = bulkTagDraft && bulkTagDraft.mode === "priority" ? h(BulkChoiceDialog, {
        open: true, t, title: t("bulk.priority"),
        description: t("bulk.dialog.summary", { count: selectedIds.size, action: t("bulk.priority.actionText") }),
        options: bulkPriorityOptions,
        targetLabel: t("bulk.priority.aria"),
        confirmLabel: t("bulk.confirm.priority"),
        onCancel: () => setBulkTagDraft(null),
        onApply: onBulkPriorityApply
      }) : null;
      const bulkMoveDialog = bulkTagDraft && bulkTagDraft.mode === "move" ? h(MoveDialog, {
        open: true, bulk: true, t, title: t("bulk.move"), sourceIds: [...selectedIds],
        description: t("bulk.dialog.summary", { count: selectedIds.size, action: t("bulk.move.actionText") }),
        workspaces, groups, cancelLabel: t("bulk.dialog.cancel"),
        confirmLabel: t("bulk.confirm.move"),
        onCancel: () => setBulkTagDraft(null),
        onConfirm: onBulkMoveApply
      }) : null;
      const bulkPresetDialog = bulkPresetDraft ? h(BulkChoiceDialog, {
        open: true, t, title: t("bulk.presetMigrate"),
        description: t("bulk.dialog.summary", { count: selectedIds.size, action: t("bulk.presetMigrate.actionText") }),
        options: bulkPresetDraft.options,
        targetLabel: t("migrate.target"),
        hint: t("migrate.hint"),
        emptyMessage: bulkPresetDraft.error || t(bulkPresetDraft.loading ? "migrate.loadingPresets" : "migrate.noPresets"),
        confirmLabel: t("bulk.confirm.presetMigrate"),
        onCancel: () => setBulkPresetDraft(null),
        onApply: onBulkPresetApply
      }) : null;
      const bulkModelDialog = bulkTagDraft?.mode === "model" ? h(BulkChoiceDialog, {
        open: true, t, title: t("bulk.model"), targetLabel: t("bulk.model.target"),
        description: t("bulk.dialog.summary", { count: bulkTagDraft.sessions.length, action: t("bulk.model") }),
        options: bulkTagDraft.options,
        emptyMessage: t(bulkTagDraft.loading ? "bulk.model.loading" : bulkTagDraft.error ? "bulk.model.error" : "bulk.model.empty"),
        hint: (bulkTagDraft.partial ? t("bulk.model.partial") + " " : "") + t("bulk.model.hint"),
        confirmLabel: t("bulk.model.confirm"),
        onCancel: () => setBulkTagDraft(null),
        onApply: (value, reasoningEffort) => {
          const option = bulkTagDraft.options.find(entry => entry.value === value);
          if (!option || (option.efforts.length ? !option.efforts.includes(reasoningEffort) : reasoningEffort !== undefined)) return;
          setBulkTagDraft(null);
          const payload = reasoningEffort ? { ...option.payload, reasoningEffort } : option.payload;
          const effortLabel = reasoningEffort ? " (" + reasoningEffort + ")" : "";
          runBulk({ action: "model-select", payload, sessions: bulkTagDraft.sessions,
            actionLabel: t("bulk.model") + effortLabel + " · " + option.group + " / " + option.label });
        }
      }) : null;
      const groupDialog = groupDraft ? h(WorkspaceGroupDialog, {
        t, draft: groupDraft, workspaces, snapshot: groupState, onSaved: savedGroups,
        onClose: () => setGroupDraft(null),
        onRefresh: message => { setError(message); setWorkspaceRefresh(n => n + 1); }
      }) : null;
      const cleanupDialog = blankDraft ? h(BlankCleanupDialog, {
        t, draft: blankDraft, eligible: hiddenBlanks.filter(canPickBlank), onClose: () => setBlankDraft(null), onRefresh: refreshBlanks
      }) : null;
      const inspectionDialog = inspecting ? h(SessionInspection, {
        canRecoverCwd, onRefresh: refreshBlanks,
        occupiedIds, visibleBlanks: hiddenBlanks, onBlanks: () => { setInspecting(false); openBlankView(); },
        t, list, onOpen, onClose: () => setInspecting(false),
        blocked: session => !canInspectSessions || archived.has(session.id) || isSessionWorkspaceArchived(session) || !!workspacesError
      }) : null;
      // Bulk dialogs are portaled into the overlay root like every other
      // dialog, so their static z-index (10002) only orders them inside that
      // context; the root's own 1050 keeps them below DSH's 1100 tooltip tier.
      return h(React.Fragment, null, panelModal, annotationDialog, moveDialog, deleteDialog, migrateDialog, bulkPreviewDialog, bulkProgressDialog, bulkResultDialog, bulkTagDialog, bulkPriorityDialog, bulkMoveDialog, bulkPresetDialog, bulkModelDialog, groupDialog, inspectionDialog, cleanupDialog);
    }

    function HeaderAction(props) {
      const t = props.t;
      const sessionId = props.sessionId;
      const useSessions = props.useSessions;
      // Resolve the friendly display title once per render. Earlier this
      // lived inside a realDisplayTitle() helper that was called from the
      // setMoveFor / setConfirmFor / setAnnotationFor onClick handlers,
      // which invoked useSessions() outside React's render phase. The
      // slot framework's useSyncExternalStore subscriber reads .current off
      // the active fiber and that handle goes null during an event
      // dispatch, so the hook threw "Cannot read properties of null
      // (reading 'current')". The surrounding SlotErrorBoundary then
      // replaced the whole conversation.session.header.actions slot with
      // <div data-slot-error="…" />, taking every title-bar button down
      // and leaving 移动 / 删除 with no click target. Compute the value
      // here once per render, then reuse the captured const in handlers.
      const sessionsSnapshot = useSessions ? useSessions((s) => s) : null;
      const displayTitle = (() => {
        const fallback = props.displayTitle;
        if (fallback && fallback !== sessionId) return fallback;
        const found = sessionsSnapshot ? sessionsSnapshot.byId[sessionId] : null;
        return (found && found.displayTitle) || "";
      })();
      const currentWorkspaceId = (() => {
        const found = sessionsSnapshot ? sessionsSnapshot.byId[sessionId] : null;
        return (found && found.workspaceId) || props.workspaceId || "";
      })();
      const annotations = useAnnotations();
      const [annotationFor, setAnnotationFor] = useState(null);
      const [annotationAnchor, setAnnotationAnchor] = useState(null);
      // Slot framework spreads inject-factory return into top-level props,
      // so the action callbacks live directly on props (not under .actions).
      const onArchive = props.onArchive, onUnarchive = props.onUnarchive;
      const onMove = props.onMove, onRemove = props.onRemove;
      const onMigrate = props.onMigrate;
      // Archive state lives in the workspace registry's archivedSessionIds
      // (exposed through the global standard kit's useWorkspaces selector).
      const useWorkspaces = props.useWorkspaces;
      const archivedIds = (useWorkspaces ? useWorkspaces((s) => s.archivedSessionIds) : null) || [];
      const isArchived = archivedIds.includes(sessionId);

      const [confirmFor, setConfirmFor] = useState(null);
      const [confirmAnchor, setConfirmAnchor] = useState(null);
      const confirmPreviewState = useDeletePreview(confirmFor);
      const [moveFor, setMoveFor] = useState(null);
      const [moveAnchor, setMoveAnchor] = useState(null);
      const [workspaces, setWorkspaces] = useState([]);
      const runWithAlert = (label, fn) => {
        return Promise.resolve()
          .then(() => fn())
          .catch((e) => {
            try {
              const msg = e instanceof Error ? e.message : String(e);
              window.alert(t ? t("error.operation", { message: msg }) : "操作失败：" + msg);
            } catch (_) {}
          });
      };
      const [presetBusy, setPresetBusy] = useState(false);
      const presetPreparation = usePresetPreparation(sessionId, message => {
        if (message) void runWithAlert("preset", () => { throw new Error(message); });
      });
      const headerStatusMap = typeof props.useSessionStatus === "function" ? props.useSessionStatus((s) => s) : null;
      const headerStatus = headerStatusMap && typeof headerStatusMap.get === "function" ? headerStatusMap.get(sessionId) : undefined;
      const presetRunning = typeof headerStatus?.running === "boolean" ? headerStatus.running : sessionsSnapshot?.byId[sessionId]?.running === true;
      const openHeaderPreset = e => {
        e?.stopPropagation?.();
        if (presetBusy || presetRunning || typeof onMigrate !== "function") return;
        void presetPreparation.prepare({ id: sessionId, displayTitle, agentPreset: sessionsSnapshot?.byId[sessionId]?.agentPreset || "", anchor: anchorFor(e?.currentTarget, "preset") });
      };
      const [moveGroups, setMoveGroups] = useState([]);
      useEffect(() => {
        if (!moveFor) { setWorkspaces([]); setMoveGroups([]); return; }
        let alive = true;
        fetchApi("/workspaces").then((d) => {
          if (alive && d && d.ok) {
            setWorkspaces(d.result.workspaces || []);
            setMoveGroups(d.result.workspaceGroups?.groups || []);
          }
        }).catch(() => { if (alive) { setWorkspaces([]); setMoveGroups([]); } });
        return () => { alive = false; };
      }, [moveFor ? (moveFor.id || "x") : null]);
      const [moreOpen, setMoreOpen] = useState(false);
      const moreMenuRef = useRef(null);
      const moreZRef = useRef(0);
      const headerRef = useRef(null);
      const moreBtnRef = useRef(null);
      const moreBtnElRef = useRef(null);
      useEffect(() => {
        if (!moreOpen) return;
        const zIndex = moreZRef.current || nextDialogZ();
        registerDialogZ(zIndex);
        const inMenu = target => { try { return moreMenuRef.current?.contains(target) === true; } catch { return false; } };
        const onDocClick = (e) => {
          if (moreBtnRef.current && moreBtnRef.current.contains(e.target)) return;
          if (inMenu(e.target)) return;
          setMoreOpen(false);
        };
        const onKey = (e) => {
          if (e.key === "Escape" && !e.defaultPrevented && isTopmostDialog(zIndex)) {
            e.preventDefault(); e.stopPropagation();
            setMoreOpen(false);
            moreBtnElRef.current?.focus?.({ preventScroll: true });
          }
        };
        const onLayout = e => { if (e?.type !== "scroll" || !inMenu(e.target)) setMoreOpen(false); };
        window.addEventListener("click", onDocClick, true);
        window.addEventListener("keydown", onKey, true);
        window.addEventListener("resize", onLayout);
        window.addEventListener("scroll", onLayout, true);
        const viewport = window.visualViewport;
        viewport?.addEventListener?.("resize", onLayout);
        viewport?.addEventListener?.("scroll", onLayout);
        return () => {
          unregisterDialogZ(zIndex);
          window.removeEventListener("click", onDocClick, true);
          window.removeEventListener("keydown", onKey, true);
          window.removeEventListener("resize", onLayout);
          window.removeEventListener("scroll", onLayout, true);
          viewport?.removeEventListener?.("resize", onLayout);
          viewport?.removeEventListener?.("scroll", onLayout);
        };
      }, [moreOpen]);

      const getMoreBtn = () => {
        if (moreBtnElRef.current && moreBtnElRef.current.nodeType === 1) return moreBtnElRef.current;
        if (moreBtnRef.current) {
          const btn = moreBtnRef.current.querySelector(".sm-headerCompactMenuBtn");
          if (btn) return btn;
        }
        if (headerRef.current) {
          const btn = headerRef.current.querySelector(".sm-headerCompactMenuBtn");
          if (btn) return btn;
        }
        return null;
      };

      const isVisible = (element) => {
        if (!element || typeof element.getBoundingClientRect !== "function") return false;
        if (typeof element.isConnected === "boolean" && !element.isConnected) return false;
        const rect = element.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) return false;
        if (typeof element.offsetParent !== "undefined" && element.offsetParent === null && element.style?.position !== "fixed") return false;
        return true;
      };

      const resolveActiveAnchorEl = (targetEl, actionType) => {
        if (isVisible(targetEl)) return targetEl;
        const moreBtn = getMoreBtn();
        if (isVisible(moreBtn)) return moreBtn;
        if (headerRef.current) {
          if (actionType === "annotation") {
            const btn = headerRef.current.querySelector(".sm-headerSecondaryAction")
              || headerRef.current.querySelector(".sm-annotationToggleOpen")
              || headerRef.current.querySelector("[aria-label*='marks']")
              || headerRef.current.querySelector("[aria-label*='标签']");
            if (isVisible(btn)) return btn;
          } else if (actionType === "preset") {
            const btn = headerRef.current.querySelector(".sm-headerPresetBtn");
            if (isVisible(btn)) return btn;
          } else if (actionType === "move") {
            const btn = headerRef.current.querySelector(".sm-headerSecondaryActions button:first-child")
              || headerRef.current.querySelector("[aria-label*='move']")
              || headerRef.current.querySelector("[aria-label*='移动']");
            if (isVisible(btn)) return btn;
          } else if (actionType === "delete") {
            const btn = headerRef.current.querySelector(".sm-headerSecondaryActions button:last-child")
              || headerRef.current.querySelector(".sm-headerBtnDanger");
            if (isVisible(btn)) return btn;
          }
          if (isVisible(headerRef.current)) return headerRef.current;
        }
        return moreBtn || targetEl || null;
      };

      // Anchor dialogs to the trigger button with dynamic tracking (issue #19 / #20).
      const anchorFor = (el, actionType) => {
        const domEl = el?.nodeType === 1 ? el : (el?.currentTarget || el?.target || el?.current || el);
        if (!domEl || typeof domEl.getBoundingClientRect !== "function") return domEl || null;

        const activeEl = resolveActiveAnchorEl(domEl, actionType);
        const r = (activeEl && isVisible(activeEl) ? activeEl : domEl).getBoundingClientRect();

        const sbRight = getSidebarRight();
        const minLeft = Math.max(8, sbRight > 0 ? sbRight + 8 : 8);
        return {
          top: Math.round(r.top + r.height + 6),
          left: Math.max(8, Math.round(r.right - 360)),
          current: domEl,
          nodeType: domEl.nodeType,
          actionType: actionType,
          resolveActiveEl: () => resolveActiveAnchorEl(domEl, actionType),
          getBoundingClientRect: () => {
            const currentEl = resolveActiveAnchorEl(domEl, actionType);
            if (currentEl && typeof currentEl.getBoundingClientRect === "function") {
              const curR = currentEl.getBoundingClientRect();
              if (curR.width > 0 || curR.height > 0) return curR;
            }
            if (headerRef.current && typeof headerRef.current.getBoundingClientRect === "function") {
              const hr = headerRef.current.getBoundingClientRect();
              if (hr.width > 0 || hr.height > 0) return hr;
            }
            return r;
          }
        };
      };
      const currentAnnotation = annotationOf(annotations, sessionId);
      const isAnnotationBusy = !annotations.loaded || !!annotations.error || annotations.pending.has(sessionId);
      const archiveLabelKey = isArchived ? "row.unarchive" : "row.archive";
      const getMenuStyle = () => {
        if (!moreOpen || typeof window === "undefined") return undefined;
        const btn = getMoreBtn();
        if (!btn || typeof btn.getBoundingClientRect !== "function") return undefined;
        const r = btn.getBoundingClientRect();
        const viewport = window.visualViewport;
        const x = viewport?.offsetLeft || 0, y = viewport?.offsetTop || 0;
        const width = viewport?.width || window.innerWidth || 1024;
        const height = viewport?.height || window.innerHeight || 768;
        const webkit = typeof window.CSS?.supports === "function" && window.CSS.supports("-webkit-backdrop-filter", "none");
        const right = r.right + (webkit ? x : 0);
        const top = r.top + (webkit ? y : 0), bottom = r.bottom + (webkit ? y : 0);
        const menuWidth = Math.min(200, Math.max(1, width - 16));
        const menuHeight = Math.min(218, Math.max(1, height - 16));
        const maxLeft = x + width - menuWidth - 8;
        const minLeft = Math.min(maxLeft, Math.max(x + 8, getSidebarRight() + 8));
        const left = Math.max(minLeft, Math.min(right - menuWidth, maxLeft));
        const preferredTop = bottom + 6 + menuHeight <= y + height - 8 ? bottom + 6 : top - menuHeight - 6;
        const placedTop = Math.max(y + 8, Math.min(preferredTop, y + height - menuHeight - 8));
        return { position: "fixed", left: left + "px", top: placedTop + "px", right: "auto", bottom: "auto",
          width: menuWidth + "px", minWidth: menuWidth + "px", maxWidth: menuWidth + "px",
          maxHeight: Math.max(1, y + height - placedTop - 8) + "px", overflowY: "auto", boxSizing: "border-box",
          margin: 0, pointerEvents: "auto", zIndex: moreZRef.current || 10000 };
      };
      const menuStyle = getMenuStyle();
      return h(React.Fragment, null,
        annotationFor ? h(AnnotationDialog, { key: annotationFor.id, sessionId: annotationFor.id, displayTitle: annotationFor.displayTitle, t, choices: collectTags(manageableSessions(sessionsSnapshot), annotations), anchor: annotationAnchor, onClose: () => { setAnnotationFor(null); setAnnotationAnchor(null); } }) : null,
        presetPreparation.session?.id === sessionId ? h(MigratePresetDialog, {
          key: presetPreparation.session.id, open: true, t,
          sessionId: presetPreparation.session.id, scan: presetPreparation.session.presetScan,
          currentPreset: presetPreparation.session.agentPreset, focusOrigin: presetPreparation.session.focusOrigin,
          anchor: presetPreparation.session.anchor, busy: presetBusy, blocked: presetRunning,
          description: t("migrate.desc", { title: presetPreparation.session.displayTitle || presetPreparation.session.id }),
          onCancel: () => { if (!presetBusy) presetPreparation.close(); },
          onRun: async toPreset => {
            if (presetBusy || presetRunning) return;
            const target = presetPreparation.session;
            setPresetBusy(true);
            try {
              await onMigrate(target.id, toPreset);
              presetPreparation.close();
            } catch (error) { await runWithAlert("preset", () => { throw error; }); }
            finally { setPresetBusy(false); }
          }
        }) : null,
        h("div", { className: "sm-header", ref: headerRef },
          (onArchive || onUnarchive) ? renderTip(t ? t(archiveLabelKey) : (isArchived ? "移出归档" : "归档会话"), h("button", {
            type: "button",
            className: "sm-headerBtn" + (isArchived ? " sm-headerBtnActive" : ""),
            "aria-label": t ? t(archiveLabelKey) : (isArchived ? "移出归档" : "归档会话"),
            onClick: () => runWithAlert("archive", () =>
              isArchived ? onUnarchive(sessionId) : onArchive(sessionId)
            )
          },
            h("span", { className: "sm-headerBtnIcon" }, HeaderArchiveIcon({ unarchive: isArchived })),
            h("span", { className: "sm-headerBtnLabel" }, isArchived ? (t ? t("row.unarchive") : "移出归档") : (t ? t("row.archive") : "归档"))
          )) : null,
          annotationButtons(sessionId, props.displayTitle || sessionId, t, annotations, "sm-headerBtn", patch => runWithAlert("annotations", () => annotationStore.save(sessionId, patch)), (e) => {
            const nextOpen = !(annotationFor && annotationFor.id === sessionId);
            // Do NOT clear moveFor / confirmFor here: the z-index counter
            // (see nextDialogZ) decides stacking, so opening the annotation
            // popup must not silently dismiss a previously opened move or
            // delete popup on the same session.
            if (nextOpen && e && e.currentTarget) {
              setAnnotationAnchor(anchorFor(e.currentTarget, "annotation"));
            } else setAnnotationAnchor(null);
            setAnnotationFor(current => current?.id === sessionId ? null : { id: sessionId, displayTitle });
          }, false, annotationFor?.id === sessionId),
          annotations.error ? renderTip(t("marks.error", { message: annotations.error }), h("button", { type: "button", className: "sm-headerBtn", "aria-label": t("marks.retry"), onClick: () => annotationStore.load(true) }, "!")) : null,

          h("div", { className: "sm-headerSecondaryActions" },
            renderTip(t ? t("row.move") : "移动至工作区", h("button", {
              type: "button",
              className: "sm-headerBtn" + (moveFor ? " sm-headerBtnActive" : ""),
              "aria-label": t ? t("row.move") : "移动至工作区",
              onClick: (e) => {
                if (e && typeof e.stopPropagation === "function") e.stopPropagation();
                // Do NOT clear confirmFor / confirmAnchor here: opening the
                // move popup must not silently dismiss a previously opened
                // delete popup on the same session. The z-index counter
                // (see nextDialogZ) handles stacking.
                if (moveFor && moveFor.id === sessionId) {
                  setMoveFor(null);
                  setMoveAnchor(null);
                } else {
                  setMoveAnchor(anchorFor(e?.currentTarget, "move"));
                  setMoveFor({ id: sessionId, displayTitle, workspaceId: "" });
                }
              }
            },
              h("span", { className: "sm-headerBtnIcon" }, HeaderMoveIcon()),
              h("span", { className: "sm-headerBtnLabel" }, t ? t("row.move") : "移动至工作区")
            )),
            typeof onMigrate === "function" ? renderTip(t(presetRunning ? "migrate.running" : presetPreparation.loadingId ? "busy.processing" : "migrate.header"), h("button", {
              type: "button", className: "sm-headerBtn sm-headerPresetBtn" + (presetPreparation.session || presetPreparation.loadingId ? " sm-headerBtnActive" : ""),
              "aria-label": t("migrate.header"), "aria-busy": Boolean(presetPreparation.loadingId),
              disabled: presetBusy || presetRunning, onClick: openHeaderPreset
            }, h("span", { className: "sm-headerBtnIcon" }, PresetIcon()))) : null,
            renderTip(t ? t("row.delete") : "删除会话", h("button", {
              type: "button",
              className: "sm-headerBtn sm-headerBtnDanger" + (confirmFor ? " sm-headerBtnActive" : ""),
              "aria-label": t ? t("row.delete") : "删除会话",
              onClick: (e) => {
                if (e && typeof e.stopPropagation === "function") e.stopPropagation();
                // Do NOT clear moveFor / moveAnchor here: opening the delete
                // popup must not silently dismiss a previously opened move
                // popup on the same session. The z-index counter (see
                // nextDialogZ) handles stacking.
                if (confirmFor && confirmFor.id === sessionId) {
                  setConfirmFor(null);
                  setConfirmAnchor(null);
                } else {
                  setConfirmAnchor(anchorFor(e?.currentTarget, "delete"));
                  setConfirmFor({ id: sessionId, displayTitle, running: presetRunning });
                }
              }
            },
              h("span", { className: "sm-headerBtnIcon" }, HeaderTrashIcon()),
              h("span", { className: "sm-headerBtnLabel" }, t ? t("row.delete") : "删除会话")
            ))
          ),
          h("div", { className: "sm-headerCompactMenu" + (moreOpen ? " sm-headerCompactMenuOpen" : ""), ref: moreBtnRef },
            renderTip((t && t("header.more")) || "更多操作", h("button", {
              ref: moreBtnElRef,
              type: "button",
              className: "sm-headerBtn sm-headerCompactMenuBtn" + (moreOpen ? " sm-headerBtnActive" : ""),
              "aria-label": (t && t("header.more")) || "更多操作",
              "aria-haspopup": "menu",
              "aria-expanded": moreOpen,
              onClick: (e) => {
                if (e && typeof e.stopPropagation === "function") e.stopPropagation();
                if (!moreOpen) moreZRef.current = nextDialogZ();
                setMoreOpen(v => !v);
              }
            },
              h("span", { className: "sm-headerBtnIcon" }, HeaderEllipsisIcon())
            )),
            moreOpen ? renderInOverlay(h("div", { ref: moreMenuRef, className: "sm-headerMenu", role: "menu", style: menuStyle },
              (onArchive || onUnarchive) ? h("button", {
                type: "button",
                className: "sm-headerMenuItem",
                role: "menuitem",
                onClick: () => {
                  setMoreOpen(false);
                  runWithAlert("archive", () => isArchived ? onUnarchive(sessionId) : onArchive(sessionId));
                }
              },
                h("span", { className: "sm-headerBtnIcon" }, HeaderArchiveIcon({ unarchive: isArchived })),
                h("span", null, isArchived ? (t ? t("row.unarchive") : "移出归档") : (t ? t("row.archive") : "归档"))
              ) : null,
              h("button", {
                type: "button",
                className: "sm-headerMenuItem",
                role: "menuitem",
                disabled: isAnnotationBusy,
                onClick: () => {
                  setMoreOpen(false);
                  runWithAlert("annotations", () => annotationStore.save(sessionId, { favorite: !currentAnnotation.favorite }));
                }
              },
                h("span", { className: "sm-headerBtnIcon" }, HeaderStarIcon({ filled: currentAnnotation.favorite })),
                h("span", null, t ? t(currentAnnotation.favorite ? "marks.favorite.remove" : "marks.favorite.add") : (currentAnnotation.favorite ? "取消收藏" : "收藏会话"))
              ),
              h("button", {
                type: "button",
                className: "sm-headerMenuItem",
                role: "menuitem",
                disabled: isAnnotationBusy,
                onClick: () => {
                  setMoreOpen(false);
                  runWithAlert("annotations", () => annotationStore.save(sessionId, { reviewLater: !currentAnnotation.reviewLater }));
                }
              },
                h("span", { className: "sm-headerBtnIcon" }, HeaderClockIcon({ active: currentAnnotation.reviewLater })),
                h("span", null, t ? t(currentAnnotation.reviewLater ? "marks.review.remove" : "marks.review.add") : (currentAnnotation.reviewLater ? "取消稍后回看" : "稍后回看"))
              ),
              h("button", {
                type: "button",
                className: "sm-headerMenuItem",
                role: "menuitem",
                onClick: () => {
                  const anchorEl = getMoreBtn() || moreBtnRef.current;
                  setMoreOpen(false);
                  const nextOpen = !(annotationFor && annotationFor.id === sessionId);
                  if (nextOpen && anchorEl) {
                    setAnnotationAnchor(anchorFor(anchorEl, "annotation"));
                  } else setAnnotationAnchor(null);
                  setAnnotationFor(curr => (curr?.id === sessionId ? null : { id: sessionId, displayTitle }));
                }
              },
                h("span", { className: "sm-headerBtnIcon" }, HeaderTagIcon()),
                h("span", null, t ? t("marks.header.edit") : "标签/备注")
              ),
              h("button", {
                type: "button",
                className: "sm-headerMenuItem",
                role: "menuitem",
                onClick: () => {
                  const anchorEl = getMoreBtn() || moreBtnRef.current;
                  setMoreOpen(false);
                  if (moveFor && moveFor.id === sessionId) {
                    setMoveFor(null);
                    setMoveAnchor(null);
                  } else {
                    setMoveAnchor(anchorFor(anchorEl, "move"));
                    setMoveFor({ id: sessionId, displayTitle, workspaceId: "" });
                  }
                }
              },
                h("span", { className: "sm-headerBtnIcon" }, HeaderMoveIcon()),
                h("span", null, t ? t("row.move") : "移动至工作区")
              ),
              typeof onMigrate === "function" ? h("button", {
                type: "button", className: "sm-headerMenuItem", role: "menuitem", disabled: presetBusy || presetRunning,
                onClick: e => { setMoreOpen(false); openHeaderPreset(e); }
              }, h("span", { className: "sm-headerBtnIcon" }, PresetIcon()), h("span", null, t("migrate.header"))) : null,
              h("button", {
                type: "button",
                className: "sm-headerMenuItem sm-headerMenuItemDanger",
                role: "menuitem",
                onClick: () => {
                  const anchorEl = getMoreBtn() || moreBtnRef.current;
                  setMoreOpen(false);
                  if (confirmFor && confirmFor.id === sessionId) {
                    setConfirmFor(null);
                    setConfirmAnchor(null);
                  } else {
                    setConfirmAnchor(anchorFor(anchorEl, "delete"));
                    setConfirmFor({ id: sessionId, displayTitle });
                  }
                }
              },
                h("span", { className: "sm-headerBtnIcon" }, HeaderTrashIcon()),
                h("span", null, t ? t("row.delete") : "删除会话")
              )
            )) : null
          )
        ),
        confirmFor === null ? null : h(ConfirmDialog, {
          open: true,
          anchor: confirmAnchor,
          onClose: () => setConfirmFor(null),
          onCancel: () => setConfirmFor(null),
          onConfirm: () => {
            if (confirmPreviewState.loading || confirmPreviewState.error) return;
            const target = confirmFor;
            setConfirmFor(null);
            runWithAlert("delete", () => onRemove(target.id, confirmPreviewState.previewToken));
          },
          title: t ? t("confirm.delete.title") : "删除会话",
          description: (confirmFor && confirmFor.displayTitle && (t ? t("confirm.delete.desc", { title: confirmFor.displayTitle }) : ("「" + confirmFor.displayTitle + "」：删除，不可恢复"))) || "",
          ...deleteWarningProps(t || smTranslate, confirmPreviewState, confirmFor.running),
          confirmDisabled: confirmPreviewState.loading || Boolean(confirmPreviewState.error),
          confirmLabel: t ? t("confirm.delete.confirm") : "确认删除",
          cancelLabel: t ? t("confirm.cancel") : "取消",
          busy: false,
          danger: true
        }),
        moveFor === null ? null : h(MoveDialog, {
          open: true,
          anchor: moveAnchor,
          t: t,
          groups: moveGroups,
          workspaces: workspaces,
          currentWorkspaceId: moveFor.workspaceId || currentWorkspaceId || "", sourceIds: [moveFor.id],
          onClose: () => { setMoveFor(null); setMoveAnchor(null); },
          onCancel: () => { setMoveFor(null); setMoveAnchor(null); },
          title: t ? t("confirm.move.title") : "移动会话到工作区",
          description: (moveFor && moveFor.displayTitle && (t ? t("confirm.move.desc", { title: moveFor.displayTitle }) : "")) || "",
          confirmLabel: t ? t("confirm.move.confirm") : "确认移动",
          cancelLabel: t ? t("confirm.cancel") : "取消",
          busy: false,
          onConfirm: (targetWorkspaceId, targetRevision) => {
            const target = moveFor;
            setMoveFor(null);
            setMoveAnchor(null);
            runWithAlert("move", () => onMove(target.id, targetWorkspaceId, targetRevision));
          }
        })
      );
    }

    class SafePanel extends React.Component {
      constructor(p) { super(p); this.state = { failed: false, error: null }; }
      static getDerivedStateFromError(error) { return { failed: true, error }; }
      componentDidCatch(error) { try { console.error("[dsh-session-manager] SessionManagerPanel crashed:", error); } catch (_) {} }
      render() {
        if (this.state.failed) {
          const t = typeof this.props.t === "function" ? this.props.t : (k => k);
          const errorOverlay = renderInOverlay(h("div", { className: "sm-overlayLayer" },
            h("div", { className: "sm-nativeDialogLayer" },
              h("div", { className: "sm-nativeDialog sm-panelDialog", style: { padding: "20px" } },
                h("h3", null, t("panel.title") || "会话管理"),
                h("div", { className: "sm-error" }, "面板加载出错: " + (this.state.error?.message || String(this.state.error))),
                h("button", {
                  type: "button",
                  className: "sm-resetFilters",
                  onClick: () => {
                    this.setState({ failed: false, error: null });
                    try { this.props.panelStore.set(false); } catch (_) {}
                  }
                }, t("confirm.cancel") || "关闭")
              )
            )
          ));
          return errorOverlay;
        }
        return h(SessionManagerPanel, {
          open: true,
          initialFilter: this.props.panelStore.initialFilter,
          onClose: () => { try { this.props.panelStore.set(false); } catch (_) {} },
          useSessions: this.props.useSessions || this.props.props?.useSessions,
          useWorkspaces: this.props.useWorkspaces || this.props.props?.useWorkspaces,
          useSessionStatus: this.props.useSessionStatus || this.props.props?.useSessionStatus,
          t: this.props.t,
          // Bulk operations need to refresh ctx.sessions.list and the
          // workspace projection after /batch mutates disk state so the
          // panel reflects the new layout.
          onRefreshAfterBulk: async (...args) => {
            try { await this.props.props?.onBulkRefresh?.(...args); } catch (_) { /* ignore */ }
          },
          onOpen: (id) => { try { this.props.panelStore.set(false); this.props.props?.onOpen?.(id); } catch (_) {} },
          onArchive: this.props.props?.onArchive,
          onUnarchive: this.props.props?.onUnarchive,
          onRemove: this.props.props?.onRemove,
          onMove: this.props.props?.onMove,
          onMigrate: this.props.props?.onMigrate
        });
      }
    }

    function SessionsWorkspaceIcon({ size = 16 }) {
      return h("svg", {
        width: size, height: size, viewBox: "0 0 20 20", fill: "none",
        stroke: "currentColor", strokeWidth: 1.4, strokeLinecap: "round", strokeLinejoin: "round",
        "aria-hidden": true
      },
        h("path", { d: "M2 5.25a3 3 0 0 1 3-3h6a3 3 0 0 1 3 3v3.5a3 3 0 0 1-3 3H6.75L2 14.5Z" }),
        h("path", { d: "M6.25 12v.25a3 3 0 0 0 3 3h4.25L18 18V8.5a3 3 0 0 0-3-3h-1" })
      );
    }

    function FooterAction(props) {
      useSyncDshTheme(props.useTheme);
      const t = typeof props.t === "function" ? props.t : (k => k);
      const onOpenPanel = typeof props.onOpenPanel === "function" ? props.onOpenPanel : () => panelStore.toggle();
      // props.wide comes from SidebarRoot via SidebarFooterActionOwnerProps.
      // When the sidebar is collapsed into the 56px rail, render a 36x36
      // icon-only button so the Chinese label does not word-wrap vertically
      // (issue #16); when expanded, render a full-width row with icon +
      // label, left-aligned to match neighbouring footer entries.
      const wide = props.wide === true;
      const open = useSyncExternalStore(
        (cb) => panelStore.subscribe(cb),
        () => panelStore.getSnapshot(),
        () => panelStore.getSnapshot()
      );
      const updateState = useSyncExternalStore(
        (cb) => updateStore.subscribe(cb),
        () => updateStore.getSnapshot(),
        () => updateStore.getSnapshot()
      );
      useEffect(() => {
        try { updateStore.checkRecentStatus().catch(() => {}); } catch (_) {}
      }, []);
      const iconOnly = updateStore.getFooterIconOnly();
      const showWide = wide && !iconOnly;
      const compactWide = wide && iconOnly;
      const iconSize = wide ? 16 : 18;
      const btnClass = "sm-footerBtn" + (showWide ? " sm-footerBtn-wide" : (compactWide ? " sm-footerBtn-rail sm-footerBtn-compact" : " sm-footerBtn-rail"));
      const tipSide = wide ? "top" : "right";
      const manageTip = t("footer.manageTip");
      const archiveTip = t("footer.archivedTip");
      const hasTooltipPrimitive = Boolean(P && typeof P.Tooltip === "function");
      const footerButton = h("button", {
        type: "button",
        className: btnClass,
        "aria-label": t("footer.aria"),
        title: hasTooltipPrimitive ? undefined : manageTip,
        onClick: () => onOpenPanel()
      },
        h(SessionsWorkspaceIcon, { size: iconSize }),
        showWide ? h("span", { className: "sm-footerBtn-label" }, t("footer.label")) : null
      );
      const mainEntry = renderTip(manageTip, footerButton, tipSide);
      const archiveButton = updateStore.getSidebarOption("archiveShortcut") ? h("button", {
        type: "button", className: "sm-archiveShortcut",
        "aria-label": t("footer.archived"),
        title: hasTooltipPrimitive ? undefined : archiveTip,
        onClick: e => { e?.stopPropagation?.(); panelStore.openArchived(); }
      },
        h(P.IconArchiveOutlineRegular ?? HeaderArchiveIcon, { size: iconSize }),
        showWide ? h("span", null, t("panel.archived")) : null
      ) : null;
      const archiveEntry = renderTip(archiveTip, archiveButton, tipSide);
      return h(React.Fragment, null,
        archiveEntry ? h("div", { className: "sm-entryPair sm-entryPair-" + (showWide ? "wide" : wide ? "compact" : "rail") },
          mainEntry, archiveEntry) : mainEntry,
        open ? h(SafePanel, {
          key: "sm-safe-panel",
          panelStore: panelStore,
          props: props,
          t: t,
          useSessions: props.useSessions,
          useWorkspaces: props.useWorkspaces,
          useSessionStatus: props.useSessionStatus,
        }) : null,
        updateState.dialogOpen ? h(UpdateDialog, { key: "sm-update-dialog", t: t }) : null,
        updateState.settingsDialogOpen ? h(SettingsDialog, { key: "sm-settings-dialog", t: t }) : null
      );
    }

    function NpmIcon(props) {
      const size = props.size || 16;
      return h("svg", {
        viewBox: "0 0 16 16",
        width: size,
        height: size,
        fill: "currentColor",
        "aria-hidden": "true",
        style: { display: "block" }
      },
        h("path", {
          fillRule: "evenodd",
          d: "M0 0v16h16V0H0zm13 13h-2V5H8v8H3V3h10v10z"
        })
      );
    }
    const WhaleIcon = NpmIcon;

    function CloseIcon(props) {
      const size = props.size || 14;
      return h("svg", {
        viewBox: "0 0 16 16",
        width: size,
        height: size,
        fill: "none",
        stroke: "currentColor",
        strokeWidth: "1.8",
        strokeLinecap: "round",
        strokeLinejoin: "round",
        "aria-hidden": "true",
        style: { display: "block" }
      },
        h("path", { d: "M3.5 3.5l9 9M12.5 3.5l-9 9" })
      );
    }

    function StarIcon(props) {
      const size = props.size || 14;
      return h("svg", {
        viewBox: "0 0 16 16",
        width: size,
        height: size,
        fill: "var(--sm-warn, #cc8e24)",
        "aria-hidden": "true",
        style: { display: "block" }
      },
        h("path", {
          d: "M8 .25a.75.75 0 0 1 .673.418l1.882 3.815 4.21.612a.75.75 0 0 1 .416 1.279l-3.046 2.97.719 4.192a.75.75 0 0 1-1.088.791L8 12.347l-3.766 1.98a.75.75 0 0 1-1.088-.79l.72-4.194L.818 6.374a.75.75 0 0 1 .416-1.28l4.21-.611L7.327.668A.75.75 0 0 1 8 .25z"
        })
      );
    }

    function IssueIcon(props) {
      const size = props.size || 14;
      return h("svg", {
        viewBox: "0 0 16 16",
        width: size,
        height: size,
        fill: "currentColor",
        "aria-hidden": "true",
        style: { display: "block" }
      },
        h("path", {
          fillRule: "evenodd",
          d: "M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM0 8a8 8 0 1 1 16 0A8 8 0 0 1 0 8zm9 3a1 1 0 1 1-2 0 1 1 0 0 1 2 0zm-.25-6.25a.75.75 0 0 0-1.5 0v3.5a.75.75 0 0 0 1.5 0v-3.5z"
        })
      );
    }

    function GithubIcon(props) {
      const size = props.size || 14;
      return h("svg", {
        viewBox: "0 0 16 16",
        width: size,
        height: size,
        fill: "currentColor",
        "aria-hidden": "true",
        style: { display: "block" }
      },
        h("path", {
          d: "M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8z"
        })
      );
    }

    function UpdateDialog(props) {
      const t = props.t || ((k) => k);
      const updateState = useSyncExternalStore(
        (cb) => updateStore.subscribe(cb),
        () => updateStore.getSnapshot(),
        () => updateStore.getSnapshot()
      );

      const status = updateState.status;
      const isUpdating = status === "updating";
      const isDone = status === "done";
      const isError = status === "error";
      const isAvailable = status === "available";
      const isChecking = status === "checking";
      const isIdle = status === "idle";

      let dialogTitle = t("update.title");
      if (isAvailable) dialogTitle = t("update.newVersion");
      else if (isUpdating) dialogTitle = t("update.installing");
      else if (isDone) dialogTitle = t("update.done.title");
      else if (isError) dialogTitle = updateState.rollbackInfo ? t("update.rolledBack.title") : t("update.error");

      const handleClose = () => {
        if (!isUpdating) {
          updateStore.closeDialog();
        }
      };

      return h(OverlayLayer, {
        className: "sm-updateDialogLayer",
        onBackdropClick: handleClose,
        onKeyDown: (e) => {
          if (e.key === "Escape" && !isUpdating) handleClose();
        }
      },
        h("section", {
          className: "sm-nativeDialog sm-updateDialog",
          style: { pointerEvents: "auto" },
          role: "dialog",
          "aria-modal": "true",
          "aria-labelledby": "sm-update-dialog-title"
        },
          h("div", { className: "sm-nativeDialogHeader" },
            h("h3", { id: "sm-update-dialog-title", className: "sm-nativeDialogTitle" }, dialogTitle),
            !isUpdating ? renderTip(t("update.btn.close"), h("button", {
              type: "button",
              className: "sm-panelHeaderClose",
              "aria-label": t("update.btn.close"),
              onClick: handleClose
            }, h(CloseIcon, { size: 14 }))) : null
          ),
          h("div", { className: "sm-nativeDialogBody" },
            (() => {
              const runningV = updateState.currentVersion || updateState.runningVersion || CURRENT_VERSION;
              const hasInstalledDiff = !!(updateState.installedVersion && compareSemver(updateState.installedVersion, runningV) > 0);
              return h("div", { className: "sm-updateVersionGrid" },
                h("span", { className: "sm-updateVersionLabel" }, hasInstalledDiff ? t("update.runningVersion") : t("update.currentVersion")),
                h("span", { className: "sm-updateVersionValue" }, "v" + runningV),
                h("span", { className: "sm-updateVersionLabel" }, hasInstalledDiff ? t("update.installedVersion") : t("update.latestVersion")),
                h("span", { className: "sm-updateVersionValue" }, hasInstalledDiff
                  ? ("v" + updateState.installedVersion)
                  : (updateState.latestVersion ? "v" + updateState.latestVersion : (isChecking ? t("update.checking") : "-")))
              );
            })(),
            (() => {
              let statusBox = null;
              if (isChecking) {
                statusBox = h("div", { className: "sm-updateStatusBox sm-checking" }, t("update.checking"));
              } else if (isUpdating) {
                statusBox = h("div", { className: "sm-updateStatusBox sm-warn" }, t("update.installing"));
              } else if (isDone) {
                statusBox = h("div", { className: "sm-updateStatusBox sm-success", style: { textAlign: "left", whiteSpace: "pre-wrap" } },
                  updateDoneMessage(t, updateState)
                );
              } else if (isError) {
                if (updateState.rollbackInfo) {
                  statusBox = h("div", { className: "sm-updateStatusBox sm-warn", style: { textAlign: "left", whiteSpace: "pre-wrap" } },
                    h("div", { style: { fontWeight: "bold", marginBottom: "4px" } },
                      t("update.rolledBack.title")
                    ),
                    h("div", null,
                      t("update.rolledBack", { version: updateState.rollbackInfo.currentVersion })
                    ),
                    h("div", { style: { marginTop: "4px", opacity: 0.9, fontSize: "12px" } },
                      t("update.rolledBack.reason", { reason: updateState.rollbackInfo.reason })
                    )
                  );
                } else {
                  statusBox = h("div", { className: "sm-updateStatusBox sm-error", style: { textAlign: "left", whiteSpace: "pre-wrap" } },
                    (updateState.error || t("update.error"))
                  );
                }
              } else if (isAvailable) {
                statusBox = h("div", { className: "sm-updateStatusBox sm-warn" }, t("update.newVersion") + " (v" + updateState.latestVersion + ")");
              } else if (updateState.notes) {
                statusBox = h("div", { className: "sm-updateStatusBox sm-warn" }, t(updateState.notes));
              } else if (isIdle && updateState.latestVersion) {
                statusBox = h("div", { className: "sm-updateStatusBox sm-success" }, t("update.isLatest"));
              }
              return statusBox || h("div", { className: "sm-updateStatusBox sm-placeholder", style: { visibility: "hidden" } }, "-");
            })()
          ),
          h("div", { className: "sm-nativeDialogFooter" },
            isAvailable ? h(React.Fragment, null,
              h("button", {
                type: "button",
                className: "sm-nativeDialogButton sm-nativeDialogCancel",
                onClick: handleClose
              }, t("update.btn.later")),
              h("button", {
                type: "button",
                className: "sm-nativeDialogButton sm-nativeDialogConfirm",
                onClick: () => updateStore.startUpdate({ openDialog: true })
              }, t("update.btn.update", { version: updateState.latestVersion }))
            ) : null,
            isUpdating ? h("button", {
              type: "button",
              className: "sm-nativeDialogButton sm-nativeDialogConfirm",
              disabled: true
            }, t("update.btn.updating")) : null,
            isDone ? h("button", {
              type: "button",
              className: "sm-nativeDialogButton sm-nativeDialogConfirm",
              onClick: handleClose
            }, t("update.btn.done")) : null,
            isError ? h(React.Fragment, null,
              h("button", {
                type: "button",
                className: "sm-nativeDialogButton sm-nativeDialogCancel",
                onClick: handleClose
              }, t("update.btn.close")),
              h("button", {
                type: "button",
                className: "sm-nativeDialogButton sm-nativeDialogConfirm",
                onClick: () => {
                  if (updateState.latestVersion && compareSemver(updateState.latestVersion, updateState.currentVersion) > 0) {
                    updateStore.startUpdate({ openDialog: true });
                  } else {
                    updateStore.checkForUpdate({ manual: true, openDialog: true });
                  }
                }
              }, t("update.btn.retry"))
            ) : null,
            (isIdle || isChecking) ? h(React.Fragment, null,
              h("button", {
                type: "button",
                className: "sm-nativeDialogButton sm-nativeDialogCancel",
                onClick: handleClose
              }, t("update.btn.close")),
              h("button", {
                type: "button",
                className: "sm-nativeDialogButton sm-nativeDialogConfirm",
                disabled: isChecking,
                style: { minWidth: "96px", whiteSpace: "nowrap" },
                onClick: () => {
                  if (!isChecking) updateStore.checkForUpdate({ manual: true, openDialog: true });
                }
              }, isChecking ? t("update.checking") : t("update.btn.check"))
            ) : null
          )
        )
      );
    }

    function SettingsIcon(props) {
      const size = props?.size || 16;
      return h("svg", {
        viewBox: "0 0 24 24",
        width: size,
        height: size,
        fill: "none",
        stroke: "currentColor",
        strokeWidth: "1.8",
        strokeLinecap: "round",
        strokeLinejoin: "round",
        "aria-hidden": "true",
        style: { display: "block", fill: "none" }
      },
        h("path", {
          d: "M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"
        }),
        h("circle", { cx: 12, cy: 12, r: 3 })
      );
    }

    function SettingsDialog(props) {
      const t = props.t || ((k, v) => {
        const dict = zh[k] || en[k] || k;
        return dict.replace(/\{(\w+)\}/g, (_, name) => String(v?.[name] ?? ""));
      });
      const handleClose = () => updateStore.closeSettingsDialog();
      useEffect(() => {
        const handler = (e) => {
          if (e.key !== "Escape" || e.defaultPrevented) return;
          if (updateStore.getSnapshot()?.dialogOpen) return;
          e.preventDefault();
          e.stopPropagation();
          handleClose();
        };
        window.addEventListener("keydown", handler);
        return () => window.removeEventListener("keydown", handler);
      }, []);

      return h(OverlayLayer, {
        className: "sm-settingsDialogLayer",
        onBackdropClick: handleClose
      },
        h("section", {
          className: "sm-nativeDialog sm-settingsDialog",
          style: { pointerEvents: "auto" },
          role: "dialog",
          "aria-modal": "true",
          "aria-labelledby": "sm-settings-dialog-title"
        },
          h("div", { className: "sm-nativeDialogHeader" },
            h("h3", { id: "sm-settings-dialog-title", className: "sm-nativeDialogTitle" }, t("settings.title")),
            renderTip(t("update.btn.close"), h("button", {
              type: "button",
              className: "sm-panelHeaderClose",
              "aria-label": t("update.btn.close"),
              onClick: handleClose
            }, h(CloseIcon, { size: 14 })))
          ),
          h("div", { className: "sm-settingsDialogBody" },
            h(SessionManagerSettingsCard, { t, compactModal: true })
          )
        )
      );
    }

    function SessionManagerSettingsCard(props) {
      useSyncDshTheme(props.useTheme);
      const t = props.t || ((k, v) => {
        const dict = zh[k] || en[k] || k;
        return dict.replace(/\{(\w+)\}/g, (_, name) => String(v?.[name] ?? ""));
      });
      const updateState = useSyncExternalStore(
        (cb) => updateStore.subscribe(cb),
        () => updateStore.getSnapshot(),
        () => updateStore.getSnapshot()
      );
      const autoCheck = updateStore.getAutoCheck();

      const isChecking = updateState.status === "checking";
      const isUpdating = updateState.status === "updating";
      const isAvailable = updateState.status === "available";

      const onToggleAutoCheck = (e) => {
        updateStore.setAutoCheck(e.target.checked);
      };
      const currentRegistry = updateStore.getRegistry();
      const onRegistryChange = (e) => {
        updateStore.setRegistry(e.target.value);
      };
      // Dialog opacity reads straight from the shared preference store, so
      // moving the slider updates every plugin dialog immediately.
      const dialogOpacity = updateStore.getDialogOpacity();
      const dialogOpacityRange = updateStore.DIALOG_OPACITY.max - updateStore.DIALOG_OPACITY.min;
      const dialogOpacityPct = (dialogOpacityRange > 0
        ? Math.max(0, Math.min(100, Math.round(((dialogOpacity - updateStore.DIALOG_OPACITY.min) / dialogOpacityRange) * 100)))
        : 100) + "%";
      const onDialogOpacityChange = (e) => {
        updateStore.setDialogOpacity(e.target.value);
      };
      const footerIconOnly = updateStore.getFooterIconOnly();
      const onToggleFooterIconOnly = (e) => {
        updateStore.setFooterIconOnly(e.target.checked);
      };

      useEffect(() => {
        if (props.compactModal) return;
        try { updateStore.checkRecentStatus().catch(() => {}); } catch (_) {}
      }, [props.compactModal]);

      const runningV = updateState.currentVersion || updateState.runningVersion || CURRENT_VERSION;
      const hasInstalledDiff = !!(updateState.installedVersion && compareSemver(updateState.installedVersion, runningV) > 0);

      return h("div", { className: "sm-settingsCard" },
        props.compactModal ? null : h("div", { className: "sm-settingsHeader" },
          h("h3", { className: "sm-settingsTitle" },
            h(NpmIcon, { size: 18 }),
            h("span", null, t("settings.title")),
            h("span", { className: "sm-settingsTag" }, "v" + runningV)
          )
        ),
        props.compactModal ? null : h("div", { className: "sm-settingsSection" },
          h("div", { className: "sm-settingsSectionHeader" },
            h("div", { className: "sm-settingsSectionTitle" }, t("settings.versionSection")),
            h("div", { className: "sm-settingsVersionActions" },
              h("button", {
                type: "button",
                className: "sm-nativeDialogButton sm-settingsCheckBtn",
                disabled: isChecking || isUpdating,
                onClick: () => updateStore.checkForUpdate({ manual: true, openOnFound: false, openDialog: false })
              }, isChecking ? t("update.checking") : t("update.btn.check")),
              isAvailable ? h("button", {
                type: "button",
                className: "sm-nativeDialogButton sm-nativeDialogConfirm sm-settingsCheckBtn",
                disabled: isUpdating,
                onClick: () => updateStore.startUpdate({ openDialog: true })
              }, isUpdating ? t("update.btn.updating") : t("update.btn.update", { version: updateState.latestVersion })) : null
            )
          ),
          h("div", { className: "sm-settingsVersionBox" },
            h("div", { className: "sm-settingsRow" },
              h("span", null, hasInstalledDiff ? t("update.runningVersion") : t("update.currentVersion")),
              h("span", { style: { fontFamily: "monospace" } }, "v" + runningV)
            ),
            hasInstalledDiff ? h("div", { className: "sm-settingsRow" },
              h("span", null, t("update.installedVersion")),
              h("span", { style: { fontFamily: "monospace" } }, "v" + updateState.installedVersion)
            ) : null,
            h("div", { className: "sm-settingsRow" },
              h("span", null, t("update.latestVersion")),
              h("span", { style: { fontFamily: "monospace" } },
                updateState.latestVersion ? "v" + updateState.latestVersion : (isChecking ? t("update.checking") : "-")
              )
            )
          ),
          h(React.Fragment, null,
            updateState.notes ? h("div", { className: "sm-updateStatusBox sm-warn" },
              t(updateState.notes)
            ) : null,
            updateState.status === "available" ? h("div", { className: "sm-updateStatusBox sm-warn" },
              t("update.newVersion") + " (v" + updateState.latestVersion + ")"
            ) : null,
            updateState.status === "updating" ? h("div", { className: "sm-updateStatusBox sm-warn" },
              t("update.installing")
            ) : null,
            updateState.status === "done" || (updateState.status === "idle" && hasInstalledDiff && !updateState.notes)
              ? h("div", { className: "sm-updateStatusBox sm-success", style: { whiteSpace: "pre-wrap" } },
                updateDoneMessage(t, updateState))
              : null,
            updateState.status === "error" ? h("div", {
              className: "sm-updateStatusBox " + (updateState.rollbackInfo ? "sm-warn" : "sm-error"),
              style: { whiteSpace: "pre-wrap" }
            },
              updateState.rollbackInfo
                ? (t("update.rolledBack", { version: updateState.rollbackInfo.currentVersion }) + "\n" + t("update.rolledBack.reason", { reason: updateState.rollbackInfo.reason }))
                : (updateState.error || t("update.error"))
            ) : null
          )
        ),
        h("div", { className: "sm-settingsSection" },
          h("div", { className: "sm-settingsSectionTitle" }, t("settings.prefSection")),
          h("div", { className: "sm-settingsRow" },
            h("span", null, t("update.autoCheck")),
            h("label", { className: "sm-settingsCheckbox" },
              h("input", {
                type: "checkbox",
                checked: autoCheck,
                onChange: onToggleAutoCheck,
                "aria-label": t("update.autoCheck")
              })
            )
          ),
          h("div", { className: "sm-settingsRow" },
            h("span", null, t("settings.registry")),
            h("select", {
              className: "sm-settingsSelect",
              value: currentRegistry,
              onChange: onRegistryChange,
              "aria-label": t("settings.registry")
            },
              h("option", { value: "registry.npmjs.org" }, t("settings.registry.npm")),
              h("option", { value: "registry.npmmirror.com" }, t("settings.registry.china")),
              h("option", { value: "127.0.0.1:4873" }, t("settings.registry.local"))
            )
          ),
          h("div", { className: "sm-settingsRow" },
            h("div", { className: "sm-settingsRowLeft" },
              h("span", null, t("settings.dialogOpacity")),
              h("span", { className: "sm-settingsHint sm-settingsHintInline" }, t("settings.dialogOpacity.hint"))
            ),
            h("div", { className: "sm-settingsSlider" },
              h("input", {
                type: "range",
                className: "sm-settingsRange",
                style: { "--sm-range-pct": dialogOpacityPct },
                min: updateStore.DIALOG_OPACITY.min,
                max: updateStore.DIALOG_OPACITY.max,
                step: updateStore.DIALOG_OPACITY.step,
                value: dialogOpacity,
                "aria-label": t("settings.dialogOpacity"),
                "aria-valuemin": updateStore.DIALOG_OPACITY.min,
                "aria-valuemax": updateStore.DIALOG_OPACITY.max,
                "aria-valuenow": dialogOpacity,
                "aria-valuetext": t("settings.dialogOpacity.value", { value: dialogOpacity }),
                onChange: onDialogOpacityChange
              }),
              h("span", { className: "sm-settingsRangeValue" }, t("settings.dialogOpacity.value", { value: dialogOpacity })),
              h("button", {
                type: "button",
                className: "sm-settingsResetBtn",
                disabled: dialogOpacity === updateStore.DIALOG_OPACITY.default,
                onClick: () => updateStore.resetDialogOpacity()
              }, t("settings.dialogOpacity.reset"))
            )
          ),
          h("div", { className: "sm-settingsRow" },
            h("div", { className: "sm-settingsRowLeft" },
              h("span", null, t("settings.footerIconOnly")),
              h("span", { className: "sm-settingsHint sm-settingsHintInline" }, t("settings.footerIconOnly.hint"))
            ),
            h("label", { className: "sm-settingsCheckbox" },
              h("input", {
                type: "checkbox",
                checked: footerIconOnly,
                onChange: onToggleFooterIconOnly,
                "aria-label": t("settings.footerIconOnly")
              })
            )
          ),
          ...Object.keys(updateStore.sidebarOptions).map(key => h("div", { key, className: "sm-settingsRow" },
            h("div", { className: "sm-settingsRowLeft" },
              h("span", null, t("settings." + key)),
              h("span", { className: "sm-settingsHint sm-settingsHintInline" }, t("settings." + key + ".hint"))
            ),
            h("label", { className: "sm-settingsCheckbox" },
              h("input", {
                type: "checkbox", checked: updateStore.getSidebarOption(key), "aria-label": t("settings." + key),
                onChange: event => updateStore.setSidebarOption(key, event.target.checked)
              })
            )
          ))
        ),
        h("div", { className: "sm-settingsSection" },
          h("div", { className: "sm-settingsSectionTitle" }, t("settings.projectSection")),
          h("div", { className: "sm-settingsRow" },
            h("div", { className: "sm-settingsProjectLeft" },
              h("span", { className: "sm-settingsProjectLabel" },
                h(GithubIcon, { size: 14 }),
                h("span", null, t("settings.github"))
              ),
              h("a", {
                href: "https://github.com/hkkz9522/dsh-session-manager",
                target: "_blank",
                rel: "noopener noreferrer",
                className: "sm-settingsLink"
              }, "hkkz9522/dsh-session-manager")
            ),
            h("div", { className: "sm-settingsBadgeActions" },
              renderTip(t("settings.star.tip"), h("a", {
                href: "https://github.com/hkkz9522/dsh-session-manager",
                target: "_blank",
                rel: "noopener noreferrer",
                className: "sm-settingsBadgeLink",
                "aria-label": t("settings.star.tip")
              },
                h(StarIcon, { size: 14 }),
                h("span", null, t("settings.star"))
              )),
              renderTip(t("settings.feedback.tip"), h("a", {
                href: "https://github.com/hkkz9522/dsh-session-manager/issues",
                target: "_blank",
                rel: "noopener noreferrer",
                className: "sm-settingsBadgeLink",
                "aria-label": t("settings.feedback.tip")
              },
                h(IssueIcon, { size: 14 }),
                h("span", null, t("settings.feedback"))
              ))
            )
          )
        )
      );
    }

    // The menu is dismissed before run() returns. Keep confirmation in the
    // shell overlay, independent of the current selection and manager panel.
    function installSessionDeleteMenu(ctx, actions) {
      const menus = ctx.contextMenus;
      if (typeof menus?.register !== "function") return;
      let target = null;
      let submitting = false;
      const listeners = new Set();
      const subscribe = fn => { listeners.add(fn); return () => listeners.delete(fn); };
      const read = () => target;
      const show = value => { target = value; for (const fn of listeners) fn(); };
      const eligible = (id, list = ctx.sessions.list.getSnapshot()) => {
        const s = list?.byId?.[id];
        return s && s.id === id && !s.blank && !s.placeholder && s.origin !== "side" && s.origin !== "subagent" ? s : null;
      };
      const sameTarget = (s, item) => s && s.createdAt === item.createdAt && s.displayTitle === item.title;
      function SidebarDeleteDialog(props) {
        const t = props.t || smTranslate;
        const item = useSyncExternalStore(subscribe, read, read);
        const row = props.useSessions(list => item && eligible(item.id, list));
        const running = props.useSessionStatus?.(status => item && status?.get?.(item.id)?.running) ?? row?.running;
        const valid = item && sameTarget(row, item);
        const preview = useDeletePreview(valid ? item : null);
        useEffect(() => {
          if (item && !valid && item === target) show(null);
        }, [item, valid]);
        if (!valid) return null;
        const cancel = () => { if (target === item) show(null); };
        const blocked = preview.loading || Boolean(preview.error);
        return h(ConfirmDialog, {
          open: true, danger: true, busy: false, onCancel: cancel, onClose: cancel,
          title: t("confirm.delete.title"),
          description: h(React.Fragment, null, t("confirm.delete.desc", { title: item.displayTitle }),
            h("div", { className: "sm-sidebarDeleteId" }, item.id)),
          ...deleteWarningProps(t, preview, running),
          confirmDisabled: blocked, confirmLabel: t("confirm.delete.confirm"), cancelLabel: t("confirm.cancel"),
          onConfirm: async () => {
            if (blocked || submitting || target !== item) return;
            if (!sameTarget(eligible(item.id), item)) { cancel(); return; }
            submitting = true;
            cancel();
            try { await props.onRemove(item.id, preview.previewToken); }
            catch (e) { window.alert(t("error.operation", { message: e.message || String(e) })); }
            finally { submitting = false; }
          }
        });
      }
      ctx.slots.inject("contextMenu.icon", () => ctx.slots.register({
        name: "contextMenu.icon", key: "session-manager.trash", id: "session-manager-trash"
      }, HeaderTrashIcon));
      ctx.slots.inject("shell.overlay", () => ctx.slots.register({
        name: "shell.overlay", id: "session-manager-sidebar-delete", locale: NS, inject: actions
      }, SidebarDeleteDialog));
      ctx.effect(() => menus.register({
        target: "session", id: "session-manager.delete", order: 700,
        observe: () => [ctx.sessions.list, ctx.locale].filter(s => typeof s?.subscribe === "function"),
        resolve: ({ sessionId, displayTitle }) => {
          const captured = eligible(sessionId);
          if (!captured) return [];
          return [{
            id: "delete", label: smTranslate("confirm.delete.title"), icon: { key: "session-manager.trash" },
            separatorBefore: true, afterContent: true, danger: true, disabled: submitting,
            run: () => {
              const s = eligible(sessionId);
              if (!s || submitting || captured.createdAt !== s.createdAt) return;
              show({ id: sessionId, createdAt: s.createdAt, title: s.displayTitle, displayTitle: displayTitle || s.displayTitle || sessionId });
            }
          }];
        }
      }), "session-manager: session menu delete");
    }

    function apply(ctx) {
      activeClientCtx = ctx;
      ctx.effect(() => {
        const refresh = () => { if (annotationStore.hasSubscribers()) void annotationStore.load(true); };
        window.addEventListener("focus", refresh);
        let channel;
        try {
          if (typeof BroadcastChannel === "function") {
            channel = new BroadcastChannel("dsh-session-manager-annotations-v1");
            channel.onmessage = event => { if (event.data?.type === "changed") refresh(); };
            annotationStore.notify = () => channel.postMessage({ type: "changed" });
          }
        } catch (_) { /* unavailable browser messaging: focus refresh still works */ }
        return () => { window.removeEventListener("focus", refresh); channel?.close(); annotationStore.notify = null; };
      }, "session-manager: annotation synchronization");
      ctx.effect(() => ctx.locale.register(NS, { zh, en, ru }), "session-manager: dictionaries");
      ctx.effect(() => {
        const syncLanguage = (rawLocale) => {
          let resolved = normalizeClientLocale(rawLocale);
          if (!resolved) {
            try {
              const bound = ctx.locale && typeof ctx.locale.bind === "function" ? ctx.locale.bind(NS) : null;
              if (typeof bound === "function") {
                const sample = bound("marks.favorite");
                if (sample === ru["marks.favorite"]) resolved = "ru";
                else if (sample === en["marks.favorite"]) resolved = "en";
                else if (sample === zh["marks.favorite"]) resolved = "zh";
              }
            } catch (_) {}
          }
          if (!resolved) return;
          if (typeof window !== "undefined") window.__smActiveLanguage = resolved;
          try { Promise.resolve(callApi("/language", { language: resolved })).catch(() => {}); } catch (_) {}
        };
        try {
          const initial = typeof ctx.locale?.getLocale === "function" ? ctx.locale.getLocale() : undefined;
          syncLanguage(initial);
        } catch (_) {}
        let disposeListener;
        try {
          if (typeof ctx.on === "function") {
            disposeListener = ctx.on("locale/change", (snapshot) => {
              syncLanguage(snapshot?.active);
            });
          }
        } catch (_) {}
        return typeof disposeListener === "function" ? disposeListener : undefined;
      }, "session-manager: active language");
      const getCurrentSessionId = () => {
        try {
          const id = ctx.uiWorkspace?.mainReference?.sessionId
            || ctx.uiWorkspace?.selection?.getSnapshot?.()?.sessionId
            || ctx.sessions?.list?.getSnapshot?.()?.current;
          return typeof id === "string" && id ? id : null;
        } catch (_) {
          return null;
        }
      };

      const isCurrentSession = (id) => {
        if (!id) return false;
        return getCurrentSessionId() === id;
      };

      const clearCurrentSession = () => {
        const uiWorkspace = ctx.uiWorkspace;
        if (uiWorkspace && typeof uiWorkspace.clearMain === "function") {
          try { uiWorkspace.clearMain(); } catch (_) {}
        } else if (uiWorkspace && typeof uiWorkspace.startSession === "function") {
          try { uiWorkspace.startSession(); } catch (_) {}
        }
        if (ctx.sessions && typeof ctx.sessions.clear === "function") {
          try { ctx.sessions.clear(); } catch (_) {}
        }
      };

      const openSessionById = (sessionId) => {
        const uiWorkspace = ctx.uiWorkspace;
        if (uiWorkspace && typeof uiWorkspace.openSession === "function") {
          uiWorkspace.openSession(sessionId);
          return;
        }
        const sessions = ctx.sessions;
        if (sessions && typeof sessions.retain === "function") {
          // The bare retain() returns a SessionReference whose release()
          // tears down the in-memory binding; the user normally expects the
          // session to stay open, so a header-less build simply keeps it.
          sessions.retain(sessionId, { source: "mainView" });
          return;
        }
        if (sessions && typeof sessions.open === "function") {
          sessions.open(sessionId);
          return;
        }
        throw new Error("session-manager: no Session open API on this DSH host");
      };

      const actions = () => ({
        // DSH 0.1.6+ removed ctx.sessions.open(); the navigation owner is
        // `ctx.uiWorkspace.openSession()`, and the bare SessionController only
        // exposes `retain()`. Pick the live surface so navigation works across
        // every supported host build.
        onOpen: openSessionById,
        onArchive: async (sessionId) => {
          // DSH's own archive command (uiWorkspace -> workspaces -> the host API)
          // keeps the client workspace model, the pin set and the main view in
          // step; the plugin endpoint is only the fallback (issue #26).
          await runArchiveCommand("archive", sessionId);
        },
        onUnarchive: async (sessionId) => {
          for (const [, rec] of workspaceArchiveStore.getAllRecords()) {
            if (rec.archived === true && Array.isArray(rec.sessionIds) && rec.sessionIds.includes(sessionId)) {
              if (typeof window !== "undefined" && typeof window.alert === "function") {
                const msg = (typeof t === "function" ? t("error.workspaceArchived") : null) || "所属工作区已归档，无法取消归档该会话。请先在工作区管理中恢复工作区。";
                window.alert(msg);
              }
              return;
            }
          }
          // DSH ships the inverse command in 0.2.x; the old assumption that only
          // archive existed is what made unarchive bypass client state.
          await runArchiveCommand("unarchive", sessionId);
        },
        onRemove: async (sessionId, previewToken) => {
          const response = await callApi("/delete", { sessionId, previewToken });
          if (!response.ok) {
            if (Array.isArray(response.deletedSubagents) && response.deletedSubagents.length > 0) {
              try { await annotationStore.load(true); } catch (_) {}
              try { await ctx.sessions?.refresh?.(); } catch (_) {}
              try { await ctx.workspaces?.refresh?.(); } catch (_) {}
            }
            const err = new Error(response.error || "delete failed");
            err.deletedSubagents = response.deletedSubagents || [];
            err.remainingSessions = response.remainingSessions || [sessionId];
            err.partialFailure = Boolean(response.partialFailure);
            throw err;
          }
          await annotationStore.load(true);
          if (response.result?.warning) window.alert(response.result.warning);
          if (isCurrentSession(sessionId)) {
            clearCurrentSession();
          }
          try { await ctx.sessions?.refresh?.(); } catch (_) {}
          try { await ctx.workspaces?.refresh?.(); } catch (_) {}
        },
        onMove: async (sessionId, targetWorkspaceId, targetRevision) => {
          const wasCurrent = isCurrentSession(sessionId);
          const response = await callApi("/move", { sessionId, targetWorkspaceId, targetRevision });
          if (!response.ok) throw new Error(response.error || "move failed");
          if (response.result?.restartRequired) {
            try {
              const msg = (typeof t === "function" ? t("move.restartRequired") : null) || "会话已成功移动至目标工作区，但当前工作目录需要在重启 DSH 后生效。";
              window.alert(msg);
            } catch (_) {}
          }
          const refreshMovedSession = async () => {
            await Promise.allSettled([
              typeof ctx.workspaces?.refresh === "function" ? ctx.workspaces.refresh() : Promise.resolve(),
              ctx.sessions.refresh()
            ]);
            if (wasCurrent && ctx.sessions.list.getSnapshot().byId[sessionId] !== undefined) {
              try { openSessionById(sessionId); } catch (_) {}
            }
          };
          // The 0.4.6+ move path keeps the live agent/session intact (no
          // session/disposed, no half-resumed Session object), so the chat
          // panel keeps the in-memory session as active. We still refresh
          // the workspace + session-list projections so the destination
          // workspace and the moved row appear without a manual refresh.
          await refreshMovedSession();
          setTimeout(() => { void refreshMovedSession(); }, 250);
          setTimeout(() => { void refreshMovedSession(); }, 900);
        },
        onMigrate: async (sessionId, toPreset) => {
          const wasCurrent = isCurrentSession(sessionId);
          const response = await callApi("/preset-migrate", { sessionId, toPreset });
          if (!response.ok) throw new Error(response.error || "preset migration failed");
          if (response.result?.restartRequired) {
            try {
              if (typeof window !== "undefined" && typeof window.alert === "function") {
                const msg = (typeof t === "function" ? t("migrate.restartRequired") : null) || "预设已写入会话记录，但当前运行中的会话无法原地重组合，请重启 DSH 后生效。";
                window.alert(msg);
              }
            } catch (_) {}
          }
          // The current DSH client session store derives agentPreset from
          // the refreshed projection; older builds exposed noteAgentPreset,
          await ctx.sessions.refresh();
          // The migrate rewrite happens in-process on the live session, so
          // we just need a delayed baseline to let the api-gateway's projection
          // settle before re-activating the in-memory session.
          setTimeout(() => {
            void ctx.sessions.refresh().then(() => {
              if (wasCurrent) {
                try { openSessionById(sessionId); } catch (_) {}
              }
            }).catch(() => {});
          }, 250);
          return response.result;
        },
        onOpenPanel: () => panelStore.toggle(),
        onBulkRefresh: async (action, meta) => {
          const currentBefore = getCurrentSessionId();
          if (action === "delete" || action === "archive") {
            const items = meta?.items || meta?.result?.items || [];
            const successIds = items
              .filter(item => item && (item.status === "success" || item.ok === true))
              .map(item => item.sessionId);
            if (successIds.some(isCurrentSession)) {
              clearCurrentSession();
            }
          }
          try { await ctx.sessions?.refresh?.(); } catch (_) { /* ignore */ }
          try { await ctx.workspaces?.refresh?.(); } catch (_) { /* ignore */ }
          if (currentBefore && isCurrentSession(currentBefore) && (action === "delete" || action === "archive")) {
            const sessionsSnapshot = ctx.sessions?.list?.getSnapshot?.();
            const workspacesSnapshot = ctx.workspaces?.list?.getSnapshot?.();
            const deleted = sessionsSnapshot?.byId && sessionsSnapshot.byId[currentBefore] === undefined;
            const archived = Array.isArray(workspacesSnapshot?.archivedSessionIds) && workspacesSnapshot.archivedSessionIds.includes(currentBefore);
            if (deleted || archived) {
              clearCurrentSession();
            }
          }
        },
        useSessions: (selector = s => s) => useSyncExternalStore(
          (cb) => (ctx.sessions?.list?.subscribe ? ctx.sessions.list.subscribe(cb) : () => {}),
          () => (ctx.sessions?.list?.getSnapshot ? selector(ctx.sessions.list.getSnapshot()) : selector({ ids: [], byId: {} })),
          () => (ctx.sessions?.list?.getSnapshot ? selector(ctx.sessions.list.getSnapshot()) : selector({ ids: [], byId: {} }))
        ),
        useWorkspaces: (selector = s => s) => useSyncExternalStore(
          (cb) => (ctx.workspaces?.list?.subscribe ? ctx.workspaces.list.subscribe(cb) : () => {}),
          () => (ctx.workspaces?.list?.getSnapshot ? selector(ctx.workspaces.list.getSnapshot()) : selector({ items: [] })),
          () => (ctx.workspaces?.list?.getSnapshot ? selector(ctx.workspaces.list.getSnapshot()) : selector({ items: [] }))
        ),
      });
      if (typeof ctx.inject === "function") {
        ctx.inject(["contextMenus"], scoped => installSessionDeleteMenu(scoped, actions));
        ctx.inject(["remote", ctx.workspaces?.environments ? "remote:models" : "remote.models"], scoped => {
          scoped.effect(() => {
            const request = () => scoped.remote.models.catalog();
            loadModelCatalog = request;
            return () => { if (loadModelCatalog === request) loadModelCatalog = null; };
          }, "session-manager: model catalog");
        });
      } else {
        if (ctx.contextMenus) installSessionDeleteMenu(ctx, actions);
        loadModelCatalog = () => ctx.remote?.models?.catalog();
      }
      ctx.slots.inject("conversation.session.header.actions", () => ctx.slots.register({
        name: "conversation.session.header.actions",
        id: "session-manager-header",
        order: 0,
        locale: NS,
        inject: () => actions()
      }, HeaderAction));
      ctx.slots.inject("sidebar.footer.action", () => ctx.slots.register({
        name: "sidebar.footer.action",
        id: "session-manager-footer",
        order: 30,
        locale: NS,
        inject: () => actions()
      }, FooterAction));
      for (const position of ["trailing", "hover"]) {
        const slot = "sidebar.session.row." + position;
        ctx.slots.inject(slot, () => ctx.slots.register({
          name: slot, id: "session-manager-marks-" + position, order: 50, locale: NS
        }, props => SidebarMarks({ ...props, details: position === "hover" })));
      }
      ctx.slots.inject("plugins.bundle.config", () => ctx.slots.register({
        name: "plugins.bundle.config",
        id: "dsh-session-manager-bundle-config",
        key: "dsh-session-manager",
        locale: NS,
        inject: () => actions()
      }, (ownerProps = {}) => (ownerProps?.view === "summary" ? null : h(SessionManagerSettingsCard, ownerProps))));

      try {
        if (typeof ctx.inject === "function") {
          ctx.inject(["settingsScope"], (scoped) => {
            if (scoped && scoped.slots) {
              scoped.slots.inject("settings.plugin.item", () => scoped.slots.register({
                name: "settings.plugin.item",
                id: "session-manager-settings-scoped",
                key: "dsh-session-manager",
                locale: NS,
                inject: () => actions()
              }, SessionManagerSettingsCard));
            }
          });
        }
      } catch (_) {}

      ctx.slots.inject("settings.plugin.item", () => ctx.slots.register({
        name: "settings.plugin.item",
        id: "session-manager-settings",
        key: "dsh-session-manager",
        order: 50,
        locale: NS,
        inject: () => actions()
      }, SessionManagerSettingsCard));

      ctx.effect(() => {
        try {
          updateStore.checkRecentStatus().catch(() => {});
        } catch (_) {}
      }, "session-manager: check update status on boot");

      ctx.effect(() => {
        const syncPreference = event => {
          if (event.key === "dsh-session-manager-registry") {
            updateStore.resetCheckSource();
          } else if (event.key === "dsh-session-manager-auto-check") {
            if (updateStore.getAutoCheck()) updateStore.scheduleAutoCheck();
            else {
              updateStore.cancelScheduledCheck();
              if (!updateStore.activeCheck?.manual) updateStore.cancelCheck();
            }
          } else if (Object.values(updateStore.sidebarOptions).includes(event.key)) {
            updateStore.sidebarValues = {};
          } else return;
          updateStore._notify();
        };
        window.addEventListener("storage", syncPreference);
        updateStore.scheduleAutoCheck();
        return () => {
          window.removeEventListener("storage", syncPreference);
          updateStore.cancelScheduledCheck();
          updateStore.cancelCheck();
        };
      }, "session-manager: auto update check");

      ctx.effect(() => {
        const disposes = [];
        if (ctx.workspaces?.list) {
          const d = workspaceArchiveStore.installWorkspaceModel(ctx.workspaces.list);
          if (typeof d === "function") disposes.push(d);
          const visibility = sidebarVisibility.install(ctx.workspaces.list);
          if (typeof visibility === "function") disposes.push(visibility);
        }
        if (ctx.workspaces) {
          const d = workspaceArchiveStore.installWorkspaceCreate(ctx.workspaces);
          if (typeof d === "function") disposes.push(d);
        }
        if (ctx.uiWorkspace) {
          const d = workspaceArchiveStore.installConnectWorkspace(ctx.uiWorkspace);
          if (typeof d === "function") disposes.push(d);
        }
        return () => {
          for (const d of disposes) {
            try { d(); } catch (_) {}
          }
        };
      }, "session-manager: workspace sidebar hide");

      ctx.effect(() => {
        const off = installCustomDropdownInterceptor();
        return () => {
          try { if (typeof off === "function") off(); } catch (_) {}
        };
      }, "session-manager: custom select popups");

      // Keep <html data-sm-theme> in step with DSH through the official theme
      // event. ui-layout's ThemePresenter subscribes to the same event and
      // writes documentElement.colorScheme plus body[data-ds-dark-theme], so
      // this is the authoritative change signal; the DOM observer above still
      // covers plain attribute flips, and a theme whose tokens change without
      // touching an observed attribute would otherwise leave the mirror stale.
      // The mirror only feeds two cosmetic branches (the token-less opacity
      // fallback and the priority colours) -- native UA chrome is DSH's job.
      try {
        if (typeof ctx.on === "function") {
          ctx.effect(() => {
            const off = ctx.on("theme/change", () => smApplyTheme());
            return () => { try { if (typeof off === "function") off(); } catch (_) {} };
          }, "session-manager: theme mirror");
        }
      } catch (_) { /* theme service absent: the DOM observer is enough */ }
    }

    const inject = ["slots", "sessions", "workspaces", "locale", "uiWorkspace"];

    exports.apply = apply;
    exports.inject = inject;
    exports.resolveApiBase = resolveApiBase;
    exports.updateStore = updateStore;
    exports.panelStore = panelStore;
    exports.compareSemver = compareSemver;
    exports.OverlayLayer = OverlayLayer;
    exports.UpdateDialog = UpdateDialog;
    exports.ConfirmDialog = ConfirmDialog;
    exports.MoveDialog = MoveDialog;
    exports.MigratePresetDialog = MigratePresetDialog;
    exports.BatchPreviewDialog = BatchPreviewDialog;
    exports.BatchResultDialog = BatchResultDialog;
    exports.BulkTagInputDialog = BulkTagInputDialog;
    exports.BulkChoiceDialog = BulkChoiceDialog;
    exports.AnnotationDialog = AnnotationDialog;
    exports.SessionManagerSettingsCard = SessionManagerSettingsCard;
    exports.SettingsDialog = SettingsDialog;
    exports.SettingsIcon = SettingsIcon;
    exports.WhaleIcon = WhaleIcon;
    exports.NpmIcon = NpmIcon;
    exports.CloseIcon = CloseIcon;
    exports.SearchIcon = SearchIcon;
    exports.NoteIcon = NoteIcon;
    exports.EmptyIcon = EmptyIcon;
    exports.StarIcon = StarIcon;
    exports.IssueIcon = IssueIcon;
    exports.workspaceArchiveStore = workspaceArchiveStore;
    exports.WorkspaceArchiveIcon = WorkspaceArchiveIcon;
    exports.executeArchiveWorkspace = executeArchiveWorkspace;
    exports.executeUnarchiveWorkspace = executeUnarchiveWorkspace;
    exports.openCustomSelect = openCustomSelect;
    exports.closeCustomSelect = closeCustomSelect;
    exports.installCustomDropdownInterceptor = installCustomDropdownInterceptor;
    exports.getTargetSmSelect = getTargetSmSelect;
    exports.SM_SELECT_SELECTOR = SM_SELECT_SELECTOR;
    return module.exports;
  }
});
