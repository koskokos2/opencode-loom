# Repository guidelines

## Documentation and site sync

Whenever a change adds, removes, or alters user-facing behavior, settings, menus, shortcuts, or visual design:

- Update `README.md` so documented behavior stays accurate.
- Update `docs/index.html` — both the landing page copy/live demos and the Presentation mode slides (`SLIDES`) — so the site reflects the current plugin.
- Keep slide titles and README headings as they are. They're short headlines, not descriptions of the latest change. Change or add one only when asked.
- Put new details in the body text of the section they belong to, in a sentence or two. Replace what they make outdated instead of adding to it, and skip minor behaviour. Don't add blocks of notes above the first section or label features by Desktop version.
- Keep all code, demos, sample data, and copy generic for any OpenCode user. Never include personal or company names, local paths, or private identifiers.

## Changelog

Keep `CHANGELOG.md` a short daily summary of what's worth knowing. Update it in the same change as a new capability, a meaningful workflow improvement, a breaking change or a significant bug fix.

- Read today's entire `## YYYY-MM-DD` entry first. Create it at the top if needed. Extend a related bullet or add a new one.
- After adding your change, do an editorial pass over the whole day. You may rewrite, merge, extend or reorder earlier bullets from that day, even if someone else wrote them. Describe the final behaviour, put the most important changes first and leave earlier dates alone.
- Aim for 3–7 bullets and 100–150 words on a busy day, usually under 25 words per bullet. Keep quiet days shorter. If the entry runs long, consolidate it without dropping important changes.
- Say what people can now do. Leave instructions, edge cases and shortcut lists to the README. Use exact UI labels in bold. Put fixes last and start them with "Fixed".
- Skip minor polish, wording changes, internal refactors, tests, CI, website-only edits and changes reverted before reaching `main`. Fold fixes to features introduced today into the feature's bullet.
- Run `bun run build:demo-assets` and commit the regenerated `docs/changelog.html`, `package.json` and `gui/plugin.toml` with the change. It sets the version in the last two from the newest date, so don't edit that by hand. The build warns when the newest day exceeds 180 words or a bullet exceeds 35. Review those warnings before finishing.
- Use only headings, paragraphs, flat `- ` bullets, inline code, bold, links and `<kbd>`. Other block syntax fails the site build.

## Plugin conventions

- Keep the internal plugin ID `opencode-worktree-sidebar` unchanged so persisted OpenCode stores, panel tabs, and RPC routes do not reset.
- Omit trailing `…` on menu items and button labels (including in `README.md` and `docs/index.html`). Text beside a spinner has none either; keep `…` for in-progress status text without one.
- A button that starts work keeps its words, dims at once and shows a spinner after 120ms, in place of its icon if it has one. Use `busyButtons` (`gui/busy-buttons.js`) for native buttons and `aria-busy` for the diff page and Desktop 2.5. Only the pressed button spins. Work whose button has gone reports through `progressToast`.
- Loom has two GUIs. Desktop 2.6 loads `gui/plugin.toml`; Desktop 2.5 loads `dist/gui-experimental.cjs`, built from `src/gui.tsx`. Check whether a bug or feature affects both, and change both where it does.
- Commit the output of `bun run build` (`dist/gui-experimental.cjs`, `gui/generated/` and `docs/`) with the source change that alters it. After each push to `main`, CI rebuilds only `dist/gui-experimental.cjs` and commits it when its build differs.

## Source layout

Put new code in the module for its job, or in a new module beside it, not in whichever file is nearest.

- `src/index.ts` registers the server side and only wires the pieces below together.
- `src/rpc.ts` combines the RPC contract from `src/rpc/`: shared types in `*-types.ts`, method schemas in `*-methods.ts`.
- `src/rpc-client.ts` types the GUI's client: inputs from the method schemas, results from the server handlers (`src/server/handlers.ts`). Call the RPC through `loomRpc` rather than casting its results.
- `src/server/` answers RPC methods, one handler file per area, matching the `*-methods.ts` files. Handlers check input and call the modules below. `context.ts` holds what handlers share; `repo-operations.ts` runs git actions that stream their output.
- `src/git/` runs git for the server, one file per job: folder status, fetch, repository health, working copy, commits, file diffs and LFS.
- `src/github/` runs `gh`, one file per job; `gh.ts` runs `gh` and reads its output.
- `src/diff/` is pure diff logic shared by the GUI and tests.
- `gui/` is the Desktop 2.6 GUI in plain JavaScript, checked with JSDoc types. `gui/init.js` wires it together for each window, and `gui/plugin.toml` declares its stores and capabilities. Don't edit `gui/generated/`: `bun run build:rune` builds it from shared modules and the Changes page in `src/`.
- `src/gui.tsx` is the Desktop 2.5 GUI plugin. Its `setup` only wires together factories (`createX(deps)`) from `src/gui/`, which holds them by area (`sidebar/`, `dialog/`, `prs/`, `settings/`, …) along with the stores, icons and English text (`gui/text/`, by area). Shared GUI types live in `gui/plugin-context.ts`.
- `changes-panel.tsx` and `pr-panel.tsx` are the two Desktop 2.5 side panels and are wired the same way. Their helpers sit in `src/changes-panel/` and `src/pr-panel/`, and the pieces of each panel's `View` (state, loading, actions and the components its JSX renders) in their `view/` folders.
- `tree.css` and `changes.css` only `@import` their parts from `src/styles/tree/` and `src/styles/changes/`, in cascade order. Put a new rule in the part for its area. Moving a rule to another part can change which rule wins.

A new RPC method touches `src/rpc/<area>-methods.ts` (and `*-types.ts` for new shapes), `src/server/<area>-handlers.ts` and the module that does the work.

## Verification

Before finishing code changes:

```sh
bunx prettier@3 --print-width 120 --no-semi --write <changed-files>
bun run typecheck
bun run lint
bun run test:parallel
bun run build
```

Fix lint warnings in the code you changed. Disable a rule in `.oxlintrc.json` only when it misreads a pattern the codebase uses on purpose.

Files listed in `scripts/file-size-baseline.json` (and, for TypeScript, the `max-lines` override in `.oxlintrc.json`) are pending a split. Don't add new code to them; put it in a new module. `bun run lint` fails when a listed file grows or a new file passes 800 lines. After a split shrinks a listed file, run `bun scripts/check-file-sizes.ts --update`; once a file is under 800 lines, remove it from both lists. Do the same for the `max-lines-per-function` override once a file has no function over 300 lines.

When a change touches the Desktop 2.5 GUI or the shared Changes page (`src/**/*.tsx`, `src/gui/`, `src/changes-panel/`, `src/**/*.css`), also run `bun run test:e2e`. It doesn't cover the hand-written files in `gui/`: test those with the `native-*` unit tests and the Desktop suites below. Update a contract snapshot (`bun test -u`) only when the change is meant to alter that contract, never during a refactor. See `tests/README.md`.

### Desktop suites

The suites in `tests/desktop/` start the real app many times. Most take one to two minutes, and running several at once slows them all and causes one-off failures.

- While you work, run the unit and integration tests for the code you touched. Use a Desktop suite only for behaviour nothing cheaper can show, such as keyboard focus, native layout or real timing.
- When the code is finished, run the suites for the areas you changed once: `python3 tests/desktop/all.py "$app" "$opencode" "$cli" git review`. Run all of them, without names, once at the end of a large batch.
- Repeat a suite only after it fails or its code changes. If it then passes without a change, report it as flaky.
- Repeat full runs only when you change the test runner itself.
- Before a run of more than about 10 minutes, say what it's for and how long it should take.

### Session-switch suite

`tests/session-switch/` checks the Changes panel frame by frame.

- While you work, run only the scenarios your change affects, by name: `bun tests/session-switch/run.ts "pr tabs"`. Run the whole suite once at the end of a change to the Changes page, or leave it to the nightly run.
- Use the default four workers. More can cause false timing failures, and `--workers 2` is for matching GitHub's machines.
- Run a new or changed scenario on its own as well, since scenarios sharing a page can hide each other's failures. Check that it fails without the fix.
- Prefer setting a state up directly over scrolling or waiting for it, and have the scenario fail when the setup didn't take. Look into any scenario over 15 seconds.

### Large batches with several agents

- Give each agent its own files and list them in the prompt. An agent that finds a problem in someone else's files reports it.
- Agents run unit and integration tests only. The coordinating agent runs `bun run build`, `bun run test:e2e` and the Desktop suites once, when every agent has finished. It also updates the README, changelog and site.
- Each bug fix comes with a regression test that fails without the fix.
- Collect small leftovers for the next batch instead of restarting an agent for each one.
- Reviewers read the code and confirm findings with small scripts. They don't edit the repository or run Desktop suites. Use new reviewers for code another agent has just fixed, and start with what the last batch changed.

### Temporary test data

- Use the suite's temporary workspace helpers. Remove checkouts, fake CLI state, profiles, browser engines and caches on both success and failure.
- Keep only screenshots, diagnostic JSON and logs from failed Desktop runs or successful runs selected for visual review. Use `--keep-captures` when available. At startup, remove marked captures and abandoned workspaces older than 24 hours. Preserve active runs, symlinks and unmarked directories.
- For manual checks, create a private directory and clean it up after inspection. Never clear the shared temporary directory or delete by prefix alone.

### Headless Desktop testing (OpenCode 2.6 / Rune)

Desktop 2.6 loads `gui/` and ignores the 2.5 bundle in `dist/`, so a change to `src/gui.tsx` never shows up there.

Use the suites above for regression checks. To look at one screen by hand, use Desktop's built-in offscreen harness. Set `app` to the native Desktop executable (on macOS, `Contents/MacOS/OpenCode` inside the app bundle), `opencode` to the OpenCode checkout and `gui` to this repository's `gui/` directory:

```sh
(
  out=$(mktemp -d) || exit 1
  trap 'rm -rf -- "$out"' EXIT
  fixture="$opencode/packages/desktop/apps/desktop/assets/fixture.json"
  RUNE_DIRS_ROOT="$out/rune" "$app" --fixture "$fixture" --scene session \
    --plugin-dir "${gui:?Set gui to the gui/ directory}" --at 2 \
    --size 1200x900 --scale 1 --snap "$out/ui.png" --tree "$out/ui.json"
  # Inspect or copy the PNG and JSON before leaving this subshell.
)
```

- Inspect the PNG and JSON for the changed Loom surface. Add `--script "$out/events.json"` to replay timed input, e.g. `{"events":[{"t":0.5,"type":"tap","key":"element-key-from-tree"}]}`. Set `--at` after the last event. See `packages/desktop/README.md` and `packages/desktop/apps/desktop/scripts/` in the OpenCode checkout.
- For RPC and workspace flows, replace the fixture and scene flags with `--live --server "$url" --realtime --session "$id"`. Use an isolated server with Loom registered in temporary global config, a disposable Git repository and fake `gh` responses. `--plugin-dir` loads the GUI without prompting; the server plugin loads separately.
- Verify the affected sidebar, panel or dialog and the resulting state. Keep captures temporary and report which host and flows you actually tested.
