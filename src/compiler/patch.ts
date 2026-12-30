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

// The same indices change in both directions. Store one triangle, omit
// the diagonal and share identical lists across all observed state pairs.
function differences(rows: Scalar[][], costs: number[]) {
  const shared = new Map<string, number>()
  const patches: number[][] = []
  const pairs: number[] = []
  let skipped = 0
  for (const [hi, before] of rows.entries()) {
    for (let lo = 0; lo < hi; lo++) {
      const after = rows[lo]!
      const indices: number[] = []
      for (const [index, value] of before.entries()) {
        if (Object.is(value, after[index])) skipped += 2 * costs[index]!
        else indices.push(index)
      }
      const key = indices.join(",")
      let id = shared.get(key)
      if (id === undefined) {
        id = patches.length
        shared.set(key, id)
        patches.push(indices)
      }
      pairs.push(id)
    }
  }
  if (!skipped) return { code: "", skipped }
  if (patches.length === 1)
    return { code: `,diff:(p=>()=>p)(${JSON.stringify(patches[0])})`, skipped }
  const lists = JSON.stringify(patches)
  if (patches.length === pairs.length) return { code: `,diff:(p=>i=>p[i])(${lists})`, skipped }
  let code = `,diff:((p,t)=>i=>p[t[i]])(${lists},[${pairs.join(",")}])`
  // Printable one-byte IDs. Count the decoder and any JSON escapes too.
  if (patches.length <= 62) {
    const ids = String.fromCharCode(...pairs.map((id) => id + 65))
    const packed = `,diff:((p,t)=>i=>p[t.charCodeAt(i)-65])(${lists},${JSON.stringify(ids)})`
    if (packed.length < code.length) code = packed
  }
  return { code, skipped }
}

// Compare emitted code against the expression work saved over a short run.
// Equal weight per observed row pair includes batches and same-state visits.
// These are source-size estimates, not predictions of a minifier or workload.
const updates = 16
const patchBytes = 384 // Approximate minified production patch() body, once per module.
const observer = 12 // A separate derive/read call per extra subscription.

function index(plan: Plan, inputs: Expression[]) {
  const { states, actions } = plan
  if (!states.size || states.size * inputs.length > 4096) return
  const rows: Scalar[][] = []
  const groups = new Map<string, number>()
  // A borrowed session or optional action can disagree with the inferred
  // availability. Check each snapshot before trusting its row.
  const guards = [...actions]
  const availability = guards
    .map((name, i) => `(!!v.send[${JSON.stringify(name)}]<<${i})`)
    .join("|")
  const mask = availability ? "const m=" + availability + ";" : ""
  const cases: string[] = []
  for (const [state, available] of states) {
    const values = inputs.map((input) => input.evaluate(state, available))
    const key = JSON.stringify(values)
    let id = groups.get(key)
    if (id === undefined) {
      id = rows.length
      if (id === 32) return
      groups.set(key, id)
      rows.push(values)
    }
    const expected = guards.reduce(
      (bits, name, i) => (available.has(name) ? bits | (1 << i) : bits),
      0,
    )
    cases.push(
      `case ${JSON.stringify(state)}:return ${mask ? "m===" + expected + "?" + id + ":-1" : id};`,
    )
  }
  const lookup = `,index:v=>{${mask}switch(v.state){${cases.join("")}}return -1}`
  const costs = inputs.map((input) => input.code.length)
  const total = costs.reduce((sum, cost) => sum + cost, 0)
  const diff = differences(rows, costs)
  const same = (updates * total) / rows.length
  const across = (updates * diff.skipped) / (rows.length * rows.length)
  const code = lookup + (across > diff.code.length ? diff.code : "")
  const saving = same + Math.max(0, across - diff.code.length) - lookup.length
  return { code, saving }
}

function choose(plan: Plan, shared: boolean) {
  const inputs = [...plan.selectors.values()]
  if (inputs.length === 1) return
  const selectors = inputs.map((input) => "v=>" + input.code)
  const ordered = `select:[${selectors.join(",")}]`
  const table = index(plan, inputs)
  const indexed = table && table.saving > 0 ? table : undefined
  // Compare the same expression bodies on both paths. Single-letter names
  // estimate local identifiers after minification.
  const direct = selectors.map((expr) => `d(()=>(${expr})(v()))`).join(",")
  const separate = direct.length + updates * observer * (inputs.length - 1)
  const grouped = ordered.length + (shared ? 0 : patchBytes) - (indexed?.saving ?? 0)
  if (separate <= grouped) return
  return `{${ordered}${indexed?.code ?? ""}}`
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
    const code = choose(plan, definitions.length > 0)
    if (!code) {
      const direct = [...plan.selectors.values()].map(
        (input) => `${helper("derive")}(()=>(v=>${input.code})(${plan.view}()))`,
      )
      edits.set(node, `${print(node)},${plan.name}=[${direct.join(",")}]`)
      return
    }
    const name = fresh("plan")
    definitions.push(`const ${name}=${code};`)
    edits.set(node, `${print(node)},${plan.name}=${helper("patch")}(${plan.view},${name})`)
  }

  return { declare, select, finish, definitions }
}
