function mountJourneys({ renderTree, reviewPickerRow, commitBoxHTML }) {
  const { escape, icon, button, surface, worktreeRow, approval, lineComposer } = desktopPreview
  const flags = reviewFixtures.flags,
    refunds = reviewFixtures.refunds
  const review = document.querySelector('#checkout-scene [data-view="pr"]')
  const own = document.getElementById("pr-panel")
  const thread = own.querySelector('[data-thread="1"]')
  // An illustration must not register a second live tab, input, tooltip or demo action.
  function excerpt(node) {
    const el = node.cloneNode(true)
    for (const n of [el, ...el.querySelectorAll("*")]) {
      for (const a of [...n.attributes]) {
        if (
          ["id", "for", "autofocus", "aria-controls", "aria-labelledby"].includes(a.name) ||
          (a.name.startsWith("data-") &&
            ![
              "data-kind",
              "data-tone",
              "data-state",
              "data-target",
              "data-active",
              "data-component",
              "data-size",
              "data-slot",
              "data-variant",
            ].includes(a.name))
        )
          n.removeAttribute(a.name)
      }
    }
    el.hidden = false
    return el
  }
  function part(root, selector) {
    return excerpt(root.querySelector(selector)).outerHTML
  }
  function frame(content) {
    return `<div class="app scene-panel">${content}</div>`
  }
  function dialog(options) {
    return `<div class="scene-dialog" data-component="dialog-v2" data-size="normal" data-fit><div class="app host-surface" data-slot="dialog-container">${surface(options)}</div></div>`
  }
  function prTabs(root, active) {
    const tabs = excerpt(root.querySelector(".wpr-tabs"))
    for (const tab of tabs.querySelectorAll("[role=tab]"))
      tab.toggleAttribute("data-active", tab.textContent.trim().startsWith(active))
    return tabs.outerHTML
  }
  function sessionText(label, text) {
    return `<figure class="scene-transcript"><figcaption>${escape(label)}</figcaption><pre>${escape(text)}</pre></figure>`
  }
  function patch(path, lines) {
    return `<div class="app scene-panel"><div class="fh"><span class="tw">${icon("chev-down")}</span><span class="ft ts">TS</span><bdi class="path">${escape(path)}</bdi></div>
      <div class="fbody diff-wrap">${lines.map((l) => `<div class="dl ${l.kind === "add" ? "a" : l.kind === "del" ? "d" : "ctx"}"><span class="ln">${l.n}</span><code>${escape(l.text)}</code></div>`).join("")}</div></div>`
  }
  const cap = refunds.threads[0]
  const ticketFolder = {
    name: "checkout-api-refund-cap",
    branch: "feat/refund-cap",
    changed: 4,
    sessions: [
      { title: "Cap partial refunds", status: "waiting", active: true },
      { title: "Fix flaky date test", status: "running", elapsed: 134 },
    ],
  }
  const tree = (folder) => frame(renderTree({ pinned: [], folders: [folder] }))
  const reviewHead = part(review, ".wpr-bar") + part(review, ".wpr-head")
  const tabs = (active) =>
    `<div class="wts-tabs">${["All", "Active", "New", "PRs"].map((k) => `<span class="wts-tab" aria-selected="${k === active}">${k}</span>`).join("")}</div>`
  const query = (label, value) => `<div class="wts-search">${desktopPreview.searchField(label, value)}</div>`
  const scenes = {
    link: () =>
      sessionText("Message from a contributor · example", `Could you review this before standup?\n${flags.url}`),
    "pr-search": () =>
      frame(
        tabs("PRs") +
          query("Search pull requests", flags.url) +
          `<div class="wts-list"><div class="wts-row wts-pr-row"><div class="wts-stack"><b class="wts-label">Review #1131</b><span class="wts-subtext">acme/web-app</span></div></div></div>`,
      ),
    worktree: () =>
      frame(`<div class="wla-step-head">${icon("chev-left")}<b class="wla-step-title">Where should #1131 be checked out?</b></div>${query("Search worktrees")}<div class="wts-list">
      ${worktreeRow({ key: "main", name: "web-app", branch: "main", status: "3 uncommitted changes", disabled: true })}
      ${worktreeRow({ key: "review", name: "web-app-pr", branch: "main", status: "No uncommitted changes", last: true })}
      ${worktreeRow({ key: "alpha", name: "web-app-alpha", branch: "feat/search-index", pr: "open", status: "No uncommitted changes" })}
      ${worktreeRow({ key: "new", name: "New worktree", status: "Creates pr-1131 next to your other worktrees" })}</div>`),
    description: () => frame(reviewHead + prTabs(review, "Description") + part(review, '[data-body="description"]')),
    "pr-comment": () =>
      frame(
        `<div class="fh"><span class="ft ts">TS</span><span class="path">src/flags/cache.ts</span></div><div class="dl a lsel"><span class="ln">18</span><code>  if (hit) return hit.value</code></div>${lineComposer("pr", 1131, "What if the cached flag has expired?")}`,
      ),
    "author-push": () =>
      frame(
        reviewHead +
          part(review, "[data-new-commit]") +
          `<div class="wpr-comment"><div class="wpr-comment-head"><b class="wpr-author">contributor</b><span class="wpr-role-tag">Author</span><span class="wpr-tag" data-kind="new">New</span></div>Good catch, expired entries are skipped now.</div>`,
      ),
    approval: () => {
      const a = approval(1131)
      return dialog({ ...a, close: false, footer: button("Cancel") + button(a.label, "contrast") })
    },
    mine: () =>
      frame(
        tabs("PRs") +
          query("Search pull requests") +
          `<div class="prbar"><span class="pseg"><span class="pseg-i on">Mine</span><span class="pseg-i">Review requested</span></span></div>
      <div class="wts-pr-list">${desktopPreview.prRow(reviewPickerRow(refunds, "checkout-api-partial-refunds", "12m"), "", true)}</div>`,
      ),
    "own-pr": () =>
      frame(part(own, ".wpr-bar") + part(own, ".wpr-head") + prTabs(own, "Threads") + part(thread, ".wpr-thread-head")),
    thread: () =>
      frame(
        part(thread, ".wpr-thread-head") +
          part(thread, ".wpr-hunk") +
          part(thread, "[data-comments]") +
          part(thread, ".wpr-thread-foot"),
      ),
    fix: () =>
      sessionText(
        "Sample agent output",
        `Edit   src/refunds/limits.ts:42\n− ${cap.fix.old.trim()}\n+ ${cap.fix.next.trim()}\n\nbun test refunds    passed\ngit push            feat/partial-refunds\nReview              Replied · resolved`,
      ),
    reply: () => {
      const form = excerpt(thread.querySelector("[data-reply-form]"))
      form.querySelector("textarea").textContent = "Using the merchant’s cap now. The platform limit is the fallback."
      form.querySelectorAll("button").forEach((b) => (b.disabled = false))
      return frame(part(thread, ".wpr-thread-head") + part(thread, "[data-comments]") + form.outerHTML)
    },
    checks: () =>
      frame(
        part(own, ".wpr-bar") +
          prTabs(own, "Conversation") +
          `<div class="wpr-comment wpr-convo-unread"><div class="wpr-comment-head"><b class="wpr-author">coverage-bot</b><span class="wpr-role-tag" data-kind="bot">Bot</span><span class="wpr-tag" data-kind="warning">Warning</span><span class="wpr-tag" data-kind="new">Edited</span></div>${escape(refunds.conversation[0].nextBody)}</div>`,
      ),
    merge: () => dialog(desktopPreview.mergePreview(refunds)),
    ticket: () =>
      sessionText(
        "Example tracker ticket · ENG-214",
        "Cap partial refunds at the merchant limit\n\nRefunds above refundCap should fail with 422 and leave the capture untouched.",
      ),
    alias: () =>
      frame(
        `<div class="wla-step-head">${icon("chev-left")}<b class="wla-step-title">New session in checkout-api-refund-cap</b></div>${query("Search aliases")}<div class="wts-list"><div class="wts-row wla-choice"><span class="wts-label">Coding</span><span class="wla-choice-model">Coding model · High</span></div></div>
        <label class="wla-remember"><input type="checkbox"><span>Don't ask again</span></label>`,
      ),
    instruction: () =>
      sessionText(
        "Sample conversation · connected tracker",
        "Implement ENG-214. Ask before changing the refund API.\n\nRead ticket   ENG-214\nRead          src/refunds/limits.ts\nEdit          src/refunds/api.ts",
      ),
    sidebar: () => tree(ticketFolder),
    patch: () =>
      patch("src/refunds/api.ts", [
        { n: 16, kind: "add", text: "if (amount > merchant.refundCap)" },
        { n: 17, kind: "add", text: '  throw new HttpError(422, "over cap")' },
      ]),
    ask: () => frame(lineComposer("agent", null, "Why compare before the currency conversion?")),
    stage: () =>
      frame(`<div class="fh"><span class="tw">${icon("chev-down")}</span><span class="ft ts">TS</span><span class="path">src/refunds/api.ts</span></div>
      <div class="dl d"><span class="ln">21</span><code>console.log(refund)</code><span class="wcp-hunk-actions" data-visible><span class="cp-hbtn st">${icon("plus")}</span><span class="cp-hbtn dc">${icon("undo")}</span></span></div>`),
    commit: () => frame(commitBoxHTML({ staged: 1, message: "Cap partial refunds at the merchant limit" })),
    draft: () =>
      tree({
        ...ticketFolder,
        changed: 0,
        pr: "draft",
        prn: 486,
        prt: "Cap partial refunds at the merchant limit",
        sessions: [{ title: "Cap partial refunds", active: true, time: "now" }],
      }),
  }
  for (const group of document.querySelectorAll(".rflow")) {
    const steps = [...group.querySelectorAll("li")]
    for (const step of steps) {
      const scene = step.querySelector("[data-scene]")
      scene.innerHTML = scenes[scene.dataset.scene]()
      scene.inert = true
    }
    const nav = document.createElement("div")
    nav.className = "journey-nav"
    nav.innerHTML = `<button aria-label="Previous step">←</button>
      <span class="tour-picker"><select aria-label="${escape(group.getAttribute("aria-label"))}: step"></select>${icon("chev-down")}</span>
      <button aria-label="Next step">→</button>`
    const select = nav.querySelector("select"),
      [prev, next] = nav.querySelectorAll("button")
    steps.forEach((step, i) =>
      select.add(
        new Option(`${i + 1} / ${steps.length} · ${step.querySelector("h3").lastChild.textContent.trim()}`, i),
      ),
    )
    function show(i) {
      select.value = String(i)
      steps.forEach((step, n) => {
        step.hidden = n !== i
      })
      prev.disabled = i === 0
      next.disabled = i === steps.length - 1
    }
    select.onchange = () => show(select.selectedIndex)
    prev.onclick = () => show(select.selectedIndex - 1)
    next.onclick = () => show(select.selectedIndex + 1)
    group.querySelector("ol").before(nav)
    show(0)
  }
  document.querySelector("[data-try-merge]").onclick = (e) => {
    desktopPreview.merge(e.currentTarget, refunds, (result) => {
      document.querySelector("[data-merge-result]").textContent = `Local example: ${result}`
    })
  }
}
