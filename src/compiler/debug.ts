import type { ESTree as t } from "vite"

import type { bindings } from "./bindings.js"
import { positions } from "./map.js"
import { callable, children } from "./syntax.js"

// Build location literals only for the development transform. Line and
// column are one-based offsets into the original TSX, before any edits.
export function debug(
  code: string,
  context: {
    file: string
    name: string
    factories: ReadonlySet<number>
    graph?: ReturnType<typeof bindings> | undefined
  },
) {
  const locate = positions(code)
  const owners = new Map<t.Node, string>()
  function collect(node: t.Node, outer: { name: string; parent?: t.Node }) {
    let name = outer.name
    if (callable(node)) {
      const parent = outer.parent
      const id =
        node.id ??
        (parent?.type === "VariableDeclarator"
          ? parent.id
          : parent?.type === "Property"
            ? parent.key
            : undefined)
      if (id?.type === "Identifier") name = id.name
    }
    owners.set(node, name)
    for (const child of children(node)) collect(child, { name, parent: node })
  }
  function site(node: t.Node, kind?: string) {
    const { line, column } = locate(node.start)
    const expression = code.slice(node.start, node.end)
    const position = context.graph?.positions.get(node.start)
    const sources = position?.inputs.map(({ source, path, via, states }) => ({
      ...locate(source),
      path,
      via: via.map(locate),
      states,
    }))
    return JSON.stringify({
      file: context.file,
      line,
      column,
      expression,
      component: owners.get(node),
      sources,
      kind,
    })
  }
  return {
    site,
    collect: (root: t.Program) => collect(root, { name: "module" }),
    factory: (node: t.CallExpression) => context.factories.has(node.start),
    supply: (node: t.CallExpression, value: string) =>
      `${context.name}.supply(${value},${site(node)})`,
    resource: (node: t.CallExpression, args: { kind: string; value: string }) =>
      `${context.name}.resource(${args.value},${site(node, args.kind)})`,
    binding: (node: t.Node, value: string) => `${context.name}.binding(${value},${site(node)})`,
    header: `\nimport * as ${context.name} from "@understudy-build/fsm/dom/jsx-dev-runtime";`,
  }
}
