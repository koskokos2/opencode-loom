# End-to-end smoke suite

Browser tests for the main journeys through Loom's desktop GUI. They load the real GUI plugin (the default export of `src/gui.tsx`) into a stand-in OpenCode window, connected to the plugin's real server part and real git repositories. Assertions use what a person sees: roles, accessible names, visible text and the plugin's own English copy. They avoid internal structure, so the suite runs unchanged while the GUI modules are split.

What the suite covers, one file per journey:

- `sidebar.spec.ts`: folders and their sessions, a folder's branch, changes, pull request and commits to pull, collapsing and expanding a folder, title search, and opening a session.
- `sessions-dialog.spec.ts`: opening the **Sessions** dialog from the titlebar and with its shortcut, search, switching tabs, and opening a session from it.
- `changes-panel.spec.ts`: **Git changes** lists the working copy and shows diffs, staging a file moves it to **Staged**, and committing creates a commit.
- `embedded-layout.spec.ts`: loads the packaged Desktop 2.6 Chromium script with disposable read replies. Checks control sizes, menus near viewport edges, hover feedback and narrow line actions. Rebuild the script after renderer edits with `bun scripts/build-changes.mjs`.
- `pr-panel.spec.ts`: the PR panel's title, branch, readiness, reviewer, checks and conversation.
- `git-actions.spec.ts`: a pull that succeeds reports what changed, and a pull that stops on a conflict keeps its dialog open with git's output.

## Run

```sh
bun run test:e2e                      # headless Chromium; starts the dev server if none is running
bun run test:e2e -- --headed          # watch the browser
bun run test:e2e -- --debug           # step through with the Playwright inspector
bun run test:e2e -- -g "Changes"      # tests whose names match
bun run test:e2e -- --trace on       # record a trace of every test (CI records one on each retry)
bunx playwright show-trace test-results/<test>/trace.zip
```

Install the browser once with `bunx playwright install chromium`.

Playwright starts `bunx vite --config tests/e2e/vite.config.ts` on port 5310 (`LOOM_E2E_PORT` changes it). Outside CI it reuses a server already running there. That server doesn't watch files, so a test run uses the code as it was when the server started; restart a server you keep running after editing the plugin or this folder. To look around by hand, start the server yourself and open `http://localhost:5310/` (or `/?session=ses_login_form` to start in a session).

## How it works

The dev server (`vite.config.ts`) serves the stand-in window from `host/` and runs the plugin's server part in the same Node process (`server/bridge.ts`). Before the plugin's modules load, `server/env.ts` puts the fake `gh` from `tests/support/bin` first on `PATH` and isolates git from your global config, as `tests/support/preload.ts` does for `bun test`.

- **Fixture** (`server/fixture.ts`): every test posts to `/__loom/reset`, which builds fresh repositories in a temporary directory and fake `gh` rules. `web` and its worktree `web-login` push to a local bare repository at a `github.com/acme/web.git` path, so the plugin reads the GitHub repo from the remote URL while git stays offline. `web-login` is one commit ahead of `main`, has working-copy changes and an open, approved pull request with one check and a short conversation. `api` is one commit behind its upstream; `docs` has diverged from its upstream on the same line, so pulling it conflicts.
- **Server bridge**: the page's RPC client posts each call to `/__loom/rpc/<method>`, which runs the handler the plugin registered. Events the plugin emits (`changed`, `fetched`, `gitStateChecked`, `output`, `openPr`) stream back on `/__loom/events`. `/__loom/git` runs read-only git commands in a fixture folder so tests can check what an action did. `/__loom/gh-calls` lists the fake `gh` calls, which helps when adding rules.
- **Stand-in window** (`host/`): `context.tsx` implements the plugin context the GUI's `setup` receives (registries, stores in memory, layout and side panel tabs, session tabs, dialogs, toasts, keybinds, the app's component kit in `ui.tsx`). `opencode.ts` is the OpenCode server as the GUI sees it, answering from the fixture's projects and sessions. `shell.tsx` renders the window: titlebar items and a **Commands** menu, the app's left sidebar markup that the plugin's tree attaches to, the routed session with its panel menu and composer, and the side panel with its tabs.

A test fails on an uncaught page error, and when the plugin reads a host API the stand-in lacks: those log `[host] missing <path>` in the console. Add the member to the stand-in when that happens.

The stand-in doesn't emulate the app's styling and themes, narrow-window layouts and drawers, settings pages, the command palette's search, chat transcripts and composer behaviour, OpenCode's live session events, creating or removing worktrees, forking or moving sessions, models and providers, MCP servers and Linear, or a main process.
