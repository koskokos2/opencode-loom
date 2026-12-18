type GitState = import("../src/rpc/git-types").GitState
type Pins = { local: string[]; global: string[] }
type Folder = { path: string; name: string; items: Item[] }
type Item = {
  id: string
  title: string
  updated: number
  busy?: boolean
  status?: SessionStatus
  pinned?: boolean
  active?: boolean
  draft?: boolean
}
type LocalSession = Pick<Session, "id" | "title" | "directory" | "serverId" | "parentId" | "updated" | "status"> & {
  busy?: boolean
}
type Project = { id: string; name: string; canonical: string; directories: string[]; active: number }
type Snapshot = { sessions: Omit<LocalSession, "serverId">[]; projects: Project[]; git: GitState[]; prs: unknown[] }
type TreeRow = { key: string; group: Folder; item?: Item; open?: boolean }
type Groups = { groups: Folder[]; pinned: { group: Folder; item: Item }[] }
type TreeData = ReturnType<typeof import("./data").createData>
type TreeView = ReturnType<typeof import("./tree").createTree>
