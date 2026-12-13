import { describe, expect, test } from "bun:test"
import { githubRepo, reviewBranchName } from "../../support/seams"

describe("githubRepo", () => {
  test.each([
    ["git@github.com:acme/web.git", "acme/web"],
    ["git@github.com:acme/web", "acme/web"],
    ["https://github.com/acme/web", "acme/web"],
    ["https://github.com/acme/web.git", "acme/web"],
    ["https://github.com/acme/web/", "acme/web"],
    ["ssh://git@github.com/acme/web.git", "acme/web"],
    ["https://octo@github.com/acme/web.git", "acme/web"],
    ["  https://github.com/acme/web.git\n", "acme/web"],
    ["https://github.com/acme/web.site.git", "acme/web.site"],
    ["https://github.com/Acme/Web", "Acme/Web"],
  ])("reads the owner and name from %j", (url, repo) => {
    expect(githubRepo(url)).toBe(repo)
  })

  test.each([
    "git@gitlab.com:acme/web.git",
    "https://bitbucket.org/acme/web",
    "https://github.example.com/acme/web.git",
    "/srv/git/web.git",
    "https://github.com/acme",
    "https://github.com/acme/web/tree/main",
    "https://notgithub.com/acme/web.git",
    "git@mygithub.com:acme/web.git",
    "ssh://git@evilgithub.com/acme/web",
    "https://github.com.example.org/acme/web.git",
    "",
  ])("finds no GitHub repo in %j", (url) => {
    expect(githubRepo(url)).toBeUndefined()
  })

  test("reads a local path ending in github.com/<owner>/<name>, as a mirror of that repository", () => {
    expect(githubRepo("/srv/mirrors/github.com/acme/web.git")).toBe("acme/web")
  })
})

describe("reviewBranchName", () => {
  test("keeps the head branch for a PR from the same repo", () => {
    expect(reviewBranchName("feature/login")).toBe("feature/login")
  })

  test("prefixes a fork's branch with the fork's owner", () => {
    expect(reviewBranchName("main", "octo")).toBe("octo/main")
  })

  test("treats an empty owner as no fork", () => {
    expect(reviewBranchName("fix", "")).toBe("fix")
  })
})
