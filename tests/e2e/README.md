# Changes page tests

Playwright tests of the Changes page Desktop 2.6 shows in a web view. They load the packaged script, `gui/generated/changes-page.js`, into an empty page with a stand-in for the native host, so no server runs. Rebuild the script after editing the page with `bun scripts/build-changes.mjs`.

- `embedded-host.ts`: the stand-in host. It answers the page's reads, records its requests and toasts, and can hold or fail a method.
- `embedded-layout.spec.ts`: control sizes, menus near viewport edges, hover feedback, narrow layouts and progress on buttons.
- `embedded-comments.spec.ts`, `embedded-edits.spec.ts`: comments, questions and partial staging while files change underneath.
- `embedded-copy.spec.ts`, `embedded-keys.spec.ts`: selecting, copying and the keyboard.
- `embedded-files.spec.ts`: long files and images.
- `embedded-review.spec.ts`, `embedded-tabs.spec.ts`: commit drafts, and what comes back when a tab does.
- `pr-live-update.spec.ts`: a PR's diff when new commits arrive.

## Run

```sh
bun run test:e2e                      # headless Chromium
bun run test:e2e -- --headed          # watch the browser
bun run test:e2e -- --debug           # step through with the Playwright inspector
bun run test:e2e -- -g "comment"      # tests whose names match
bun run test:e2e -- --trace on        # record a trace of every test (CI records one on each retry)
bunx playwright show-trace test-results/<test>/trace.zip
```

Install the browser once with `bunx playwright install chromium`, or set `LOOM_CHROMIUM` to an existing executable.
