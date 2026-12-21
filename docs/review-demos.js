function mountDemoSession(host, esc) {
  host.append(document.getElementById("demo-session").content.cloneNode(true))
  const log = host.querySelector("[role=log]")
  const draft = host.querySelector("[data-session-draft]")
  const input = draft.querySelector("textarea")
  const attachments = draft.querySelector(".review-attachments")
  function line(kind, html) {
    const row = document.createElement("div")
    row.className = kind
    row.innerHTML = html
    log.append(row)
    log.scrollTop = log.scrollHeight
  }
  function clearDraft() {
    attachments.replaceChildren()
    draft.reset()
    draft.hidden = true
  }
  draft.querySelector("[data-clear-draft]").onclick = clearDraft
  draft.onsubmit = (event) => {
    event.preventDefault()
    const text = [input.value.trim(), ...Array.from(attachments.children, (chip) => chip.value)]
      .filter(Boolean)
      .join("\n\n")
    if (!text) return
    line("msg-u", `<div class="attached-text">${esc(text)}</div>`)
    clearDraft()
  }
  function attach(text) {
    const chip = document.createElement("button")
    chip.type = "button"
    chip.value = text
    const label = text.split("\n", 1)[0]
    chip.textContent = `×  ${label}`
    chip.setAttribute("aria-label", `Remove ${label}`)
    chip.title = text
    chip.onclick = () => chip.remove()
    attachments.append(chip)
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
        title: "Where should you review #1131?",
        placeholder: "Search worktrees",
        initial: lastUsed,
        options: [
          { name: "No checkout", key: "preview", branch: "main", status: "Read GitHub’s diff in a new session" },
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
      if (choice === "preview") {
        checkout.hidden = true
        session.reset("main", "Review #1131 · <b>web-app</b>")
        session.folderName.textContent = "web-app"
        result.hidden = false
        panel.closest(".w-panel").hidden = false
        session.line("used", "The PR and its diff are open. The branch and all three local edits are unchanged.")
        review.open(false)
        return
      }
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

  function mountQueue() {
    const session = workspace("queue", "web-app")
    const panel = session.panel
    const refundsTicket = ["PAY-412", "Let merchants refund part of a charge"]
    const rows = [
      ["refunds", "Changes requested", "bad", ["Mine", "Sprint", "Activity"], refundsTicket],
      ["flags", "Review requested", "new", ["Review requested", "Sprint"], ["WEB-207", "Speed up feature flag reads"]],
      ["ready", "Ready to merge", "good", ["Mine", "Sprint", "Activity"], refundsTicket],
      ["draft", "Draft", "neutral", ["Mine"]],
    ]
    panel.innerHTML = `<div class="wpq">
      <div class="wpq-list"><div class="wcp-resize" role="separator" tabindex="0" aria-orientation="vertical" aria-label="Pull requests" title="Drag to resize, double-click to reset"></div><div class="wpq-controls">
      <div class="wpq-search">${desktopPreview.searchField("Search pull requests or paste a PR link")}
      <div class="wpq-sort"></div>
      <button type="button" class="ibtn" data-refresh-queue aria-label="Refresh" title="Refresh">${ic("refresh")}</button>
      <button type="button" class="ibtn" data-expand-queue aria-label="Full width" aria-pressed="false" title="Full width">${ic("expand-h")}</button></div>
      <div class="wpq-chips"></div></div>
      <div class="wpq-scroll"></div></div>
      <div class="wpq-preview"><div class="wpq-bar"><button type="button" class="wpq-back">‹ Back to list</button>
      <span class="wts-spacer"></span><button type="button" class="gbtn" data-full>Open in tab ↗</button></div>
      <div class="wpq-empty">Select a pull request to preview it here.</div></div></div>`
    const root = panel.querySelector(".wpq")
    const stage = root.closest(".workflow-win")
    const expand = root.querySelector("[data-expand-queue]")
    function updateExpansion() {
      const active = stage.classList.contains("review-expanded")
      for (const button of stage.querySelectorAll("[data-expand-queue], [data-expand-review]")) {
        const label = active ? "Exit full width" : "Full width"
        button.setAttribute("aria-pressed", String(active))
        button.setAttribute("aria-label", label)
        if (button === expand) button.title = label
        else button.dataset.tip = label
        button.innerHTML = ic(active ? "collapse-h" : "expand-h")
      }
    }
    expand.onclick = () => stage.classList.toggle("review-expanded")
    new MutationObserver(updateExpansion).observe(stage, { attributes: true, attributeFilter: ["class"] })
    stage.addEventListener("keydown", (event) => {
      if (event.defaultPrevented || event.isComposing) return
      if (event.key === "Escape" && stage.classList.contains("review-expanded")) {
        stage.classList.remove("review-expanded")
      } else if ((event.metaKey || event.ctrlKey) && event.altKey && event.code === "KeyF") expand.click()
      else return
      event.preventDefault()
      event.stopPropagation()
    })
    const preview = root.querySelector(".wpq-preview")
    const input = root.querySelector("input")
    const chips = root.querySelector(".wpq-chips")
    const sort = mountQueueSort(root.querySelector(".wpq-sort"), ["Priority", "Newest", "Oldest"])
    const newest = ["flags", "refunds", "ready", "draft"]
    const list = root.querySelector(".wpq-scroll")
    const full = root.querySelector("[data-full]")
    const sources = new Set()
    const collapsed = new Set()
    let top = 0
    const reviews = new Map()
    let selected
    const storageKey = "loom-demo-queue"
    const pane = root.querySelector(".wpq-list")
    const handle = pane.querySelector(".wcp-resize")
    let width, dragOffset
    function resize(size) {
      width = size === undefined ? undefined : Math.max(232, Math.min(root.clientWidth - 320, Math.round(size)))
      if (width) root.style.setProperty("--wpq-width", `${width}px`)
      else root.style.removeProperty("--wpq-width")
      save()
    }
    const pointerX = (event) => (event.clientX * root.clientWidth) / root.getBoundingClientRect().width
    handle.onpointerdown = (event) => {
      if (event.button !== 0 || !event.isPrimary) return
      event.preventDefault()
      dragOffset = pointerX(event) - pane.offsetWidth
      handle.setPointerCapture(event.pointerId)
    }
    handle.onpointermove = (event) => {
      if (handle.hasPointerCapture(event.pointerId)) resize(pointerX(event) - dragOffset)
    }
    handle.ondblclick = () => resize()
    handle.onkeydown = (event) => {
      if (event.key === "ArrowLeft") resize(pane.offsetWidth - 16)
      else if (event.key === "ArrowRight") resize(pane.offsetWidth + 16)
      else if (event.key === "Enter") resize()
      else return
      event.preventDefault()
      event.stopPropagation()
    }
    const dimensions = new ResizeObserver(() => {
      handle.setAttribute("aria-valuemin", "232")
      handle.setAttribute("aria-valuemax", String(Math.max(232, root.clientWidth - 320)))
      handle.setAttribute("aria-valuenow", String(pane.offsetWidth))
    })
    dimensions.observe(pane)
    dimensions.observe(root)
    function save() {
      try {
        localStorage.setItem(
          storageKey,
          JSON.stringify({
            query: input.value,
            sources: [...sources],
            sort: sort.value,
            selected,
            width,
            collapsed: [...collapsed],
            top,
          }),
        )
      } catch {}
    }
    function linkedSample() {
      const link = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/([1-9]\d*)(?:[/?#][^\s]*)?$/i.exec(
        input.value.trim(),
      )
      if (!link) return
      return rows.find(([key]) => {
        const pr = reviewFixtures[key]
        return pr.repo.toLowerCase() === link[1].toLowerCase() && String(pr.number) === link[2]
      })?.[0]
    }
    function paint() {
      const linked = linkedSample()
      const matches = rows.filter(([key, , , , ticket = []]) => {
        if (linked) return key === linked
        const pr = reviewFixtures[key]
        return `${pr.repo} #${pr.number} ${pr.title} ${pr.branch} ${pr.author} ${ticket.join(" ")}`
          .toLowerCase()
          .includes(input.value.trim().toLowerCase())
      })
      chips.innerHTML = ["Mine", "Sprint", "Review requested", "Activity"]
        .map((name) => {
          const requested = name === "Review requested"
          return `<button class="wpr-chip" data-source="${name}" data-group="${requested ? "you" : ""}" aria-pressed="${sources.has(name)}">${requested ? '<span class="wpr-chip-mark"></span>' : ""}${name} ${matches.filter((row) => row[3].includes(name)).length}</button>`
        })
        .join("")
      if (sort.value !== "Priority")
        matches.sort(([a], [b]) => (newest.indexOf(a) - newest.indexOf(b)) * (sort.value === "Newest" ? 1 : -1))
      const visible = linked ? matches : matches.filter((row) => row[3].some((name) => sources.has(name)))
      const ticketLine = ([id, title]) =>
        `<span class="wpq-ticket" title="${id} ${esc(title)}"><span class="wpq-ticket-id">${id}</span> ${esc(title)}</span>`
      const card = ([key, status, tone, , ticket], grouped) => {
        const pr = reviewFixtures[key]
        return `<button class="wpq-card" data-sample="${key}" aria-pressed="${selected === key}"><span class="wpq-line">${ic("pr")} ${esc(pr.repo.split("/").pop())} #${pr.number}</span><span class="wpq-title">${esc(pr.title)}</span>${ticket && !grouped ? ticketLine(ticket) : ""}<span class="wpq-meta">@${esc(pr.author)} · ${esc(pr.branch)}</span><span class="wpq-facts"><span data-tone="${tone}">${status}</span></span></button>`
      }
      function group(items) {
        const clusters = []
        for (const row of items) {
          const cluster = row[4] && clusters.find((c) => c.ticket === row[4])
          if (cluster) cluster.rows.push(row)
          else clusters.push({ ticket: row[4], rows: [row] })
        }
        return clusters
          .map(({ ticket, rows: cards }) =>
            ticket && cards.length > 1
              ? `<div class="wpq-ticket-group" role="group" aria-label="${ticket[0]} ${esc(ticket[1])}">${ticketLine(ticket)}${cards.map((row) => card(row, true)).join("")}</div>`
              : card(cards[0], false),
          )
          .join("")
      }
      const lanes = [
        ["Needs you", ["refunds", "flags"]],
        ["Ready to merge", ["ready"]],
        ["Draft", ["draft"]],
      ]
      list.innerHTML =
        (sort.value === "Priority"
          ? lanes
              .map(([title, keys]) => {
                const cards = visible.filter(([key]) => keys.includes(key))
                if (!cards.length) return ""
                return `<details ${!linked && collapsed.has(title) ? "" : "open"}><summary>${title} · ${cards.length}</summary>${group(cards)}</details>`
              })
              .join("")
          : group(visible)) || "No matching pull requests"
      for (const lane of list.querySelectorAll("details")) {
        lane.ontoggle = () => {
          if (!lane.isConnected || linked) return
          const title = lane.querySelector("summary").textContent.split(" · ")[0]
          if (lane.open) collapsed.delete(title)
          else collapsed.add(title)
          save()
        }
      }
      list.scrollTop = top
      save()
    }
    list.onscroll = () => {
      top = list.scrollTop
      save()
    }
    function select(key) {
      selected = key
      root.toggleAttribute("data-preview", !!key)
      root.removeAttribute("data-full")
      preview.querySelector(".wpq-empty").hidden = !!key
      preview.querySelector(".wpq-bar").hidden = !key
      full.textContent = "Open in tab ↗"
      if (key && !reviews.has(key)) {
        const dock = document.createElement("div")
        dock.dataset.scene = `queue-${key}`
        preview.append(dock)
        const review = window.mountPrReview({
          root: dock,
          session,
          sample: key,
          ic,
          esc,
          selectId: `queue-${key}-commit`,
          syncOpenButtons,
        })
        reviews.set(key, { dock, review })
        const expanded = stage.classList.contains("review-expanded")
        review.reset()
        stage.classList.toggle("review-expanded", expanded)
      }
      for (const [id, { dock }] of reviews) dock.hidden = id !== key
      paint()
    }
    full.onclick = () => {
      const opened = root.toggleAttribute("data-full")
      full.textContent = opened ? "‹ Pull requests" : "Open in tab ↗"
      reviews.get(selected).review.open(false)
    }
    preview.querySelector(".wpq-back").onclick = () => select()
    chips.onclick = (event) => {
      const name = event.target.closest("button")?.dataset.source
      if (!name) return
      if (!sources.has(name)) sources.add(name)
      else if (sources.size > 1) sources.delete(name)
      paint()
    }
    list.onclick = (event) => {
      const key = event.target.closest("button")?.dataset.sample
      if (key) select(key)
    }
    input.oninput = paint
    input.onkeydown = (event) => {
      if (event.key !== "Enter" || event.isComposing) return
      const key = linkedSample()
      if (key) select(key)
    }
    root.querySelector("[data-refresh-queue]").onclick = () => {
      reviews.get(selected)?.dock.querySelector("[data-pr-refresh]")?.click()
      paint()
    }
    sort.onchange = paint
    session.replay.onclick = () => {
      session.reset("main", "Review pull requests from this session.")
      stage.classList.remove("review-expanded")
      sources.clear()
      collapsed.clear()
      top = 0
      sources.add("Sprint")
      input.value = ""
      sort.value = "Priority"
      resize()
      for (const { review } of reviews.values()) review.reset()
      select()
    }
    session.reset("main", "Review pull requests from this session.")
    try {
      const state = JSON.parse(localStorage.getItem(storageKey))
      if (state) {
        if (typeof state.query === "string") input.value = state.query
        if (Array.isArray(state.collapsed)) for (const title of state.collapsed) collapsed.add(title)
        if (Number.isFinite(state.top)) top = state.top
        if (Number.isFinite(state.width)) {
          width = state.width
          root.style.setProperty("--wpq-width", `${width}px`)
        }
        if (["Priority", "Newest", "Oldest"].includes(state.sort)) sort.value = state.sort
        for (const name of state.sources) if (rows.some((row) => row[3].includes(name))) sources.add(name)
        if (rows.some((row) => row[0] === state.selected)) selected = state.selected
      }
    } catch {}
    if (!sources.size) sources.add("Sprint")
    select(selected)
  }
  mountQueue()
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
