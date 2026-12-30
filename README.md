# Loom for OpenCode

[![Works with OpenCode](https://opencode.ai/brand/badges/opencode-works-with-a-dark-20.svg)](https://opencode.ai)

**Start with an issue. Finish with a reviewed change.**

Loom replaces OpenCode Desktop's flat session list with one folder per git worktree, showing its branch, pull request and git counts. Read the diff, review the PR and merge it without leaving the session.

**[Take the interactive tour →](https://koskokos2.github.io/opencode-loom/)** Every demo on the site runs locally, and nothing is sent to GitHub.

```sh
opencode plugin add github:koskokos2/opencode-loom#stable
```

## Somewhere in here is an unpushed commit

<table>
  <tr>
    <th>OpenCode's flat list</th>
    <th>Loom</th>
  </tr>
  <tr>
    <td><img src="docs/readme/flat-list.png" width="288" alt="OpenCode's flat session list, where every session shows the same project letter"></td>
    <td><img src="docs/readme/sidebar.png" width="288" alt="Loom's sidebar with sessions grouped by worktree, branch names, git counts and session status marks"></td>
  </tr>
</table>

Each worktree gets a folder with its branch and ↓ ↑ ✱ counts. The counts are buttons: click ↓ to pull, ↑ to push and ✱ to open the folder's changes. Right-click a folder for its git and worktree actions, and hold <kbd>⌥</kbd> (<kbd>Shift</kbd> on Windows and Linux) as you open that menu to swap **Changes** for **Discard changes**, **Review PR** for **Copy PR link**, **Reveal** for **Copy path** and **Merge** for **Rebase**. Discarding moves everything uncommitted into a named stash, so `git stash apply --index` brings it back. **Review PR** checks the PR you pick out in that folder; hold <kbd>⇧</kbd> while picking, or turn on **No checkout**, to open it beside the current branch instead. If the PR's branch is already checked out in another folder, the review can open there, and **Update and review** catches it up first when it's behind. If the folder has uncommitted changes, **Back up and check out** stashes them first. Right-click a session to pin it to the top of its folder or of the whole sidebar (click its pin icon to unpin it), or choose **Move** to continue it in another folder; a running session moves after its current step. When local changes block **Switch branch** or a pull, Loom offers to stash them, finish and put them back, and keeps the stash as a backup. If git can't stash everything, or an ignored file such as `.env` would be overwritten, Loom stops and leaves your changes where they were. For a folder inside a larger repository, **Changes** lists the whole repository, while **Discard all changes** affects only that folder.

## One feature, three repos

When one piece of work spans several repos, group their folders so they sit together at the top of the sidebar and the pop-up's **All** tab. Right-click a folder and choose **Add to group**, which lists folders on the same branch first, or drag one folder onto another. Drop a folder anywhere in a group, or onto a collapsed group, to add it. When folders from different repos are on the same branch, other than `main`, `master` or the repo's default branch, Loom offers to group them under the search; **Dismiss** stops the offer for that branch, and **Suggest folder groups** under **Settings › Loom** turns it off.

A new group is named after the shared branch without its `feat/` prefix. You can change its name, pick its colour, and give it an icon from a searchable set, including a few for ironic project names. A new group starts with a random icon; pick another, or the first cell for none. A coloured line runs through the members' folder icons, under a tag that shows the icon, or the name when there's no icon. **Always show the name**, on for new groups, keeps the name beside the icon. Click the tag to collapse the group into one row with its repos and most urgent mark. Right-click the tag to **Edit** its name, icon and colour, or to **Ungroup**, and right-click a member, or drag it out, to **Remove from group**. A group lasts until you ungroup it, and loses a folder when its worktree is deleted. Search for a group's name to list all its folders.

## The exclamation mark survives the fold

| Mark                  | Means                                                         |
| --------------------- | ------------------------------------------------------------- |
| Amber `!`             | Waiting for a permission or an answer, including in subagents |
| Red `!`, bold title   | The last run failed and you haven't opened it since           |
| Spinner with `1m 05s` | Running, timed through subagent handoffs and queued prompts   |
| Dot, bold title       | Finished and not opened yet, or marked unread                 |

A collapsed folder shows its most urgent mark. The strip under the search lists everything waiting, failed, running or unread, plus your open PRs. Set **Activity strip** under **Settings › Loom** to **Counts** for one icon and a number per state instead of a mark per session, or to **Off** to hide it.

When two sessions in the same folder edit the same file within ten minutes, Loom warns you once. **Compare edits** shows both sessions' last changes, and **Move** continues either one in another worktree.

## Every shade of pull request

Choose **Pull requests** from the session’s panel menu, or click **Open pull requests panel** in the pop-up’s **PRs** tab. New sessions start with **Sprint** selected when available, otherwise **Mine**. Combine these sources with **Review requested** and **Activity** (PRs on your local branches). Each PR appears once. Cards show the Linear ticket a sprint PR is linked to, and PRs for the same ticket are listed together on one rail, under the ticket's ID and title, where the first of them would appear. With **Priority**, they're gathered within each group.

Sort by **Priority**, **Newest** or **Oldest** beside **Refresh**. **Priority** groups PRs by what needs you, what’s ready to merge, what’s waiting and what’s still a draft.

While a refresh runs, hover **Refresh** to see what it's still waiting on.

Select a card or paste a PR link and select the result to use the PR panel beside the list. Drag the divider to resize the list. Each session remembers the list width, search, source chips, sort order, collapsed groups, scroll position and selected PR across restarts.

On narrow panels, **Back to list** clears the selection. **Open in tab** opens or selects the PR’s own tab in this session, even if another folder has its branch checked out. Opening it doesn’t switch branches or create a worktree.

<img src="docs/readme/pr-icons.png" width="288" align="right" alt="Sidebar folders whose PR icons carry red, blue, amber and green dots">

The PR icon before the branch is grey for a draft, green when open and purple once merged. On an open PR, a dot shows what it needs:

- **Red:** changes requested, failing checks or conflicts
- **Blue:** review threads waiting for you, or unread comments on a PR you opened. A thread waits for you while someone else has the last word on your PR, or in a thread you joined on someone else's. Replying clears it, even if nobody resolves the thread
- **Amber, pulsing:** checks running
- **Amber:** merging blocked by an out-of-date branch or a rule
- **Green:** approved, passing and ready to merge

Hover the icon for the full summary, and click it to open the PR beside the session. Your PRs in the **PRs** tab carry the same icon and dot. Other people's PRs there and in **Review PR** carry the same icon, but their dot shows only the review decision: red for changes requested, green once approved. Every PR row ends with how long ago GitHub last updated the PR.

<br clear="right">

## Leave the mouse where it is

<img src="docs/readme/sessions.png" width="480" alt="The Sessions pop-up with All, Inbox, New, PRs and History tabs">

Press <kbd>Shift+Tab</kbd> in the message box to open Sessions (<kbd>⌘⇧E</kbd> or <kbd>Ctrl+Shift+E</kbd> works from anywhere):

- **All:** the same list as the sidebar until you type, then matching sessions, worktrees, PRs, tickets and history
- **Inbox:** what needs you first, such as questions, failed runs, review requests and failed Git actions, then what's ready and what's running
- **New:** start a session in any folder
- **PRs:** your PRs, PRs waiting on your review and, with a Linear MCP server connected, the current sprint's tickets with open PRs
- **History:** find a session by what was said in it, in every project

Press <kbd>⌘⌥N</kbd> (<kbd>Ctrl+Alt+N</kbd>) to go to the next item that needs you. **Snooze** hides one until tomorrow, its next update or the end of its checks.

On **All**, filters such as `is:running`, `has:changes`, `pr:failed`, `repo:checkout` and `@reviewer` narrow the list, and `>` runs a command, for example `> pull repo:checkout`.

Once you've added model aliases under **Settings › Loom**, starting a session from the sidebar's + or the **New** tab asks which alias to use. Tick **Don't ask again** to skip that step from then on. To pick a different alias anyway, hold + or <kbd>⌥</kbd>-click it (<kbd>Alt</kbd>-click on Windows and Linux), or press <kbd>⌥↵</kbd> (<kbd>Alt+Enter</kbd>) or <kbd>⌥</kbd>-click a folder on the **New** tab. The step then opens with **Don't ask again** ticked: leave it ticked to remember your new pick, or untick it to be asked every time.

Search matches sessions, folders and branches. <kbd>⌘⌥S</kbd> (<kbd>Ctrl+Alt+S</kbd>) puts the cursor in the sidebar's search box; with the sidebar closed, OpenCode's search opens instead. Change the key under **Settings › Shortcuts › Search sidebar**. While you search the sidebar, <kbd>↑</kbd> and <kbd>↓</kbd> move through the matches and <kbd>↵</kbd> opens the highlighted one. Opening a session clears the search; set **Clear sidebar search** under **Settings › Loom** to wait 10 seconds, 30 seconds or 1 minute first, or to never clear it. To keep the search just this once, open with <kbd>⇧↵</kbd> (<kbd>Shift+Enter</kbd>) or <kbd>⇧</kbd>-click. The sidebar remembers your last 100 searches that you opened a session from: <kbd>↑</kbd> in the empty search box brings back the latest, and <kbd>⌥↑</kbd> and <kbd>⌥↓</kbd> (<kbd>Alt+↑</kbd>, <kbd>Alt+↓</kbd>) step through older and newer ones. `#123` finds the folder with that PR checked out. To look through what was said instead, click the speech bubble in the search box or press <kbd>⌥↵</kbd> (<kbd>Alt+Enter</kbd>). In the sidebar this opens Sessions on the **History** tab with your search; on the pop-up's **All** tab it switches the list in place, and pressing it again goes back to titles.

History searches your prompts, the agent's replies and compaction summaries, but not tool output. Each excerpt says who wrote it (you, the agent, a subagent or a summary) and when, and a fork only shows what it added after splitting off. Press <kbd>→</kbd> on a result, or click its chevron, to preview the conversation around the match without opening it. Sessions where one message has every word you type, in any order, come first, and the last word matches as you type it; a space after it searches the whole word only. When fewer than 20 sessions have that, **Other matches** follow: sessions with the words spread over several messages, or with only some of them. Sort by best match or newest, and narrow the search to one project with the chips under the search box: **All projects**, the open session's project, then the other projects in sidebar order. Scroll the chips sideways when they don't fit, or press <kbd>⌥P</kbd> and <kbd>⇧⌥P</kbd> to move to the next or previous one. Each time the pop-up opens, history search starts from **All projects**. When the chosen project has few matches, a button shows how many sessions in all projects have every word. Right-click a result for the usual session actions, **Unarchive** for archived ones, or **Reference in current session**, which puts a pointer to the matching message in your prompt so the agent can read the conversation from there.

History uses OpenCode's experimental full-text index, which is off by default. Add `"experimental": { "sqlite_fts": true }` to `~/.config/opencode/opencode.json` (or `.jsonc`) and restart OpenCode, or set `OPENCODE_FLAGS=sqlite_fts`. OpenCode then builds the index in the background, newest sessions first, so older sessions appear once it finishes.

## Review their code. Keep your place.

Copy a PR link, press <kbd>Shift+Tab</kbd> in the message box to open Sessions, press <kbd>Tab</kbd> until you reach **PRs** and paste it. Loom can check it out in a new worktree, so your own work stays on its branch, and opens the PR panel beside a new session. If none of your folders has the PR's repo, **Open in this session** shows it with GitHub's diff and nothing checked out. Select lines to ask the agent or comment on the PR, tick **Viewed** as you go, then approve or request changes. If the PR has new commits by then, Loom asks you to look at those first.

## Resolve the threads. Land your PR.

Chips above the review threads choose what they list: **Waiting for you**, **Waiting on others** and **Resolved**. On your own PR only **Waiting for you** starts on; on someone else's, both open groups do. A thread you reply to or resolve stays on screen until you change the chips. Resolved threads start collapsed.

**Ask** sends a review thread to your session for a second opinion. **Fix** (or **Fix all**) has the agent make the change, push, reply and resolve the thread. **Fix CI** and **Fix conflicts** hand failures to the agent. For a fork's PR, use **Review PR** first so the folder is on the PR's own branch. **Re-run failed**, **Re-run all** and the button on a failed check restart GitHub Actions jobs. Once the PR is approved, **Merge** lets you pick a method without opening GitHub. A queued or automatic merge stays in **Inbox** until GitHub confirms it. The closed-PR button next to the PR number closes it, with an optional comment, and the same spot offers to reopen a closed PR; both show only when GitHub lets you.

## Turn a ticket into a pull request

Start a session in the ticket's worktree and paste the ticket ID. While the agent works, the sidebar tells you when it needs you. Review its changes, stage what you want to keep, then **Draft** a commit message and **Commit & Push**. Or click the rocket to stage everything, draft, commit and push in one go. It stops if the files or the branch change underneath it, and Loom won't push a feature branch to the default branch. When the agent opens the PR, it appears in the side panel.

## When Git fails, the agent picks it up

When a Git, worktree or pull request action fails, Loom offers **Fix in new session**. In the **Git changes** panel, the failure toast shows one line, and **Show details** opens the full output in a scrolling view with **Copy** and **Fix in new session**, so a long commit hook log stays readable. That covers pull, push, switch, merge, rebase, commit, staging, discarding, Review PR checkouts, worktree changes, and pull request merges, reviews and comments. It opens a session in the same folder with a report attached: what you asked for, which Loom control started it, when, the folder's branch, commit and changes just before, the pull request and inputs involved (files, commit message, comment text), the command and its output. The agent compares that with how things are now, then finishes the job without losing local work, or tells you it's already done or no longer makes sense. When Loom stashed your changes for the action, it gets the stash and how to restore it safely. The repository maintenance reminder works the same way with **Clean up in new session**. Edit these instructions in **Settings › Loom › Agent prompts**.

Failed actions also wait in **Inbox**, where you can retry just the draft or just the push. **Result unknown** means the reply was lost and the action may have gone through, so check before you retry.

**Git activity** in a folder's right-click menu lists its recent commits, branch switches and Loom actions. Open a backup there to see what's in it, then restore it in place or in a new worktree.

## Your new favorite diff viewer

<table>
  <tr>
    <td><img src="docs/readme/changes-move.png" alt="Git changes linking a moved block between its old and new lines"></td>
    <td><img src="docs/readme/changes-image.png" alt="Git changes comparing a modified image side by side"></td>
  </tr>
</table>

Open **Git changes** with ✱ to review the agent's edits before you commit. ✱ and **Changes** in the right-click menus always open on the folder's current uncommitted files: unstaged when every changed file has unstaged changes, staged when all of them are staged, and all uncommitted files when it's a mix.

Git changes shows:

- Unstaged, staged, uncommitted, the agent's last turn, or the branch's commits
- Moved code, changed words and the enclosing function, all marked
- Images compared side by side, by swipe or by onion skin
- Stage or discard by file, hunk or line
- Select lines to **Explain**, **Ask agent** or **Comment on PR**

The line you're reading stays at the top while diffs load and when you change wrapping, layout, context or whitespace, open a gap, or the agent edits the file. Each view keeps its own place, so switching between unstaged, staged, a commit or the branch's commits and back returns you to where you were in each. A file that leaves the list, for example when you stage it, gives the top to the next file, and so does ticking **Viewed** on the file you're reading.

**Full width** in the side panel's header hides the conversation so any tab, diffs included, gets the whole window. Press <kbd>⌘⌥F</kbd> (<kbd>Ctrl+Alt+F</kbd>) to toggle it, or change the key under **Settings › Shortcuts › Full width**.

## From checkout to merge

<img src="docs/readme/pr-panel.png" alt="The PR panel with review threads, Fix and Ask buttons, and reviewer status">

The PR panel splits the review into **Threads**, **Conversation**, **Checks** and **Description**. On a thin panel the tabs show icons with their counts, and the reviewers shrink to counts by status; click them for the list. Blockers such as conflicts, failing checks or a branch that's behind sit under the header, each with its fix. The reviewer list matches the base branch's `CODEOWNERS` against the changed files, so a lock marks the owners whose approval the PR still needs. That includes owners GitHub isn't requesting: on a draft, or after a comment-only review or a dismissed approval closed a team's request. Once one owner on a line approves, the other owners on it drop their locks. People who only commented show a speech bubble, and asking an approver to review again keeps their ✓ until they do. Reviews from people who can't push to the repository are greyed out, because GitHub doesn't count them. When the base branch doesn't require code owner review, no locks are shown. New comments are marked until you've read them, and the panel refreshes every 30 seconds. Read comments collapse to one line; click one to expand it. Comments and the description render the way GitHub shows them: alerts are coloured, `#123`, `@name` and commit hashes are links, and linked images such as a bot's buttons open their link. Checklist boxes you're allowed to edit, such as a bot's sign-off list, can be ticked in place and save to GitHub. Your own comments, replies and review summaries have a pencil that edits them in place; comments and replies also have a bin that deletes them on GitHub after you confirm. A suggested change in a review thread shows as a diff; **Commit suggestion** commits it on GitHub when the lines it replaces are unchanged, and **Fix** hands it to the agent otherwise. A PR tab that hasn't been given a PR shows the one for the folder's branch, including a PR from a fork checked out with **Review PR**. Pushing from that checkout sends your commits to the fork's PR branch when the author allows edits from maintainers. Its folder's ↑ and ↓ counts compare it with the PR's latest commit, and ↓ appears once that commit is in your clone.

Each PR has its own changes tab beside its **#123 PR** tab, so a session with two PRs and local edits shows **#123 changes**, **#456 changes** and **Git changes** side by side. Click the PR's line counts or a thread's file name to open it. It shows the PR as it is on GitHub, whatever the session's folder has checked out. Loom reads it from a sidebar folder with a remote on the PR's repo, so a fork's clone with the PR's repo as `upstream` counts too: a folder already on the PR's branch first, then the session's own folder, then any other clone. Each session keeps the folder it first picked for a PR, and only switches, with a notice, if that folder can no longer read it. A tab showing GitHub's diff moves to a clone once one appears: on its own while you're elsewhere, or with **Use local clone** while you're reading it, and it keeps your place. Without a clone, the tab shows GitHub's own diff, with a GitHub icon beside the PR's branch, and shows the last one it loaded while it asks GitHub again. Files, **Viewed** and **Comment on PR** still work there, but commits aren't listed, and only the unchanged lines GitHub sends can be expanded. When the PR gets new commits the tab shows them in place, or waits behind **New commits** while you select lines or write, and if a refresh fails it keeps what it had with a **Retry** button. Reviewing a PR opens its changes tab too, and **Git changes** keeps showing the folder's own changes.

## Make it your own

**Settings › Loom** opens with **Changelog**, which shows when Loom last changed; **View changelog** lists what's new, newest first. **View diagnostics** helps when something looks off, and its report leaves out names, paths and prompts. The page also covers the layout (grouped by folder or most recent first), the order of sessions within a folder (most recent first, or by status then most recent), what each folder row shows, model aliases, which editor **Open in** uses, repository maintenance reminders, and the agent prompts behind **Ask**, **Fix**, **Fix CI** and the other actions. Loom's folders take the place of OpenCode's session list; under **Worktree sidebar** you can keep both, dock Loom on the right or get OpenCode's own list back while keeping the Sessions pop-up.

## Install

With the [OpenCode V2 CLI](https://opencode.ai/docs/#cli), run:

```sh
opencode plugin add github:koskokos2/opencode-loom#stable
```

Loom needs OpenCode Desktop 2.6. To stay on Desktop 2.5, end the command with `#opencode-2.5` instead.

Enable Loom when Desktop asks, and choose **Sidebar** in its navigation. Press <kbd>Shift+Tab</kbd> in the message box to open Sessions. If you're switching from a local checkout, first remove its path from `plugins` in your global `opencode.json(c)`.

The command follows `stable`, which moves to the newest version on `main` once the full test suite passes. OpenCode checks for a new version on startup and every 24 hours, then installs and reloads it. Desktop asks you to enable Loom again when an update changes its window files. If an update fails to load, the previous version keeps running. Installed Loom without a branch such as `#stable`? Then it stays on that version until you run `opencode plugin update`. To get automatic updates, run `opencode plugin remove github:koskokos2/opencode-loom` and add it again with the command above. Loom's version is the date of its newest [changelog](CHANGELOG.md) entry.

| Requirement                  | Status       | Notes                                                                                                                                                        |
| ---------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| OpenCode Desktop 2.6         | Required     | Works with the app's built-in local server. Sessions on other servers you've added aren't listed.                                                            |
| git on your PATH             | Required     | For branches, git counts, the Git changes panel and background fetch. Merging the base from the sidebar requires Git 2.38 or later.                          |
| GitHub CLI (`gh`), signed in | Optional     | For the PRs tab and pull request panels. Covers repos whose `origin` is on github.com; GitHub Enterprise isn't supported yet.                                |
| Linear MCP server            | Optional     | For **Sprint** in the PRs tab and the **Pull requests** panel. Loom uses the Linear server you've already connected in OpenCode and needs no key of its own. |
| Platform                     | macOS tested | Shortcuts use Ctrl in place of ⌘ on Windows and Linux. So far Loom has only been used on macOS.                                                              |

## Good to know

- **Only git, gh and your Linear MCP server use the network.** Loom runs them with your existing credentials and has no account, server or analytics of its own.
- **Loom never pulls, pushes or prunes on its own.** It fetches each repo every three minutes while OpenCode is focused, and when you return to it, and reads status without taking git's lock.
- **Background work leaves room for you.** OpenCode sends each window's requests over four connections. Loom's automatic reads use at most three, and background refreshes at most two, so creating a session or clicking an action doesn't wait behind a slow GitHub or git. Changes tabs that aren't on screen wait until you show them before reading again. When a read waits more than two seconds, Loom logs what held it up as a `[loom-requests]` warning in the app's console.
- **It tells you when a repo needs housekeeping.** Loom counts each repo's local branches and stashes, checks for piled-up loose objects or pack files and a failed background `git gc`, and notices performance warnings in the output of the git commands it runs. When it finds one of these (more than 300 branches or 50 stashes by default), a reminder stays on screen until you act on it. **Clean up in new session** hands the findings to an agent, which tidies up git's own storage and asks before deleting any branch or stash. A closed reminder returns at most once a day. **Mute** silences that repo until you unmute it in **Settings › Loom › Repository maintenance**, where you can also change the limits.
- **OpenCode's own list is never far.** Press <kbd>⌘⌥L</kbd> (<kbd>Ctrl+Alt+L</kbd>) to switch to it and again to come back to Loom.
- **Old sessions don't stay loaded.** OpenCode gets noticeably slower past about 50 open sessions. Loom aims to keep the 45 you used most recently and unloads idle ones beyond that. It never unloads a session that's open, pinned, waiting or running, or one that might hold text you haven't sent. Unloading doesn't archive anything: the session stays in the sidebar and loads again when you open it.
- **PR and Changes tabs come back.** When a session's tab closes, whether loom unloaded it or you closed it, its PR and Changes tabs reopen with it, with the one you had in front. The PR tab remembers which of its views you were on and where you were in each, and Changes remembers where you were in each of its views, across restarts too.
- **Pins, unread marks and settings belong to Loom.** They survive restarts, but OpenCode's built-in list doesn't see them.

## Development

- Run `bun install` before working on the plugin. Build with the Bun version in `package.json`'s `packageManager`, which CI uses too: other versions generate different code and fail its check of the committed build. To use a development checkout, add its absolute path to `plugins` in your global `opencode.json(c)`.
- `gui/` is the Desktop 2.6.7 window entry. `bun run typecheck` checks it against Rune contract 1.22. Use `bun run dev` to rebuild shared modules, icons, settings text and the Changes renderer as you edit. Desktop loads handwritten `gui/` modules directly. Reopen Desktop to load edits. `bun run build` also refreshes the site's demo assets.
- `bun run build:demo-assets`, which `bun run build` runs too, copies the newest `CHANGELOG.md` date into `package.json` and `gui/plugin.toml` as the version. Don't edit it by hand.
- The **Test** workflow checks the packed plugin on Linux, macOS and Windows. Nightly runs and manual runs with **Advance stable after verification on main** promote the tested `main` commit only if it's still current and all checks pass. From Monday to Saturday, the nightly run skips the tests when `stable` already has the latest `main` commit. Each promotion creates a `stable-YYYYMMDD-<short SHA>` tag with the SDK version and verification link.
- Run `bun run test:parallel` for the unit, integration and contract tests, and `bun run test:e2e` for the Changes page's Playwright tests (run `bunx playwright install chromium` once first). CI runs both on every push and pull request. [`tests/README.md`](tests/README.md) explains the layout and how to check a refactor against the suite.
- The plugin's internal id is still `opencode-worktree-sidebar`, its original name. OpenCode stores pins, unread marks and settings under that id, so changing it would reset them. It also appears in the RPC routes, such as `/api/rpc/opencode-worktree-sidebar/<method>`.
- `bunfig.toml` limits installs to package versions at least a week old, for networks whose npm registry rejects very recent ones.
- The site lives in `docs/`. `bun run build:demo-assets` refreshes its Changes styles, icons and dialog strings from the plugin source, and renders `CHANGELOG.md` into `docs/changelog.html`; the normal build and Pages deployment also run this step. `docs/host-ui/` contains OpenCode's MIT-licensed dialog, button, and text-input styles from revision `92f399384e`. Compare those with the host when updating the Desktop version used by the demos. README screenshots in `docs/readme/` are captured from the site's demos.
