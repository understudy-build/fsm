import type { ChildModel, ChildPlan } from "./activity.js"
import { observers, type ActorOf, type Observable } from "./actor.js"
import type { Codable, Shape, State, InferredRow } from "./author.js"
import type { PersistBinding } from "./binding.js"
import type { Member, None, Parallel, RowsOf, TreeNames as ChildNames } from "./child.js"
import { shape } from "./edge.js"
import { historyModels } from "./history.js"
import type { Machine } from "./machine.js"
import {
  invalid,
  snapshot as snapshotOf,
  stopped,
  type Fits,
  type IsVoid,
  type Snapshot,
  type StateOf,
  type Variant,
} from "./model.js"
import type { TreeOf } from "./position.js"
import { save } from "./saved.js"
import type { Issue, Schema } from "./schema.js"
import { keeps, validKey } from "./select.js"
import type { Waiter } from "./send.js"
import {
  encodeKey,
  jobs,
  tree as treeSymbol,
  type Jobs,
  type Live,
  type Node,
  type Position,
  type SnapshotTarget,
} from "./tree.js"
export type { Issue } from "./schema.js"

let encoder: TextEncoder | undefined
const treeCodec = Symbol("treeCodec")

type Ok<A> = { readonly status: "ok"; readonly value: A }
type Invalid =
  | { readonly status: "invalid"; readonly issues: readonly Issue[] }
  | { readonly status: "schemaError"; readonly cause: unknown }

export type Decoded<A> = Ok<A> | Invalid

/** Decode a wire value before sending it to an actor. Preserves transformations and issue paths. */
export async function decode<A>(schema: Schema<A>, input: unknown): Promise<Decoded<A>> {
  try {
    const result = await schema["~standard"].validate(input)
    return result.issues
      ? { status: "invalid", issues: result.issues }
      : { status: "ok", value: result.value }
  } catch (cause) {
    return { status: "schemaError", cause }
  }
}

function validateSync<A>(schema: Schema<A>, input: unknown): Decoded<A> {
  try {
    const result = schema["~standard"].validate(input)
    if (result && typeof result === "object" && "then" in result) {
      void Promise.resolve(result).catch(() => {})
      return {
        status: "schemaError",
        cause: new TypeError(
          "Snapshot schemas must validate synchronously. Use decode for async validation.",
        ),
      }
    }
    return result.issues
      ? { status: "invalid", issues: result.issues }
      : { status: "ok", value: result.value }
  } catch (cause) {
    return { status: "schemaError", cause }
  }
}

type TooLarge = { readonly status: "tooLarge"; readonly maxBytes: number }

export type Saved =
  | Ok<string>
  | Invalid
  | TooLarge
  | { readonly status: "encodeError"; readonly cause: unknown }

export type Restored<S> =
  | Ok<S>
  | Invalid
  | TooLarge
  | { readonly status: "invalidJSON"; readonly cause: unknown }
  | { readonly status: "invalidSnapshot" }
  | { readonly status: "wrongVersion"; readonly expected: number; readonly found: number }

export type StorageError = { readonly status: "storageError"; readonly cause: unknown }
export type Missing = { readonly status: "missing" }
export type Loaded<S> = Restored<S> | Missing | StorageError
export type Stored = Saved | StorageError
export type Removed = { readonly status: "ok" } | StorageError
export type PersistFailure = Exclude<Stored, Ok<string>>

type Options<I = unknown> = {
  /** Non-negative integer. Defaults to 1. */
  readonly version?: number
  /** One schema per accepted older version. Each returns the current schema's input. */
  readonly migrate?: Readonly<Record<number, Schema<I>>>
  /** UTF-8 bytes for the whole envelope. Defaults to 1 MiB. */
  readonly maxBytes?: number
}

type Encoder<S, I> = { readonly encode: (state: S) => I }

type CanSaveDirectly<S, I> = [S] extends [I] ? true : false
type SnapshotArgs<S, I> =
  CanSaveDirectly<S, I> extends true
    ? [options?: Options<I> & Partial<Encoder<S, I>>]
    : [options: Options<I> & Encoder<S, I>]

export interface Codec<S> {
  readonly save: (state: S) => Saved
  readonly restore: (text: unknown) => Restored<S>
}

function isVersion(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function pair(value: unknown, first: string, second: string): value is Record<string, unknown> {
  return (
    record(value) &&
    Object.keys(value).length === 2 &&
    Object.hasOwn(value, first) &&
    Object.hasOwn(value, second)
  )
}

function isEnvelope(
  value: unknown,
): value is { readonly version: number; readonly value: unknown } {
  return pair(value, "value", "version") && isVersion(value.version)
}

function isSchema(value: unknown): value is Schema<unknown> {
  if (!record(value) || !("~standard" in value)) return false
  const standard = (value as Schema<unknown>)["~standard"]
  return standard?.version === 1 && typeof standard.validate === "function"
}

// Reject values JSON.stringify silently drops or changes. Rich states can supply an encoder.
function jsonField(this: object, key: string, value: unknown): unknown {
  const field = Object.getOwnPropertyDescriptor(this, key)
  if (!field?.enumerable || !("value" in field) || !Object.is(field.value, value))
    invalid(`Field "${key}" must be a plain data property. Supply an encode function.`)
  if (value === null || typeof value === "string" || typeof value === "boolean") return value
  if (typeof value === "number" && Number.isFinite(value) && !Object.is(value, -0)) return value
  if (typeof value === "object") {
    const prototype = Object.getPrototypeOf(value)
    const keys = Reflect.ownKeys(value)
    if (Array.isArray(value)) {
      // The one non-index own property is length. The replacer visits holes too.
      if (keys.length === value.length + 1) return value
    } else if (prototype === null || prototype === Object.prototype) {
      if (keys.length === Object.keys(value).length) return value
    }
  }
  invalid(`Cannot save field "${key}" as JSON. Supply an encode function.`)
}

function codec<S, I>(schema: Schema<S, I>, options: Options<I> & Partial<Encoder<S, I>>): Codec<S> {
  const { version = 1, maxBytes = 1_048_576, migrate = {}, encode } = options
  if (!isVersion(version)) throw new RangeError("version must be a non-negative safe integer")
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1)
    throw new RangeError("maxBytes must be a positive safe integer")
  const migrations = new Map<number, Schema<I>>()
  for (const [key, migration] of Object.entries(migrate)) {
    const from = Number(key)
    if (!isVersion(from) || from >= version || String(from) !== key)
      throw new RangeError(
        `Migration version "${key}" must be an integer between 0 and ${version - 1}`,
      )
    migrations.set(from, migration)
  }

  const tooLarge: TooLarge = { status: "tooLarge", maxBytes }
  const exceedsLimit = (text: string) =>
    text.length > maxBytes ||
    (text.length * 3 > maxBytes && (encoder ??= new TextEncoder()).encode(text).length > maxBytes)

  return {
    save(state) {
      try {
        const text = JSON.stringify({ version, value: encode ? encode(state) : state }, jsonField)
        if (exceedsLimit(text)) return tooLarge
        // Check the bytes we will actually write, before committing them to storage.
        const wire: unknown = JSON.parse(text)
        if (!isEnvelope(wire)) invalid("Invalid snapshot envelope")
        const checked = validateSync(schema, wire.value)
        return checked.status === "ok" ? { status: "ok", value: text } : checked
      } catch (cause) {
        return { status: "encodeError", cause }
      }
    },
    restore(text) {
      if (typeof text !== "string") return { status: "invalidSnapshot" }
      if (exceedsLimit(text)) return tooLarge
      let wire: unknown
      try {
        wire = JSON.parse(text)
      } catch (cause) {
        return { status: "invalidJSON", cause }
      }
      if (!isEnvelope(wire)) return { status: "invalidSnapshot" }
      if (wire.version === version) return validateSync(schema, wire.value)
      const migration = migrations.get(wire.version)
      if (!migration) return { status: "wrongVersion", expected: version, found: wire.version }
      const result = validateSync(migration, wire.value)
      return result.status === "ok" ? validateSync(schema, result.value) : result
    },
  }
}

type RuntimeModel = ChildModel & {
  readonly [shape]?: ReadonlyMap<string, { readonly [shape]: Shape | undefined }>
  readonly groups?: Readonly<Record<string, { readonly names: readonly string[] }>> | undefined
}

type StateRule = Partial<Codable>
type RawStateEntry = Schema<unknown> | Codable
type RawStates = Readonly<Record<string, RawStateEntry | undefined>>

type DataAt<M, K extends string> = Variant<StateOf<M>, K>["data"]
type AutoValidated<M, K extends string, T = RowsOf<M>> = K extends keyof T
  ? T[K] extends { readonly "(regions)": Parallel<infer P> }
    ? None<RegionStateKeys<P>>
    : T[K] extends InferredRow<infer V>
      ? IsVoid<K, V>
      : T[K] extends State<infer S, infer I>
        ? Fits<K, S, I>
        : IsVoid<K, DataAt<M, K>> extends true
          ? true
          : false
  : false
type NeedsStates<M> = None<RequiredStateKeys<M>> extends true ? false : true
type RegionStateKeys<P> = {
  [N in keyof P]: P[N] extends readonly [infer M, unknown] ? RequiredStateKeys<M> : never
}[keyof P]
type RequiredStateKeys<M> = {
  [K in StateOf<M>["state"]]: AutoValidated<M, K> extends true ? never : K
}[StateOf<M>["state"]]
type OptionalStateKeys<M> = Exclude<StateOf<M>["state"], RequiredStateKeys<M>>

type StateEntryCheck<D, E> = E extends {
  readonly schema: Schema<D, infer I>
  readonly encode: unknown
}
  ? { readonly schema: Schema<D, I>; readonly encode: (data: D) => I }
  : Schema<D, D>
type AnyStateEntry<D> =
  | Schema<D, D>
  | { readonly schema: Schema<D, any>; readonly encode: (data: D) => any }

type StatesConfig<M, C> = {
  readonly [K in RequiredStateKeys<M>]: K extends keyof C
    ? StateEntryCheck<DataAt<M, K>, C[K]>
    : AnyStateEntry<DataAt<M, K>>
} & {
  readonly [K in OptionalStateKeys<M>]?: K extends keyof C
    ? StateEntryCheck<DataAt<M, K>, C[K]>
    : AnyStateEntry<DataAt<M, K>>
} & {
  readonly [K in Exclude<keyof C, StateOf<M>["state"]>]: never
}

type SimpleStatesConfig<M> = {
  readonly [K in RequiredStateKeys<M>]: AnyStateEntry<DataAt<M, K>>
} & {
  readonly [K in OptionalStateKeys<M>]?: AnyStateEntry<DataAt<M, K>>
}

type Path = readonly (string | number)[]
function reject(path: Path, message: string): Invalid {
  return { status: "invalid", issues: [{ path, message }] }
}
function at(path: Path, issues: readonly Issue[]): Invalid {
  return {
    status: "invalid",
    issues: issues.map((issue) => ({ ...issue, path: [...path, ...(issue.path ?? [])] })),
  }
}

function compileModelValidator(
  model: RuntimeModel,
  { states, within = "" }: { states?: RawStates | undefined; within?: string },
): { readonly schema: Schema<Snapshot>; readonly encode: (state: Snapshot) => Snapshot } {
  const rows = model[shape]
  for (const name of Object.keys(states ?? {}))
    if (!model.states.includes(name)) invalid(`Unknown state schema "${name}"`)
  const rules = new Map<string, StateRule>()
  for (const name of model.states) {
    const override = states?.[name]
    if (override !== undefined) {
      if (isSchema(override)) rules.set(name, { schema: override })
      else if (record(override) && isSchema(override.schema)) {
        if (typeof override.encode !== "function")
          invalid(`Expected an encode function for state "${name}"`)
        rules.set(name, override)
      } else invalid("Expected Standard Schema v1")
      continue
    }
    const rowShape = rows?.get(name)?.[shape]
    if (rowShape?.regions) {
      const compile = (region: string, model: ChildModel) =>
        compileModelValidator(model as RuntimeModel, { within: `${within}${name}.${region}.` })
      rules.set(name, rowShape.regions(compile))
      continue
    }
    if (rowShape && !rowShape.discard && !rowShape.schema)
      invalid(`Missing state schema "${within}${name}"`)
    rules.set(name, rowShape?.schema ? { schema: rowShape.schema } : {})
  }

  const remembered = historyModels.get(model)
  const groups =
    remembered && new Map(remembered.map((name) => [name, new Set(model.groups?.[name]?.names)]))

  // A remembered leaf belongs to its group and holds no history of its own.
  function parseState(
    raw: unknown,
    path: Path = [],
    group?: ReadonlySet<string>,
  ): Decoded<Snapshot> {
    if (!record(raw) || typeof raw.state !== "string")
      return reject([...path, "state"], "Expected a state name")
    const { state, data, history, ...rest } = raw
    const rule = rules.get(state)
    if (!rule || (group && !group.has(state))) return reject([...path, "state"], "Unknown state")
    for (const key of Object.keys(rest)) return reject([...path, key], "Unexpected field")
    let value: unknown
    if (rule.schema) {
      const checked = validateSync(rule.schema, data)
      if (checked.status === "invalid") return at([...path, "data"], checked.issues)
      if (checked.status !== "ok") return checked
      value = checked.value
    } else if (data !== undefined)
      return reject([...path, "data"], `Unexpected data for "${state}"`)
    if (history === undefined) return { status: "ok", value: snapshotOf({ state, data: value }) }
    if (!groups || group) return reject([...path, "history"], "Unexpected field")
    if (!record(history)) return reject([...path, "history"], "Expected history record")
    const saved: Record<string, Snapshot> = Object.create(null)
    for (const [name, leaf] of Object.entries(history)) {
      const names = groups.get(name)
      if (!names) return reject([...path, "history", name], `Unknown history group "${name}"`)
      const parsed = parseState(leaf, [...path, "history", name], names)
      if (parsed.status !== "ok") return parsed
      saved[name] = parsed.value
    }
    return { status: "ok", value: snapshotOf({ state, data: value, history: saved }) }
  }

  // A step or view carries more than the state it names, so save only the state.
  function encodeState(source: Snapshot): Snapshot {
    const { state, data, history } = source
    const encode = rules.get(state)?.encode
    return snapshotOf({
      state,
      data: encode ? encode(data) : data,
      ...(history && {
        history: Object.fromEntries(
          Object.entries(history).map(([group, leaf]) => [group, leaf && encodeState(leaf)]),
        ),
      }),
    })
  }

  const schema: Schema<Snapshot> = {
    "~standard": {
      version: 1,
      validate(input) {
        const result = parseState(input)
        if (result.status === "schemaError") throw result.cause
        return result
      },
    },
  }
  return { schema, encode: encodeState }
}

type ModelSnapshotOptions<M, C> = Options &
  (NeedsStates<M> extends false
    ? { readonly states?: StatesConfig<M, C> }
    : { readonly states: StatesConfig<M, C> })

/** Construct a storage-independent, versioned JSON codec from a machine or Standard Schema. */
export function snapshot<S extends Snapshot, I>(
  schema: Schema<S, I>,
  ...args: SnapshotArgs<NoInfer<S>, NoInfer<I>>
): Codec<S>
export function snapshot<const M extends ChildModel, const C extends Record<string, unknown> = {}>(
  model: M,
  ...args: NeedsStates<NoInfer<M>> extends false
    ? [options?: ModelSnapshotOptions<NoInfer<M>, C>]
    : [options: ModelSnapshotOptions<NoInfer<M>, C>]
): Codec<StateOf<M>>
export function snapshot(
  target: Schema<any, any> | ChildModel,
  options?:
    | (Options & Partial<Encoder<any, any>> & { readonly states?: Record<string, any> })
    | null,
): Codec<any> {
  const opts = options ?? {}
  if (isSchema(target)) {
    const { encode = (state: Snapshot) => state } = opts
    return codec(target as Schema<Snapshot>, {
      ...opts,
      encode: (state) => encode(snapshotOf(state)),
    })
  }
  const compiled = compileModelValidator(target as unknown as RuntimeModel, opts)
  return codec(compiled.schema, { ...opts, encode: compiled.encode })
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

// A name can belong to work that a newer machine renamed. That work starts like any other.
function isWork(value: unknown): value is Jobs {
  return (
    record(value) &&
    Object.values(value).every(
      (saved) =>
        record(saved) &&
        Object.keys(saved).length === 1 &&
        ((typeof saved.id === "string" && saved.id !== "") ||
          Number.isFinite(saved.due) ||
          saved.done === true),
    )
  )
}

type NodeParser = {
  readonly parse: (input: unknown, path: Path) => Decoded<Node>
  readonly encode?: (node: Node) => Node
}

// Bind every descendant once, including rows that are inactive in the initial state.
function parser(
  model: RuntimeModel,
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
  let childHasEncoder = false
  const childEncoders = new Map<string, (node: Node) => Node>()
  const plans = model.plans
    .filter((plan) => plan.kind === "child")
    .map((plan) => ({
      ...plan,
      members: plan.members.map(({ name, model: childModel, done: childDone }) => {
        const childConfig = available.get(name)
        available.delete(name)
        const childParser = parser(childModel as RuntimeModel, {
          config: childConfig,
          done: childDone,
        })
        if (childParser.encode) {
          childHasEncoder = true
          childEncoders.set(name, childParser.encode)
        }
        return { name, model: childModel, done: childDone, parse: childParser.parse }
      }),
    }))
  for (const name of available.keys()) invalid(`Unknown child schema "${name}"`)

  const parse = (input: unknown, path: Path): Decoded<Node> => {
    const fail = (message: string, field: string[] = []) => reject([...path, ...field], message)
    if (!record(input) || !record(input.children)) return fail("Expected a state and its children")
    const { children: nodes, completion, work, ...own } = input
    if (work !== undefined && !isWork(work)) return fail("Expected saved work", ["work"])
    if (completion === "pending") return fail("Parent did not accept child completion")
    const refused = completion === "refused"
    if (completion !== undefined && !refused) return fail("Unexpected completion", ["completion"])
    const checked = validateSync(stateSchema, own)
    if (checked.status === "invalid") return at(path, checked.issues)
    if (checked.status !== "ok") return checked
    const { state, data } = checked.value
    if (!model.states.includes(state)) return fail("Unknown state", ["state"])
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
        ...(work && { work }),
        children,
        ...(refused && { completion: "refused" as const }),
      },
    }
  }

  if (!stateEncode && !childHasEncoder) return { parse }
  const encodeNode = (node: Node): Node => {
    const { children: _, completion, work, ...own } = node
    let nextChildren = node.children
    if (childHasEncoder) {
      const encoded: Record<string, Node | Record<string, Node>> = Object.create(null)
      for (const [name, entry] of Object.entries(node.children)) {
        const enc = childEncoders.get(name)
        if (!enc) {
          encoded[name] = entry
        } else if (
          record(entry) &&
          Object.hasOwn(entry, "state") &&
          Object.hasOwn(entry, "children")
        ) {
          encoded[name] = enc(entry as Node)
        } else if (record(entry)) {
          const map: Record<string, Node> = Object.create(null)
          for (const [key, item] of Object.entries(entry)) map[key] = enc(item as Node)
          encoded[name] = map
        } else {
          encoded[name] = entry
        }
      }
      nextChildren = encoded
    }
    return {
      ...(stateEncode ? stateEncode(own) : own),
      ...(completion && { completion }),
      ...(work && { work }),
      children: nextChildren,
    }
  }
  return { parse, encode: encodeNode }
}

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
export function tree(model: RuntimeModel, options?: TreeNodeConfig & Options<Node>): unknown {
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
  const store = codec(schema, { ...options, ...(encode && { encode }) })
  const result = {
    save: (target: SnapshotTarget) => store.save(save(target)),
    restore: store.restore,
  }
  Object.defineProperty(result, treeCodec, { value: true })
  return result
}

export interface SyncStorage {
  readonly getItem: (key: string) => string | null
  readonly setItem: (key: string, value: string) => void
  readonly removeItem?: (key: string) => void
}

export interface AsyncStorage {
  readonly getItem: (key: string) => Promise<string | null> | string | null
  readonly setItem: (key: string, value: string) => Promise<void> | void
  readonly removeItem?: (key: string) => Promise<void> | void
}

export interface PersisterOptions {
  readonly onError?: ((error: PersistFailure) => void) | undefined
}

export interface AsyncPersisterOptions extends PersisterOptions {
  /** Minimum milliseconds between writes when attached to an actor. Defaults to 0. */
  readonly throttleMs?: number | undefined
}

export type { PersistBinding } from "./binding.js"

export interface SyncPersister<Target, S, App, State extends Snapshot = Snapshot, Rows = any> {
  readonly load: (key: string) => Loaded<S>
  readonly save: (key: string, target: Target) => Stored
  readonly remove: (key: string) => Removed
  readonly attach: (app: App, key: string) => () => void
  readonly bind: (key: string) => PersistBinding<State, Rows>
}

export interface AsyncBinding {
  readonly flush: () => Promise<void>
  readonly stop: () => void
}

export interface AsyncPersister<Target, S, App, State extends Snapshot = Snapshot, Rows = any> {
  readonly load: (key: string) => Promise<Loaded<S>>
  readonly save: (key: string, target: Target) => Promise<Stored>
  readonly remove: (key: string) => Promise<Removed>
  readonly attach: (app: App, key: string) => AsyncBinding
  readonly bind: (key: string) => PersistBinding<State, Rows>
}

function isTreeBusy(app: Live): boolean {
  const branch = app.children[treeSymbol]
  if (!branch) return false
  if (branch.busy()) return true
  const map = branch.branches()
  // Children exist only once the actor starts.
  if (!map) return true
  for (const family of map.values()) {
    for (const {
      child: { active, saved },
    } of family.values()) {
      if (active) {
        if (isTreeBusy(active.ref)) return true
      } else if (!saved || saved.completion === "pending") {
        return true
      }
    }
  }
  return false
}

type Following = {
  isTree: boolean
  /** The state changed before this attached, so save it once before the next commit. */
  moved: boolean
  onCommit: (target: unknown) => void
}

function watchActor(
  app: Observable<Snapshot> & Partial<Live>,
  { isTree, moved, onCommit }: Following,
): () => void {
  const waiters = app[observers]
  if (!waiters) return () => {}
  let unlisten: (() => void) | undefined
  let active = true
  function detach() {
    if (!active) return
    active = false
    waiters!.delete(onState)
    unlisten?.()
    unlisten = undefined
  }
  function save() {
    if (!isTree) onCommit(app.get())
    else if (!isTreeBusy(app as Live)) onCommit(app)
  }
  function onState(...[step, moment]: Parameters<Waiter>) {
    if (step === stopped) detach()
    // A reply that the machine refused still spent its task or timer.
    else if ("state" in step || (isTree && "accept" in moment && step.status !== "stale")) save()
  }
  waiters.add(onState)
  if (isTree) {
    const onTree = () => {
      if (active) save()
    }
    const sources = [app.children?.[treeSymbol], app.children?.[jobs]]
    for (const source of sources) source?.hooks.add(onTree)
    unlisten = () => sources.forEach((source) => source?.hooks.delete(onTree))
  }
  // The caller gets no handle when its error handler throws here.
  try {
    if (moved) save()
  } catch (cause) {
    detach()
    throw cause
  }
  return detach
}

/** Bind a synchronous key-value store (such as localStorage) to a snapshot or tree codec. */
export function persister<M>(
  storage: SyncStorage,
  codec: Tree<M>,
  options?: PersisterOptions,
): SyncPersister<
  ActorOf<M> | TreeOf<M>,
  Position<StateOf<M>, RowsOf<M>>,
  ActorOf<M>,
  StateOf<M>,
  RowsOf<M>
>
export function persister<S extends Snapshot>(
  storage: SyncStorage,
  codec: Codec<S>,
  options?: PersisterOptions,
): SyncPersister<S, S, Observable<S>, S>
export function persister(
  storage: SyncStorage,
  codec: Codec<any> | Tree<any>,
  options?: PersisterOptions,
): SyncPersister<any, any, any, any, any> {
  const isTree = Boolean((codec as unknown as Record<PropertyKey, unknown>)[treeCodec])
  const onError = options?.onError
  function load(key: string): Loaded<unknown> {
    let raw: string | null
    try {
      raw = storage.getItem(key)
    } catch (cause) {
      return { status: "storageError", cause }
    }
    if (raw === null || raw === undefined) return { status: "missing" }
    return codec.restore(raw)
  }
  function save(key: string, target: unknown): Stored {
    const saved = (codec.save as (value: unknown) => Saved)(target)
    if (saved.status !== "ok") return saved
    try {
      storage.setItem(key, saved.value)
      return saved
    } catch (cause) {
      return { status: "storageError", cause }
    }
  }
  function follow(app: Observable<Snapshot>, { key, moved }: { key: string; moved: boolean }) {
    return watchActor(app, {
      isTree,
      moved,
      onCommit(target) {
        const result = save(key, target)
        if (result.status !== "ok") onError?.(result)
      },
    })
  }
  return {
    load,
    save,
    remove(key) {
      try {
        storage.removeItem?.(key)
        return { status: "ok" }
      } catch (cause) {
        return { status: "storageError", cause }
      }
    },
    attach: (app, key) => follow(app, { key, moved: true }),
    bind(key) {
      return {
        key,
        load() {
          const loaded = load(key)
          if (loaded.status !== "ok") return undefined
          return isTree
            ? { restore: loaded.value as Position<Snapshot, unknown> }
            : { initial: loaded.value as Snapshot }
        },
        attach: (app, { moved }) => follow(app, { key, moved }),
      }
    },
  }
}

/** Bind an asynchronous key-value store (such as IndexedDB or AsyncStorage) to a snapshot or tree codec. */
export function asyncPersister<M>(
  storage: AsyncStorage,
  codec: Tree<M>,
  options?: AsyncPersisterOptions,
): AsyncPersister<
  ActorOf<M> | TreeOf<M>,
  Position<StateOf<M>, RowsOf<M>>,
  ActorOf<M>,
  StateOf<M>,
  RowsOf<M>
>
export function asyncPersister<S extends Snapshot>(
  storage: AsyncStorage,
  codec: Codec<S>,
  options?: AsyncPersisterOptions,
): AsyncPersister<S, S, Observable<S>, S>
export function asyncPersister(
  storage: AsyncStorage,
  codec: Codec<any> | Tree<any>,
  options?: AsyncPersisterOptions,
): AsyncPersister<any, any, any, any, any> {
  const throttleMs = options?.throttleMs ?? 0
  if (typeof throttleMs !== "number" || !Number.isFinite(throttleMs) || throttleMs < 0)
    throw new RangeError("throttleMs must be a finite non-negative number")
  const isTree = Boolean((codec as unknown as Record<PropertyKey, unknown>)[treeCodec])
  const onError = options?.onError
  function follow(
    app: Observable<Snapshot>,
    { key, moved }: { key: string; moved: boolean },
  ): AsyncBinding {
    let queued: string | undefined
    let inFlight: Promise<void> | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let flushing = false

    function pump() {
      const text = queued
      queued = undefined
      if (text === undefined) return
      inFlight = (async () => {
        try {
          await storage.setItem(key, text)
        } catch (cause) {
          onError?.({ status: "storageError", cause })
        } finally {
          inFlight = undefined
          if (queued !== undefined) {
            if (throttleMs > 0 && !flushing) {
              timer = setTimeout(() => {
                timer = undefined
                if (queued !== undefined && !inFlight) pump()
              }, throttleMs)
            } else {
              pump()
            }
          }
        }
      })()
    }

    const detach = watchActor(app, {
      isTree,
      moved,
      onCommit(target) {
        const saved = (codec.save as (value: unknown) => Saved)(target)
        if (saved.status !== "ok") {
          onError?.(saved)
          return
        }
        queued = saved.value
        if (!inFlight && !timer) pump()
      },
    })

    return {
      async flush() {
        flushing = true
        try {
          if (timer !== undefined) {
            clearTimeout(timer)
            timer = undefined
          }
          while (inFlight || queued !== undefined) {
            if (!inFlight && queued !== undefined) pump()
            if (inFlight) await inFlight
          }
        } finally {
          flushing = false
        }
      },
      stop() {
        detach()
        if (timer !== undefined) {
          clearTimeout(timer)
          timer = undefined
        }
      },
    }
  }
  return {
    async load(key) {
      let raw: string | null
      try {
        raw = await storage.getItem(key)
      } catch (cause) {
        return { status: "storageError", cause }
      }
      if (raw === null || raw === undefined) return { status: "missing" }
      return codec.restore(raw)
    },
    async save(key, target) {
      const saved = (codec.save as (value: unknown) => Saved)(target)
      if (saved.status !== "ok") return saved
      try {
        await storage.setItem(key, saved.value)
        return saved
      } catch (cause) {
        return { status: "storageError", cause }
      }
    },
    async remove(key) {
      try {
        await storage.removeItem?.(key)
        return { status: "ok" }
      } catch (cause) {
        return { status: "storageError", cause }
      }
    },
    attach: (app, key) => follow(app, { key, moved: true }),
    bind(key) {
      return {
        key,
        attach(app, { moved }) {
          const binding = follow(app, { key, moved })
          return () => {
            void binding.flush()
            binding.stop()
          }
        },
      }
    },
  }
}
