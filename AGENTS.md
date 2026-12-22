# Repository guidelines

## Documentation and site sync

Whenever a change adds, removes, or alters user-facing behavior, settings, menus, shortcuts, or visual design:

- Update `README.md` so documented behavior stays accurate.
- Update `docs/index.html` — both the landing page copy/live demos and the Presentation mode slides (`SLIDES`) — so the site reflects the current plugin.
- Keep all code, demos, sample data, and copy generic for any OpenCode user. Never include personal or company names, local paths, or private identifiers.

## Changelog

Keep `CHANGELOG.md` a short daily summary of what's worth knowing. Update it in the same change as a new capability, a meaningful workflow improvement, a breaking change or a significant bug fix.

- Read today's entire `## YYYY-MM-DD` entry first. Create it at the top if needed. Extend a related bullet or add a new one.
- After adding your change, do an editorial pass over the whole day. You may rewrite, merge, extend or reorder earlier bullets from that day, even if someone else wrote them. Describe the final behaviour, put the most important changes first and leave earlier dates alone.
- Aim for 3–7 bullets and 100–150 words on a busy day, usually under 25 words per bullet. Keep quiet days shorter. If the entry runs long, consolidate it without dropping important changes.
- Say what people can now do. Leave instructions, edge cases and shortcut lists to the README. Use exact UI labels in bold. Put fixes last and start them with "Fixed".
- Skip minor polish, wording changes, internal refactors, tests, CI, website-only edits and changes reverted before reaching `main`. Fold fixes to features introduced today into the feature's bullet.
- Run `bun run build:demo-assets` and commit the regenerated `docs/changelog.html` with the change. The build warns when the newest day exceeds 180 words or a bullet exceeds 35. Review those warnings before finishing.
- Use only headings, paragraphs, flat `- ` bullets, inline code, bold, links and `<kbd>`. Other block syntax fails the site build.

## Plugin conventions

- Keep the internal plugin ID `opencode-worktree-sidebar` unchanged so persisted OpenCode stores, panel tabs, and RPC routes do not reset.
- Omit trailing `…` on menu items and button labels (including in `README.md` and `docs/index.html`). Keep `…` for in-progress status text.
- Commit the desktop output (`dist/gui-experimental.cjs`) from `bun run build` with the source change that alters it. CI rebuilds it after each push to `main` and commits only when its build differs, so it catches a missed rebuild.

## Source layout

Put new code in the module for its job, or in a new module beside it, not in whichever file is nearest.

- `src/index.ts` registers the server side and only wires the pieces below together.
- `src/rpc.ts` combines the RPC contract from `src/rpc/`: shared types in `*-types.ts`, method schemas in `*-methods.ts`.
- `src/rpc-client.ts` types the GUI's client: inputs from the method schemas, results from the server handlers (`src/server/handlers.ts`). Call the RPC through `loomRpc` rather than casting its results.
- `src/server/` answers RPC methods, one handler file per area, matching the `*-methods.ts` files. Handlers check input and call the modules below. `context.ts` holds what handlers share; `repo-operations.ts` runs git actions that stream their output.
- `src/git/` runs git for the server, one file per job: folder status, fetch, repository health, working copy, commits, file diffs and LFS.
- `src/github/` runs `gh`, one file per job; `gh.ts` runs `gh` and reads its output.
- `src/diff/` is pure diff logic shared by the GUI and tests.
- `src/gui.tsx` is the GUI plugin. Its `setup` only wires together factories (`createX(deps)`) from `src/gui/`, which holds them by area (`sidebar/`, `dialog/`, `prs/`, `settings/`, …) along with the stores, icons and English text (`gui/text/`, by area). Shared GUI types live in `gui/plugin-context.ts`.
- `changes-panel.tsx` and `pr-panel.tsx` are the two side panels and are wired the same way. Their helpers sit in `src/changes-panel/` and `src/pr-panel/`, and the pieces of each panel's `View` (state, loading, actions and the components its JSX renders) in their `view/` folders.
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

When a change touches the GUI (`src/**/*.tsx`, `src/gui/`, `src/*.css`), also run `bun run test:e2e`. Update a contract snapshot (`bun test -u`) only when the change is meant to alter that contract, never during a refactor. See `tests/README.md`.

### Temporary test data

- Use the suite's temporary workspace helpers. Remove checkouts, fake CLI state, profiles, browser engines and caches on both success and failure.
- Keep only screenshots, diagnostic JSON and logs from failed Desktop runs or successful runs selected for visual review. Use `--keep-captures` when available. At startup, remove marked captures and abandoned workspaces older than 24 hours. Preserve active runs, symlinks and unmarked directories.
- For manual checks, create a private directory and clean it up after inspection. Never clear the shared temporary directory or delete by prefix alone.

### Headless Desktop testing (OpenCode 2.6 / Rune)

Keep the Playwright checks above. Check `package.json` before testing in Desktop: the current `dist/gui-experimental.cjs` is a Desktop 2.5 SolidJS bundle. Rune skips it. A host screenshot alone cannot verify Loom.

For a Rune-compatible GUI, also use Desktop's built-in offscreen harness. Set `app` to the native Desktop executable (on macOS, `Contents/MacOS/OpenCode` inside the app bundle), `opencode` to the OpenCode checkout and `gui` to the trusted directory containing Loom's Psychoscript `plugin.toml`:

```sh
(
  out=$(mktemp -d) || exit 1
  trap 'rm -rf -- "$out"' EXIT
  fixture="$opencode/packages/desktop/apps/desktop/assets/fixture.json"
  RUNE_DIRS_ROOT="$out/rune" "$app" --fixture "$fixture" --scene session \
    --plugin-dir "${gui:?Set gui to the manifest directory}" --at 2 \
    --size 1200x900 --scale 1 --snap "$out/ui.png" --tree "$out/ui.json"
  # Inspect or copy the PNG and JSON before leaving this subshell.
)
```

- Inspect the PNG and JSON for the changed Loom surface. Add `--script "$out/events.json"` to replay timed input, e.g. `{"events":[{"t":0.5,"type":"tap","key":"element-key-from-tree"}]}`. Set `--at` after the last event. See `packages/desktop/README.md` and `packages/desktop/apps/desktop/scripts/` in the OpenCode checkout.
- For RPC and workspace flows, replace the fixture and scene flags with `--live --server "$url" --realtime --session "$id"`. Use an isolated server with Loom registered in temporary global config, a disposable Git repository and fake `gh` responses. `--plugin-dir` loads the GUI without prompting; the server plugin loads separately.
- Verify the affected sidebar, panel or dialog and the resulting state. Keep captures temporary and report which host and flows you actually tested.
