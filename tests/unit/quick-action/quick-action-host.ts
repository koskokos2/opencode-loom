// Run by quick-action.test.ts in a process whose HOME is a temporary path, so the Quick Action's bundle path points
// there instead of at the user's ~/Library. Refuses to run anything unless the home directory really is that path.
// Usage: HOME=<temp path> bun quick-action-host.ts status | install
import { statSync } from "node:fs"
import { homedir } from "node:os"
import { installQuickAction, quickActionStatus } from "../../support/seams"

const home = process.env.LOOM_TEST_HOME
if (!home || homedir() !== home) {
  console.error(`refusing to run: home directory is ${homedir()}, expected ${home}`)
  process.exit(2)
}
const action = process.argv[2]
if (action === "status") console.log(JSON.stringify(await quickActionStatus()))
else if (action === "install") {
  // Only a home that's a plain file is allowed here: installing then fails before macOS's Services menu is rebuilt.
  if (!statSync(home).isFile()) {
    console.error("refusing to install into a real directory")
    process.exit(2)
  }
  console.log(JSON.stringify(await installQuickAction()))
} else process.exit(2)
