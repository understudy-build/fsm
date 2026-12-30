import type { ESTree as t } from "vite"

import { access, aggregate } from "./aggregate.js"
import type { bindings } from "./bindings.js"
import { debug } from "./debug.js"
import { edit } from "./edit.js"
import { routes } from "./flow.js"
import { patches } from "./patch.js"
import { refs, type Read } from "./refs.js"
import type { States } from "./states.js"
import { callable, children, syntax, type Fn } from "./syntax.js"

const core = "@understudy-build/fsm"
const dom = "@understudy-build/fsm/dom"
const query = "@understudy-build/fsm/query"
type Options = {
  file: string
  factories?: ReadonlySet<number>
  mappers?: ReadonlySet<number>
  graph?: ReturnType<typeof bindings>
  resources?: ReadonlyMap<number, string>
  states?: ReadonlyMap<number, States>
  optimize?: boolean
}
type Projection = Map<string, string>
type List = { item: string; fields: Projection }

function markup(node: t.Node) {
  return node.type === "JSXElement" || node.type === "JSXFragment"
}

function hasMarkup(node: t.Node): boolean {
  return markup(node) || children(node).some(hasMarkup)
}

// A plain subtree has no hooks, property writes, custom elements or user
// expressions. Let the JSX transform handle whitespace and entity decoding.
function inert(node: t.JSXElement): boolean {
  const { name, attributes } = node.openingElement
  return (
    name.type === "JSXIdentifier" &&
    /^(article|aside|b|br|div|em|footer|h[1-6]|header|i|li|main|nav|ol|p|section|small|span|strong|ul)$/.test(
      name.name,
    ) &&
    attributes.every(
      (attr) =>
        attr.type === "JSXAttribute" &&
        attr.name.type === "JSXIdentifier" &&
        /^(role|class|(?:aria|data)-[a-z0-9-]+)$/.test(attr.name.name) &&
        attr.value?.type === "Literal",
    ) &&
    node.children.every(
      (child) => child.type === "JSXText" || (child.type === "JSXElement" && inert(child)),
    )
  )
}

function method(
  node: t.Node,
  name: string,
): node is t.CallExpression & { callee: t.StaticMemberExpression } {
  return (
    node.type === "CallExpression" &&
    node.callee.type === "MemberExpression" &&
    !node.callee.computed &&
    node.callee.property.name === name
  )
}

function withFields(call: string, fields: Projection) {
  return fields.size
    ? `((${[...fields.values()].join(",")})=>${call})(${[...fields.keys()].join(",")})`
    : call
}

/** Lower bindings on the original TSX. Vite strips the types and emits the
 * automatic JSX calls after this pass. Application code never runs here. */
export function lower(code: string, options: Options) {
  return compile(code, options).code
}

export function compile(
  code: string,
  { file, resources, states, optimize = true, factories, mappers, graph }: Options,
) {
  const { program, binding, edits, fail, fresh, print, text, mark, finish, references } = syntax(
    code,
    file,
  )
  const dev = factories && debug(code, { file, name: fresh("dev"), factories, graph })
  dev?.collect(program)
  function inspect(node: t.Node, get: string) {
    return dev ? dev.binding(node, get) : get
  }
  const templates = new Map<string, string>()
  const helpers = new Map<string, string>()
  const imports = new Map<t.Node, { module: string; name?: string }>()
  const reads = new Map<t.Node, Read>()
  const views = new Set<string>()
  const data = new Map<number, { name: string; end: number; index: string }>()
  const props = new Map<t.Node, { input: string; field: (name?: string) => Read }>()
  const setup = new Set<t.Node>()
  const projections = new Map<t.Node, Read>()
  const stable = refs({ read, fail, text })
  const plans =
    optimize && states?.size ? patches({ states, binding, edits, print, fresh, helper }) : undefined

  for (const statement of program.body) {
    if (statement.type !== "ImportDeclaration" || statement.importKind === "type") continue
    const module = statement.source.value
    if (module !== dom && module !== query && module !== core) continue
    for (const spec of statement.specifiers) {
      if (spec.type === "ImportNamespaceSpecifier") imports.set(spec.local, { module })
      if (
        spec.type === "ImportSpecifier" &&
        spec.imported.type === "Identifier" &&
        spec.importKind !== "type"
      )
        imports.set(spec.local, { module, name: spec.imported.name })
    }
  }

  function helper(name: string) {
    let id = helpers.get(name)
    if (!id) helpers.set(name, (id = fresh(name)))
    return id
  }

  function imported(call: t.CallExpression) {
    const callee = call.callee
    const id = callee.type === "MemberExpression" && !callee.computed ? callee.object : callee
    if (id.type !== "Identifier") return
    const entry = imports.get(binding(id) ?? id)
    if (!entry) return
    const member = callee.type === "MemberExpression" && !callee.computed
    if (member === !!entry.name) return
    const name = member ? callee.property.name : entry.name
    return { module: entry.module, name }
  }

  function resource(call: t.CallExpression) {
    const known = resources?.get(call.start)
    if (known) return known
    const entry = imported(call)
    if (!entry || entry.module === core) return
    const { name } = entry
    if (entry.module === query) return name === "query" ? name : undefined
    if (name && ["machine", "actor", "source", "deferred", "onDispose"].includes(name)) return name
    return undefined
  }

  function register(
    pattern: t.Node,
    { read, context }: { read: (name?: string) => Read; context: string },
  ) {
    if (pattern.type === "Identifier") {
      reads.set(pattern, read())
      return
    }
    if (pattern.type !== "ObjectPattern")
      return fail(pattern, "Use an identifier or destructure its fields")
    for (const field of pattern.properties) {
      if (
        field.type !== "Property" ||
        field.computed ||
        field.key.type !== "Identifier" ||
        field.value.type !== "Identifier"
      )
        return fail(field, "Use simple " + context + " or bind the whole object")
      reads.set(field.value, read(field.key.name))
    }
  }

  function bind(pattern: t.Node, reader: string) {
    register(pattern, {
      read: (field) => (field ? { reader, field } : { reader }),
      context: "view fields",
    })
  }

  function read(node: t.Node): Read | undefined {
    if (projections.has(node)) return projections.get(node)
    if (node.type === "MemberExpression" && !node.computed && node.object.type === "Identifier") {
      return props.get(binding(node.object) ?? node.object)?.field(node.property.name)
    }
    if (node.type !== "Identifier") return
    const id = binding(node)
    if (!id || id === node) return
    return reads.get(id) ?? props.get(id)?.field()
  }

  // Capture a callback's inputs during preparation. Looking them up on click
  // would send to a later actor visit or to a different account after an await.
  function selector(node: t.Node, mode: "value" | "fixed" | "condition" = "value") {
    const captures = new Map<string, string>()
    let live = false
    function visit(part: t.Node, capture: boolean) {
      if (markup(part)) return
      const field = !capture && data.get(part.start)
      if (field && field.end === part.end && part.type === "MemberExpression") {
        live = true
        edits.set(part, field.index + "(" + JSON.stringify(field.name) + ")")
        return
      }
      const value = read(part)
      if (value) {
        live = true
        const { reader, field } = value
        let input = reader + "()"
        if (capture) {
          input = captures.get(reader) ?? fresh("value")
          captures.set(reader, input)
        }
        edits.set(part, field ? input + "." + field : input)
        return
      }
      if (edits.has(part)) return
      if (part.type === "CallExpression" && resource(part))
        fail(part, "Bind resources to a const in component setup")
      for (const child of children(part)) visit(child, capture || callable(part))
    }
    visit(node, mode === "fixed")
    let expression = print(node, false)
    if (mode === "condition") expression = "!!(" + expression + ")"
    let prefix = ""
    for (const [reader, name] of captures) {
      const current = mode === "fixed" ? `${helper("fixed")}(${reader})` : reader + "()"
      prefix += `const ${name}=${current};`
    }
    const body = prefix ? `{${prefix}return (${expression})}` : `(${expression})`
    return { get: "()=>" + body, live, expression, body, prefix }
  }

  function component(fn: Fn, parent?: t.Node) {
    if (!fn.body) return
    let name: t.Node | null = fn.id
    if (parent?.type === "VariableDeclarator") name = parent.id
    if (parent?.type === "Property" && !parent.computed) name = parent.key
    const anonymous =
      !name &&
      (parent?.type === "ReturnStatement" ||
        parent?.type === "ExportDefaultDeclaration" ||
        parent?.type === "ArrowFunctionExpression")
    if (!anonymous && (name?.type !== "Identifier" || !/^[A-Z]/.test(name.name))) {
      if (
        fn.body.type === "BlockStatement" &&
        fn.body.body.some(
          (statement) =>
            statement.type === "VariableDeclaration" &&
            statement.declarations.some(
              (decl) => decl.init?.type === "CallExpression" && resource(decl.init),
            ),
        )
      )
        setup.add(fn.body)
      return
    }
    if (!hasMarkup(fn.body)) return
    setup.add(fn.body)
    const param = fn.params[0]
    if (!param) return
    const input = fresh("props")
    const id = name
    edits.set(param, input)
    const fields = new Map<string | undefined, Read>()
    function field(name?: string) {
      let ref = fields.get(name)
      if (!ref) {
        fields.set(name, (ref = { reader: fresh(name ?? "snapshot") }))
        if (id) stable.prop(ref.reader, { component: id, name })
      }
      return ref
    }
    if (param.type === "Identifier") props.set(param, { input, field })
    else register(param, { read: field, context: "component props" })
    return () => {
      if (!fn.body || !fields.size) return
      let prefix = ""
      for (const [name, { reader }] of fields) {
        const get = name ? `()=>${input}.${name}` : `${helper("derive")}(()=>({...${input}}))`
        prefix += `const ${reader}=${get};`
      }
      const body = print(fn.body)
      edits.set(
        fn.body,
        fn.body.type === "BlockStatement"
          ? "{" + prefix + body.slice(1)
          : `(()=>{${prefix}return (${body})})()`,
      )
    }
  }

  function declaration(node: t.VariableDeclarator, local: boolean) {
    const init = node.init
    if (!init || !local) return
    if (hasMarkup(init)) {
      if (
        method(init, "match") ||
        method(init, "map") ||
        init.type === "ConditionalExpression" ||
        init.type === "LogicalExpression"
      ) {
        render(init)
        return true
      }
      return
    }
    const kind = init.type === "CallExpression" && resource(init)
    // Copying props into a derived object here would subscribe an otherwise
    // stable setup input to every prop, including unrelated changing fields.
    const alias = init.type === "Identifier" && props.get(binding(init) ?? init)
    if (alias) {
      if (node.id.type === "Identifier") props.set(node.id, alias)
      else register(node.id, { read: alias.field, context: "component props" })
      edits.set(node.id, fresh("alias"))
      edits.set(init, alias.input)
      return true
    }
    let value: string
    const uses = stable.uses(init)
    const decision =
      init.type === "ConditionalExpression" ||
      init.type === "BinaryExpression" ||
      init.type === "UnaryExpression"
        ? plans?.select(init)
        : undefined
    if (decision) value = decision.get
    else if (kind && kind !== "onDispose" && init.type === "CallExpression") {
      const args = init.arguments.map((arg) => {
        if (arg.type === "SpreadElement") return fail(arg, "Pass resource inputs explicitly")
        if (kind !== "machine") return selector(arg).get
        const fixed = selector(arg, "fixed")
        return fixed.live ? `(${fixed.get})()` : fixed.expression
      })
      value = `${text(init.callee)}.live(${args.join(",")})`
      if (dev) value = dev.resource(init, { kind, value })
    } else {
      // Reuse a derived result while the inputs to its calls are identical.
      // Selecting a row, for example, need not refilter an unchanged array.
      const fields = project(init)
      const result = selector(init)
      if (!result.live) return
      named(init, { id: node.id, result })
      const plan = optimize
        ? aggregate(init, { selector, helper, fresh, text, fallback: result.get, site: dev?.site })
        : undefined
      value = withFields(plan ?? `${helper("derive")}(${result.get})`, fields)
    }
    const name = fresh("read")
    if (kind && kind !== "onDispose") stable.source(name)
    else stable.derive(name, { uses, callable: callable(init) })
    ready(node.id, node)
    bind(node.id, name)
    if (kind === "machine" || kind === "actor") views.add(name)
    plans?.declare(node, name)
    edits.set(node.id, name)
    edits.set(init, value)
    const members = optimize && graph?.reads.get(init.start)
    if (members) {
      const index = fresh("data")
      for (const [pos, field] of members) data.set(pos, { ...field, index })
      // Append to the declaration, outside any parentheses around the call.
      edits.set(node, `${print(node)},${index}=${helper("fields")}(()=>${name}().data)`)
    }
    return true
  }

  // A reactive declaration becomes a reader at its own position. Nothing
  // above it can use that reader, even from a callback that runs later.
  function ready(pattern: t.Node, declaration: t.Node) {
    if (pattern.type === "ObjectPattern") {
      for (const field of pattern.properties)
        if (field.type === "Property") ready(field.value, declaration)
      return
    }
    for (const use of references().uses.get(pattern) ?? [])
      if (use.start < declaration.start)
        fail(
          use,
          `Move the declaration of ${text(pattern)} above this use. It reads reactive values that are ready only from that point. If two handlers call each other, declare both in one const object`,
        )
  }

  // Give recursive callbacks their original name inside the calculation.
  function named(
    init: t.Node,
    { id, result }: { id: t.Node; result: ReturnType<typeof selector> },
  ) {
    if (id.type !== "Identifier") return
    const recursive = references()
      .uses.get(id)
      ?.some((use) => use.start >= init.start && use.end <= init.end)
    if (recursive)
      result.get = `()=>{${result.prefix}const ${id.name}=${result.expression};return ${id.name}}`
  }

  // Match a const handler: capture the current inputs, keep the function's
  // own receiver and arguments, and replace it only when an input changes.
  function handler(node: t.Function, parent: t.Node) {
    const { id } = node
    if (!id || !node.body || hasMarkup(node.body)) return false
    const uses = stable.uses(node)
    if (!uses.length) return false
    const { uses: sites, writes } = references()
    const write = writes.get(id)
    if (write)
      fail(
        write,
        `Keep ${id.name} fixed. Choose between separately named handlers where you use it`,
      )
    ready(id, node)
    if (parent.type === "SwitchCase")
      for (const use of sites.get(id) ?? [])
        if (use.end > parent.end)
          fail(use, `Declare ${id.name} before the switch to use it in more than one case`)
    const name = fresh("read")
    edits.set(node, `const ${name}=${helper("derive")}(${selector(node).get});`)
    stable.derive(name, { uses, callable: true })
    reads.set(id, { reader: name })
    return true
  }

  function disposal(call: t.CallExpression) {
    const fn = call.arguments[0]
    if (!fn) return
    const result = selector(fn, "fixed")
    if (result.live) edits.set(fn, `(${result.get})()`)
  }

  function dependency(node: t.Node, item?: string): "shared" | "item" | undefined {
    const ref = read(node)
    if (ref) return ref.reader === item ? "item" : "shared"
    if (node.type === "TSNonNullExpression" || node.type === "TSAsExpression")
      return dependency(node.expression, item)
    if (node.type !== "MemberExpression") return
    const base = dependency(node.object, item)
    if (!base || !node.computed || node.property.type === "Literal") return base
    const key = dependency(node.property, item)
    return key === "shared" ? base : key
  }

  // Hoist reads shared by every row before creating the list. Keep the final
  // property of a method call on its receiver, and leave optional chains intact.
  function project(expr: t.Node, list?: List) {
    const fields = list?.fields ?? new Map<string, string>()
    function field(init: string) {
      let reader = fields.get(init)
      if (!reader) fields.set(init, (reader = fresh("field")))
      return reader
    }
    // A row handler that only closes over actions follows the visit. A
    // quantity change needn't allocate a fresh callback for every product.
    function actions(node: t.Node) {
      const fieldAccess =
        node.type === "MemberExpression" && !node.computed && node.property.name === "send"
      const ref = read(fieldAccess ? node.object : node)
      if (ref && views.has(ref.reader) && (fieldAccess ? !ref.field : ref.field === "send")) {
        projections.set(node, { reader: field(`${helper("derive")}(()=>${ref.reader}().send)`) })
        return
      }
      for (const child of children(node)) actions(child)
    }
    function visit(node: t.Node, input: boolean) {
      if (list && optimize && callable(node)) return actions(node)
      if (node.type === "TSNonNullExpression" || node.type === "TSAsExpression")
        return visit(node.expression, input)
      if (
        node.type === "ChainExpression" &&
        node.expression.type === "MemberExpression" &&
        !node.expression.computed
      )
        return visit(node.expression.object, input)
      const hit = list && input && access(node)
      if (
        hit &&
        (optimize || hit.method === "index") &&
        dependency(hit.table, list.item) === "shared" &&
        dependency(hit.key, list.item) === "item"
      ) {
        const table = selector(hit.table).get
        const select = hit.method === "index" ? "m[k]" : `m.${hit.method}(k)`
        const index = field(
          `${helper("lookup")}(${table},{method:"${hit.method}",select:(m,k)=>${select}})`,
        )
        const key = selector(hit.key).expression
        projections.set(node, { reader: `(()=>${index}(${key}))` })
        return
      }
      if (node.type === "CallExpression") {
        if (node.callee.type === "MemberExpression") visit(node.callee.object, true)
        for (const arg of node.arguments) visit(arg, true)
        return
      }
      if (
        node.type === "LogicalExpression" ||
        node.type === "BinaryExpression" ||
        node.type === "ConditionalExpression" ||
        node.type === "TemplateLiteral"
      ) {
        for (const child of children(node)) visit(child, input)
        return
      }
      if (!input || data.get(node.start)?.end === node.end) return
      const from = dependency(node, list?.item)
      if (list && from === "item" && node.type === "MemberExpression") {
        if (dependency(node.object, list.item) === "item") visit(node.object, true)
      } else if (from === "shared" && (!read(node) || read(node)?.field)) {
        projections.set(node, { reader: field(`${helper("derive")}(${selector(node).get})`) })
      }
    }
    visit(expr, !!list)
    return fields
  }

  function keyOf(element: t.JSXElement) {
    for (const attr of element.openingElement.attributes) {
      if (attr.type !== "JSXAttribute" || attr.name.name !== "key") continue
      const expr =
        attr.value?.type === "JSXExpressionContainer" ? attr.value.expression : attr.value
      if (!expr || expr.type === "JSXEmptyExpression")
        return fail(attr, "Supply a string or number key")
      edits.set(attr, "")
      const id = fresh("key")
      const keyText = text(expr)
      // Reusing the key as a prop is a stable setup input even when the
      // surrounding selection changes. A nested callback can shadow its name.
      function replace(node: t.Node) {
        if (node === attr || callable(node)) return
        if (node.type === "JSXExpressionContainer" && text(node.expression) === keyText) {
          edits.set(node.expression, id)
          return
        }
        for (const child of children(node)) replace(child)
      }
      replace(element)
      return { id, expr }
    }
    return undefined
  }

  function keyed(call: t.CallExpression & { callee: t.StaticMemberExpression }) {
    const row = call.arguments[0]
    if (row?.type !== "ArrowFunctionExpression" || call.arguments.length !== 1)
      return fail(call, "Map one item to a keyed element or component")
    const body = row.body
    if (body.type === "JSXFragment")
      return fail(body, "Use <Fragment key={item.id}> for a keyed fragment")
    if (body.type !== "JSXElement")
      return fail(body, "Map one item to a keyed element or component")
    const param = row.params[0]
    if (param?.type !== "Identifier" || row.params.length !== 1)
      return fail(row, "Map one item to a keyed element or component")
    const key = keyOf(body)
    if (!key) return fail(row, "Add a stable key={item.id} to each row")
    if (selector(key.expr).live)
      return fail(key.expr, "Derive the key from the row, without an outer reactive value")
    const list: List = { item: fresh("item"), fields: new Map() }
    bind(param, list.item)
    stable.source(list.item)
    const get = inspect(call.callee.object, selector(call.callee.object).get)
    const keyOfItem = `(${param.name})=>(${text(key.expr)})`
    const { name, attributes } = body.openingElement
    const tag =
      name.type === "JSXIdentifier" && /^[a-z][a-z0-9]*$/.test(name.name)
        ? JSON.stringify(name.name)
        : undefined
    const attrs: [string, string][] = []
    for (const attr of attributes) {
      if (edits.has(attr)) continue
      if (
        attr.type !== "JSXAttribute" ||
        attr.name.type !== "JSXIdentifier" ||
        !/^(role|class|(?:aria|data)-[a-z0-9-]+)$/.test(attr.name.name) ||
        attr.value?.type !== "Literal" ||
        /[\r\n&]/.test(attr.value.value)
      )
        break
      attrs.push([attr.name.name, attr.value.value])
    }
    const visible = body.children.filter(
      (child) => child.type !== "JSXText" || !/^[\s]*[\r\n]\s*$/.test(child.value),
    )
    const only =
      visible.length === 1 && visible[0]?.type === "JSXExpressionContainer"
        ? visible[0].expression
        : undefined
    let leaf = only
    while (
      leaf &&
      (leaf.type === "TSNonNullExpression" ||
        leaf.type === "TSAsExpression" ||
        (leaf.type === "MemberExpression" && !leaf.computed))
    ) {
      leaf = leaf.type === "MemberExpression" ? leaf.object : leaf.expression
    }
    const direct = leaf && read(leaf)?.reader === list.item
    let render: string
    if (tag && attrs.length + 1 === attributes.length && only && (direct || edits.has(only))) {
      render = "text:" + tag
      if (attrs.length) render += ",attrs:" + JSON.stringify(attrs)
      if (!edits.has(only)) render += `,label:${param.name}=>(${text(only)})`
    } else if (
      tag &&
      attributes.length === 1 &&
      only &&
      !hasMarkup(only) &&
      uses(only, list.item)
    ) {
      project(only, list)
      const { body } = selector(only)
      render = `binding:${helper("textRow")}(${tag},(${list.item})=>${body})`
    } else {
      const item = uses(body, list.item)
      for (const child of children(body)) transform(child, { parent: body, list })
      render = item
        ? `render:(${list.item},${key.id})=>(${print(body)})`
        : `renderKey:${key.id}=>(${print(body)})`
    }
    if (dev && only && (render.startsWith("text:") || render.startsWith("binding:")))
      render += ",site:" + dev.site(only)
    const result = `${helper("keyed")}(${get},{key:${keyOfItem},${render}})`
    edits.set(call, withFields(result, list.fields))
  }

  function uses(node: t.Node, reader: string): boolean {
    if (edits.has(node)) return false
    return read(node)?.reader === reader || children(node).some((part) => uses(part, reader))
  }

  function match(call: t.CallExpression & { callee: t.StaticMemberExpression }) {
    const arms = call.arguments[0]
    if (arms?.type !== "ObjectExpression") return fail(call, "Write match arms inline")
    const uses = stable.uses(call.callee.object)
    const view = selector(call.callee.object)
    if (!view.live) return false
    const current = fresh("view")
    stable.derive(current, { uses, callable: false })
    for (const arm of arms.properties) {
      if (arm.type !== "Property" || arm.value.type !== "ArrowFunctionExpression")
        return fail(arm, "Use an arrow for each match arm")
      const param = arm.value.params[0]
      if (param) bind(param, current)
      setup.add(arm.value.body)
      transform(arm.value, { parent: arm })
    }
    edits.set(call.callee.object, current + "()")
    edits.set(
      call,
      `((${current})=>${helper("branch")}(${inspect(call.callee.object, "()=>" + current + "().state")},()=>${print(call)}))(${view.get})`,
    )
    return true
  }

  function render(expr: t.Node, list?: List) {
    if (edits.has(expr)) return
    if (markup(expr)) return transform(expr, { list })
    if (method(expr, "map") && hasMarkup(expr)) return keyed(expr)
    if (hasMarkup(expr)) {
      if (method(expr, "match")) {
        if (!match(expr)) for (const child of children(expr)) transform(child, { parent: expr })
        return
      }
      if (
        expr.type === "ConditionalExpression" ||
        (expr.type === "LogicalExpression" && expr.operator === "&&")
      ) {
        const test = expr.type === "ConditionalExpression" ? expr.test : expr.left
        if (list) project(test, list)
        const key = plans?.select(test, true) ?? selector(test, "condition")
        const yes = expr.type === "ConditionalExpression" ? expr.consequent : expr.right
        const no = expr.type === "ConditionalExpression" ? expr.alternate : undefined
        render(yes, list)
        if (no) render(no, list)
        if (key.live) {
          const show = fresh("show")
          function arm(value: t.Node) {
            return hasMarkup(value) ? print(value) : `<>{${print(value)}}</>`
          }
          edits.set(
            expr,
            `${helper("branch")}(${inspect(test, key.get)},${show}=>${show}?(${arm(yes)}):(${no ? arm(no) : "null"}))`,
          )
        }
        return
      }
      fail(expr, "Use view.match, a JSX conditional or a keyed map for changing nodes")
    }
    const fields = project(expr, list)
    const result = plans?.select(expr) ?? selector(expr)
    if (result.live) {
      const binding = `${helper("dynamic")}(${inspect(expr, result.get)})`
      edits.set(expr, list ? binding : withFields(binding, fields))
    }
  }

  // Each test controls the lifetime of the remaining statements, including
  // a fallback after an early return. A same-state update keeps the existing
  // subtree and its local actors. Values in that subtree still have readers.
  function control(statement: t.IfStatement | t.SwitchStatement) {
    const isGuard = statement.type === "IfStatement"
    const test = isGuard ? statement.test : statement.discriminant
    const choice = plans?.select(test, isGuard) ?? selector(test, isGuard ? "condition" : "value")
    if (choice.live) {
      const current = fresh("choice")
      edits.set(test, current)
      return `return ${helper("branch")}(${inspect(test, choice.get)},${current}=>{`
    }
    return ""
  }

  function statements(body: t.BlockStatement | t.FunctionBody) {
    const { links } = routes<t.Node>(body, (node) => {
      if (node.type === "BlockStatement") return { kind: "sequence", body: node.body }
      if (node.type === "SwitchCase") return { kind: "sequence", body: node.consequent }
      if (node.type === "IfStatement")
        return { kind: "if", yes: node.consequent, no: node.alternate ?? undefined }
      if (node.type === "SwitchStatement")
        return {
          kind: "switch",
          clauses: node.cases,
          hasDefault: node.cases.some((clause) => !clause.test),
        }
      if (node.type === "BreakStatement") return { kind: "break" }
      if (node.type === "ReturnStatement" || node.type === "ThrowStatement") return { kind: "stop" }
      return
    })
    // Only a jump across a generated callback needs a continuation. Keep
    // it at its destination so the tail sees the original lexical scope.
    const tails = new Map<t.Node, string>()
    // A hoisted function is callable even from an earlier case. Unlike an
    // arrow it has its own receiver and arguments. Read those two bindings
    // in the original component, including through any nested arrows.
    const captures = new Map<string, string>()
    function capture(node: t.Node) {
      if (
        edits.has(node) ||
        (callable(node) && node.type !== "ArrowFunctionExpression") ||
        node.type === "ClassDeclaration" ||
        node.type === "ClassExpression"
      )
        return
      if (
        node.type === "ThisExpression" ||
        (node.type === "Identifier" && node.name === "arguments" && !binding(node))
      ) {
        const name = text(node)
        let get = captures.get(name)
        if (!get) captures.set(name, (get = fresh(name)))
        edits.set(node, get + "()")
        return
      }
      for (const child of children(node)) capture(child)
    }
    function resume(from: t.Node) {
      let { next } = links.get(from)!
      while (next?.type === "SwitchCase") next = next.consequent[0] ?? links.get(next)!.next
      if (!next) return "return;"
      let name = tails.get(next)
      if (!name) tails.set(next, (name = fresh("resume")))
      return `return ${name}();`
    }

    function sequence(
      parent: t.Node,
      { entries, crossed }: { entries: readonly t.Node[]; crossed: boolean },
    ) {
      setup.add(parent)
      const prefixes: [t.Node, string][] = []
      let close = ""
      let through = true
      let inTail = false
      for (const entry of entries) {
        let prefix = ""
        const tail = tails.get(entry)
        if (tail) {
          prefix = `return ${tail}();function ${tail}(){`
          close = "}" + close
          crossed = true
          inTail = true
        }
        if (inTail) capture(entry)
        if (entry.type === "IfStatement" || entry.type === "SwitchStatement") {
          const start = control(entry)
          if (start) {
            prefix += start
            close = "});" + close
            crossed = true
          }
        }
        if (entry.type === "BlockStatement") {
          sequence(entry, { entries: entry.body, crossed })
        } else if (entry.type === "IfStatement") {
          sequence(entry, { entries: [entry.consequent], crossed })
          if (entry.alternate) sequence(entry, { entries: [entry.alternate], crossed })
        } else if (entry.type === "SwitchStatement") {
          for (const clause of entry.cases) {
            if (clause.test) transform(clause.test, { parent: clause })
            sequence(clause, { entries: clause.consequent, crossed: false })
          }
        } else if (entry.type === "BreakStatement" && crossed) {
          if (entry.label) fail(entry, "Use an unlabelled break in a reactive switch")
          edits.set(entry, resume(entry))
        } else transform(entry, { parent })
        if (prefix) prefixes.push([entry, prefix])
        through &&= links.get(entry)!.through
      }
      if (plans)
        for (const entry of entries)
          if (entry.type === "VariableDeclaration") entry.declarations.forEach(plans.finish)
      // A continuation can start with an actor declaration. Print it only
      // after its last consumer has determined the patch plan.
      for (const [entry, prefix] of prefixes) edits.set(entry, prefix + print(entry))
      const last = entries.at(-1)
      if (close && last) {
        const next = through && links.get(last)!.next ? resume(last) : ""
        const result = print(last) + "\n" + next + close
        edits.set(last, parent.type === "IfStatement" ? "{" + result + "}" : result)
      }
    }
    sequence(body, { entries: body.body, crossed: false })
    if (captures.size) {
      const declarations = [...captures].map(([name, get]) => `const ${get}=()=>${name};`).join("")
      edits.set(body, "{" + declarations + print(body).slice(1))
    }
  }

  function mapper(node: Fn) {
    const pos = node.type === "FunctionDeclaration" && node.id ? node.id.start : node.start
    if (optimize && mappers?.has(pos)) edit(node, { binding, helper, edits, print, fields: true })
  }

  // A component's props can reach a ref in its body, including one compiled
  // later. Record the values before render() replaces them with readers.
  function attribute(node: t.JSXAttribute, tag: t.JSXElementName) {
    if (node.name.type !== "JSXIdentifier" || node.value?.type !== "JSXExpressionContainer") return
    const value = node.value.expression
    // keyOf() has already replaced a prop that repeats the stable key.
    if (tag.type !== "JSXIdentifier" || edits.has(value) || hasMarkup(value)) return
    const { name } = node.name
    const component = /^[A-Z]/.test(tag.name) && binding(tag)
    if (component) {
      if (!references().writes.has(component)) stable.pass({ component, name, value })
    } else if (/^[a-z]/.test(tag.name) && name === "ref") stable.attach(value)
  }

  let callback = false
  function transform(
    node: t.Node,
    { parent, list }: { parent?: t.Node; list?: List | undefined } = {},
  ): void {
    if (edits.has(node)) return
    if (file.endsWith(".ts")) {
      for (const child of children(node)) transform(child, { parent: node })
      if (node.type === "CallExpression" && dev?.factory(node))
        edits.set(node, dev.supply(node, print(node)))
      if (callable(node)) mapper(node)
      return
    }
    if (setup.has(node) && node.type === "BlockStatement") return statements(node)
    if (node.type === "FunctionDeclaration" && parent && setup.has(parent) && handler(node, parent))
      return
    if (callable(node)) {
      const finish = component(node, parent)
      const outer = callback
      callback = !finish && !setup.has(node.body ?? node)
      for (const child of children(node)) {
        if (
          child === node.body &&
          child.type !== "BlockStatement" &&
          hasMarkup(child) &&
          setup.has(child)
        )
          render(child)
        else transform(child, { parent: node })
      }
      callback = outer
      finish?.()
      mapper(node)
      return
    }
    if (node.type === "VariableDeclaration" && node.kind === "const") {
      for (const decl of node.declarations) {
        if (!declaration(decl, !!parent && setup.has(parent)))
          transform(decl, { parent: node, list })
      }
      return
    }
    if (node.type === "CallExpression") {
      const kind = resource(node)
      const entry = optimize ? imported(node) : undefined
      if (!mappers && entry?.module === core && (entry.name === "stay" || entry.name === "to")) {
        for (const child of children(node)) transform(child, { parent: node, list })
        const mapper = node.arguments[entry.name === "stay" ? 0 : 1]
        if (mapper && callable(mapper)) edit(mapper, { binding, helper, edits, print })
        return
      }
      if (kind === "onDispose") return disposal(node)
      if (kind) return fail(node, `Bind ${kind} to a const in component setup`)
      if (dev?.factory(node)) {
        for (const child of children(node)) transform(child, { parent: node, list })
        edits.set(node, dev.supply(node, print(node)))
        return
      }
    }
    if (node.type === "JSXSpreadAttribute") fail(node, "Write JSX attributes explicitly")
    if (
      node.type === "JSXIdentifier" &&
      ((parent?.type === "JSXOpeningElement" && /^[A-Z]/.test(node.name)) ||
        (parent?.type === "JSXMemberExpression" && parent.object === node))
    ) {
      const id = binding(node)
      if (id && (reads.has(id) || props.has(id)))
        fail(node, "Use a stable component and branch on the changing input")
    }
    if (node.type === "JSXAttribute" && parent?.type === "JSXOpeningElement")
      attribute(node, parent.name)
    if (node.type === "JSXExpressionContainer") return render(node.expression, list)
    if (node.type === "JSXElement") {
      // A single literal element costs less to build directly. Share larger
      // static trees between mounts, including copies inside keyed rows.
      if (optimize && node.children.some((child) => child.type === "JSXElement") && inert(node)) {
        const source = text(node)
        let clone = templates.get(source)
        if (!clone) templates.set(source, (clone = fresh("clone")))
        edits.set(node, parent && markup(parent) ? "{" + clone + "()}" : clone + "()")
        return
      }
      const key = keyOf(node)
      const get = key && inspect(key.expr, selector(key.expr).get)
      for (const child of children(node)) transform(child, { parent: node, list })
      if (key) {
        const wrapped = `${helper("branch")}(${get},${key.id}=>(${print(node)}))`
        edits.set(node, parent && markup(parent) ? "{" + wrapped + "}" : wrapped)
      }
      return
    }
    if (
      node.type === "ReturnStatement" &&
      node.argument &&
      hasMarkup(node.argument) &&
      parent &&
      setup.has(parent)
    )
      return render(node.argument)
    if (read(node))
      return fail(
        node,
        "Read reactive values in a const declaration or directly in JSX" +
          (callback
            ? `. For an event handler, declare const submit = () => { … } in component setup and read ${text(node)} inside it`
            : ""),
      )
    for (const child of children(node)) transform(child, { parent: node, list })
  }
  transform(program)
  stable.check()
  const declarations = plans?.definitions ?? []
  for (const [source, clone] of templates)
    declarations.push(`const ${clone}=/* @__PURE__ */ ${helper("template")}(()=>${source});`)
  if (declarations.length) {
    const first = program.body.find((node) => !("directive" in node && node.directive))
    if (first) edits.set(first, declarations.join("\n") + "\n" + print(first))
  }
  const names = [...helpers].map(([key, id]) => key + " as " + id)
  const header = names.length ? `import {${names.join(",")}} from "${dom}/jsx-runtime";` : ""
  const pragma =
    file.endsWith(".ts") || /@jsxImportSource\s+@understudy-build\/fsm\/dom\b/.test(code)
      ? ""
      : `/** @jsxImportSource ${dom} */\n`
  return finish(
    pragma +
      mark(0, true) +
      print(program) +
      mark(code.length, false) +
      "\n" +
      header +
      (dev?.header ?? ""),
  )
}
