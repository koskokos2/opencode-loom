const { sameCheckout } = require("./git-model")
/** @typedef {import("../src/rpc/git-types").ChangedFile} File */
/** @typedef {{title:string,question?:string,confirmation?:string,danger?:boolean,run:()=>Promise<import("../src/rpc/git-types").GitResult|RpcResults["gitCommit"]|RpcResults["gitDraftCommit"]>}} Operation */
/** @param {string} path */
const base = (path) => path.slice(path.lastIndexOf("/") + 1)
/** @param {unknown} value @param {Map<string,File>} files */
function paths(value, files) {
  if (!Array.isArray(value) || value.length > files.size) throw Error("Invalid selection")
  /** @type {Set<string>} */
  const result = new Set()
  for (const path of /** @type {unknown[]} */ (value)) {
    if (
      typeof path !== "string" ||
      !files.has(path) ||
      /[\0\r\n]|^(?:[\\/]|[a-z]:)/i.test(path) ||
      path.split(/[\\/]/).includes("..")
    )
      throw Error("Invalid file")
    result.add(path)
  }
  return [...result]
}
/** Whether the lines are hunks whose headers count exactly the lines under them. Going by the counts keeps a deleted
 * `-- comment` apart from the header of another file. @param {string[]} lines */
function wholeHunks(lines) {
  let before = 0
  let after = 0
  for (const line of lines) {
    if (!before && !after) {
      const hunk = /^@@ -\d+,(\d+) \+\d+,(\d+) @@$/.exec(line)
      if (hunk) {
        before = Number(hunk[1])
        after = Number(hunk[2])
        continue
      }
    }
    if (line === "\\ No newline at end of file") continue
    if (line[0] === "-" || line[0] === " ") before--
    if (line[0] === "+" || line[0] === " ") after--
    if (!/^[-+ ]/.test(line) || before < 0 || after < 0) return false
  }
  return !before && !after
}
/** @param {Rpc} rpc @param {string} directory @param {Map<string,File>} files @param {unknown} method @param {Record<string,unknown>} input @param {string|undefined} instructions @returns {Operation} */
function operation(rpc, directory, files, method, input, instructions) {
  if (input.directory !== directory || !files.size) throw Error("Refresh Git changes before continuing.")
  if (method === "gitStage" || method === "gitUnstage") {
    const selected = paths(input.paths, files).filter((path) => method === "gitUnstage" || files.get(path)?.unstaged)
    if (!selected.length || selected.some((path) => !files.get(path)?.[method === "gitStage" ? "unstaged" : "staged"]))
      throw Error("The selection changed.")
    return {
      title: method === "gitStage" ? "Stage changes" : "Unstage changes",
      run: () => rpc(method, { directory, paths: selected }),
    }
  }
  if (method === "gitRevert") {
    const tracked = paths(input.tracked, files),
      untracked = paths(input.untracked, files)
    if (
      !(tracked.length + untracked.length) ||
      tracked.some((p) => !files.get(p)?.unstaged || files.get(p)?.unstaged === "?") ||
      untracked.some((p) => files.get(p)?.unstaged !== "?")
    )
      throw Error("The selection changed.")
    const all = [...tracked, ...untracked]
    const listed = all.length > 1 ? all.slice(0, 8).concat(all.length > 8 ? [`and ${all.length - 8} more`] : []) : []
    return {
      title: "Discard changes",
      danger: true,
      question: all.length === 1 ? `Discard changes in ${base(all[0])}?` : `Discard changes in ${all.length} files?`,
      confirmation: [
        !untracked.length
          ? `${tracked.length === 1 ? "The file goes back to its" : "The files go back to their"} last staged or committed version. This can't be undone.`
          : !tracked.length
            ? `${untracked.length === 1 ? "The new file is" : "The new files are"} deleted. This can't be undone.`
            : "New files are deleted, and changed files go back to their last staged or committed version. This can't be undone.",
        ...(listed.length ? ["", ...listed] : []),
      ].join("\n"),
      run: () => rpc("gitRevert", { directory, tracked, untracked }),
    }
  }
  if (method === "gitApplyPatch") {
    const { patch, target } = input
    if (
      (target !== "stage" && target !== "unstage" && target !== "discard") ||
      typeof patch !== "string" ||
      patch.length > 24000 ||
      patch.includes("\0")
    )
      throw Error("Invalid or oversized patch.")
    const [a, b, ...lines] = patch.split("\n")
    const [path] = paths([a.slice(6)], files)
    if (
      a !== "--- a/" + path ||
      b !== "+++ b/" + path ||
      !lines[0]?.startsWith("@@ ") ||
      lines.at(-1) !== "" ||
      !wholeHunks(lines.slice(0, -1))
    )
      throw Error("Expected one file patch.")
    if (!files.get(path)?.[target === "unstage" ? "staged" : "unstaged"]) throw Error("Refresh the file first.")
    return {
      title: target === "stage" ? "Stage selection" : target === "unstage" ? "Unstage selection" : "Discard selection",
      danger: target === "discard",
      ...(target === "discard"
        ? {
            question: `Discard the selected changes in ${base(path)}?`,
            confirmation: "The lines go back to their last staged or committed version. This can't be undone.",
          }
        : {}),
      run: () => rpc("gitApplyPatch", { directory, patch, target }),
    }
  }
  if (method === "gitDraftCommit") {
    const shipping = input.shipping === true
    return {
      title: shipping ? "Draft for Commit & Push" : "Draft commit message",
      run: () => rpc("gitDraftCommit", { directory, instructions, shipping }),
    }
  }
  const staged = [...files.values()].filter((f) => f.staged).map((f) => f.path)
  const { message, snapshot } = input
  if (
    method !== "gitCommit" ||
    !staged.length ||
    typeof message !== "string" ||
    !message.trim() ||
    message.length > 16000 ||
    (snapshot !== undefined &&
      (typeof snapshot !== "string" || !/^[0-9a-f]{64}$/.test(snapshot) || input.push !== true))
  )
    throw Error("Invalid commit.")
  const push = input.push === true
  return {
    title: push ? "Commit & Push" : "Commit",
    run: () => rpc("gitCommit", { directory, message, push, snapshot }),
  }
}
// A session can edit a shared file again while the prompt is open or the
// model is drafting. Only the edits already reviewed may proceed. Entries
// that age out of the overlap window do not invalidate the remaining ones.
/** @param {TreeData} data @param {string} directory */
function overlappingEdits(data, directory) {
  /** @type {Set<string>} */
  const edits = new Set()
  for (const conflict of data.agents.conflicts()) {
    if (conflict.directory !== directory) continue
    for (const row of conflict.rows) edits.add(JSON.stringify([conflict.file, row.id, row.at]))
  }
  return edits
}
/** @param {Set<string>} edits @param {Set<string>|undefined} reviewed */
function checkOverlaps(edits, reviewed) {
  for (const edit of edits)
    if (!reviewed?.has(edit)) throw Error("Overlapping edits changed. Review the changes and start again.")
}
/** @param {WindowContext} ctx @param {TreeData} data @param {ReturnType<typeof import("./git-actions").installGit>} git @param {import("./changes-embed").Binding} binding @param {()=>void} exit @param {string|undefined} instructions
 * @param {()=>void} [settled] The person cancelled, or already saw why the write was refused. */
function workingWrites(ctx, data, git, binding, exit, instructions, settled) {
  const { Sessions, Dialog, Layout, Toast, System } = ctx.services
  const { directory, sessionId } = binding
  /** @type {{version:string,snapshot:string,edits:Set<string>}|undefined} */
  let draft
  /** @type {{state?:GitState,edits:Set<string>,version?:string}|undefined} */
  let approved
  /** @param {unknown} method @param {Record<string,unknown>} input @param {Map<string,File>} files @param {string} version @param {()=>boolean} current */
  async function write(method, input, files, version, current) {
    const active = () => {
      const session = Sessions.Routed()
      return (
        current() &&
        binding.tab === "changes" &&
        session?.serverId === "local" &&
        session.id === sessionId &&
        session.directory === directory &&
        Layout.PanelState(binding.tab, sessionId) === "visible"
      )
    }
    if (!active() || !version) throw Error("Inactive checkout")
    const release = git.reserve(directory)
    const check = async () => {
      const { states } = await data.rpc("gitState", { directories: [directory], fresh: true })
      const state = states.find((s) => s.directory === directory)
      const list = await data.rpc("gitChanges", { directory, since: version })
      if (!state || !list.unchanged || list.truncated || !active() || git.busy(directory))
        throw Error("Checkout changed or an agent is active. Refresh and review the changes.")
      return state
    }
    try {
      const overlap = () => overlappingEdits(data, directory)
      // Only the next write can use a preflight. Successful staging carries
      // it forward to the draft; a stopped rocket leaves manual writes alone.
      const permission = approved
      approved = undefined
      if (method === "checkShipping") {
        draft = undefined
        data.groups() // Reconcile recent tool events even if the sidebar is hidden.
        const edits = overlap()
        if (!edits.size) {
          approved = { edits, version }
          return { ok: true }
        }
        const before = await check()
        exit()
        if (
          !(await Dialog.ConfirmAsync({
            title: "Commit & Push?",
            body: `Multiple sessions edited files in ${directory}. Stage everything, draft a message, commit and push?`,
            confirmLabel: "Continue",
          })) ||
          !active() ||
          !sameCheckout(before, await check())
        )
          return { ok: false }
        checkOverlaps(overlap(), edits)
        approved = { state: before, edits, version }
        return { ok: true }
      }
      const op = operation(data.rpc, directory, files, method, input, instructions)
      if (
        method === "gitCommit" &&
        input.snapshot !== undefined &&
        (draft?.version !== version || draft.snapshot !== input.snapshot)
      )
        throw Error("The staged changes moved. Review them and draft again.")
      const state = await check()
      const edits = overlap()
      const staging = method === "gitStage" && permission?.version !== undefined
      const drafting = method === "gitDraftCommit" && input.shipping === true
      if (drafting) draft = undefined
      if (staging || drafting) {
        if (
          (permission?.version !== undefined && permission.version !== version) ||
          (permission?.state && !sameCheckout(permission.state, state))
        )
          throw Error("The checkout changed. Review the changes and start again.")
        checkOverlaps(edits, permission?.edits)
      }
      if (method === "gitCommit" && input.snapshot !== undefined) checkOverlaps(edits, draft?.edits)
      // Both commit actions stay in the viewer. Discards require approval.
      if (op.confirmation) {
        exit()
        const confirmed = await Dialog.ConfirmAsync({
          title: op.question ?? op.title + "?",
          body: [
            op.confirmation,
            !!edits.size &&
              "Multiple sessions edited files in this checkout. Review the affected files before continuing.",
          ]
            .filter(Boolean)
            .join("\n\n"),
          confirmLabel: op.danger ? "Discard changes" : op.title,
          destructive: !!op.danger,
        })
        if (!confirmed) {
          settled?.()
          return { ok: false, output: "Cancelled.", committed: false, pushed: false }
        }
      }
      if (!active() || !sameCheckout(state, await check())) throw Error("The checkout changed.")
      checkOverlaps(overlap(), edits)
      const result = await op.run().catch(() => {
        return {
          ok: false,
          unconfirmed: true,
          output:
            "Lost contact with the Loom server. Check the checkout and remote before retrying. Loom did not repeat the request.",
        }
      })
      const unconfirmed = "unconfirmed" in result
      if (staging && result.ok) approved = { state, edits }
      // A normal draft is editable text. Only the rocket binds the staged
      // snapshot; drafting before staging must still allow a manual commit.
      if (result.ok && "message" in result)
        draft = input.shipping === true && result.snapshot ? { version, snapshot: result.snapshot, edits } : undefined
      if ("committed" in result && result.committed) draft = undefined
      const action = failureAction(method, input.target, result)
      if ("committed" in result && result.committed) {
        git.failures.delete(JSON.stringify([directory, "commit"]))
        if (result.pushed) git.failures.delete(JSON.stringify([directory, "push"]))
      }
      const key = JSON.stringify([directory, action])
      git.failures.delete(key)
      if (!result.ok) {
        const output = result.output.slice(-60000)
        /** @type {import("./git-actions").Run} */
        const run = {
          plan: { directory, action },
          title: action === "push" ? "Push" : op.title,
          runID: System.RandomId(),
          at: System.Now(),
          state,
          output,
          done: { ok: false, output },
          unconfirmed,
          recovery: action === "push" ? "push" : "changes",
        }
        git.failures.set(key, run)
        if (git.failures.size > 20) git.failures.delete(git.failures.keys().next().value || "")
        Toast.Show({
          title: run.title + (unconfirmed ? " · Result unknown" : " failed"),
          description: output.slice(0, 220),
          actions: [{ label: "Show output", run: () => git.show(run) }],
        })
      }
      data.invalidate()
      if (method !== "gitDraftCommit") data.refreshFolder(directory)
      return result
    } catch (error) {
      const output = error instanceof Error ? error.message : "Could not complete the Git action. Check the checkout."
      Toast.Error(output)
      settled?.()
      return { ok: false, output, committed: false, pushed: false }
    } finally {
      release()
    }
  }
  return write
}
/** @param {unknown} method @param {unknown} target @param {Awaited<ReturnType<Operation["run"]>>} result @returns {import("./git-model").GitAction} */
function failureAction(method, target, result) {
  if ("committed" in result && result.committed && !result.ok) return "push"
  if (method === "gitDraftCommit") return "draft"
  if (method === "gitCommit") return "commit"
  if (method === "gitStage" || (method === "gitApplyPatch" && target === "stage")) return "stage"
  if (method === "gitUnstage" || (method === "gitApplyPatch" && target === "unstage")) return "unstage"
  return "discard"
}
module.exports = { workingWrites, operation }
