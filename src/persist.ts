import { observers, type ActorOf, type Observable } from "./actor.js"
import type { PersistBinding } from "./binding.js"
import { validKey, type ChildModel, type ChildPlan, type Row } from "./activity.js"
import type { StateRow } from "./author.js"
import type { ChildNames, Member, RowsOf } from "./child.js"
import { shape } from "./edge.js"
import type { Domain } from "./hierarchy.js"
import { recorded, historyModels, normalizeHistory, readHistory, withHistory } from "./history.js"
import type { Machine } from "./machine.js"
import { invalid, type StateOf, type Tagged, type Untagged, type Variant } from "./model.js"
import type { TreeOf } from "./position.js"
import {
  capture,
  encodeKey,
  tree as treeSymbol,
  type Live,
  type Node,
  type Position,
  type SnapshotTarget,
} from "./tree.js"
import type { Issue, Schema } from "./schema.js"
export type { Issue } from "./schema.js"

let encoder: TextEncoder | undefined
const treeCodec = Symbol("treeCodec")

type Ok<A> = { readonly _tag: "ok"; readonly value: A }
type Invalid =
  | { readonly _tag: "invalid"; readonly issues: readonly Issue[] }
  | { readonly _tag: "schemaError"; readonly cause: unknown }

export type Decoded<A> = Ok<A> | Invalid

/** Decode a wire value before sending it to an actor. Preserves transformations and issue paths. */
export async function decode<A>(schema: Schema<A>, input: unknown): Promise<Decoded<A>> {
  try {
    const result = await schema["~standard"].validate(input)
    return result.issues
      ? { _tag: "invalid", issues: result.issues }
      : { _tag: "ok", value: result.value }
  } catch (cause) {
    return { _tag: "schemaError", cause }
  }
}

function validateSync<A>(schema: Schema<A>, input: unknown): Decoded<A> {
  try {
    const result = schema["~standard"].validate(input)
    if (result && typeof result === "object" && "then" in result) {
      void Promise.resolve(result).catch(() => {})
      return {
        _tag: "schemaError",
        cause: new TypeError(
          "Snapshot schemas must validate synchronously. Use decode for async validation.",
        ),
      }
    }
    return result.issues
      ? { _tag: "invalid", issues: result.issues }
      : { _tag: "ok", value: result.value }
  } catch (cause) {
    return { _tag: "schemaError", cause }
  }
}

type TooLarge = { readonly _tag: "tooLarge"; readonly maxBytes: number }

export type Saved =
  | Ok<string>
  | Invalid
  | TooLarge
  | { readonly _tag: "encodeError"; readonly cause: unknown }

export type Restored<S> =
  | Ok<S>
  | Invalid
  | TooLarge
  | { readonly _tag: "invalidJSON"; readonly cause: unknown }
  | { readonly _tag: "invalidSnapshot" }
  | { readonly _tag: "wrongVersion"; readonly expected: number; readonly found: number }

export type StorageError = { readonly _tag: "storageError"; readonly cause: unknown }
export type Missing = { readonly _tag: "missing" }
export type Loaded<S> = Restored<S> | Missing | StorageError
export type Stored = Saved | StorageError
export type Removed = { readonly _tag: "ok" } | StorageError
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

export interface Snapshot<S> {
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

function isEnvelope(value: unknown): value is { readonly version: number; readonly state: unknown } {
  return pair(value, "state", "version") && isVersion(value.version)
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
      if (recorded.has(value) && keys.length === Object.keys(value).length + 1) {
        for (const prop of Object.keys(value)) {
          const desc = Object.getOwnPropertyDescriptor(value, prop)
          if (!desc?.enumerable || !("value" in desc))
            invalid(`Field "${prop}" must be a plain data property. Supply an encode function.`)
        }
        return { ...value, _history: (value as { readonly _history: unknown })._history }
      }
    }
  }
  invalid(`Cannot save field "${key}" as JSON. Supply an encode function.`)
}

function codec<S, I>(schema: Schema<S, I>, options: Options<I> & Partial<Encoder<S, I>>): Snapshot<S> {
  const { version = 1, maxBytes = 1_048_576, migrate = {}, encode } = options
  if (!isVersion(version)) throw new RangeError("version must be a non-negative safe integer")
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1)
    throw new RangeError("maxBytes must be a positive safe integer")
  const migrations = new Map<number, Schema<I>>()
  for (const [key, migration] of Object.entries(migrate)) {
    const from = Number(key)
    if (!isVersion(from) || from >= version || String(from) !== key)
      throw new RangeError(`Migration version "${key}" must be an integer between 0 and ${version - 1}`)
    migrations.set(from, migration)
  }

  const tooLarge: TooLarge = { _tag: "tooLarge", maxBytes }
  const exceedsLimit = (text: string) =>
    text.length > maxBytes ||
    (text.length * 3 > maxBytes && (encoder ??= new TextEncoder()).encode(text).length > maxBytes)

  return {
    save(state) {
      try {
        const text = JSON.stringify({ version, state: encode ? encode(state) : state }, jsonField)
        if (exceedsLimit(text)) return tooLarge
        // Check the bytes we will actually write, before committing them to storage.
        const wire: unknown = JSON.parse(text)
        if (!isEnvelope(wire)) invalid("Invalid snapshot envelope")
        const checked = validateSync(schema, wire.state)
        return checked._tag === "ok" ? { _tag: "ok", value: text } : checked
      } catch (cause) {
        return { _tag: "encodeError", cause }
      }
    },
    restore(text) {
      if (typeof text !== "string") return { _tag: "invalidSnapshot" }
      if (exceedsLimit(text)) return tooLarge
      let wire: unknown
      try {
        wire = JSON.parse(text)
      } catch (cause) {
        return { _tag: "invalidJSON", cause }
      }
      if (!isEnvelope(wire)) return { _tag: "invalidSnapshot" }
      if (wire.version === version) return validateSync(schema, wire.state)
      const migration = migrations.get(wire.version)
      if (!migration) return { _tag: "wrongVersion", expected: version, found: wire.version }
      const result = validateSync(migration, wire.state)
      return result._tag === "ok" ? validateSync(schema, result.value) : result
    },
  }
}

type RuntimeModel = ChildModel & {
  readonly [shape]?: ReadonlyMap<string, Row>
  readonly groups?: Readonly<Record<string, { readonly tags: readonly string[] }>>
}

type StateRule = {
  readonly schema?: Schema<object>
  readonly encode?: (fields: object) => object
}
type RawStateEntry =
  | Schema<object>
  | { readonly schema: Schema<object>; readonly encode: (fields: object) => object }
type RawStates = Readonly<Record<string, RawStateEntry | undefined>>

type FieldsAt<M, K extends string> = Untagged<Variant<Domain<M>, K>>
type HasOwnFields<M, K extends string> = [keyof FieldsAt<M, K>] extends [never] ? false : true
type AutoValidated<M, K extends string, T = RowsOf<M>> =
  HasOwnFields<M, K> extends false
    ? true
    : K extends keyof T
      ? T[K] extends StateRow<infer S, infer I>
        ? [S] extends [I]
          ? true
          : false
        : false
      : false
type RequiredStateKeys<M> = {
  [K in StateOf<M>["_tag"]]: AutoValidated<M, K> extends true ? never : K
}[StateOf<M>["_tag"]]
type OptionalStateKeys<M> = Exclude<StateOf<M>["_tag"], RequiredStateKeys<M>>

type StateEntryCheck<F, E> = E extends { readonly schema: Schema<F, infer I>; readonly encode: unknown }
  ? { readonly schema: Schema<F, I>; readonly encode: (fields: F) => I }
  : Schema<F, F>
type AnyStateEntry<F> =
  | Schema<F, F>
  | { readonly schema: Schema<F, any>; readonly encode: (fields: F) => any }

type StatesConfig<M, C> = {
  readonly [K in RequiredStateKeys<M>]: K extends keyof C
    ? StateEntryCheck<FieldsAt<M, K>, C[K]>
    : AnyStateEntry<FieldsAt<M, K>>
} & {
  readonly [K in OptionalStateKeys<M>]?: K extends keyof C
    ? StateEntryCheck<FieldsAt<M, K>, C[K]>
    : AnyStateEntry<FieldsAt<M, K>>
} & {
  readonly [K in Exclude<keyof C, StateOf<M>["_tag"]>]: never
}

type SimpleStatesConfig<M> = {
  readonly [K in RequiredStateKeys<M>]: AnyStateEntry<FieldsAt<M, K>>
} & {
  readonly [K in OptionalStateKeys<M>]?: AnyStateEntry<FieldsAt<M, K>>
}

function compileModelValidator(
  model: RuntimeModel,
  states?: RawStates,
): { readonly schema: Schema<Tagged>; readonly encode?: (state: Tagged) => unknown } {
  const rows = model[shape]
  const known = new Set(model.states)
  if (states) {
    for (const tag of Object.keys(states)) {
      if (!known.has(tag)) invalid(`Unknown state schema "${tag}"`)
    }
  }
  const rules = new Map<string, StateRule>()
  let hasEncoder = false
  for (const tag of model.states) {
    const override = states?.[tag]
    if (override !== undefined) {
      if (isSchema(override)) {
        rules.set(tag, { schema: override as Schema<object> })
      } else if (record(override) && isSchema(override.schema)) {
        if ("encode" in override && typeof override.encode !== "function")
          invalid(`Expected an encode function for state "${tag}"`)
        const encode = override.encode as ((fields: object) => object) | undefined
        if (encode) hasEncoder = true
        rules.set(tag, {
          schema: override.schema as Schema<object>,
          ...(encode && { encode }),
        })
      } else {
        invalid("Expected Standard Schema v1")
      }
      continue
    }
    const rowShape = rows?.get(tag)?.[shape]
    if (rowShape?.schema) {
      rules.set(tag, { schema: rowShape.schema })
    } else if (rowShape) {
      invalid(`Missing state schema "${tag}"`)
    } else {
      rules.set(tag, {})
    }
  }

  const remembered = historyModels.get(model)
  const groupTags = remembered
    ? new Map(remembered.map((name) => [name, new Set(model.groups?.[name]?.tags ?? [])]))
    : undefined

  function parseState(
    raw: unknown,
    allowed: ReadonlySet<string> | undefined,
    allowHistory: boolean,
    prefix: readonly (string | number)[] = [],
  ): Decoded<Tagged> {
    if (!record(raw) || typeof raw._tag !== "string") {
      return {
        _tag: "invalid",
        issues: [{ path: [...prefix, "_tag"], message: "Expected tagged state" }],
      }
    }
    const tag = raw._tag
    const rule = rules.get(tag)
    if (!rule || (allowed && !allowed.has(tag))) {
      return {
        _tag: "invalid",
        issues: [{ path: [...prefix, "_tag"], message: "Unknown state" }],
      }
    }
    const fields: Record<string, unknown> = Object.create(null)
    for (const key of Object.keys(raw)) {
      if (key === "_tag" || (allowHistory && groupTags && key === "_history")) continue
      fields[key] = raw[key]
    }
    let state: Tagged
    if (rule.schema) {
      const checked = validateSync(rule.schema, fields)
      if (checked._tag !== "ok") {
        if (checked._tag === "schemaError" || !prefix.length) return checked
        return {
          _tag: "invalid",
          issues: checked.issues.map((issue) => ({
            ...issue,
            path: [...prefix, ...(issue.path ?? [])],
          })),
        }
      }
      if (
        !record(checked.value) ||
        Object.hasOwn(checked.value, "_tag") ||
        (allowHistory && groupTags && Object.hasOwn(checked.value, "_history"))
      ) {
        return {
          _tag: "invalid",
          issues: [{ path: prefix, message: "Expected plain state fields without _tag" }],
        }
      }
      state = { ...checked.value, _tag: tag }
    } else {
      if (Object.keys(fields).length) {
        return {
          _tag: "invalid",
          issues: [{ path: prefix, message: `Unexpected fields for "${tag}"` }],
        }
      }
      state = { _tag: tag }
    }
    if (allowHistory && groupTags && Object.hasOwn(raw, "_history") && raw._history !== undefined) {
      if (!record(raw._history)) {
        return {
          _tag: "invalid",
          issues: [{ path: [...prefix, "_history"], message: "Expected history record" }],
        }
      }
      const saved: Record<string, Tagged> = Object.create(null)
      for (const [group, leaf] of Object.entries(raw._history)) {
        const tags = groupTags.get(group)
        if (!tags) {
          return {
            _tag: "invalid",
            issues: [
              { path: [...prefix, "_history", group], message: `Unknown history group "${group}"` },
            ],
          }
        }
        if (leaf === undefined) continue
        const parsed = parseState(leaf, tags, false, [...prefix, "_history", group])
        if (parsed._tag !== "ok") return parsed
        saved[group] = parsed.value
      }
      return { _tag: "ok", value: withHistory(state, saved) }
    }
    return { _tag: "ok", value: state }
  }

  function encodeState(state: Tagged, allowHistory: boolean): unknown {
    if (!record(state) || typeof state._tag !== "string") return state
    const rule = rules.get(state._tag)
    const hist = allowHistory && groupTags ? readHistory(state) : undefined
    let encodedHist: Record<string, unknown> | undefined
    if (hist) {
      let changed = false
      const next: Record<string, unknown> = Object.create(null)
      for (const [group, leaf] of Object.entries(hist)) {
        const encoded = encodeState(leaf, false)
        if (encoded !== leaf) changed = true
        next[group] = encoded
      }
      if (changed) encodedHist = next
    }
    if (!rule?.encode && !encodedHist) return state
    let base: Record<string, unknown>
    if (rule?.encode) {
      const fields: Record<string, unknown> = Object.create(null)
      for (const key of Object.keys(state)) {
        if (key === "_tag" || (allowHistory && groupTags && key === "_history")) continue
        fields[key] = (state as Record<string, unknown>)[key]
      }
      base = { _tag: state._tag, ...rule.encode(fields) }
    } else {
      base = { ...state }
    }
    if (hist) return { ...base, _history: encodedHist ?? hist }
    return base
  }

  const schema: Schema<Tagged> = {
    "~standard": {
      version: 1,
      validate(input) {
        const result = parseState(input, undefined, true)
        if (result._tag === "schemaError") throw result.cause
        return result
      },
    },
  }
  return hasEncoder ? { schema, encode: (state) => encodeState(state, true) } : { schema }
}

type ModelSnapshotOptions<M, C> = Options &
  ([RequiredStateKeys<M>] extends [never]
    ? { readonly states?: StatesConfig<M, C> }
    : { readonly states: StatesConfig<M, C> })

/** Construct a storage-independent, versioned JSON codec from a machine or Standard Schema. */
export function snapshot<S extends Tagged, I>(
  schema: Schema<S, I>,
  ...args: SnapshotArgs<NoInfer<S>, NoInfer<I>>
): Snapshot<S>
export function snapshot<const M extends ChildModel, const C extends Record<string, unknown> = {}>(
  model: M,
  ...args: [RequiredStateKeys<NoInfer<M>>] extends [never]
    ? [options?: ModelSnapshotOptions<NoInfer<M>, C>]
    : [options: ModelSnapshotOptions<NoInfer<M>, C>]
): Snapshot<StateOf<M>>
export function snapshot(
  target: Schema<any, any> | ChildModel,
  options?: (Options & Partial<Encoder<any, any>> & { readonly states?: Record<string, any> }) | null,
): Snapshot<any> {
  const opts = options ?? {}
  if (isSchema(target)) return codec(target, opts)
  const compiled = compileModelValidator(target as unknown as RuntimeModel, opts.states)
  return codec(compiled.schema, { ...opts, ...(compiled.encode && { encode: compiled.encode }) })
}

type Path = readonly (string | number)[]
type Exits = ChildPlan["members"][number]["done"]

function left(plan: ChildPlan, node: Node) {
  const { done } = plan.members[0]!
  const tag = node.state._tag
  return (
    node.completion !== "refused" &&
    Object.hasOwn(done, tag) &&
    done[tag]!.every(({ to }) => to !== null && !plan.keeps(to))
  )
}

type TreeNodeConfig = {
  readonly state?: Schema<Tagged>
  readonly states?: RawStates
  readonly children?: Readonly<Record<string, TreeNodeConfig | undefined>>
}

type HasRequiredTreeConfig<M> =
  M extends Machine<infer _S, infer _E, infer _O, infer _R, infer T, infer _I, infer _P>
    ? [RequiredStateKeys<M>] extends [never]
      ? [RequiredTreeChildren<T>] extends [never]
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
  | { readonly state: Schema<StateOf<M>>; readonly states?: never }
  | ([RequiredStateKeys<M>] extends [never]
      ? { readonly state?: never; readonly states?: SimpleStatesConfig<M> }
      : { readonly state?: never; readonly states: SimpleStatesConfig<M> })

type TreeSchemaNode<M> = TreeStatePart<M> & ChildConfigs<RowsOf<M>>

type NodeParser = {
  readonly parse: (input: unknown, path: Path) => Decoded<Node>
  readonly encode?: (node: Node) => Node
}

// Bind every descendant once, including rows that are inactive in the initial state.
function parser(
  model: RuntimeModel,
  { config, done }: { config?: TreeNodeConfig | undefined; done?: Exits },
): NodeParser {
  let stateSchema: Schema<Tagged>
  let stateEncode: ((state: Tagged) => unknown) | undefined
  if (config?.state !== undefined) {
    if (!isSchema(config.state)) invalid("Expected Standard Schema v1")
    stateSchema = config.state
  } else {
    const compiled = compileModelValidator(model, config?.states)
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
    const fail = (message: string, field: string[] = []): Invalid => ({
      _tag: "invalid",
      issues: [{ path: [...path, ...field], message }],
    })
    if (
      !record(input) ||
      !Object.hasOwn(input, "state") ||
      !Object.hasOwn(input, "children") ||
      !record(input.children)
    )
      return fail("Expected state and children")
    if (input.completion === "pending") return fail("Parent did not accept child completion")
    const refused = input.completion === "refused"
    if (Object.keys(input).length !== (refused ? 3 : 2)) return fail("Expected state and children")
    const checked = validateSync(stateSchema, input.state)
    if (checked._tag !== "ok")
      return checked._tag === "schemaError"
        ? checked
        : {
            _tag: "invalid",
            issues: checked.issues.map((issue) => ({
              ...issue,
              path: [...path, "state", ...(issue.path ?? [])],
            })),
          }
    const state = historyModels.has(model) ? normalizeHistory(checked.value) : checked.value
    if (!model.states.includes(state._tag)) return fail("Unknown state", ["state", "_tag"])
    const children: Record<string, Node | Record<string, Node>> = Object.create(null)
    const names = new Set(Object.keys(input.children))
    const targets = done && Object.hasOwn(done, state._tag) ? done[state._tag] : undefined
    // Only a mapper can refuse. Restoring must never replay it to recover a reason.
    if (refused && !targets?.some((target) => target.mapped))
      return fail("Unexpected child refusal", ["completion"])
    if (!targets)
      for (const plan of plans) {
        if (!plan.from.has(state._tag)) continue
        if (plan.when && !plan.when(state)) continue
        if (plan.keys) {
          const member = plan.members[0]!
          const { name, parse: parseChild } = member
          const expected = new Set<string>()
          for (const id of plan.keys(state)) {
            if (!validKey(id))
              return fail("Work keys must be strings, finite numbers or bigints", ["children", name])
            expected.add(encodeKey(id))
          }
          if (!expected.size && !names.has(name)) continue
          if (!names.delete(name)) return fail("Missing child", ["children", name])
          const raw = input.children[name]
          if (!record(raw)) return fail("Expected keyed children", ["children", name])
          const parsedMap: Record<string, Node> = Object.create(null)
          const rawKeys = new Set(Object.keys(raw))
          for (const key of expected) {
            if (!rawKeys.delete(key)) return fail("Missing child", ["children", name, key])
            const result = parseChild(raw[key], [...path, "children", name, key])
            if (result._tag !== "ok") return result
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
          const result = parseChild(input.children[name], [...path, "children", name])
          if (result._tag !== "ok") return result
          children[name] = result.value
          if (Object.hasOwn(childDone, result.value.state._tag)) completed++
        }
        if (completed === plan.members.length) {
          const first = plan.members[0]!
          if (left(plan, children[first.name] as Node))
            return fail("Completion already left this visit", ["children", first.name])
        }
      }
    for (const name of names) return fail("Inactive child", ["children", name])
    return {
      _tag: "ok",
      value: { state, children, ...(refused && { completion: "refused" as const }) },
    }
  }

  if (!stateEncode && !childHasEncoder) return { parse }
  const encodeNode = (node: Node): Node => {
    const nextState = stateEncode ? (stateEncode(node.state) as Tagged) : node.state
    let nextChildren = node.children
    if (childHasEncoder) {
      const encoded: Record<string, Node | Record<string, Node>> = Object.create(null)
      for (const [name, entry] of Object.entries(node.children)) {
        const enc = childEncoders.get(name)
        if (!enc) {
          encoded[name] = entry
        } else if (record(entry) && Object.hasOwn(entry, "state") && Object.hasOwn(entry, "children")) {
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
    return { ...node, state: nextState, children: nextChildren }
  }
  return { parse, encode: encodeNode }
}

export interface Tree<M> {
  readonly save: (target: ActorOf<M> | TreeOf<M>) => Saved
  readonly restore: (text: unknown) => Restored<Position<StateOf<M>, RowsOf<M>>>
}

/** Validate a whole declared tree as one versioned envelope. Work restarts on entry. */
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
        if (result._tag === "schemaError") throw result.cause
        return result
      },
    },
  }
  const store = codec(schema, { ...options, ...(encode && { encode }) })
  const result = {
    save: (target: SnapshotTarget) => store.save(capture(target)),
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

export interface SyncPersister<Target, S, App, State extends Tagged = Tagged, Rows = any> {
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

export interface AsyncPersister<Target, S, App, State extends Tagged = Tagged, Rows = any> {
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
  if (!map) return false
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

function watchActor(
  app: Observable<Tagged> & Partial<Live>,
  isTree: boolean,
  onCommit: (target: unknown) => void,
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
  function onState(state?: Tagged) {
    if (!state) return detach()
    if (isTree) {
      if (!isTreeBusy(app as Live)) onCommit(app)
    } else {
      onCommit(state)
    }
  }
  waiters.add(onState)
  if (isTree) {
    const branch = app.children?.[treeSymbol]
    if (branch) {
      const onTree = () => {
        if (active && !isTreeBusy(app as Live)) onCommit(app)
      }
      branch.hooks.add(onTree)
      unlisten = () => branch.hooks.delete(onTree)
    }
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
export function persister<S extends Tagged>(
  storage: SyncStorage,
  codec: Snapshot<S>,
  options?: PersisterOptions,
): SyncPersister<S, S, Observable<S>, S>
export function persister(
  storage: SyncStorage,
  codec: Snapshot<any> | Tree<any>,
  options?: PersisterOptions,
): SyncPersister<any, any, any, any, any> {
  const isTree = Boolean((codec as unknown as Record<PropertyKey, unknown>)[treeCodec])
  const onError = options?.onError
  function load(key: string): Loaded<unknown> {
    let raw: string | null
    try {
      raw = storage.getItem(key)
    } catch (cause) {
      return { _tag: "storageError", cause }
    }
    if (raw === null || raw === undefined) return { _tag: "missing" }
    return codec.restore(raw)
  }
  function save(key: string, target: unknown): Stored {
    const saved = (codec.save as (value: unknown) => Saved)(target)
    if (saved._tag !== "ok") return saved
    try {
      storage.setItem(key, saved.value)
      return saved
    } catch (cause) {
      return { _tag: "storageError", cause }
    }
  }
  function attach(app: Observable<Tagged>, key: string) {
    return watchActor(app, isTree, (target) => {
      const result = save(key, target)
      if (result._tag !== "ok") onError?.(result)
    })
  }
  return {
    load,
    save,
    remove(key) {
      try {
        storage.removeItem?.(key)
        return { _tag: "ok" }
      } catch (cause) {
        return { _tag: "storageError", cause }
      }
    },
    attach,
    bind(key) {
      return {
        key,
        load() {
          const loaded = load(key)
          if (loaded._tag !== "ok") return undefined
          return isTree
            ? { restore: loaded.value as Position<Tagged, unknown> }
            : { initial: loaded.value as Tagged }
        },
        attach: (app) => attach(app, key),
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
export function asyncPersister<S extends Tagged>(
  storage: AsyncStorage,
  codec: Snapshot<S>,
  options?: AsyncPersisterOptions,
): AsyncPersister<S, S, Observable<S>, S>
export function asyncPersister(
  storage: AsyncStorage,
  codec: Snapshot<any> | Tree<any>,
  options?: AsyncPersisterOptions,
): AsyncPersister<any, any, any, any, any> {
  const throttleMs = options?.throttleMs ?? 0
  if (typeof throttleMs !== "number" || !Number.isFinite(throttleMs) || throttleMs < 0)
    throw new RangeError("throttleMs must be a finite non-negative number")
  const isTree = Boolean((codec as unknown as Record<PropertyKey, unknown>)[treeCodec])
  const onError = options?.onError
  function attach(app: Observable<Tagged>, key: string): AsyncBinding {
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
          onError?.({ _tag: "storageError", cause })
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

    const detach = watchActor(app, isTree, (target) => {
      const saved = (codec.save as (value: unknown) => Saved)(target)
      if (saved._tag !== "ok") {
        onError?.(saved)
        return
      }
      queued = saved.value
      if (!inFlight && !timer) pump()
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
        return { _tag: "storageError", cause }
      }
      if (raw === null || raw === undefined) return { _tag: "missing" }
      return codec.restore(raw)
    },
    async save(key, target) {
      const saved = (codec.save as (value: unknown) => Saved)(target)
      if (saved._tag !== "ok") return saved
      try {
        await storage.setItem(key, saved.value)
        return saved
      } catch (cause) {
        return { _tag: "storageError", cause }
      }
    },
    async remove(key) {
      try {
        await storage.removeItem?.(key)
        return { _tag: "ok" }
      } catch (cause) {
        return { _tag: "storageError", cause }
      }
    },
    attach,
    bind(key) {
      return {
        key,
        attach(app) {
          const binding = attach(app, key)
          return () => {
            void binding.flush()
            binding.stop()
          }
        },
      }
    },
  }
}
