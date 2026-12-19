// Desktop returns the JSON saved by the previous plugin version without
// validating it. Read known fields independently. Never write defaults back
// just because a value is incomplete or a newer version added a field.
/** @param {unknown} value @returns {value is Record<string,unknown>} */
function record(value) {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

/** @param {string} name @param {string} field @param {unknown} row */
function validRow(name, field, row) {
  if (name === "prTabs")
    return (
      record(row) && typeof row.session === "string" && typeof row.repo === "string" && Number.isSafeInteger(row.number)
    )
  if (name === "viewedAt") return record(row) && typeof row.key === "string" && Number.isFinite(row.at)
  if (name === "prChangesSources")
    return record(row) && typeof row.key === "string" && typeof row.directory === "string"
  if (name === "mergeMethods" || name === "updateMethods")
    return (
      record(row) &&
      typeof row.repo === "string" &&
      (row.method === "merge" || row.method === "rebase" || (name === "mergeMethods" && row.method === "squash"))
    )
  if (name === "prSeen")
    return (
      record(row) &&
      typeof row.key === "string" &&
      Number.isFinite(row.at) &&
      Array.isArray(row.own) &&
      row.own.every((url) => typeof url === "string")
    )
  if (name === "agentPrsHandled") return record(row) && typeof row.session === "string" && Number.isSafeInteger(row.at)
  if (name === "reviewFolders")
    return record(row) && typeof row.project === "string" && typeof row.directory === "string"
  if (name === "reviewBases")
    return (
      record(row) && typeof row.directory === "string" && typeof row.branch === "string" && typeof row.base === "string"
    )
  if (name === "convoLatest" || name === "convoUnread" || name === "convoRead") {
    if (!record(row) || typeof row.key !== "string") return false
    if (name === "convoLatest") return Number.isFinite(row.at)
    if (name === "convoUnread") return Number.isSafeInteger(row.count) && Number(row.count) > 0
    return (
      Array.isArray(row.read) &&
      row.read.every((item) => record(item) && typeof item.id === "string" && Number.isFinite(item.at))
    )
  }
  if (name === "prTabViews")
    return (
      record(row) &&
      typeof row.key === "string" &&
      typeof row.pr === "string" &&
      typeof row.tab === "string" &&
      Array.isArray(row.spots)
    )
  if (name === "prQueueViews")
    return (
      record(row) &&
      typeof row.key === "string" &&
      typeof row.query === "string" &&
      Array.isArray(row.sources) &&
      row.sources.every(
        (source) => typeof source === "string" && ["mine", "requested", "activity", "sprint"].includes(source),
      ) &&
      typeof row.sort === "string" &&
      ["priority", "latest", "oldest"].includes(row.sort) &&
      Array.isArray(row.collapsed) &&
      row.collapsed.every((id) => typeof id === "string") &&
      Number.isFinite(row.top)
    )
  if (name === "closedPanels")
    return (
      record(row) &&
      typeof row.session === "string" &&
      Array.isArray(row.ids) &&
      row.ids.every((id) => typeof id === "string") &&
      (row.selected === undefined || typeof row.selected === "string")
    )
  if (name === "prompts")
    return (
      record(row) &&
      typeof row.key === "string" &&
      typeof row.text === "string" &&
      (row.base === undefined || typeof row.base === "string")
    )
  if (name === "maintenanceShown") return record(row) && typeof row.repo === "string" && Number.isFinite(row.at)
  if (name === "snoozed")
    return (
      record(row) &&
      typeof row.key === "string" &&
      typeof row.version === "string" &&
      typeof row.until === "number" &&
      Number.isSafeInteger(row.until) &&
      row.until >= -1
    )
  if (!["aliases", "folderGroups", "snapshot", "checkpoints"].includes(name)) return typeof row === "string"
  if (!record(row)) return false
  /** @param {string[]} keys */
  const strings = (...keys) => keys.every((key) => typeof row[key] === "string")
  if (name === "checkpoints")
    return (
      strings("id", "directory", "branch", "head", "pr", "revision", "checks", "review") &&
      ["at", "changes", "waiting", "comments"].every((key) => Number.isSafeInteger(row[key])) &&
      typeof row.head === "string" &&
      /^(?:[a-f0-9]{40}|[a-f0-9]{64})?$/.test(row.head)
    )
  if (name === "aliases")
    return strings("id", "name", "providerID", "modelID", "variant") && !!row.id && !!row.providerID && !!row.modelID
  if (name === "folderGroups")
    return (
      strings("id", "name", "color") &&
      Number.isFinite(row.created) &&
      Array.isArray(row.members) &&
      row.members.every((member) => typeof member === "string")
    )
  if (field === "projects")
    return (
      strings("id", "name", "canonical") &&
      Array.isArray(row.directories) &&
      row.directories.every((directory) => typeof directory === "string")
    )
  if (field === "sessions")
    return (
      strings("id", "title", "projectID", "directory") &&
      Number.isFinite(row.updated) &&
      ["busy", "idle", "viewed"].every((key) => row[key] === undefined || Number.isFinite(row[key]))
    )
  if (field === "git")
    return (
      strings("directory") &&
      ["branch", "head", "base", "upstream"].every((key) => row[key] === undefined || strings(key)) &&
      ["changes", "ahead", "behind"].every((key) => row[key] === undefined || Number.isFinite(row[key]))
    )
  if (field === "prs")
    return (
      strings("directory", "repo", "branch", "base", "title", "url", "state") &&
      Number.isSafeInteger(row.number) &&
      ["open", "draft", "merged"].includes(String(row.state))
    )
  return true
}

/** @template {Record<string,unknown>} T @param {string} name @param {T} defaults @param {unknown} raw @returns {T} */
function decodeStore(name, defaults, raw) {
  if (!record(raw)) return defaults
  const result = { ...defaults }
  for (const key in defaults) {
    const field = defaults[key]
    const value = raw[key]
    if (Array.isArray(field)) {
      if (Array.isArray(value)) Object.assign(result, { [key]: value.filter((row) => validRow(name, key, row)) })
    } else if (typeof value === typeof field) {
      if (typeof value === "number" && !Number.isFinite(value)) continue
      if (name === "folderSize" && (Number(value) < 10 || Number(value) > 24)) continue
      Object.assign(result, { [key]: value })
    }
  }
  return result
}

/** @template {Record<string,unknown>} T @param {StoreService} store @param {string} name @param {T} defaults @returns {StoreValue<T>} */
function savedValue(store, name, defaults) {
  const value = store.Value(name, defaults)
  let revision = -1
  let saved = defaults
  return {
    Changed: value.Changed,
    Version: () => value.Version(),
    Get: () => {
      const next = value.Version()
      if (next !== revision) {
        saved = decodeStore(name, defaults, value.Get())
        revision = next
      }
      return saved
    },
    Set: (update) => value.Set(update),
  }
}
module.exports = { savedValue, decodeStore }
