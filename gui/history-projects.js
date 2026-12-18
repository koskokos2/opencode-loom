/** @param {Project[]} projects @param {string} [directory] */
function historyProjects(projects, directory = "") {
  const path = directory.replace(/\\/g, "/")
  let depth = -1
  let current = ""
  for (const project of projects) {
    for (const folder of project.directories) {
      const prefix = folder.replace(/\\/g, "/").replace(/\/+$/, "")
      if (prefix.length > depth && (path === prefix || path.startsWith(prefix + "/"))) {
        depth = prefix.length
        current = project.id
      }
    }
  }
  return [...projects].sort((a, b) => Number(b.id === current) - Number(a.id === current))
}

/** @param {RpcResults["sessionTextSearch"]} result */
function fullMatches(result) {
  return result.results.filter((row) => !row.partial).length
}

module.exports = { historyProjects, fullMatches }
