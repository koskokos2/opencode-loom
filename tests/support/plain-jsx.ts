import { plugin } from "bun"

/** An element as the panel's JSX describes it, without mounting anything. */
export type Node = { type: unknown; props: Record<string, unknown>; children: unknown[] }

// Bun can't compile Solid's JSX, so these modules get plain objects for it. Import them after this one, with `import()`.
plugin({
  name: "plain-jsx",
  setup(build) {
    build.onLoad(
      {
        filter:
          /src\/(?:pr-panel\/view\/(?:merge|pr-state|request-changes)|gui\/(?:scrolling-text|prs\/pr-links|review\/review-flow|dialog\/(?:pr|review)-step))\.tsx$/,
      },
      async ({ path }) => {
        const compiled = new Bun.Transpiler({
          loader: "tsx",
          tsconfig: { compilerOptions: { jsx: "react", jsxFactory: "plainNode", jsxFragmentFactory: "null" } },
        }).transformSync(await Bun.file(path).text())
        const factory = "const plainNode = (type, props, ...children) => ({ type, props: props ?? {}, children });\n"
        return { contents: factory + compiled, loader: "js" }
      },
    )
  },
})

const isNode = (value: unknown): value is Node => !!value && typeof value === "object" && "props" in value

/** The first element that matches, in document order; a dialog's footer comes after its body. */
export function findNode(value: unknown, match: (node: Node) => boolean): Node | undefined {
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findNode(item, match)
      if (found) return found
    }
    return undefined
  }
  if (!isNode(value)) return undefined
  return match(value) ? value : (findNode(value.children, match) ?? findNode(value.props.footer, match))
}
