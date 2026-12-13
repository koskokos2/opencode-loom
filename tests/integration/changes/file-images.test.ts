import { describe, expect, test } from "bun:test"
import { symlinkSync } from "node:fs"
import { fileImage, type DiffMode } from "../../support/seams"
import { createRepo, type Repo } from "../../support/git-fixture"
import { fakeLfs, lfsPointer, pngBytes, storeLfsObject } from "./helpers"

const image = (repo: Repo, path: string, mode: DiffMode, extra: Partial<Parameters<typeof fileImage>[0]> = {}) =>
  fileImage({ directory: repo.dir, path, mode, untracked: false, ...extra })

const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64")

describe("image previews", () => {
  test("an edited image returns the index version and the working copy", async () => {
    const repo = createRepo()
    const before = pngBytes(1)
    const after = pngBytes(2)
    repo.write("logo.png", before).commit("Add logo")
    repo.write("logo.png", after)
    expect(await image(repo, "logo.png", "unstaged")).toEqual({
      old: { size: before.length, data: base64(before) },
      new: { size: after.length, data: base64(after) },
    })
  })

  test("a staged image compares HEAD with the index", async () => {
    const repo = createRepo()
    const staged = pngBytes(3)
    repo.write("logo.png", staged).git("add", "logo.png")
    repo.write("logo.png", pngBytes(4))
    expect(await image(repo, "logo.png", "staged")).toEqual({ new: { size: staged.length, data: base64(staged) } })
  })

  test("an image deleted from the working copy has only an old side against HEAD", async () => {
    const repo = createRepo()
    const bytes = pngBytes(5)
    repo.write("logo.png", bytes).commit("Add logo")
    repo.remove("logo.png")
    expect(await image(repo, "logo.png", "all")).toEqual({ old: { size: bytes.length, data: base64(bytes) } })
  })

  test("an untracked image has only a new side", async () => {
    const repo = createRepo()
    const bytes = pngBytes(6)
    repo.write("shot.webp", bytes)
    expect(await image(repo, "shot.webp", "unstaged", { untracked: true })).toEqual({
      new: { size: bytes.length, data: base64(bytes) },
    })
  })

  test("a range reads each commit, following a rename", async () => {
    const repo = createRepo()
    const before = pngBytes(7)
    const after = pngBytes(8)
    const from = repo.commit("Add", { "old.png": "" })
    repo.write("old.png", before)
    const middle = repo.commit("Fill")
    repo.git("mv", "old.png", "new.png")
    repo.write("new.png", after)
    const to = repo.commit("Rename")
    expect(await image(repo, "new.png", "range", { oldPath: "old.png", from: middle, to })).toEqual({
      old: { size: before.length, data: base64(before) },
      new: { size: after.length, data: base64(after) },
    })
    expect((await image(repo, "old.png", "range", { from, to: middle })).old).toEqual({ size: 0, data: "" })
  })

  test("a conflicted image falls back to our side of the merge", async () => {
    const repo = createRepo()
    repo.write("logo.png", pngBytes(1)).commit("Add")
    repo.git("switch", "-q", "-c", "topic")
    repo.write("logo.png", pngBytes(2)).commit("Topic")
    repo.git("switch", "-q", "main")
    const ours = pngBytes(3)
    repo.write("logo.png", ours).commit("Main")
    expect(() => repo.git("merge", "-q", "topic")).toThrow()
    expect((await image(repo, "logo.png", "unstaged")).old).toEqual({ size: ours.length, data: base64(ours) })
  })

  test("an image over the preview limit comes without data", async () => {
    const repo = createRepo()
    repo.write("huge.png", new Uint8Array(8 * 1024 * 1024 + 1))
    expect(await image(repo, "huge.png", "unstaged", { untracked: true })).toEqual({
      new: { size: 8 * 1024 * 1024 + 1, reason: "tooLarge" },
    })
  })

  test("a symlink named like an image is not followed", async () => {
    const repo = createRepo()
    symlinkSync("/etc/hosts", repo.path("link.png"))
    expect(await image(repo, "link.png", "unstaged", { untracked: true })).toEqual({})
  })

  test("files that aren't images are refused", async () => {
    const repo = createRepo()
    await expect(image(repo, "README.md", "unstaged")).rejects.toThrow("Not an image")
  })

  test("unsafe paths and revisions are refused", async () => {
    const repo = createRepo()
    await expect(image(repo, "../logo.png", "unstaged")).rejects.toThrow("Invalid path")
    await expect(image(repo, "logo.png", "staged", { oldPath: "/tmp/x.png" })).rejects.toThrow("Invalid path")
    await expect(image(repo, "logo.png", "range", { from: "HEAD", to: "abcdef1" })).rejects.toThrow("Invalid revision")
  })
})

describe("Git LFS image previews", () => {
  test("a pointer whose object is in the local store previews the real image", async () => {
    const repo = createRepo()
    fakeLfs(repo, "*.png")
    const bytes = pngBytes(9)
    const pointer = lfsPointer(bytes)
    repo.write("art.png", pointer.text).commit("Add art")
    storeLfsObject(repo, bytes)
    expect(await image(repo, "art.png", "all")).toEqual({
      old: { size: pointer.size, lfs: true, data: base64(bytes) },
      new: { size: pointer.size, lfs: true, data: base64(bytes) },
    })
  })

  test("a pointer whose object isn't downloaded says so instead of fetching", async () => {
    const repo = createRepo()
    fakeLfs(repo, "*.png")
    const pointer = lfsPointer(pngBytes(10))
    repo.write("art.png", pointer.text)
    expect(await image(repo, "art.png", "unstaged", { untracked: true })).toEqual({
      new: { size: pointer.size, lfs: true, reason: "lfsMissing" },
    })
  })

  test("a pointer to an object over the preview limit comes without data", async () => {
    const repo = createRepo()
    const text = `version https://git-lfs.github.com/spec/v1\noid sha256:${"a".repeat(64)}\nsize 99999999\n`
    repo.write("art.png", text)
    expect(await image(repo, "art.png", "unstaged", { untracked: true })).toEqual({
      new: { size: 99999999, lfs: true, reason: "tooLarge" },
    })
  })
})
