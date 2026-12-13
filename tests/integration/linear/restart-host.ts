// Run by restart.test.ts in a fresh process, since the plugin reads its stored Linear state only once per process.
// Usage: bun restart-host.ts <stored state as JSON | "unreadable"> [wait for the save]
import { memoryStorage } from "../../support/plugin-host"
import { linearSprint } from "../../support/seams"
import { linearHost, settled, sprintLinear } from "./helpers"

const [stored, waitForSave] = process.argv.slice(2)
const storage = memoryStorage(stored === "unreadable" ? {} : { "linear.sprint": JSON.parse(stored) })
if (stored === "unreadable") storage.get = async () => Promise.reject(new Error("Storage is locked"))
const { ctx } = linearHost({ linear: sprintLinear(), storage })

const first = await linearSprint(ctx)
const final = await settled(ctx)
// Writes are batched and land two seconds after the change.
if (waitForSave) await Bun.sleep(2_200)
console.log(JSON.stringify({ first, final, saved: storage.entries.get("linear.sprint") ?? null }))
process.exit(0)
