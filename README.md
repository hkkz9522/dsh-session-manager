# dsh-session-manager — session and workspace manager for DeepSeek Harness

English | [中文](README.zh.md) | [Русский](README.ru.md)

[![npm version](https://img.shields.io/npm/v/dsh-session-manager)](https://www.npmjs.com/package/dsh-session-manager)
[![DeepSeek Harness](https://img.shields.io/badge/DeepSeek%20Harness-upstream-1082ff)](https://github.com/deepseek-ai/deepseek-harness)
[![GitHub](https://img.shields.io/badge/GitHub-repository-blue)](https://github.com/hkkz9522/dsh-session-manager)
[![CI](https://github.com/hkkz9522/dsh-session-manager/actions/workflows/ci.yml/badge.svg)](https://github.com/hkkz9522/dsh-session-manager/actions/workflows/ci.yml)
[![Awesome DSH Plugin](https://awesome-dsh-plugin.com/badge.svg)](https://awesome-dsh-plugin.com)

## 0 Overview

Group, archive or restore workspaces in DeepSeek Harness, move sessions between workspaces and delete sessions you no longer need. Organize sessions with favorites, review flags, priorities, tags and notes. You can also migrate Agent presets, change models and set reasoning effort in bulk.

The Web UI and Desktop app share the same plugin Host/client functionality; environment-specific installation notes are documented below.

## 1 Features

### 1.1 Session lifecycle management

- **Delete** is irreversible and always asks for confirmation. Deleting a parent session also deletes its descendant subagent sessions. You can delete saved sessions, including imported conversations, without opening them first. On supported hosts, right-click a sidebar session or click its `⋯` menu and choose **Delete session**. Check the title, ID and affected descendants before confirming.
- The confirmation dialog shows the number of associated subagent sessions or tells you when none were found. You can only confirm after the check succeeds. The Cancel and Delete buttons stay in place when the result arrives. If the check fails, expand the error details or retry.
- On DSH 0.4, regular deletion stops activity for the confirmed session and its descendants, waits for writes to finish and reserves the entire set with the host. If a session is busy, deletion of that set does not start. If deletion fails partway through, the plugin reports which sessions were deleted and which remain. Completed deletions are permanent.
- **Projection cache cleanup**: session deletion also removes its checkpoint and retained legacy cache entry, including cascaded subagents and batch deletion. Delayed writes from the deleted lifecycle are blocked. Cleanup failures are reported as warnings; they do not undo session deletion. The configured DSH home may be a junction or symbolic link; links inside cache paths remain restricted.
- **Archive / Unarchive** moves a session in and out of the active list while retaining its conversation history. Associated Git worktrees may be cleaned up according to DSH's settings.
- **Move to workspace** keeps history and archive status. DSH 0.4 identifies workspaces by ID, even if they share a name or main folder. Review the destination folders before moving. The session switches to the new working directory and environment, which may grant write access to additional folders. Resolve any warnings about running tasks, queued input, remote hosts or unavailable directories first. A folder match alone never assigns an unowned session on DSH 0.4.
- After a live move, new forks and side conversations inherit the destination directory. If DSH cannot update the data used for forks, close the session and retry the move.
- **Migrate Agent preset** recomposes an idle live Agent's preset in place so the new tools take effect on the next turn without restarting DSH (while noting in the dialog that existing chat context is preserved and some plugin state may still require restarting DSH; if the host cannot recompose in place, it alerts cleanly), rewrites cold artifacts' latest `agent-preset/selected` event (or header if absent), and invalidates stale projection caches without modifying chat history.
- The preset dialog opens with its choices ready. The action button indicates preparation; click it again to cancel. Preparation failures appear in the panel and can be retried.
- Presets can be switched only while the session is idle. Stop the task or wait for the current turn to finish before switching; no change is queued for a later turn.
- **Git Worktree**: cross-workspace moves are refused when a session has a recorded Worktree association or uses a Git indirection directory. Archiving follows DSH's Worktree cleanup settings. Deleting a session does not remove project directories, Git worktrees, or branches. [DSH worktree archive guide](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/docs/upgrade-guide/v0.2.2-rc.1/archive-worktrees/guide.md)

Single and batch moves use a workspace tree. Preset migration uses a dropdown list.

### 1.2 Session shortcuts

- **Favorites / Review-later** are manual flags that survive archive and session end; neither is cleared automatically.
- **Sidebar markers** show favorites, review flags and non-default priorities beside the timestamp. Hover for details. The Workspaces tab totals each category across active and archived sessions, excluding blank sessions, subagents and side conversations. Default P3 and zero counts stay hidden.
- **Search** matches title, session ID, note and tags case-insensitively, trims whitespace, and never reads chat history.
- **Filters and sorting** combine workspace (All / Ungrouped / specific), archive status (All / Active / Archived), run status, favorites, review later, tags, and priority. The **Run status** button cycles through any status, running, and not running. Sort by recently updated (default), least recently updated, newest created, oldest created, name ascending (A-Z), name descending (Z-A), or **priority (1 → 5)**.
- **Priority** ranges from **1 (Highest)** to **5 (Lowest)**. An unset priority is equivalent to **P3 (Normal)**. Clearing priority restores P3 and preserves other annotations.
- **Tags / Notes**: up to 20 tags per session (≤ 32 characters each) and a 2000-character note. Both English `,` and Chinese `，` are separators, whitespace is trimmed, duplicate tags are merged case-insensitively.
- **Existing tags** are available in Tags/Notes from the title bar and session manager. Click to select or deselect, or type new tags. In bulk Add tags, deselecting a tag leaves existing session tags intact.
- **AI-assisted tagging.** Choose **Copy Prompt** in the annotation editor and paste it into the conversation you want to organize. The prompt asks for searchable tags and a short note covering confirmed results and any agreed next step. It requests a priority only if you explicitly assigned one. Paste the JSON reply into the editor, choose **Import**, review the fields, then choose **Save annotations**. Omitting `priority` keeps the current setting.
- Annotations live in plain text under the DSH home (`dsh-session-manager/annotations.v1.json`), keyed by session ID. Same-origin client instances stay in sync via `BroadcastChannel`. Saves are durable across crashes; revision conflicts surface a "load latest" prompt.

### 1.3 Bulk management

- Click **Batch process** to show row checkboxes. The button changes to **Exit batch process** in place. **Select all in filter** and **Clear selection** appear beside the selection count inside the bulk action bar.
- Select up to 200 sessions to archive or restore them, edit annotations and priority, move them to a workspace, migrate their preset, change their model, or delete them. **Add tags** merges tags case-insensitively. If the merged list exceeds 20 tags, that session keeps its original tags and appears under **Failed**.
- A vertical line separates the two buttons in each first-row pair. Use the left side to archive, favorite, mark for review, add tags or set priority. The right side undoes the matching action, clears all tags or resets priority to the default P3.
- **Change model** lists configured models by provider, including third-party models. Check the provider before confirming. Future requests may send existing conversation context to it. Changes apply on the next request. History, Agent presets and the profile default stay unchanged.
- **Reasoning effort** offers only the levels the selected model supports from `low`, `medium`, `high`, `xhigh` and `max`. The model's default is preselected if available. Otherwise, choose a level. If none are available, the control stays hidden and the model uses its default behavior. Select the same model to change only the effort.
- When changing models or reasoning effort, the plugin skips sessions with active work, pending interactions, queued input or uncertain state. Unloaded sessions require current V4 JSONL storage, with or without Zstd compression. Check individual results for locks, required migrations or missing host capabilities.
- If a model change after an update reports that some features are not active yet, fully quit and restart DSH. Then select the model and reasoning effort again.
- For deletion, review the selected sessions and the number of descendant subagents. **Delete** becomes available once the preview for the current selection succeeds.
- While the host processes a batch, the panel shows a waiting message. When DSH processes archive or restore operations one session at a time, you can stop the remaining operations. The result groups sessions under **Success**, **Failed**, and **Skipped**. **Retry failed** targets only failed sessions and opens a fresh preview for deletion.

### 1.4 Plugin updates and settings

- **Self-update check**: An **npm icon button** in the panel header checks for updates and displays a notification dot when a new version is available. One-click updates use DSH's native update operation when available, with a fallback for older hosts. Install-source protection, registry selection, persistent status, post-install checks, and restart/refresh prompts remain available; failures report rollback or manual recovery status.
- After installation, the plugin compares the running version with the installed version. If they differ, let your tasks finish, then quit and reopen DSH. Refreshing the page alone may still load the old version. The plugin never restarts DSH automatically.
- **Automatic checks** run when the page is idle. Successful results are reused for 24 hours, with a 30-minute cooldown after failures. A manual check bypasses both intervals. Only the host contacts the selected registry.
- **Settings Card**: Registered under DSH Settings (`settings.plugin.item`). Displays current version, latest version, inline check/update buttons, an auto-check toggle, and GitHub repository link.
- The **gear** at the bottom of the session manager opens preferences and project links. Use the **npm** icon at the top to view versions or update the plugin.
- **Install Source (Registry)**: Select between **npm official registry** (`registry.npmjs.org`, default) and **China mainland mirror** (`registry.npmmirror.com`) in the Settings Card. Check for updates and download packages directly from the selected registry.
- **Dialog opacity**: A 50%–100% slider (5% steps, default 100%) with a "Reset to default" button in the Settings Card's preferences section. Adjusts the background fill opacity of plugin dialogs in real time while keeping text, buttons, inputs, tags, and borders fully opaque.
- Enable **Icon-only sidebar buttons** to hide the button labels even when the sidebar is expanded. **Sidebar archive shortcut** and **Sidebar session markers** control the archive button and session markers independently.
- **Theme**: Automatically follows the active DSH theme (including third-party theme plugins). Dialogs, settings cards, title-bar buttons, menus, inputs, and all other UI elements seamlessly adapt to light and dark themes.
- **Filter, sort, and annotation dropdowns** stay within the visible viewport.

### 1.5 Workspace Archiving and Management

- **Two-page tab switching**: Seamlessly switch between "Session Management" and "Workspace Management" in the dialog header, preserving each page's distinct search, filter, and sort states.
- The workspace list shows each registered workspace, its session count and latest activity. Hover over a name to see its path or click it to filter the sessions page.
- Search by name, path or group and filter by archive status. Sort by activity, name or manual order within a group. Batch mode supports archiving and restoring workspaces.
- Each row has three actions, from left to right.
  - **Archive / Unarchive** uses the session list icons. Archiving includes all unarchived sessions in the workspace. Running sessions block the operation. The plugin tries to undo partial changes on failure. Unarchiving restores only sessions archived with the workspace. When you add an archived workspace again, the plugin clears the archive flag for the workspace ID returned by DSH.
  - The **eye** hides or shows one workspace and its sessions in this client's sidebar. Sessions keep their archive status and running tasks continue. If the workspace is archived or its group is hidden, restore the workspace or show the group first. Showing a group preserves individual hiding preferences.
  - **⋯** sets the workspace group. When no group exists, this opens **New group** with the workspace preselected.

### 1.6 Workspace groups

In **Workspaces**, choose **New group**, enter a name and optionally select workspaces. Switch between **List** and **Groups**. Click a group to expand or collapse it, or a workspace name to see its sessions. The DSH sidebar keeps its own structure. Folders on disk stay unchanged.

- Click the **eye icon** beside a group or use **⋯** to hide or show all its workspaces in the sidebar, including filtered-out members. This preference is local to the client. Sessions remain accessible through the manager and explicit search. Hiding does not archive sessions, stop tasks or close the current session. Workspaces inherit visibility when joining a group. Leaving or dissolving a group removes that restriction. Archived items stay archived.
- Use **⋯** on a workspace row or **Set group** in batch mode to assign, move or remove workspaces. Each workspace belongs to at most one group. Archiving and restoring preserve membership.
- Use **⋯** on the group heading to rename, reorder or dissolve it. Dissolving moves members back to **Ungrouped workspaces** and keeps all sessions and files. **No workspace** on the Sessions page means a session has no workspace.
- Search by group, workspace name or path. Matching groups expand temporarily. Clearing the search restores the prior view. Select all and Shift selection include only visible rows. To reorder members, clear the search, show all archive states, choose **Manual order** and use **⋯** on a member.
- Single and batch moves offer **Folders** and **Groups**. Only workspaces are valid destinations. Folders nest within their own group, even if a parent directory belongs to another group.
- Groups and order are stored in `dsh-session-manager/workspace-groups.v1.json` under DSH home. View and collapse preferences are local to the client. Removing a workspace registration clears its membership. Registering that path again creates a new, ungrouped workspace.

### 1.7 Check session titles

On DSH 0.4.0-rc.2, 0.4.0-rc.1 and 0.3.0-rc.5 the plugin preserves cached titles on startup. An unopened session can still show “Untitled” or a folder name if a previous version cleared its cache or a move, preset migration or model change invalidated it.

Choose **Check session titles** at the bottom of Sessions. Each read-only check covers up to 20 candidates. Choose **Check more** for the next batch. Results show the original title when available in the log. Open a result to let DSH refresh its cache on a later save. Restore archived items first. The check never edits a log, renames a session or starts one automatically. It skips large, active, changing or unreadable sessions.

If a session disappeared after a move and restart, choose **Check session titles** → **Check missing folders**. The plugin checks local storage for sessions missing `cwd`, including those absent from the sidebar. Choose **Restore** and verify the session ID, workspace, main folder and additional folders before choosing **Confirm restore**. The folders may have changed since the move.

Recovery requires an offline V4 JSONL or Zstd log with verifiable workspace membership. Both the stored and decoded log must fit within 128 MiB. The plugin blocks recovery if the session is in use, multiple logs exist or membership is ambiguous. It backs up the original log under `dsh-session-manager/cwd-backups/` in the DSH home and preserves the session ID, history and archive status. Keep backups private because they contain session content.

### 1.8 Review and clean up hidden blank sessions

**Check session titles** reports recoverable, verified blank and skipped sessions separately. Expand skipped items to see the reasons.

1. Click **Blank sessions** next to **Review later** to show only candidates matching the workspace filter, up to 20 per page. Click again to return to the regular list. New, current and in-use sessions appear as soon as DSH marks them blank. Archived sessions, placeholders, child sessions, side conversations and rewinds are excluded.
2. Choose **Open** to review a session. **Current** and **Running** entries are view-only. **In use** means DSH still holds the session and its contents cannot be verified. **Verified blank** means the log passed a read-only check.
3. **Check again** refreshes usage status and rechecks the logs on this page. Previous results stay visible while selection and cleanup are disabled. Rechecking, changing pages or workspaces, or a change in usage status clears the selection.
4. **Select all** selects every available entry on this page, **including those with warnings**. Choose **Clean up selected** and review the workspaces, IDs, creation times, warnings and affected child count. **Deletion is permanent.**

If every entry passes the cleanup preview, choose **Confirm cleanup**. The plugin checks each log again under a write lease and skips any that changed. This path accepts only V4 JSONL or Zstd initialization logs up to 256 KiB both stored and decoded.

If any entry requires regular deletion, the button reads **Delete**. Regular deletion can remove messages, queued input, attachments, annotations and associated child sessions. Mixed selections require one confirmation. The plugin cleans up verified blanks first. If regular deletion then fails, completed cleanup still stands.

## 2 UI entry points

### 2.1 Title bar

The right side of the title area exposes actions for the **current session**: **Archive / Unarchive**, **Favorites**, **Review-later**, **Tags / Notes**, **Move to workspace**, **Switch preset**, **Delete session**, and **More actions** (`⋯`), matching the management panel's action order. On narrow screens, More presents the same actions in a floating menu outside the title bar.

### 2.2 Sessions and workspaces management entry and interface

Open **Sessions & Workspaces** from the bottom of the DSH sidebar. Click a session title to open it. Search by title, ID, notes or tags and filter by workspace. The Workspaces tab lets you manage archives, sidebar visibility and groups separately.

**Archived** beside **Sessions & Workspaces** opens the archived list across all workspaces. The regular entry still opens all sessions. Selecting an individually archived title restores and opens it. Restore an archived workspace before opening its sessions. You can turn off sidebar markers and the archive shortcut independently in settings.

### 2.3 Bulk management

Click **Batch process** on the right of the filter bar. Use **Select all in filter** to select matching sessions. **Clear selection** unchecks the rows and keeps the controls open. **Exit batch process** clears the selection and closes the bulk action bar.

### 2.4 Settings Card

Navigate to DSH Settings -> Plugins -> Session Manager to inspect versions, switch between npm official and China mainland mirror registries, toggle auto-update checks, or trigger updates.

## 3 Installation

### 3.1 Install from Plugins

In DSH, open **Plugins**, add a plugin, search for `dsh-session-manager`, and install it. This method is supported by both the official Web UI and Desktop app.

### 3.2 Install from Third-Party Plugin Markets

This plugin is listed in [dsh-market](https://github.com/dsh-market/dsh-market) and [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin).

### 3.3 Install to the Web profile via CLI

Install from npm:

```powershell
dsh plugin --profile web add npm:dsh-session-manager
```

Install from GitHub:

```powershell
dsh plugin --profile web add github:hkkz9522/dsh-session-manager
```

Restart DSH Web after installation. If the browser still loads an older client bundle, use `Ctrl+Shift+R` to force-refresh the page.

> The `desktop` profile is managed by the official Desktop app and is not intended to be modified with the regular `dsh` CLI. Desktop users should install the plugin through **Plugins** in the app.

### 3.4 Local Development / Testing

#### Web profile

Install the local repository via CLI:

```powershell
dsh plugin --profile web add <path-to-this-repository>
```

The local repository is linked to the current profile as a plugin checkout, making it suitable for modifying the source code directly and testing changes.

#### Desktop app

Open **Plugins** in the official Desktop app and use the absolute path to the local repository as the installation source.

For client-side code, changes can be reloaded automatically after saving when HMR is working normally. If a change does not take effect immediately, reload the current interface or restart the corresponding DSH Web / Desktop client.

After changing plugin dependencies, `package.json`, bundle configuration, or other installation- or loading-related settings, reinstalling the plugin or restarting the corresponding client is recommended.

## 4 Safety and behavior

- **Deletion is permanent**, so the UI always asks for confirmation. The API checks the session ID, directory boundary and artifact header before deletion; traversal, symlinks and junctions are refused.
- Deletion previews group errors by directory and keep details collapsed. If a compressed V4 child session header lacks only its final newline, the plugin can still delete unrelated sessions after verifying the checksum, identity and parent chain. Deletion remains blocked for related sessions or ambiguous relationships. No damaged file is rewritten.
- Blank cleanup uses separate `POST /blank-preview` and `POST /blank-cleanup` endpoints. Preview 1–20 distinct `sessionIds`. Submit the IDs marked `ready` in preview order with the single-use, two-minute `previewToken`. Regular deletion tokens cannot be used here.
- **Move and recovery APIs.** For a multi-folder destination, read `moveRevision` from `GET /workspaces` and send it as `targetRevision` in `POST /move` or in the batch `payload`. Refresh if the folders change. For recovery, use `GET /cwd-inspect` to list candidates. Submit one `sessionId` and its single-use `previewToken` to `POST /cwd-restore` within two minutes.
- A move synchronizes the stored `cwd`, effective working directory and any recorded environment. Loaded sessions keep their existing writer. If the log write cannot be confirmed, keep the backup indicated in the message and check again.
- Moves preserve DSH's persistent POSIX `session.lock`. The destination uses a hard link to the same inode, and the old directory can remain with just this lock. A busy cold-session lease, a different destination lock, or an unexpected source file such as a backup stops the move.
- The management list hides subagent and side conversations (`origin: "subagent" | "side"`), while the move API rejects them (and cascading deletion cleans up descendant subagent/side sessions together with their parent). Rewind sessions (`origin: "rewind"`) remain normal visible sessions and are not cascade-deleted with an archived source. Blank sessions without a persisted artifact cannot be moved.
- Cold rewrites preserve the artifact's stored format (V1 / V2 / V3 / V4 are all readable; the plugin never forces an upgrade). Moves and rewrites refuse corrupt / truncated Zstd logs or JSONL logs with incomplete final lines instead of publishing partial history.
- Preset migration separates backup, publication and rollback. If rollback fails, recovery files are retained and their paths are included in the error; do not remove them.
- If workspace rollback or restore stops partway, workspace management lists the remaining session IDs. Choose **Retry restore** to resume. If the host cannot confirm saving the record, choose **Retry save** in the same client to resend the record without repeating session commands.
- DSH 0.4 allows workspaces to share a main folder. The plugin uses workspace IDs and membership records and leaves unassigned sessions unassigned at startup. Older registries retain directory-based registration. Incomplete scans skip pruning. Live sessions and memberships added during a scan are preserved.
- Plugin mutations are serialized per session and request bodies are limited to 64 KiB. This queue supplements, rather than replaces, DSH's own persistence coordination.
- **Centralized API authentication** requires an authenticated owner on every `/session-manager/api/*` route before reading the request body. WebServer versions that supply a route peer are checked directly. Older, two-argument routes authenticate through `connection.admit()`. The plugin rejects requests with missing or non-owner credentials.
- **Delete API.** For a single session, request `GET /delete-preview?sessionId=…` and send `result.previewToken` with the ID to `POST /delete`. For a batch, preview with `POST /delete-preview` and a `sessionIds` array, then send the same IDs in the same order and the token to `POST /batch` with `action: "delete"`. Receipts expire after two minutes. Reopen the preview after expiry, restart, or a change in scope. The host logs the time and requested IDs upon acceptance.
- **Same-origin trust.** Installed client plugins and other scripts running in an authenticated owner page share that owner's API access, including annotation reads and moves. Such scripts can also request a deletion preview. A receipt binds requests to a preview and does not attest a human click or identify the calling plugin.

## 5 Compatibility

The table below lists compatible version combinations between DeepSeek Harness (DSH) and `dsh-session-manager`.

| DeepSeek Harness (DSH) | dsh-session-manager | Environment |
| :--- | :--- | :--- |
| **v0.4.0-rc.2** | `0.8.7` | Desktop |
| **v0.4.0-rc.1** | `0.8.6` | Desktop |
| **v0.3.0-rc.5** | `0.8.5`, `0.8.4` | Desktop |
| **v0.3.0-rc.4** | `0.8.3`, `0.8.2` | Desktop |
| **v0.3.0-rc.2** | `0.8.1` | Desktop |
| **v0.3.0-rc.1** | `0.8.0` | Desktop |
| **v0.2.2-rc.5** | `0.7.14`, `0.7.13`, `0.7.12`, `0.7.11`, `0.7.10`, `0.7.9` | Desktop |
| **v0.2.2-rc.3** | `0.7.8`, `0.7.7` | Desktop |
| **v0.2.2-rc.1** | `0.7.6` | Desktop |
| **v0.2.1-rc.2** | `0.7.5`, `0.7.4`, `0.7.3`, `0.7.2` | Desktop |
| **v0.2.0-rc.2** | `0.7.1`, `0.7.0`, `0.6.4`, `0.6.3`, `0.6.2`, `0.5.4` | Desktop |
| **v0.1.7-rc.2** | `0.5.3` | Desktop / Web UI |
| **v0.1.7-rc.1** | `0.5.2` | Desktop / Web UI |
| **v0.1.6-alpha.2** | `0.5.1` | Web UI |
| **v0.1.5-rc.2** | `0.4.11` | Web UI |
| **v0.1.5-rc.1** | `0.4.10`, `0.4.9`, `0.4.7` | Web UI |
| **v0.1.3-alpha.2** | `0.4.6`, `0.4.4`, `0.4.1` | Web UI |
| **v0.1.2-rc.1** | `0.4.0` | Web UI |
| **v0.1.0-rc.7** | `0.1.2`, `0.1.1`, `0.1.0` | Web UI |

When using a standalone DSH CLI/runtime, Node.js 24.22.3+ is required for DSH v0.3.0-rc.1+ (DSH 0.2.x works with Node.js 22.15+ or 24+). The official Desktop app ships and manages its matching runtime separately.

This is a Cordis plugin and declares `@deepseek-ai/cordis: ">=4.0.0-rc <5"` as its peer dependency.

## 6 Development

- `lib/index.js` is the host-side ESM plugin; `lib/client.js` is the client UI bundle. No build step is required.
- Before submitting changes, run:

```powershell
npm run check
npm test
npm run check:package
git diff --check
```

Tests use isolated temporary directories and the real plugin entry point, never real sessions. CI runs syntax checks, tests and package checks on Windows and Linux with Node 22.15.0 and 24.

Optional integration tests default to DSH `0.4.0-rc.2`. Point both `DSH_MODULE_ROOT` and `DSH_MOVE_MODULE_ROOT` to an isolated `node_modules` directory containing the full runtime, then run `npm test`. To test another version, set `DSH_TEST_VERSION` to its exact version. Tests check the versions of the DSH packages they load and cover projection caching, session titles after restart, moves, forks, and model and reasoning effort settings after reopening. Cleanup tests use JSONL and Zstd logs to verify that sessions with a message before the first turn or an active writer are preserved. Workspace tests rebuild the registry and check the working directory, environment, missing-folder recovery and deletion reservations.

You can also run `node scripts/smoke-test.mjs` against a running, isolated DSH Web test instance. This script contacts a live service.

### Permanent deletion event

Plugins that store session references can subscribe to `session-manager/session-deleted` and await saving their own changes.

```js
ctx.on("session-manager/session-deleted", async ({ sessionId }) => {
  await forgetSessionReference(sessionId);
});
```

The plugin sends the event after single, batch and cascaded deletion and after blank session cleanup. In a cascade, descendants are announced before their parent. Make handlers idempotent because a repeated delete can send the same ID again. Await your own persistence and avoid calling back into Session Manager mutations from the handler. The delete request waits up to three seconds per notification. A rejection or timeout produces a cleanup warning and preserves the successful deletion result. A timed-out handler can still finish later.

Release history is in [CHANGELOG.md](CHANGELOG.md).

## 7 Acknowledgments

Thanks to everyone who installs and uses dsh-session-manager, and to the people who file issues and open pull requests to help improve it. Suggestions and feedback are welcome.

## 8 License

[MIT](LICENSE)
