const { paletteQuery } = require("./generated/palette-query")
const { prKey, asBranchPr, readiness } = require("./generated/pr-queue")
const { status } = require("./model")
const { actions, labels } = require("./git-model")

/** @typedef {import("../src/gui/dialog/palette-query").SearchFields} Fields */
/** @typedef {import("../src/rpc/session-types").SessionTextResult} HistoryMatch */
/** @typedef {{key:string,title:string,detail?:string,section:string,heading?:string} & (
 * {kind:"session",group:Folder,item:Item,unread:boolean} |
 * {kind:"folder"|"new",group:Folder} |
 * {kind:"git",action:import("./git-model").GitAction,group:Folder} |
 * {kind:"activity"|"changes"|"watcher"|"worktree-create",group:Folder} |
 * {kind:"copy-branch",group:Folder,branch:string} |
 * {kind:"tab",tab:string,query?:string} |
 * {kind:"link",url:string,review?:{pr:BranchPr,count?:number},directory?:string,linked?:Sprint["tickets"][number]["prs"]} |
 * {kind:"history",id:string} |
 * {kind:"refresh"|"next"|"maintenance"})} Result */

/** @param {Pick<BranchPr,"repo"|"number"|"url">} pr */
function githubLink(pr) {
  const expected = `https://github.com/${pr.repo}/pull/${pr.number}`
  return (
    /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/i.test(pr.url) &&
    pr.url.toLowerCase() === expected.toLowerCase()
  )
}

/** @param {string} text @param {TreeData} data @param {PullRequests|undefined} lists
 * @param {Sprint|undefined} sprint @param {HistoryMatch[]} history @param {string} [current]
 * @param {(pr:BranchPr)=>string} [unreadOf] A PR's unread conversation comments. */
function results(text, data, lists, sprint, history, current, unreadOf = () => "") {
  const query = paletteQuery(text)
  const { groups, pinned } = data.groups()
  const hidden = data.prefs.options().hidden
  const visible = groups.filter((g) => g.path && !hidden.has(g.path))
  const repos = new Map()
  for (const p of data.projects()) for (const path of p.directories) repos.set(path, p.name)
  for (const source of [lists, sprint])
    for (const [repo, paths] of Object.entries(source?.folders ?? {}))
      for (const path of paths) repos.set(path, `${repos.get(path) || ""} ${repo}`)
  /** @type {Result[]} */
  const rows = []
  /** @type {Result[]} */
  const folders = []
  const unread = data.unread()
  if (query.commands) {
    for (const [tab, title] of [
      ["active", "Open Inbox"],
      ["messages", "Search history"],
      ["new", "New session"],
      ["all", "Switch session"],
      ["prs", "Open pull requests"],
    ])
      if (query.matches({ title })) rows.push({ kind: "tab", key: "tab-" + tab, tab, title, section: "Commands" })
    const title = "Refresh Git status"
    if (query.matches({ title })) rows.push({ kind: "refresh", key: "refresh", title, section: "Commands" })
    const next = "Next item needing attention"
    if (query.matches({ title: next })) rows.push({ kind: "next", key: "next", title: next, section: "Commands" })
    const maintenance = "Repository maintenance"
    if (query.matches({ title: maintenance }))
      rows.push({ kind: "maintenance", key: "maintenance", title: maintenance, section: "Commands" })
    visible.sort((a, b) => Number(b.path === current) - Number(a.path === current))
  }
  for (const group of visible) {
    const state = data.git.get(group.path)
    const repo = [group.name, repos.get(group.path), data.prs.get(group.path)?.repo].filter(Boolean).join(" ")
    const branch = state?.branch
    const changes = state?.changes
    const unpushed = state?.ahead
    const title = query.commands ? "New session · " + group.name : group.name
    const detail = [branch, changes ? `${changes} changed` : "", unpushed ? `${unpushed} unpushed` : "", group.path]
      .filter(Boolean)
      .join(" · ")
    if (query.matches({ title, detail: query.commands ? group.path : detail, repo, branch, changes, unpushed }))
      folders.push({
        kind: query.commands ? "new" : "folder",
        key: "folder-" + group.path,
        title,
        detail,
        group,
        section: query.commands ? "Commands" : "Folders",
      })
    if (query.commands) {
      const extras = /** @type {const} */ ([
        ["worktree-create", "New worktree"],
        ["watcher", "Git status and setup"],
        ["copy-branch", "Copy branch name"],
      ])
      for (const [kind, command] of extras) {
        if (kind === "worktree-create" && !repos.has(group.path)) continue
        const label = command + " · " + group.name
        if (!query.matches({ title: label, repo, branch, changes, unpushed })) continue
        const row = { key: `${kind}-${group.path}`, title: label, group, detail, section: "Commands" }
        if (kind === "copy-branch") {
          if (branch) folders.push({ ...row, kind, branch })
        } else folders.push({ ...row, kind })
      }
      const compare = "Git changes · " + group.name
      if (state && query.matches({ title: compare, repo, branch, changes, unpushed }))
        folders.push({
          kind: "changes",
          key: "changes-" + group.path,
          title: compare,
          group,
          detail,
          section: "Commands",
        })
      const activity = "Git activity · " + group.name
      if (state && query.matches({ title: activity, repo, branch, changes, unpushed }))
        folders.push({
          kind: "activity",
          key: "activity-" + group.path,
          title: activity,
          group,
          detail,
          section: "Commands",
        })
      if (state)
        for (const action of actions(state)) {
          const label = labels[action] + " · " + group.name
          if (query.matches({ title: label, repo, branch, changes, unpushed }))
            folders.push({
              kind: "git",
              key: `${action}-${group.path}`,
              action,
              title: label,
              group,
              detail,
              section: "Commands",
            })
        }
      continue
    }
    /** @param {Item} item */
    function session(item) {
      const kind = status(item, unread)
      const activity = kind === "error" ? undefined : kind
      if (!query.matches({ title: item.title, repo, branch, detail: group.name, session: activity })) return
      rows.push({
        kind: "session",
        key: "session-" + item.id,
        title: item.title,
        section: "Sessions",
        group,
        item,
        unread: unread.has(item.id),
        detail: [group.name, branch, kind].filter(Boolean).join(" · "),
      })
    }
    for (const item of group.items) session(item)
    for (const pin of pinned) if (pin.group === group) session(pin.item)
  }
  if (!query.commands)
    rows.sort((a, b) => (a.kind === "session" && b.kind === "session" ? b.item.updated - a.item.updated : 0))
  rows.push(...folders)
  if (!query.commands) {
    if (query.sprint) addRemote(rows, query.matches, data.prs, hidden, lists, sprint, unreadOf)
    if (query.history) {
      for (const match of history) {
        const excerpt = match.matches.find((m) => m.kind !== "title")
        if (!excerpt || hidden.has(match.directory)) continue
        rows.push({
          kind: "history",
          section: "History",
          key: "history-" + match.sessionID,
          id: match.sessionID,
          title: match.title,
          detail: excerpt.text,
        })
      }
      rows.push({
        kind: "tab",
        section: "History",
        key: "more-history",
        tab: "messages",
        query: query.history,
        title: `Search History for “${query.history}”`,
      })
    }
  }
  for (let i = 0; i < rows.length;) {
    let end = i + 1
    while (end < rows.length && rows[end].section === rows[i].section) end++
    rows[i].heading = rows[i].section + " · " + (end - i)
    i = end
  }
  return rows
}

/** @param {Result[]} rows @param {(fields:Fields)=>boolean} matches @param {Map<string,BranchPr>} local
 * @param {Set<string>} hidden @param {PullRequests|undefined} lists @param {Sprint|undefined} sprint
 * @param {(pr:BranchPr)=>string} unreadOf */
function addRemote(rows, matches, local, hidden, lists, sprint, unreadOf) {
  const tickets = sprint?.tickets || []
  /** @type {Map<string,{pr:BranchPr,people:Set<string>,directory?:string,count?:number}>} */
  const requests = new Map()
  for (const [dir, pr] of local)
    if (!hidden.has(dir) && githubLink(pr)) requests.set(prKey(pr), { pr, people: new Set(), directory: dir })
  const linked = tickets.flatMap((ticket) => ticket.prs.filter((pr) => pr.state === "open"))
  for (const pr of [...(lists?.prs || []), ...(lists?.requested || []), ...linked]) {
    const key = prKey(pr)
    const entry = requests.get(key) || {
      pr: { ...asBranchPr(pr), headSha: pr.headSha },
      people: new Set(),
      directory: lists?.folders[pr.repo]?.find((dir) => !hidden.has(dir)),
      count: pr.comments,
    }
    entry.count ??= pr.comments
    if (pr.author) entry.people.add(pr.author)
    for (const person of pr.reviewers || []) entry.people.add(person)
    if (githubLink(entry.pr)) requests.set(key, entry)
  }
  for (const [key, { pr, people, directory, count }] of requests) {
    const title = `#${pr.number} · ${pr.title}`
    const ready = readiness(pr, !pr.byOthers && !!unreadOf(pr)) === "ready"
    const failed = pr.checks === "FAILURE" || pr.checks === "ERROR"
    const detail = [pr.repo, pr.branch, pr.review, pr.checks, ready ? "Ready to merge" : ""].filter(Boolean).join(" · ")
    if (
      matches({
        title,
        detail,
        repo: pr.repo,
        branch: pr.branch,
        number: pr.number,
        failed,
        ready,
        people: Array.from(people),
      })
    )
      rows.push({
        kind: "link",
        key: "pr-" + key,
        section: "PRs",
        url: pr.url,
        title,
        detail,
        directory,
        review: { pr, count },
      })
  }
  for (const ticket of tickets) {
    if (!/^https:\/\/linear\.app\/[\w.-]+\/issue\/[\w.-]+(?:\/[^\s]*)?$/i.test(ticket.url)) continue
    const title = `${ticket.id} · ${ticket.title}`
    const detail = [ticket.status, ticket.assignee].filter(Boolean).join(" · ")
    if (
      matches({
        title,
        detail,
        repo: ticket.prs.map((pr) => pr.repo).join(" "),
        people: ticket.assignee ? [ticket.assignee] : [],
      })
    )
      rows.push({
        kind: "link",
        key: "ticket-" + ticket.id,
        section: "Linear",
        url: ticket.url,
        title,
        detail,
        linked: ticket.prs.filter(githubLink),
      })
  }
}

module.exports = { results, githubLink }
