# Repository guidelines

## Documentation and site sync

Whenever a change adds, removes, or alters user-facing behavior, settings, menus, shortcuts, or visual design:

- Update `README.md` so documented behavior stays accurate.
- Update `docs/index.html` — both the landing page copy/live demos and the Presentation mode slides (`SLIDES`) — so the site reflects the current plugin.
- Keep all code, demos, sample data, and copy generic for any OpenCode user. Never include personal or company names, local paths, or private identifiers.

## Changelog

Whenever a change adds, removes, or alters something a Loom user can notice, or fixes a bug they could have hit, add a bullet to `CHANGELOG.md` in the same change:

- Put it under today's `## YYYY-MM-DD` heading, newest day first; create the heading if it doesn't exist.
- Write one or two plain sentences about what the user can now do or what behaves differently. Name settings, menus and buttons as they appear in the UI, in bold. Start fixes with "Fixed".
- Skip internal refactors, tests, CI, website-only edits, and changes reverted before they reached `main`. When a later change on the same day reworks an earlier bullet, edit that bullet rather than adding another.
- Use only headings, paragraphs, flat `- ` bullets, inline code, bold, links, and `<kbd>`. The site's `docs/changelog.html` is generated from this file by `bun run build:demo-assets`, which fails on other block syntax such as tables, quotes, numbered or nested lists, and code blocks; commit the regenerated page with the change.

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
