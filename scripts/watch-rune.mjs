import { watch } from "node:fs"

// Register before the first build. Coalesce saves while a build is running;
// never let two generators write the same Rune module concurrently.
let building = false
let pending = false
let timer
function schedule() {
  clearTimeout(timer)
  timer = setTimeout(() => void build(), 120)
}

async function build() {
  if (building) {
    pending = true
    return
  }
  building = true
  const status = await Bun.spawn(["bun", "run", "build:rune"], { stdout: "inherit", stderr: "inherit" }).exited
  console.log(status === 0 ? "Rune assets ready. Watching for changes." : "Build failed. Waiting for edits.")
  building = false
  if (pending) {
    pending = false
    schedule()
  }
}

watch("src", { recursive: true }, schedule)
watch("scripts", (_, name) => {
  if (!name || name.startsWith("build-")) schedule()
})
watch(".", (_, name) => {
  if (!name || ["CHANGELOG.md", "package.json", "tsconfig.json"].includes(name)) schedule()
})
await build()
