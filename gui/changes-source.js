const { panelRoute } = require("./panel-history")
const { prKey } = require("./generated/pr-queue")
/** @typedef {import("./changes-embed").Binding} Binding */
/** @typedef {{directory:string,repo:string,number:number,branch:string,base:string,baseSha?:string,headSha:string,commits:RpcResults["gitCommits"]}} Source */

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
  return { ...ref, directory, branch, base, baseSha, headSha, commits }
}
/** @param {WindowContext} ctx @param {TreeData} data @param {(binding:Binding)=>void} restart */
function sources(ctx, data, restart) {
  const ui = require("@opencode/ui")
  const { Layout, Menu, Toast } = ctx.services
  const changed = ctx.CreateSignal()
  /** @type {Map<string,string>} */
  const choices = new Map()
  /** @param {Binding} b */
  const key = (b) => [b.sessionId, b.directory, b.tab].join("\n")
  /** @type {Binding|undefined} */
  let current
  let busy = false
  let label = ""
  /** @param {Binding} b */
  const visible = (b) => current === b && Layout.PanelState(b.tab, b.sessionId) === "visible"
  /** @param {Binding} b @param {string} directory */
  function select(b, directory) {
    if (!visible(b)) return
    choices.delete(key(b))
    if (directory) choices.set(key(b), directory)
    if (choices.size > 30) choices.delete(choices.keys().next().value || "")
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
        const { repos } = await data.rpc("githubFolderRepos", { directories })
        for (const path of directories) if (repos[path]?.toLowerCase() === route.repo.toLowerCase()) folders.push(path)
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
  /** @param {Binding} b @param {(source?:Source)=>void} render */
  function ready(b, render) {
    current = b
    label = "GitHub"
    const directory = choices.get(key(b))
    if (!directory) return render()
    busy = true
    changed.Fire()
    const active = () => current === b
    const load = async () => {
      try {
        if (
          data.prefs.options().hidden.has(directory) ||
          !(directory === b.directory || data.projects().some((p) => p.directories.includes(directory)))
        )
          throw Error("Clone unavailable.")
        const source = await localSource(data.rpc, b, directory, active)
        if (!source || !active()) return
        label = `${directory.split(/[\\/]/).pop()} · ${source.headSha.slice(0, 8)}`
        render(source)
      } catch {
        if (!active()) return
        label = "GitHub · local comparison unavailable"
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
      ui.row({ w: "full", align: "center", gap: 6, pad: 4 }, [
        ui.button({
          key: "loom-diff-source",
          text: "Source",
          size: "small",
          disabled: busy || !owner,
          onPress: () => owner && void choose(owner),
        }),
        ui.text(busy ? "Checking clone…" : owner ? label : "", { size: 12, color: "text-muted", grow: 1 }),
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
    close(/** @type {Binding} */ b) {
      choices.delete(key(b))
    },
  }
}
module.exports = { localSource, sources }
