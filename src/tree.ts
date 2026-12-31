import type { ChildModel, ChildPlan } from "./activity.js"
import type { ActorOf } from "./actor.js"
import type { Member, None, RowsOf, TreeNames as ChildNames } from "./children.js"
import {
  at,
  codec,
  isSchema,
  record,
  reject,
  treeCodec,
  validateSync,
  type Options,
  type Path,
  type Restored,
  type Saved,
} from "./codec.js"
import type { Decoded } from "./decode.js"
import type { Machine } from "./machine.js"
import { invalid, snapshot as snapshotOf, type Snapshot, type StateOf } from "./model.js"
import { encodeKey, type Node, type Position, type SnapshotTarget } from "./nodes.js"
import type { TreeOf } from "./position.js"
import { resumable, save } from "./saved.js"
import { keeps, validKey } from "./schedule.js"
import type { Schema } from "./schema.js"
import {
  compileModelValidator,
  type Described,
  type NeedsStates,
  type RawStates,
  type SimpleStatesConfig,
} from "./states.js"

type TreeNodeConfig = {
  readonly snapshot?: Schema<Snapshot>
  readonly states?: RawStates
  readonly children?: Readonly<Record<string, TreeNodeConfig | undefined>>
}

type HasRequiredTreeConfig<M> =
  M extends Machine<infer _S, infer _E, infer _O, infer _R, infer T, infer _I, infer _P>
    ? NeedsStates<M> extends false
      ? None<RequiredTreeChildren<T>> extends true
        ? false
        : true
      : true
    : false

type RequiredTreeChildren<T, CN extends string = ChildNames<T>> = [CN] extends [never]
  ? never
  : { [N in CN]: HasRequiredTreeConfig<Member<T, N>> extends true ? N : never }[CN]

type ChildConfigs<T, CN extends string = ChildNames<T>> = [CN] extends [never]
  ? { readonly children?: never }
  : RequiredTreeChildren<T, CN> extends infer RC extends string
    ? [RC] extends [never]
      ? { readonly children?: { readonly [N in CN]?: TreeSchemaNode<Member<T, N>> } }
      : {
          readonly children: { readonly [N in RC]: TreeSchemaNode<Member<T, N>> } & {
            readonly [N in Exclude<CN, RC>]?: TreeSchemaNode<Member<T, N>>
          }
        }
    : never

type TreeStatePart<M> =
  | { readonly snapshot: Schema<StateOf<M>>; readonly states?: never }
  | (NeedsStates<M> extends false
      ? { readonly snapshot?: never; readonly states?: SimpleStatesConfig<M> }
      : { readonly snapshot?: never; readonly states: SimpleStatesConfig<M> })

type TreeSchemaNode<M> = TreeStatePart<M> & ChildConfigs<RowsOf<M>>

export interface Tree<M> {
  readonly save: (target: ActorOf<M> | TreeOf<M>) => Saved
  readonly restore: (text: unknown) => Restored<Position<StateOf<M>, RowsOf<M>>>
}

/** Validate a whole declared tree, with its running work, as one versioned envelope. */
export function tree<const M extends ChildModel>(
  model: M,
  ...args: HasRequiredTreeConfig<NoInfer<M>> extends false
    ? [options?: TreeSchemaNode<NoInfer<M>> & Options<Node>]
    : [options: TreeSchemaNode<NoInfer<M>> & Options<Node>]
): Tree<M>
export function tree(model: Described, options?: TreeNodeConfig & Options<Node>): unknown {
  const { parse, encode } = parser(model, { config: options })
  const schema: Schema<Node, Node> = {
    "~standard": {
      version: 1,
      validate(input) {
        const result = parse(input, [])
        if (result.status === "schemaError") throw result.cause
        return result
      },
    },
  }
  const store = codec(schema, { ...options, encode })
  const result = {
    save: (target: SnapshotTarget) => store.save(save(target)),
    restore: store.restore,
  }
  Object.defineProperty(result, treeCodec, { value: true })
  return result
}

type NodeParser = {
  readonly parse: (input: unknown, path: Path) => Decoded<Node>
  readonly encode: (node: Node) => Node
}

// Bind every descendant once, including rows that are inactive in the initial state.
function parser(
  model: Described,
  { config, done }: { config?: TreeNodeConfig | undefined; done?: Exits },
): NodeParser {
  let stateSchema: Schema<Snapshot>
  let stateEncode: ((state: Snapshot) => Snapshot) | undefined
  if (config?.snapshot !== undefined) {
    if (!isSchema(config.snapshot)) invalid("Expected Standard Schema v1")
    stateSchema = config.snapshot
  } else {
    const compiled = compileModelValidator(model, { states: config?.states })
    stateSchema = compiled.schema
    stateEncode = compiled.encode
  }
  const available = new Map(Object.entries(config?.children ?? {}))
  const encoders = new Map<string, (entry: unknown) => unknown>()
  const plans = model.plans
    .filter((plan) => plan.kind === "child")
    .map((plan) => ({
      ...plan,
      members: plan.members.map(({ name, model: childModel, done: childDone }) => {
        const childConfig = available.get(name)
        available.delete(name)
        const { parse, encode } = parser(childModel as Described, {
          config: childConfig,
          done: childDone,
        })
        encoders.set(name, (entry) =>
          plan.keys ? mapped(entry as Record<string, Node>, encode) : encode(entry as Node),
        )
        return { name, model: childModel, done: childDone, parse }
      }),
    }))
  for (const name of available.keys()) invalid(`Unknown child schema "${name}"`)

  const parse = (input: unknown, path: Path): Decoded<Node> => {
    const fail = (message: string, field: string[] = []) => reject([...path, ...field], message)
    if (!record(input) || !record(input.children)) return fail("Expected a state and its children")
    const { children: nodes, completion, work, regions, ...own } = input
    if (completion === "pending" || completion === "failed")
      return fail("Parent did not accept child completion")
    const refused = completion === "refused"
    if (completion !== undefined && !refused) return fail("Unexpected completion", ["completion"])
    const checked = validateSync(stateSchema, own)
    if (checked.status === "invalid") return at(path, checked.issues)
    if (checked.status !== "ok") return checked
    const { state, data } = checked.value
    if (!model.states.includes(state)) return fail("Unknown state", ["state"])
    const held = resumable({ work, regions }, { model, at: checked.value })
    if (typeof held === "string") return fail("Expected saved work", [held])
    const children: Record<string, Node | Record<string, Node>> = Object.create(null)
    const names = new Set(Object.keys(nodes))
    const targets = done && Object.hasOwn(done, state) ? done[state] : undefined
    // Only a mapper can refuse. Restoring must never replay it to recover a reason.
    if (refused && !targets?.some((target) => target.mapped))
      return fail("Unexpected child refusal", ["completion"])
    if (!targets)
      for (const plan of plans) {
        if (!plan.from.has(state)) continue
        if (plan.when && !plan.when(data)) continue
        if (plan.keys) {
          const member = plan.members[0]!
          const { name, parse: parseChild } = member
          const expected = new Set<string>()
          for (const id of plan.keys(data)) {
            if (!validKey(id))
              return fail("Work keys must be strings, finite numbers or bigints", [
                "children",
                name,
              ])
            expected.add(encodeKey(id))
          }
          if (!expected.size && !names.has(name)) continue
          if (!names.delete(name)) return fail("Missing child", ["children", name])
          const raw = nodes[name]
          if (!record(raw)) return fail("Expected keyed children", ["children", name])
          const parsedMap: Record<string, Node> = Object.create(null)
          const rawKeys = new Set(Object.keys(raw))
          for (const key of expected) {
            if (!rawKeys.delete(key)) return fail("Missing child", ["children", name, key])
            const result = parseChild(raw[key], [...path, "children", name, key])
            if (result.status !== "ok") return result
            if (left(plan, result.value))
              return fail("Completion already left this visit", ["children", name, key])
            parsedMap[key] = result.value
          }
          for (const extra of rawKeys) return fail("Inactive child", ["children", name, extra])
          children[name] = parsedMap
          continue
        }
        let completed = 0
        for (const { name, done: childDone, parse: parseChild } of plan.members) {
          if (!names.delete(name)) return fail("Missing child", ["children", name])
          const result = parseChild(nodes[name], [...path, "children", name])
          if (result.status !== "ok") return result
          children[name] = result.value
          if (Object.hasOwn(childDone, result.value.state)) completed++
        }
        if (completed === plan.members.length) {
          const first = plan.members[0]!
          if (left(plan, children[first.name] as Node))
            return fail("Completion already left this visit", ["children", first.name])
        }
      }
    for (const name of names) return fail("Inactive child", ["children", name])
    return {
      status: "ok",
      value: {
        ...snapshotOf<Snapshot>(checked.value),
        ...held,
        children,
        ...(refused && { completion: "refused" as const }),
      },
    }
  }

  return {
    parse,
    encode({ children, completion, work, regions, ...own }) {
      return {
        ...(stateEncode ? stateEncode(own) : own),
        ...(completion && { completion }),
        ...(work && { work }),
        ...(regions && { regions }),
        // The parser rejects a child that the machine does not declare.
        children: mapped(
          children,
          (entry, name) => encoders.get(name)?.(entry) ?? entry,
        ) as Node["children"],
      }
    },
  }
}
function mapped<A, B>(entries: Readonly<Record<string, A>>, map: (entry: A, name: string) => B) {
  const result: Record<string, B> = Object.create(null)
  for (const [name, entry] of Object.entries(entries)) result[name] = map(entry, name)
  return result
}

type Exits = ChildPlan["members"][number]["done"]

function left(plan: ChildPlan, node: Node) {
  const { done } = plan.members[0]!
  return (
    node.completion !== "refused" &&
    Object.hasOwn(done, node.state) &&
    done[node.state]!.every(({ to }) => to !== null && !keeps(plan, to))
  )
}
