function mountDemoSession(host, esc) {
  host.append(document.getElementById("demo-session").content.cloneNode(true))
  const log = host.querySelector("[role=log]")
  const draft = host.querySelector("[data-session-draft]")
  const input = draft.querySelector("textarea")
  function line(kind, html) {
    const row = document.createElement("div")
    row.className = kind
    row.innerHTML = html
    log.append(row)
    log.scrollTop = log.scrollHeight
  }
  function clearDraft() {
    draft.reset()
    draft.hidden = true
  }
  draft.querySelector("[data-clear-draft]").onclick = clearDraft
  draft.onsubmit = (event) => {
    event.preventDefault()
    if (!input.value.trim()) return
    line("msg-u", `<div class="attached-text">${esc(input.value.trim())}</div>`)
    clearDraft()
  }
  function attach(text) {
    input.value = [input.value.trimEnd(), text].filter(Boolean).join("\n\n") + "\n\n"
    draft.hidden = false
    input.focus()
    input.setSelectionRange(input.value.length, input.value.length)
  }
  return { log, line, clearDraft, attach }
}

window.mountReviewDemos = function ({ ic, esc, demoTool, reduced, syncOpenButtons }) {
  const picker = document.getElementById("review-picker")
  const choices = Array.from(picker.querySelectorAll("[data-review-demo]"))
  function selectDemo(key) {
    const selected = choices.find((button) => button.dataset.reviewDemo === key)
    for (const button of choices) {
      button.setAttribute("aria-pressed", String(button === selected))
      const scene = document.getElementById(button.getAttribute("aria-controls"))
      scene.hidden = button !== selected
    }
    return selected
  }
  picker.addEventListener("click", (event) => {
    const choice = event.target.closest("[data-review-demo]")
    if (!choice) return
    selectDemo(choice.dataset.reviewDemo)
    if (choice.dataset.reviewDemo === "review-checkout") checkout.openPicker()
  })

  function workspace(key, folder) {
    const stage = document.querySelector(`[data-review-workspace="${key}"]`)
    const panel = stage.querySelector(".flow-panel")
    const shell = document.getElementById("review-workspace").content.cloneNode(true)
    shell.querySelector("[data-folder]").textContent = folder
    shell.querySelector(".w-panel").append(panel)
    stage.append(shell)
    const chat = mountDemoSession(stage.querySelector(".w-main"), esc)
    const branch = stage.querySelector("[data-branch]")
    const replay = stage.querySelector("[data-replay]")
    const folderName = stage.querySelector("[data-folder]")
    let timer
    function tool(icon, name, command, result = "") {
      chat.line("tool", demoTool(ic(icon), name, command, result))
    }
    function reset(ref, intro) {
      clearTimeout(timer)
      folderName.textContent = folder
      branch.textContent = ref
      chat.log.replaceChildren()
      chat.line("used", intro)
      chat.clearDraft()
    }
    // Replay cancels the one outstanding step, even after the stage moves between page and deck.
    function play(steps) {
      clearTimeout(timer)
      if (reduced) {
        steps.forEach((step) => step())
        return
      }
      let i = 0
      function next() {
        steps[i++]()
        if (i < steps.length) timer = setTimeout(next, 650)
      }
      next()
    }
    return { panel, branch, folderName, replay, ...chat, tool, reset, play }
  }

  function mountCheckout() {
    const session = workspace("review-checkout", "web-app")
    const panel = session.panel
    const result = panel.querySelector("[data-review-result]")
    const pr = reviewFixtures.flags
    const checkout = document.createElement("button")
    checkout.type = "button"
    checkout.dataset.checkout = ""
    checkout.setAttribute("aria-haspopup", "dialog")
    checkout.textContent = "Review PR in web-app"
    session.replay.before(checkout)
    const folders = ["web-app-pr"]
    const review = window.mountPrReview({
      root: result,
      session,
      sample: "flags",
      ic,
      esc,
      selectId: "review-commit",
      authorPush: true,
      syncOpenButtons,
    })
    let lastUsed = "web-app-pr"
    let checkingOut = false
    let created = 0
    let progress
    function openPicker() {
      if (checkingOut) return
      if (!result.hidden) reset()
      desktopPreview.picker(checkout, {
        title: "Review PR in web-app",
        repo: pr.repo,
        placeholder: "Search pull requests or paste a PR URL",
        initial: String(pr.number),
        options: [
          {
            key: String(pr.number),
            name: pr.title,
            branch: pr.branch,
            base: pr.base,
            author: pr.author,
            review: pr.review,
            time: "2m",
            search: `#${pr.number} ${pr.url}`,
          },
          {
            key: "1124",
            name: "feat(theme): semantic surface tokens",
            branch: "feat/surface-tokens",
            status: "Merged",
            disabled: true,
            time: "3d",
            search: "#1124 https://github.com/acme/web-app/pull/1124",
          },
        ],
        choose: chooseFolder,
      })
    }
    function reset() {
      if (progress?.open) progress.close()
      session.reset("main", "Three local edits in <b>web-app</b>. The review can happen in a different worktree.")
      session.line("msg-u", `Could you review this?<br><code>${esc(reviewFixtures.flags.url)}</code>`)
      panel.closest(".w-panel").hidden = true
      checkingOut = false
      checkout.hidden = false
      checkout.disabled = false
      checkout.textContent = "Review PR in web-app"
      result.hidden = true
      review.reset({ commitsOpen: true })
    }
    function chooseFolder() {
      if (checkingOut) return
      if (!result.hidden) return review.open()
      desktopPreview.picker(checkout, {
        title: "Where should #1131 be checked out?",
        placeholder: "Search worktrees",
        initial: lastUsed,
        options: [
          { name: "web-app", key: "web-app", branch: "main", status: "3 uncommitted changes", disabled: true },
          ...folders.map((name) => ({
            name,
            key: name,
            branch: "main",
            status: "No uncommitted changes",
            last: name === lastUsed,
          })),
          {
            name: "web-app-alpha",
            key: "web-app-alpha",
            branch: "feat/search-index",
            pr: "open",
            status: "No uncommitted changes",
            last: lastUsed === "web-app-alpha",
          },
          {
            name: "New worktree",
            key: "new",
            status: `Creates ${created ? `pr-1131-${created + 1}` : "pr-1131"} next to your other worktrees`,
          },
        ],
        choose: checkOut,
      })
    }
    checkout.addEventListener("click", openPicker)
    function checkOut(choice) {
      if (checkingOut) return
      checkingOut = true
      checkout.disabled = true
      const create = choice === "new"
      const destination = create ? (created ? `pr-1131-${created + 1}` : "pr-1131") : choice
      session.play([
        () => {
          checkout.textContent = "Checking out #1131…"
          progress = desktopPreview.open(checkout, {
            title: "Review PR",
            description: `${destination} · main`,
            body: `<div class="wts-git-run"><div class="wts-git-run-status"><span class="wts-spinner"></span>Checking out #1131 ${pr.branch}…</div></div>`,
          })
        },
        () => {
          if (progress.open) progress.close()
          checkingOut = false
          if (create) {
            created++
            folders.push(destination)
          }
          lastUsed = destination
          checkout.hidden = true
          checkout.textContent = "Review PR in web-app"
          session.reset(pr.branch, `Review #1131 · <b>${esc(destination)}</b>`)
          session.folderName.textContent = destination
          result.hidden = false
          panel.closest(".w-panel").hidden = false
          session.line(
            "used",
            `The PR panel is open. #${pr.number} changes has both commits against ${pr.base}; the three edits are still in web-app on main.`,
          )
          review.open(
            result.checkVisibility() &&
              (document.activeElement === document.body || panel.contains(document.activeElement)),
          )
        },
      ])
    }
    session.replay.addEventListener("click", () => {
      reset()
      openPicker()
    })
    reset()
    return { openPicker, chooseFolder }
  }

  const refunds = workspace("prs", "checkout-api-partial-refunds")
  refunds.log.id = "pr-convo"
  const threads = window.mountPrReview({
    root: refunds.panel,
    session: refunds,
    sample: "refunds",
    ic,
    esc,
    primary: true,
    syncOpenButtons,
  })
  function resetRefunds() {
    refunds.reset("feat/partial-refunds", "Review session · <b>#481</b>")
    refunds.line("msg-u", "Can we ship partial refunds?")
    refunds.line(
      "msg-a",
      "<p>All three checks pass. There’s still a question on <code>limits.ts:42</code>: should every merchant get the same refund cap?</p>",
    )
    threads.reset()
  }
  refunds.replay.addEventListener("click", resetRefunds)
  resetRefunds()
  const checkout = mountCheckout()
  const authorReviews = { prs: threads }
  for (const sample of ["ready", "draft"]) {
    const pr = reviewFixtures[sample]
    const session = workspace(sample, sample === "draft" ? "checkout-api-fx-rounding" : "checkout-api-receipts")
    const panel = window.mountPrReview({ root: session.panel, session, sample, ic, esc, syncOpenButtons })
    function reset() {
      session.reset(pr.branch, `Session · <b>#${pr.number}</b>`)
      session.line(
        "msg-u",
        sample === "draft" ? "Is the rounding fix ready for review?" : "What’s left before this ships?",
      )
      session.line(
        "msg-a",
        sample === "draft"
          ? "The half-cent regression test passes. The PR is still a draft."
          : "The receipt test and build passed. The reviewer approved the latest commit.",
      )
      panel.reset({ startTab: sample === "draft" ? "description" : "checks" })
    }
    session.replay.onclick = reset
    reset()
    authorReviews[sample] = panel
  }
  const ci = workspace("ci-repair", "web-app")
  const checks = window.mountPrReview({ root: ci.panel, session: ci, sample: "flags", ic, esc, syncOpenButtons })
  function resetCI() {
    ci.reset("feat/flag-cache", "Review session for <b>#1131</b>. The bundle builds, but the expiry test is red.")
    ci.tool("checklist", "Shell", "gh pr checks 1131", "tests / flag expiry · failed")
    ci.line(
      "msg-a",
      "<p>There’s a cached <code>true</code> and a fresh <code>false</code>. The failed assertion is in Logs.</p>",
    )
    checks.reset({ startTab: "checks" })
  }
  ci.replay.addEventListener("click", resetCI)
  resetCI()
  selectDemo(choices[0].dataset.reviewDemo)
  return { selectDemo, startCheckout: checkout.chooseFolder, showAuthorReview: (key) => authorReviews[key].open() }
}
