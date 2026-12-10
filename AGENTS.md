# Repository guidelines

## Documentation and site sync

Whenever a change adds, removes, or alters user-facing behavior, settings, menus, shortcuts, or visual design:

- Update `README.md` so documented behavior stays accurate.
- Update `docs/index.html` — both the landing page copy/live demos and the Presentation mode slides (`SLIDES`) — so the site reflects the current plugin.
- Keep all code, demos, sample data, and copy generic for any OpenCode user. Never include personal or company names, local paths, or private identifiers.

## Plugin conventions

- Keep the internal plugin ID `opencode-worktree-sidebar` unchanged so persisted OpenCode stores, panel tabs, and RPC routes do not reset.
- Omit trailing `…` on menu items and button labels (including in `README.md` and `docs/index.html`). Keep `…` for in-progress status text.
- Desktop output (`dist/gui-experimental.cjs`) is rebuilt and committed by CI after each push to `main`. Don't commit it with source changes.

## Verification

Before finishing code changes:

```sh
bunx prettier@3 --print-width 120 --no-semi --write <changed-files>
bunx tsc --noEmit
bun run build
```
