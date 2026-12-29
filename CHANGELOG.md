# Changelog

All notable changes to this project will be documented in this file.

## 0.8.7 — 2026-12-30

- Target DeepSeek Harness Desktop `0.4.0-rc.2` and use that version by default for the optional integration tests.
- Keep the Cancel and Delete buttons in place while checking for associated subagent sessions in the session manager, header, sidebar and bulk deletion dialog ([#94](https://github.com/hkkz9522/dsh-session-manager/issues/94)). A successful check now explicitly reports when there are no associated sessions.
- Show error details and retry controls in the warning area. A response received after a timeout can no longer enable deletion.
- Verify the running and installed versions after an update. If DSH still runs the previous version, the update dialog, settings and npm tooltip prompt for a restart even when the host reports the update as applied.

## 0.8.6 — 2026-12-29

- Target DeepSeek Harness Desktop `0.4.0-rc.1`. Resolve workspace folders through the default environment and use workspace IDs for membership. Thanks to [BalderSKY](https://github.com/hkkz9522/dsh-session-manager/pull/93) for the initial fix and regression cases for [#92](https://github.com/hkkz9522/dsh-session-manager/issues/92).
- Single and bulk moves check the destination, synchronize the working directory and environment, and preserve archived membership. Moving a session with a recorded workspace root now updates the directory used after restart.
- **Check missing folders** in **Check session titles** finds offline sessions missing a working directory. Review each destination before restoring. Each restore saves a backup of the original log.
- Reserve the confirmed deletion set before removing any member on DSH 0.4. Keep blank-session cleanup separate and notify the host about completed deletions.

## 0.8.5 — 2026-12-26

- Continues to target DeepSeek Harness Desktop `0.3.0-rc.5`.
- Pick existing tags from the session editor or the bulk Add tags dialog. Type new tags alongside them. [#89](https://github.com/hkkz9522/dsh-session-manager/issues/89)
- A compressed V4 child session header missing only its final newline no longer blocks unrelated deletions if the checksum, identity and parent chain can be verified. Related or uncertain deletions remain blocked. The preview groups errors and folds the technical details. [#90](https://github.com/hkkz9522/dsh-session-manager/issues/90)
- Use **Blank sessions** to review, open or clean up candidates, including sessions that could not be verified. New and in-use sessions appear without a restart or a previous visit. **Select all** includes warned rows on this page and excludes current and running sessions. One confirmation shows which entries will use regular deletion, the linked sessions at risk and which verified blanks receive a final check under a write lease. [#91](https://github.com/hkkz9522/dsh-session-manager/issues/91)
- **Check again** keeps the toolbar and previous results in place while blank sessions are rechecked.

## 0.8.4 — 2026-12-23

- Targets DeepSeek Harness Desktop `0.3.0-rc.5`. Optional integration tests now share one expected DSH version and check each loaded DSH package against it.
- Session row actions now use full opacity whenever they are available. Selected marks retain their accent color and disabled actions stay dimmed.
- Preserved session titles and activity times on startup when a DSH checkpoint lags the log. Older hosts with a cold rebuild API keep their existing repair path. [#87](https://github.com/hkkz9522/dsh-session-manager/issues/87)
- Added **Check session titles** to find missing titles and incorrectly blank sessions from read-only log views. Open a result to let DSH refresh the cache on a later save.
- Added workspace groups in the manager and the single and batch move pickers. Create, rename, reorder and dissolve groups, assign workspaces individually or in batches, and search across groups. Group membership survives restarts and archiving. [#88](https://github.com/hkkz9522/dsh-session-manager/issues/88)
- Click a workspace name to filter the sessions page. Batch selection excludes hidden rows and collapsed groups.
- Hide or show all workspaces in a group from the sidebar with its eye button. The manager keeps every workspace available. This local preference leaves archive state, running tasks and the open session unchanged.
- Replaced the workspace switch with **Archive / Unarchive**, an **eye** for individual sidebar visibility and **⋯** for group assignment, in that order. Showing a group keeps individually hidden workspaces hidden.

## 0.8.3 — 2026-12-21

- Verified compatibility with DeepSeek Harness Desktop `0.3.0-rc.4`.
- Added **Delete session** to DSH's session menu, accessible by right-clicking a sidebar row or using its `⋯` button. The confirmation shows the target ID and reuses the existing descendant preview. Switching sessions during deletion now keeps the newly selected session visible. [#86](https://github.com/hkkz9522/dsh-session-manager/issues/86)
- Added **Change model** to bulk management for supported sessions, including third-party models configured in DSH. Choose `low`, `medium`, `high`, `xhigh` or `max` reasoning effort where supported, including when keeping the same model. Changes apply to future requests and leave the profile default untouched. [#85](https://github.com/hkkz9522/dsh-session-manager/issues/85)
- If an older plugin host rejects a model change or its reasoning effort after an update, the session manager now prompts you to restart DSH.
- Grouped bulk actions into five pairs with a centered divider and equal click areas. Selection controls now appear beside the selected count only in batch mode. The entry and exit buttons share the same position. Failed-item retries keep the original parameters.
- Fixed bulk priority resets when the previous plugin host is still running. Unset priority and P3 are equivalent, so switching between them alone no longer changes the annotation revision.
- Matched the **Reset filters** button beside the session count to the rounded button shown when no sessions match.
- Kept session filters in place when switching run status, selecting filters or showing **Reset filters**. The count row stays 26 px high. Compact English and Russian bulk labels fit narrow panels.

## 0.8.2 — 2026-12-19

- Verified compatibility with DeepSeek Harness Desktop `0.3.0-rc.4`.
- Fixed live workspace moves so subsequent forks and side conversations inherit the destination directory. Unsafe moves stop if the host cannot synchronize the session data.
- Deferred automatic update checks until idle, cached successful results for 24 hours, and merged concurrent requests. Manual checks bypass the cache. Registry failures no longer report the installed version as current. [#82](https://github.com/hkkz9522/dsh-session-manager/issues/82)
- Added optional sidebar session markers and per-workspace counts in the manager for favorites, review flags and non-default priorities. [#83](https://github.com/hkkz9522/dsh-session-manager/issues/83)
- Added an optional **Archived** shortcut in the sidebar footer. It opens the manager across all workspaces without changing DSH's own view settings. [#84](https://github.com/hkkz9522/dsh-session-manager/issues/84)
- Matched the two sidebar labels and moved the archive icon to **Archived**. **Sessions & Workspaces** now uses two overlapping speech bubbles. Both buttons use the same DSH tooltips as the GitHub link.
- The session panel's **Unarchive** icon now uses the same accent color as an active favorite, without a persistent background or shadow.
- Grouped the sidebar entry settings together and moved all switch labels to the left in Preferences.
- Removed the duplicate version section from the session manager's settings dialog. Version information and updates remain available through the npm icon and DSH plugin settings.
- Updated the projection cache integration test for DSH `0.3.0-rc.4` while retaining coverage for `0.2.2-rc.1` and `0.2.2-rc.3`. The test verifies that delayed writes and session disposal cannot restore a deleted cache entry after restart.

## 0.8.1 — 2026-12-15

### DSH v0.3.0-rc.2 Compatibility & Preset Migration Fix

- Verified compatibility with **DeepSeek Harness v0.3.0-rc.2** (Computer Use moved from experimental to built-in plugin list, `cua-mcp` template, legacy `agents` config tolerance in `dsh-agent-loop`, session panel fold budget fix; no breaking plugin Host/Client contract changes).
- **Fix live Agent preset migration (Issue #81)**: `migratePreset()` previously checked only legacy `persistence.coordinator`, treating handle-based DSH `0.2.x+` / `0.3.x` runtimes as unconditionally stale, bypassing `agentPresets.recompose()`, and rewriting the disk artifact out-of-band so preset switches appeared to require a DSH restart. Live sessions now recompose idle Agents in place via `presets.recompose(liveAgent.ctx, toPreset)` (without swallowing failures) before logging `agent-preset/selected`, flushing, and calling `cache.write(liveSession)`; cold rewrite fallback now runs only when a legacy coordinator or `liveWriter.header.cwd` is genuinely stale, rolls back `recompose` if log persistence fails, syncs cold projection cache invalidation via `table.delete(sessionId)`, and honestly sets `restartRequired: true` if an active Agent's runtime cannot recompose in place.
- **Concise preset migration UI hint & restart notice**: Added `.sm-migrateHint` (`zh`/`en`/`ru`) inside single and bulk preset migration dialogs explaining next-turn effect, preserved chat context, and plugin-state restart caveats, and surface an explicit `restartRequired` alert when a host lacks in-place recomposition.

## 0.8.0 — 2026-12-13

### DSH v0.3.0-rc.1 Compatibility & Integration

- Handle `side` conversation origin (`origin: "side"`): hide side conversations from the session manager list, workspace auto-attachment, preset scan, and non-delete batch actions (`side-skip`), reject direct cross-workspace moves (`side-unsupported`), and include descendant side conversations alongside subagents during parent delete preview and cascade deletion — while preserving `rewind` sessions (`origin: "rewind"`) as normal visible, movable sessions.
- Adapt to the DSH `0.3.0-rc.1` `SessionProjectionCache` API where `coldSnapshot()` and `cachedSnapshot()` were removed: sync live post-move projections with `cache.write(session)`, invalidate moved cold rows via `cache.requireTable().delete(sessionId)`, and detect/invalidate stale boot-time cache records via `ctx.sessionProjections.getProjectionsFromCache()` without opening logs for write, while retaining full DSH `0.2.x` compatibility.
- Consume the optional `useSessionStatus` standard prop (`@deepseek-ai/dsh-client-ui-session-status`) in session rows and header actions to drive accurate live running state alongside badges/indicators for awaiting confirmation (`pendingInteraction`), failed completion (`completionFailed`), and unread completion (`completionUnread`), and consume the optional `useTheme` standard prop (`theme-standard-prop`) in footer and settings surfaces.
- Adapt to DSH `0.3.0-rc.1` client changes: prefer `@deepseek-ai/dsh-client-ui-primitives/client` with safe root fallback, add `[data-slot="sidebar.footer.action"]` wrapping selectors for `list-item-roots` `[data-slot-item]` containers, fix `onMove` and `onMigrate` session re-activation to route through `uiWorkspace.openSession` instead of removed `ctx.sessions.open`, and ship a custom `icon.svg` declared in `package.json` for the Plugins page.
- Add experimental SQLite session persistence safety guards: skip `<sessionsRoot>/.segments` during header scans and disk artifact fallback, and fail closed (`sqlite-delete-unsupported` / `sqlite-migrate-unsupported`) before detaching workspaces or mutating state when encountering non-JSONL sessions without `persistence.locate()`.

### UI & Visual Polish

- Upgrade the session and workspace search bars with an inline magnifying-glass SVG icon and a clean SVG clear button (hiding native WebKit cancel chrome).
- Replace Unicode filter and note glyphs (`★`, `◷`, `✎`, `✕`) with crisp vector SVG icons (`HeaderStarIcon`, `HeaderClockIcon`, `NoteIcon`, `CloseIcon`), group the session All / Active / Archived filters in a sleek segmented control, and highlight active toggles with soft accent fills.
- Reduce visual clutter on session rows by softening idle trailing action buttons (full contrast on hover/focus/active), toning down default `P3` priority pills, refining the active session highlight (`sm-rowCurrent` inset accent indicator), and adding a friendly empty-state icon with a one-click reset filters button.
- Polish plugin preferences, footer & workspace controls: style checkbox preferences (`autoCheck`, `footerIconOnly`, labeled `侧边栏入口`) as pure-CSS toggle switches while preserving native checkbox semantics, unify workspace `SmSwitch` 34×19px GPU `transform` animation with optimistic visual transitions (keeping `SmSwitch` mounted while host saves are in flight, delaying the loading spinner by 300ms, and avoiding redundant DSH `workspaces.list` notifications), unify Favorite & Review Later active icons as `--sm-accent` outline strokes, keep expanded compact footer icons matched to normal expanded size (`16px`) and row position (`.sm-footerBtn-compact`), group version summary rows inside `sm-settingsVersionBox`, unify `8px` button radii and `0 16px 48px rgba(0,0,0,.25)` dialog elevation, and subtly refine `BulkActionBar` and `AnnotationDialog` spacing.

## 0.7.14 — 2026-12-11

- Add a timeout, client-side abort cancellation, retry action, single-flight coalescing for concurrent header sweeps, fail-fast exit when `persistence.list()` errors, stat-validated disk header caching, event-loop yielding, and path/stage diagnostics for `/delete-preview` and `scanSessionHeaders` so a stalled or slow scan does not hang the confirmation dialog or stall other sessions indefinitely. [#79](https://github.com/hkkz9522/dsh-session-manager/issues/79)
- Resolve the plugin client HTTP API base path (`resolveApiBase`) from script `/plugins/` prefix and `document.baseURI` instead of hardcoding root `/session-manager/api`, and surface readable HTTP status errors when a reverse proxy returns non-JSON (HTML) responses. [#80](https://github.com/hkkz9522/dsh-session-manager/issues/80)
- Add an **Icon-only compact mode** setting (`settings.footerIconOnly`) in plugin preferences so the expanded sidebar footer button can render as a compact 36×36 icon-only button without wrapping multi-plugin footer rows. [#78](https://github.com/hkkz9522/dsh-session-manager/issues/78)
- Add a bottom-left Settings icon and bottom-right GitHub icon in the panel footer opening a jump-free standalone `SettingsDialog`, unify icon-only sidebar footer tooltips (`renderTip`), polish the Settings Project section and Dialog Opacity range slider with a unified theme-derived softened color palette (`--sm-accent`, `--sm-danger`, `--sm-warn`, `--sm-success`), and guard strict-inject Cordis `ctx.config` reads during delete preview (`readPluginConfig`).

## 0.7.13 — 2026-12-02

- Align the expanded sidebar footer button (`sm-footerBtn-wide`) with official DSH sidebar rows by consuming `--dsh-sidebar-row-padding`, `--dsh-sidebar-paint-inset`, and `--dsh-sidebar-label-gap` (`width: 100%`, `margin: 4px 0`, `background-clip: padding-box`) and rendering its expanded icon at 16px. [#76](https://github.com/hkkz9522/dsh-session-manager/issues/76)
- Skip non-session subdirectories under `sessions/` (working folders without canonical, future, temporary, or recovery session artifacts) during header scans so unrelated project files do not block delete previews or boot reconciliation, while keeping fail-closed errors for unreadable, corrupt, symlinked, or recovery session directories. [#75](https://github.com/hkkz9522/dsh-session-manager/issues/75)
- Detect stale or frozen projection cache records on boot (via `eventCount`, lightweight tail-frame `seq` probing without full-decompressing healthy sessions, and `blank`/mtime fallback) and rebuild them automatically. Raise the default single-artifact refold cap from 5 MB to 32 MB, allow overriding via plugin config (`maxSingleArtifactBytes` / `maxRefoldArtifactBytes`) or `DSH_SESSION_MANAGER_MAX_REFOLD_BYTES`, and log record/log sequence numbers and byte sizes when skipping. [#74](https://github.com/hkkz9522/dsh-session-manager/issues/74)
- Add Russian UI and documentation localization (`ru` client dictionary, `README.ru.md`, `locale/en.json`, `locale/zh.json`, `locale/ru.json`) and host-side message localization (`en` and `ru` dictionaries in `lib/host-locale.js`) with per-request `X-SM-Locale` scoping, `POST /language`, and live `locale/change` synchronization while keeping Chinese as the default fallback. [#73](https://github.com/hkkz9522/dsh-session-manager/pull/73)

## 0.7.12 — 2026-11-26

- Allow single and batch delete previews when DSH leaves empty session directories. Unreadable directories and unrecognized contents still block an incomplete scan. [#71](https://github.com/hkkz9522/dsh-session-manager/issues/71)
- Restore macOS window dragging after the session manager closes. [#69](https://github.com/hkkz9522/dsh-session-manager/issues/69)
- Keep the session manager open when resetting filters in batch mode. [#72](https://github.com/hkkz9522/dsh-session-manager/issues/72)
- Group workspace destinations by path in a collapsible dropdown tree for single and batch moves. Show paths for workspaces with the same name. [#68](https://github.com/hkkz9522/dsh-session-manager/pull/68)
- Start move, preset migration, and batch priority dialogs with **Select workspace**, **Select preset**, or **Select priority**. Enter selects an option, and the dialog's confirmation button applies the change.

## 0.7.11 — 2026-11-20

- Fix a regression in 0.7.10 that blocked cross-workspace moves on macOS when DSH 0.2.2-rc.5 retained its POSIX `session.lock` in the source directory. Moves preserve the lock inode across paths and continue to refuse unexpected sidecars and conflicting locks. [#67](https://github.com/hkkz9522/dsh-session-manager/issues/67)
- Require a short-lived, single-use preview receipt for individual and batch deletion. Bind it to the operation, target IDs and available owner peer identity. Reject newly discovered descendants outside the preview and log accepted deletion requests. Same-origin client scripts still share the owner's access. [#66](https://github.com/hkkz9522/dsh-session-manager/issues/66)

## 0.7.10 — 2026-11-20

### Session operations

- Retry only failed batch items, preserve tags on bulk additions, and keep a failed current session open. Batch previews now preserve commas in session IDs.
- Keep batch deletion confirmation tied to the current preview. Late replies from a cancelled preview cannot enable deletion or replace the current subagent warning.
- Stop live moves on flush failure and continue file recovery when a host cache operation fails. Fix first-line detection in the legacy v2 repair script.
- Preserve recovery files and sidecars during cross-workspace moves. A move stops when the source contains another entry and removes the old directory only when empty.

### Workspace archiving

- Workspace archive rollback and restore report outstanding session IDs. Retry failed saves separately from session operations, including after reloading the client.
- Synchronize workspace archive membership, pending restores and removed records across clients when loading a host snapshot. Preserve local recovery state when the archive store cannot be read.
- Use archive-specific running-session messages and clean workspace archive references once per deleted session across individual, batch and cascaded deletion.

### Annotations and interface

- Update the Chinese and English annotation prompts to suggest searchable tags, distinguish confirmed results from next steps, and preserve the current priority unless explicitly assigned.
- Show host-side batch processing and preset-loading errors in the panel. Settings controls wrap in narrow containers.

## 0.7.9 — 2026-11-19

- Add a run status filter with any status, running, and not running modes. It follows live session updates and combines with existing filters (#61).
- Keep the expanded sidebar action at its natural height so it stays visible in a wrapping Web footer (#62).
- Fix desktop deletion of unopened sessions, including imported history, and refresh session lists using the deleted session ID (#63).
- Use the authenticated route peer on newer DSH hosts and retain owner-only Connection admission on older host versions (#64).
- Publish a permanent-delete event for integrations, based on PR #60. Listener rejection or a three-second timeout returns a cleanup warning after successful deletion.

## 0.7.8 — 2026-11-14

- Fix deletion invalidating the host's Agent context: cancel work and await the public idle interface instead of disposing the host-owned scope. Preserve writer retirement and deletion safety checks (#59).
- Add a Switch preset action to the session header and compact More menu, reusing the prepared preset dialog. Preset switching is refused while a session is active and is never queued for a later turn (#58).
- Preserve detailed error messages in header action notifications.
- Align header, compact-menu, and session-panel action ordering. Render the compact menu in the shared overlay to escape title-bar clipping and stacking contexts, with viewport bounds, inside-click handling, and top-layer Escape dismissal.

## 0.7.7 — 2026-11-14

- Await Agent teardown and session writer retirement before deletion; stop on flush/close errors or timeouts instead of relying on a fixed 200 ms delay.
- Refuse unsafe cross-workspace rehoming of Worktree-associated sessions and Git indirection checkouts while preserving project directories and branches.
- Prefer the host's native `updateBundle` operation, preserve install-source protection and verification, and report host rollback/recovery results without performing a second rollback. Older hosts retain the existing update path.
- Fix projection cache cleanup when the configured DSH home is a junction or symbolic link. Resolve the home root while continuing to reject links inside cache paths (#56).
- Keep dropdown menus within the visible viewport during zoom and soft-keyboard use, normalize WebKit anchor coordinates, and dismiss menus when the visual viewport resizes or pans.
- Prepare preset choices before opening the migration dialog, matching the move dialog's ready-to-use dropdown. Show preparation on the action button, support cancellation and retries, and focus without scrolling the page.
- Add coverage for rc.3 cold-imported conversations without an Agent preset or origin, including refresh, original creation-time sorting, opening, deletion preview, and cache cleanup.
- Extend the official cache/storage integration test to target exact DSH versions, including `0.2.2-rc.3`.

## 0.7.6 — 2026-11-13

- Fix conditional React hooks in the session header and move dialog (#49).
- Open sessions from their titles in the management panel and remove the redundant Open button (#54).
- Display Migrate preset as an icon button with a hover description, accessible label, and active state, matching the other row actions.
- Use the shared DSH tooltip for session row priority badges instead of the browser's native title tooltip.
- Stream session headers from first Zstd frames larger than 1 MiB, whether compressed or decompressed, without buffering the entire frame output. Preserve the header-line size limit and validate the complete first frame and its checksum before accepting the header (#53).
- Delete projection checkpoints through the host storage queue for single, batch, and cascaded subagent deletion. Prevent delayed writes from recreating deleted lifecycle records, and remove matching entries from the retained legacy cache with locking and atomic replacement. Report cleanup failures without hiding successful session deletion (#50, #55).
- Add regression tests and an optional integration test using the exact DSH `0.2.2-rc.1` cache and storage packages.
- Manually verified with the official DSH Desktop `0.2.2-rc.1`.

## 0.7.5 — 2026-10-22

- **fix(security)**: Enforce centralized API authentication on all `/session-manager/api/*` routes using DSH official `ctx.connection.admit(req)`. Enforce strict Owner-only authorization (`peer.principal.kind === "owner"`), reject untrusted, unauthenticated, empty, or non-owner requests before body reading and database queries, and fail closed with HTTP 503 (`auth-unavailable`) if connection service is missing or unready, preventing unauthorized access across public tunnels, reverse proxies, and local networks (#43).
- **fix(move)**: Synchronize the effective `workingDirectory` projection upon moving sessions across workspaces. For active sessions, call official `workingDirectory.set(agent, path)` when active or fall back to appending `working-directory/change` events to fold the projection in real time, and flush to disk via projection cache; for cold sessions, rewrite headers when un-diverged or append change events for sequential logs. For unmigrated packed rows with conflicting historical working-directory events, safely refuse moves with HTTP 409 (`working-directory-sync-unsafe`) before any file write to prevent destination directory drift upon restart (#42).
- **fix(ui)**: Align session header action buttons with native DSH session title bar style: unify height to 28px, remove idle border and background (transparent ghost buttons), add standard 6px border-radius, use official hover and active tokens, style danger buttons cleanly, and replace raw Unicode emojis with crisp 14×14 SVG vector icons (#44).
- **fix(ui)**: Optimize session header and manager panel layout: set header slot order to 0 to sit immediately after static session preset and team entries and before dynamic subagent and task status indicators; switch header action buttons to a fixed-width (flex-shrink: 0, 28px square) icon-only layout with corner priority badge; in session manager panel row actions, convert buttons matching header (archive, favorite, review, edit, move, delete) to clean icon-only buttons with hover tooltips while keeping non-header ("Open", "Migrate") and bulk action buttons with visible text labels (#46).
- **test**: Add comprehensive test suites for API authentication gating (`issue-43-api-auth.test.mjs`), cross-workspace working directory synchronization (`issue-42-working-directory-after-move.test.mjs`), header action button styling with SVG vector icons (`issue-44-header-styles.test.mjs`), and header/panel row layout optimization (`issue-46-header-layout.test.mjs`).
- **compat**: Compatible with DSH Desktop v0.2.1-rc.2 (and v0.2.0-rc.2).

## 0.7.4 — 2026-10-20

- **fix(workspace)**: Repair workspace session membership on DSH 0.2.x. New and forked sessions are now attributed to the workspace owning their `cwd` as soon as the session is announced (runtime repair, no restart needed), and historical sessions whose `cwd` matches a registered workspace are re-registered on startup — all through the official DSH workspace entity API (#41).
- **fix(move)**: "Move to workspace" on a session whose `cwd` already equals the target workspace path now repairs the missing membership instead of returning a silent no-op. The response reports whether a membership was written (`attached`); the artifact's content, size and mtime are untouched and running sessions are never restarted (#41).
- **fix(compat)**: Resolve the DSH home through the official `$DSH_HOME` → `~/.dsh` order (tilde-expanded, absolute) when the `dshHomePath` service is not visible to the plugin scope, so session scans and stores work with a custom DSH home (#41).
- **fix(workspace)**: Read durable workspace membership from the registry record instead of the runtime-filtered projection when deleting sessions, so stale runtime indexes can no longer leave dead entries behind.
- **test**: Add regression coverage for runtime new/forked session attribution, boot repair, same-path move repair (including artifact byte/size/mtime invariants), idempotence, cross-workspace moves, cwd mismatch safety, incomplete-scan safety, restart stability, archived-session preservation, and custom DSH home resolution (#41).
- **compat**: Compatible with DSH Desktop v0.2.1-rc.2 (and v0.2.0-rc.2); workspace membership repair uses the official workspace registry entity API.
- **fix(safety)**: Workspace membership repair never migrates a session that is already accounted by another workspace: such a conflict is refused with `409 workspace-membership-conflict` and both records stay untouched, because an account removed from a different workspace cannot be restored through the official API. Completing a missing membership still goes through the official `attachSession()` after its validation conditions (header readability, cwd resolution, canonical path equality) are pre-checked, so a predictable rejection fails before any write (#41).
- **fix(api)**: "Move to workspace" no longer reports success when a repair cannot be completed: hosts without the official `attachSession` API answer `501 workspace-attach-unavailable`, an unconfirmable membership state is refused, a membership conflict answers `409 workspace-membership-conflict`, and unsafe or failed repairs answer `500` with `workspace-repair-unsafe` / `workspace-repair-failed`. Successful repairs report `membership` (`already-member` / `attached`) next to the existing `moved` / `attached` fields (#41).

## 0.7.3 — 2026-10-18

- **fix(update)**: Fix built-in one-click update and resolve `cannot get property "remote" without inject` by routing update requests through the plugin's own Host API instead of client-side `remote.pluginManager`.
- **feat(update)**: Implement completely independent one-click self-update without relying on `dsh-market`. Support both HMR (`removeBundle` -> `installBundle` sequence with automatic rollback to previous version on failure) and non-HMR environments.
- **feat(update)**: Add persistent update status tracking (`.dsh-session-manager-update.json` in profile directory) and `GET /update/status` polling recovery, ensuring seamless result delivery even if the client connection is temporarily interrupted during HMR reload.
- **feat(update)**: Install source protection: automatically identify `linked` (local development) and `github` install sources to refuse npm package overwrites and protect local workspaces.
- **fix(update)**: Prevent accidental version downgrades with `400 not-upgrade` checks, properly handle `application: "failed"` responses from the bundle installer, and add post-install disk file/entry point verification.
- **fix(ui)**: Fix button hover contrast in light and dark themes: ensure `.sm-nativeDialogConfirm` retain blue background and white text when hovered.
- **test**: Add comprehensive regression tests covering update checking, install source protection, HMR safe self-update and automatic rollback, status polling recovery, and button hover styling.
- **compat**: Compatible with DSH Desktop V0.2.1-rc.2 (and V0.2.0-rc.2).

## 0.7.2 — 2026-10-17

- **fix(encoding)**: Correct session directory encoding and candidate matching for IM and non-UUID sessions (`encodeFsSessionSegment` matching DSH `encodeSegment` with `~XXXX` hex escapes). Support colons and non-alphanumeric characters in session IDs without directory traversal risks, distinguish project keys from session directory segments, and maintain multi-candidate fallback compatibility for existing sessions (#39).
- **fix(ui)**: Scope custom dropdown interceptor to Session Manager elements only (`getTargetSmSelect`), preventing global interception of third-party plugin selects and DSH native dropdowns and eliminating unwanted `preventDefault` / `stopPropagation` calls (#36).
- **fix(ui)**: Prevent scrolling within the custom select menu from closing the menu, enabling smooth wheel scrolling and scrollbar dragging across long option lists (PR #37).
- **fix(ui)**: Improve sidebar footer layout compatibility when multiple plugins inject actions into `sidebar.footer.action`. Apply scoped `flex-wrap: wrap` on the footer actions container and update `.sm-footerBtn-wide` to `flex: 1 1 100%`, preventing overlapping buttons and horizontal squishing without fragile CSS module hashes or targeting other plugins' private classes (#38).
- **compat**: Compatible with DSH Desktop V0.2.1-rc.2 (and V0.2.0-rc.2).

## 0.7.1 — 2026-10-15

- **fix(cache)**: Decouple boot-time workspace session membership reconciliation from projection cache reconstruction, preventing background event-loop blocking and watchdog recovery timeouts on large session libraries (#32).
- **fix(cache)**: Fix projection cache reconstruction error on packed rows (e.g. `tool-call-chunks` without sequential `seq`); prioritize official `adapter.openSessionRead()` logical events and safely skip unmigrated physical rows during disk fallback without triggering missing seq warnings (#32).
- **fix(move)**: Preserve source artifact filename and generation version when moving cold sessions across workspaces, preventing forged `version: 4` headers on unmigrated physical event content (#32).
- **fix(safety)**: Safely skip corrupted JSON lines and unresolvable seeded session boundaries during cache refold, preserving original session artifacts without poisoning projection caches (#32).
- **feat(perf)**: Introduce budget controls (50 sessions max, 2000ms timeout, 5MB artifact limit) and event-loop yielding (`setImmediate`) during boot projection cache sweeps (#32).
- **feat(update)**: Support on-demand silent update checks when opening session manager panel with a 6-hour interval, 30-minute failure cooldown, and concurrent request protection.
- **feat(ui)**: Refine settings card layout and preferences order (Auto-check -> Registry -> Opacity), harmonize control widths, and inline background opacity description hint.
- **test**: Add comprehensive regression tests covering packed rows, old format moves, cache hits/misses, large history library budget limits, post-move cache consistency (#32), and on-demand panel update checks.

## 0.7.0 — 2026-10-15

- **fix(ui)**: Unify select dropdown styling across all dialogs and panels with shadow-free custom floating menus, strictly align popup width with triggers, and isolate pointer events to eliminate duplicate native OS popups on Chromium.
- **fix(ui)**: Fix workspace bulk action buttons wrapping to next row when overflowing in English mode, preventing the unarchive button from exceeding the window boundary.
- **fix(ui)**: Align dropdown trigger box width and dropdown menu content width in workspace management panel.
- **fix(ui)**: Make workspace management toolbar buttons adaptively wrap when the window narrows, matching session management panel behavior.
- **feat(workspace)**: Automatically reveal and restore archived workspaces when creating a workspace with an identical directory path.
- **feat(workspace)**: Add Workspace Management tab to the Session Manager panel with dedicated search, active/archived filters, and update-time & alphabetical sorting.
- **feat(workspace)**: Support single and bulk workspace archiving via toggle switch and bulk actions without secondary confirmation.
- **fix(ui)**: Remove hover tooltip on workspace switch and stabilize layout against window jitter during hover and toggle.
- **ui**: Reorder workspace toolbar with sort dropdown placed after the active filter button, with responsive multi-row layout for bulk action controls.
- **ui**: Simplify select-all button label to "Select All Filtered" in both session and workspace management panels.
- **ui**: Remove duplicate "Reset Filters" button in the Session Management panel.
- **feat(workspace)**: Support workspace restoration, unarchiving only sessions archived during the workspace archive operation while keeping individually archived sessions intact.
- **feat(workspace)**: Support workspace bulk management with selection mode, row checkboxes, select-all/clear, and bulk archive/unarchive controls aligned on the same toolbar row as filters and sort.
- **feat(workspace)**: Consolidate workspace toolbar row layout placing sort dropdown, filter buttons, and bulk action buttons on a single harmonious row.
- **feat(workspace)**: Robust workspace and session update timestamp extraction supporting live member sessions, backend cache, and filesystem mtimes.
- **feat(sessions)**: Add Name Ascending (`name-asc`) and Name Descending (`name-desc`) sorting in both session management and workspace management.
- **ui**: Rename sidebar footer entry from "Sessions" to "Sessions & Workspaces".
- **feat(workspace)**: Integrate native DSH sidebar hiding via wrapped `workspaces.list.getSnapshot()`, filtering hidden workspaces and merging session IDs into `archivedSessionIds` so sessions never spill into "Ungrouped".
- **feat(workspace)**: Durable host-side persistence in `workspace-archives.v1.json` with file locking, and zero-flash synchronous `localStorage` caching with automatic migration from legacy `dsh-workspace-hide.hidden.v2`.
- **feat(safety)**: Refuse workspace archiving if any session has running activity, and implement automatic rollback on partial archive failures.
- **test**: Add comprehensive test suites covering workspace listing, search/filter/sort, toggle archiving/unarchiving, bulk mode and batch archive/unarchive, sidebar hiding, ungrouped isolation, running session safety, and failure rollbacks.

## 0.6.4 — 2026-10-13

- **fix(ui)**: Portal `SessionManagerPanel` into `#dsh-session-manager-overlay-root` to resolve overlay occlusion and interaction blocking by DSH sidebar/main view (#28).
- **fix(responsive)**: Align compact header menu item order with expanded state across folding modes, hide visible primary actions from menu in medium fold, open menu rightwards under 420px ultra-narrow view, and clamp dialog positioning to avoid left sidebar occlusion.
- **fix(ui)**: Close secondary dialogs in LIFO order on Escape, align action button styles, and unify tooltip wrappers.
- **fix(compat)**: Support DSH 0.2.0-rc.2+ 3-argument `coldSnapshot` signature, fixing log offset warnings and projection refresh after workspace move (#25).
- **fix(workspace)**: Sync sidebar state on archive/unarchive via official `uiWorkspace`/`workspaces` commands, unpin archived sessions, and stop active sessions on archive (#26).
- **test**: Add automated test coverage for issues #25, #26, and #28.
- **docs**: Streamline dialog opacity and theming documentation in README files.

## 0.6.3 — 2026-10-03

- **feat(settings)**: Add "Dialog opacity" preference (50%–100%) in Settings card to adjust plugin dialog background transparency without affecting text, borders, or controls (#23).
- **fix(theme)**: Directly consume official DSH `--dsw-alias-*` theme tokens instead of locally redefining them, removing hardcoded backgrounds and `!important` locks that broke custom themes (#23).
- **fix(theme)**: Subscribe to DSH `theme/change` event for reliable theme synchronization across light and dark modes.
- **fix(ui)**: Keep modal layers within DSH's 1000–1100 floating tier (`1020` panel, `1050` overlay root) so DSH tooltips remain visible above dialogs (#21).
- **fix(ui)**: Standardize dialog action buttons to 28px height with unified transparent border and hover styles.
- **fix(ui)**: Style dropdown `<option>` elements with DSH `--dsw-alias-bg-layer-3` to fix white popup backgrounds in dark mode.
- **fix(ui)**: Improve delete button contrast across custom themes using `--dsw-alias-button-floating-fill`.
- **fix(ui)**: Align AI prompt copy and import layout with standard field structure in Annotation dialog.
- **fix(css)**: Rewrite injected plugin stylesheet on reload to ensure styles update during client hot reloads.
- **test**: Add comprehensive test suites for dialog opacity, theme tokens, and z-index layering.
- **docs**: Clarify that validation is targeted primarily for the official DSH Desktop client.

## 0.6.2 — 2026-10-02

- **feat(update)**: Add self-update checking and installation workflow with header whale icon, modal `UpdateDialog`, and host API endpoints.
- **feat(settings)**: Add `SessionManagerSettingsCard` in DSH Settings with version info, auto-check toggle, update actions, and npm registry source selection (npm official or China mirror).
- **feat(ui)**: Add responsive container queries for header actions (720px / 520px) transitioning between full labels, 32×32 icon buttons, and overflow menu (`⋯`).
- **fix(ui)**: Reset main view to welcome screen when deleting the active session via `ctx.uiWorkspace.clearMain()`, matching archive behavior.
- **fix(ui)**: Mount dialogs into dedicated `#dsh-session-manager-overlay-root` with dynamic z-index stacking (`nextDialogZ()`) to escape ancestor stacking contexts (#19).
- **fix(ui)**: Render `FooterAction` directly as native buttons in wide/rail modes, eliminating duplicate container wrappers (#20).
- **fix(ui)**: Optimize title bar button ordering with Archive first and vertically centered icons.
- **fix(css)**: Remove unscoped global tooltip selectors (`[role=tooltip]`, `.bubble`) that interfered with DSH core message bubbles (#21).
- **test**: Add coverage for updates, settings card, responsive headers, registry switching, and active session deletion.

## 0.5.4 — 2026-09-30

- **docs**: Update project description and metadata to reflect official Web UI and Desktop app support; clarify client synchronization, install profiles, and runtime requirements.

## 0.5.3 — 2026-09-26

- **fix(ui)**: Forward translation function `t` to panel `MoveDialog` and unarchive archived sessions when opening from row (#17).
- **fix(persistence)**: Stamp `header.version` from target filename during `moveSession` to ensure valid headers on V4 artifacts (#18).
- **fix(ui)**: Display friendly `displayTitle` instead of raw ID in confirmation descriptions and avoid crashes in title-bar action lookups.
- **fix**: Strip UTF-8 BOM from `package.json` to prevent JSON parse errors.
- **test**: Add regression guards for issues #17 and #18.

## 0.5.2 — 2026-09-23

- **fix(bulk management)**: add a missing entry-point for batch operations with a new **Select** toolbar toggle in the panel header.
- **fix(bulk management)**: Remove duplicate return statement in `SessionManagerPanel` that prevented bulk dialogs from rendering.
- **feat(bulk management)**: Add multi-select checkboxes to session rows with a sticky bulk action bar for archiving, unarchiving, favorites, review flags, tags, priority, moving, and deletion.
- **feat(bulk management)**: Add batch preset migration action via `/preset-scan` and `/batch` endpoint.
- **fix(host)**: Fix Cordis dependency injection for `archiveSession`, resolve annotation accessor closure in `runBatchAction`, and add `unfavorite`/`unreview` to supported batch actions.
- **fix(ui)**: Position bulk dialogs consistently with other dialogs and apply proper dark theme styling.
- **feat(sessions)**: Prioritize `session.v4.jsonl.zstd` in artifact filename list for DSH 0.1.7+ compatibility.
- **test(bulk management)**: Add test coverage for bulk selection, actions, batch execution, and static invariants.

## 0.5.1 — 2026-09-18

- **feat(annotations)**: Add favorites, review-later flags, tags, multiline notes, and priority levels (1 highest to 5 lowest, default 3 Normal) with atomic persistence, conflict detection, and search/sort integration.
- **feat(annotations)**: Add opt-in AI assistance with **Copy Prompt** and **Import** JSON from clipboard, supporting schema validation, smart quote normalization, and repair heuristics.
- **feat(annotations)**: Add inline clear buttons for Tags and Note fields, and streamline dialog layout with unified textarea heights and locale-aware prompts.
- **feat(manager)**: Add case-insensitive title/ID search, workspace and ungrouped filters, creation time sorting, and count indicators.
- **fix(safety)**: Validate session IDs, directory containment, symlinks/junctions, and artifact identity before file operations; prevent overwriting occupied destinations.
- **fix(persistence)**: Separate backup, publication, and rollback phases; preserve recovery files and cleanly abort on write failures.
- **fix(zstd)**: Use structural frame decoding on rewrite paths and reject corrupt or torn log frames.
- **fix(startup)**: Normalize snapshot headers, preserve active sessions during startup scan, and reconcile cleanly.
- **test**: Expand tests covering traversal, junctions, corruption, rollback, and concurrency.

## 0.4.11 — 2026-09-14

- **chore(client)**: Drop obsolete `@deepseek-ai/dsh-client-runtime` reference from `dsh.client.inject` manifest (#12).

## 0.4.10 — 2026-09-13

- **fix(move)**: Rebind live JSONL writer's header path during cross-workspace moves to prevent `ENOENT` on subsequent writes (#8).

## 0.4.9 — 2026-09-12

- **fix(ui)**: Handle Escape key at window level so manager panel and confirmation dialogs close reliably regardless of focus position (#7).
- **fix(ui)**: Remove backdrop click-to-dismiss behavior and dim backdrops to prevent accidental dismissal and page dimming.
- **fix(ui)**: Blur trigger button on Escape close to remove lingering focus rings, and eliminate Enter key race conditions.

## 0.4.7 — 2026-09-10

- **fix(disk scan)**: Include `session.v3.jsonl.zstd` in artifact scanner filenames to detect generation v3 sessions from DSH 0.1.5-rc.1.

## 0.4.6 — 2026-09-05

- **fix(persistence)**: Read all concatenated Zstandard frames in session artifacts to prevent event history truncation.
- **fix(move)**: Synchronize live session state, persistence coordinator, registry indexes, and workspace accounting during move operations.
- **fix(preset migration)**: Fall back to ID-based artifact scan when persistence locate returns stale paths, and mirror migrations into live session projections.
- **recovery**: Add `scripts/heal-v2-sessions.ps1` helper for DSH 0.1.1-rc.2 v2/v0 header anomalies.

## 0.4.5 — 2026-09-05

- **fix(move)**: Keep live agent and session instance in place during cross-workspace moves to preserve UI responsiveness without full re-initialization.
- **fix(preset migration)**: Handle persistence backends gracefully without strict preconditions on `readRaw`/`list`.

## 0.4.4 — 2026-09-03

- **docs**: Standardize terminology from "conversation" to "session" across documentation and package manifests.

## 0.4.3 — 2026-09-03

- **docs**: Add Awesome DSH Plugin badge and registry listing references.

## 0.4.2 — 2026-09-03

- **feat(theme)**: Follow DSH dark/light theme automatically via `data-sm-theme` attribute and scoped CSS variables.

## 0.4.1 — 2026-08-28

- **fix(ui)**: Improve hover contrast and styling on title-bar delete button.

## 0.4.0 — 2026-08-28

- **feat(preset migration)**: Add per-session preset migration action in Session Manager.
- **fix(lifecycle)**: Retire stale live agents and persistence owners prior to move or migration.
- **fix(move)**: Refresh session and workspace state immediately after moving.

## 0.3.0 — 2026-08-27

- **feat(preset migration)**: Introduce preset migration for sessions with renamed or missing Agent presets.
- **feat(move)**: Add cross-workspace move handling and client-side refreshes.

## 0.2.1 — 2026-08-26

- **fix(move)**: Move session artifact, stored working directory, and workspace accounting together while preserving history, title, and metadata.
- **feat(workspaces API)**: Add workspace projection endpoint for move UI.

## 0.2.0 — 2026-08-16

- **feat(move)**: Initial move-to-workspace UI and host endpoints (superseded by 0.2.1).

## 0.1.2 — 2026-08-16

- **docs**: Synchronize package metadata and documentation for initial release.

## 0.1.1 — 2026-08-16

- **fix(panel)**: Hide transient blank-session placeholders from Session Manager panel.
- **test**: Add host API smoke test and CI package verification.

## 0.1.0 — 2026-08-16

- **feat**: Initial release with session deletion, confirmation dialogs, archive management, and Session Manager panel.
