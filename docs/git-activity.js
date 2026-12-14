function showGitActivity(trigger, folder, rerender, toast) {
  const { open, button, escape, icon, searchField } = desktopPreview
  const dialog = open(trigger, {
    title: "Git activity",
    description: folder.name,
    body: `<div class="wts-activity">
      <div class="wts-activity-tools">${searchField("Search by branch, commit or action")}
        <button type="button" aria-label="Refresh" data-refresh>${icon("refresh")}</button>
      </div>
      <div class="wts-activity-filters"></div>
      <div class="wts-activity-list"></div>
    </div>`,
  })
  const input = dialog.querySelector("input")
  const filters = dialog.querySelector(".wts-activity-filters")
  const list = dialog.querySelector(".wts-activity-list")
  const branch = folder.branch || "main"
  const head = "7ca34deb24a777cb913f9ac04bd5657850a0d407"
  const previous = "54cb1ac6c16334cc356a70ee2eacd583e877ed80"
  const rows = [
    { title: "Discard changes", time: "11:45", tone: "backup", before: head, after: head },
    { title: "Push", time: "11:32", tone: "failed", before: head, after: head },
    { title: "Handle partial refunds", time: "11:28", tone: "git", before: previous, after: head },
    { title: "Pull", time: "09:14", tone: "loom", before: "31ae4bf", after: previous },
  ]
  let active = "All"
  const draw = () => {
    const search = input.value.trim().toLowerCase()
    const all = rows.filter((row) =>
      [
        row.title,
        branch,
        row.after,
        row.before,
        row.tone === "git" ? "Commit Git reflog" : "Loom",
        row.tone === "backup" ? "Backup 3f9c2a1" : "",
        row.tone === "failed" ? "Rejected" : "",
      ]
        .join(" ")
        .toLowerCase()
        .includes(search),
    )
    const sets = {
      All: all,
      Backups: all.filter((row) => row.tone === "backup"),
      Failed: all.filter((row) => row.tone === "failed"),
    }
    filters.innerHTML = Object.entries(sets)
      .map(
        ([key, items]) =>
          `<button type="button" data-filter="${key}" aria-pressed="${active === key}">${key} <span>${items.length}</span></button>`,
      )
      .join("")
    list.innerHTML = sets[active].length
      ? `<section><h3>${new Date().toLocaleDateString(undefined, { dateStyle: "medium" })}</h3></section>`
      : `<p class="wts-activity-empty">No matching activity</p>`
    for (const row of sets[active]) {
      const git = row.tone === "git"
      const backup = row.tone === "backup"
      const failed = row.tone === "failed"
      const summary = [git ? "Commit" : branch, row.after.slice(0, 7), git ? "Git reflog" : "Loom"].join(" · ")
      const details = [
        ["Before", row.before],
        ["After", row.after],
      ]
      if (backup) details.push(["Backup", "3f9c2a1"])
      const item = document.createElement("div")
      item.className = "wts-activity-entry"
      item.dataset.tone = row.tone
      item.innerHTML = `<div class="wts-activity-row">
        <button type="button" class="wts-activity-toggle" aria-expanded="false">
          <span class="wts-activity-info"><span class="wts-activity-headline">${row.title}</span>
            <small>${escape(summary)}</small>
            ${failed ? '<small class="wts-git-failed">Failed · Rejected</small>' : ""}
            ${backup ? `<small class="wts-activity-state">${folder.backupRestored ? "Restored · backup kept" : "Backup available"}</small>` : ""}
          </span>
          <time>${row.time}</time>${icon("chev-right")}
        </button>
        ${backup ? button("View backup", "ghost", "data-backup") : ""}
      </div>
      <div class="wts-activity-detail" hidden>
        <dl>${details.map(([key, value]) => `<dt>${key}</dt><dd>${value}</dd>`).join("")}</dl>
        <div class="wts-activity-actions">
          ${failed ? button("Fix in new session", "ghost", "data-fix") : ""}
          ${button("Copy commit hash", "ghost", "data-hash")}${button("Copy details", "ghost", "data-details")}
        </div>
      </div>`
      item.onclick = async (event) => {
        const target = event.target.closest("button")
        if (!target) return
        if (target.matches("[data-backup]")) return inspect(target)
        if (target.matches("[data-fix]")) {
          dialog.close()
          return toast("New session opened with the rejected push report.")
        }
        if (target.matches(".wts-activity-toggle")) {
          const extra = item.querySelector(".wts-activity-detail")
          extra.hidden = !extra.hidden
          target.setAttribute("aria-expanded", String(!extra.hidden))
          target.querySelector("svg").outerHTML = icon(extra.hidden ? "chev-right" : "chev-down")
          return
        }
        try {
          await navigator.clipboard.writeText(
            target.matches("[data-hash]")
              ? row.after
              : [row.title, summary, ...details.map((pair) => pair.join(": "))].join("\n"),
          )
          target.textContent = "Copied"
        } catch {
          target.textContent = "Copy failed"
        }
      }
      list.firstElementChild.append(item)
    }
  }
  function inspect(target) {
    const separate = !!folder.changed
    const preview = open(target, {
      title: "Restore changes?",
      description: `${folder.name} · 3f9c2a1`,
      body: `<div class="wts-backup"><p>${separate ? "This checkout isn't clean. Restore in a separate, detached worktree." : "Restore staged and unstaged changes here. The backup stays available."}</p>
        ${[
          ["Staged", "M   src/refunds.ts", "+const limit = 100"],
          ["Unstaged", "M   src/refunds.ts", "-const limit = 100\n+const limit = 125"],
          ["Untracked", "A   test/refunds.ts", "+expect(refund(125)).toBe(125)"],
        ]
          .map(
            ([name, file, diff]) =>
              `<section><h3>${name} <span>1</span></h3><pre class="wts-backup-files">${file}</pre><details><summary>View diff</summary><pre class="wts-git-log">${diff}</pre></details></section>`,
          )
          .join("")}</div>`,
      footer:
        button("Cancel", "ghost", "data-dialog-dismiss") +
        button(separate ? "Restore in new worktree" : "Restore", "contrast", "data-restore"),
    })
    preview.querySelector("[data-restore]").onclick = () => {
      preview.close()
      folder.backupRestored = true
      if (!separate) folder.changed = folder.backupCount || 2
      rerender()
      draw()
      toast("Changes restored · backup kept")
    }
  }
  filters.onclick = (event) => {
    const key = event.target.closest("button")?.dataset.filter
    if (key) {
      active = key
      draw()
    }
  }
  input.oninput = draw
  dialog.querySelector("[data-refresh]").onclick = draw
  draw()
  input.focus()
}
