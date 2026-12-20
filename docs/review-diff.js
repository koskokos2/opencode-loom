function mountReviewDiff(root, { model, selectId, ic, esc, postThread, askLine, attachLine, openThread }) {
  root.innerHTML = `<div class="wcp-bar review-range"><div class="wcp-mode"><button class="wcp-mode-button" data-mode aria-expanded="false" aria-label="Which changes">${ic("commit")}<span class="wcp-mode-name"></span><span class="wcp-added"></span><span class="wcp-deleted"></span>${ic("chev-down")}</button>
    <div class="wcp-mode-menu" role="menu" hidden></div></div><span class="review-base"></span><span class="sp"></span><div class="wcp-files-menu-slot review-progress"><div class="wcp-files-control"><button type="button" class="wcp-files-button" aria-expanded="false"><svg class="wcp-viewed-ring" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><circle class="wcp-viewed-ring-track" cx="8" cy="8" r="6"/><circle class="wcp-viewed-ring-fill" cx="8" cy="8" r="6" pathLength="100" transform="rotate(-90 8 8)"/></svg><span class="wcp-files-count"></span>${ic("chev-down")}</button></div>
    <div class="wcp-files-menu" hidden><div class="wcp-files-head"><input type="search" class="wcp-files-search" aria-label="Search files" placeholder="Search files"><label class="wcp-files-hide"><input type="checkbox" class="wcp-check">Hide viewed</label></div><div class="wcp-files-list"></div></div></div></div>
    <p class="review-behind" role="status" hidden></p><div class="review-patches"></div><span class="review-feedback" role="status"></span>`
  const mode = root.querySelector("[data-mode]"),
    menu = root.querySelector("[role=menu]")
  if (selectId) mode.id = selectId
  mode.onclick = () => {
    menu.hidden = !menu.hidden
    mode.setAttribute("aria-expanded", String(!menu.hidden))
    if (!menu.hidden)
      (menu.querySelector(":scope > [aria-checked=true]") || menu.querySelector("[data-commits]")).focus()
  }
  function showCommits(show) {
    const sub = menu.querySelector(".wcp-submenu")
    sub.hidden = !show
    menu.querySelector("[data-commits]").setAttribute("aria-expanded", String(show))
  }
  root.addEventListener("focusout", (e) => {
    if (!menu.hidden && !e.relatedTarget?.closest(".wcp-mode")) {
      menu.hidden = true
      mode.setAttribute("aria-expanded", "false")
    }
  })
  menu.onkeydown = (e) => {
    if (e.key === "Escape") {
      e.stopPropagation()
      mode.click()
      mode.focus()
      return
    }
    if (!["ArrowUp", "ArrowDown"].includes(e.key)) return
    e.preventDefault()
    e.stopPropagation()
    const rows = [...menu.querySelectorAll("button")].filter((b) => b.checkVisibility())
    rows[(rows.indexOf(document.activeElement) + (e.key === "ArrowUp" ? -1 : 1) + rows.length) % rows.length].focus()
  }
  menu.onclick = (e) => {
    if (e.target.closest("[data-commits]")) return showCommits(true)
    const option = e.target.closest("[data-range]")
    if (option) {
      render(option.dataset.range)
      mode.focus()
    }
  }
  menu.onpointerover = (e) => {
    if (e.pointerType === "mouse") {
      if (e.target.closest("[data-commits]")) showCommits(true)
      else if (e.target.closest(".wcp-mode-option")?.parentElement === menu) showCommits(false)
    }
  }
  const box = root.querySelector(".review-patches")
  const progress = root.querySelector(".review-progress"),
    fileButton = progress.querySelector(".wcp-files-button"),
    fileMenu = progress.querySelector(".wcp-files-menu"),
    fileSearch = fileMenu.querySelector("input[type=search]"),
    hideViewed = fileMenu.querySelector("input[type=checkbox]"),
    fileList = fileMenu.querySelector(".wcp-files-list")
  let view = "all",
    selected,
    files = []
  const reviewing = () => view === "all" && !model().merged
  function paintFileList() {
    const isViewed = (f) => reviewing() && model().viewed[f.key] === "viewed"
    const matches = files.filter((f) => f.path.toLowerCase().includes(fileSearch.value.trim().toLowerCase()))
    const row = (f) => `<div class="wcp-row wcp-file ${isViewed(f) ? "wcp-file-viewed" : ""}" title="${esc(f.path)}">
      ${reviewing() ? `<input type="checkbox" class="wcp-check" data-file-viewed="${f.key}" aria-label="Mark ${esc(f.path)} viewed" ${isViewed(f) ? "checked" : ""} ${model().incoming ? "disabled" : ""}>${model().viewed[f.key] === "changed" ? '<span class="wcp-viewed-dot" title="Changed since viewed"></span>' : ""}` : ""}
      <button type="button" class="review-file-jump" data-file-jump="${f.key}"><span class="wcp-badge">TS</span><span class="wcp-name">${esc(f.path.split("/").at(-1))}</span><span class="wcp-files-dir">${esc(f.path.slice(0, f.path.lastIndexOf("/")))}</span></button></div>`
    hideViewed.parentElement.hidden = !reviewing()
    const pending = matches.filter((f) => !isViewed(f)),
      viewed = matches.filter(isViewed)
    const group = (title, list) =>
      list.length
        ? `${reviewing() ? `<div class="wcp-files-group">${title} · ${list.length}</div>` : ""}${list.map(row).join("")}`
        : ""
    fileList.innerHTML =
      group("To review", pending) + (hideViewed.checked ? "" : group("Viewed", viewed)) ||
      `<div class="wcp-menu-note">${viewed.length ? "Every file is viewed" : "No matching files"}</div>`
    fileList.querySelector(".wcp-file")?.setAttribute("data-highlight", "")
  }
  function showFiles(show) {
    fileMenu.hidden = !show
    fileButton.setAttribute("aria-expanded", String(show))
    if (!show) return
    fileSearch.value = ""
    paintFileList()
    fileSearch.focus()
  }
  fileButton.onclick = () => showFiles(fileMenu.hidden)
  fileSearch.oninput = paintFileList
  hideViewed.onchange = paintFileList
  root.addEventListener("focusout", (event) => {
    if (event.relatedTarget && !event.relatedTarget.closest(".review-progress")) showFiles(false)
  })
  document.addEventListener("pointerdown", (event) => {
    if (!fileMenu.hidden && !progress.contains(event.target)) showFiles(false)
  })
  fileMenu.onkeydown = (event) => {
    if (event.key === "Escape") {
      event.preventDefault()
      event.stopPropagation()
      showFiles(false)
      return fileButton.focus()
    }
    if (event.target !== fileSearch || event.isComposing) return
    const rows = [...fileList.querySelectorAll(".wcp-file")]
    if (!rows.length) return
    const index = rows.findIndex((row) => row.hasAttribute("data-highlight"))
    if (event.key === "Enter") {
      event.preventDefault()
      rows[Math.max(0, index)].querySelector("button").click()
      return
    }
    if (!["ArrowDown", "ArrowUp"].includes(event.key)) return
    event.preventDefault()
    rows[index]?.removeAttribute("data-highlight")
    const next = rows[(index + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length]
    next.setAttribute("data-highlight", "")
    next.scrollIntoView({ block: "nearest" })
  }
  fileList.onclick = (event) => {
    const key = event.target.closest("[data-file-jump]")?.dataset.fileJump
    if (key) {
      showFiles(false)
      reveal(files.find((f) => f.key === key).path)
    }
  }
  fileList.onchange = (event) => {
    const key = event.target.dataset.fileViewed
    if (!key || model().incoming) return
    setViewed(key, event.target.checked)
    fileSearch.focus()
  }
  function render(next = view) {
    const pr = model()
    view = next
    selected = undefined
    showFiles(false)
    const ranges = [
      ["unstaged", "Unstaged"],
      ["staged", "Staged"],
      ["uncommitted", "Uncommitted"],
      ["all", "All commits"],
      ...pr.commits
        .slice()
        .reverse()
        .map((c) => [c.key, `${c.sha} · ${c.title}`]),
    ]
    const rangeRow = ([key, name]) => {
      const files = reviewFiles(pr.commits, key)
      const added = files.reduce((n, f) => n + f.add, 0),
        deleted = files.reduce((n, f) => n + f.del, 0)
      return `<button class="wcp-mode-option" role="menuitemradio" aria-checked="${key === view}" data-range="${key}">
        <span class="wcp-mode-name">${esc(name)}</span><span class="wcp-added">+${added}</span><span class="wcp-deleted">−${deleted}</span><span class="sp"></span>${key === view ? ic("check") : ""}</button>`
    }
    menu.innerHTML =
      ranges.slice(0, 3).map(rangeRow).join("") +
      `<div class="wcp-commits-item"><button class="wcp-mode-option" data-commits role="menuitem" aria-expanded="false" aria-haspopup="menu">${ic("commit")}Commits<span class="sp"></span>${ic("chev-right")}</button><div class="wcp-mode-menu wcp-submenu" role="menu" hidden><div class="wcp-menu-note">Compared with ${esc(pr.base)}</div>${ranges.slice(3).map(rangeRow).join("")}</div></div>`
    mode.querySelector(".wcp-mode-name").textContent = ranges.find(([key]) => key === view)[1]
    menu.hidden = true
    mode.setAttribute("aria-expanded", "false")
    const working = ["unstaged", "staged", "uncommitted"].includes(view)
    root.querySelector(".review-base").textContent = working ? pr.branch : `${pr.branch} → ${pr.base}`
    files = working ? [] : reviewFiles(pr.commits, view)
    mode.querySelector(".wcp-added").textContent = "+" + files.reduce((n, f) => n + f.add, 0)
    mode.querySelector(".wcp-deleted").textContent = "−" + files.reduce((n, f) => n + f.del, 0)
    box.innerHTML = files.length
      ? files
          .map(
            (
              file,
            ) => `<details ${reviewing() && pr.viewed[file.key] === "viewed" ? "" : "open"} class="review-file" data-file="${file.key}">
      <summary class="fh"><span class="tw">${ic("chev-down")}</span><span class="ft ${file.path.endsWith(".test.ts") ? "test" : "ts"}">TS</span>
        <span class="path"><bdi>${esc(file.path)}</bdi></span><span class="nums"><span class="n a">+${file.add}</span><span class="n r">−${file.del}</span></span>
         ${view === "all" && !pr.merged ? `<span class="wcp-viewed-changed viewed-note" hidden>Changed since viewed</span><label class="wcp-viewed"><input type="checkbox" data-viewed="${file.key}" aria-label="Mark ${esc(file.path)} viewed"><span class="wcp-viewed-label">Viewed</span></label>` : ""}</summary>
      <div class="fbody diff-wrap">${file.lines
        .map(
          (line, index) => `<div class="dl ${{ add: "a", del: "d", ctx: "ctx" }[line.kind]}">
        <button type="button" class="ln" data-line="${index}" aria-label="Select ${{ add: "added", del: "removed", ctx: "context" }[line.kind]} line ${line.n} in ${esc(file.path)}">${line.n}</button><code>${esc(line.text)}</code>
      </div>`,
        )
        .join("")}</div></details>`,
          )
          .join("")
      : '<p class="review-empty">Working tree clean. The PR patch is under All commits.</p>'
    box.scrollTop = 0
    root.querySelector(".review-feedback").textContent = ""
    syncReview()
  }
  function syncReview() {
    const pr = model()
    const reason = pr.incoming ? `Pull the new commit in #${pr.number} to review the latest patch.` : ""
    const notice = root.querySelector(".review-behind")
    notice.hidden = !reason || view !== "all"
    notice.textContent = reason
    progress.hidden = !files.length
    const viewed = files.filter((f) => pr.viewed[f.key] === "viewed").length
    const label =
      `${files.length} file${files.length === 1 ? "" : "s"} changed` +
      (reviewing() ? ` · ${viewed} of ${files.length} viewed on the PR` : "")
    fileButton.title = label
    fileButton.setAttribute("aria-label", label)
    progress.querySelector(".wcp-viewed-ring").toggleAttribute("hidden", !reviewing())
    progress.querySelector(".wcp-files-count").textContent = files.length
    progress
      .querySelector(".wcp-viewed-ring-fill")
      .setAttribute("stroke-dasharray", `${files.length ? Math.round((viewed / files.length) * 100) : 0} 100`)
    progress.querySelector(".wcp-viewed-ring").toggleAttribute("data-done", files.length > 0 && viewed === files.length)
    for (const input of box.querySelectorAll("[data-viewed]")) {
      const state = pr.viewed[input.dataset.viewed]
      const dismissed = input.checked && state === "changed"
      input.checked = state === "viewed"
      input.disabled = !!reason
      input.title = reason
      input.parentElement.toggleAttribute("data-on", input.checked)
      input.parentElement.toggleAttribute("data-disabled", input.disabled)
      const section = input.closest("details")
      section.classList.toggle("was-viewed", input.checked)
      section.querySelector(".viewed-note").hidden = state !== "changed"
      if (dismissed) section.open = true
    }
    const comment = box.querySelector("[data-compose-line=pr]")
    if (comment) {
      comment.disabled = !!reason
      comment.title = reason
    }
    const form = box.querySelector("form[data-target=pr]")
    if (form) form.querySelector("[type=submit]").disabled = !!reason || !form.querySelector("textarea").value.trim()
    if (!fileMenu.hidden) paintFileList()
  }
  function setViewed(key, checked) {
    if (!reviewing() || model().incoming) return
    model().viewed[key] = checked ? "viewed" : "unviewed"
    box.querySelector(`[data-file="${key}"]`).open = !checked
    syncReview()
  }
  box.addEventListener("change", (event) => {
    const input = event.target.closest("[data-viewed]")
    if (input) setViewed(input.dataset.viewed, input.checked)
  })
  function reveal(path) {
    let file = files.find((file) => file.path === path)
    if (!file) {
      render("all")
      file = files.find((file) => file.path === path)
    }
    if (!file) return
    const section = box.querySelector(`[data-file="${file.key}"]`)
    section.open = true
    box.querySelector(".fh.sel")?.classList.remove("sel")
    section.querySelector(".fh").classList.add("sel")
    box.scrollTop = section.offsetTop
    section.querySelector("summary").focus({ preventScroll: true })
  }
  box.addEventListener("click", (event) => {
    const number = event.target.closest("[data-line]")
    if (number) {
      box.querySelector(".line-tools")?.remove()
      box.querySelector(".lsel")?.classList.remove("lsel")
      const row = number.closest(".dl")
      const file = files.find((file) => file.key === number.closest("[data-file]").dataset.file)
      const index = Number(number.dataset.line)
      selected = { file, index, line: file.lines[index] }
      row.classList.add("lsel")
      row.insertAdjacentHTML(
        "afterend",
        `<div class="line-tools wcp-sel-bar-row"><div class="wcp-sel-pill"><button type="button" class="wcp-sel-btn wcp-sel-primary" data-compose-line="agent">Ask agent</button>
         ${view === "all" && !model().merged ? `<button type="button" class="wcp-sel-btn wcp-sel-pr" data-compose-line="pr">${ic("pr")}Comment on PR #${model().number}</button>` : ""}
         <button type="button" class="wcp-sel-btn" data-explain-line>Explain</button><button type="button" class="wcp-sel-btn" data-attach-line>Attach</button><button type="button" class="wcp-sel-btn" data-copy-line>Copy</button></div></div>`,
      )
      syncReview()
      return
    }
    if (!selected) return
    const tools = box.querySelector(".line-tools")
    const compose = event.target.closest("[data-compose-line]")
    if (compose) {
      const target = compose.dataset.composeLine
      tools.innerHTML = desktopPreview.lineComposer(target, model().number)
      tools.querySelector("textarea").focus()
    }
    if (event.target.closest("[data-cancel-line]")) {
      const gutter = tools.previousElementSibling.querySelector(".ln")
      gutter.click()
      gutter.focus({ preventScroll: true })
    }
    if (event.target.closest("[data-open-thread]")) openThread(selected.thread)
    if (event.target.closest("[data-explain-line]")) askLine(selected.file, selected.line, "Explain this line.")
    if (event.target.closest("[data-attach-line]")) attachLine(selected.file, selected.line)
    if (event.target.closest("[data-copy-line]")) navigator.clipboard?.writeText(selected.line.text).catch(() => {})
  })
  box.addEventListener("input", (event) => {
    const form = event.target.closest("form")
    if (form)
      form.querySelector("[type=submit]").disabled =
        !form.querySelector("textarea").value.trim() || (form.dataset.target === "pr" && !!model().incoming)
  })
  box.addEventListener("keydown", (event) => {
    if (!event.target.matches("textarea")) return
    if (event.key === "Escape") event.target.form.querySelector("[data-cancel-line]").click()
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault()
      event.target.form.requestSubmit()
    }
  })
  box.addEventListener("submit", (event) => {
    event.preventDefault()
    const text = event.target.querySelector("textarea").value.trim()
    if (!selected || !text) return
    const { file, index, line } = selected
    if (event.target.dataset.target === "agent") {
      askLine(file, line, text)
      event.target.querySelector("[data-cancel-line]").click()
      return
    }
    if (view !== "all" || model().incoming || model().merged) return
    selected.thread = postThread(file, line.n, file.lines.slice(Math.max(0, index - 2), index + 1), text)
    const tools = box.querySelector(".line-tools")
    tools.innerHTML =
      '<span>Comment added</span><button type="button" class="gbtn" data-open-thread>View thread →</button>'
    tools.querySelector("button").focus({ preventScroll: true })
  })
  return {
    render,
    reveal,
    syncReview,
    all() {
      if (view !== "all") render("all")
    },
  }
}
