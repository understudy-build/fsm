import type { ESTree as t } from "vite"

import type { States } from "./states.js"
import type { syntax } from "./syntax.js"

type Scalar = boolean | number | string | null
type Expression = {
  code: string
  evaluate: (state: string, actions: Set<string>) => Scalar
}
type Plan = {
  states: States
  name: string
  view: string
  actions: Set<string>
  selectors: Map<string, Expression & { index: number }>
}
type Path = { plan: Plan; fields: string[] }

function child(base: Path | undefined, field: string) {
  return base && { plan: base.plan, fields: [...base.fields, field] }
}

// Pick a patch by the *observed* pair of states. A batch or an automatic
// transition can connect any two snapshots, even without a direct edge.
function delta(rows: Scalar[][]) {
  const full = rows[0]!.map((_, i) => i)
  const shared = new Map<string, number>()
  const patches: number[][] = []
  function add(indices: number[]) {
    const key = indices.join(",")
    let index = shared.get(key)
    if (index === undefined) {
      index = patches.length
      patches.push(indices)
      shared.set(key, index)
    }
    return index
  }

  // Generating a square table for hundreds of independent states would
  // cost more than rechecking every control when the state changes.
  if (rows.length > 32) return ""
  const table = rows.map((before) =>
    rows.map((after) => add(full.filter((i) => !Object.is(before[i], after[i])))),
  )
  // Self-transitions need no state-only work. Many small views have the
  // same patch between every pair of distinct rows.
  if (patches.length <= 2) return ",diff:()=>" + JSON.stringify(patches[1] ?? [])
  return `,diff:((p,t)=>(a,b)=>p[t[a][b]])(${JSON.stringify(patches)},${JSON.stringify(table)})`
}

function emit({ selectors, states, actions }: Plan) {
  const inputs = [...selectors.values()]
  const rows: Scalar[][] = []
  const groups = new Map<string, number>()
  // A borrowed session or optional action can disagree with the inferred
  // availability. Check each snapshot before trusting its row. One shared
  // mask avoids repeating every action in every case of a large switch.
  const guards = [...actions]
  const availability = guards
    .map((name, i) => `(!!v.send[${JSON.stringify(name)}]<<${i})`)
    .join("|")
  const mask = availability ? "const m=" + availability + ";" : ""
  const cases: string[] = []
  for (const [state, available] of states) {
    const values = inputs.map((input) => input.evaluate(state, available))
    const key = JSON.stringify(values)
    let index = groups.get(key)
    if (index === undefined) {
      index = rows.length
      groups.set(key, index)
      rows.push(values)
    }
    const expected = guards.reduce(
      (bits, name, i) => (available.has(name) ? bits | (1 << i) : bits),
      0,
    )
    cases.push(
      `case ${JSON.stringify(state)}:return ${mask ? "m===" + expected + "?" + index + ":-1" : index};`,
    )
  }
  const projections = inputs.map((input) => "v=>" + input.code)
  return `{index:v=>{${mask}switch(v.state){${cases.join("")}}return -1},select:[${projections.join(",")}]${delta(rows)}}`
}

type Context = Pick<ReturnType<typeof syntax>, "binding" | "fresh" | "edits" | "print"> & {
  states: ReadonlyMap<number, States>
  helper: (name: string) => string
}

// Evaluate only literal decisions over one finite state or the presence of
// an action. Data, calls, visits, methods and mixed origins keep their own
// live readers. In particular a listener always follows the latest action.
export function patches({ states, binding, fresh, edits, helper, print }: Context) {
  const plans = new Map<t.VariableDeclarator, Plan>()
  const paths = new Map<t.Node, Path>()
  const definitions: string[] = []

  function resolve(node: t.Node): Path | undefined {
    if (node.type === "Identifier") return paths.get(binding(node) ?? node)
    if (node.type === "MemberExpression" && !node.computed && !node.optional)
      return child(resolve(node.object), node.property.name)
    return undefined
  }

  function declare(node: t.VariableDeclarator, view: string) {
    if (!node.init) return
    const cases = states.get(node.init.start)
    let path: Path | undefined
    if (cases) {
      const plan: Plan = {
        states: cases,
        name: fresh("slots"),
        view,
        actions: new Set(),
        selectors: new Map(),
      }
      plans.set(node, plan)
      path = { plan, fields: [] }
    } else path = resolve(node.init)
    if (!path) return
    if (node.id.type === "Identifier") paths.set(node.id, path)
    else if (node.id.type === "ObjectPattern") {
      for (const entry of node.id.properties) {
        if (entry.type === "Property" && !entry.computed && entry.key.type === "Identifier")
          paths.set(entry.value, child(path, entry.key.name)!)
      }
    }
  }

  function select(expr: t.Node, condition = false) {
    let source: Plan | undefined
    const actions = new Set<string>()
    function parse(node: t.Node, test: boolean): Expression | undefined {
      const path = resolve(node)
      if (path) {
        if (source && source !== path.plan) return
        source = path.plan
        const [field, key] = path.fields
        if (field === "state" && path.fields.length === 1)
          return { code: "v.state", evaluate: (state) => state }
        if (test && field === "send" && key !== undefined && path.fields.length === 2) {
          actions.add(key)
          return {
            code: `v.send[${JSON.stringify(key)}]`,
            evaluate: (_, methods) => methods.has(key),
          }
        }
        return
      }
      if (node.type === "Literal") {
        const value = node.value
        if (
          value === null ||
          typeof value === "boolean" ||
          typeof value === "string" ||
          (typeof value === "number" && Number.isFinite(value))
        ) {
          return { code: JSON.stringify(value), evaluate: () => value }
        }
      }
      if (node.type === "UnaryExpression" && node.operator === "!") {
        const operand = parse(node.argument, true)
        if (operand)
          return {
            code: "!" + operand.code,
            evaluate: (state, actions) => !operand.evaluate(state, actions),
          }
      }
      if (
        node.type === "BinaryExpression" &&
        (node.operator === "===" || node.operator === "!==")
      ) {
        const left = parse(node.left, false)
        const right = parse(node.right, false)
        if (left && right)
          return {
            code: `(${left.code}${node.operator}${right.code})`,
            evaluate(state, actions) {
              const same = left.evaluate(state, actions) === right.evaluate(state, actions)
              return node.operator === "===" ? same : !same
            },
          }
      }
      if (node.type === "ConditionalExpression") {
        const check = parse(node.test, true)
        const yes = parse(node.consequent, test)
        const no = parse(node.alternate, test)
        if (check && yes && no)
          return {
            code: `(${check.code}?${yes.code}:${no.code})`,
            evaluate: (state, actions) =>
              (check.evaluate(state, actions) ? yes : no).evaluate(state, actions),
          }
      }
      return
    }
    const value = parse(expr, condition)
    if (!source || !value) return
    const input: Expression = condition
      ? { code: "!!" + value.code, evaluate: (state, actions) => !!value.evaluate(state, actions) }
      : value
    // Additional guards beyond one 32-bit mask use ordinary live selectors.
    if (new Set([...source.actions, ...actions]).size > 32) return
    for (const action of actions) source.actions.add(action)
    const selectors = source.selectors
    const index = selectors.get(input.code)?.index ?? selectors.size
    if (index === selectors.size) selectors.set(input.code, { ...input, index })
    return { get: `${source.name}[${index}]`, live: true }
  }

  function finish(node: t.VariableDeclarator) {
    const plan = plans.get(node)
    if (!plan?.selectors.size || !node.init) return
    // A single decision has no other bindings to skip. Use a direct reader
    // so the bundler can eliminate the patch runtime from small screens.
    if (plan.selectors.size === 1) {
      const [input] = plan.selectors.values()
      const read = `()=>(v=>${input!.code})(${plan.view}())`
      edits.set(node, `${print(node)},${plan.name}=[${helper("derive")}(${read})]`)
      return
    }
    const name = fresh("plan")
    definitions.push(`const ${name}=${emit(plan)};`)
    edits.set(node, `${print(node)},${plan.name}=${helper("patch")}(${plan.view},${name})`)
  }

  return { declare, select, finish, definitions }
}
