const plugin = require("@opencode/plugin")
const { createData } = require("./data")
const { createTree } = require("./tree")
const { installLayout } = require("./layout")

module.exports = plugin.defineWindow((ctx) => {
  const data = createData(ctx)
  const tree = createTree(ctx, data)
  installLayout(ctx, tree, data)
})
