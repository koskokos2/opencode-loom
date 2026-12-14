import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"

const paths = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 })
for (const path of paths.split("\0").filter(Boolean)) {
  const data = readFileSync(path)
  if (data.includes(0)) continue
  const marker = /^(?:<{7}|>{7}|\|{7})(?: .*)?$|^={7}$/m.exec(data.toString("utf8"))
  if (marker) {
    console.error(`${path}:${marker.input.slice(0, marker.index).split("\n").length}: unresolved merge marker`)
    process.exitCode = 1
  }
}
