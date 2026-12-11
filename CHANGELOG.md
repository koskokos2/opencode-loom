# Changelog

Loom installs from `main`, so there are no version numbers. Changes are listed by the day they landed, newest first.

## 2026-12-11

- Move a session to another folder from its right-click menu. A running session moves after its current step.
- <kbd>⌘⇧F</kbd> (<kbd>Ctrl+Shift+F</kbd>) jumps to the sidebar search. <kbd>↑</kbd> and <kbd>↓</kbd> move through the matches and <kbd>↵</kbd> opens one.
- New **Clear sidebar search** setting keeps your search for a while after you open a session, or never clears it.
- **Fix in new session** now also covers worktree and pull request actions, staging and discarding. The agent gets a report of what you asked for, the folder's state before it and the command output.
- Code owner locks on reviewers now come from the base branch's `CODEOWNERS` and its branch rules, so they also mark owners GitHub isn't currently requesting.
- The line you're reading in Changes stays at the top while diffs load or the agent edits the file, and each view remembers its own place.
- The PR panel header is shorter: the PR number, refresh and expand buttons sit at the end of the title, and the branch and author lines share one line when they fit. On a narrow panel the title keeps to three lines, tabs show icons with counts, and reviewers shrink to a count per status that opens the full list.
- Fixed **Expand** on the PR and Changes panels not widening them on OpenCode versions that can't hide the conversation.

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
