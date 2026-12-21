# Loom for OpenCode

[![Works with OpenCode](https://opencode.ai/brand/badges/opencode-works-with-a-dark-20.svg)](https://opencode.ai)

## Desktop 2.6.4 development checkout

Loom targets Desktop **2.6.4** (GUI contract **1.22**). Add the checkout directory to `plugins` in your global OpenCode config, removing any other Loom entry first. Desktop reads `gui/plugin.toml` and the CommonJS files beside it directly. Use the frozen `opencode-2.5` branch for Desktop 2.5.

Desktop can ask for permission again when the checkout changes. The package entry alone worked in cold and warm macOS tests. If Desktop skips the GUI, a fallback is to keep the server entry and link the trusted checkout’s `gui` folder as `plugins/loom` under Desktop’s data directory.

To remove Loom, quit Desktop, remove its `plugins` entry and any fallback link you created, then restart Desktop and any separately running OpenCode server. To roll back, restore the previous checkout and config together. Keep a backup of your profile before upgrading.

- Choose **Sidebar** in Desktop navigation. Loom defaults to **Fit Sidebar**, hiding the built-in session list. To change layouts, right-click the filter beside search or use **Settings → Extensions → Plugins → Loom → Worktree sidebar**. With **Tabs → Side**, choose **Fit side tabs**.
- Click the filter beside search to adjust idle sessions and folders. Right-click the filter or press <kbd>⌥↵</kbd> with it focused for **Sidebar actions**. **Fit Sidebar** keeps **New session**, **Search sessions**, **Automations** and **Settings** there.
- Open **Settings → Extensions → Plugins → Loom**. In **Agent prompts**, choose an action, edit its instructions and **Save**. **Reset to default** previews the current wording. Saving a reset asks before replacing custom instructions. **Cancel** keeps the saved version. Changes views pick up new instructions and **Show polish wand** when reopened. You can also toggle **Show Sprint in Pull requests** and **Scroll long session titles on hover**.
- **View diagnostics** shows session, draft, folder and request counts, the last completed fetch and successful PR read, GitHub quota when available, sidebar setting and Desktop and plugin SDK versions. **Refresh** checks again. **Copy diagnostics** omits names, paths, credentials and prompts. **View changelog** shows the eight most recent entries.
- Hover over a long session title in the sidebar or **Sessions → All**. After a short delay, the title slides to the end, pauses and slides back. Moving away restores the original label. Turn off **Scroll long session titles on hover** or enable reduced motion to keep titles still.
- A faded edge means more items are out of view. The fade clears when you reach that end of the list. This also works sideways for project filters in **History** and folder icon categories.
- **Hidden folders** restores one folder or all of them. **Sessions shortcut** shows the current binding. To change it, search for **Loom: Sessions** in **Settings → Shortcuts**.
- Above 45 local session tabs, Loom can close the least recently used idle tab after observing its composer cleared or submitted and empty. Active, pinned, busy, waiting and unknown tabs stay open. Adding a note or file after clearing the text protects that draft again. Loom records visit times, never composer contents. Desktop exposes attachments only for the active composer.
- In a very short window, Loom makes room for native navigation. Enlarge the window to restore your fitted tree and search. Keyboard focus can move to the filter when the native list disappears.
- Choose **Keep OpenCode list below** for screen readers and other plugins' footers: fitting the tree can hide controls that remain in the accessibility tree. **Show OpenCode list** restores native navigation. Press <kbd>⌘⌥L</kbd> to switch to native navigation and again to return to **Fit Sidebar**.
- With top tabs, use **Dock on right** (<kbd>⌘⌥R</kbd>) in windows at least 900 points wide. Open the searchable Sessions picker with <kbd>⌘⇧E</kbd> or <kbd>Shift+Tab</kbd> in the composer. On Windows and Linux use Ctrl and Alt for ⌘ and ⌥.
- While choosing an input method candidate in the composer, sidebar search or a Sessions filter, finish or cancel composition before using the default **Sessions** shortcut. In filters, this protection also covers single-letter shortcuts with Command (Ctrl on Windows and Linux) plus Shift or Option (Alt). Other remappings use Desktop’s global shortcut handling.
- Press <kbd>⌘⌥S</kbd> (<kbd>Ctrl+Alt+S</kbd>) to focus **Loom: Search sidebar** and select the current query. This also works in the right dock. When the field is hidden, the shortcut opens Desktop’s **Search sessions**. Desktop keeps <kbd>⌘⇧F</kbd> for its own search.
- Search local session titles, folders, groups, branches or a checked-out pull request by number, such as `#17`. Search reaches beyond **Sessions per folder**, including up to 400 recent root sessions from the local server. Pick a result with the arrows and Enter. Use **Shift+Enter** to keep the search. Press Up in an empty search to recall the last query, or right-click the filter and choose **Recent searches** to browse or clear the last 100 distinct searches. Adjust **Clear sidebar search**, ordering and **Activity strip** in Settings.
- In the sidebar or **All**, drag a folder icon onto another folder or group, including a collapsed group. Click the name to fold a folder or group. A folded group shows its name, repositories and activity. Drop a folder icon on a session to remove it from its group.
- Click a group to collapse or expand it. Right-click for **Edit** or **Ungroup**. Right-click a folder for **Add to group** or **Remove from group**. Drag it onto another group to move it. Browse icons by category or search across all categories. Hover the preview for member paths.
- A warning or blue dot beside **Show more** flags waiting or unread sessions below the limit. After expanding one page, choose **Show less** to restore the original limit. If a title search finds nothing, **Search history** carries the query over to History.
- **Suggest folder groups** offers to group folders on a shared branch across repositories. It skips default branches and branches tracking them. **Dismiss** hides that suggestion by branch name; use **Reset dismissed** in Settings to bring suggestions back.
- **Filter** shows how many sessions and folders qualify as idle. Pick an age from **Now** to **30d** to enable **Hide idle sessions**. **Ignore uncommitted changes** and **Ignore commits to push** each enable **Hide idle folders**. The panel stays open as you adjust it. **Reset** clears filters and keeps your chosen age. Typing a search includes idle items again.
- Right-click the filter and choose **Filter by activity**, or click an activity count, to show just waiting, running or unread sessions. Choose **Show all** or click the count again to clear the filter.
- Hover over a sidebar session for **Agent activity**. Move into the card to use its controls or click the timer or mark to pin it. A pinned card stays open when the run finishes. Press <kbd>Esc</kbd>, click outside or use **Close** to dismiss it. From **All** or a session menu, the same details open in a dialog.
- The activity strip folds marks into counts as the sidebar narrows, keeping waiting sessions separate longest. A count of one opens that session and clears the activity filter. A larger count filters the sidebar. The folder icon grid fits as many columns as the dialog allows.
- **Agent activity** shows observed tools, task progress, usage and active subagents. Expand **Files reported this run** to see paths. Long lists scroll inside the card so its controls stay visible. Choose **Changes** for the working copy or **Open request** to reach a waiting subagent. Tracking covers steps seen in this window. Choose **Click only** or **Off** under **Agent activity previews**.
- Enable **Show last activity time** to see how recently idle sessions ran in the sidebar. **All** shows these times by default. Click a PR icon in the activity strip to open the PR. When grouped, click the count for a list of open and draft PRs on visible local branches.
- When two sessions edit the same file in one worktree within ten minutes, choose **Compare edits** from the notification, folder warning or **Inbox**. The preview uses last-turn diffs when available. Shared checkouts can include both sessions’ edits in either diff. **Move** lets you continue in another worktree.
- Hover a folder for **+** or a session for **Archive**. Global pins sit above a divider. Click a pin to unpin. Right-click a session or its activity mark for **Changes**, read status, pins and session actions. Right-click an activity count to pick a session or a PR mark to open the PR or copy its link or branch name.
- Restore folders from **Sidebar actions → Hidden folders**. **Refresh Git status** discovers worktrees added or removed outside Desktop. Opening **Sessions** also checks for changes, at most once every 30 seconds.
- The **Sessions** popup is up to 480 points wide and adjusts to the window height. Switch tabs without losing each tab’s search. Closing the popup clears those searches. Use the keyboard icon to show shortcut hints again and the eye to choose visible tabs. Hover a **History** result to reveal its preview arrow. **Copy link** sits beside the PR title. **Copy path** on a thread includes the line number for current comments.
- Right-click a session for **Pin** within its folder or **Pin globally** above all folders. **Agent activity** comes first when previews are on. In **All**, press <kbd>Shift+Enter</kbd> in search for the highlighted session’s menu. **Archive** takes effect immediately. **Undo** reverses it, including in **History**, where you can also **Unarchive**. In **Move**, choosing an existing folder moves the session directly. **New worktree** asks first. File edits stay in the original folder. A running session moves after its current step. Loom checks for a pending move and verifies the original location before submitting.
- In **Sidebar actions → Model aliases**, use **Add alias** or **Edit alias** to search models, select a reasoning level when available and name the choice. You can also save the composer’s current model, reorder aliases or delete one. **After creating a session** controls whether Loom asks for an alias, opens Desktop’s model picker or uses the default. Search aliases and press Enter to choose one. Without aliases the alias step is skipped.
- **Don't ask again** remembers separate choices for the sidebar and popup. To override, Option-click the folder’s **+**, or use **Choose alias** or <kbd>Shift+Enter</kbd> on **New**. Turn off **Don't ask again** before choosing to forget that location’s preference.
- Use <kbd>Tab</kbd> and <kbd>Shift+Tab</kbd> in the Sessions search fields to cycle through visible tabs. On Desktop 2.6.4, <kbd>⌘1</kbd> through <kbd>⌘5</kbd> jump to specific tabs and <kbd>⌘W</kbd> closes Sessions.
- Press the Sessions shortcut again to close the popup. Use <kbd>⌘F</kbd> to select the current query and <kbd>⌘⇧.</kbd> for **Visible tabs**. Right-click a result or press <kbd>⌘.</kbd> for its actions. In **Inbox** and **History**, the menu includes the session’s actions when it’s in the local list. **Snooze** opens just the timing options.
- Right-click the filter and choose **Loom: Sessions**. The separate magnifier appears only in the titlebar of narrow windows. In **All**, combine filters such as `repo:tools branch:retry is:unread`, `has:changes has:unpushed` or `pr:ready #17 @reviewer`. Use `pr:failed` for failed checks. Plain text also searches indexed history. Escape clears the query, then closes the popup.
- **Search Loom** opens **All**. Choose **Loom commands** or type `>` for tab shortcuts, Git status refresh or a new session scoped to a folder (`> new repo:tools`). Folder results open their menu. PRs open in Loom when a local session is active. Tickets open in Linear. Right-click either to copy its link, or choose a linked PR from a ticket’s menu to open it on GitHub.
- **New** lists folders by most recent session activity. Search by path or branch. Hover a folder to see its full path and replace the activity count with **+**. Right-click for the same folder menu as the sidebar.
- In **PRs**, use ← and → with an empty search to switch lists. Use ↑ and ↓ to move through results and Enter to open the highlighted PR. Right-click a PR here or in the side panel to open it on GitHub, copy the link or branch name, or visit a linked ticket. When signed out, copy `gh auth login` to run in your terminal.
- Switch between **All** and **History** beside the search field. **History** uses OpenCode’s experimental `sqlite_fts` index. If it’s disabled, **Copy setting** copies the config entry. Filter by project, choose **Best match** or **Newest**, preview an excerpt or right-click to reference it in the current composer.
- **Inbox** (<kbd>⌘⌥I</kbd> or <kbd>Ctrl+Alt+I</kbd>) groups session activity, overlapping edits, unpushed commits and PRs. The badge counts **Needs you**. Press <kbd>⌘⌥N</kbd> or <kbd>Ctrl+Alt+N</kbd> to cycle through those items. **Snooze** or <kbd>Shift+Enter</kbd> hides an item until tomorrow, an update or the end of running checks. Choose **Snoozed → Restore** to bring it back. Unpushed work opens **Git changes**. PRs open beside the current local session.
- Choose **Since I last looked** from **Inbox** or right-click a session, folder or PR search result in **All**. Loom saves the last observed Git state when you switch sessions. **Save checkpoint** sets a new starting point. Compare committed files, see the working-copy count separately and **Resume session**. The latest 100 checkpoints stay local.
- Click ↓ to pull, ↑ to push or the base dot to merge. Right-click a folder for **Changes**, **Review PR**, **Reveal in Finder**, **Switch branch** and **Git activity**. Hold Option while opening the menu to swap in **Discard changes**, **Copy PR link**, **Copy path** and **Rebase** in place of **Merge**. The merge row appears when Git reports a separate base comparison. Desktop requires `workspace-write` for **Open in editor**.
- In **Sessions → All**, type `> new worktree`, `> copy branch name` or `> git status and setup` and choose the folder. Add `branch:` or `repo:` to narrow the results. **Refresh Git status** stays on the filter’s right-click menu.
- **Push**, **Pull**, choosing a branch in **Switch branch** and integrating the displayed base normally run directly. Loom asks before changing a checkout with an active agent, stashing for a merge or rebase, rebasing already-pushed work or discarding changes. If the displayed target changed, review the updated plan. **Run in background** leaves Git running. Reopen output from the folder menu or inspect failures in **Inbox**. When local edits block a pull or switch, Loom offers to stash, retry and reapply while keeping a backup.
- **Discard changes** moves this folder’s staged, unstaged and untracked changes into a named stash. Open **Git activity** to search the reflog and Loom’s recent actions, filter by **Backups** or **Failed**, and inspect each part of a backup. **Restore** reapplies it with the index intact. A busy, dirty or changed checkout offers **Restore in new worktree**. Either way the stash stays in Git.
- **Fix in new session** opens an editable draft with the failure report. **Repository maintenance** lets you check a repository, adjust branch and stash limits, mute reminders or prepare a cleanup draft. Review drafts before sending, especially when Git output contains sensitive information.
- **New worktree** starts at the current commit with a detached HEAD. Create a branch before committing. **Delete worktree** is available on linked checkouts. Loom checks for active sessions, keeps existing branches and archives the worktree’s sessions after removal. Deleting local edits requires a separate confirmation.
- Loom starts checking local Git status when the window opens, then checks the current folder every 10 seconds, other active folders every 20 seconds and idle folders every minute. Checks pause when the window loses focus and resume on return. Edits and pushes from a terminal show up on the next check. Right-click the sidebar filter and choose **Refresh Git status** to check now.
- **Git status and setup** shows check timings and file watcher details. Expand **Optional Git optimizations** to copy the watcher and untracked-file cache commands. Loom leaves your Git config unchanged. Changes pushed elsewhere need a fetch. Under **Fetch in the background**, choose one, three or ten minutes, or **Off**. Fetching starts after Desktop reports window focus and pauses on blur.
- In **Open folder in**, keep **Choose each time**, select an installed app, or choose **Off**. **Automatic** uses Cursor, then VS Code, and hides the action if neither is installed. Finder reveals the selection. Terminals are offered for folders only. Desktop 2.6.6 on macOS omits WebStorm from its app list. An unavailable saved app falls back to the chooser.
- Press <kbd>Alt+Enter</kbd> in sidebar search to carry the query into **History**. In Sessions, use the same keys or the text search and magnifier buttons to switch between **All** and **History**. A trailing space makes the last word exact. **History** starts on **All projects** each time you open Sessions. Click a project or cycle with <kbd>Alt+P</kbd> and <kbd>Shift+Alt+P</kbd>. For a narrow search, **Search all projects** shows how many full matches you can find across projects.
- At the end of a History query, press <kbd>→</kbd> to preview the selected conversation. Long messages show excerpts around the match. Choose **Show full messages** to read them in full. Press <kbd>←</kbd> or Escape to collapse the preview. Right-click or press <kbd>Shift+Enter</kbd> to insert a reference at the cursor, archive or unarchive the result, or manage a listed session.
- Open **Pull requests** from the sidebar menu. A new session starts on **Sprint** if Linear is configured and enabled, otherwise **Mine**. **Open in panel** on **PRs** carries over your source and search. Both views share results. The Sprint gear opens **Linear account and teams**. While a visible Sprint list waits for Linear MCP, Loom retries discovery for up to 15 seconds. When you return to the window, Loom rechecks the connection before reusing a recent Sprint result.
- Combine **Mine**, **Review requested**, **Sprint** and **Activity** (visible local branches). **Priority** groups each PR once under **Needs you**, **Ready to merge**, **Waiting** or **Draft**. Collapse any group or sort by **Newest** or **Oldest**. Search by title, author, branch, number, repository or ticket. Paste a GitHub PR link and press Enter to preview it across sources. Only sources containing that PR count it.
- Select a card to read the PR. In a narrow panel, use the back arrow to return to the list. In a wide panel, drag the divider or focus it and press Shift+Left or Shift+Right. **Open in tab** keeps a PR beside your local session without switching branches. The sidebar PR icon, **All**, **Inbox** and **PRs** also open these tabs. Use the GitHub icon to open the original page. Without a local session, PR links open GitHub.
- The underlined PR tab is active. Counts show unresolved **Threads**, read progress in **Conversation** and passing **Checks**. Narrow panels show icons with the counts. Click the branch to copy its name or a comment’s age to open it on GitHub.
- A new PR view opens on **Threads**, with **Waiting for you** on your PRs and all open threads on other PRs. Toggle **Waiting on others** and **Resolved** independently. Collapse individual threads or load **Earlier replies**. If a refresh moves a visible thread to another group, it stays visible until you change the filters.
- In a wide **Threads** view with multiple files, select a filename to jump to its first visible thread. **Hide files** and **Show files** remember your preference across restarts.
- After you reply, resolve a thread or post a line comment, Loom refreshes the PR and its checked-out branch so **Inbox** reflects who needs to respond.
- In **Conversation**, read comments and your own comments start folded. Expand them to see the text and actions. **Mark all read** covers the loaded comments and offers **Undo**. Choose **Older comments** for earlier comments and reviews. Each PR preview remembers its section and reading position independently of other previews and separate PR tabs. After restart, Loom brings a previously visible comment or reply back into view when available. Its exact position can change. Reload older pages when reopening Desktop.
- **Attach** adds a removable chip for a comment or thread to the composer without sending it. Your reply draft stays open when new replies arrive. **Reply & resolve** checks for new replies before posting yours. If posting succeeds but resolution fails, refresh and resolve the thread separately. Resolved threads start folded.
- Your own PR dots show blockers, unread comments, running checks, waiting or readiness. On other people’s PRs the dot shows the review decision.
- Hover over a reviewer for their status, dismissed approvals and team details. In narrow panels, hover over **Reviewers** for a summary or expand the list. A lock marks an outstanding code owner review. Reviews without write access are counted separately. GitHub avatars appear in **Conversation** and **Threads**, including long discussions and reviews spanning multiple files. Initials appear when an avatar is unavailable. The header flags conflicts, failed checks, required reviews and how far the branch is behind its base when GitHub reports it.
- **Threads** flags new replies after the first visit. **Mark seen** clears these flags across views. Review the original lines and suggested changes inline. Descriptions and comments show GitHub alerts, task lists, mentions, issue numbers and commit links. The reader opens HTTPS links to GitHub. **View image** loads standalone images from GitHub attachments, user images and raw content on demand. Long comments are shortened at 64,000 characters.
- **Comment**, **Reply** and **Edit** open an editor in the PR panel. Use <kbd>⌘↵</kbd> to submit. **Cancel** keeps up to 30 drafts in this window. **Discard draft** clears one. Loom asks before deleting a comment or replacing an unfinished edit. Checking tasks and resolving or reopening threads take effect directly. Review actions recheck the GitHub account and PR revision before submitting. If a request loses its response, refresh before retrying.
- **Commit suggestion** writes to the PR branch on GitHub when you have permission and the original lines still match. For a fork or outdated suggestion, inspect the diff and use **Ask** or **Fix**. **Ask all** and **Fix all** use the visible open threads. **Fix CI** and **Fix conflicts** prepare a draft for the current review. Fixes require the matching checkout and revision. Check the draft before sending: it can ask the agent to commit and push.
- Click the file count to open **#number changes**, or click a thread’s file path to jump to its file and line. Outdated threads open at the file. GitHub can omit patches for binaries and large files. Use **Source** to select a matching local clone and browse individual PR commits without switching branches. Loom checks the PR revision, fetches missing commits and falls back to GitHub if the comparison fails. Viewed marks and line comments remain available when Loom can verify the PR and account. **Refresh** retries the selected source.
- Choose **Review PR** from a folder menu or an open PR. Search by title, number or GitHub PR link. The shortcut <kbd>⌘⌥⇧E</kbd> or <kbd>Ctrl+Alt+Shift+E</kbd> opens the picker and reads clipboard text once to prefill a GitHub PR URL. This needs `clipboard-read`. You can type a link if clipboard access is denied.
- On macOS, **Settings → Plugins → Loom → Review PR in Loom → Install or replace** installs or updates the optional Quick Action directly. It accepts a GitHub PR link or `owner/repo#123`, copies the canonical HTTPS link and checks the frontmost app even when several OpenCode processes are running. If copying fails, it stops. Keep the default shortcut. If macOS blocks the keystroke, press <kbd>⌘⌥⇧E</kbd> in OpenCode yourself. Automation and Accessibility are separate macOS permissions.
- Choose **No checkout** to start a review session without switching branches. Shift+Enter on a search result also takes this path. Without a matching clone, **Open in this session** shows the PR and its diff. **Use existing checkout** reuses the branch. **New worktree** and **Check out here** run directly. **Back up and check out** asks before stashing edits, including untracked files, for later restoration from **Git activity**.
- **When an agent creates a pull request** defaults to **Open in tab**. Choose **Suggest above composer** to open or dismiss offers, or **Off** to ignore automatic offers. Explicit requests to show a PR still open it.
- Click ✱ or choose **Changes** from a folder menu, **Agent activity** or **Compare edits** to inspect the working copy. In **Since I last looked**, click the working-copy count. In **All**, try `> changes branch:feature`. For another folder, Loom uses an empty session or creates one there. A mix of staged and unstaged files opens **Uncommitted**.
- Open **Git changes** from **Sidebar actions** or the panel launcher to return to a session’s saved view. Use **Which changes** to compare staged or unstaged files, all local edits, or branch commits. Search files, adjust context, wrap lines, ignore whitespace or compare images. Split view needs 560 points; the file tree needs 640.
- Desktop asks for **Embeds** to run the bundled viewer in an isolated Chromium page. The centered **Starting Git changes…** message can last longer on first open while Desktop downloads its browser engine. Choose **Retry** if startup fails. A spinner beside **Loading…** indicates the viewer is reading the checkout. Click the branch to **Switch branch**.
- Each session remembers its **Pull requests** search, sources, sort order, collapsed groups, selected PR, list width and place in the list. In a Loom panel, choose **Full width** in the header or press <kbd>⌘⌥F</kbd> (<kbd>Ctrl+Alt+F</kbd>). Press the shortcut again or Escape to return to your conversation at the original panel width.

In **Pull requests**, choose **Add to composer** beside a Sprint ticket to insert its ID and title in the current local session. PR diff tabs remember your **Source** choice per session. Loom checks that the selected clone is still available before using it.

The PR header offers **Approve**, **Request changes**, **Mark ready** and **Merge** when available. **Actions** appears for additional choices such as updating the branch, closing or reopening the PR. Approving or requesting changes submits pending comments on the reviewed revision.

**Checks** shows durations and links to HTTPS logs when available. Passing checks start folded when other checks are pending or unsuccessful. With write access you can rerun an unsuccessful job or failed jobs directly. **Re-run all** asks first. Jobs in a running workflow must finish first.

**Merge** offers the methods enabled by the repository. Loom remembers merge and update methods separately per repository. Optional branch deletion applies only to a confirmed merge in the same repository. **Inbox** tracks queued, automatic and unconfirmed merges in this window until you disconnect. Refresh the PR to check the result.

Choose **Last agent turn** in **Git changes** to see the session’s most recent edits when Desktop has a snapshot. Each session remembers its comparison and scroll position separately for each checkout.

Use **Open in editor** on the **Git changes** toolbar to open the checkout. It moves into **More options** alongside **Collapse all files** when space is tight. The button beside **Copy path** opens the current local file, including when reading a commit or the last agent turn. Deleted files and PR diff tabs omit the button. In **Threads**, the same button opens the file in the current session’s checkout if its repository matches the PR. A preferred app appears by name.

**Commits** compares against the checked-out branch’s open PR target, then the saved review base or Git’s default branch.

Stage and unstage files, hunks or selected lines directly in the working copy, including in **Full width**. Loom rechecks the checkout and stops if an agent is active. Discarding still requires confirmation: **Discard changes** permanently removes selected unstaged edits, including selected untracked files. The embedded viewer limits a partial patch to 24,000 characters. Select a smaller range for larger changes.

The **Commit** row shows **0 staged** when no files are staged. Open **Commit** and choose **Stage all** beside **Draft** to stage the remaining unstaged files. In narrow panels the buttons move below the staged count, and shortcut hints hide to keep **Commit & Push** readable. Use the checkbox above the file list to stage or unstage just the visible files. For multiple files, the **Commit** row shows a spinner and the selection size until the list refreshes. You can keep typing a commit message while Git updates the index in one operation.

**Draft** sends the change summary and diff to the configured model immediately. The message stays editable in the panel, including in **Full width**. You can draft before staging. The polish wand sends just the field or selected text.

**Commit** (<kbd>⌘↵</kbd>) commits staged files immediately. **Commit & Push** (<kbd>⌘⇧↵</kbd>) also pushes. The rocket stages everything, drafts a message and runs **Commit & Push** automatically. It requires a single tracked destination and checks the staged snapshot again before committing. It asks first when sessions have overlapping edits. If Loom detects new overlapping edits before committing, the rocket stops so you can review them. Any files already staged stay staged.

Open failed actions in **Inbox** for output, **Review changes**, **Retry drafting** or **Retry push only**. Retrying a draft regenerates only the message, even after a failed rocket draft.

If Loom loses the server reply, **Inbox** shows **Result unknown**. The action may have completed. Inspect the working copy, commit history and remote before deciding whether to retry. Loom never repeats the request automatically. Choose **Dismiss notice** to remove the warning.

Click a line number to select code. The actions wrap to fit a narrow diff. For the whole file, use **Explain** in its header or open the adjacent arrow for **Ask agent** and **Attach**. Questions go into the draft; **Attach** adds a removable chip. On a matching PR diff, toggle **Viewed** or choose **Comment on PR**. Submitting posts directly after Loom checks the file, revision and account.

Near the bottom of the diff, the **Explain** menu opens above the file header. In a narrow or short panel, **Commits** expands inside **Which changes**. Scroll the menu to reach older commits. **More options** also scrolls when space is tight.

The rest of this guide describes the full 2.5 feature set. Settings, restoration and some integrated workflows are still being migrated.

## Desktop 2.5 reference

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

Each worktree gets a folder with its branch and ↓ ↑ ✱ counts. The counts are buttons: click ↓ to pull, ↑ to push and ✱ to open the folder's changes. Right-click a folder for its git and worktree actions, and hold <kbd>⌥</kbd> (<kbd>Shift</kbd> on Windows and Linux) in that menu to swap **Changes** for **Discard changes**, **Review PR** for **Copy PR link**, **Reveal** for **Copy path** and **Merge** for **Rebase**. Discarding moves everything uncommitted into a named stash, so `git stash apply --index` brings it back. **Review PR** checks the PR you pick out in that folder; hold <kbd>⇧</kbd> while picking, or turn on **No checkout**, to open it beside the current branch instead. If the PR's branch is already checked out in another folder, the review opens there. If the folder has uncommitted changes, Loom asks whether to **Discard and check out** or **Open without checkout**. Right-click a session to pin it to the top of its folder or of the whole sidebar (click its pin icon to unpin it), or choose **Move** to continue it in another folder; a running session moves after its current step. When local changes block **Switch branch**, **Stash, switch and reapply** carries them over to the new branch and keeps a named stash as a backup. When they block a pull, **Stash, pull and reapply** does the same on top of the pulled commits. If git can't stash everything, such as a nested repository, Loom stops and leaves your changes where they were. For a folder inside a larger repository, **Changes** lists the whole repository, while **Discard all changes** affects only that folder.

**Inbox → Needs you** keeps recent Git failures by folder and action. Review staging changes, retry just the draft, or inspect commit output and choose **Fix in new session**. If a commit succeeded locally, **Retry push only** asks before pushing the current branch without creating another commit. Successful retries clear the item.

**Merge** reports success only after GitHub confirms it. Queued merges, auto-merge waiting on requirements and unconfirmed requests appear under **Inbox → Running** in this window. PR refreshes check the reviewed revision. Failures appear under **Needs you**. Loom only requests branch deletion for a merge confirmed during submission; pending requests leave the branch in place.

## One feature, three repos

When one piece of work spans several repos, group their folders so they sit together at the top of the sidebar and the pop-up's **All** tab. Right-click a folder and choose **Add to group**, which lists folders on the same branch first, or drag one folder onto another. Drop a folder onto a group's folders, or onto a collapsed group, to add it. When folders from different repos are on the same branch, other than `main`, `master`, the repo's default branch or a worktree's base branch that tracks it, Loom offers to group them under the search; **Not now** stops the offer for that branch, and **Suggest folder groups** under **Settings › Loom** turns it off.

A new group is named after the shared branch without its `feat/` prefix. You can change its name, pick its colour, and give it an icon from a searchable set, including a few for ironic project names. A new group starts with a random icon; pick another, or the first cell for none. A coloured line runs through the members' folder icons, under a tag that shows the icon, or the name when there's no icon. **Always show the name**, on for new groups, keeps the name beside the icon; turn it off to see the name only when you point at the group. Click the tag to collapse the group into one row with its repos and most urgent mark. Right-click the tag to **Edit** its name, icon and colour, or to **Ungroup**, and right-click a member, or drag it out, to **Remove from group**. A group lasts until you ungroup it, and loses a folder when its worktree is deleted. Search for a group's name to list all its folders.

## The exclamation mark survives the fold

| Mark                  | Means                                                         |
| --------------------- | ------------------------------------------------------------- |
| Amber `!`             | Waiting for a permission or an answer, including in subagents |
| Spinner with `1m 05s` | Running, timed through subagent handoffs and queued prompts   |
| Dot, bold title       | Finished and not opened yet, or marked unread                 |

A collapsed folder shows its most urgent mark. The strip under the search lists everything waiting, running or unread, plus your open PRs. Set **Activity strip** under **Settings › Loom** to **Counts** for one icon and a number per state instead of a mark per session, or to **Off** to hide it.

Hover a session for **Agent activity** without switching. Click its timer or status mark to pin the preview, or right-click → **Agent activity**. Click outside or press <kbd>Esc</kbd> to dismiss. Clicking the title still opens the conversation. Choose **Hover and click**, **Click only** or **Off** in **Settings › Loom › Agent activity previews**.

Previews summarize events observed in this window: tools, reported files, tasks, active subagents, model, token usage and cost when available. Open a waiting request, a subagent or the worktree’s **Changes** from the preview. Repeated tool failures and five minutes without observed progress are hints to investigate. **Since I last looked** also summarizes recognized test commands from the latest observed run; tool status is not an individual test count.

### Overlapping edits

When two sessions in the same folder successfully edit the same file within ten minutes, Loom shows a folder warning, one notification and an **Inbox** entry. **Compare edits** shows last-turn diffs and highlights overlapping line numbers when available. Diffs from a shared checkout can include both agents’ changes. Detection uses observed edit, write and patch tools, not reads or arbitrary shell commands.

Choose **Move** on either session. Pick an existing folder or **Create a new worktree** from the original checkout’s HEAD. **Create and move** keeps the conversation and takes effect after the current step. Staged and uncommitted edits stay in the original checkout.

## Every shade of pull request

Choose **Pull requests** from the session’s panel menu, or click **Open pull requests panel** in the pop-up’s **PRs** tab. New sessions start with **Sprint** selected when available, otherwise **Mine**. Combine these sources with **Review requested** and **Activity** (PRs on your local branches). Each PR appears once. Cards show the Linear ticket a sprint PR is linked to, and PRs for the same ticket are listed together on one rail, under the ticket's ID and title, where the first of them would appear. With **Priority**, they're gathered within each group.

The **Sort by** menu opens just below its icon next to **Refresh**. A checkmark marks the current choice. The toolbar shows the same icon: a list with an exclamation mark for **Priority**, a clock with a down arrow for **Newest** or a clock with an up arrow for **Oldest**. **Priority** groups PRs by what needs you, what’s ready to merge, what’s waiting and what’s still a draft.

While a refresh runs, hover **Refresh** to see what it has finished and what it's still waiting on. For example, the reviews and checks of a few PRs, or Linear looking up linked PRs for 12 of 40 tickets. The sidebar pop-up's **PRs** tab shows the same.

Select a card or paste a PR link and select the result to use the PR panel beside the list. Drag the divider to resize the list or double-click it to reset. With the divider focused, use <kbd>←</kbd> and <kbd>→</kbd> to resize or <kbd>Enter</kbd> to reset. Each session remembers the list width, search, source chips, sort order, collapsed groups, scroll position and selected PR across restarts.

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

Press <kbd>Shift+Tab</kbd> in the message box to open Sessions (<kbd>⌘⇧E</kbd> or <kbd>Ctrl+Shift+E</kbd> works from anywhere):

- **All:** the sidebar list until you type, then a palette of matching sessions, worktrees, PRs, Linear sprint issues and indexed history
- **Inbox:** questions, permissions, review requests, failing PRs and recent failed Git actions under **Needs you**; unread sessions, unpushed work and mergeable PRs under **Ready**; live sessions and checks under **Running**. Open a Git failure to inspect its output. **Sessions only** keeps the former Active view.
- **New:** start a session in any folder
- **PRs:** your PRs, PRs waiting on your review and, with a Linear MCP server connected, the current sprint's tickets with open PRs
- **History:** find a session by what was said in it, in every project

If you open **Sprint** while Linear is connecting, Loom checks again for up to 15 seconds. Linked pull requests appear as soon as the tools are ready and the requests finish.

Use **Open inbox** (<kbd>⌘⌥I</kbd> or <kbd>Ctrl+Alt+I</kbd>) or **Next item needing attention** (<kbd>⌘⌥N</kbd> or <kbd>Ctrl+Alt+N</kbd>). Only **Needs you** contributes to the badge. Open a row to go to its session, PR or Changes panel. **Snooze** hides it until tomorrow, the next update or the end of a running check. Undo in **Snoozed**. Sidebar marks stay visible.

Once you've added model aliases under **Settings › Loom**, starting a session from the sidebar's + or the **New** tab asks which alias to use. Tick **Don't ask again** to skip that step from then on. To pick a different alias anyway, hold + or <kbd>⌥</kbd>-click it (<kbd>Alt</kbd>-click on Windows and Linux), or press <kbd>⌥↵</kbd> (<kbd>Alt+Enter</kbd>) or <kbd>⌥</kbd>-click a folder on the **New** tab. The step then opens with **Don't ask again** ticked: leave it ticked to remember your new pick, or untick it to be asked every time.

Search matches sessions, folders and branches. <kbd>⌘⇧F</kbd> (<kbd>Ctrl+Shift+F</kbd>) puts the cursor in the sidebar's search box in place of OpenCode's session search; with the sidebar closed, OpenCode's search opens as usual. Change the key under **Settings › Shortcuts › Search sidebar**. While you search the sidebar, <kbd>↑</kbd> and <kbd>↓</kbd> move through the matches and <kbd>↵</kbd> opens the highlighted one. Opening a session clears the search; set **Clear sidebar search** under **Settings › Loom** to wait 10 seconds, 30 seconds or 1 minute first, or to never clear it. To keep the search just this once, open with <kbd>⇧↵</kbd> (<kbd>Shift+Enter</kbd>) or <kbd>⇧</kbd>-click. The sidebar remembers your last 100 searches that you opened a session from: <kbd>↑</kbd> in the empty search box brings back the latest, and <kbd>⌥↑</kbd> and <kbd>⌥↓</kbd> (<kbd>Alt+↑</kbd>, <kbd>Alt+↓</kbd>) step through older and newer ones. `#123` finds the folder with that PR checked out. To look through what was said instead, click the speech bubble in the search box or press <kbd>⌥↵</kbd> (<kbd>Alt+Enter</kbd>). In the sidebar this opens Sessions on the **History** tab with your search; on the pop-up's **All** tab it switches the list in place, and pressing it again goes back to titles.

History searches your prompts, the agent's replies and compaction summaries, but not tool output. Each excerpt says who wrote it (you, the agent, a subagent or a summary) and when, and a fork only shows what it added after splitting off. Press <kbd>→</kbd> on a result, or click its chevron, to preview the conversation around the match without opening it. Sessions where one message has every word you type, in any order, come first, and the last word matches as you type it; a space after it searches the whole word only. When fewer than 20 sessions have that, **Other matches** follow: sessions with the words spread over several messages, or with only some of them. Sort by best match or newest, and narrow the search to one project with the chips under the search box: **All projects**, the open session's project, then the other projects in sidebar order. Scroll the chips sideways when they don't fit, or press <kbd>⌥P</kbd> and <kbd>⇧⌥P</kbd> to move to the next or previous one. Each time the pop-up opens, history search starts from **All projects**. When the chosen project has few matches, a button shows how many sessions in all projects have every word. Right-click a result for the usual session actions, **Unarchive** for archived ones, or **Reference in current session**, which puts a pointer to the matching message in your prompt so the agent can read the conversation from there.

History uses OpenCode's experimental full-text index, which is off by default. Add `"experimental": { "sqlite_fts": true }` to `~/.config/opencode/opencode.json` (or `.jsonc`) and restart OpenCode, or set `OPENCODE_FLAGS=sqlite_fts`. OpenCode then builds the index in the background, newest sessions first, so older sessions appear once it finishes.

### Search Loom

Type on **All**, or assign a shortcut to **Search Loom** or **Loom commands** in OpenCode. Combine filters, for example `repo:checkout pr:failed` or `is:running branch:refund`. Arrow keys select a result, <kbd>Enter</kbd> opens it and <kbd>⌘.</kbd> (<kbd>Ctrl+.</kbd>) or right-click shows its actions.

- `is:waiting`, `is:running`, `is:unread` find sessions. `has:changes` and `has:unpushed` find worktrees.
- `pr:failed`, `pr:ready`, `#482` and `@reviewer` find PRs by checks, readiness, number, author or reviewer. `@` also matches issue assignees.
- Plain text includes message excerpts when indexing is on and tickets from enabled Linear sprint teams. Start with `>` for actions like `> pull repo:checkout` or `> switch`. Each Git action names its target folder.

### Since I last looked

In **Inbox** or the command palette, choose **Since I last looked**. Loom saves the last known Git and branch PR status when you leave a session. Right-click a session, worktree or PR search result for a separate comparison. Use **Save checkpoint** to start or reset it. The last 100 checkpoints stay local.

Expand files to read the committed diff when both revisions are available locally, including after a history rewrite. Session comparisons list files reported by the agent since your visit. The working-copy count opens current changes separately. Check for new feedback, CI and review changes, compare another visited worktree or **Resume session**.

## Review their code. Keep your place.

Copy a PR link, press <kbd>Shift+Tab</kbd> in the message box to open Sessions, press <kbd>Tab</kbd> until you reach **PRs** and paste it. Loom checks it out in a review worktree, so your own work stays on its branch, and opens the PR panel beside a new session. If none of your folders has the PR's repo, Enter opens it in the current session instead, with its changes read from GitHub's diff and nothing checked out. Select lines to ask the agent or comment on the PR, tick **Viewed** as you go, then approve or request changes.

**Approve** and **Request changes** show the commit under review. If the PR has moved, choose **Review changes** to read the latest diff. Reopen **Request changes** in the same window to recover an interrupted summary. Pending comments on the same revision are submitted with your review.

## Resolve the threads. Land your PR.

Chips above the review threads choose what they list: **Waiting for you**, **Waiting on others** and **Resolved**. On your own PR only **Waiting for you** starts on; on someone else's, both open groups do. A thread you reply to or resolve stays on screen until you change the chips. Resolved threads start collapsed to one line with their first comment; click the header to expand one.

**Ask** sends a review thread to your session for a second opinion. **Fix** (or **Fix all**) has the agent make the change, push, reply and resolve the thread. **Fix CI** and **Fix conflicts** hand failures to the agent. **Re-run failed**, **Re-run all** (both beside **Fix CI** in the failing-checks row and on the **Checks** tab) and the button on a failed check restart GitHub Actions jobs. Once the PR is approved, **Merge** lets you pick a method without opening GitHub. The closed-PR button next to the PR number closes it, with an optional comment, and the same spot offers to reopen a closed PR; both show only when GitHub lets you.

## Turn a ticket into a pull request

Start a session in the ticket's worktree and paste the ticket ID. Review its changes, stage what you want to keep, then **Draft** a commit message and **Commit & Push**. The rocket beside **Draft** stages everything, drafts from the staged snapshot, commits and pushes in one click. If the branch, HEAD, staged content or push destination changes, it stops and keeps the message. Choose **Review changes** or **Start again**. The rocket requires a tracked branch with one unambiguous push destination.

**Settings › Loom › About › View diagnostics** shows session and draft counts, queued requests, Git fetch and PR read times, GitHub API quota and sidebar compatibility. **Refresh** takes another snapshot. **Copy diagnostics** copies only the displayed metrics and status, without session names, paths, drafts or credentials. If the sidebar layout is incompatible, Loom leaves the built-in list visible and offers **Diagnostics**. The Sessions pop-up still works.

## When Git fails, the agent picks it up

Right-click a folder or use **Git activity** from the command palette. The timeline groups this worktree's actions by day. **Git reflog** rows show recent commits, branch switches and other HEAD updates, including work done by agents and in a terminal. Loom reads up to 100 of these entries directly from Git on open and **Refresh**.

Search by branch, commit title, hash or action. The counts beside **All**, **Backups** and **Failed** follow your search. Expand a row to compare revisions, **Copy commit hash**, **Copy details** or **Fix in new session**. Loom keeps local metadata for its last 100 operations per repository, including pushes, failures, folder discards and restores. It doesn't store file contents or terminal logs. If local storage is unavailable, Loom keeps new entries in memory. Choose **Retry** before closing OpenCode to save them. Git still holds the backups.

After a folder discard choose **Restore**, or choose **View backup** directly on a timeline row. Inspect **Staged**, **Unstaged** and **Untracked** files and diffs separately, then restore the entire stash, keeping staged changes staged. If the checkout is dirty, busy with an agent or at another commit, **Restore in new worktree** creates a detached checkout beside it at the backup's original commit. The stash stays in Git. Individual file and line discards don't create backups.

When a Git, worktree or pull request action fails, Loom offers **Fix in new session**. In the **Git changes** panel, the failure toast shows one line, and **Show details** opens the full output in a scrolling view with **Copy** and **Fix in new session**, so a long commit hook log stays readable. That covers pull, push, switch, merge, rebase, commit, staging, discarding, Review PR checkouts, worktree changes, and pull request merges, reviews and comments. It opens a session in the same folder with a report attached: what you asked for, which Loom control started it, when, the folder's branch, commit and changes just before, the pull request and inputs involved (files, commit message, comment text), the command and its output. The agent compares that with how things are now, then finishes the job without losing local work, or tells you it's already done or no longer makes sense. When Loom stashed your changes for the action, it gets the stash and how to restore it safely. The repository maintenance reminder works the same way with **Clean up in new session**. Edit these instructions in **Settings › Loom › Agent prompts**.

## Your new favorite diff viewer

<table>
  <tr>
    <td><img src="docs/readme/changes-move.png" alt="Git changes linking a moved block between its old and new lines"></td>
    <td><img src="docs/readme/changes-image.png" alt="Git changes comparing a modified image side by side"></td>
  </tr>
</table>

Open **Git changes** with ✱ to review the agent's edits before you commit. ✱ and **Changes** in the right-click menus always open on the folder's current uncommitted files: unstaged when every changed file has unstaged changes, staged when all of them are staged, and all uncommitted files when it's a mix.

The sidebar’s ✱ count matches the unfiltered **Uncommitted** total. It includes each untracked file inside a new directory, skips ignored files and counts a partially staged file once. Staging files alone leaves the total unchanged. Filters and the **Staged** or **Unstaged** views can show fewer files. Above 25,000 files, the panel lists the first 25,000 and shows the full total in its notice.

Git changes shows:

- Unstaged, staged, uncommitted, the agent's last turn, or the branch's commits
- Moved code, changed words and the enclosing function, all marked
- Images compared side by side, by swipe or by onion skin
- Stage or discard by file, hunk or line
- Select lines to **Explain**, **Ask agent** or **Comment on PR**

The line you're reading stays at the top while diffs load and when you change wrapping, layout, context or whitespace, open a gap, or the agent edits the file. Each view keeps its own place, so switching between unstaged, staged, a commit or the branch's commits and back returns you to where you were in each. A file that leaves the list, for example when you stage it, gives the top to the next file, and so does ticking **Viewed** on the file you're reading.

**Full width** in the side panel's header hides the conversation so any tab, diffs included, gets the whole window. The panel title sits in the center, clear of the macOS window controls. Use the upper-right button to return. Press <kbd>⌘⌥F</kbd> (<kbd>Ctrl+Alt+F</kbd>) or change it under **Settings › Shortcuts › Full width**. In the commit field, <kbd>⌘⇧↵</kbd> (<kbd>Ctrl+Shift+Enter</kbd>) still runs **Commit & Push**.

## From checkout to merge

<img src="docs/readme/pr-panel.png" alt="The PR panel with review threads, Fix and Ask buttons, and reviewer status">

The PR panel splits the review into **Threads**, **Conversation**, **Checks** and **Description**. On a thin panel the tabs show icons with their counts, and the reviewers shrink to counts by status; click them for the list. Blockers such as conflicts, failing checks or a branch that's behind sit under the header, each with its fix. The reviewer list matches the base branch's `CODEOWNERS` against the changed files, so a lock marks the owners whose approval the PR still needs. That includes owners GitHub isn't requesting: on a draft, or after a comment-only review or a dismissed approval closed a team's request. Once one owner on a line approves, the other owners on it drop their locks. People who only commented show a speech bubble, and asking an approver to review again keeps their ✓ until they do. Reviews from people who can't push to the repository are greyed out, because GitHub doesn't count them. When the base branch doesn't require code owner review, no locks are shown. New comments are marked until you've read them, and the panel refreshes every 30 seconds. Read conversation comments collapse to one line, like resolved threads; click the header or its chevron to expand or collapse either. Comments and the description render the way GitHub shows them: alerts are coloured, `#123`, `@name` and commit hashes are links, and linked images such as a bot's buttons open their link. Checklist boxes you're allowed to edit, such as a bot's sign-off list, can be ticked in place and save to GitHub. Your own comments, replies and review summaries have a pencil that edits them in place; comments and replies also have a bin that deletes them on GitHub after you confirm. A suggested change in a review thread shows as a diff; **Commit suggestion** commits it on GitHub when the lines it replaces are unchanged, and **Fix** hands it to the agent otherwise. A PR tab that hasn't been given a PR shows the one for the folder's branch, including a PR from a fork checked out with **Review PR**. Pushing from that checkout sends your commits to the fork's PR branch when the author allows edits from maintainers. Its folder's ↑ and ↓ counts compare it with the PR's latest commit, and ↓ appears once that commit is in your clone.

Each PR has its own changes tab beside its **#123 PR** tab, so a session with two PRs and local edits shows **#123 changes**, **#456 changes** and **Git changes** side by side. Click the PR's line counts or a thread's file name to open it. It shows the PR as it is on GitHub, whatever the session's folder has checked out. Loom reads it from a sidebar folder with a remote on the PR's repo, so a fork's clone with the PR's repo as `upstream` counts too: a folder already on the PR's branch first, then the session's own folder, then any other clone. Each session keeps the folder it first picked for a PR, and only switches, with a notice, if that folder can no longer read it. A tab showing GitHub's diff moves to a clone once one appears: on its own while you're elsewhere, or with **Use local clone** while you're reading it, and it keeps your place. Without a clone, the tab shows GitHub's own diff, with a green border around the PR's branch, and shows the last one it loaded while it asks GitHub again. Files, **Viewed** and **Comment on PR** still work there, but commits aren't listed, and only the unchanged lines GitHub sends can be expanded. When the PR gets new commits the tab shows them in place, and if a refresh fails it keeps what it had with a **Retry** button. Reviewing a PR opens its changes tab too, and **Git changes** keeps showing the folder's own changes.

## Make it your own

**Settings › Loom** opens with **Changelog**, which shows when Loom last changed; **View changelog** lists what's new, newest first. It also covers the layout (grouped by folder or most recent first), the order of sessions within a folder (most recent first, or by status then most recent), what each folder row shows, model aliases, which editor **Open in** uses, repository maintenance reminders, and the agent prompts behind **Ask**, **Fix**, **Fix CI** and the other actions. Turn off **Show in left sidebar** to get OpenCode's own list back while keeping the Sessions pop-up.

## Install

For the latest verified build, run this with the [OpenCode V2 CLI](https://opencode.ai/docs/#cli):

```sh
opencode plugin add github:koskokos2/opencode-loom#stable
```

OpenCode picks it up without a restart. Press <kbd>Shift+Tab</kbd> in the message box to open Sessions. If you're switching from a local checkout, first remove its path from `plugins` in your global `opencode.json(c)`.

**Stable** (`#stable`) follows builds that passed the automated checks, including the frame-by-frame diff suite. **Development** (`#main`) follows each merge immediately. OpenCode checks both branches on startup and every 24 hours. If an update fails to load, the previous version keeps running.

To switch channels, change the suffix on the existing entry in your global `opencode.json(c)`. Installing without a suffix requires `opencode plugin update`. To roll back and pin a build, choose a [stable tag](https://github.com/koskokos2/opencode-loom/tags) and replace `stable` with its full commit hash. Switch back to `#stable` to resume automatic updates.

| Requirement                  | Status       | Notes                                                                                                                                                        |
| ---------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| OpenCode Desktop             | Required     | Works with the app's built-in local server. Sessions on other servers you've added aren't listed.                                                            |
| git on your PATH             | Required     | For branches, git counts, the Git changes panel and background fetch. Merging the base from the sidebar requires Git 2.38 or later.                          |
| GitHub CLI (`gh`), signed in | Optional     | For the PRs tab and pull request panels. Covers repos whose `origin` is on github.com; GitHub Enterprise isn't supported yet.                                |
| Linear MCP server            | Optional     | For **Sprint** in the PRs tab and the **Pull requests** panel. Loom uses the Linear server you've already connected in OpenCode and needs no key of its own. |
| Platform                     | macOS tested | Shortcuts use Ctrl in place of ⌘ on Windows and Linux. So far Loom has only been used on macOS.                                                              |

## Good to know

- **Only git, gh and your Linear MCP server use the network.** Loom runs them with your existing credentials and has no account, server or analytics of its own.
- **Loom never pulls, pushes or prunes on its own.** It fetches each repo every three minutes while OpenCode is focused, and reads status without taking git's lock.
- **Background work leaves room for you.** OpenCode sends each window's requests over four connections. Loom's automatic reads use at most three, and background refreshes at most two, so creating a session or clicking an action doesn't wait behind a slow GitHub or git. Changes tabs that aren't on screen wait until you show them before reading again. When a read waits more than two seconds, Loom logs what held it up as a `[loom-requests]` warning in the app's console.
- **It tells you when a repo needs housekeeping.** Loom counts each repo's local branches and stashes, checks for piled-up loose objects or pack files and a failed background `git gc`, and notices performance warnings in the output of the git commands it runs. When it finds one of these (more than 300 branches or 50 stashes by default), a reminder stays on screen until you act on it. **Clean up in new session** hands the findings to an agent, which tidies up git's own storage and asks before deleting any branch or stash. A closed reminder returns at most once a day. **Mute** silences that repo until you unmute it in **Settings › Loom › Repository maintenance**, where you can also change the limits.
- **It falls back cleanly.** Plugins have no supported way to add to the left sidebar, so Loom attaches to the app's markup. If an OpenCode update changes it, the built-in list comes back with a notice, and the Sessions pop-up keeps working.
- **Unsent text stays loaded.** Loom aims to keep 45 recent sessions loaded, favouring pins visited in the last five days. OpenCode only exposes the current composer's text and reports empty while loading. Loom only unloads a tab after seeing text sent or cleared in that tab. Unknown tabs, including those restored at startup, can take the count over 45. The active session and running or waiting sessions stay open. Loom stores no prompt text. Unloading preserves unread marks and adds the tab to OpenCode's recently closed list.
- **PR and Changes tabs come back.** When a session's tab closes, whether loom unloaded it or you closed it, its PR and Changes tabs reopen with it, with the one you had in front. The PR tab remembers which of its views you were on and where you were in each, and Changes remembers where you were in each of its views, across restarts too.
- **Pins, unread marks and settings belong to Loom.** They survive restarts, but OpenCode's built-in list doesn't see them.

## Development

- Run `bun install` before working on the plugin. To use a development checkout, add its absolute path to `plugins` in your global `opencode.json(c)`.
- `gui/` is the Desktop 2.6.4 window entry. `bun run typecheck` checks it against Rune contract 1.22. Use `bun run dev` to rebuild shared modules, icons, settings text and the Changes renderer as you edit. Desktop loads handwritten `gui/` modules directly. Reopen Desktop to load edits. `bun run build` also refreshes the Solid comparison fixture and demo assets.
- The **Test** workflow checks the packed plugin on Linux, macOS and Windows. Nightly runs and manual runs with **Advance stable after verification on main** promote the tested `main` commit only if it's still current and all checks pass. Each promotion creates a `stable-YYYYMMDD-<short SHA>` tag with the SDK version, desktop bundle checksum and verification link.
- Run `bun run test:parallel` for the unit, integration and contract tests, and `bun run test:e2e` for the Playwright smoke tests (run `bunx playwright install chromium` once first). CI runs both on every push and pull request. [`tests/README.md`](tests/README.md) explains the layout and how to check a refactor against the suite.
- The plugin's internal id is still `opencode-worktree-sidebar`, its original name. OpenCode stores pins, unread marks and settings under that id, so changing it would reset them. It also appears in the RPC routes, such as `/api/rpc/opencode-worktree-sidebar/<method>`.
- `bunfig.toml` limits installs to package versions at least a week old, for networks whose npm registry rejects very recent ones.
- The site lives in `docs/`. `bun run build:demo-assets` refreshes its offline styles, icons, and dialog strings from the plugin source, and renders `CHANGELOG.md` into `docs/changelog.html`; the normal build and Pages deployment also run this step. `docs/host-ui/` contains OpenCode's MIT-licensed dialog, button, and text-input styles from revision `92f399384e`. Compare those with the host when updating the Desktop version used by the demos. README screenshots in `docs/readme/` are captured from the site's demos.
