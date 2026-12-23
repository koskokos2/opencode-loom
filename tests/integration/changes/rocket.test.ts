import { describe, expect, test } from "bun:test"
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { branchCommits, commitChanges, commitPromptContext, shippingSnapshot, shipSnapshot } from "../../support/seams"
import { createRemotePair, git, openRepo, tempDir, type Repo } from "../../support/git-fixture"
import { installHook, statusLines } from "./helpers"

const ship = async (repo: Repo, message = "Ship") =>
  shipSnapshot(repo.dir, message, (await shippingSnapshot(repo.dir))!.token)
const staged = () => {
  const pair = createRemotePair()
  pair.local.write("README.md", "shipped\n").git("add", "README.md")
  return { ...pair, before: pair.local.head() }
}
const unlocked = (repo: Repo) => expect(existsSync(repo.path(".git/index.lock"))).toBe(false)

describe("a rocket commit runs like any other", () => {
  test("hooks see the branch, conditional config and worktree config", async () => {
    const { local, remote } = staged()
    writeFileSync(local.path(".git/work.config"), "[user]\n\temail = work@example.invalid\n")
    local.git("config", "includeIf.gitdir:checkout/.git.path", "work.config")
    local.git("config", "extensions.worktreeConfig", "true")
    local.git("config", "--worktree", "user.signingKey", "worktree-key")
    const log = local.path(".git/seen")
    installHook(
      local,
      "pre-commit",
      `echo "$(git branch --show-current) $(git config user.email) $(git config user.signingKey)" >"${log}"`,
    )
    expect(await ship(local)).toEqual({ ok: true, committed: true, pushed: true, output: "" })
    expect(readFileSync(log, "utf8")).toBe("main work@example.invalid worktree-key\n")
    expect(git(remote, "rev-parse", "main")).toBe(local.head())
  })

  test("a hook that guards the branch refuses it", async () => {
    const { local, before } = staged()
    installHook(
      local,
      "pre-commit",
      '[ "$(git branch --show-current)" != main ] || { echo "not on main" >&2; exit 1; }',
    )
    expect(await ship(local)).toEqual({ ok: false, committed: false, pushed: false, output: "not on main" })
    expect(local.head()).toBe(before)
    expect(statusLines(local.dir)).toEqual(["M  README.md"])
    unlocked(local)
  })

  test("hooks keep the user's locale while git's own messages stay in English", async () => {
    const { local } = staged()
    const log = local.path(".git/seen")
    installHook(local, "pre-commit", `echo "[$LC_ALL][$LC_CTYPE][$LANG] $LC_MESSAGES $LANGUAGE" >"${log}"`)
    const { LC_ALL = "", LC_CTYPE = "", LANG = "" } = process.env
    await ship(local, "Übergröße ✓")
    expect(readFileSync(log, "utf8")).toBe(`[${LC_ALL}][${LC_CTYPE}][${LANG}] C en\n`)
    expect(local.git("log", "-1", "--format=%s")).toBe("Übergröße ✓")
  })

  test("signature output in git log doesn't reach the commit list, the draft or the rocket", async () => {
    const { local } = staged()
    const gpg = join(tempDir("gpg"), "gpg")
    writeFileSync(
      gpg,
      `#!/bin/sh
case "$*" in *--verify*) echo "gpg: signature line" >&2; exit 0;; esac
cat >/dev/null
echo "[GNUPG:] SIG_CREATED D" >&2
printf -- '-----BEGIN PGP SIGNATURE-----\\n\\nx\\n-----END PGP SIGNATURE-----\\n'
`,
    )
    chmodSync(gpg, 0o755)
    for (const [key, value] of [
      ["gpg.program", gpg],
      ["commit.gpgSign", "true"],
      ["log.showSignature", "true"],
    ])
      local.git("config", key, value)
    local.git("push", "-q", "origin", "main:review/topic")
    local.git("switch", "-q", "-c", "topic", "--track", "origin/review/topic")
    local.git("config", "push.default", "upstream")
    expect(await ship(local, "Signed")).toMatchObject({ ok: true, pushed: true })
    expect(local.git("log", "-1", "--format=%s")).toContain("gpg: signature line")
    local.git("push", "-q", "origin", "HEAD~1:main", "--force")
    expect((await branchCommits(local.dir)).commits.map((commit) => [commit.sha, commit.subject])).toEqual([
      [local.head(), "Signed"],
    ])
    local.write("README.md", "again\n").git("add", "README.md")
    expect((await commitPromptContext(local.dir))?.recent).toBe("Signed\nInitial")
  })
})

describe("a rocket pushes only what was approved", () => {
  test("a hook that rewrites files leaves a local commit and says what changed", async () => {
    const { local, remote, before } = staged()
    installHook(local, "pre-commit", "echo formatted >README.md\necho late >late.txt\ngit add -A")
    const result = await ship(local)
    expect(result).toEqual({
      ok: false,
      committed: true,
      pushed: false,
      output:
        "error: Committed but not pushed: a hook or another program changed README.md, late.txt during the commit. Review the commit, then push it.",
    })
    expect(git(remote, "rev-parse", "main")).toBe(before)
    expect(local.git("rev-parse", "HEAD^")).toBe(before)
    expect(statusLines(local.dir)).toEqual([])
    unlocked(local)
  })

  test("a file staged while a hook runs isn't pushed", async () => {
    const { local, remote, before } = staged()
    installHook(local, "pre-commit", "touch .git/started\nwhile [ ! -e .git/go ]; do sleep 0.05; done")
    const shipping = ship(local)
    while (!existsSync(local.path(".git/started"))) await Bun.sleep(10)
    local.write("other.txt", "mine\n").git("add", "other.txt")
    writeFileSync(local.path(".git/go"), "")
    const result = await shipping
    expect(result).toMatchObject({ ok: false, committed: true, pushed: false })
    expect(result.output).toContain("changed other.txt during the commit")
    expect(git(remote, "rev-parse", "main")).toBe(before)
    expect(local.read("other.txt")).toBe("mine\n")
  })

  test("edits that aren't staged stay out of the commit and in the folder", async () => {
    const { local, remote } = staged()
    local.write("README.md", "newer\n").write("new.txt", "n\n")
    expect((await ship(local)).pushed).toBe(true)
    expect(git(remote, "show", "main:README.md")).toBe("shipped")
    expect(statusLines(local.dir)).toEqual([" M README.md", "?? new.txt"])
    expect(local.read("README.md")).toBe("newer\n")
  })

  test.each([
    ["adds a commit of its own", "git commit -q --no-verify --allow-empty -m Extra"],
    ["switches branch", "git switch -q -c other"],
    ["changes the push destination", "git config branch.main.merge refs/heads/elsewhere"],
  ])("a hook that %s stops the push", async (_label, script) => {
    const { local, remote, before } = staged()
    installHook(local, "post-commit", `[ -e .git/ran ] && exit 0\ntouch .git/ran\n${script}`)
    const result = await ship(local)
    expect(result).toMatchObject({ ok: false, committed: true, pushed: false })
    expect(result.output).toContain("the branch or its push destination changed during the commit")
    expect(git(remote, "rev-parse", "main")).toBe(before)
    expect(git(remote, "branch", "--list", "elsewhere")).toBe("")
  })

  test("works from a linked worktree and matches a plain commit's identity", async () => {
    const { local, remote } = createRemotePair()
    const folder = join(tempDir("linked"), "topic")
    local.git("worktree", "add", "-q", "-b", "topic", folder)
    const linked = openRepo(folder)
    linked.git("push", "-q", "-u", "origin", "topic")
    linked.write("README.md", "one\n").git("add", "README.md")
    expect((await ship(linked)).pushed).toBe(true)
    linked.write("README.md", "two\n").git("add", "README.md")
    expect((await commitChanges(folder, "Plain")).committed).toBe(true)
    expect(linked.git("log", "-2", "--format=%an %ae %cn").split("\n")).toHaveLength(2)
    expect(git(remote, "rev-parse", "topic")).toBe(linked.git("rev-parse", "HEAD^"))
  })
})
