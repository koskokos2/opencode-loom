window.mountPrReview = function ({
  root,
  session,
  sample,
  ic,
  esc,
  selectId,
  primary = false,
  authorPush = false,
  syncOpenButtons,
}) {
  const fixture = reviewFixtures[sample]
  let pr, busy, received, timer, visible, tab, nextId
  let passedOpen = false
  // Which thread groups the Threads tab shows; null until changed, so each PR opens on its default. Threads already
  // on screen stay there until the filter changes, as in the plugin.
  let shownGroups = null
  let stay = new Set()
  let railShown = true
  let railWide = false
  let railMenu = false
  const groups = new Map()
  const $ = (selector) => root.querySelector(selector)
  const $$ = (selector) => Array.from(root.querySelectorAll(selector))
  const stage = root.closest(".workflow-win")
  const iconButton = (attr, icon, name) =>
    `<button type="button" class="ibtn" ${attr} aria-label="${name}" data-tip="${name}">${ic(icon)}</button>`
  const action = (label, attrs, glyph) =>
    `<button type="button" data-component="button-v2" data-size="small" data-variant="ghost" ${attrs}>${glyph ? ic(glyph) : ""}${label}</button>`
  root.classList.add("review-dock")
  root.innerHTML = `
    <div class="ptabs" role="tablist" aria-label="Review panels">
      <button class="ptab2" data-panel="pr">${ic("pr")} #${fixture.number} PR</button>
      <button class="ptab2" data-panel="changes" hidden>${ic("changes")} #${fixture.number} changes</button>
      <span class="ptabs-end">
        ${authorPush ? '<button class="gbtn simulate-push" data-author-push title="Simulate the author pushing an expiry fix">Simulate push</button>' : ""}
        ${iconButton("data-expand-review", "expand-h", "Full width")}
      </span>
    </div>
    <div class="wpr" data-view="pr">
      <header class="wpr-head"><div class="wpr-title-row"><span class="wpr-state-icon"></span><h4 class="wpr-title"><a href="${esc(fixture.url)}" data-github-link>${fixture.title}</a></h4>
        <div class="wpr-title-tools"><span class="wpr-title-num" title="${fixture.repo} #${fixture.number}"><span class="wpr-title-repo">${fixture.repo.split("/").pop()}</span><span>#${fixture.number}</span></span>
        ${iconButton("data-pr-close", "pr-closed", "Close pull request")}
        ${iconButton("data-pr-refresh", "refresh", "Refresh review")}
        </div></div>
        <div class="wpr-meta-stack"><div class="wpr-meta-row"><button class="wpr-branch-inline" data-copy-branch title="Copy branch name">${fixture.branch} → ${fixture.base}</button>
          <button class="wpr-meta-stats" data-view-changes aria-label="Open the PR's changes" data-tip="Open the PR's changes"><span class="wpr-added"></span> <span class="wpr-deleted"></span></button></div>
          <div class="wpr-meta-row wpr-meta-who-row"><span class="wpr-meta-who"><button type="button" class="wpr-meta-author wpr-rev-link" data-reviewer="${esc(fixture.author)}" data-author-link><span>@${fixture.author}</span></button><span class="wpr-meta-sep">·</span>2m<span class="wpr-meta-sep" data-status-sep>·</span><span class="wpr-inline-status" data-review-status></span>
            ${
              fixture.author !== fixture.viewer || fixture.mergeState
                ? `<span class="wpr-review-actions">${fixture.author !== fixture.viewer ? '<button class="wpr-approve" data-approve>✓ Approve</button><button class="wpr-request-changes" data-request-changes>Request changes</button>' : ""}${fixture.mergeState ? '<span class="wpr-merge-wrap"><button type="button" data-merge class="wpr-merge">Merge</button></span>' : ""}</span>`
                : ""
            }
            </span><span class="wpr-revs-inline"></span><div class="wpr-revs-summary" hidden><button type="button" class="wpr-revs-summary-button" data-revs-summary aria-haspopup="menu" aria-expanded="false"></button><div class="wpr-menu wpr-revs-menu" role="menu" aria-label="Reviewers" hidden></div></div></div></div>
      </header>
      <div class="wpr-blockers" data-ci-blocker hidden><div class="wpr-blocker-row"><span class="wpr-dot" data-state="changes"></span><button class="wpr-blocker-link" data-go-checks></button>${action("Fix CI", "data-pr-ci", "fix")}</div></div>
      <div class="wpr-blockers" data-draft-blocker hidden><div class="wpr-blocker-row"><span class="wpr-dot" data-state="draft"></span><span class="wpr-blocker-text">Draft pull request</span>${action("Mark ready", "data-mark-ready")}</div></div>
      <div class="wpr-blockers" data-new-commit hidden><div class="wpr-blocker-row"><span class="wpr-dot" data-state="pending"></span><span class="wpr-blocker-text">1 new commit on the PR to pull</span><button class="gbtn" data-pull-commit>Pull</button></div></div>
      <nav class="wpr-tabs" role="tablist" aria-label="Pull request views">
        ${[
          ["threads", "Threads", "threads"],
          ["convo", "Conversation", "comment"],
          ["checks", "Checks", "circle-check"],
          ["description", "Description", "file"],
        ]
          .map(
            ([key, label, icon]) =>
              `<button type="button" class="wpr-tab" data-pr-tab="${key}" data-label="${label}"><span class="wpr-dot" hidden></span><span class="wpr-tab-icon">${ic(icon)}</span><span class="wpr-tab-label">${label}</span> <span class="tc wpr-tab-count"></span></button>`,
          )
          .join("")}</nav>
      <div class="wpr-thread-bar" data-filters>
        <span class="wpr-thread-chips" role="group" aria-label="Show threads" data-chips></span>
        ${action("Fix all", 'data-pr-fix="all"', "fix")}${action("Ask all", 'data-pr-ask="all"', "ask")}${action("Mark seen", "data-pr-seen hidden", "seen")}
        <span class="wpr-rail-toggle" hidden>${iconButton('data-rail-toggle aria-pressed="true"', "tree", "Hide files with comments")}</span>
      </div>
      <div class="wpr-body"><div class="wpr-scroll">
        <div data-body="threads"><p class="wpr-muted wpr-empty-tab" data-no-threads hidden>No unresolved review threads.</p></div>
        <div class="wpr-desc-pane" data-body="description" hidden><div class="wpr-markdown"><p>${esc(fixture.description)}</p></div></div>
        <div data-body="checks" hidden>
          <div class="wpr-tab-head" data-check-actions>${action("Fix CI", "data-fix-ci", "fix")}${action("Re-run failed", "data-rerun-failed", "refresh")}${action("Re-run all", "data-rerun-all", "refresh")}</div>
          <div class="wpr-checks-list" data-check-list><button class="wpr-passed-toggle" data-passed hidden></button></div>
        </div>
        <div data-body="convo" hidden><div class="wpr-tab-head">${action("Mark all read", "data-mark-all", "check")}${action("Comment", "data-compose", "plus")}</div>
          <form class="wpr-reply-box wpr-convo-compose" data-convo-form hidden><textarea class="wpr-reply-input" aria-label="PR conversation comment" placeholder="Comment on pull request…"></textarea>
          <div class="wpr-reply-foot"><span class="wpr-spacer"></span><button type="button" class="wpr-reply-ghost" data-cancel>Cancel</button><button class="wpr-reply-btn wpr-reply-primary" type="submit" disabled>Post comment${desktopPreview.keyHint()}</button></div></form><div class="wpr-convo-section" data-convo-list></div></div>
      </div><aside class="wpr-rail" aria-label="Files with comments" hidden><div class="wpr-rail-head">Files with comments</div></aside></div>
      <span class="review-feedback" role="status"></span>
    </div><div data-view="changes" class="review-changes" hidden></div>`
  if (primary) $('[data-view="pr"]').id = "pr-panel"
  // Mirrors the plugin: at or below 560px the review and merge buttons get their own line, and at or below 420px the
  // title keeps to three lines, reviewers become counts and tabs become icons. Above 1500px the PR number and buttons
  // follow the title instead of the right edge.
  new ResizeObserver(([entry]) => {
    const width = entry.contentRect.width
    $(".wpr-meta-who-row").toggleAttribute("data-stacked-actions", width <= 560)
    $('[data-view="pr"]').toggleAttribute("data-tools-inline", width > 1500)
    const narrow = width <= 420
    if (narrow !== $('[data-view="pr"]').hasAttribute("data-narrow")) {
      $('[data-view="pr"]').toggleAttribute("data-narrow", narrow)
      for (const button of $$("[data-pr-tab]")) button.title = narrow ? button.dataset.label : ""
      if (pr) paintReviewers()
    }
    if (railWide !== width >= 720) {
      railWide = width >= 720
      railMenu = false
      if (pr) paintThreads()
    }
    joinMeta()
  }).observe($('[data-view="pr"]'))
  let chipsFrame = 0
  new ResizeObserver(() => {
    chipsFrame ||= requestAnimationFrame(() => {
      chipsFrame = 0
      if (pr) paintChips()
    })
  }).observe($("[data-filters]"))
  // Mirrors the plugin: the branch and author lines share a line only when the whole author line fits beside the
  // branch line, with the branch name cut to 200px if it must.
  function joinMeta() {
    const stack = $(".wpr-meta-stack")
    const [branchRow, whoRow] = stack.children
    stack.removeAttribute("data-joined")
    if (whoRow.hasAttribute("data-stacked-actions")) return
    stack.setAttribute("data-measure", "")
    const branch = branchRow.querySelector(".wpr-branch-inline")
    const need = whoRow.scrollWidth + 25 + branchRow.scrollWidth - Math.max(0, branch.scrollWidth - 200)
    stack.removeAttribute("data-measure")
    const style = getComputedStyle(stack)
    const room = stack.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
    stack.toggleAttribute("data-joined", need <= room)
  }
  const pushButton = $("[data-author-push]")
  if (pushButton) session.replay.before(pushButton)
  const scene = root.dataset.scene || stage.closest(".stage").dataset.reviewWorkspace
  for (const button of $$("[data-panel], [data-pr-tab]")) {
    const key = button.dataset.panel || button.dataset.prTab
    const pane = button.dataset.panel ? $(`[data-view="${key}"]`) : $(`[data-body="${key}"]`)
    pane.id ||= `${scene}-${key}-pane`
    button.id = `${scene}-${key}-tab`
    button.setAttribute("role", "tab")
    button.setAttribute("aria-controls", pane.id)
    pane.setAttribute("role", "tabpanel")
    pane.setAttribute("aria-labelledby", button.id)
  }
  const diff = mountReviewDiff($('[data-view="changes"]'), {
    model: () => pr,
    selectId,
    ic,
    esc,
    attachLine(file, line) {
      if (stage.classList.contains("review-expanded")) $("[data-expand-review]").click()
      session.attach(`${file.path}:L${line.n}\n${line.text}`)
    },
    postThread(file, line, hunk, body) {
      const id = nextId++
      pr.threads.push({ id, file: file.key, line, hunk, comments: [{ who: pr.viewer, body }] })
      stay.add(id)
      paint()
      return id
    },
    openThread(id) {
      showPanel("pr")
      const thread = pr.threads.find((t) => t.id === id)
      if (!matches(thread)) {
        shownGroups = new Set([...groupsShown(), groupOf(thread)])
        stay = new Set()
      }
      setTab("threads")
      jumpToGroup(thread.file, id)
    },
    askLine(file, line, text) {
      session.line(
        "msg-u",
        `<span class="quote">${esc(file.path)}:L${line.n}</span><pre>${esc(line.text)}</pre><div>${esc(text)}</div>`,
      )
      const thread = pr.threads.find(
        (t) => !t.done && t.file === file.key && t.line === line.n && line.kind !== "del" && t.fix?.old === line.text,
      )
      session.line(
        "msg-a",
        `<p>${esc(thread?.assessment ?? "The question and selected line are in this session. Nothing was posted to the PR.")}</p>`,
      )
    },
  })

  function feedback(text) {
    $(".review-feedback").textContent = text
  }
  function selectTab(button, selected) {
    button.classList.toggle("on", selected)
    button.setAttribute("aria-selected", String(selected))
    button.toggleAttribute("data-active", selected)
    button.tabIndex = selected ? 0 : -1
    document.getElementById(button.getAttribute("aria-controls")).hidden = !selected
  }
  function showPanel(name, focus = true) {
    for (const button of $$("[data-panel]")) {
      const selected = button.dataset.panel === name
      if (selected) button.hidden = false
      selectTab(button, selected)
      if (selected && focus) button.focus({ preventScroll: true })
    }
  }
  function openDiff(all, path) {
    showPanel("changes")
    if (all) diff.all()
    if (path) diff.reveal(path)
  }
  const readingPositions = new Map()
  function setTab(name) {
    const scroll = $(".wpr-scroll")
    if (tab && tab !== name) readingPositions.set(tab, scroll.scrollTop)
    const top = tab === name ? scroll.scrollTop : readingPositions.get(name) || 0
    tab = name
    for (const button of $$("[data-pr-tab]")) {
      selectTab(button, button.dataset.prTab === name)
    }
    paint()
    scroll.scrollTop = top
  }
  const groupOf = (t) => (t.done ? "resolved" : yourTurn(t) ? "you" : "others")
  // Your own PR opens on the threads waiting for you; someone else's on every open thread.
  const groupsShown = () => shownGroups ?? new Set(pr.author === pr.viewer ? ["you"] : ["you", "others"])
  function matches(t) {
    return groupsShown().has(groupOf(t)) || stay.has(t.id)
  }
  const GROUPS = [
    ["you", "Waiting for you", "Show or hide open threads where someone else had the last word"],
    ["others", "Waiting on others", "Show or hide open threads that aren't waiting for you"],
    ["resolved", "Resolved", "Show or hide resolved threads"],
  ]
  // Chips drop their labels from the right until the bar fits on one line.
  function paintTool(selector, icon, label) {
    const button = $(selector)
    button.innerHTML = `${ic(icon)}<span class="wpr-tool-label">${label}</span>`
    button.setAttribute("aria-label", label)
    button.dataset.label = label
  }
  // Mirrors the plugin: the actions become icons first, then the chips drop their labels from the right.
  function paintChips() {
    const bar = $("[data-filters]")
    const box = $("[data-chips]")
    const chips = GROUPS.map(([key, label, tip]) => [
      key,
      label,
      tip,
      pr.threads.filter((t) => groupOf(t) === key).length,
    ])
    const render = (folded) =>
      (box.innerHTML = chips
        .map(
          ([key, label, tip, n], i) =>
            `<button type="button" class="wpr-chip" data-chip="${key}" data-group="${key}"${n ? "" : " data-empty"} aria-pressed="${groupsShown().has(key)}" aria-label="${label}, ${n}" data-tip="${tip}"><span class="wpr-chip-mark" aria-hidden="true">${key === "resolved" ? "✓" : ""}</span>${i < chips.length - folded ? `<span class="wpr-chip-label">${label}</span>` : ""}<span class="wpr-chip-count">${n}</span></button>`,
        )
        .join(""))
    box.hidden = !chips.length
    const fits = () => {
      const mids = [...bar.querySelectorAll(":scope > *, .wpr-chip")]
        .map((el) => el.getBoundingClientRect())
        .filter((r) => r.width > 0 && r.height > 0)
        .map((r) => r.top + r.height / 2)
      return !mids.length || Math.max(...mids) - Math.min(...mids) < 6
    }
    const compact = (on) => {
      bar.toggleAttribute("data-compact", on)
      for (const button of bar.querySelectorAll("[data-label]")) {
        if (on) button.dataset.tip = button.dataset.label
        else delete button.dataset.tip
      }
    }
    let folded = 0
    compact(false)
    render(0)
    if (bar.offsetParent && !fits()) compact(true)
    while (folded < chips.length && bar.offsetParent && !fits()) render(++folded)
  }
  function isWarning(comment) {
    return (
      /^\s*>\s*\[!(WARNING|CAUTION|IMPORTANT)\]/im.test(comment.body) ||
      /⚠|🚨|❌|⛔|🔴/u.test(comment.body) ||
      (comment.bot &&
        /\b(fail(ed|ure|ing|s)?|vulnerab\w*|security|breaking|critical|high severity|leak(s|ed|ing)?|exposed|secret)\b/i.test(
          comment.body,
        ))
    )
  }
  // Routine bot report edits stay read. A new warning brings the report back for review.
  function editedSinceRead(c) {
    return c.who !== pr.viewer && c.read && (c.revision || 0) > (c.readRevision || 0) && (!c.bot || isWarning(c))
  }
  const isRead = (c) => c.who === pr.viewer || (c.read && !editedSinceRead(c))
  function setCommentRead(c, read) {
    c.read = read
    c.readRevision = read ? c.revision : undefined
    c.open = undefined
  }
  // Read comments and resolved threads start collapsed until you expand them.
  const commentFolded = (c) => !!isRead(c) && !c.open
  const threadFolded = (t) => t.collapsed ?? !!t.done
  const firstLine = (body) => body.split("\n").find((line) => line.trim()) || ""
  function avatar(login) {
    let hash = 0
    for (const char of login) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
    const initials = login
      .split(/[-_.]/)
      .filter(Boolean)
      .map((part) => part[0])
      .join("")
      .slice(0, 2)
      .toUpperCase()
    // Local identicons keep the demo independent of real GitHub accounts.
    const pixels = []
    for (let i = 0; i < 15; i++) {
      if (!((hash >>> (i + 1)) & 1)) continue
      const x = i % 3
      const y = Math.floor(i / 3) + 1
      pixels.push(`M${x + 1} ${y}h1v1h-1z`, `M${5 - x} ${y}h1v1h-1z`)
    }
    const image = `<svg width="100%" height="100%" viewBox="0 0 7 7"><rect width="7" height="7" fill="#eff1f4"/><path fill="hsl(${hash % 360} 48% 47%)" d="${pixels.join("")}"/></svg>`
    return `<span class="wpr-avatar" style="--wpr-avatar-hue:${hash % 360}" aria-hidden="true">${pixels.length && login !== "you" ? image : esc(initials)}</span>`
  }
  const reviewerState = (r) => (r.mark === "✓" ? "approved" : r.mark === "×" ? "changes" : "pending")
  // GitHub drops a code owner's review request once they review, so the lock replaces only the pending clock.
  const codeOwnerPending = (r) => r.codeOwner && reviewerState(r) === "pending"
  const revIcon = (body, width = 1.5) =>
    `<svg class="wpr-rev-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`
  const lockIcon = revIcon('<rect x="3" y="7" width="10" height="7" rx="1.5"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/>')
  const stateIcons = {
    approved: revIcon('<path d="M3 8.5l3.2 3.2L13 4.5"/>', 2),
    changes: revIcon('<path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/>', 2),
    pending: revIcon('<circle cx="8" cy="8" r="6"/><path d="M8 4.8V8l2.2 1.4"/>'),
  }
  const reviewerMark = (r) =>
    codeOwnerPending(r)
      ? `<span class="wpr-rev-glyph" data-state="code-owner">${lockIcon}</span>`
      : `<span class="wpr-rev-glyph" data-state="${reviewerState(r)}">${stateIcons[reviewerState(r)]}</span>`
  // The hover card on a reviewer: picture, name and handle, then their review status.
  function reviewerCard(r) {
    const status = codeOwnerPending(r)
      ? "Code owner review requested"
      : { approved: "Approved", changes: "Changes requested", pending: "Review requested" }[reviewerState(r)]
    const owner = r.codeOwnerFor
      ? `<span class="wpr-rev-card-state">Code owner for ${esc(r.codeOwnerFor.join(", "))}</span>`
      : ""
    const requested = r.rerequested ? '<span class="wpr-rev-card-state">New review requested</span>' : ""
    return personCard(r, `${reviewerMark(r)}${status}`, owner + requested)
  }
  function personCard(person, state, extra = "") {
    return `<span class="wpr-rev-card"><span class="wpr-rev-card-who">${avatar(person.login).replace('class="wpr-avatar"', 'class="wpr-avatar wpr-avatar-large"')}<span class="wpr-rev-card-names"><span class="wpr-rev-card-name">${esc(person.name || person.login)}</span>${person.name ? `<span class="wpr-rev-card-handle">@${esc(person.login)}</span>` : ""}</span></span><span class="wpr-rev-card-state">${state}</span>${extra}<span class="wpr-rev-card-hint">Click to open on GitHub</span></span>`
  }
  function commentNode(comment) {
    const el = document.createElement("div")
    el.className = "wpr-comment"
    el.innerHTML = `<div class="wpr-comment-head">${avatar(comment.who)}<b class="wpr-author">${esc(comment.who)}</b>${comment.who === pr.author ? '<span class="wpr-role-tag">Author</span>' : ""}${comment.bot ? '<span class="wpr-role-tag" data-kind="bot">Bot</span>' : ""}${comment.role ? `<span class="wpr-role-tag">${esc(comment.role)}</span>` : ""}
      <span class="wpr-link-muted">${comment.age || "now"} ↗</span>${isWarning(comment) ? '<span class="wpr-tag" data-kind="warning">Warning</span>' : ""}${editedSinceRead(comment) ? '<span class="wpr-tag" data-kind="new">Edited</span>' : ""}<span class="wpr-tag" data-kind="new" data-fresh hidden>New</span></div><div class="wpr-markdown"><p>${esc(comment.body)}</p></div>`
    return el
  }
  function jumpToGroup(file, threadId) {
    const thread = threadId
      ? pr.threads.find((t) => t.id === threadId)
      : pr.threads.find((t) => t.file === file && matches(t))
    if (!thread) return
    thread.collapsed = false
    paintThreads()
    const target = $(`[data-thread="${thread.id}"]`)
    $(".wpr-scroll").scrollTop = target.offsetTop
    const reply = target.querySelector("[data-reply]")
    const control = threadId && !reply.hidden ? reply : target.querySelector("[data-pr-file]")
    control.focus({ preventScroll: true })
  }
  // Each file gets one row in the wide panel's file index.
  function groupFor(t) {
    if (groups.has(t.file)) return groups.get(t.file)
    const rail = document.createElement("button")
    rail.type = "button"
    rail.dataset.jump = t.file
    rail.className = "wpr-rail-row"
    rail.innerHTML = `<span class="wpr-file-badge">TS</span><span class="wpr-rail-name">${esc(t.path.split("/").at(-1))}</span><span class="wpr-rail-count"></span>`
    $(".wpr-rail").append(rail)
    const group = { rail }
    groups.set(t.file, group)
    return group
  }
  // Every thread has its own header; threads on one file are kept next to each other.
  function threadNode(t) {
    const el = document.createElement("section")
    el.className = "wpr-thread"
    el.dataset.thread = t.id
    el.dataset.file = t.file
    el.innerHTML = `<div class="wpr-thread-head">${iconButton(`data-fold="${t.id}"`, "chev-down", "Collapse thread")}
      <span class="wpr-file-badge" style="color:${t.path.endsWith(".test.ts") ? "#e37933" : "#519aba"}">TS</span><button class="wpr-path-link wpr-mono wpr-path-rtl" data-pr-file="${t.file}" title="Reveal ${esc(t.path)} in the PR's changes"><bdi><span class="wpr-path-dir">${esc(t.path.slice(0, t.path.lastIndexOf("/") + 1))}</span><span class="wpr-path-file">${esc(t.path.split("/").at(-1))}</span></bdi></button>
      ${iconButton(`data-copy-thread="${t.id}"`, "copy", "Copy file path")}<button type="button" class="ibtn" data-open-file="${esc(t.path)}"></button><span data-thread-status></span><span class="wpr-collapsed-meta" data-thread-meta hidden></span><span class="wpr-collapsed-preview" data-thread-preview hidden></span></div>
      <div class="wpr-subthread" data-thread-body>${desktopPreview.hunk(t.hunk)}
      <div data-comments></div>
      ${
        t.fix?.old && t.fix.next
          ? `<div class="wpr-suggestion"><div class="wpr-suggestion-head"><span>Suggested change</span>${action("Commit suggestion", `data-suggest="${t.id}"`, "check")}</div>${desktopPreview.hunk(
              [
                { n: t.line, kind: "del", text: t.fix.old },
                { n: t.line, kind: "add", text: t.fix.next },
              ],
            )}</div>`
          : ""
      }
      <form class="wpr-reply-box" data-reply-form="${t.id}" hidden><textarea class="wpr-reply-input" aria-label="Reply to thread on line ${t.line}" placeholder="Write a reply on GitHub…"></textarea>
        <div class="wpr-reply-foot"><span class="sp"></span><button type="button" class="wpr-reply-ghost" data-cancel>Cancel</button><button type="submit" class="wpr-reply-btn" data-and-resolve disabled>Reply &amp; resolve</button>
        <button type="submit" class="wpr-reply-btn wpr-reply-primary" disabled>Post reply${desktopPreview.keyHint()}</button></div></form>
      <div class="wpr-thread-foot">${action("Reply", `data-reply="${t.id}"`, "comment")}${action("", `data-resolve="${t.id}"`)}<span class="wpr-foot-sep"></span>${action("Fix", `data-pr-fix="${t.id}"`, "fix")}
         ${action("Ask", `data-pr-ask="${t.id}" data-review-ask`, "ask")}${action("Attach", "data-attach-thread", "quote")}</div></div>`
    syncOpenButtons(el)
    return el
  }
  // An open thread where someone else had the last word, on your PR or in a thread you joined.
  function yourTurn(thread) {
    const last = thread.comments.at(-1)
    return (
      !thread.done &&
      !!last &&
      last.who !== pr.viewer &&
      (pr.author === pr.viewer || thread.comments.some((c) => c.who === pr.viewer))
    )
  }
  function threadStatus(thread) {
    return (
      (thread.comments.every((c) => c.fresh) && !thread.done
        ? '<span class="wpr-tag" data-kind="new">New thread</span>'
        : "") +
      (yourTurn(thread)
        ? '<span class="wpr-tag" data-kind="new" title="Someone else had the last word in this thread. Reply or resolve it to clear this.">Waiting for you</span>'
        : "") +
      (thread.outdated ? '<span class="wpr-tag" data-kind="outdated">Outdated</span>' : "") +
      (thread.done ? '<span class="wpr-tag" data-kind="open">Resolved</span>' : "")
    )
  }
  const ownComment = (c) => c.who === pr.viewer
  const unreadComments = () => pr.conversation.filter((c) => !isRead(c))
  let flashed = null
  // Steps through elements in order, wrapping around, and briefly highlights the one it lands on.
  function jumpThrough(els, direction) {
    if (!els.length) return
    const box = $(".wpr-scroll")
    let index = els.indexOf(flashed)
    if (index !== -1) index = (index + direction + els.length) % els.length
    else {
      const below = els.findIndex((el) => el.getBoundingClientRect().top > box.getBoundingClientRect().top + 8)
      index = direction === 1 ? (below === -1 ? 0 : below) : below <= 0 ? els.length - 1 : below - 1
    }
    flashed = els[index]
    box.scrollTop += flashed.getBoundingClientRect().top - box.getBoundingClientRect().top
    flashed.classList.remove("flash")
    void flashed.offsetWidth
    flashed.classList.add("flash")
  }
  function jump(direction) {
    if (tab === "convo") return jumpThrough($$("[data-convo-list] .wpr-convo-unread"), direction)
    if (tab !== "threads") return
    const turns = pr.threads.filter((t) => yourTurn(t) && matches(t))
    if (!turns.length) return
    turns.forEach((t) => (t.collapsed = false))
    paintThreads()
    jumpThrough(
      turns.map((t) => $(`[data-thread="${t.id}"]`)),
      direction,
    )
  }
  function resolveButton(button, thread) {
    button.innerHTML = thread.done ? `${ic("undo")}Unresolve` : `${ic("check")}Resolve`
  }
  function paintThreads() {
    const files = reviewFiles(pr.commits)
    for (const t of pr.threads) {
      const file = files.find((f) => f.key === t.file)
      t.path = file.path
      if (!t.hunk) {
        const index = file.lines.findIndex((line) => line.kind !== "del" && line.n === t.line)
        t.hunk = file.lines.slice(Math.max(0, index - 2), index + 1)
      }
      groupFor(t)
      let el = $(`[data-thread="${t.id}"]`)
      if (!el) {
        el = threadNode(t)
        const last = $$(`[data-body="threads"] [data-file="${t.file}"]`).at(-1)
        if (last) last.after(el)
        else $('[data-body="threads"]').append(el)
      }
      const comments = el.querySelector("[data-comments]")
      t.comments.forEach((comment, i) => {
        if (!comments.children[i]) comments.append(commentNode(comment))
        const fresh = !!comment.fresh && !t.done
        comments.children[i].querySelector("[data-fresh]").hidden = !fresh
        comments.children[i].classList.toggle("wpr-comment-new", fresh)
      })
      el.hidden = !matches(t)
      el.classList.toggle("wpr-thread-resolved", !!t.done)
      const folded = threadFolded(t)
      el.classList.toggle("wpr-thread-collapsed", folded)
      el.querySelector("[data-thread-status]").innerHTML = threadStatus(t)
      const meta = el.querySelector("[data-thread-meta]")
      meta.hidden = !folded
      meta.textContent = `@${t.comments[0].who} · ${t.comments.length} comment${t.comments.length === 1 ? "" : "s"}`
      const preview = el.querySelector("[data-thread-preview]")
      preview.hidden = !folded
      preview.textContent = firstLine(t.comments[0].body)
      const fold = el.querySelector("[data-fold]")
      fold.setAttribute("aria-expanded", String(!folded))
      fold.setAttribute("aria-label", folded ? "Expand thread" : "Collapse thread")
      fold.dataset.tip = fold.getAttribute("aria-label")
      fold.innerHTML = ic(folded ? "chev-right" : "chev-down")
      el.querySelector("[data-thread-body]").hidden = folded
      resolveButton(el.querySelector("[data-resolve]"), t)
      el.querySelector("[data-pr-fix]").hidden = !!t.done || !!pr.merged
      el.querySelector("[data-reply]").hidden = !!t.done
    }
    const shown = pr.threads.filter(matches)
    let visibleGroups = 0
    for (const [file, group] of groups) {
      const any = shown.some((t) => t.file === file)
      group.rail.hidden = !any
      group.rail.querySelector(".wpr-rail-count").textContent = shown.filter((t) => t.file === file).length
      if (any) visibleGroups++
    }
    // Mirrors the plugin: from 720px the files sit in a rail; narrower, or with one file, the button opens them as a menu.
    const docked = railWide && visibleGroups >= 2
    if (docked || !visibleGroups || tab !== "threads") railMenu = false
    const rail = $(".wpr-rail")
    rail.hidden = tab !== "threads" || (docked ? !railShown : !railMenu)
    rail.toggleAttribute("data-menu", !docked)
    $(".wpr-rail-toggle").hidden = !pr.threads.length
    const railToggle = $("[data-rail-toggle]")
    const railLabel = !docked
      ? "Files with comments"
      : railShown
        ? "Hide files with comments"
        : "Show files with comments"
    railToggle.disabled = !visibleGroups
    railToggle.classList.toggle("on", docked ? railShown : railMenu)
    railToggle.toggleAttribute("aria-pressed", false)
    railToggle.toggleAttribute("aria-expanded", false)
    railToggle.setAttribute(docked ? "aria-pressed" : "aria-expanded", String(docked ? railShown : railMenu))
    railToggle.setAttribute("aria-label", railLabel)
    railToggle.dataset.tip = railLabel
    stay = new Set(shown.map((t) => t.id))
    const open = pr.threads.filter((t) => !t.done).length
    const shownOpen = shown.filter((t) => !t.done).length
    const empty = $("[data-no-threads]")
    empty.hidden = !!shown.length
    const others = pr.threads.filter((t) => groupOf(t) === "others").length
    empty.innerHTML =
      !open && !groupsShown().has("resolved")
        ? "No unresolved review threads."
        : groupsShown().has("you") && !groupsShown().has("others") && others
          ? `Nothing is waiting for you. <button type="button" class="wpr-text-link" data-chip="others">Show the ${others === 1 ? "one" : others} waiting on others</button>`
          : "No threads match the filters above."
    const fresh = pr.threads.some((t) => !t.done && t.comments.some((c) => c.fresh))
    $("[data-filters]").hidden = tab !== "threads" || (!pr.threads.length && !fresh)
    const all = shownOpen === open
    $('[data-pr-ask="all"]').hidden = shownOpen < 2
    $('[data-pr-fix="all"]').hidden = shownOpen < 2 || !!pr.merged
    paintTool('[data-pr-ask="all"]', "ask", all ? "Ask all" : `Ask ${shownOpen}`)
    paintTool('[data-pr-fix="all"]', "fix", all ? "Fix all" : `Fix ${shownOpen}`)
    paintTool("[data-pr-seen]", "seen", "Mark seen")
    paintChips()
    $$("[data-pr-ask], [data-pr-fix]").forEach((b) => (b.disabled = busy))
    if (pr.incoming) $$("[data-pr-fix]").forEach((b) => (b.disabled = true))
  }
  // The order the narrow summary counts and lists reviewers in: whoever holds the PR up first.
  const SUMMARY_ORDER = ["changes", "code-owner", "pending", "approved"]
  const summaryKind = (r) => (codeOwnerPending(r) ? "code-owner" : reviewerState(r))
  const SUMMARY_LABEL = {
    changes: "changes requested",
    "code-owner": "code owner review requested",
    pending: "review requested",
    approved: "approved",
  }
  function paintReviewers() {
    const narrow = $('[data-view="pr"]').hasAttribute("data-narrow")
    const inline = $(".wpr-revs-inline")
    const summary = $(".wpr-revs-summary")
    inline.hidden = narrow
    summary.hidden = !narrow || !pr.reviewers.length
    inline.innerHTML = narrow
      ? ""
      : pr.reviewers
          .map(
            (r) =>
              `<button type="button" class="wpr-rev-inline wpr-rev-link" data-reviewer="${esc(r.login)}" data-tip-raw="${esc(reviewerCard(r))}">${reviewerMark(r)}<span>${r.login}</span></button>`,
          )
          .join("")
    joinMeta()
    if (!narrow) return toggleReviewers(false)
    const parts = SUMMARY_ORDER.map((kind) => [kind, pr.reviewers.filter((r) => summaryKind(r) === kind)]).filter(
      ([, list]) => list.length,
    )
    const label = parts.map(([kind, list]) => `${list.length} ${SUMMARY_LABEL[kind]}`).join(", ")
    const button = $("[data-revs-summary]")
    button.title = label
    button.setAttribute("aria-label", `Reviewers: ${label}`)
    button.innerHTML = parts
      .map(([, list]) => `<span class="wpr-revs-count">${reviewerMark(list[0])}${list.length}</span>`)
      .join("")
    $(".wpr-revs-menu").innerHTML = parts
      .flatMap(([kind, list]) =>
        list.map(
          (r) =>
            `<button type="button" role="menuitem" class="wpr-revs-menu-row" data-reviewer="${esc(r.login)}">${reviewerMark(r)}<span class="wpr-revs-menu-name">${esc(r.login)}</span><span class="wpr-revs-menu-state">${SUMMARY_LABEL[kind][0].toUpperCase() + SUMMARY_LABEL[kind].slice(1)}</span></button>`,
        ),
      )
      .join("")
  }
  function toggleReviewers(open) {
    const button = $("[data-revs-summary]")
    const menu = $(".wpr-revs-menu")
    button.setAttribute("aria-expanded", String(open))
    menu.hidden = !open
    if (!open) return
    const head = $(".wpr-head").getBoundingClientRect()
    const box = button.getBoundingClientRect()
    const width = Math.min(280, head.width - 16)
    const overflow = box.left + width - (head.right - 8)
    menu.style.width = `${width}px`
    menu.style.left = `${-Math.max(0, Math.min(overflow, box.left - head.left - 8))}px`
  }
  function paint() {
    paintThreads()
    const passed = pr.checks.filter((c) => c.passed).length
    const failing = pr.checks.filter((c) => !c.passed && !c.pending)
    const checkCount = `${passed}/${pr.checks.length}`
    $('[data-pr-tab="threads"] .tc').textContent = pr.threads.filter((t) => !t.done).length
    $('[data-pr-tab="checks"] .tc').textContent = checkCount
    const unread = unreadComments()
    const convoCount = $('[data-pr-tab="convo"] .tc')
    convoCount.textContent = unread.length
      ? `${pr.conversation.length - unread.length}/${pr.conversation.length}`
      : pr.conversation.length
    convoCount.toggleAttribute("data-unread", !!unread.length)
    convoCount.hidden = !pr.conversation.length
    $('[data-pr-tab="convo"]').dataset.signal = unread.some(isWarning) ? "bad" : ""
    $('[data-pr-tab="checks"]').dataset.signal = failing.length ? "bad" : passed < pr.checks.length ? "pending" : ""
    const fresh = pr.threads.some((t) => !t.done && t.comments.some((c) => c.fresh))
    $('[data-pr-tab="threads"]').dataset.signal = fresh || pr.threads.some(yourTurn) ? "new" : ""
    $("[data-pr-seen]").hidden = !fresh || tab !== "threads"
    paintChips()
    for (const button of $$("[data-pr-tab]")) {
      const dot = button.querySelector(".wpr-dot")
      dot.hidden = !button.dataset.signal
      dot.dataset.state = button.dataset.signal === "bad" ? "changes" : button.dataset.signal
      dot.classList.toggle("wts-spinner", button.dataset.signal === "pending")
    }
    $("[data-ci-blocker]").hidden = !failing.length
    $("[data-new-commit]").hidden = !pr.incoming
    if (authorPush) {
      pushButton.disabled = busy
      pushButton.hidden = root.hidden || !!pr.incoming || pr.commits.length > fixture.commits.length
    }
    $("[data-go-checks]").textContent =
      `${failing.length} check${failing.length === 1 ? "" : "s"} failing (${checkCount} passed)`
    const running = pr.checks.some((c) => c.pending)
    $("[data-check-actions]").hidden = !!pr.merged || (!failing.length && running)
    $("[data-fix-ci]").hidden = !failing.length
    $("[data-rerun-failed]").hidden = !failing.length || running
    $("[data-rerun-all]").hidden = running
    $("[data-fix-ci]").disabled = $("[data-pr-ci]").disabled = busy || !failing.length
    $("[data-rerun-failed]").disabled = $("[data-rerun-all]").disabled = busy
    const hidePassing = passed < pr.checks.length && !passedOpen
    pr.checks.forEach((c, i) => {
      let row = $(`[data-check-row="${i}"]`)
      if (!row) {
        row = document.createElement("div")
        row.dataset.checkRow = i
        row.className = "wpr-check-row"
        row.innerHTML = `<span class="wpr-check-status" data-job></span><span class="wpr-check-name">${esc(c.name)}</span><span class="wpr-check-dur"></span>${iconButton(`data-rerun-job="${i}"`, "refresh", "Re-run job")}<button class="wpr-link-muted" data-logs="${i}" aria-label="View sample log for ${esc(c.name)}">Logs ↗</button>`
        $("[data-passed]").before(row)
      }
      row.querySelector(".wpr-check-dur").textContent = c.pending ? "" : c.duration
      row.hidden = c.passed && hidePassing
      const rerunJob = row.querySelector("[data-rerun-job]")
      rerunJob.hidden = c.passed || c.pending || running || !!pr.merged
      rerunJob.disabled = busy
      const badge = row.querySelector("[data-job]")
      badge.dataset.status = c.passed ? "pass" : c.pending ? "pending" : "fail"
      badge.ariaLabel = c.passed ? "Passed" : c.pending ? "Queued" : "Failed"
      badge.innerHTML = c.pending ? '<span class="wts-spinner"></span>' : ic(c.passed ? "circle-check" : "circle-x")
    })
    const toggle = $("[data-passed]")
    toggle.hidden = !passed || passed === pr.checks.length
    toggle.innerHTML = `${ic(passedOpen ? "chev-down" : "chev-right")}<span>${passedOpen ? "Hide" : "Show"} ${passed} passed check${passed === 1 ? "" : "s"}</span>`
    toggle.setAttribute("aria-expanded", String(passedOpen))
    const state = pr.merged ? "Merged" : pr.closed ? "Closed" : pr.draft ? "Draft" : "Open"
    const stateIcon = $(".wpr-state-icon")
    stateIcon.dataset.kind = state.toLowerCase()
    stateIcon.title = stateIcon.ariaLabel = state
    stateIcon.innerHTML = ic(pr.merged ? "pr-merged" : pr.closed ? "pr-closed" : "pr")
    const closeButton = $("[data-pr-close]")
    const closeLabel = pr.closed ? "Reopen pull request" : "Close pull request"
    closeButton.hidden = !!pr.merged
    closeButton.ariaLabel = closeButton.dataset.tip = closeLabel
    closeButton.innerHTML = ic(pr.closed ? "pr" : "pr-closed")
    const ready = pr.mergeState === "CLEAN" && !pr.draft && !pr.merged && !pr.closed
    const status = pr.merged || pr.closed ? "" : ready ? "Ready to merge" : pr.review
    $("[data-review-status]").textContent = status
    $("[data-status-sep]").hidden = !status
    $("[data-draft-blocker]").hidden = !pr.draft || !!pr.closed
    if ($("[data-merge]")) {
      const button = $("[data-merge]")
      button.parentElement.hidden = !!pr.draft || !!pr.merged || !!pr.closed
      button.disabled = !ready
      button.parentElement.title = ready ? `Merge into ${pr.base}` : "Blocked by required reviews or checks"
    }
    $("[data-review-status]").dataset.reviewStatus = pr.review === "Changes requested" ? "changes" : ""
    $("[data-review-status]").dataset.tone =
      pr.review === "Changes requested" ? "danger" : ready || pr.review === "Approved" ? "ok" : "muted"
    $("[data-author-link]").dataset.tipRaw = personCard({ login: pr.author }, "Opened this pull request 1d ago")
    paintReviewers()
    if ($("[data-approve]"))
      $("[data-approve]").hidden = pr.reviewers.some((r) => r.login === pr.viewer && r.mark === "✓")
    const files = reviewFiles(pr.incoming ? [...pr.commits, pr.incoming] : pr.commits)
    $(".wpr-added").textContent = "+" + files.reduce((n, f) => n + f.add, 0)
    $(".wpr-deleted").textContent = "−" + files.reduce((n, f) => n + f.del, 0)
    $("[data-view-changes]").setAttribute(
      "aria-label",
      `${$("[data-view-changes]").textContent.trim()}: open the PR's commits in Changes`,
    )
    $("[data-mark-all]").hidden = !unread.length
    $("[data-compose]").hidden = !!pr.merged
    const convo = $("[data-convo-list]")
    convo.replaceChildren()
    if (pr.older?.length) {
      const older = document.createElement("button")
      older.type = "button"
      older.className = "wpr-text-link"
      older.textContent = "Older comments"
      older.onclick = () => {
        pr.conversation.unshift(...pr.older)
        pr.older = []
        paint()
      }
      convo.append(older)
    }
    if (!pr.conversation.length)
      convo.innerHTML = '<p class="wpr-muted wpr-empty-tab">No conversation comments yet.</p>'
    pr.conversation.forEach((c, i) => {
      const read = isRead(c)
      const folded = commentFolded(c)
      const el = commentNode(c)
      el.className = "wpr-convo-item"
      el.classList.toggle("wpr-convo-unread", !read)
      el.classList.toggle("wpr-convo-warning", isWarning(c))
      el.classList.toggle("wpr-convo-folded", folded)
      const head = el.querySelector(".wpr-comment-head")
      head.classList.add("wpr-convo-head")
      head.dataset.convoHead = i
      head.insertAdjacentHTML(
        "afterbegin",
        `<button type="button" class="ibtn wpr-thread-collapse" data-convo-toggle="${i}" aria-expanded="${!folded}" aria-label="${folded ? "Expand" : "Collapse"}">${ic(folded ? "chev-right" : "chev-down")}</button>`,
      )
      if (folded) {
        el.querySelector(".wpr-markdown").remove()
        head.insertAdjacentHTML("beforeend", `<span class="wpr-collapsed-preview">${esc(firstLine(c.body))}</span>`)
        return convo.append(el)
      }
      const mark = read
        ? ownComment(c)
          ? ""
          : action("Mark unread", `data-convo-unread="${i}"`)
        : action("Mark read", `data-convo-read="${i}"`, "check")
      el.insertAdjacentHTML(
        "beforeend",
        `<div class="wpr-convo-foot">${mark}${c.bot || pr.merged ? "" : action("Fix", `data-convo-fix="${i}"`, "fix")}${action("Ask", `data-convo-ask="${i}"`, "ask")}${action("Attach", `data-attach-comment="${i}"`, "quote")}</div>`,
      )
      convo.append(el)
    })
    $$("[data-convo-fix], [data-convo-ask]").forEach((b) => (b.disabled = busy))
    if (pr.incoming) $$("[data-convo-fix]").forEach((b) => (b.disabled = true))
  }

  function fixCommit(targets, subject) {
    const files = reviewFiles(pr.commits)
    const changes = []
    for (const t of targets) {
      const file = files.find((f) => f.key === t.file)
      if (!t.fix || !file.after.includes(t.fix.old)) continue
      changes.push({
        key: file.key,
        path: file.path,
        start: file.start,
        before: file.after,
        after: file.after.map((line) => (line === t.fix.old ? t.fix.next : line)),
      })
    }
    if (!changes.length) return
    const n = pr.commits.length + 1
    return { key: `fix-${n}`, sha: `b7ca00${n.toString(16)}`, title: subject, files: changes }
  }
  function invalidateViewed(commit) {
    for (const file of commit.files) if (pr.viewed[file.key] === "viewed") pr.viewed[file.key] = "changed"
  }
  function addFixes(targets, subject) {
    const commit = fixCommit(targets, subject)
    if (!commit) return
    invalidateViewed(commit)
    pr.commits.push(commit)
    diff.render()
  }
  function agent(targets, fix, comment) {
    if (busy || !targets.length || (fix && pr.incoming)) return
    busy = true
    paint()
    const first = targets[0]
    const location = comment
      ? "Conversation"
      : targets.length === 1
        ? `${first.path}:${first.line}`
        : `${targets.length} threads`
    const quote = comment ? esc(comment.body) : targets.map((t) => esc(t.comments[0].body)).join("<br>")
    const files = reviewFiles(pr.commits)
    const needsFix = (t) => t.fix && files.find((file) => file.key === t.file)?.after.includes(t.fix.old)
    const steps = [
      () =>
        session.line(
          "msg-u",
          `<span class="quote">${ic("comment")} #${pr.number} · ${esc(location)}</span><div>${quote}</div><div>${fix ? "Make the smallest fix this calls for and run the checks." : "Assess this without editing the code."}</div>`,
        ),
    ]
    if (!fix) {
      steps.push(
        () => session.tool("file", "Read", targets.map((t) => t.path || "PR conversation").join(", ")),
        () =>
          session.line(
            "msg-a",
            targets
              .map(
                (t) =>
                  `<p>${esc(t.fix && !needsFix(t) ? `The branch already includes the fix: ${t.fix.next.trim()}.` : t.assessment || "The note and its context are attached for the agent to assess.")}</p>`,
              )
              .join("") + "<p>No code changed.</p>",
          ),
      )
    } else {
      const patchable = targets.filter(needsFix)
      if (patchable.length) {
        const subject = patchable.length === 1 ? patchable[0].fix.subject : "Address refund review comments"
        steps.push(() => session.tool("branch", "Shell", "git branch --show-current", pr.branch))
        for (const t of patchable) steps.push(() => session.line("msg-a", patchHTML(t)))
        steps.push(
          () => session.tool("check", "Shell", `bun test ${sample === "refunds" ? "refunds" : "flags"}`, "passed"),
          () => session.tool("commit", "Commit", subject),
          () => {
            addFixes(patchable, subject)
            session.tool("up", "Shell", "git push", pr.branch)
          },
        )
        if (!comment)
          for (const t of patchable)
            steps.push(() => {
              t.done = true
              t.comments.push({ who: pr.viewer, body: `${t.fix.subject}. Pushed the change and ran the tests.` })
              session.tool("comment", "Review", t.path, "Replied · resolved")
              paint()
            })
        if (sample === "flags") steps.push(queueChecks, passChecks)
      }
      steps.push(() =>
        session.line(
          "msg-a",
          patchable.length
            ? "<p>The patch is in Git changes under All commits.</p>"
            : "<p>The comment is in the session. No new patch was made.</p>",
        ),
      )
    }
    session.play([
      ...steps,
      () => {
        busy = false
        paint()
      },
    ])
  }
  function patchHTML(thread) {
    return `<div class="flow-patch"><code>${esc(thread.path)}:${thread.line}</code><pre class="removed">− ${esc(thread.fix.old.trim())}</pre><pre class="added">+ ${esc(thread.fix.next.trim())}</pre></div>`
  }
  function queueChecks() {
    pr.checks.forEach((c) => {
      c.passed = false
      c.pending = true
      c.log = ""
    })
    paint()
  }
  function passChecks() {
    pr.checks.forEach((c) => {
      c.pending = false
      c.passed = true
    })
    pr.checks[0].log = "PASS  expired hit reloads the flag\nExpected: false\nReceived: false"
    paint()
  }
  // A re-run on the same commit ends where it started: the sample's failure is real, not flaky.
  function rerunChecks(indices) {
    if (busy || !indices.length) return
    const target = pr
    const before = indices.map((i) => target.checks[i].passed)
    for (const i of indices) Object.assign(target.checks[i], { pending: true, passed: false })
    paint()
    feedback("Re-run requested")
    setTimeout(() => {
      if (pr !== target) return
      indices.forEach((i, k) => Object.assign(target.checks[i], { pending: false, passed: before[k] }))
      paint()
    }, 2500)
  }
  function fixCI() {
    if (busy || !pr.checks.some((c) => !c.passed && !c.pending)) return
    const t = pr.threads.find((t) => t.file === "cache" && t.fix)
    busy = true
    paint()
    session.play([
      () =>
        session.line(
          "msg-u",
          `<span class="quote">${ic("checklist")} #1131 · tests / flag expiry</span><div class="attached-text">${esc(demoCiPrompt.replaceAll("{{branch}}", pr.branch).replaceAll("{{count}}", "1"))}</div>`,
        ),
      () => session.tool("branch", "Shell", "git branch --show-current", pr.branch),
      () => session.tool("file", "Read", "tests / flag expiry", "expected false, got true"),
      () => session.line("msg-a", `<p>The cache hit returns before checking the timestamp.</p>${patchHTML(t)}`),
      () => session.tool("check", "Shell", "bun test src/flags/cache.test.ts", "2 pass"),
      () => session.tool("commit", "Commit", t.fix.subject),
      () => {
        addFixes([t], t.fix.subject)
        session.tool("up", "Shell", "git push", "CI queued")
        queueChecks()
      },
      () => {
        busy = false
        passChecks()
        session.line(
          "msg-a",
          "<p>Expired entries now fall through to a fresh read. The new commit passed all three checks.</p>",
        )
      },
    ])
  }

  function receive() {
    if (received || !pr.update || pr.merged) return feedback("Up to date")
    const t = pr.threads.find((t) => t.id === pr.update.thread)
    if (!t.done) t.comments.push({ ...pr.update, fresh: true })
    for (const comment of pr.conversation) {
      if (!comment.nextBody) continue
      comment.body = comment.nextBody
      comment.revision = 1
      comment.age = "now"
    }
    received = true
    paint()
    feedback(t.done ? "Review refreshed" : "New reply received")
  }
  function scheduleRefresh() {
    clearTimeout(timer)
    if (visible && pr?.update && !received && !pr.merged) timer = setTimeout(receive, 30000)
  }
  function reset({ commitsOpen = false, startTab = "threads" } = {}) {
    pr = structuredClone(fixture)
    pr.viewed = {}
    if (sample === "flags") pr.checks[0].log = "FAIL  expired hit reloads the flag\nExpected: false\nReceived: true"
    busy = false
    received = false
    passedOpen = false
    nextId = Math.max(0, ...pr.threads.map((t) => t.id)) + 1
    groups.clear()
    $$('[data-body="threads"] .wpr-thread').forEach((el) => el.remove())
    $$("[data-jump]").forEach((el) => el.remove())
    $("[data-convo-list]").replaceChildren()
    $$("[data-check-row]").forEach((row) => row.remove())
    shownGroups = null
    stay = new Set()
    flashed = null
    $("[data-convo-form]").reset()
    $("[data-convo-form]").hidden = true
    stage.classList.remove("review-expanded")
    $("[data-expand-review]").innerHTML = ic("expand-h")
    $("[data-expand-review]").setAttribute("aria-pressed", "false")
    $("[data-expand-review]").setAttribute("aria-label", "Full width")
    $("[data-expand-review]").dataset.tip = "Full width"
    $('[data-panel="changes"]').hidden = !commitsOpen
    diff.render(commitsOpen ? "all" : "unstaged")
    setTab(startTab)
    readingPositions.clear()
    showPanel("pr", false)
    $(".wpr-scroll").scrollTop = 0
    feedback("")
    scheduleRefresh()
  }
  root.addEventListener("input", (e) => {
    if (e.target.matches("[data-convo-form] textarea, [data-reply-form] textarea")) {
      e.target.form.querySelectorAll("[type=submit]").forEach((b) => (b.disabled = !e.target.value.trim()))
    }
  })
  root.addEventListener("submit", (e) => {
    const form = e.target.closest("[data-reply-form],[data-convo-form]")
    if (!form) return
    e.preventDefault()
    const body = form.querySelector("textarea").value.trim()
    if (!body) return
    const comment = { who: pr.viewer, body }
    if (form.hasAttribute("data-convo-form")) pr.conversation.push(comment)
    else {
      const thread = pr.threads.find((t) => t.id === Number(form.dataset.replyForm))
      thread.comments.push(comment)
      if (e.submitter?.hasAttribute("data-and-resolve")) thread.done = true
    }
    form.hidden = true
    paint()
    feedback("Comment posted in the local demo")
  })
  root.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && $("[data-revs-summary]").getAttribute("aria-expanded") === "true") {
      e.stopPropagation()
      toggleReviewers(false)
      return $("[data-revs-summary]").focus({ preventScroll: true })
    }
    if (e.target.matches("[role=tab]") && ["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) {
      e.preventDefault()
      const tabs = Array.from(e.target.parentElement.querySelectorAll('[role="tab"]:not([hidden])'))
      const next = tabs.indexOf(e.target) + (e.key === "ArrowRight" ? 1 : -1)
      const index = e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : (next + tabs.length) % tabs.length
      tabs[index].click()
      return tabs[index].focus({ preventScroll: true })
    }
    const form = e.target.closest("[data-reply-form],[data-convo-form]")
    if (form && e.key === "Escape") {
      e.preventDefault()
      form.hidden = true
    }
    if (form && e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault()
      form.requestSubmit()
    }
    if (
      (e.key === "j" || e.key === "k") &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey &&
      !e.target.closest("input, textarea, select, [contenteditable]") &&
      !$('[data-view="pr"]').hidden
    ) {
      e.preventDefault()
      jump(e.key === "j" ? 1 : -1)
    }
  })
  if (pushButton)
    pushButton.onclick = () => {
      if (busy || pr.incoming || root.hidden) return
      const thread = pr.threads.find((t) => t.file === "cache" && t.fix)
      const commit = fixCommit([thread], thread.fix.subject)
      if (!commit) return
      pr.incoming = commit
      invalidateViewed(commit)
      thread.comments.push({
        who: pr.author,
        body: "Pushed the expiry guard. An expired entry now falls through to a fresh read.",
        fresh: true,
      })
      received = true
      clearTimeout(timer)
      passChecks()
      diff.syncReview()
      return session.line(
        "used",
        `The author pushed <b>${esc(commit.title)}</b>. Open #${pr.number} and pull to review it.`,
      )
    }
  function toggleComment(i) {
    const c = pr.conversation[i]
    if (commentFolded(c)) c.open = true
    else if (!isRead(c)) setCommentRead(c, true)
    else c.open = undefined
    paint()
  }
  root.addEventListener("click", async (e) => {
    const convoHead = e.target.closest("[data-convo-head]")
    if (convoHead && !e.target.closest("button, a")) return toggleComment(Number(convoHead.dataset.convoHead))
    const summary = e.target.closest("[data-revs-summary]")
    if (summary) return toggleReviewers(summary.getAttribute("aria-expanded") !== "true")
    if (!e.target.closest(".wpr-revs-menu")) toggleReviewers(false)
    const reviewer = e.target.closest("[data-reviewer]")
    if (reviewer) {
      toggleReviewers(false)
      return feedback(`In Desktop this opens ${reviewer.dataset.reviewer} on GitHub`)
    }
    const external = e.target.closest("[data-github-link]")
    if (external) {
      e.preventDefault()
      external.closest("details")?.removeAttribute("open")
      return desktopPreview.open(external, {
        title: "Example PR link",
        description: "In Desktop this opens the pull request on GitHub.",
        body: `<p class="wts-prompt-note">${esc(pr.url)}</p>`,
      })
    }
    const b = e.target.closest("button")
    if (railMenu && !b?.matches("[data-rail-toggle]")) {
      railMenu = false
      paintThreads()
    }
    if (!b || b.closest(".review-changes")) return
    const d = b.dataset
    const t = pr.threads.find((t) => t.id === Number(b.closest("[data-thread]")?.dataset.thread))
    // Acting on a thread (reply, resolve, Fix, Ask, Attach, collapse) marks its comments seen.
    const markSeen = (threads) => threads.forEach((thread) => thread.comments.forEach((c) => (c.fresh = false)))
    if (d.panel) return showPanel(d.panel)
    if (d.prClose !== undefined && !pr.merged) {
      if (pr.closed) {
        pr.closed = false
        paint()
        return feedback(`Reopened #${pr.number} in the local demo`)
      }
      const dialog = desktopPreview.open(b, {
        title: `Close #${pr.number}?`,
        body: `<div class="wpr-review-editor"><p class="wpr-review-note">${esc(desktopText["pr.closeDescription"])}</p><textarea class="wpr-review-input" rows="4" aria-label="Comment" placeholder="${esc(desktopText["pr.closeCommentPlaceholder"])}" autofocus></textarea></div>`,
        footer:
          desktopPreview.button("Cancel", "ghost", "data-dialog-dismiss") +
          desktopPreview.button("Close pull request", "submit", "data-confirm"),
      })
      const input = dialog.querySelector("textarea"),
        submit = dialog.querySelector("[data-confirm]")
      submit.insertAdjacentHTML("beforeend", desktopPreview.keyHint())
      input.onkeydown = (e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
          e.preventDefault()
          submit.click()
        }
      }
      submit.onclick = () => {
        if (input.value.trim()) pr.conversation.push({ who: pr.viewer, body: input.value.trim() })
        pr.closed = true
        dialog.close()
        paint()
        feedback(`Closed #${pr.number} in the local demo`)
      }
      return
    }
    if (d.markReady !== undefined && pr.draft) {
      b.closest("details")?.removeAttribute("open")
      return desktopPreview.confirm(b, {
        title: `Mark #${pr.number} ready for review?`,
        description: "This removes draft status on GitHub and notifies requested reviewers.",
        label: "Mark ready",
        onConfirm() {
          pr.draft = false
          pr.review = "Review required"
          pr.reviewers = [{ login: "maintainer", mark: "pending" }]
          paint()
          feedback(`Marked #${pr.number} ready for review`)
        },
      })
    }
    if (d.merge !== undefined && !pr.draft && !pr.merged && pr.mergeState === "CLEAN") {
      return desktopPreview.merge(b, pr, (result) => {
        pr.merged = true
        $("[data-convo-form]").hidden = true
        paint()
        diff.render()
        session.line("used", esc(result))
        feedback(`Merged #${pr.number}`)
      })
    }
    if (d.viewChanges !== undefined) return openDiff(true)
    if (d.prFile) return openDiff(false, pr.threads.find((t) => t.file === d.prFile).path)
    if (d.prTab) return setTab(d.prTab)
    if (d.pullCommit !== undefined && pr.incoming) {
      pr.commits.push(pr.incoming)
      pr.incoming = null
      diff.render()
      paint()
      session.tool("branch", "Git", "git pull", pr.branch)
      return feedback("Local checkout is up to date")
    }
    if (d.attachThread !== undefined || d.attachComment !== undefined) {
      const comment = pr.conversation[Number(d.attachComment)]
      const context = t
        ? `${t.path}:${t.line}\n${t.hunk.map((l) => l.text).join("\n")}\n${t.comments.map((c) => `@${c.who}: ${c.body}`).join("\n")}`
        : `@${comment.who}: ${comment.body}`
      if (t) {
        markSeen([t])
        paint()
      }
      if (stage.classList.contains("review-expanded")) $("[data-expand-review]").click()
      return session.attach(`#${pr.number} · ${pr.title}\n${context}`)
    }
    if (d.railToggle !== undefined) {
      if ($(".wpr-rail").hasAttribute("data-menu")) railMenu = !railMenu
      else railShown = !railShown
      return paintThreads()
    }
    if (d.chip) {
      const next = new Set(groupsShown())
      next.has(d.chip) ? next.delete(d.chip) : next.add(d.chip)
      shownGroups = next
      stay = new Set()
      return paintThreads()
    }
    if (d.goChecks !== undefined) return setTab("checks")
    if (d.prCi !== undefined || d.fixCi !== undefined) return fixCI()
    if (d.rerunFailed !== undefined || d.rerunAll !== undefined || d.rerunJob !== undefined)
      return rerunChecks(
        pr.checks.flatMap((c, i) =>
          d.rerunAll !== undefined || (d.rerunJob === undefined ? !c.passed && !c.pending : i === Number(d.rerunJob))
            ? [i]
            : [],
        ),
      )
    if (d.passed !== undefined) {
      passedOpen = !passedOpen
      return paint()
    }
    if (d.prRefresh !== undefined) return receive()
    if (d.convoToggle !== undefined) return toggleComment(Number(d.convoToggle))
    if (d.convoRead !== undefined || d.convoUnread !== undefined) {
      const comment = pr.conversation[Number(d.convoRead ?? d.convoUnread)]
      setCommentRead(comment, d.convoRead !== undefined)
      return paint()
    }
    if (d.markAll !== undefined) {
      const marked = unreadComments()
      const previous = marked.map((c) => ({ c, read: c.read, readRevision: c.readRevision }))
      marked.forEach((c) => setCommentRead(c, true))
      paint()
      $(".review-feedback").innerHTML =
        `Marked ${marked.length} comment${marked.length === 1 ? "" : "s"} read <button class="gbtn" data-undo-read>Undo</button>`
      $("[data-undo-read]").onclick = () => {
        for (const entry of previous) {
          entry.c.read = entry.read
          entry.c.readRevision = entry.readRevision
        }
        feedback("")
        paint()
      }
      return
    }
    if (d.prSeen !== undefined) {
      pr.threads.forEach((t) => t.comments.forEach((c) => (c.fresh = false)))
      return paint()
    }
    if (d.fold) {
      const thread = pr.threads.find((t) => t.id === Number(d.fold))
      const folded = threadFolded(thread)
      if (!folded) markSeen([thread])
      thread.collapsed = !folded
      return paint()
    }
    if (d.jump) return jumpToGroup(d.jump)
    if (d.expandReview !== undefined) {
      const expanded = stage.classList.toggle("review-expanded")
      b.setAttribute("aria-pressed", String(expanded))
      b.setAttribute("aria-label", expanded ? "Exit full width" : "Full width")
      b.dataset.tip = b.getAttribute("aria-label")
      b.innerHTML = ic(expanded ? "collapse-h" : "expand-h")
      return
    }
    if (d.openFile && !b.hidden) return feedback(`${d.tip}: ${d.openFile}`)
    if (d.copyBranch !== undefined || d.copyThread) {
      const thread = d.copyThread && pr.threads.find((t) => t.id === Number(d.copyThread))
      const text = thread ? thread.path + (thread.outdated ? "" : ":" + thread.line) : pr.branch
      try {
        await navigator.clipboard.writeText(text)
        feedback(`Copied ${text}`)
      } catch {
        feedback(text)
      }
      return
    }
    if (d.resolve) {
      const thread = pr.threads.find((thread) => thread.id === Number(d.resolve))
      markSeen([thread])
      thread.done = !thread.done
      $(`[data-reply-form="${thread.id}"]`).hidden = true
      return paint()
    }
    if (d.reply || d.compose !== undefined) {
      const form = d.reply ? $(`[data-reply-form="${t.id}"]`) : $("[data-convo-form]")
      const opening = form.hidden
      $$("[data-reply-form]").forEach((other) => (other.hidden = true))
      form.hidden = !opening
      if (opening) {
        if (d.reply) {
          markSeen([t])
          paint()
        }
        form.reset()
        form.querySelectorAll("[type=submit]").forEach((btn) => (btn.disabled = true))
        form.querySelector("textarea").focus({ preventScroll: true })
      }
      return
    }
    if (d.cancel !== undefined) {
      b.form.hidden = true
      return
    }
    if (d.suggest) {
      const thread = pr.threads.find((t) => t.id === Number(d.suggest))
      if (!thread?.fix || pr.merged || pr.incoming || !fixCommit([thread], thread.fix.subject))
        return feedback("The branch changed. Check the latest lines.")
      return desktopPreview.confirm(b, {
        title: "Commit suggestion",
        description: `Apply the suggested change to ${thread.path} on ${pr.branch}.`,
        label: "Commit suggestion",
        onConfirm() {
          addFixes([thread], thread.fix.subject)
          b.disabled = true
          paint()
          feedback("Suggestion applied in the demo")
        },
      })
    }
    if (d.prAsk || d.prFix) {
      const id = d.prAsk || d.prFix
      const threads = id === "all" ? pr.threads.filter((t) => !t.done && matches(t)) : [t]
      markSeen(threads)
      paint()
      return agent(threads, !!d.prFix)
    }
    if (d.convoAsk !== undefined || d.convoFix !== undefined) {
      const comment = pr.conversation[Number(d.convoAsk ?? d.convoFix)]
      const target = pr.threads.find((thread) => thread.id === comment.thread) || comment
      return agent([target], d.convoFix !== undefined, comment)
    }
    if (d.approve !== undefined) {
      return desktopPreview.confirm(b, {
        ...desktopPreview.approval(pr.number),
        description: "Approve revision a7c42e1 and submit any pending review comments on that revision.",
        onConfirm() {
          pr.reviewers.find((r) => r.login === pr.viewer).mark = "✓"
          pr.review = "Approved"
          paint()
          feedback(`Approved #${pr.number} in the local demo`)
        },
      })
    }
    if (d.requestChanges !== undefined) {
      const dialog = desktopPreview.open(b, {
        title: `Request changes on #${pr.number}`,
        body: `<div class="wpr-review-editor"><p class="wpr-review-note">${esc(desktopText["pr.requestChangesDescription"].replace("{{sha}}", "a7c42e1"))}</p><textarea class="wpr-review-input" rows="5" aria-label="Request changes" placeholder="What needs to change before this can be approved?" autofocus></textarea></div>`,
        footer:
          desktopPreview.button("Cancel", "ghost", "data-dialog-dismiss") +
          desktopPreview.button("Request changes", "submit", "data-confirm disabled"),
      })
      const input = dialog.querySelector("textarea"),
        submit = dialog.querySelector("[data-confirm]")
      submit.insertAdjacentHTML("beforeend", desktopPreview.keyHint())
      input.oninput = () => {
        submit.disabled = !input.value.trim()
      }
      input.onkeydown = (e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
          e.preventDefault()
          submit.click()
        }
      }
      submit.onclick = () => {
        pr.reviewers.find((r) => r.login === pr.viewer).mark = "×"
        pr.review = "Changes requested"
        pr.conversation.push({ who: pr.viewer, body: input.value.trim(), role: pr.review })
        dialog.close()
        paint()
        feedback("Changes requested in the local demo")
      }
      return
    }
    if (d.logs !== undefined) {
      const c = pr.checks[Number(d.logs)]
      desktopPreview.open(b, {
        title: "Sample check log",
        description: `${c.name} · In Desktop, Logs opens the check in your browser.`,
        body: `<pre class="wts-git-log">${esc(c.log || (c.pending ? "Queued" : `${c.passed ? "PASS" : "FAIL"}  ${c.name}`))}</pre>`,
      })
    }
  })
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting
    scheduleRefresh()
  }).observe($('[data-view="pr"]'))
  return {
    reset,
    open: (focus = true) => {
      showPanel("pr", focus)
      paint()
    },
  }
}
