function mountRecoveryDemo({ ic, esc, reduced }) {
  const asked = (action) =>
    `I asked Loom to ${action}, and it failed. The attached report says where and when it ran, what Git looked like just before, and the output.`
  const cases = [
    {
      id: "pull",
      folder: "checkout-api",
      branch: "feat/refund-cap",
      title: "Pull failed",
      detail: "Your local edit to src/refunds/api.ts would be overwritten.",
      tab: "Fix a failed pull",
      source: "Loom's Pull",
      action: "pull feat/refund-cap into this folder",
      state: [
        "Branch feat/refund-cap at 3f9c2ab",
        "Upstream origin/feat/refund-cap (0 ahead, 2 behind)",
        "Uncommitted changes: 1 files, 1 with unstaged changes",
      ],
      command: "git pull --progress",
      output:
        "error: Your local changes to the following files would be overwritten by merge:\n\tsrc/refunds/api.ts\nPlease commit your changes or stash them before you merge.\nAborting",
      steps: [
        ["branch", "Shell", "git status --short", "1 file changed"],
        ["branch", "Shell", 'git stash push -m "before pull"', "Saved"],
        ["branch", "Shell", "git pull --no-rebase", "2 commits"],
        ["branch", "Shell", "git stash pop", "Reapplied"],
      ],
      reply:
        "Still on <code>feat/refund-cap</code> with the same edit as in the report. Stashed it, pulled 2 commits and put it back. No conflicts, and nothing was pushed.",
    },
    {
      id: "merge",
      folder: "web-app",
      branch: "feat/multi-currency",
      title: "Merge stopped",
      detail: "Merging origin/main hit a conflict in src/fx/settle.ts.",
      tab: "Fix a failed base merge",
      source: "Loom's Merge base branch",
      action: "merge origin/main into feat/multi-currency",
      state: [
        "Branch feat/multi-currency at 81d0e4a",
        "Upstream origin/feat/multi-currency (0 ahead, 0 behind)",
        "Base main, 6 commits behind it",
        "Uncommitted changes: none",
      ],
      command: "git merge --no-ff --no-edit --no-autostash origin/main",
      output:
        "Auto-merging src/fx/settle.ts\nCONFLICT (content): Merge conflict in src/fx/settle.ts\nAutomatic merge failed; fix conflicts and then commit the result.",
      steps: [
        ["file", "Read", "src/fx/settle.ts", "2 conflicts"],
        ["edit", "Edit", "src/fx/settle.ts", "Kept both"],
        ["check", "Shell", "bun test fx", "passed"],
        ["commit", "Commit", "Merge origin/main into feat/multi-currency"],
      ],
      reply:
        "main renamed <code>rateFor</code> while your branch added the payer currency. I kept both and the fx tests pass. Not pushed.",
    },
    {
      id: "rebase",
      folder: "design-system",
      branch: "fix/focus-ring",
      title: "Rebase stopped",
      detail: "Could not apply 4e1a9c2 (tokens: darken focus ring).",
      tab: "Fix a failed base rebase",
      source: "Loom's Rebase onto base branch",
      action: "rebase fix/focus-ring onto origin/main",
      state: [
        "Branch fix/focus-ring at 4e1a9c2",
        "No upstream",
        "Base main, 4 commits behind it",
        "Uncommitted changes: none",
      ],
      command: "git rebase --no-autostash origin/main",
      output:
        "Rebasing (2/3)\nerror: could not apply 4e1a9c2... tokens: darken focus ring\nCONFLICT (content): Merge conflict in tokens/color.json",
      steps: [
        ["file", "Read", "tokens/color.json", "1 conflict"],
        ["edit", "Edit", "tokens/color.json", "Resolved"],
        ["branch", "Shell", "git rebase --continue", "3/3 applied"],
      ],
      reply:
        "main moved the focus colour into a semantic token. I pointed your darker value at it and finished the rebase. The next push needs <code>--force-with-lease</code>.",
    },
    {
      id: "switch",
      folder: "checkout-api",
      branch: "fix/date-test",
      title: "Changes not reapplied",
      detail: "Switched to fix/date-test, but your stashed changes conflicted.",
      tab: "Restore stashed changes",
      source: "Loom's Switch branch, retried as Stash, switch and reapply",
      action: "switch this folder to branch fix/date-test",
      prompt:
        "I asked Loom to switch this folder to branch fix/date-test. Loom set the local changes aside first, and putting them back failed. Loom stashed all local changes as stash commit 9b3e1f0, then ran git stash apply --index 9b3e1f0 once, and that run stopped partway.",
      state: [
        "Branch main at c41a7d2",
        "Upstream origin/main (0 ahead, 0 behind)",
        "Uncommitted changes: 3 files, 3 with unstaged changes",
      ],
      command: "git switch fix/date-test",
      output:
        "Switched to branch 'fix/date-test'\nCONFLICT (content): Merge conflict in test/dates.test.ts\nerror: Switched, but couldn't reapply local changes. Stash 9b3e1f0 is preserved.",
      steps: [
        ["file", "Shell", "git stash show -p --include-untracked 9b3e1f0", "3 files"],
        ["edit", "Edit", "test/dates.test.ts", "Resolved"],
        ["check", "Shell", "git diff --stat", "3 files changed"],
      ],
      reply:
        "The switch went through. All 3 stashed files are back, staged as before. Stash <code>9b3e1f0</code> is kept as a backup.",
    },
    {
      id: "hook",
      folder: "checkout-api",
      branch: "feat/refund-cap",
      title: "Commit failed",
      detail: "The commit-msg hook rejected the WIP subject.",
      tab: "Fix a failed commit",
      source: "Loom's Git changes panel: Commit",
      action: "commit the 2 staged files on feat/refund-cap with the commit message below",
      state: [
        "Branch feat/refund-cap at 3f9c2ab",
        "Upstream origin/feat/refund-cap (1 ahead, 0 behind)",
        "Uncommitted changes: 2 files, 0 with unstaged changes",
      ],
      extra: ["Diagnosis: a Git hook rejected the commit", "Commit message: wip: refund cap"],
      command: "git commit -m <the message below>",
      output:
        'commitlint: subject may not start with "wip:"\n✖ found 1 problem, 0 warnings\nhusky - commit-msg hook exited with code 1',
      steps: [
        ["branch", "Shell", "git diff --cached --stat", "2 files, as reported"],
        ["file", "Read", "commitlint.config.js", "conventional"],
        ["commit", "Commit", "feat(refunds): cap partial refunds at the merchant limit"],
      ],
      reply:
        "Only the message was rejected, and the same 2 files were still staged. Committed them as <code>feat(refunds): cap partial refunds at the merchant limit</code>, with the hook passing. Not pushed.",
    },
    {
      id: "push",
      folder: "web-app",
      branch: "feat/multi-currency",
      title: "Push rejected",
      detail: "The remote branch has commits you don’t have locally.",
      tab: "Fix a failed push",
      source: "Loom's Git changes panel: Commit & Push",
      action: "push feat/multi-currency",
      state: [
        "Branch feat/multi-currency at 81d0e4a",
        "Upstream origin/feat/multi-currency (1 ahead, 0 behind)",
        "Uncommitted changes: none",
      ],
      extra: ["Already done: the commit succeeded locally; only the push after it failed"],
      command: "git push --progress",
      output:
        " ! [rejected]  feat/multi-currency -> feat/multi-currency (fetch first)\nerror: failed to push some refs\nhint: Updates were rejected because the remote contains work that you do not have locally.",
      steps: [
        ["branch", "Shell", "git fetch origin", "1 new commit"],
        ["branch", "Shell", "git merge origin/feat/multi-currency", "No conflicts"],
        ["up", "Shell", "git push", "feat/multi-currency"],
      ],
      reply: "A reviewer had pushed a fixup. I merged it in and pushed again. Nothing was force-pushed or amended.",
    },
    {
      id: "pr-merge",
      folder: "web-app",
      branch: "feat/multi-currency",
      title: "Couldn’t merge",
      detail: "Head branch was modified. Review and try the merge again.",
      tab: "Fix a failed PR merge",
      source: "Loom's pull request panel: Merge",
      action: "merge pull request acme/web-app#482 into main using squash and merge, only if its head is still 81d0e4a",
      state: ["Branch feat/multi-currency at 81d0e4a", "Upstream origin/feat/multi-currency (0 ahead, 1 behind)"],
      extra: ['Pull request: acme/web-app#482 "Settle payouts in the payer currency"'],
      command: "gh api -X PUT repos/acme/web-app/pulls/482/merge -f merge_method=squash -f sha=81d0e4a",
      output: "Head branch was modified. Review and try the merge again. (HTTP 409)",
      steps: [
        ["branch", "Shell", "gh pr view 482 --json headRefOid,commits", "1 new commit"],
        ["file", "Shell", "git log 81d0e4a..origin/feat/multi-currency", "fixup: rounding"],
      ],
      reply:
        "A reviewer pushed <code>fixup: rounding</code> after you looked, so GitHub refused to merge a head you hadn’t seen. I didn’t merge. Review that commit, then merge again.",
    },
    {
      id: "maintenance",
      folder: "web-app",
      branch: "main",
      title: "Git maintenance suggested for web-app",
      detail: "412 local branches · 63 stashes · the last git gc failed.",
      tab: "Clean up web-app",
      button: "Clean up in new session",
      source: "Git maintenance check",
      command: "Git maintenance check",
      output: "412 local branches\n63 stashes\n.git/gc.log: There are too many unreachable loose objects",
      prompt:
        "Loom's health check suggests maintenance for the web-app repository; its findings are attached. Clean it up without losing work.",
      steps: [
        ["branch", "Shell", "git for-each-ref refs/heads", "412 branches"],
        ["refresh", "Shell", "git worktree prune && git gc", "Done"],
        ["checklist", "Plan", "Branches and stashes to remove", "2 lists"],
      ],
      reply:
        "Ran <code>git gc</code> and pruned 3 stale worktrees. 388 branches are merged with no open PR and 51 stashes are over 90 days old. Delete them?",
    },
  ]
  // The report Loom attaches to a failed action, shortened for the demo.
  const report = (c) =>
    c.action
      ? [
          `Action: ${c.action}`,
          `Started from: ${c.source}`,
          `Folder: ~/code/${c.folder}`,
          "",
          "Git state just before, as Loom last read it:",
          ...c.state.map((item) => `- ${item}`),
          ...(c.extra ? ["", ...c.extra] : []),
          "",
          `Command: ${c.command}`,
          "",
          "Output:",
          c.output,
        ].join("\n")
      : c.output
  const root = document.getElementById("recovery-demo")
  const $ = (selector) => root.querySelector(selector)
  const stack = $("[data-recovery-stack]"),
    tabs = $("[data-recovery-tabs]"),
    log = $("[data-recovery-log]"),
    crumb = $("[data-recovery-crumb]"),
    count = $("[data-recovery-count]")
  $("[data-recovery-folders]").textContent = `Across ${new Set(cases.map((c) => c.folder)).size} folders`
  let opened = [],
    current = null,
    timers = []

  function line(kind, html) {
    const row = document.createElement("div")
    row.className = kind
    row.innerHTML = html
    log.append(row)
    log.scrollTop = log.scrollHeight
  }
  function renderTabs() {
    tabs.innerHTML = (opened.length ? opened : [null])
      .map(
        (c) =>
          `<button type="button" role="tab" class="ptab2${c === current ? " on" : ""}" aria-selected="${c === current}"${c ? ` data-recovery-tab="${c.id}"` : ""}>${ic("sessions")}${esc(c ? c.tab : "Session")}</button>`,
      )
      .join("")
    const active = tabs.querySelector(".on")
    if (active) tabs.scrollLeft = active.offsetLeft - tabs.clientWidth / 2
  }
  function renderFeed() {
    const waiting = cases.length - opened.length
    count.textContent = waiting ? `${waiting} of ${cases.length} waiting for a fix` : "All handed to the agent"
    for (const el of stack.children) {
      const c = cases.find((x) => x.id === el.dataset.case)
      el.toggleAttribute("data-opened", opened.includes(c))
      el.toggleAttribute("data-current", c === current)
      el.querySelector("button").textContent = opened.includes(c) ? "Show session" : c.button || "Fix in new session"
    }
  }
  function stopTimers() {
    timers.forEach(clearTimeout)
    timers = []
  }
  function transcript(c, animate) {
    stopTimers()
    log.replaceChildren()
    line("used", `New session in <b>${esc(c.folder)}</b> · ${esc(c.branch)}`)
    line(
      "msg-u",
      `<span class="quote">${ic("quote")}${esc(c.source.replace(/^Loom's /, ""))}</span><pre>${esc(report(c))}</pre><div>${esc(c.prompt || asked(c.action))}</div>`,
    )
    const rest = [
      ...c.steps.map(
        ([icon, name, code, result]) =>
          () =>
            line(
              "tool",
              `${ic(icon)}<b>${esc(name)}</b><code>${esc(code)}</code><span class="r">${esc(result || "")}</span>`,
            ),
      ),
      () => line("msg-a", `<p>${c.reply}</p>`),
    ]
    if (!animate || reduced) return rest.forEach((step) => step())
    rest.forEach((step, i) => timers.push(setTimeout(step, 250 + i * 520)))
  }
  function show(c, animate) {
    current = c
    crumb.innerHTML = `${esc(c.folder)} / <b>${esc(c.branch)}</b>`
    renderTabs()
    renderFeed()
    transcript(c, animate)
  }
  function reset() {
    stopTimers()
    opened = []
    current = null
    crumb.innerHTML = `checkout-api / <b>feat/refund-cap</b>`
    stack.innerHTML = cases
      .map(
        (c, i) =>
          `<div class="atoast atoast-recovery" data-case="${c.id}"${c.button ? " data-kind=maintenance" : ""} style="animation-delay:${reduced ? 0 : i * 90}ms"><span><strong>${ic(c.button ? "attn" : "circle-x")}${esc(c.title)}</strong><span class="atoast-detail" title="${esc(c.detail)}">${esc(c.detail)}</span><span class="recovery-where">${esc(c.folder)} · ${esc(c.branch)}</span></span><button type="button"></button></div>`,
      )
      .join("")
    log.innerHTML = `<p class="recovery-empty">Pick a failure. <b>Fix in new session</b> opens it here with a report of what you asked for, where, and Git’s state and output.</p>`
    renderTabs()
    renderFeed()
  }
  stack.addEventListener("click", (e) => {
    const button = e.target.closest("button")
    if (!button) return
    const c = cases.find((x) => x.id === button.closest("[data-case]").dataset.case)
    const fresh = !opened.includes(c)
    if (fresh) opened.push(c)
    show(c, fresh)
  })
  tabs.addEventListener("click", (e) => {
    const tab = e.target.closest("[data-recovery-tab]")
    if (tab)
      show(
        cases.find((c) => c.id === tab.dataset.recoveryTab),
        false,
      )
  })
  $("[data-recovery-replay]").onclick = reset
  reset()
}
