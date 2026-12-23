import { mock } from "bun:test"

const nodes =
  "row col box frame text rich button iconButton icon field loader virtualList switch select image tooltip checkbox markdown keybind code embed"

// Desktop provides this module at runtime. Window modules keep the first copy they load, so every test file has to
// share one: with a stand-in each, results would depend on the order the files run in.
void mock.module("@opencode/ui", () =>
  Object.fromEntries(nodes.split(" ").map((type) => [type, (...args: unknown[]) => ({ type, args })])),
)
