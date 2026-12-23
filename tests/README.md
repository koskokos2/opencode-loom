# Tests

The suite checks the plugin through interfaces that don't change when source files are split or reorganised: the functions modules export, the RPC handlers the server registers, the contracts the app and users depend on, and what the desktop GUI shows. A refactor should pass the same tests, unchanged.

## Native macOS review areas

`gui/init.js` installs one plugin per window. Check each area in three passes: navigate with the keyboard and pointer, change the underlying data while the view is open, then leave and return or restart Desktop. Use the suites below with `desktop/run.py`.

| Area                | Entry points in `gui/`                                  | Regression checks                                                                                                                                     |
| ------------------- | ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sessions popup      | `picker.js`, `picker-prs.js`                            | Default fixture, `--search`, `--inbox`: switch tabs with queries, let results arrive, close and reopen.                                               |
| Sidebar             | `layout.js`, `tree.js`, `tree-scroll.js`, `activity.js` | `--sidebar`, `--activity`, `--groups`: reach both search boundaries, filter by activity, open a single session, change layouts.                       |
| Pull requests queue | `pr-dashboard.js`, `pr-data.js`                         | `--dashboard`, `--linear`: combine sources, refresh during a review, switch sessions, restore filters and scroll.                                     |
| PR reader           | `pr-reader.js`, `pr-reading.js`                         | `--reader`, `--comments`, `--dashboard`: jump between files, receive replies during edits, switch previews and restore each section.                  |
| Git changes         | `changes.js`, `changes-source.js`, `changes-embed.js`   | `--changes`, `--pr-diff`, `--pr-live`, `--embed`: change checkout, switch comparisons, lose a clone or renderer and recover without replaying writes. |

Run `--panels` across all three panels to check full width, session ownership and tab restoration. `prs.js` shares PR data between the popup and panels. `panels.js` routes PR diff instances to Git changes.

## Layout

Each native capture includes a PNG, Desktop’s element and accessibility trees and `metrics.json`. The harness checks accessible names on Loom buttons, inputs, switches and combo boxes, and keyboard instructions on the PR split pane. The report records first-frame time and frame CPU p50/p95 when Desktop supplies them. Forced idle frame times measure rendering cost, not background CPU usage.

Set `LOOM_TEST_DESKTOP_VERSION=2.6.6` to run the same checks against the matching Desktop and bundled CLI. The default fixture uses macOS `sips` to measure the **+** and **Archive** glyphs before and during hover in both themes. Inspect the `appearance-*` screenshots for alignment. The Inbox and activity fixtures replay explicit running events because 2.6.6 clears background runs when a scene settles.

- `desktop/all.py`: runs the Desktop suites side by side, up to 12 at a time, in about three minutes. Use `python3 tests/desktop/all.py "$app" "$opencode" "$cli"` for all of them, or add names such as `git review` for the areas you changed. Suites ending in `-offline` run without a server. Lower `--jobs` on a busy machine: some launches still replay in real time. `--embed`, `--panels`, `--cold` and the other cases it doesn’t list still run through `run.py`.
- `desktop/run.py`: native Desktop 2.6.7 checks (GUI contract 1.22). Run `python3 tests/desktop/run.py "$app" "$opencode" --cli "$cli"` with the native executable, matching OpenCode checkout and bundled CLI. The harness checks the macOS bundle version when present and the CLI version for every live run. It reads the GUI directory from the package export and uses isolated temporary profiles. Omit `--cli` for fixture-only checks. The live cases create local sessions and worktrees, change files and stage one in a disposable repo. Add `--keep-captures` to inspect PNGs alongside the tree assertions after a successful run.
- Live launches run through Desktop’s inspector (`desktop/drive.py`). Each step runs once its element exists and the window and the server’s child processes are quiet. The seconds in a script are the longest a step waits, with 10 more when its element is missing. In `launch(...)`, pass `until="text"` to end when that text appears. Pass `exact=True` to replay on the clock when a check depends on time passing: a poll, a delayed reply or proof that nothing happens. Fixture launches and drags always use the clock. Set `LOOM_TEST_CLOCK=1` to replay everything that way, or `LOOM_TEST_TIMES=1` to print how long each launch was given and took.
- The default fixture checks the narrow titlebar, combined search filters, clearing, dismissal and `>` command dispatch. Use `--stress` without `--cli` for 5,000 additional sessions across 100 folders, scroll position during resize, width drag, RTL, keyboard recovery, a second footer, missing manifests, disable and reload. Inspect `light-960`, `dark-960` and `dark-1280` for double-resolution sidebar captures. The `scroll-sidebar-peek` scene starts with the sidebar already raised. Test pointer entry and exit separately in an interactive window.
- Use `--settings` for the native prompt editor, diagnostics and release notes. A disposable copy intercepts editor launches and checks the folder and application ID for automatic, preferred, unavailable and disabled editor settings. `--installed --cli "$cli"` checks seeded preferences through restarts. `--retention --cli "$cli"` instruments a disposable copy to open 49 session tabs and verify the cleared tab closes while the pin and unsent draft survive.
- Use `--live-only --cli "$cli"` to check two concurrent Desktop processes against one disposable server. Each has an isolated profile. Verify independent filters and routes, shared Git updates, then search loaded sessions after the harness stops its server.
- Use `--search --cli "$cli"` for an isolated full-text index, two Git projects, simulated GitHub and Linear, and delayed search replies. It checks the selected project, previews, message references, archive state, typed filters and stale results. The default fixture remaps the Sessions shortcut in Desktop Settings and replays IME preedit, commit and cancellation events. Check an actual OS candidate window separately.
- Use `--inbox --cli "$cli"` for a disposable Desktop profile with saved snoozes, simulated PRs and local commits. It tests Git and PR notices, snoozes and opening items. The default fixture checks keyboard navigation and badge counts.
- Use `--git --cli "$cli"` for native folder actions, confirmations, streamed output, failures in Inbox and linked worktrees. The test creates an isolated bare remote and a second clone under the capture directory. Git allows only the file transport. The `external-push` case pushes from outside Loom and edits a file after the first poll. The next poll must clear the up arrow and show one local change without a focus switch. A missing remote and a lost reply after a successful push exercise distinct recovery paths.
- Use `--recovery --cli "$cli"` to compare the index and file bytes after both kinds of restore, search the reflog, remove a test backup, mute and unmute maintenance reminders and inspect unsent recovery drafts.
- Use `--panels --cli "$cli"` for installed **Pull requests** panel restoration, two sessions with different searches, the header button, shortcut, Escape, and resizing with an unsent draft. A fresh session restores five tabs including two repositories’ #17s. Check tab order, selected repository, **Threads** and composer text across restarts and a session close and reopen.
- Use `--panel-windows --cli "$cli"` to open different PR searches in two isolated Desktop processes connected to the same test server. Only one should expand.
- Use `--dashboard --cli "$cli"` to mix local, GitHub and Sprint PRs. Check priority groups, keyboard resizing, saved list position, hidden reads, same-number tabs across repositories and unchanged Git state. The reader checks retrying older comments, read marks after restart, section restoration, earlier replies, collapse and resolved threads.
- Use `--reader --cli "$cli"` to inspect alerts, suggestions and avatars, scroll long conversations, jump across files and compare visible IDs across restarts after inserting earlier comments. An isolated copy substitutes a local image for GitHub avatars and reports link destinations in a toast.
- Use `--comments --cli "$cli"` to check inline drafts, failed submissions, task edits, deletion, replies, thread state, changed suggestions and composer chips. All GitHub actions use the local `gh` fixture.
- Use `--decisions --cli "$cli"` to inspect simulated approvals, pending reviews, branch updates, check reruns and merges. The fixture logs GitHub arguments and distinguishes unconfirmed and confirmed merges.
- Use `--diff-review --cli "$cli"` for selection, intercepted copy, line comments, viewed marks, unsent agent drafts and switching between two repositories’ PRs and local Changes. The disposable copy replaces the clipboard destination with an alert. Use `--diff-write --cli "$cli"` for staging, a rejected commit hook, push retry and a dropped commit reply.
- `--diff-write` also intercepts model requests in a disposable plugin. It checks **Draft** in **Full width**, direct **Commit** and **Commit & Push** by button, shortcut and rocket against a local bare remote.
- Use `--images --cli "$cli"` for side-by-side, swipe and onion skin comparison. Inspect the red and blue tiles in the captures and the restored blend after restart.
- The default fixture also checks **Filter** against the frozen 2.5 geometry, live counts, inline age selection, keyboard controls, dismissal and **Reset**. `--groups` covers **Recent searches** on right-click.
- `--changes` checks the editor chooser for the checkout in **Full width** and a file in the side panel. `--pr-diff` checks it for a PR thread, then changes the disposable checkout’s remote and restores it to check that the file action follows the repository. Both stop before opening any app. The Chromium suite checks the folded toolbar action and live editor preference changes.
- The `--activity` fixture checks the hover delay, pointer transfer to the card, pinning and dismissal. It samples session titles 60 ms apart and checks both ends of the slide, the return trip, pinned rows, pointer exit, focus loss, session changes, reduced motion and a title that fits in **Sessions**.
- Use `--bulk-stage --cli "$cli"` for **Stage all** in the side panel and bulk unstaging in **Full width**. It checks the sidebar count and index against all 1,075 paths before and after staging and unstaging in a disposable checkout.
- Use `--review --cli "$cli"` for **Review PR**. On macOS the harness compiles the AppleScript without executing it and runs the workflow in Automator with clipboard and keystroke commands removed. Its output supplies the native picker’s test link. It never installs the service. A fake `gh` runs Git only in the isolated profile. Check cancellation, **No checkout**, fork branch creation and reuse, and the PR and Changes tab identities.
- On macOS `--embed --cli "$cli"` opens a separate Desktop window for 45 seconds. Allow space for Desktop to download its browser engine into the temporary profile. After offscreen package trust, an ordinary launch checks the Chromium handshake, a multi-file Unicode patch round trip, five expansion and tab-switch cycles, scroll restoration and a real read-only diff. The instrumented package reports through the disposable session’s title. Separate scripted captures use `OPENCODE_BROWSER_LIVE_TEST=1` for wheel and keyboard input and **Retry** after a reload.
- The reload check interrupts three successive renderers and chooses **Retry** each time. Set `LOOM_EMBED_SOAK=1` with `--embed` to run 40 cycles and sample Desktop and child process memory every 20 seconds for three minutes, including idle time after the last cycle.
- Use `--changes --cli "$cli"` for the unmodified package with the live browser enabled offscreen. It checks working-copy modes, **Last agent turn**, **Full width**, split view, restart and another worktree. These suites clone the browser engine of the installed Desktop when there is one. `--pr-diff` covers PR thread navigation and switching between GitHub and a local clone, and `--pr-live` pushes to a PR while its diff is open. Review captures alongside saved state: the native tree stops at the browser surface.
- Use `--aliases` for draft model and tab navigation tests. With `--cli`, use `--navigate` to visit all ten sessions, `--actions` for indexed history and session writes or `--cold CASE` for Sprint. Run `popup`, `panel`, `both`, `closed`, `reopen`, `disabled`, `missing` and `github` separately. Each creates its own simulated MCP server and GitHub CLI. Avoid simultaneous heavy builds during real-time tests: the registration clock starts before Desktop initializes the GPU.
- Use `--installed --cli "$cli"` to test package trust, all four built-in navigation commands, restart, Desktop’s model picker and persisted data. This mode enables `--harness-writes` against a fresh loopback server and isolated `RUNE_DIRS_ROOT`. A separate test plugin writes 2.5-shaped values through `Store` so Desktop’s startup cache stays consistent. Assertions read only the disposable database. Other modes use temporary in-memory stores.
- Use `--packed "$package" --cli "$cli"` with the trusted, extracted Loom package directory and its production `node_modules` (use `--install-strategy=nested` with npm). Desktop loads a disposable copy. Check deferred trust, duplicate registration, removal and restoring a backed-up profile through two restarts. The harness restarts the CLI after each config change and checks the number of server registrations.
- Run `--groups` without a CLI to exercise native drag, collapse, editing, popup return and search history. Add `--cli "$cli"` to test shared-branch suggestions and PR number search in two disposable repositories with a simulated GitHub CLI.
- Use `--sidebar` for shortcut focus, fallback, delayed clearing and the list’s scroll position through folding, pinning, searches and layout changes. Add `--cli "$cli"` for stale snapshots, nested repositories with identical folder names, detached HEAD, non-Git folders, a removed worktree, selection during live reordering and the scroll position while sessions are archived or arrive.
- Use `--moves --cli "$cli"` for running sessions. A loopback model fixture holds one real server step open while Desktop queues a move. Check duplicate submissions, source changes, a deleted destination, a new worktree and the original edits.
- Use `--activity` for hover, click, dismissal, navigation and preview settings. Add `--cli "$cli"` for a child session requesting permission and two sessions editing the same disposable file. The **Allow once** case uses `--harness-writes` in a separate temporary profile against the loopback fixture. Check the folder warning, notification, Inbox, comparison, move and activity details.
- Use `--linear` without a CLI for the native sign-in dialog. A disposable plugin copy simulates RPC replies and suppresses the browser launch. Check cancellation, invalid codes, switching accounts and disabling Sprint. Use `--cold panel` and `--cold both` to verify automatic source selection against a live server.
- `unit/<module>/`: pure functions, such as diff parsing, highlighting, reviewer and CODEOWNERS rules.
- `integration/`: the server side against real git repositories, through exported functions and the RPC handlers the plugin registers. GitHub calls go to a fake `gh`.
- `contract/`: snapshots of what must not change by accident: the RPC definition, the plugin id and agent tools, and the GUI's stores (saved user data), English strings, icons and CSS.
- `e2e/`: Playwright smoke tests of the main GUI journeys, against a stand-in OpenCode host backed by the real server plugin. See `e2e/README.md`. These tests and the GUI contract load the GUI through its entry, `src/gui.tsx`, which is also the build entry.
- `session-switch/`: the Changes panel's frame-by-frame scroll and switching suite, with its own runner. See its README.
- `support/`: shared helpers. `fixtures/`: recorded GitHub replies.

## Run

```sh
bun test                      # unit, integration and contract tests, one file at a time
bun run test:parallel         # the same, one process per folder: several times faster
bun test tests/unit/diff      # one folder (run from the repository root, where bunfig.toml is)
bun test --coverage           # with line coverage per source file
bun run test:e2e              # Playwright smoke tests
bun run bench                 # session search and browser interaction budgets
bun test -u                   # rewrite snapshots after an intended contract change
```

Bun type-checks nothing on its own: `bun run typecheck` also checks the tests.

`bun run bench` checks p95 grouping and search on 5,000 synthetic sessions across 100 folders (<30 ms). In Chromium it times ten warm interactions from dispatch to visible layout: opening Sessions (<50 ms median) and switching between two cached sessions (<100 ms median). The separate `session-switch` suite checks every frame for incorrect diffs. Set `LOOM_CHROMIUM` to use an existing browser executable for the Playwright tests.

## Temporary files

Bun and the Playwright server share a helper that gives each process its own disposable directory for Git repositories and fake `gh` state. The Desktop runner removes its profiles, browser engines, caches and checkouts on success and failure. Failed Desktop checks and runs with `--keep-captures` print a separate directory containing only screenshots, event scripts, trees, metrics and logs.

The next run using the same temporary directory removes marked captures and abandoned workspaces once they are 24 hours old. Active processes, unmarked directories and symlinks are skipped. Copy any diagnostics you need longer elsewhere.

## Writing tests

- Import plugin source only through `support/seams.ts`. The GUI's `.tsx` modules need Vite, so they're covered by the contract and end-to-end suites instead.
- Build git fixtures with `support/git-fixture.ts`. They're removed when the test process exits. `support/preload.ts` runs before every test file and keeps the machine's git configuration out of them.
- Start the server plugin with `startPlugin()` from `support/plugin-host.ts`. It returns the registered RPC handlers, the events they emit, and the tools and tool hooks the plugin added. Its options replace parts of the host, such as storage, sessions, the model or MCP servers.
- Describe GitHub's replies with `fakeGh()` from `support/fake-gh.ts`, and check what was asked with `ghCalls()`. Any `gh` call without a matching rule fails.
- Bun runs every test file in one process, and some modules cache per directory or repository, so give each test its own fixtures.
- A contract snapshot changes only when the contract is meant to change. Never update one as part of a refactor.

## Refactoring against the suite

1. Before the refactor, tag the commit the suite passes on, for example `git tag pre-split`.
2. Refactor in small steps. When code moves to another module, update its path in `support/seams.ts` and nowhere else in `tests/`.
3. After each step, run `bun run typecheck`, `bun run test:parallel`, `bun run test:e2e`, and `bun scripts/check-tests-unchanged.ts pre-split`. The last one fails if any test or snapshot other than `seams.ts` was changed or removed since the tag. New test files are allowed.
4. Compare `bun test --coverage` totals with the tag's. Line numbers move, so compare totals rather than files.
