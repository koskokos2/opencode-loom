# Changelog

Changes are listed by the day they land on `main`, newest first.

## 2026-12-23

- **Approve** and **Request changes** ask you to look at commits that arrived since you opened the PR.
- Pushing, **Commit & Push** and the rocket stop before a feature branch would land on the default branch.
- **Comment on PR** and **Viewed** work in **Git changes** on macOS. **Fix** works in a fork’s clone.
- **Inbox** counts review requests from launch, stays current and offers **Retry**.
- Fixed **Delete worktree** deleting other worktrees inside it or failing with submodules, and files lost when discarding, stashing, switching, pulling or rebasing with untracked or ignored files such as `.env`. **Pull** brings in exactly the commits it checked.
- Fixed PR comments and unsent drafts being lost, sent twice or misplaced, and older comments unloading mid-read.
- Fixed Enter acting on a different item when a list refreshed, Desktop 2.5 actions reaching the wrong PR, and copied code picking up extra lines.
- Fixed PR lists and **Sprint** hiding PRs when GitHub fails, refuses a repository or a folder gets its remote later.
- Fixed **After archiving the open session** being ignored with several tabs, and **Draft** taking the cursor mid-typing.

## 2026-12-22

- On macOS, PR changes use a matching local clone and follow new commits, waiting behind **New commits** while you select or write. PRs open faster.
- Folder **Pull**, **Push** and other Git actions run in the background, with a retry or fix when they fail. The rocket runs your commit hooks and signing.
- Unread failed sessions are red. Sessions waiting for you are marked even while the window uses another server.
- **Fork** from any message, search folders in **Move**, and **Update and review** a checkout that’s behind its PR.
- Hover a draft in the sidebar or **Sessions → All** for **Close draft**. Sidebar PR icons show reviews, checks and commits behind base.
- Fixed **Discard** and **Stage** reaching an outer repository, outdated diffs staging the wrong lines and damaged non-UTF-8 files.
- Fixed PR comments landing on the wrong line, queued merges using another PR’s title, lost replies, stuck sidebar filters, missing sessions and stale Git counts.

## 2026-12-21

- Removed **Agent activity** previews and **Since I last looked**, with their setting and saved checkpoints. Marks and folder icons adapt to available space.
- On macOS, PR tabs and **Git changes** match Desktop 2.5: a fixed PR header, blockers with fixes, the thread bar, 2.5’s buttons and syntax colours, and toasts with **Undo** or **Fix in new session**.
- Loom’s settings have their own **Loom** page in Settings again.
- Write, edit and polish PR comments inline; reply drafts survive incoming replies. Long discussions show avatars. **Attach** adds a removable chip.
- **Commit**, **Push**, **Commit & Push** and routine reviews run directly. The rocket checks overlapping edits. Discards and push retries still ask.
- Right-click sessions in **Inbox** or **History** for actions, or Linear tickets in **All** for linked PRs.
- Fixed **Sessions** sizing, lost searches when switching tabs and stale sidebar counts after external changes. Local Git checks start at launch and repeat while focused.
- Fixed PR previews losing your place, wrong source counts and **Git changes** keeping comparisons across checkouts. Verified GitHub reviews survive a failed clone.

## 2026-12-20

- **Fit Sidebar** is the default. **Filter** restores idle counts and inline ages. Right-click for **Recent searches** and activity filters.
- Stage files, hunks and lines directly. **Stage all** shows progress. **Draft** fills the message immediately. **Inbox** can retry drafting alone.
- Review from the PR header, use **Reply & resolve**, quote threads with **Attach** and open check logs. **Mark all read** offers **Undo**.
- Sidebar menus restore the 2.5 text labels and order. Hold Option for alternate folder actions. Find **New worktree** in **Loom commands**.
- **Sessions** restores hover actions, recent folders, searchable aliases and arrow navigation in **PRs**. Click timers for **Agent activity** or browse group icons by category.
- **Archive** and **Unarchive** offer **Undo**. Move sessions to existing folders, pull, switch branches and merge clean checkouts directly. Open files from **Git changes** and PR threads.
- Fixed title scrolling, untracked counts, **Git changes** sizing, comparison bases and startup, keyboard navigation and **Review PR in Loom** process selection.

## 2026-12-19

- Restore one or all **Hidden folders** and check the current **Sessions shortcut** in Loom’s plugin settings.
- Fixed the default **Sessions** shortcut moving focus or closing search while you were choosing an input method candidate.
- Fixed tabs closing above the 45-session target when you cleared the composer, then attached a note without typing again.
- Fixed lost Git replies appearing as failures. **Result unknown** in **Inbox** lets you check what happened before retrying and choose **Dismiss notice** afterward.
- Fixed **Inbox** still showing **Awaiting your reply** on a checked-out PR after you resolved the thread.
- Fixed the macOS **Review PR in Loom** Quick Action sending a shortcut after copying failed or while another app was in front. Replace the installed action to update it.

## 2026-12-18

- In Desktop 2.6.4, click ✱ to inspect the **Last agent turn**, stage lines and confirm commits. Jump from threads to PR diffs, mark files **Viewed** and comment on code.
- **Fit Sidebar** restores the tree and keyboard navigation after resizing. **Search sidebar** opens Desktop’s search when hidden.
- Create, group or remove worktrees. Confirm Git actions, inspect failures in **Inbox** and restore backups from **Git activity**. Review cleanup drafts in **Repository maintenance**.
- Click a timer for **Agent activity**. In **Inbox**, compare overlapping edits, snooze alerts and review commits with **Since I last looked**.
- Combine filters in **All**, run **Loom commands** or reference a **History** match in a draft. Customize **Model aliases** and **Agent prompts**. Check session counts in **Diagnostics**.
- Review **Pull requests** with or without checkout. Jump between files in **Threads**, reply, resolve, commit suggestions, prepare a **Fix** draft, rerun checks and submit reviews. Track pending merges in **Inbox**.
- Fixed **Sprint** missing linked PRs while Linear connects, showing stale tickets after switching accounts or signing out, and accepting a cancelled sign-in.

## 2026-12-15

- **Inbox** groups Git failures by folder and action. Review staging, retry drafting, inspect commit errors or retry just the push.
- **Merge** retries GitHub server errors at the reviewed revision. **Inbox** tracks queued, automatic and unconfirmed merges until GitHub confirms the result.
- Choose **Re-run failed** or **Re-run all** beside **Fix CI** on a pull request.
- Resolved threads and read comments start collapsed with a preview. **Resolve** and **Unresolve** now show progress and update immediately after GitHub confirms.
- Fixed the rocket pushing edits staged while it drafted. It now checks the branch, revision and staged snapshot and asks before shipping overlapping agent edits.
- Fixed **Full width** sharing a shortcut with **Commit & Push**. Use <kbd>⌘⌥F</kbd> or <kbd>Ctrl+Alt+F</kbd> to expand the panel.
- Fixed terminal windows flashing on Windows each time Loom ran `git` or `gh` in the background.

## 2026-12-14

- **Inbox** replaces Active. Snooze updates or jump to blockers. **Since I last looked** compares commits, files and PR status across visits.
- **Search Loom** finds sessions, worktrees, PRs, Linear tickets and history. Combine filters or type `>` for commands.
- **Pull requests** shows each sprint PR's Linear ticket title and groups PRs by ticket. **Hide idle folders** keeps folder groups together.
- Preview **Agent activity**, compare overlapping edits and **Move** a session to a new worktree. Drafts and sessions with unknown draft state stay loaded.
- **Git activity** groups agent, terminal and Loom actions by day. Preview staged, unstaged and untracked changes separately before restoring a backup.
- **Approve** and **Request changes** verify the reviewed commit and preserve interrupted summaries. **Git changes** failures show one line, with **Show details** for the full output.
- Install verified builds from `#stable` or development updates from `#main`. **Diagnostics** reports session counts, request delays and compatibility without names, paths or prompts.
- The rocket beside **Draft** in **Git changes** stages everything, drafts a message, then commits and pushes.
- Hover a spinning **Refresh** in the PR lists to see what it's still waiting on, such as checks or Linear lookups.
- Toggle the side panel's **Full width** with <kbd>⌘⇧↵</kbd> from anywhere, including while reading diffs.
- Fixed the **Sprint** list's refresh spinning forever when a Linear call stopped answering. Calls now time out after 30 seconds.
- Fixed re-run PR checks briefly showing as all passed. They show as running until GitHub lists the new jobs.
- Fixed worktree base branches that track the default branch, such as `worktree/alpha`, prompting to group their folders.

## 2026-12-13

- Code in **Git changes** and PR review threads now uses OpenCode's own highlighter and colours, matching the app's diffs. JSX, TSX and over 190 languages are highlighted.
- Fixed **Stash, pull and reapply**, **Stash, switch and reapply** and **Merge** leaving edits in the stash when git couldn't stash everything. Your changes now stay in place.
- Fixed **Changes** for a folder inside a repository. It lists the whole repository, as the sidebar count does, while **Discard all changes** still affects only that folder.
- Fixed staging part of a multi-line replacement writing the new lines in the wrong order.
- Fixed PR lists breaking on unreadable GitHub replies, older comments not asking you to sign in to `gh`, and the **Sprint** list stopping early when GitHub failed.

## 2026-12-12

- Group folders across repos in the sidebar. Loom suggests groups when branches share a name.
- Review PRs beside a sortable list in the new **Pull requests** panel. Each session remembers your filters and where you left off.
- Edit or delete your own comments and close or reopen PRs from the PR panel.
- Search **History** by project or partial word. Sessions with all your search terms in one message come first.
- Recall your last 100 sidebar searches or hold <kbd>⇧</kbd> when opening a session to keep your search.
- **Full width** now works on every side panel tab, including terminals. Each session remembers your choice.
- See when Loom last changed at the top of **Settings › Loom**, and open the changelog from there.
- Fixed new sessions and other clicks stalling while GitHub was slow, incorrect PR links in the sidebar, and unresponsive checkboxes in older PR comments.

## 2026-12-11

- Review several PRs alongside your local changes in separate tabs, even for repos you haven't cloned.
- A PR's blue dot now means someone is waiting for your reply. Filter review threads by whose turn it is.
- Commit suggested changes, tick checkboxes and re-run GitHub Actions directly from the PR panel.
- Move a session to another folder, even while it's running. Loom waits for the current step to finish.
- Jump to sidebar search with <kbd>⌘⇧F</kbd> (<kbd>Ctrl+Shift+F</kbd>). **Clear sidebar search** controls how long your search stays after opening a session.
- **Fix in new session** now covers failed worktree and PR actions, staging and discarding changes.
- Fixed long diffs showing outdated lines after small edits.

## 2026-12-10

- Rows in the PRs tab and the **Review PR** picker show the same PR icon and status dot as the sidebar, plus when the PR was last updated.
- **Review PR** checks the PR out in the folder. Hold <kbd>⇧</kbd> or turn on **No checkout** to open it beside the current branch instead. If the folder has uncommitted changes, Loom asks before discarding them.
- ✱ and **Changes** always open on the folder's current uncommitted files.
- The blue unread-comments dot only appears on PRs you opened.

## 2026-12-09

- Loom keeps the 45 most recently used sessions loaded and unloads the rest, so OpenCode starts faster. The open session and anything waiting or running stay loaded.
- PR and Changes tabs reopen with their session, on the same view and scroll position, even after a restart.
- New **Session order** setting can sort sessions by status: waiting first, then unread, then running.
- **Hide idle folders** can now ignore uncommitted changes and commits to push.
- Reviewers who still owe a code owner review show a lock. Individual reviewers are listed before teams.

## 2026-12-08

- Loom warns when a repo needs housekeeping, such as too many branches or stashes or a failed `git gc`, and can hand the cleanup to an agent.
- Changes can show a PR's commits straight from GitHub without checking it out.
- Hold <kbd>⌥</kbd> (<kbd>Shift</kbd> on Windows and Linux) in a folder's menu to swap in alternate actions. **Discard changes** keeps a named stash as a backup.
- When a Git action fails, **Fix in new session** hands it to an agent.
- Switching branch or pulling with local changes can stash, run and reapply them.
- Pushing from a fork's PR checkout sends commits to the fork's branch when the author allows edits.
- ↑ and ↓ counts on a fork's PR checkout compare against the PR's latest commit.
- Install with `#main` to get updates automatically.

## 2026-12-07

- New **History** tab searches what was said in your sessions, using OpenCode's full-text index.
- New **Activity strip** setting shows a mark per session, a count per state, or nothing.
- Spinners in the sidebar now turn in step.
- More choices for sessions per folder: 15, 25 and 30.
- Hover a PR's author for details, like reviewers.
- Starting a session from the pop-up puts the cursor in its message box.
- The behind-base dot moves into the PR hover card when the branch has a PR, and no longer shows on branches that track `origin/main`.
- **Hide idle sessions** always keeps the open session visible.
- Fixed bot comments being tagged as warnings because of text quoted further down.

## 2026-12-06

- Merge the base branch into a folder from its menu. A dot shows when a branch falls behind.
- **Update branch** in the PR panel when the PR is behind its base.
- Changes shows images side by side, by swipe or by onion skin, and handles Git LFS files.
- Changes can show just the agent's last turn, and you can ask the agent about a whole file.
- New **Sprint** list in the PRs tab shows the current sprint's Linear tickets with open PRs.
- Delete worktrees from the sidebar.
- Git status refreshes more often for busy folders and less for quiet ones, with a new **Git status** settings page.

## 2026-12-05

- **Reveal in Finder** in the folder menu.
- Choose which Sessions tabs are visible. Loom remembers your choice.
- Changes stays responsive with very large change sets.
- After a Git action, only that folder's counts refresh.

## 2026-12-02

- Activity strip under the search lists every session that's waiting, running or unread, plus your open PRs.
- A colored dot on each PR icon shows whether the PR is ready to merge, blocked, or waiting on checks or replies.
- PR panel: mark files as viewed, request changes, read the description, and open a PR by pasting its link.
- Rewrote the default agent prompts. Loom flags a prompt you edited when its default changes.
- Fixed folders counting hidden and globally pinned sessions when deciding whether they're idle.

## 2026-12-01

- Comment on lines and approve a PR from the PR panel.
- Select diff lines to **Explain** them or copy them with <kbd>⌘C</kbd>.
- File icons in Changes, a file tree filtered by the current view, and a copy path button.
- Edit the prompts behind **Explain**, **Ask**, **Fix** and the other agent actions.
- Choose which editor **Open in** uses.
- Fixed horizontal scrolling in Changes.

## 2026-11-30

- Settings page with model aliases, background fetch and other options.
- **PRs** tab and a pull request panel with live review comments, plus **Fix** and **Ask** to hand a thread to the agent.
- PR icons on folders.
- Shortcut hints in the Sessions pop-up.
- Folder names and shortcuts work on Windows and Linux.
- The sidebar keeps its scroll position when it reloads.

## 2026-11-28

- First version: sessions grouped into one folder per git worktree, with branch and ↓ ↑ ✱ counts, status marks for waiting, running and unread sessions, the <kbd>⌘⇧E</kbd> Sessions pop-up, and a Git changes panel for reviewing and staging.
