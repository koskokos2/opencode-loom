# Loom → OpenCode Desktop 2.6.4

**Status: local native preview targeting Desktop 2.6.4 only.** **Review PR** opens separate PR and GitHub diff tabs. Next: finish **08c** verification and **09a** PR reading. **05a–c**, **06** and **07** retain integration checks, including merge, panel ownership, write recovery and commit failures. Linear discovery **L01** passes simulated server and native journeys. Authenticated OAuth remains a separate release check.

**Local only:** Commit intermediate work on local `main` and test from the checkout. Do not push commits or tags, publish builds or trigger promotion unless explicitly requested. Leave scheduled `stable` promotion unchanged. Use disposable local remotes for Git push tests.

## How to use this file

Work in phase order, one feature ID at a time. Start each session by reading the first unfinished feature, its dependencies and the open defects below. Finish a working journey through the real host before widening the UI. Extract shared logic as its first consumer needs it. Keep each change small enough to revert independently.

Each feature has four independent checkboxes:

1. **Implement** the behavior, including its loading, empty and failure states.
2. **Verify** the expected result with repeatable tests. For UI, inspect the actual Loom surface in Desktop and the resulting state. Compare with the 2.5 reference where applicable.
3. **Hunt** for bugs in a separate pass. Try the listed failures, then vary timing, input and state. Record what was tried even when nothing broke.
4. **Retest** after fixing every finding. Add a regression test where possible, replay the original failure and check neighboring features. With no findings, repeat the critical journey from a clean start.

Check a phase's **Done** box only when all four boxes for every feature are checked, evidence is recorded, the relevant [checks](#checks-and-evidence) pass and no blocking defect remains. Reopen affected boxes on regression. An unavailable test stays unchecked with a reason. Update this file alongside the implementation; keep the next feature and blocker visible at the top.

## Decisions

| Area              | Direction                                                                                                                                                                                                                                                                                |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Release           | `main` moves to 2.6.4. Frozen builds and `opencode-2.5` at `13ba90d` serve 2.5. No runtime GUI version selector.                                                                                                                                                                         |
| Host              | Target stock Desktop 2.6.4 and its bundled CLI. Pin the Rune SDK to 2.6.4 and declare GUI contract 1.22. Earlier 2.6 releases are outside the support and verification matrix.                                                                                                           |
| Identity and data | Keep `opencode-worktree-sidebar`, RPC names, store keys, panel identities and user data. Verify storage compatibility on disk; matching IDs alone cannot prove it.                                                                                                                       |
| Architecture      | Native Rune UI from a Psychoscript CommonJS entry and `plugin.toml`. Share pure models, commands and selectors across views. Keep host calls, layout workarounds and browser transport in separate adapters. Reuse the server, Git, `gh`, RPC, scheduling and diff logic.                |
| Navigation        | Prioritize Desktop **Sidebar** + Loom **Fit Sidebar**. Search goes immediately under the window header. Move the four native actions into the three-dot menu. Keep folder plus buttons. Offer explicit fit, coexistence, native restore, optional right dock and a narrow-window picker. |
| Safe defaults     | Start in coexistence until the user explicitly selects a compatible fit. Desktop has no reliable navigation-mode getter or setter. Never change the host preference. Keep a recovery command outside the sidebar. Preserve native navigation commands; add separate Loom-order commands. |
| Native surfaces   | Sidebar, Sessions, Inbox, menus, settings, activity, dialogs, shortcuts, PR dashboard and PR detail, including Markdown and suggested changes. Keep GitHub operations in `gh` and Linear in OpenCode's registered MCP tools with the archived helper session.                            |
| Changes           | Reuse the SolidJS Changes renderer in one persistent Chromium embed per active window, created on demand. Native shell owns routing, tabs, focus and expansion. Keep scrolling, selection and diff interaction inside the embed.                                                         |
| Scope             | Ship on released Desktop independently of upstream changes. Native file diff experiments and upstream proposals come after release parity.                                                                                                                                               |

## What the trials established

These are feasibility results. Repeat them against the packaged plugin. Temporary reference materials may expire; the measurements and reproduction cases below are the durable record.

- [x] Confirmed the remote `opencode-2.5` branch at `13ba90d`. Use that revision's `README.md`, `src/gui/`, panel implementations, screenshots and tests as the stable comparison throughout the migration.
- [x] On macOS Desktop 2.6.0, exercised the standalone `loom-sidebar-search-first.zip` trial (`loom-sidebar-trial/check.py`, `plugins/test/init.js`, `captures/`). With the existing server, switched ten sessions across three linked worktrees and checked real branch/count data. The prototype shares Loom's ID; run it in a separate profile.
- [x] Measured sidebar placement, four menu actions, virtual scrolling, both keyboard directions, recovery, right dock and popup. At 2,020 sessions, scrolling frame CPU p95 was 2.6 ms; caching groups reduced scripted search frame CPU p95 from about 20 to 6–8 ms. These measurements exclude end-to-end input latency.
- [x] Tested expansion from 706 to 1,420 points with retained draft and scroll. Embedded Changes scrolled 8,000 lines at 16.7–16.8 ms p95 in unified and split mode. Warm returns took 27–32 ms with about 1 px anchor error. One 4,120,649-character transfer took 116 ms in 13 acknowledged chunks.
- [x] Exercised Linear with simulated MCP and `gh` on servers 2.5.0, 2.6.0 and 2.6.4 (`mcp-trial.py`). All four tools and linked PR resolution worked after connection. Early discovery reproduced **L01** on all three. These runs did not exercise real OAuth.

## 01 · Establish the local baseline

**01a — Feature inventory and reference captures**

- [x] Implement: map existing commands, menus, settings, stores, panel tabs and user journeys to feature IDs here.
- [x] Verify: capture reference states and timings from the frozen checkout, including long names, empty folders, errors, both themes and narrow panels.
- [x] Hunt: look for actions available only via alternate modifiers, a hidden tab or a context menu. Check for settings that appear only on certain platforms or with integrations enabled.
- [x] Retest: reconcile the inventory with the old GUI contracts, [README](README.md) and [smoke journeys](tests/e2e/README.md).

Reference inventory at `13ba90d`. Compare `src/gui/stores.ts`, `src/gui/settings/settings-entries.ts` and the GUI contract snapshots before retiring the reference implementation. Phase 05 includes both `loom-search` and `loom-commands`. The reference host supplies placeholder icons and theme variables; use the captures for geometry and behavior.

| Features | Commands, menus and journeys                                                                               | Store keys                                                                                                                                                                                                              |
| -------- | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 03       | `left-sidebar`, `toggle-nav`, `refresh`, folder plus, session routing                                      | `tree`, `snapshot`, `left`, `nav`                                                                                                                                                                                       |
| 04a      | `hidden-folders`, session context menu, archive destination, long press/Alt alias override                 | `pins`, `marks`, `folders`, `settings`, `afterCreate`, `rememberAlias`, `aliases`, `afterArchive`, `layout`, `folderOrder`, `sessionOrder`, `perFolder`, `idleSessions`, `idleAfter`, `idleFolders`, `idleFolderIgnore` |
| 04b–c    | `search-sidebar`, groups, preview filters, collision comparison                                            | `folderGroups`, `groupSuggestions`, `sidebarSearchClear`, `sidebarSearchHistory`, `agentPreview`, `activityTime`, `activityStrip`, `stripStyle`                                                                         |
| 05       | `toggle`, `search-messages`, palette, `inbox`, `inbox-next`, `since`, hidden tabs, reference and unarchive | `popupTab`, `popupLast`, `popupTabVisibility`, `popupHints`, `shiftTab`, `snoozed`, `checkpoints`                                                                                                                       |
| 06       | `git-activity`, alternate discard/copy/rebase, watcher and maintenance                                     | `openIn`, `fetch`, `maintenance`, `maintenanceShown`, `maintenanceMuted`                                                                                                                                                |
| 07       | `full-width`, panel menu and restoration                                                                   | `closedPanels`, `expandedSessions`                                                                                                                                                                                      |
| 08       | `prs`, `review-pr`, `agent-pr`, macOS Quick Action, Linear account and teams                               | `prQueueViews`, `reviewFolders`, `reviewBases`, `agentPrs`, `agentPrsHandled`, `sprintPrs`, `sprintTeams`                                                                                                               |
| 09       | `pr`, thread and conversation menus, review and merge                                                      | `prTabs`, `prTabViews`, `prDetails`, `prSeen`, `convoRead`, `convoUnread`, `convoLatest`, `mergeMethods`, `updateMethods`                                                                                               |
| 10       | `changes`, file, diff, review and commit menus                                                             | `prChangesSources`, `changesScroll`, `viewedAt`, `changesView`, `changesTree`, `changesPrefs`, `changesContext`, `changesImage`, `changesCommit`, `prFilesRail`, `changesModes`                                         |
| 11       | `settings`, appearance, diagnostics, changelog and agent prompts; verify settings for all areas above      | `folderSize`, `branchLine`, `gitLine`, `marquee`, `polishButton`, `prompts`                                                                                                                                             |

**01b — Runnable native package and isolated test harness**

- [x] Implement: wire the manifest, CommonJS build, server entry, typed RPC/events and disposal. Add a repeatable isolated Desktop runner using [the repository instructions](AGENTS.md), synthetic fixtures, temporary Git repos, fake `gh` and controllable MCP.
- [x] Verify: load the local checkout on 2.6.4. Assert a Loom-specific tree node, invoke an action, inspect its result and receive a live RPC event. Save a sanitized screenshot and tree comparison.
- [x] Hunt: omit the manifest, load the legacy bundle, disconnect the server, reload twice and open two windows. Detect skipped GUI loads, duplicate registrations and leaked listeners.
- [x] Retest: rebuild from a clean checkout, rerun fixture and live cases, then disable Loom and confirm host navigation works. Also repeated package discovery in an ordinary window (**S26**).

- [x] **01 Done** — the next feature can be tested on an isolated released host without touching a user's profile or the release channel.

## 02 · Fix Linear discovery early

Depends on 01's test harness. Keep this server correction independent of native PR work. The user-visible cold-start test belongs to **08a**.

**02a — MCP connects after the first tools lookup · L01**

- [x] Implement: share concurrent discovery without caching misses. Bound retries while connecting. Preserve successful caching and permission context in `src/tool-call.ts`.
- [x] Verify: start with zero tools, then register `get_user`, `list_cycles`, `list_issues` and `get_issue` without changing context. Before the old 10-second `NO_TOOLS_TTL_MS` expires, resolve teams, a cycle, an issue and its linked PR through RPC. Record time from connection to first success and lookup count.
- [x] Hunt: register tools in stages or under a custom namespace; race concurrent requests and late empty responses against success. Try disconnect/reconnect, sign-out, permissions denied, no configured server, partial toolsets and permanent failure.
- [x] Retest: replay the cold start and reconnect. Assert bounded calls, no duplicate helper sessions, no stale account/team data and no retries after disposal. Keep **L01** open until **08a** also passes.

- [x] **02 Done** — server regression passes independently; the visible Sprint recovery test also passed in 08a.

## 03 · Search-first sidebar on stock Desktop

First milestone. Use `src/gui/sidebar/`, `src/gui/sessions/`, `src/gui/stores.ts` and `src/requests.ts` as references. Keep sizing independent of the tree model.

**03a — Real worktree data and navigation**

- [x] Implement: read the built-in local server's projects, sessions, drafts and Git state. Normalize worktree identities, reconcile startup snapshots with live events, and share stable keyed rows across sidebar and picker. Render virtualized folders, branch/count labels, collapse, current selection and folder plus.
- [x] Verify: create three linked worktrees, ten sessions and a draft. Open each from Loom; check the active session, directory, title, branch and counts against the server and Git. Change files externally and observe updates.
- [x] Hunt: try identical folder names, nested repos, detached HEAD, non-Git folders, deleted worktrees, empty state, reordered responses and a session changing folders during refresh.
- [x] Retest: replay with cold and stale snapshots. Confirm bounded visible rows, stable selection and no cross-folder actions.

**03b — Fit, search and menu**

- [x] Implement: relay usable height from an empty `window.right` via `ctx.CreateSignal()` to a numeric `sidebar.section` height. Guard missing measurements and fractional zoom. Put search first, then activity and tree. Route **New session**, **Search sessions**, **Automations** and **Settings** through the three-dot menu.
- [x] Verify: in **Sidebar → Fit Sidebar**, inspect first and last rows, absence of four permanent action rows and all four command outcomes. Filter sessions, folders and branches, navigate with arrows and open with Enter. Check the folder plus targets its own worktree.
- [x] Hunt: exercise first paint, continuous height changes, width drag, zoom, collapse/reopen, hover peek, light/dark and RTL. Test wrong fit and very short windows. Look for clipped rows, a second scrollbar, gaps and layout loops.
- [x] Retest: repeat across sizes and themes, including a 2,020-session fixture. Compare screenshots, search freshness, frame CPU and scroll anchors with the trial.

Trial geometry: at 1200×800 on macOS the slot reported 792 usable points. Sidebar chrome consumed 60; **Tabs → Side** reserved 147 more for separate actions and spacing. The trial rounded up one point. Validate these observations per platform. `grow` or full height alone failed inside the auto-height parent. See [sidebar layout](https://github.com/anomalyco/opencode/blob/v2.6.4/packages/desktop/apps/desktop/src/shell/view/sidebar.rs) and [slot bounds](https://github.com/anomalyco/opencode/blob/v2.6.4/packages/desktop/apps/desktop/src/shell/view/window_slots.rs).

Installed commands: use `Commands.Run` for `session.new`, `sessions`, `automations.open`, `settings` and the `model` picker. Verify through `--installed` because `--plugin-dir` grants additional privileges.

**03c — Recovery, focus and alternate layouts**

- [x] Implement: explicit **Fit side tabs**, **Keep OpenCode list below**, **Show OpenCode list**, right dock and searchable popup. Expose restore via command and settings even when clipped. Explain layout selection and footer/accessibility tradeoffs. Keep keyboard guards local to fit mode.
- [x] Verify: switch layouts at runtime, restart, restore the native list and test a second plugin's footer. Check 767/768 logical points and top tabs; test the trial's 280-point dock around 900 points. Open a session from the narrow popup.
- [x] Hunt: traverse both directions in session and draft views, including menus, composer and close controls. Try unknown host geometry, missing focus targets, a second footer and plugin disable while focused. Inspect the accessibility tree.
- [x] Retest: prove no invisible action fires and recovery is keyboard-reachable. If a layout is unsafe, preserve native navigation and expose diagnostics. Carry actual assistive technology testing into **11b**.

The displaced list still exists. Full fit can shrink other footers and leave hidden accessibility targets. Keep coexistence as the default. The `scroll-sidebar-peek` scene verifies Loom inside Desktop’s raised sidebar. Pointer entry and exit still need interactive testing in **11b**: the offscreen edge gesture failed both with and without Loom.

- [x] **03 Done** — the real packaged sidebar is usable, searchable and reversible on released Desktop.

## 04 · Session management and activity

**04a — Session actions, aliases and persistence**

- [x] Implement: global/local pins, read/unread, rename, fork, archive/unarchive, post-archive selection, move after the current step, new worktree, model picker and remembered alias overrides. Support per-folder and recent layouts, idle filters, hidden folders, ordering and row limits.
- [x] Verify: exercise menu and keyboard paths from sidebar and popup. Restart with seeded 2.5 stores; verify pins, marks, aliases, filters and collapse state. Move a running session without moving its edits.
- [x] Hunt: archive the selected or last session, delete a destination, cancel a picker, remove a model and race two moves. Try corrupted and partially migrated stores.
- [x] Retest: confirm the next session and new draft open in the intended folder, with the correct model and preserved data.

**04b — Folder groups and search**

- [x] Implement: drag and menu grouping, branch suggestions and exclusions, dismissals, editable name/icon/color, collapse and urgency. Add `#PR` and group matching, search history, clear delays, keep-on-open modifiers and Loom next/previous in displayed order.
- [x] Verify: group worktrees across repos in both views, reorder and ungroup. Check the 100-search limit, empty-query recall, timed clearing and native search fallback with no visible sidebar.
- [x] Hunt: drop on a collapsed group, delete a member, type during a live reorder, switch sessions before a timer fires and try an IME or duplicate branch names.
- [x] Retest: confirm accurate live results, consistent visual and keyboard order, no stale timer and unchanged native navigation shortcuts.

**04c — Activity strip, previews and overlapping edits**

- [x] Implement: waiting, running timers, unread marks and PR indicators; aggregate urgency, counts and filters. Port hover/pinned previews, tools, files, tasks, subagents, cost, stalled-run hints and links. Detect shared-file edits and offer comparison and move.
- [x] Verify: run queued prompts and handoffs. Answer a subagent permission, pin/dismiss a preview and compare two successful edits within ten minutes. Check a single warning and Inbox event.
- [x] Hunt: try duplicate/out-of-order events, failed edits, reads, different worktrees, time boundaries, missing usage and a session ending under a pinned preview.
- [x] Retest: confirm correct timer lifetime, no duplicate warning, collapsed urgency, preserved local edits and cleanup after closing the window.

**04c:** the preview opens sessions, active child requests and the working copy of the selected session. Summaries and edit warnings cover events observed in this window. On restart Desktop recovers a running child’s permission request, but an idle child’s synthetic request was absent from Desktop’s session status.

- [x] **04 Done** — session management, groups and live activity survive restarts and remain responsive during updates.

## 05 · Sessions, search and Inbox

**05a — Popup, keyboard and command palette**

The native picker reuses `paletteQuery` and PR readiness. Folder results open the folder menu; PRs and tickets open externally. Scoped Git commands include `> changes`. Add native PR detail in **09**. Test actual IME composition in **11b**. Desktop 2.6.4's editor key parser skips F6; use **Visible tabs** or Mod+Shift+period.

- [ ] Implement: titlebar and command entry, composer Shift+Tab, configurable shortcut, visible/default/last tabs, cycling, hints, **All**, **New**, **Inbox**, **PRs** and **History**. Share rows, actions and filters with the tree. Add typed queries, `>` actions and context menus.
- [x] Verify: invoke from composer, global shortcut and titlebar. Combine `repo:`, `branch:`, `is:`, `has:`, `pr:`, `#` and `@`. Check action targets, Escape and focus return. Bind PR and ticket results to **08**.
- [ ] Hunt: open from other dialogs, menus, text fields and composition; hide a selected tab, remap shortcuts, cycle rapidly and change query during async results.
- [x] Retest: confirm no stolen keypresses, lost draft, duplicate action or late result opening the wrong session.

**05b — Indexed history**

- [x] Implement: title/history toggle, project chips, ranking and other matches, author/time excerpts, fork boundaries, preview, archive actions and **Reference in current session**. Surface disabled or building indexes.
- [x] Verify: search prompts, replies and summaries across projects; exclude tool output. Test prefix versus trailing space, sort, project cycling, preview and reference insertion without losing draft text.
- [x] Hunt: try missing indexes, archived forks, repeated messages, very long Unicode matches, deleted sessions and late results after changing project.
- [x] Retest: confirm correct source message and reset to all projects on reopen.

**05c — Inbox and checkpoints**

**06b** owns Git failures. **09** owns merge state and native PR detail. Unpushed work opens the folder’s Changes view. The checkpoint count opens the current working copy. Recheck these in **10c**. Agent summaries cover the latest observed run in this window.

- [x] Implement: **Needs you**, **Ready**, **Running**, **Sessions only**, badge, next attention, snooze/undo and wake conditions. Port **Since I last looked**, automatic and manual checkpoints, comparisons and resume.
- [x] Verify: feed sessions, Git failures, unpushed work, checks and PR events. Check badge scope, row destinations, 100-checkpoint retention and separate committed versus current changes.
- [x] Hunt: cross midnight, change a snoozed item, finish a check while hidden, rewrite history, remove a revision and reopen an expired checkpoint.
- [ ] Retest: ensure no lost urgency or stale badge. Recheck real failure, merge and Changes destinations in **10c**.

- [ ] **05 Done** — all session and search journeys work; later integration checks have explicit owners.

## 06 · Git, worktrees and recovery

**06a — Folder actions and background status**

The host reports modifiers when a menu opens. Both commands stay available, with the alternate first if held. The changed-file count opens **Git changes**. The app picker uses `Workspace.OpenInApps` and `Workspace.OpenIn`, requiring `workspace-write`. Still verify launching external applications and initial window focus interactively. Background Git checks and fetch wait for Desktop to report focus. Server-side push follows the repository’s configured remotes.

- [x] Implement: clickable counts, context menus, alternate modifiers, reveal/copy/open in editor, fetch, pull, push, branch switch, merge/rebase, worktree creation/removal and streamed progress. Preserve busy-agent warnings, focus-aware fetch, watcher setup and request prioritization.
- [x] Verify: operate against disposable local remotes. Check upstream/base selection and final Git state, cancellation, nested checkout scope and no automatic pull, push or prune.
- [ ] Hunt: simulate offline remotes, locked indexes, conflicts, dirty switches, interrupted operations, double clicks and user actions behind slow refreshes.
- [x] Retest: verify one mutation per action, live counts, useful output and responsive foreground actions.

**06b — Backups, activity, failures and maintenance**

Recovery and cleanup open unsent drafts. **10b** owns commit hooks, draft retry and **Retry push only** after a partially successful commit. Verify remote outages, interruptions, interactive modifier behavior and full-width recovery before closing the phase.

- [x] Implement: named stash workflows, inspect/restore in place or a new worktree, activity timeline and reflog search, failure details, targeted retries, agent recovery reports and configurable repository health reminders.
- [ ] Verify: carry local work through pull/switch, discard and restore staged/unstaged/untracked files. Test folder-only scope, preserved stash, failed hook output, retry push only, cleanup, mute and unmute.
- [ ] Hunt: include nested repositories, failed stash/reapply, moved HEAD, busy checkout, missing backup, unavailable storage and a successful local commit followed by a failed push.
- [ ] Retest: compare file bytes, index and history before/after. Ensure no duplicate commit, wrong-folder recovery, or sensitive output persisted in activity metadata.

- [ ] **06 Done** — destructive and recovery flows have repeatable tests against real disposable Git data.

## 07 · Native panels and the Changes browser boundary

**07a — Tab ownership and expansion**

Use a fullscreen dialog for a visible Loom panel. The side pane releases its contents during expansion and retains its width. Restore from the first active render as well as `onFocus` (**S25**). Desktop routes instance tabs through the first list panel. The PR list dispatches `changes/owner/repo/number` to Changes and keeps `pr/owner/repo/number` for the reader. Remaining: all four panels together, scroll restoration, disable while expanded and a second window.

- [x] Implement: session-scoped panel routing, active tab restoration and full width via a fullscreen dialog. Keep PR detail, dashboard, PR Changes and local Changes identities distinct.
- [ ] Verify: open multiple tabs, resize, expand, collapse, use the shortcut, close/reopen and restart. Check selected tab, draft, focus, width and scroll per session.
- [ ] Hunt: switch sessions during expansion, close the owning tab, disable Loom, open a second window and restore an unavailable panel.
- [ ] Retest: confirm no orphan overlays, cross-session state or second renderer on expansion.

**07b — Persistent Chromium and RPC bridge**

- [x] Implement: lazy local bundle, explicit ready handshake, versioned message validation, request/session IDs, allowlisted operations, cancellation, acknowledged byte-sized chunks below the observed 1 MiB limit and bounded queues. Reject unexpected navigation and stale replies.
- [x] Verify: launch from a clean installed package with no test flags. Mount real Changes, exercise wheel and keyboard, round-trip a multi-file payload over 4 MB with non-ASCII text and compare contents. Instrument readiness, idle memory and embed count.
- [ ] Hunt: drop, repeat or delay a chunk, switch mid-transfer, crash the renderer, send malformed messages and reload mid-action. Try HTML in filenames and links. Verify no arbitrary host access or automatic replay of writes.
- [ ] Retest: recover without stale content, duplicated mutations or memory growth across repeated hide/show and expand cycles. Treat a requirement for test-only browser flags as a release blocker.

Trial notes: `OPENCODE_BROWSER_LIVE_TEST=1`, isolated `rune2`, `about:blank` plus local bundle injection. Avoid `view.Memo` around `ui.embed`. Startup measured roughly 420–680 ms plus 100 ms handshake; active renderer RSS was 188–203 MiB. Recheck under normal launch.

Normal startup: both a linked GUI and the package alone returned a Chromium message without a browser flag or `--plugin-dir`. `Embeds.Available()` and a ready `about:blank` alone are insufficient: wait for an actual reply. The offscreen input check separately opts into the live browser. Recheck discovery at release because the earlier **S26** miss remains unexplained.

The package requests `embeds` and loads the [bundled page](scripts/build-changes.mjs) on first use. The [native embed](gui/changes-embed.js) and [page channel](src/changes-panel/page-channel.ts) share a [bounded transport](src/changes-panel/channel.ts). The [read adapter](gui/changes-reads.js) pins the checkout and accepts only working-copy listings, branch commit lists, ranges derived from those commits and diffs or images for listed paths. Cancelling a read drops the reply; the underlying server call can still finish. The page can save view settings, copy text and request the native branch chooser. No Git mutation RPC crosses this boundary. Recheck interrupted writes with **10b** and prolonged memory use in **11**.

**2026-12-18 · `--embed`, macOS Desktop and CLI 2.6.4.** Checked **Package** in the trust prompt. A regular window with a fresh engine reached the handshake 7.90 s after plugin startup, returned 13 identical Unicode patches by 13.37 s and completed a single-page expand/collapse by 15.70 s. These totals include the one-second test delay, Git reads and engine download. The two Chromium renderer processes used 64 and 137 MiB RSS at 45 s. A warm package run reached the same milestones at 4.59, 10.29 and 12.47 s. The input screenshot showed the literal `<em>` text and lines 43–70 after scrolling.

- [ ] **07 Done** — the same browser survives panel transitions and safely serves real multi-file data.

## 08 · Native Linear and PR dashboard

**08a — Account, teams and visible Sprint recovery · L01**

- [x] Implement: native Linear settings, sign-in/status/cancel, team visibility, Sprint defaults, progress, cached results and refresh errors. Coordinate retries across `src/gui/linear/` and the replacement for `src/gui/prs/sprint-polling.ts`. Keep a connecting source discoverable.
- [x] Verify: open **Sprint** before MCP connects in both Sessions and **Pull requests**. Register tools after the first miss. Watch linked PRs appear automatically before the old ten-second negative cache expires, without reopening or pressing Refresh. Check that a failed first attempt cannot suppress recovery for the old 60-second freshness interval.
- [x] Hunt: sign out or cancel mid-load, change teams while polling, open both surfaces, close both, reconnect with another account and fail GitHub while Linear succeeds. Test disabled and unconfigured MCP separately.
- [x] Retest: repeat cold and warm starts with simulated MCP and fake `gh`. Check retry counts, hidden-team isolation and stopped background work. Close **L01** only with both **02a** and **08a** evidence.

**08b — PR lists, status and dashboard**

- [x] Implement: share **Mine**, **Review requested**, **Sprint** and **Activity** data. Deduplicate, group tickets, sort by priority/newest/oldest, expose refresh progress, branch icons and owner-specific dots. Support search, pasted links, list/detail, keyboard divider, narrow back navigation and per-session state.
- [x] Verify: compare sidebar, popup and dashboard on mixed ownership and overlapping sources. Restore width, chips, ordering, collapsed groups, selection and scroll. Check **Open in tab** leaves Git untouched.
- [x] Hunt: exercise rate limits, missing `gh`, auth failures, conflicting IDs across repos, stale status reads, disappearing tickets and a refresh during selection.
- [x] Retest: confirm stable cards, ordering, failure recovery, correct unread counts and no redundant fetches while hidden.

**08c — Entering a review**

The [review journey](tests/desktop/review.py) uses disposable worktrees, simulated GitHub responses and a temporary GUI copy for clipboard and agent events. Real clipboard access, Quick Action installation and authenticated fork permissions remain unverified. The server rechecks the origin and working copy after looking up the PR. The GUI checks the resulting branch and SHA before opening a new checkout. A push during `gh pr checkout` can still leave the folder on a newer revision.

- [x] Implement: review picker, clipboard shortcut, macOS Quick Action, agent-found PR offers, review worktree, existing checkout reuse, **No checkout**, dirty-folder choices, fork routing and remote-only review.
- [ ] Verify: open from each entry point. Inspect selected folder, new session, PR and Changes tab identities. Check fork push destination and permissions with disposable remotes.
- [x] Hunt: race a dirty checkout, duplicate branch, missing clone, clipboard denial, changed PR head or removed worktree. Cancel every destructive choice.
- [x] Retest: verify unrelated edits and branches survive, and repeated opens select the intended session and tabs.

- [ ] **08 Done** — Linear recovers at startup and every review entry point reaches the intended native panel shell.

## 09 · Native PR detail and review actions

**09a — Reading a PR**

The native reader now loads older conversation comments, review summaries and omitted thread replies. On refresh, keep loaded pages while the viewer, PR identity and GitHub page boundaries match. Separate previews and PR tabs restore their selected section from `prTabViews`. Read marks persist; older pages load on demand after restart. Thread filters and collapse stay in the window. **Reviewers** uses the shared reviewer logic for dismissed reviews, team requests and code owner locks. Remaining: per-section scroll anchors, local checkout warnings, thread freshness, rich Markdown and the outstanding checks below.

- [ ] Implement: responsive header, blockers, reviewers, CODEOWNERS locks, **Threads**, **Conversation**, **Checks** and **Description**. Preserve read state, pagination, thread filters, collapse, per-tab anchors and 30-second refresh. Render Markdown, alerts, linked images, mentions, hashes, checklists and suggestion diffs natively.
- [ ] Verify: compare own and others' PRs, dismissed and repeated reviews, team approvals and missing write access. Test long threads, thin panels and Markdown link destinations on contract 1.22.
- [ ] Hunt: refresh during reading, load older items out of order, try malformed Markdown, unsafe links, large suggestions and a changed base branch.
- [ ] Retest: check unread boundaries, default filters, sticky replied threads, reviewer counts, locks and scroll after restart.

**09b — Comments, suggestions and agent handoff**

- [ ] Implement: reply, resolve/reopen, task toggle, edit own comments/replies/review summaries, confirmed deletion, **Commit suggestion**, **Ask**, **Fix**, **Fix all**, **Fix CI** and **Fix conflicts**. Preserve editable prompts and draft recovery.
- [ ] Verify: inspect exact `gh` calls, revision and agent destination. Apply unchanged suggestions and route stale ones to a safe alternative. Test cancellation and failed saves.
- [ ] Hunt: change lines between render and submit, revoke access, refresh while typing, double-submit, delete remotely and switch sessions during handoff.
- [ ] Retest: confirm correct author permissions, one write per intent, intact draft on failure and matching Inbox state.

**09c — Review, checks and merge**

- [ ] Implement: mark ready, update branch, rerun one/failed/all checks, close/reopen, approve, request changes, pending comments, stale-head protection, merge methods and pending-merge tracking.
- [ ] Verify: compare the reviewed SHA before submission. Check approval, request changes, queued/auto/unconfirmed merges, success and failure. Verify branch deletion is requested only for a merge confirmed during submission.
- [ ] Hunt: force-push mid-review, lose the response after submission, change permissions, fail checks or close the PR elsewhere. Interrupt a request-changes summary.
- [ ] Retest: ensure no duplicate submission, false success or premature deletion. Confirm recovery of the correct revision's comments and summary.

- [ ] **09 Done** — PR reading and actions work in native detail tabs and the dashboard with the same state.

## 10 · Changes parity and integrated journeys

**10a — Local and PR diffs**

The local viewer uses [the shared Solid renderer](src/changes-panel/page-render.tsx) with Desktop theme colours, isolated access to saved preferences, file search, working modes and branch comparisons. The count, activity and folder actions recheck Git to pick the mode. The panel launcher restores a session’s view. PR tabs can request GitHub patches only for their own repository and number. Last-turn data, local PR comparisons and source upgrades are pending.

- [ ] Implement: connect `src/changes-panel/` to the bridge. Preserve working-copy modes, last turn, ranges, commits, PR-specific tabs, clone selection, GitHub fallback, source upgrades and retry. Keep file tree, minimap, wrapping, context, whitespace, moved blocks, highlighting, gaps and image modes.
- [ ] Verify: compare unified/split, side-by-side/swipe/onion images, file navigation, copy and selection. Open working changes from **Agent activity** (04c). Open two PRs plus local changes in one session. Jump from a thread to its line, mark **Viewed** and switch a remote diff to a local clone.
- [ ] Hunt: exercise binary/LFS, renames, deleted files, large multi-file diffs, a disappearing clone, delayed viewed marks, rewritten history, failed refresh and edits above the viewport.
- [ ] Retest: run the [frame suite](tests/session-switch/README.md) plus native returns. Check every view across same/other folder, unmount, hide and rapid return. Reject wrong-session frames, blank rows, loading flashes and anchor jumps.

**10b — File actions, commit and review integration**

- [ ] Implement: stage, unstage and discard by file/hunk/line; **Explain**, **Ask agent**, line comments, viewed state, draft/polish, commit, push, commit shortcut and guarded one-step workflow.
- [ ] Verify: inspect actual index, commit, remote and review payloads. Confirm default working mode and next-file anchor after staging or marking viewed. Submit pending comments with the matching review.
- [ ] Hunt: change branch, HEAD, index or push destination after drafting. Try overlapping edits, ambiguous remotes, partial patches, stale PR lines, failed hooks and rejected pushes.
- [ ] Retest: confirm safe stops, preserved message, working recovery links and no unintended staging, commit or push.

**10c — Whole workflows**

- [ ] Implement: finish cross-panel routing and state synchronization for 04–09. Add repeatable tests for ticket → session → commit → PR, review → Changes → comment → approval and failure → Inbox → recovery.
- [ ] Verify: run all three in isolated Desktop. Compare visible counts, pending actions, selected file, revision and final Git/server state at every boundary.
- [ ] Hunt: interrupt each journey with a window switch, stale response, session close, restart or network failure. Reopen from another entry point.
- [ ] Retest: replay from cold start and restored state. Confirm no lost draft, duplicate operation, wrong repository or stale selection.

- [ ] **10 Done** — integrated review and local Git journeys pass with the reused Changes renderer.

## 11 · Settings, restoration and release

**11a — Settings and durable data**

- [ ] Implement: reconcile every entry in the frozen `src/gui/settings/settings-entries.ts` and `src/gui/stores.ts`. Complete settings search, appearance, shortcuts, aliases, prompts, maintenance, integrations, changelog and redacted diagnostics. Preserve open-panel state and safe session retention.
- [ ] Verify: upgrade a seeded 2.5 profile copy, restart twice and compare stored values. Exercise more than 45 tabs with pins, unknown drafts, active, running and waiting sessions. Only unload when text is known cleared or sent. Never save composer text.
- [ ] Hunt: use corrupt/old data, missing fields, unavailable storage, concurrent windows and interrupted migration. Check diagnostics for paths, names, credentials and draft text.
- [ ] Retest: confirm idempotent migration, safe rollback from an untouched copy, no silent resets and exact panel/tab/view restoration.

**11b — Visual, accessibility and performance checks**

- [ ] Implement: add repeatable screenshot, keyboard, accessibility and timing checks for each native surface. Track cold startup, cached interactions, idle work, frame times, request queues and memory.
- [ ] Verify: compare against frozen screenshots and trial numbers at multiple widths, zooms, themes and RTL. Run the platform matrix below. Test hover peek, continuous resizing and real assistive technology interactively.
- [ ] Hunt: stress 5,000 sessions across 100 folders, rapid changes during typing, 8,000+ diff lines, slow RPCs, sustained scrolling, repeated renderer resets and long idle/active cycles. Inspect focus order, clipped targets, blocked input and leaks.
- [ ] Retest: rerun on comparable hardware and record p95 and median separately. Investigate regressions against existing budgets: grouping/search p95 under 30 ms, warm Sessions median under 50 ms and cached switch median under 100 ms.

**11c — Distribution and documentation**

- [ ] Implement: remove retired Solid host wiring once its replacement passes. Keep browser tests for Changes and equivalent native coverage for migrated journeys. Update package files, build/watch, deterministic artifacts, CI, package smoke tests and release checksums. Sync README, demos, `SLIDES`, changelog and generated site assets.
- [ ] Verify: test fresh local and packed installs, upgrade, disable, uninstall and rollback. Document Sidebar setup, recovery, known host limits and the frozen 2.5 channel. Verify every delivered GUI asset is present without a consumer build.
- [ ] Hunt: try missing browser assets, incompatible contract, blocked installation, stale manifests, duplicate installs and CI rebuilding a different bundle. Simulate a failed release check.
- [ ] Retest: run the complete suite on the exact local candidate. Review unresolved limitations and supported platforms. Keep the verified revision local until explicitly asked to publish.

- [ ] **11 Done** — record the verified revision, artifact checksums, support matrix and rollback reference. Migration complete.

## Checks and evidence

- Follow [AGENTS.md](AGENTS.md) for each code change: format changed files, `bun run typecheck`, `bun run lint`, `bun run test:parallel`, `bun run build`, and `bun run test:e2e` for GUI work. Keep generated output in sync. Update user-facing documentation alongside behavior changes. Review contract changes individually.
- Keep [existing tests](tests/README.md), `bun run bench`, package smoke tests and the frame suite useful throughout. Use synthetic data and disposable repos. Check actual Git/RPC effects alongside screenshots. Record server and Desktop versions separately.
- Run fixture and live Desktop checks in isolated directories. Capture PNG and tree JSON, replay timed input and assert Loom-specific output. Keep raw captures temporary. Store repeatable tests and sanitized evidence references here. Never use a real account for writes without explicit authorization.

### Release matrix

Record results per environment. A package test covers packaging only. Distinguish simulated services from authenticated checks. Any unsupported or unavailable environment needs an explicit scope decision before release.

- [ ] macOS Desktop 2.6.4 / contract 1.22: isolated fixture, live server, installed package, manual keyboard, assistive technology, Markdown, editor and layout behavior.
- [ ] Windows Desktop: package, paths, Ctrl/Alt and alternate-menu modifiers, focus, fit, scaling, browser and Git workflows.
- [ ] Linux Desktop: package, paths, Ctrl/Alt, focus, fit, scaling, browser and Git workflows.
- [ ] Services: simulated MCP and `gh`, disconnected/offline cases, then separately authorized GitHub and Linear OAuth checks in a test environment.

### Defects

| ID  | Feature  | Reproduction and expected result                                                                                                                                    | Status / regression evidence                                                                                                                                                |
| --- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| L01 | 02a, 08a | Start Sprint before MCP registers tools. A cached miss can last ten seconds. Recover automatically after registration.                                              | Closed for simulated MCP and `gh` on both released hosts. See 02a and 08a evidence.                                                                                         |
| L04 | 02a, 08a | High: sign-out and credential replacement outside Loom left cached tickets visible, even with a disabled server.                                                    | Check the active connection before cache hits, reject late responses and recheck on window focus. Regression failed before the fix in `sign-in.test.ts`.                    |
| L05 | 02a, 08a | Medium: an in-flight status reply could complete a cancelled sign-in.                                                                                               | Recheck attempt ownership after the reply. Replayed cancellation, Escape and switching accounts on both hosts with simulated responses.                                     |
| L03 | 02a, 08a | High: signing in during a team lookup reused the old refresh. The new account made no viewer request.                                                               | Replaced cache ownership and guarded asynchronous writes. Account race in `sprint-tickets.test.ts` passed after failing before the fix.                                     |
| S01 | 03c, 11b | Tab or screen-reader navigation can find clipped native controls. Prevent hidden actions and provide accessible restore.                                            | Reproduced Tab to invisible `nav-new` on 2.6.0. Read-only guards were skipped. Focusable guards now redirect both ways; accessibility targets remain.                       |
| S02 | 03c      | Fit can suppress another plugin's footer. Preserve an explicit coexistence and restore path.                                                                        | Second plugin's 28-point footer clipped in fit, visible again after keyboard restore. Keep coexistence as default.                                                          |
| L02 | 02a      | Blocking: the released server rejected a missing optional `message` sent as `undefined` on a discovery miss.                                                        | Omit the field. Real HTTP 500 before fix; `tests/desktop/run.py --live-only` passed after.                                                                                  |
| S03 | 03a      | Blocking: `ui.row` rejected `onContextMenu`; project and worktree endpoints returned arrays directly.                                                               | Changed rows to frames and decoded arrays. Both fixture and live checks passed.                                                                                             |
| S04 | 04a–b    | High: secondary menus without an anchor or pointer throw on Desktop even when SDK checks pass.                                                                      | Supplied coordinates or the sidebar button. Replayed `--actions` through move and undo with server assertions.                                                              |
| S05 | 03b, 04a | Retired: earlier package-tier command restrictions required a temporary native reveal.                                                                              | Desktop 2.6.4 allows all four menu commands directly. Keep the installed-package assertions.                                                                                |
| S06 | 04a      | The custom model dialog measured a virtual list at zero height. `model.choose` is a binding.                                                                        | Removed the custom dialog. Use Desktop’s `model` command after verifying the active draft.                                                                                  |
| S07 | 04a, 05a | Medium: a frame did not receive shortcuts while its search field had focus. Modified clicks also failed to override an alias.                                       | Route keys through the editor. **Choose alias**, Shift+Enter and a folder menu override remembered choices. Tab and Shift+Tab verified on both hosts.                       |
| S08 | 04b      | High: drag on a clickable row failed, and wrapping its entire label swallowed clicks.                                                                               | Use the folder icon as the handle. Replayed clicks, drag onto a collapsed group and removal on both hosts.                                                                  |
| S09 | 04b      | High: deferred virtual rows reject `ui.image` and prebuilt nodes. Desktop limits plugins to 64 icons.                                                               | Generated 27 clipped SVG sheets for the 241 existing drawings. Inspected the native grid and saved icon.                                                                    |
| S10 | 04b      | Medium: group options lacked a usable menu anchor, and `Dialog.Close()` skipped `onDismiss`, losing the popup.                                                      | Anchor to the button and restore **All** explicitly on save/cancel. Tested edit, ungroup and popup save on both hosts.                                                      |
| S11 | 03b, 04b | High: Desktop takes ⌘⇧F first. A hidden editor can report focus. The search menu opened Home.                                                                       | Bind **Search sidebar** to ⌘⌥S. Confirm a slot render across two ticks; use `sessions` or **All** when hidden. Both package tiers passed.                                   |
| S12 | 04a      | High: a second window could queue a conflicting move during the same step.                                                                                          | Recheck the session inbox and source after confirmation and worktree creation. Both hosts refused an existing move. The host has no atomic conditional move across clients. |
| S13 | 03a      | High: manual refresh left removed Git worktrees visible and missed new checkouts.                                                                                   | Request discovery before reading Desktop's saved inventory. Replaced an unoccupied worktree externally and retested on both hosts.                                          |
| S14 | 03a      | Medium: the first session page could hide a rename received while loading.                                                                                          | Keep affected IDs through the load and recheck listed roots only. Reproduced and retested with a deferred page in `native-data.test.js`.                                    |
| S15 | 04c      | High: treating `executed: false` as failure hid successful local writes.                                                                                            | Exclude provider-executed edits. Read line numbers from per-file patch metadata. Verified two live writes and two edits on line 1.                                          |
| S16 | 03b–c    | High: shrink to 345 points, Tab to native search and enlarge. Enter activated the now hidden action.                                                                | Refit redirects to **Worktree options** unless the composer, search, dialog or side panel has focus. Enter opens the menu. Desktop has no focused-key getter.               |
| S17 | 03c      | High: with a missing main focus target, the next Tab reached the displaced **New session** button.                                                                  | Keep the guard until the focus change commits. Verified a missing target redirects to **Worktree options** and another Tab stays visible.                                   |
| S18 | 03b, 05a | High: registering `titlebar.end` added a 36-point band and exposed 38 points of the displaced list.                                                                 | Use `AddTitlebarItem` without `alwaysInTitlebar`, hide in wide fit and keep **Loom: Sessions** in the menu. Reran layout and stress checks.                                 |
| S19 | 05a      | Medium: repeating the Sessions shortcut reset the open picker. **All** trimmed the trailing space for a whole-word search.                                          | Toggle the dialog closed and preserve trailing spaces for the index and for the History shortcut. Verified with `moonsto` and `moonsto `.                                   |
| S20 | 05b      | High: a worktree could return `rpc.unavailable` on the first preview. A long reply placed the match below the screen.                                               | Read by message ID at the search location. Keep the excerpt visible on failure and show the matching passage first for long replies.                                        |
| S21 | 05c      | Medium: clicking **Snooze** supplied no coordinates. A late failed PR appeared above the default selection.                                                         | Anchor to the row button. Follow the first priority until the user moves the selection. Verified mouse, keyboard and delayed lists.                                         |
| S22 | 05c      | High: finishing checks on a blocked PR could remove the notice while keeping its snooze for the next run.                                                           | Clear check snoozes on confirmed check completion even with Inbox closed. Verified pending → success → pending across launches.                                             |
| S23 | 06a      | High: immediately testing `Dialog.AnyOpen()` after `Dialog.Close()` silently dropped a palette branch switch. `push` also matched a New session row via “unpushed”. | Allow the requested transition, check ownership again after the read and omit count text from new-session matching. Verified branch selection and filtered commands.        |
| S24 | 06a      | Medium: the path appeared in the editor dialog without an `openInButton` in a live local harness.                                                                   | Use the host's list of apps and a selection dialog. Verified Finder and Copy path on macOS without launching an application.                                                |
| S25 | 07a      | High: on restart Desktop restored the PR tab without firing `onFocus`, leaving an empty dashboard and ignoring expansion.                                           | Activate on first visible render too. The installed restart now shows the linked PR in the expanded panel.                                                                  |
| S26 | 01b, 07b | High: an early ordinary launch made no observed GUI package request.                                                                                                | Could not reproduce with the committed harness. Package-only cold and warm launches and restoring a session with a PR panel passed. Recheck before release.                 |
| S27 | 07b      | High: waiting for a page reply before mounting `ui.embed` always timed out. Desktop drains only mounted surfaces.                                                   | Mount while binding, conceal old content and reveal only after the new scope is acknowledged. Verified an ordinary linked launch and a full Unicode round trip.             |
| S28 | 07b      | High: the real diff had DOM rows and a scroll offset but rendered at zero width in a flex container. Keyboard input worked, wheel input missed.                     | Use a block parent. Verified the viewport dimensions, legible screenshot, wheel movement and ArrowDown in Desktop.                                                          |
| S29 | 07b      | High: a late receipt could destroy the page while switching to another panel.                                                                                       | Retain the binding for listed tabs and pause retries. Five round trips including a 12 s absence kept the same renderer and scroll offset.                                   |
| S30 | 07b      | High: reloading the blank document between host snapshots left an empty panel with no recovery.                                                                     | Watch document lifetime and check the marker while visible. **Retry** restored real diffs after a page reload and after terminating the isolated renderer process.          |
| S31 | 10a      | Medium: the branch button wrapped and code appeared monochrome. Clicking **Commits** closed the submenu opened by pointer entry.                                    | Align the branch in one row, allow the bundled WebAssembly highlighter and map syntax colours. Pointer clicks keep the submenu open.                                        |
| S32 | 08b      | High: the combined list lacked merge states for PRs without a local branch.                                                                                         | Read both lightweight lists, then batch checks and review decisions by node ID with merge state for **Mine**. Ignore earlier connections and changed teams.                 |
| S33 | 08b      | Medium: late results pushed **Needs you** offscreen on restart. `ScrollSet` alone did not move the virtual list.                                                    | Give initial partial results a separate list key. Restore by visible PR with an approximate fallback for old offsets; exact pixels can differ.                              |
| S34 | 08c      | Medium: immediate clipboard denial left the review picker blank before the dialog became visible.                                                                   | Start search independently. Simulated denial returned #17; a valid link selected another repository’s #17.                                                                  |
| P01 | 08a      | Duplicate control IDs in the panel and popup targeted the wrong Sprint switch in the harness.                                                                       | Scoped keys to each surface. `--cold both` now finds both PR cards and one call per Linear tool.                                                                            |

Add a row per finding with feature ID, reproduction, expected/actual result, severity, fix reference and regression result. Distinguish host limits from Loom defects. Record accepted limitations and who approved the scope change.

### Work log

Append one row per feature pass. Link test files or a reproducible case and include what happened. Keep failures visible until retested.

**Historical evidence:** “both hosts” below refers to earlier 2.6.0 and 2.6.4 runs. Early app labels before version logging were provisional. The current harness checks the macOS bundle version when available and requires the 2.6.4 CLI for every live journey. Only 2.6.4 counts toward release verification.

| Date / revision      | Feature / pass   | Host, fixture and checks                                                                       | Result, defects and next action                                                                                                                                                                                                                                                                                                  |
| -------------------- | ---------------- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Planning / `13ba90d` | Feasibility only | See trial notes above                                                                          | Production work starts at 01a.                                                                                                                                                                                                                                                                                                   |
| 2026-12-18           | 01a              | `bun run bench` with local Chrome, unchanged Solid reference                                   | 5,000 sessions: search p95 0.53 ms, popup median 2.50 ms, switch median 1.00 ms.                                                                                                                                                                                                                                                 |
| 2026-12-18           | 02a              | `bun test tests/integration/linear`                                                            | 95 passed. Startup test failed before fix; first poll after registration succeeded at simulated +1 s. Three tool lists across empty, partial (eight callers) and ready states; one helper session.                                                                                                                               |
| 2026-12-18           | 01a/b            | Local package and [Desktop harness](tests/desktop/run.py), macOS 2.6.0                         | All 75 legacy store keys accounted for. Manifest and strict SDK checks pass. Compare temporary `sessions/shot.png` and `tree.json` to `split/` and `native/`. Legacy browser suite: 32 passed.                                                                                                                                   |
| 2026-12-18           | 02a              | Isolated 2.6.0 server, delayed [MCP and gh fixtures](tests/desktop/services.py)                | Found L02. After fix, first read returned `unavailable` with `refreshing`; four registered tools resolved PR 17 in 0.96 s after release.                                                                                                                                                                                         |
| 2026-12-18           | 03a–c            | `tests/desktop/run.py` with bundled CLI                                                        | Both fits, four menu destinations, restore, right dock, narrow picker and keyboard search passed. Ten sessions listed across four folders; switched one, opened a draft on its branch, and saw an inactive worktree update after another client's stage.                                                                         |
| 2026-12-18           | 02a, 08a         | `bun test tests/integration/linear`, Desktop 2.6.0 `--cold popup`, `panel`, `closed`, `reopen` | 96 tests passed. Linked PR 17 appeared within 4.18 s in Sessions and 4.21 s in the panel after registration, once per tool. Closing stopped calls; reopening recovered within 5.52 s. Hiding the only team removed its ticket. Simulated MCP and `gh` only.                                                                      |
| 2026-12-18           | 03a–c, 04a–b     | Desktop 2.6.0 `--stress`, `--live-only`                                                        | Found an older result among 114 live sessions. Disabled plugin, 767/768 sidebar, 899/900/930 dock, 370-point height, virtual scrolling and last injected title search across 2,020 sessions passed. Test the two focus guards and additional footer separately.                                                                  |
| 2026-12-18           | 03a, 04, 08a     | `bun test tests/unit/native-*.test.js`                                                         | Replaced stale snapshots, interrupted pagination with a move, renamed and archived a session. Tested duplicate names, pins, limits, detached HEAD, group search and keyboard order. Shared Sprint poll, disposal and team/account races passed.                                                                                  |
| 2026-12-18           | 05a–c            | Desktop 2.6.0 fixture and `--actions`                                                          | Checked all five tabs, hidden active tab fallback, Inbox shortcut, narrow folder chooser and indexed title search using a disposable server. Inbox currently covers sessions only. Message preview, references and full keyboard parity remain open.                                                                             |
| 2026-12-18           | 08a–b            | Desktop 2.6.0 `--cold both`, `disabled`, `missing`, `github`                                   | Both Sprint lists loaded within 4.01 s after release. Disabled and absent MCP made no calls. Simulated GitHub failure surfaced a message. PR cards open GitHub; native detail is pending.                                                                                                                                        |
| 2026-12-18           | 03a–b            | Desktop 2.6.0 `--navigate`, `--live-only`                                                      | Checked all ten session IDs, titles, destinations, branches and counts across four folders. Folder and branch queries returned only their sessions. A second client's stage changed an inactive count to two. The draft opened on its intended branch.                                                                           |
| 2026-12-18           | 03b–c            | Desktop 2.6.0 fixture and `--stress`                                                           | First and last displayed rows fit. Tab reached the session header and draft prompt. Reverse Tab reached Worktree options and Enter opened it, including with another footer. 2,020 sessions: scroll frame CPU p95 3.02 ms, search 6.80 ms.                                                                                       |
| 2026-12-18           | 04a, 05b         | Desktop `--actions`                                                                            | Indexed title, rename, move between worktrees, fork, archive and undo passed. Original edits stayed in place. Running-session moves remain pending.                                                                                                                                                                              |
| 2026-12-18           | 02a, 08a         | Desktop 2.6.0 cold reruns                                                                      | Popup and panel recovered within 4.43 and 3.96 seconds. Team hiding passed. Under load registration initially beat dismissal. Delaying release until after Escape and separately testing late replies verified no further polls.                                                                                                 |
| 2026-12-18           | 03–05, 08        | Build, typecheck, lint, package, parallel tests, Solid Playwright                              | All 32 Solid journeys passed. One branch-order failure under heavy load passed alone and in two three-worker runs. No Git behavior changed.                                                                                                                                                                                      |
| 2026-12-18           | 03a, 02a         | Pinned 2.6.0 `--navigate`                                                                      | Rechecked all ten sessions, folder and branch search, external staging, draft and pagination. Linear RPC recovered in 0.93 s after releasing registration.                                                                                                                                                                       |
| 2026-12-18           | 04a, 05a         | 2.6.0 and 2.6.4 `--aliases`, unit tests                                                        | Saved a model, applied a different model and effort from both entry points, remembered one location, overrode by button and keyboard, cycled past hidden tabs. Unit tests reject stale draft changes.                                                                                                                            |
| 2026-12-18           | 01b, 03, 04a     | 2.6.4 `--installed`                                                                            | Package trust, restart, four menu destinations, legacy-shaped pins, marks, filters, collapse, unavailable provider, cancellation, picker, partial stores and restart after restore passed. `--harness-writes` persists when rooted. Seed through Desktop; direct test database edits missed the startup cache.                   |
| 2026-12-18           | 01b, 03, 04a     | 2.6.0 `--installed`, `--actions`                                                               | Repeated the installed journey with the baseline menu alternatives. Verified Enter on Automations and the model chosen from Loom’s fallback. Partial stores, cancellation and restore persisted. Rename, move, fork, archive and undo passed.                                                                                    |
| 2026-12-18           | 03b–c            | 2.6.0 fixture, `--stress`                                                                      | Both fits, dock, narrow session switch, forward and reverse keyboard traversal and second footer passed. Reverse Tab visits a visible review toggle on this version. 2,020 sessions under concurrent tests: p95 scrolling 6.34 ms, search 8.15 ms.                                                                               |
| 2026-12-18           | 04b              | 2.6.0 and 2.6.4 `--groups`                                                                     | Folder name click, drag, icon and colour search, reopening the editor, ungroup, collapsed target, member removal, popup save, Shift+Enter, Up and recent menu passed. Checked the site demo adds a second group.                                                                                                                 |
| 2026-12-18           | 04b, 08b         | Both hosts `--groups --cli`, `--installed`                                                     | Two repositories on the same branch: dismiss, create with inferred name, and #17 search limited to the linked checkout passed. Seeded group kept its hidden member, pruned the deleted one and restored its name on disk.                                                                                                        |
| 2026-12-18           | 03–04            | [Native tests](tests/unit/native-data.test.js), 2.6.0 `--stress`                               | Exercised 100 distinct queries, timed clearing and cancellation, stale branch responses, batching, logout and disposal. Replayed the 2,020-session and keyboard fixtures. Still need live reorder, IME and timer tests in Desktop.                                                                                               |
| 2026-12-18           | 02a, 08a         | `--cold panel`, `--cold both`, `--linear` on 2.6.0 and 2.6.4                                   | Without clicking Sprint, the panel recovered within 4.02/3.95 seconds of registration. Both lists recovered within 4.17/3.91 seconds with one call per Linear tool. Warm team hiding passed. Inspected both lists, rejected codes and changed account/team controls.                                                             |
| 2026-12-18           | 02a, 08a         | `--live-only`, `--cold` and [account tests](tests/integration/linear/sign-in.test.ts)          | 2.6.0 RPC recovered in 1.08 s, popup within 3.96 s. Closed and disabled made no calls. 2.6.4 reopened within 5.01 s, missing MCP stayed idle, GitHub failure showed an error. Denial and reconnect reused one helper. Account swaps, cancellation and sign-out simulated.                                                        |
| 2026-12-18           | 03a, 04b         | 2.6.0 and 2.6.4 `--sidebar --cli`                                                              | Cold and stale snapshots converged. Nested repositories named checkout, a detached HEAD and a non-Git folder all routed correctly. Selection followed the highlighted ID as a new result arrived. A refresh picked up an external Git worktree replacement.                                                                      |
| 2026-12-18           | 03b–c, 04b       | Both hosts `--sidebar`, `--stress`, `--installed`                                              | ⌘⌥S selected a visible query or opened session search; ⌘⇧F stayed native. Tried collapsed, reopened, top, right, narrow and short windows. Both wrong fits recovered with ⌘⌥L. At 640 and 1,000 logical points tall the first displaced action began one point below the window. Both large fixtures passed.                     |
| 2026-12-18           | 04a              | Both hosts `--moves --cli`                                                                     | Held a real step on a loopback model, submitted two moves across Desktop launches and verified one delivery after the reply. Edits stayed at source. Changed source during confirmation, deleted destination and moved to a newly created worktree. See S12 for the remaining cross-client race.                                 |
| 2026-12-18           | 04a–b            | Both hosts `--actions --cli`, `--sidebar`                                                      | At 680 points, opened **Session actions** by button and Shift+Enter, cancelled a move and marked a search result unread. Checked archive navigation, last-session draft location and undo. Delayed search clearing respected new input and focus. IME, continuous resizing and screen readers remain open.                       |
| 2026-12-18           | 04b              | Both hosts `--sidebar` and `--installed`                                                       | Checked newest group first, member order by name and recency in both views and Shift+Enter on the first match. Switched sessions via the popup before a delayed clear. Both hosts restored native navigation after a restart. Duplicate branches covered; real IME input remains for release testing.                            |
| 2026-12-18           | 01b, 02a, 03–04  | Desktop and CLI 2.6.4 `--installed`, `--navigate`, `--sidebar`                                 | Verified trust, restart, all four native menu actions, Desktop picker, persisted settings, restoration and native search. Opened ten sessions, detected external staging, checked pagination and measured Linear recovery in 0.94 s after registration.                                                                          |
| 2026-12-18           | 03b–c, 04a       | Desktop 2.6.4, contract 1.22, `--stress`, `--aliases`                                          | Forward and reverse traversal, second footer, draft focus, alias overrides and hidden-tab cycling passed. With 2,020 sessions, animating frame CPU p95 was 4.43 ms scrolling and 8.37 ms filtering; no over-budget frames after startup.                                                                                         |
| 2026-12-18           | 04c              | 2.6.4 `--activity --cli`, [activity tests](tests/unit/native-activity.test.js)                 | Two loopback sessions produced one warning and one Inbox row. Both patches and shared line 1 appeared. Moving one editor cleared the warning and preserved the original file. A queued follow-up completed with the preview open and its timer cleared. Simulated handoff, expiry and disposal passed.                           |
| 2026-12-18           | 04c, 05a         | Desktop 2.6.4 `--activity`, `--groups`, `--aliases` and live fixtures                          | **Open request** reached a running child. **Allow once** completed the edit and cleared the server request. Verified hover, pinned preview, idle times, collapsed group, PR menu, ⌘5 and ⌘W. Typecheck, lint, package smoke, build, all 11 parallel suites and 32 Solid browser tests passed.                                    |
| 2026-12-18           | 01b, 03c         | Desktop + CLI 2.6.4 `--live-only`, `--installed`                                               | Two Desktop processes shared a server, saw one Git update each and kept separate filters and routes. Search still worked after disconnect. In-process sharing is unverified. Installed trust, restart, commands and restore passed.                                                                                              |
| 2026-12-18           | 03b–c            | 2.6.4 `--stress`, `--sidebar`, [geometry](tests/desktop/geometry.py)                           | First frame, RTL, 136–405 point width drag, continuous resize, zoom, wrong fit and search recovery passed. Used the built-in peek scene to search, open a result and dock. Reproduced S16 and S17 before fixing both. Desktop still exposes displaced buttons in the accessibility tree.                                         |
| 2026-12-18           | 03b              | 2.6.4 `--stress`, [row selector](tests/unit/native-sidebar.test.js)                            | Reused the last result per surface and the activity strip counts across redraws. The 2,020-session fixture kept the same first visible session and offset. Animating frame CPU p95 during scroll and resize fell from 14.74 to 9.60 ms in paired runs. Scroll alone: 3.03 ms; search: 5.98 ms.                                   |
| 2026-12-18           | 01b, 03c         | 2.6.4 `--stress`, [lifecycle](tests/desktop/lifecycle.py)                                      | Missing manifest, legacy bundle and missing height left native search usable. Disabled Loom with search focused, used native search, re-enabled and reloaded twice. Verified both reloads and one set of controls. Draft Shift+Tab opened Sessions; Escape returned focus to the composer.                                       |
| 2026-12-18           | 01a              | Frozen `13ba90d`, Chromium, `bun run bench`, `bun test tests/contract`                         | Matched all 75 store names, 11 contract tests and six snapshots. Search p95 0.52 ms, popup median 2.80 ms, cached switch median 1.00 ms. Checked both theme palettes at 321 px with an empty folder and a long title; Escape cleared the combined PR filter before dismissing Sessions.                                          |
| 2026-12-18           | 01a              | Frozen [smoke journeys](tests/e2e/README.md), 1500 × 900                                       | Captured 746 px Sessions, typed PR filters, Inbox after a failed commit draft, and PR and Changes panels at 411 px. Vite logged ResizeObserver warnings in the narrow layout. Check resizing again in **10a**.                                                                                                                   |
| 2026-12-18           | 01b              | Clean `e0a7da1`, macOS Desktop and CLI 2.6.4                                                   | Offline frozen install, build and package smoke left Git clean. Repeated `--stress`, `--installed` and `--live-only`. Disable restored native search, reload worked twice, both processes saw Git changes and disconnected search passed. Linear recovered in 0.99 s.                                                            |
| 2026-12-18           | 05a              | Desktop 2.6.4 [palette](tests/desktop/palette.py), `--actions --cli`                           | Opened at 680 points, filtered by repo and title, cleared and dismissed, replaced a query with `> history`, ran `> inbox` and checked no-match Enter. Verified session menus, move cancellation and unread marks. Unit checks cover scoped drafts, pins, PR filters and deduplication.                                           |
| 2026-12-18           | 05a              | Desktop 2.6.4 default fixture and `--aliases`                                                  | Remapped Sessions in Settings and tested old and new chords. Kept composer drafts on Escape and Mod+W. Verified rapid cycling, tab visibility, hint dismissal, focus return, menu and native dialog ownership and Alt+Enter in both search surfaces.                                                                             |
| 2026-12-18           | 05a–b            | Desktop + CLI 2.6.4 `--search`, [live tests](tests/desktop/search.py)                          | Combined PR number, reviewer, branch, readiness and repo. Checked failed checks, hidden teams, folder menus, two Git projects, scope reset, delayed replies, prompt, reply and summary indexing, tool exclusion, archive/restore and exact message reference insertion in a nonempty draft.                                      |
| 2026-12-18           | 05b              | Desktop + CLI 2.6.4 `--search`, [index tests](tests/integration/session-search/search.test.ts) | Verified worktree previews, a 10,808-character reply with a late Unicode match, expansion, copied fork text, missing index simulation and correct selection after a late response. Integration tests kept a single reference for repeated text in an archived fork and ignored a deleted match.                                  |
| 2026-12-18           | 05c              | Desktop + CLI 2.6.4 [Inbox](tests/desktop/inbox.py), `--activity`                              | Cycled attention, opened a live child permission and compared overlapping edits. Checked badge scope, keyboard and mouse snooze, restore, sidebar marks, unpushed commits and simulated GitHub checks across restarts. Unit tests cover midnight on a 25-hour day.                                                               |
| 2026-12-18           | 05c              | `--inbox`, [checkpoint tests](tests/unit/native-checkpoints.test.js)                           | Restarted after manual save, expanded a committed patch with an unrelated untracked file, switched sessions for an automatic checkpoint, amended a commit, simulated a missing revision, resumed another worktree and opened a PR comparison. Checked 100-entry retention and time-bounded agent activity in unit tests.         |
| 2026-12-18           | 05c, 06a         | Desktop + CLI 2.6.4 [Git actions](tests/desktop/git_actions.py)                                | A file-only remote and second clone exercised cancellation, a streaming hook, push, pull, switch, merge and rebase. Compared Git refs and files. A blocked pull preserved edits. Reopened its output and stash retry from Inbox. Opened watcher diagnostics and the editor chooser.                                              |
| 2026-12-18           | 06a              | Desktop + CLI 2.6.4 `--git`, `--moves`, `--search`                                             | Created a detached checkout at the selected commit, attached a branch, deleted the linked checkout, checked session archiving and retained branch. Dirty removal stopped at a second confirmation. Reran queued moves and search. Unit tests cover focus, disabled fetch, hidden paths, priority and nested worktrees.           |
| 2026-12-18           | 06a–b            | Desktop + CLI 2.6.4 `--installed`, `--git`, [recovery](tests/desktop/recovery.py)              | Trusted both capabilities. Repeated Enter during push, retried a blocked pull with a stash and verified a reapply conflict, preserved backup and updated HEAD. A locked index and a simulated branch change prevented discards.                                                                                                  |
| 2026-12-18           | 06b              | `--recovery`, [activity tests](tests/integration/working-copy/activity.test.ts)                | Checked staged, unstaged and untracked bytes in place and in a detached recovery worktree. Searched reflog, opened a removed backup’s row, muted and unmuted maintenance and inspected unsent cleanup and recovery drafts. Verified failure metadata excludes raw Git output. Integration tests cover temporary storage failure. |
| 2026-12-18           | 07a              | Desktop + CLI 2.6.4 [panels](tests/desktop/panels.py), `--cold panel`                          | Tested fullscreen restart, Escape, keyboard toggling, search persistence and isolation, reopening, resizing with a draft and cold Sprint. A disposable second tab exercised changing routes and closing the expanded tab.                                                                                                        |
| 2026-12-18           | 07b              | macOS Desktop 2.6.4 ordinary window, isolated `serve --service --port 0`                       | Linked a trusted GUI copy into the isolated user plugin directory. Verified one incremented value returned from Chromium via the test session title. Package-only and linked installs need separate coverage.                                                                                                                    |
| 2026-12-18           | 07b              | `bun test tests/unit/changes-{channel.test.ts,embed.test.js,reads.test.js}`                    | Lost and repeated packets, malformed frames, missing receipts, delayed reads, queue saturation, wrong sessions and folders, unlisted paths, navigation, cancellation and disposal. No mutating RPC is available through this adapter.                                                                                            |
| 2026-12-18           | 07a–b            | Desktop 2.6.4 [embed journey](tests/desktop/embed.py), linked GUI and warm engine              | One page returned over 4 MB of Unicode patches for 13 files, mounted Solid Changes with fixture controls, treated markup as text and restored a 240 px offset after expansion. At 32 and 45 s the two renderer processes reported 85/219 and 68/147 MiB RSS. Scripted input verified scrolling and ArrowDown.                    |
| 2026-12-18           | 04c, 07a, 10a    | Desktop 2.6.4 `--activity`, `--panels`, `--inbox`, `--installed`                               | The activity journey routed to the second editor. A repeat with live Chromium showed the actual second edit in the dark theme. Rechecked PR restoration, panel ownership, checkpoint comparisons, plugin permissions and host navigation.                                                                                        |
| 2026-12-18           | 07b              | `--embed` with production controls; separate renderer interruption                             | Verified five cycles and 240 px scroll restoration. Renderer RSS at 32/45 s was 67/190 and 67/148 MiB. After stopping the isolated 153 MiB renderer, pressing **Retry** restored the patch. Longer memory testing remains.                                                                                                       |
| 2026-12-18           | 06a, 07a–b, 10a  | Desktop 2.6.4 `--changes`, unmodified installed viewer                                         | Tested mixed edits, full width, split, staged-only, an individual branch commit and returning to the working copy. Checked the saved SHA and scroll entry, inspected light-theme diffs and switched to another worktree. Git status stayed unchanged.                                                                            |
| 2026-12-18           | 08b, 09a         | Desktop 2.6.4 `--dashboard`, `--cold both`, `--inbox`                                          | Mixed four sources, verified one card per PR, priority groups, narrow back, full width, Shift+Right, collapse, oldest order and scroll after restart. Marked a comment read, reopened in its own tab and pasted another repo’s #17. Branch, HEAD and status stayed unchanged.                                                    |
| 2026-12-18           | 08b              | Native unit tests and interactive site                                                         | Covered stale results, rate limits, missing CLI, sign-out, edited comments and ticket removal. Checked demo collapse, combined sources and **Open in tab** in Chromium.                                                                                                                                                          |
| 2026-12-18           | 08b              | Desktop 2.6.4 installed `--dashboard` repeat, `--panels`                                       | Shared one read on preview → tab. Over 34 seconds only the visible detail refreshed; the hidden queue made no list requests. Retried a rate limit, switched back via the sidebar, and restored separate searches in two sessions. All GitHub and Linear data were simulated.                                                     |
| 2026-12-18           | 08c              | Desktop 2.6.4 `--review`, native review and offer tests                                        | Verified dirty cancellation, **No checkout**, new fork worktree, reuse, agent pill and remote-only tabs. Unit tests covered changed HEAD, missing folder, duplicate submit, cancelled lookup, Off, dismissal, restart and late offers.                                                                                           |
| 2026-12-18           | 07a, 10a         | Desktop 2.6.4 `--changes`, production GUI with simulated GitHub                                | The preview file count opened #17’s highlighted `review.ts` patch with one file-list call. Returned to mixed local changes with unchanged Git status. Tests rejected cross-PR reads, local reads from PR tabs, writes and unrelated scroll anchors.                                                                              |
| 2026-12-18           | 08c              | [Fork push](tests/integration/repository/git-push.test.ts), native checkout tests              | Pushed a review fix from `contributor/test` to `fork/test` on a disposable bare remote. Denied the next push and verified both remotes kept their refs. A changed checkout SHA or branch blocked navigation and released both folder reservations.                                                                               |
| 2026-12-18           | 08c              | Desktop 2.6.4 `--review` repeat                                                                | Opened from the folder menu, shortcut and reader. Cancelled all three Git choices. Confirmed clean and dirty checkouts, verified untracked bytes in the stash and inspected the new session’s PR and diff tabs. The macOS service entry remains unchecked.                                                                       |
| 2026-12-18           | 09a              | Desktop 2.6.4 `--dashboard` with simulated GitHub                                              | Retried an older page after a rate limit. Marked an older comment read and verified its stamp after restart, reloading and refreshing. Inspected reply order, resolved filtering, collapse and restored **Threads** with two repositories’ #17 open.                                                                             |
| 2026-12-18           | 09a              | [Reader tests](tests/unit/native-reading.test.js), Chromium site demo                          | Checked duplicate requests, overlapping pages, late replies, changed cursors, sign-out, pending reviews and author defaults. Verified that both demo instances insert the earlier question once.                                                                                                                                 |
| 2026-12-18           | 09a              | Desktop 2.6.4 review preview and [reviewer tests](tests/unit/native-reviewers.test.js)         | Verified a team code owner lock, review required warning, a dismissed approval, an approval requested again on behalf of a team, and a separate count for a guest with no write access.                                                                                                                                          |

## After migration

- [ ] Compare a native `ui.virtualList` file diff prototype with embedded Changes for rendering, selection, patch actions, restoration and memory. The trial parsed and scrolled 8,400 rows; full behavior remains unproven.
- [ ] Consider an upstream `sidebar.list` replacement slot with bounds, navigation mode, native fallback and preserved footers. Revisit host navigation ordering separately.
