const { panelRoute } = require("./panel-history")
const { savedValue } = require("./stores")
const { prKey } = require("./generated/pr-queue")
/** @typedef {import("./changes-embed").Binding} Binding */
/** @typedef {import("./pr-history").Detail} Detail */
/** @typedef {{pr:Detail,directory:string,repo:string,number:number,branch:string,base:string,baseSha?:string,headSha:string,commits:RpcResults["gitCommits"]}} Source */

/** @param {Rpc} rpc @param {Binding} binding @param {string} directory @param {()=>boolean} active @returns {Promise<Source|undefined>} */
async function localSource(rpc, binding, directory, active) {
  const route = panelRoute(binding.tab)
  if (route?.panel !== "changes" || !route.repo || !route.number || !active()) return
  const ref = { repo: route.repo, number: route.number }
  const result = await rpc("githubPullRequest", ref)
  if (!active()) return
  const pr = result.pr
  if (result.status !== "ok" || !pr || prKey(pr) !== prKey(ref) || !pr.headSha || !pr.base)
    throw Error("Could not verify the PR revision.")
  const { base, baseSha, headSha, branch } = pr
  const fetched = await rpc("gitFetchPr", { ...ref, directory, base, baseSha, headSha })
  if (!active()) return
  if (!fetched.ok || fetched.head !== headSha)
    throw Error("The clone or PR revision changed. Check the remote and retry.")
  const commits = await rpc("gitCommits", { directory, head: headSha, base, baseSha })
  if (!active()) return
  if (commits.head !== headSha || !commits.from || (baseSha && commits.baseSha !== baseSha))
    throw Error("The clone lacks the commits needed for this comparison.")
  return { ...ref, pr, directory, branch, base, baseSha, headSha, commits }
}
/** @param {TreeData} data @param {string} directory @param {string|undefined} branch
 * @param {{directory:string,branch:string,base:string}[]} saved */
function workingBase(data, directory, branch, saved) {
  const current = branch ?? data.git.get(directory)?.branch
  if (!current) return
  const pr = data.prs.get(directory)
  if (pr?.branch === current && pr.state !== "merged" && pr.base)
    return { base: pr.base, ...(pr.baseSha ? { baseSha: pr.baseSha } : {}) }
  const match = saved.find((item) => item.directory === directory && item.branch === current)
  if (match) return { base: match.base }
}
/** @param {WindowContext} ctx @param {TreeData} data @param {(binding:Binding)=>void} restart */
function sources(ctx, data, restart) {
  const ui = require("@opencode/ui")
  const { Layout, Menu, Toast } = ctx.services
  const changed = ctx.CreateSignal()
  const choices = savedValue(ctx.services.Store, "prChangesSources", {
    list: /** @type {{key:string,directory:string}[]} */ ([]),
  })
  /** @param {Binding} b */
  function key(b) {
    const route = panelRoute(b.tab)
    return `${b.sessionId}\n${route?.repo?.toLowerCase()}#${route?.number}`
  }
  /** @type {Binding|undefined} */
  let current
  let busy = false
  let label = ""
  /** @param {Binding} b */
  const visible = (b) => current === b && Layout.PanelState(b.tab, b.sessionId) === "visible"
  /** @param {Binding} b @param {string} directory */
  function select(b, directory) {
    if (!visible(b)) return
    choices.Set({
      list: [...choices.Get().list.filter((item) => item.key !== key(b)), { key: key(b), directory }].slice(-400),
    })
    restart(b)
  }
  /** @param {Binding} b */
  async function choose(b) {
    const route = panelRoute(b.tab)
    if (busy || !route?.repo || !visible(b)) return
    busy = true
    changed.Fire()
    try {
      const hidden = data.prefs.options().hidden
      const paths = Array.from(new Set([b.directory, ...data.projects().flatMap((p) => p.directories)])).filter(
        (p) => p && !hidden.has(p),
      )
      const folders = []
      for (let i = 0; i < paths.length && visible(b); i += 100) {
        const directories = paths.slice(i, i + 100)
        const { repos, remotes } = await data.rpc("githubFolderRepos", { directories })
        const repo = route.repo.toLowerCase()
        for (const path of directories)
          if ((remotes?.[path] ?? [repos[path] || ""]).some((r) => r.toLowerCase() === repo)) folders.push(path)
      }
      if (!visible(b)) return
      if (!folders.length) Toast.Show({ title: "No matching clone found", description: route.repo })
      const id = await Menu.OpenAsync({
        anchorKey: "loom-diff-source",
        items: [{ id: "github", title: "GitHub" }, ...folders.map((path, i) => ({ id: "clone-" + i, title: path }))],
      })
      if (id === "github") select(b, "")
      else if (id) {
        const path = folders.find((_, i) => id === "clone-" + i)
        if (path) select(b, path)
      }
    } catch {
      if (visible(b)) Toast.Error("Could not list local clones.")
    } finally {
      if (current === b) {
        busy = false
        changed.Fire()
      }
    }
  }
  /** @param {Binding} b @param {(source?:Source,detail?:Detail)=>void} render */
  function ready(b, render) {
    current = b
    label = "GitHub"
    const directory = choices.Get().list.find((item) => item.key === key(b))?.directory
    const route = panelRoute(b.tab)
    if (!route?.repo || !route.number) return render()
    const ref = { repo: route.repo, number: route.number }
    busy = true
    changed.Fire()
    const active = () => current === b
    const load = async () => {
      try {
        if (!directory) {
          const result = await data.rpc("githubPullRequest", ref)
          if (active())
            render(
              undefined,
              result.status === "ok" && result.pr && prKey(result.pr) === prKey(ref) ? result.pr : undefined,
            )
          return
        }
        if (
          data.prefs.options().hidden.has(directory) ||
          !(directory === b.directory || data.projects().some((p) => p.directories.includes(directory)))
        )
          throw Error("Clone unavailable.")
        const source = await localSource(data.rpc, b, directory, active)
        if (!source || !active()) return
        label = `${directory.split(/[\\/]/).pop()} · ${source.headSha.slice(0, 8)}`
        render(source, source.pr)
      } catch {
        if (!active()) return
        if (directory) label = "GitHub · local comparison unavailable"
        render()
      } finally {
        if (active()) {
          busy = false
          changed.Fire()
        }
      }
    }
    void load()
  }
  /** @param {Binding} b @param {UiNode} content */
  function wrap(b, content) {
    if (b.tab === "changes") return content
    changed.Version()
    const owner = current && key(current) === key(b) ? current : undefined
    return ui.col({ w: "full", h: "full", clip: true }, [
      ui.row({ w: "full", align: "center", gap: 6, px: 10, py: 4 }, [
        ui.button({
          key: "loom-diff-source",
          text: "Source",
          size: "small",
          disabled: busy || !owner,
          onPress: () => owner && void choose(owner),
        }),
        ui.text(busy ? "Checking clone…" : owner ? label : "", {
          size: 12,
          color: "text-muted",
          grow: 1,
          minW: 0,
          truncate: true,
          help: owner && !busy ? label : undefined,
        }),
        ui.button({
          key: "loom-diff-reload",
          text: "Refresh",
          size: "small",
          disabled: busy || !owner,
          onPress: () => {
            if (owner) restart(owner)
          },
        }),
      ]),
      ui.col({ w: "full", grow: 1, minH: 0, clip: true }, [content]),
    ])
  }
  return {
    ready,
    wrap,
    reset() {
      current = undefined
      busy = false
      label = ""
    },
  }
}
module.exports = { localSource, sources, workingBase }
