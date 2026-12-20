const desktopPreview = (() => {
  const escape = (value) =>
    String(value).replace(
      /[&<>"']/g,
      (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
    )
  const icon = (name) => `<svg class="ic" aria-hidden="true"><use href="#i-${name}"/></svg>`
  function searchField(label, value = "", large = false) {
    return `<div data-component="text-input-v2" data-appearance="${large ? "large" : "base"}"><div data-slot="text-input-v2-value"><input data-slot="text-input-v2-input" type="search" aria-label="${escape(label)}" placeholder="${escape(label)}" value="${escape(value)}"></div></div>`
  }
  const button = (label, variant = "ghost", attrs = "") =>
    `<button type="button" class="host-button" data-component="button-v2" data-size="normal" data-variant="${variant}" ${attrs}>${escape(label)}</button>`
  function surface({ title, description, body = "", footer = "", close = true }) {
    return `<div data-slot="dialog-content"><div data-slot="dialog-header"><div data-slot="dialog-title-group"><h2 data-slot="dialog-title">${escape(title)}</h2>
      ${description ? `<p data-slot="dialog-description">${escape(description)}</p>` : ""}</div>
      ${close ? `<button type="button" data-dialog-dismiss data-slot="dialog-close-button" aria-label="Close">${icon("x")}</button>` : ""}</div>
      ${body ? `<div data-slot="dialog-body"><div class="host-scroll">${body}</div></div>` : ""}${footer ? `<div data-slot="dialog-footer">${footer}</div>` : ""}</div>`
  }
  function open(trigger, options) {
    const dialog = document.createElement("dialog")
    dialog.className = "app host-dialog"
    dialog.ariaLabel = options.title
    dialog.dataset.size = options.size || "normal"
    dialog.dataset.slot = "dialog-container"
    dialog.innerHTML = surface(options)
    const layer = document.createElement("div")
    layer.dataset.component = "dialog-v2"
    layer.dataset.colorScheme = "dark"
    layer.dataset.size = dialog.dataset.size
    layer.toggleAttribute("data-fit", options.fit !== false)
    layer.append(dialog)
    ;(document.fullscreenElement || document.body).append(layer)
    dialog.addEventListener("click", (e) => {
      if (e.target.closest("[data-dialog-dismiss]")) dialog.close()
      if (e.target !== dialog) return
      const r = dialog.getBoundingClientRect()
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dialog.close()
    })
    dialog.addEventListener(
      "close",
      () => {
        layer.remove()
        if (
          !document.querySelector("dialog[open]") &&
          document.activeElement === document.body &&
          trigger.isConnected &&
          trigger.checkVisibility()
        )
          trigger.focus({ preventScroll: true })
        options.onClose?.(dialog.returnValue, dialog)
      },
      { once: true },
    )
    dialog.showModal()
    return dialog
  }
  function confirm(trigger, { title, description, label, danger = false, onConfirm, onCancel }) {
    const dialog = open(trigger, {
      title,
      description,
      close: false,
      footer:
        button("Cancel", "ghost", `data-dialog-dismiss data-cancel ${danger ? "autofocus" : ""}`) +
        button(label, danger ? "danger" : "contrast", `data-confirm ${danger ? "" : "autofocus"}`),
      onClose: (value) => {
        if (value !== "confirm") onCancel?.()
      },
    })
    dialog.querySelector("[data-confirm]").onclick = () => {
      if (!dialog.open) return
      dialog.close("confirm")
      onConfirm()
    }
    return dialog
  }
  // `pr` is the state ("open", "draft" or "merged") of the pull request for the folder's branch.
  // `muted` shows a disabled row's status without the warning tone.
  function worktreeRow({ name, branch, pr, status, last, disabled, muted, key }) {
    const mark = pr
      ? `<span class="wts-branch-pr-${pr}" role="img" aria-label="Pull request"><span class="wts-pr-mark"><svg class="ic wts-git-icon" aria-hidden="true"><use href="#i-${pr === "merged" ? "pr-merged" : "pr"}"/></svg></span></span>`
      : ""
    return `<button type="button" role="option" class="wts-row wla-choice wts-review-choice" data-folder-choice="${escape(key)}" ${disabled ? "disabled" : ""}>
      <span class="wts-stack"><span class="wts-label">${escape(name)}${last ? '<span class="wts-review-badge">Last used</span>' : ""}</span>
      <span class="wts-subtext wts-review-sub">${branch ? `<span class="wts-review-branch">${mark}<code>${escape(branch)}</code></span>` : ""}<span ${disabled && !muted ? 'data-tone="bad"' : ""}>${escape(status)}</span></span></span></button>`
  }
  function picker(trigger, { title, placeholder, options, initial, choose, palette = false, repo }) {
    const dialog = open(trigger, {
      title: palette ? title : "Sessions",
      size: palette ? "large" : "normal",
      body: `<div class="wts-dialog" data-wts-keys>${
        palette
          ? ""
          : `<div class="wla-step-head">
      <button class="ibtn" data-dialog-dismiss aria-label="Back">${icon("chev-left")}</button><span class="wla-step-title">${escape(title)}</span></div>`
      }
      <div class="wts-search">${searchField(placeholder)}</div>
      <div class="wts-list wts-active-list" role="listbox" aria-label="${escape(title)}"></div></div>`,
    })
    dialog.setAttribute("aria-label", title)
    dialog.classList.toggle("host-palette", palette)
    const list = dialog.querySelector("[role=listbox]"),
      search = dialog.querySelector("input")
    search.focus({ preventScroll: true })
    let active = initial
    function select(key) {
      active = key
      for (const item of list.querySelectorAll("[role=option]")) {
        item.toggleAttribute("data-wts-highlight", item.dataset.folderChoice === key)
        item.setAttribute("aria-selected", String(item.dataset.folderChoice === key))
      }
    }
    function filter() {
      const query = search.value.trim().toLowerCase()
      const shown = options.filter((item) => {
        if (
          repo &&
          item.disabled &&
          ![item.key, `#${item.key}`, `https://github.com/${repo}/pull/${item.key}`].includes(query)
        )
          return false
        return `${item.name} ${item.branch || ""} ${item.search || ""}`.toLowerCase().includes(query)
      })
      list.innerHTML =
        shown
          .map(
            (item, i) =>
              (palette && item.group && item.group !== shown[i - 1]?.group
                ? `<div class="palette-group">${escape(item.group)}</div>`
                : "") +
              (repo
                ? `<button type="button" class="wts-row wts-pr-row" role="option" data-folder-choice="${escape(item.key)}" ${item.disabled ? "disabled data-closed" : ""}>${prMark({ n: item.key, review: item.review, merged: item.disabled }, true)}<span class="wts-stack"><span class="wts-label">${escape(item.name)}</span><span class="wts-subtext wts-pr-line"><span>#${escape(item.key)}</span>${item.disabled ? `<span class="wts-pr-state" data-state="merged">${escape(item.status)}</span><span>Already merged · nothing left to review</span>` : `${item.author ? `<span>by ${escape(item.author)}</span>` : ""}`}</span></span>${prTime(item.time)}</button>`
                : palette
                  ? `<button type="button" class="wts-row palette-option" role="option" data-folder-choice="${escape(item.key)}"><span>${escape(item.name)}</span><small>${escape(item.status || "")}</small></button>`
                  : worktreeRow(item)),
          )
          .join("") ||
        `<p class="wts-status wts-empty">${repo ? "No matching pull requests" : palette ? "No results" : "No matching folders"}</p>`
      select(
        shown.find((item) => item.key === active && !item.disabled)?.key ?? shown.find((item) => !item.disabled)?.key,
      )
    }
    search.oninput = filter
    list.onpointermove = (e) => {
      const item = e.target.closest("[data-folder-choice]")
      if (item && !item.disabled) select(item.dataset.folderChoice)
    }
    dialog.onkeydown = (e) => {
      if (e.key === "Escape") {
        e.preventDefault()
        e.stopPropagation()
        return dialog.close()
      }
      const items = [...list.querySelectorAll("button:not(:disabled)")]
      if (
        !items.length ||
        !["Enter", "ArrowDown", "ArrowUp"].includes(e.key) ||
        e.target.closest("[data-dialog-dismiss]")
      )
        return
      e.preventDefault()
      const pos = items.findIndex((item) => item.dataset.folderChoice === active)
      if (e.key === "Enter") return (e.target.closest("[role=option]") || items[pos])?.click()
      const next = items[(pos + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]
      select(next.dataset.folderChoice)
      next.scrollIntoView({ block: "nearest" })
    }
    list.onclick = (e) => {
      const item = e.target.closest("[data-folder-choice]")
      if (!item || item.disabled) return
      dialog.close()
      choose(item.dataset.folderChoice)
    }
    filter()
    return dialog
  }
  function approval(number) {
    return {
      title: `Approve #${number}?`,
      label: "Approve",
      description: desktopText["pr.approveDescription"].replace("{{sha}}", "a7c42e1"),
    }
  }
  function rename(trigger, value, save, title = "Rename session") {
    const d = open(trigger, {
      title,
      close: false,
      body: `<label class="asearch"><input aria-label="${escape(title)}" autofocus value="${escape(value)}"></label>`,
      footer: button("Cancel", "ghost", "data-dialog-dismiss") + button("Submit", "contrast", "data-submit"),
    })
    const input = d.querySelector("input"),
      submit = d.querySelector("[data-submit]")
    input.select()
    input.oninput = () => {
      submit.disabled = !input.value
    }
    input.onkeydown = (e) => {
      if (e.key === "Enter") {
        e.preventDefault()
        submit.click()
      }
    }
    submit.onclick = () => {
      d.close()
      save(input.value)
    }
  }
  function mergePreview(pr, method = "squash") {
    const methods = { squash: "Squash and merge", merge: "Create a merge commit", rebase: "Rebase and merge" }
    const hints = {
      squash: "The commits from this branch are combined into one commit on the base branch.",
      merge: "All commits from this branch are added to the base branch with a merge commit.",
      rebase: "The commits from this branch are rebased and added to the base branch.",
    }
    return {
      title: `Merge #${pr.number}?`,
      body: `<div class="wpr-review-editor"><p class="wpr-review-note">This merges the pull request into <code class="wpr-merge-code">${escape(pr.base)}</code> on GitHub. If anyone pushed since this panel last refreshed, GitHub refuses the merge.</p>
       <label class="wpr-merge-field" ${method === "rebase" ? "hidden" : ""}><span class="wpr-merge-field-label">Commit title</span><textarea class="wpr-merge-title" rows="1">${escape(pr.title)} (#${pr.number})</textarea></label>
       <label class="wpr-merge-delete"><input type="checkbox"> Delete <code>${escape(pr.branch)}</code> on GitHub after merging</label></div>`,
      footer:
        button("Cancel", "ghost", "data-dialog-dismiss") +
        `<div class="wpr-merge-split"><button class="wpr-merge-main">${methods[method]}</button><button class="wpr-merge-caret" aria-label="Merge method" aria-haspopup="menu" aria-expanded="false">${icon("chev-down")}</button>
      <div class="wpr-menu wpr-merge-menu" role="menu" hidden>${Object.entries(methods)
        .map(
          ([key, label]) =>
            `<button type="button" class="wpr-merge-option" role="menuitemradio" aria-checked="${key === method}" data-method="${key}"><span class="wpr-merge-option-check">${key === method ? icon("check") : ""}</span><span class="wpr-merge-option-text"><span class="wpr-merge-option-label">${label}</span><span class="wpr-merge-option-hint">${hints[key]}</span></span></button>`,
        )
        .join("")}</div></div>`,
    }
  }
  const mergeMethods = new Map()
  function merge(trigger, pr, onMerged) {
    let method = mergeMethods.get(pr.repo) || "squash"
    const d = open(trigger, mergePreview(pr, method))
    const menu = d.querySelector("[role=menu]"),
      caret = d.querySelector(".wpr-merge-caret"),
      main = d.querySelector(".wpr-merge-main")
    function toggle(show) {
      menu.hidden = !show
      caret.setAttribute("aria-expanded", String(show))
      d.querySelector('[data-slot="dialog-content"]').style.minHeight = show
        ? `min(${Math.ceil(menu.offsetHeight + 64)}px, calc(100dvh - 32px))`
        : ""
    }
    caret.onclick = () => {
      toggle(menu.hidden)
      if (!menu.hidden) menu.querySelector("[aria-checked=true]").focus()
    }
    menu.onclick = (e) => {
      const option = e.target.closest("[data-method]")
      if (!option) return
      method = option.dataset.method
      for (const item of menu.children) {
        item.setAttribute("aria-checked", String(item === option))
        item.firstElementChild.innerHTML = item === option ? icon("check") : ""
      }
      main.textContent = option.querySelector(".wpr-merge-option-label").textContent
      d.querySelector(".wpr-merge-field").hidden = method === "rebase"
      toggle(false)
      caret.focus()
    }
    d.onkeydown = (e) => {
      if (e.key === "Escape" && !menu.hidden) {
        e.preventDefault()
        toggle(false)
        caret.focus()
      }
    }
    d.querySelector(".wpr-merge-split").onfocusout = (e) => {
      if (!e.currentTarget.contains(e.relatedTarget)) toggle(false)
    }
    d.querySelector("textarea").onkeydown = (e) => {
      if (e.key === "Enter" && !e.isComposing) {
        e.preventDefault()
        main.click()
      }
    }
    main.onclick = () => {
      if (!d.open) return
      mergeMethods.set(pr.repo, method)
      const title = method !== "rebase" && d.querySelector("textarea").value.trim()
      d.close()
      onMerged(
        `${main.textContent}${title ? ` · ${title}` : ""}. #${pr.number} merged into ${pr.base}. ${d.querySelector("input").checked ? "Remote branch deleted. " : ""}The worktree is still on ${pr.branch}.`,
      )
    }
    main.focus()
  }
  const reviewKey = (label) => label?.toUpperCase().replaceAll(" ", "_")
  // The sidebar's corner dot for your own PR, most urgent first, as in the plugin.
  function prReadiness(p) {
    if (p.draft || p.merged) return ""
    const review = reviewKey(p.review)
    if (review === "CHANGES_REQUESTED" || p.checks === "bad" || p.merge === "DIRTY") return "attention"
    if (p.open || p.unread) return "unresolved"
    if (p.checks === "running") return "running"
    // Reviews count as done when approved, or when the repo requires none (no review decision).
    const reviewed = review !== "REVIEW_REQUIRED"
    if (p.merge === "BEHIND" || (p.merge === "BLOCKED" && reviewed)) return "waiting"
    if ((p.merge === "CLEAN" || p.merge === "HAS_HOOKS") && reviewed) return "ready"
    return ""
  }
  // Other people's PRs know only the review decision, so their dot shows only that.
  function reviewReadiness(p) {
    if (p.draft || p.merged) return ""
    return { CHANGES_REQUESTED: "attention", APPROVED: "ready" }[reviewKey(p.review)] || ""
  }
  // The sidebar's PR mark: the icon in its state's colour and one dot. `reviewOnly` marks other people's PRs, whose
  // dot reflects only the review decision.
  function prMark(p, reviewOnly = false) {
    const state = p.merged ? "merged" : p.draft ? "draft" : "open"
    const ready = reviewOnly ? reviewReadiness(p) : prReadiness(p)
    const facts = [
      p.review,
      ...(reviewOnly
        ? []
        : [
            { ok: "Checks passed", bad: "Checks failed", running: "Checks running" }[p.checks],
            {
              CLEAN: "Ready to merge",
              HAS_HOOKS: "Ready to merge",
              DIRTY: "Conflicts",
              BEHIND: "Behind base, blocks merging",
            }[p.merge],
            p.open && `${p.open} review thread${p.open === 1 ? "" : "s"} waiting for you`,
          ]),
    ].filter(Boolean)
    const tip = [`#${p.n}`, { merged: "Merged", draft: "Draft", open: "Open" }[state], ...facts].join(" · ")
    return `<span class="wts-pr-lead wts-branch-pr-${state}" role="img" aria-label="${escape(tip)}" data-tip="${escape(tip)}"><span class="wts-pr-mark"><svg class="ic wts-git-icon" aria-hidden="true"><use href="#i-${state === "merged" ? "pr-merged" : "pr"}"/></svg>${ready ? `<span class="wts-pr-dot" data-readiness="${ready}"></span>` : ""}</span></span>`
  }
  // When GitHub last updated the PR.
  const prTime = (time) =>
    time ? `<span class="wts-muted wts-pr-time" data-tip="Last updated ${escape(time)} ago">${escape(time)}</span>` : ""
  // `mine` rows are your own PRs, whose dot is the sidebar's; on the others it shows only the review decision.
  function prRow(p, attrs = "", mine = false) {
    return `<button type="button" class="wts-row wts-pr-row prrow" ${attrs}>${prMark(p, !mine)}<span class="wts-stack"><span class="wts-label">${escape(p.t)}</span>
      <span class="wts-subtext wts-pr-line"><span>${escape(p.repo.split("/").pop())} #${p.n}</span>
      ${p.by ? `<span>by ${escape(p.by)}</span>` : ""}</span></span>${prTime(p.time)}</button>`
  }
  // A Sprint row: the Linear ticket's title over its id, status and assignee beside the linked open PR.
  function sprintRow(p, attrs = "") {
    return `<button type="button" class="wts-row wts-pr-row wts-sprint-row prrow" ${attrs}>${prMark(p, true)}<span class="wts-stack"><span class="wts-label">${escape(p.t)}</span>
      <span class="wts-subtext wts-pr-line"><span class="wts-sprint-ticket">${escape(p.ticket)}</span><span class="wts-sprint-status">${escape(p.status)}</span>
      <span>${escape(p.repo.split("/").pop())} #${p.n}</span>
      ${p.assignee ? `<span>${escape(p.assignee)}</span>` : ""}</span></span>${prTime(p.time)}</button>`
  }
  function fork(trigger, prompts, choose) {
    return picker(trigger, {
      title: "Fork from message",
      placeholder: "Choose where the fork starts",
      palette: true,
      initial: "all",
      options: [
        { key: "all", name: "Whole conversation" },
        ...prompts.map((name, i) => ({ name, key: String(i), status: `10:${45 + i}` })).reverse(),
      ],
      choose,
    })
  }
  function move(trigger, title, current, folders, choose) {
    const choices = [current, ...folders.filter((f) => f !== current)].filter(Boolean)
    return picker(trigger, {
      title: `Move “${title}” to`,
      placeholder: "Search folders",
      initial: choices.find((f) => f !== current)?.name,
      options: choices.map((f) => ({
        key: f.name,
        name: f.name,
        branch: f.branch,
        disabled: f === current,
        muted: true,
        status: f === current ? "Current folder" : `${f.sessions.length} session${f.sessions.length === 1 ? "" : "s"}`,
      })),
      choose,
    })
  }
  function switchBranch(trigger, folder, current, branches, select) {
    const choices = branches.filter((b) => b.name !== current)
    return picker(trigger, {
      title: `Switch branch in ${folder}`,
      placeholder: "Search branches",
      palette: true,
      options: choices.map((b) => ({
        ...b,
        key: b.name,
        group: b.name.startsWith("origin/") ? "Remote branches" : "Local branches",
      })),
      initial: choices[0]?.name,
      choose(name) {
        const b = choices.find((b) => b.name === name)
        if (b.holder)
          return open(trigger, {
            title: `Switch branch in ${folder}`,
            description: `${name} is checked out in ${b.holder}.`,
            close: false,
            footer: button("OK", "contrast", "data-dialog-dismiss autofocus"),
          })
        select(name.replace(/^origin\//, ""))
      },
    })
  }
  function hunk(lines) {
    return `<div class="wpr-hunk">${lines.map((l) => `<div class="wpr-hunk-line" data-kind="${l.kind}"><span class="wpr-hunk-num">${l.n}</span><span class="wpr-hunk-sign">${l.kind === "add" ? "+" : l.kind === "del" ? "−" : " "}</span><code class="wpr-hunk-code">${escape(l.text)}</code></div>`).join("")}</div>`
  }
  function keyHint(shift = false, extraClass = "") {
    const mac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)
    const keys = mac ? [...(shift ? ["⇧"] : []), "⌘", "↵"] : ["Ctrl", ...(shift ? ["Shift"] : []), "Enter"]
    return mac
      ? `<kbd class="wcp-keys ${extraClass}" data-mac>${keys.map((k) => `<span class="wcp-key">${k}</span>`).join("")}</kbd>`
      : `<kbd class="wcp-keys ${extraClass}">${keys.join("+")}</kbd>`
  }
  function lineComposer(target, number, text = "") {
    const pr = target === "pr"
    return `<form class="wcp-inline-comment" data-target="${target}">
      ${pr ? `<div class="wcp-inline-head">${icon("pr")}<span class="wcp-inline-head-title">Review comment on PR #${number}</span><span class="wcp-inline-head-note">Visible on GitHub</span></div>` : ""}
      <textarea required rows="2" class="wcp-inline-input" aria-label="${pr ? "Review comment" : "Ask agent"}" placeholder="${pr ? "Leave a comment" : "Ask about these lines"}">${escape(text)}</textarea>
      <div class="wcp-inline-actions"><span class="sp"></span><button type="button" class="wcp-sel-btn" data-cancel-line>Cancel</button>
      <button type="submit" class="wcp-sel-btn wcp-sel-primary" ${text ? "" : "disabled"}>${pr ? "Post to GitHub" : "Send to agent"}${keyHint()}</button></div></form>`
  }
  return {
    escape,
    icon,
    searchField,
    button,
    surface,
    open,
    confirm,
    picker,
    worktreeRow,
    approval,
    mergePreview,
    merge,
    prRow,
    sprintRow,
    hunk,
    lineComposer,
    keyHint,
    rename,
    fork,
    move,
    switchBranch,
  }
})()
