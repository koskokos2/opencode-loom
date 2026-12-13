// Checks that the test suite still matches the one at <ref>: tests may be added, but none may be changed or removed,
// except tests/support/seams.ts, which maps tests to wherever the source now lives. Run it on a refactoring branch,
// with the full suite, to show the refactor passes the same tests as <ref>.
// Usage: bun scripts/check-tests-unchanged.ts <ref>
import { execFileSync } from "node:child_process"

const ref = process.argv[2]
if (!ref) {
  console.error("Usage: bun scripts/check-tests-unchanged.ts <ref>")
  process.exit(2)
}
const output = execFileSync(
  "git",
  ["diff", "--name-status", "--no-renames", ref, "--", "tests", ":(exclude)tests/support/seams.ts"],
  { encoding: "utf8" },
)
const changed = output
  .split("\n")
  .filter(Boolean)
  .filter((line) => !line.startsWith("A\t"))
if (changed.length > 0) {
  console.error(`Tests changed or removed since ${ref}:\n${changed.join("\n")}`)
  process.exit(1)
}
console.log(`No test changed or removed since ${ref}.`)
