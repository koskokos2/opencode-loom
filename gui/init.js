const plugin = require("@opencode/plugin")
const { createData } = require("./data")
const { createTree } = require("./tree")
const { installLayout } = require("./layout")
const { installPrs } = require("./prs")
const { installPicker } = require("./picker")

module.exports = plugin.defineWindow((ctx) => {
  const data = createData(ctx)
  const tree = createTree(ctx, data)
  const prs = installPrs(ctx, data)
  const open = installPicker(ctx, data, tree, prs)
  installLayout(ctx, tree, data, prs.openPanel, open)
})
