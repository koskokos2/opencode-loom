import { expect, test } from "bun:test"
import { installOpenFolder, localFile } from "../../gui/open-folder"

const apps = ["finder", "terminal", "iterm2", "ghostty", "warp", "other", "vscode", "cursor"]
function fixture(app, answer = "vscode") {
  const launches = []
  const prompts = []
  const errors = []
  const workspace = {
    OpenInApps: () => apps.map((id) => ({ id, name: id })),
    OpenIn: (id, path) => launches.push([id, path]),
    Relative: (path, directory) => path.slice(directory.length + 1),
    StatAsync: async () => ({ exists: true, isDir: false }),
  }
  const services = {
    Workspace: workspace,
    Store: { Value: () => ({ Get: () => ({ app }), Version: () => 1 }) },
    Dialog: {
      IsOpen: () => false,
      SelectAsync: async ({ options }) => {
        prompts.push(options.map((option) => option.value))
        return answer
      },
    },
    Toast: { Error: (text) => errors.push(text) },
    System: {
      Reveal: (path) => launches.push(["finder", path]),
      CopyText: (path) => launches.push(["copy", path]),
    },
  }
  const editor = installOpenFolder({ services, AddSetting() {} }, () => false)
  return { editor, launches, prompts, errors, workspace }
}

test("files use the selected editor or Finder and the chooser excludes terminals and unknown apps", async () => {
  const file = "src/one two.ts"
  for (const app of ["finder", "vscode", "automatic", "auto", "missing"]) {
    const { editor, launches, prompts } = fixture(app)
    const choose = app === "auto" || app === "missing"
    expect(editor.describe().files).toBe(true)
    await editor.open("/checkout/", file)
    expect(prompts).toEqual(choose ? [["finder", "vscode", "cursor", "copy-path"]] : [])
    expect(launches).toEqual([[choose ? "vscode" : app === "automatic" ? "cursor" : app, "/checkout/" + file]])
  }
  const { editor, launches } = fixture("auto", "terminal")
  await editor.open("/checkout", file)
  expect(launches).toEqual([])
})

test("terminal destinations only receive folders and Off removes both actions", async () => {
  for (const app of ["terminal", "iterm2", "ghostty", "warp", "other", "none"]) {
    const { editor, launches } = fixture(app)
    expect(editor.describe()?.files).toBeFalsy()
    await editor.open("/checkout", "run.command")
    await editor.open("/checkout")
    expect(launches).toEqual(app === "none" ? [] : [[app, "/checkout"]])
  }
})

test("Automatic falls back to VS Code and disappears if neither editor is installed", async () => {
  const { editor, workspace, launches, prompts } = fixture("automatic")
  workspace.OpenInApps = () => [{ id: "vscode", name: "VS Code" }]
  expect(editor.describe().label).toBe("Open in VS Code")
  await editor.open("/checkout")
  workspace.OpenInApps = () => [{ id: "finder", name: "Finder" }]
  expect(editor.describe()).toBeUndefined()
  await editor.open("/checkout")
  expect(launches).toEqual([["vscode", "/checkout"]])
  expect(prompts).toEqual([])
})

test("choosing an app after switching sessions cannot open the old file", async () => {
  const { editor, prompts, launches } = fixture("auto")
  await editor.open("/checkout", "example.ts", () => !prompts.length)
  expect(prompts).toHaveLength(1)
  expect(launches).toEqual([])
})

test("only existing local files within the current checkout can launch", async () => {
  const { editor, workspace, launches, errors } = fixture("vscode")
  for (const file of ["", "/secret", "dir/../secret", ".git/config", "dir\\name", "a\0b", "a//b", "./file"]) {
    expect(localFile(file)).toBe(false)
    await editor.open("/checkout", file)
  }
  let active = true
  const opening = editor.open("/checkout", "moved", () => active)
  active = false
  await opening
  workspace.StatAsync = async (path) => ({ exists: !path.endsWith("missing"), isDir: path.endsWith("folder") })
  workspace.Relative = () => null
  for (const path of ["missing", "folder", "outside-link"]) await editor.open("/checkout", path)
  expect(launches).toEqual([])
  expect(errors).toHaveLength(3)
})

test("Windows and network checkouts open files with their own separator", async () => {
  for (const [root, path] of [
    ["C:\\work\\app\\", "C:\\work\\app\\src\\one.ts"],
    ["c:/work/app", "c:/work/app\\src\\one.ts"],
    ["D:\\", "D:\\src\\one.ts"],
    ["\\\\server\\share\\app", "\\\\server\\share\\app\\src\\one.ts"],
  ]) {
    const { editor, launches, errors, workspace } = fixture("vscode")
    workspace.Relative = (file, directory) => file.slice(directory.replace(/\\$/, "").length + 1)
    await editor.open(root)
    await editor.open(root, "src/one.ts")
    expect(errors).toEqual([])
    expect(launches).toEqual([
      ["vscode", root],
      ["vscode", path],
    ])
  }
  for (const root of ["work/app", "C:work", "C:", "\\work", "\\\\server", ""]) {
    const { editor, launches } = fixture("vscode")
    await editor.open(root)
    await editor.open(root, "src/one.ts")
    expect(launches).toEqual([])
  }
})
