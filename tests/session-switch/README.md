# Changes panel session switching

Browser tests for what the Changes panel shows when you leave a session and come back. They mount the real panel with a stand-in host, backed by a fixture repository through the plugin's own git code, and check every frame after a return: no loading state, the session's own view, and the same file and offset at the top of the diff, with no jump after it's restored.

Each view (working copy, all commits, one commit) is left in each way the host can leave it:

- `same-folder`: another session in the same folder is shown. The panel stays mounted and receives that session.
- `other-folder`: the same, for a session in another folder.
- `unmount`: a session without Changes open is shown, so the panel unmounts and mounts again on return.
- `hide`: the side pane is hidden and shown again.
- `rapid`: away and back within one frame.

The same ways of leaving run against a pull request under review in "all commits": about 45 files from 2 to 600 lines, with the first 13 and a few further down already viewed on GitHub. GitHub's viewed marks arrive about 700 ms after the diff (`SWITCH_VIEWED_MS`). Each runs at the top, where the viewed files are collapsed, partway down and near the end. Besides the scroll spot, every painted frame must show the same files, collapsed and marked the same way, in the same place. Another scenario checks that marking a file viewed and expanding a viewed one survive a return.

Conditions the real app varies around a switch run against the working copy, all commits and the PR scrolled down, leaving via a same-folder switch and via a remount:

- `expanded`, `expanded, wrapped`: the side region is at full width for the session, so the panel widens on every return and narrows when it leaves.
- `wrapped, no file list` and `split`.
- `pane resizes on return`: the side region settles at its width just after the session shows.
- `diffs evicted, slow to reload`: other sessions push this one's diffs out of the shared cache, and diffs take 1.5 s to come back.
- `agent edits while away`, `agent commits while away`: a file early in the list changes, or the branch gets a new commit.
- `diffs evicted, very slow to reload`: the same with diffs taking 4.5 s, longer than any fixed wait for them.
- `refresh after return`: a change notification right after returning, then the panel's own poll.

The spot is compared by the diff line at the top of the view (its line numbers and how far into it), so a long wrapped diff whose off-screen chunks are estimated still has to show the same lines.

Other scenarios cover reveal requests not being replayed, a scroll right before leaving, and each session's saved view on its first visit.

The `in place:` scenarios check that the line at the top of the diff stays at the top, in every painted frame, while you stay in the session and something changes the layout: wrap, split, context lines, **Show all lines** and ignoring whitespace turned on or off, the panel narrowing or the file list hiding while wrapped, a gap above the top line expanding, a line above it being selected, and the agent adding lines above it in its file. Fewer context lines show the gap that hides the top line, and more bring the line back. Collapsing the file you're reading keeps its header at the top; marking it viewed, or staging it from the unstaged view, brings the next file to the top. Leaving a view for another and coming back shows each where it was left.

Further scenarios cover what already scrolled on purpose: a reveal keeps the file at the top while diffs take 0.4 s or 4.5 s, a minimap click lands where clicked and holds still while diffs load, a moved-code pill brings its other end under the headers, and the narrow files menu keeps the highlighted file in view and opens it.

The `pr tabs:` scenarios check that PR changes tabs and **Git changes** draw only their own files and lines in every painted frame. Each frame's paths, and each added, removed and modified line, are compared with the PR's own diff. They cover two PRs of one repo and both sessions' Git changes across two sessions, PRs of two repos sharing a number (one read from GitHub's diff), and one PR read from different folders in two sessions, each returning to its own place. A push to a PR while its tab is open must show the new commit and keep the place.

A working copy request is what the sidebar's ✱ and the **Changes** menu items send. Its scenarios check that the panel leaves a commit view and clears the search, waits for git instead of showing the cached list, and opens on staged when everything is staged. They also check that it corrects a mode asked for from an out-of-date count, isn't replayed on a return, and waits for its own session. Two more move the clock to check that a cached list older than 15 minutes isn't shown on a return, while a newer one still shows at once.

## Run

```sh
bun tests/session-switch/make-fixture.ts /tmp/switch-fixture
export SWITCH_FIXTURE=/tmp/switch-fixture
bun tests/session-switch/run.ts            # every scenario, in headless Chrome
bun tests/session-switch/run.ts unmount    # scenarios whose names include "unmount"
bun tests/session-switch/run.ts --url "http://localhost:5198/?latency=250"   # slower RPCs, to widen races
```

The runner starts the suite's server for the run when none is answering at the URL, and stops it afterwards. To keep one running between runs, start it yourself with `bunx vite --config tests/session-switch/vite.config.ts`. A run exits with status 2 instead of waiting when the server is missing or stops answering, the page doesn't load, or a scenario takes over 3 minutes. Results print as each scenario finishes; piping them through `grep` buffers them until the end.

Add `trace` to the URL (`--url "http://localhost:5198/?trace"`) to list every scroll write after a return, with where it came from, in failures of the conditions above. `--eval "<statements>"` runs code in the page instead of the suite; `debug` there exposes the harness's helpers.

To watch a scenario, open `http://localhost:5198/` and run `await suite.run("all-commits / unmount")` in the console. Keep the tab visible: the panel works in animation frames, which a background tab throttles.
