import type { ActorOf } from "./actor.js"
import type { ChildModel } from "./activity.js"
import type { ChildNames, Member, RowsOf } from "./child.js"
import type { StateOf } from "./model.js"
import { capture, type Live, type Node, type Position } from "./tree.js"
import type { Tagged } from "./model.js"
import type { Issue, Schema } from "./schema.js"
export type { Issue } from "./schema.js"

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

type Options<I> = {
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
  readonly save: (state: S) => Promise<Saved>
  readonly restore: (text: unknown) => Promise<Restored<S>>
}

function isVersion(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
}

function isEnvelope(value: unknown): value is { readonly version: number; readonly state: unknown } {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length === 2 &&
    Object.hasOwn(value, "state") &&
    Object.hasOwn(value, "version") &&
    "version" in value &&
    isVersion(value.version)
  )
}

// Reject values JSON.stringify silently drops or changes. Rich states can supply an encoder.
function jsonField(this: object, key: string, value: unknown): unknown {
  const field = Object.getOwnPropertyDescriptor(this, key)
  if (!field?.enumerable || !("value" in field) || !Object.is(field.value, value)) {
    throw new TypeError(`Field "${key}" must be a plain data property. Supply an encode function.`)
  }
  if (value === null || typeof value === "string" || typeof value === "boolean") return value
  if (typeof value === "number" && Number.isFinite(value) && !Object.is(value, -0)) return value
  if (typeof value === "object") {
    const prototype = Object.getPrototypeOf(value)
    const keys = Reflect.ownKeys(value)
    if (Array.isArray(value)) {
      // The one non-index own property is length. The replacer visits holes too.
      if (keys.length === value.length + 1) return value
    } else if (
      (prototype === null || prototype === Object.prototype) &&
      keys.length === Object.keys(value).length
    )
      return value
  }
  throw new TypeError(`Cannot save field "${key}" as JSON. Supply an encode function.`)
}

/** Construct a storage-independent, versioned JSON codec. Creation rejects invalid configuration. */
export function snapshot<S extends Tagged, I>(
  schema: Schema<S, I>,
  ...args: SnapshotArgs<NoInfer<S>, NoInfer<I>>
): Snapshot<S> {
  return codec(schema, args[0] ?? {})
}

function codec<S, I>(schema: Schema<S, I>, options: Options<I> & Partial<Encoder<S, I>>): Snapshot<S> {
  const { version = 1, maxBytes = 1_048_576, migrate = {}, encode } = options
  if (!isVersion(version)) throw new RangeError("version must be a non-negative safe integer")
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1)
    throw new RangeError("maxBytes must be a positive safe integer")
  const migrations = new Map<number, Schema<I>>()
  for (const [key, migration] of Object.entries(migrate)) {
    const from = Number(key)
    if (!isVersion(from) || from >= version || String(from) !== key) {
      throw new RangeError(`Migration version "${key}" must be an integer between 0 and ${version - 1}`)
    }
    migrations.set(from, migration)
  }

  const tooLarge: TooLarge = { _tag: "tooLarge", maxBytes }
  const exceedsLimit = (text: string) =>
    text.length > maxBytes ||
    (text.length * 3 > maxBytes && new TextEncoder().encode(text).length > maxBytes)

  return {
    async save(state) {
      try {
        const text = JSON.stringify({ version, state: encode ? encode(state) : state }, jsonField)
        if (exceedsLimit(text)) return tooLarge
        // Check the bytes we will actually write, before committing them to storage.
        const wire: unknown = JSON.parse(text)
        if (!isEnvelope(wire)) throw new TypeError("Invalid snapshot envelope")
        const checked = await decode(schema, wire.state)
        return checked._tag === "ok" ? { _tag: "ok", value: text } : checked
      } catch (cause) {
        return { _tag: "encodeError", cause }
      }
    },
    async restore(text) {
      if (typeof text !== "string") return { _tag: "invalidSnapshot" }
      if (exceedsLimit(text)) return tooLarge
      let wire: unknown
      try {
        wire = JSON.parse(text)
      } catch (cause) {
        return { _tag: "invalidJSON", cause }
      }
      if (!isEnvelope(wire)) return { _tag: "invalidSnapshot" }
      if (wire.version === version) return decode(schema, wire.state)
      const migration = migrations.get(wire.version)
      if (!migration) return { _tag: "wrongVersion", expected: version, found: wire.version }
      const result = await decode(migration, wire.state)
      return result._tag === "ok" ? decode(schema, result.value) : result
    },
  }
}

type Schemas<M, T = RowsOf<M>> = { readonly state: Schema<StateOf<M>> } & ([ChildNames<T>] extends [
  never,
]
  ? { readonly children?: never }
  : { readonly children: { readonly [N in ChildNames<T>]: Schemas<Member<T, N>> } })
type Validators = {
  readonly state: Schema<Tagged>
  readonly children?: Record<string, Validators>
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

type Path = readonly (string | number)[]
type Parser = (input: unknown, path: Path) => Promise<Decoded<Node>>

// Bind every descendant once, including rows that are inactive in the initial state.
function parser(
  model: ChildModel,
  { schemas, done }: { schemas: Validators; done?: Readonly<Record<string, string>> },
): Parser {
  const { state: schema, children } = schemas
  const standard = schema?.["~standard"]
  if (standard?.version !== 1 || typeof standard.validate !== "function")
    throw new TypeError("Expected Standard Schema v1")
  const available = new Map(Object.entries(children ?? {}))
  const plans = model.plans
    .filter((plan) => plan.kind === "child")
    .map((plan) => ({
      from: plan.from,
      keeps: plan.keeps,
      members: plan.members.map(({ name, model, done }) => {
        const child = available.get(name)
        if (!child) throw new TypeError(`Missing child schema "${name}"`)
        available.delete(name)
        return { name, done, parse: parser(model, { schemas: child, done }) }
      }),
    }))
  for (const name of available.keys()) throw new TypeError(`Unknown child schema "${name}"`)

  return async (input, path) => {
    const invalid = (message: string, field: string[] = []): Invalid => ({
      _tag: "invalid",
      issues: [{ path: [...path, ...field], message }],
    })
    if (!record(input)) return invalid("Expected state and children")
    if (input.pending === true) return invalid("Parent did not accept child completion")
    if (
      Object.keys(input).length !== 2 ||
      !Object.hasOwn(input, "state") ||
      !Object.hasOwn(input, "children") ||
      !record(input.children)
    )
      return invalid("Expected state and children")
    const checked = await decode(schema, input.state)
    if (checked._tag === "schemaError") return checked
    if (checked._tag === "invalid")
      return {
        _tag: "invalid",
        issues: checked.issues.map((issue) => ({
          ...issue,
          path: [...path, "state", ...(issue.path ?? [])],
        })),
      }
    const state = checked.value
    if (!model.states.includes(state._tag)) return invalid("Unknown state", ["state", "_tag"])
    const children: Record<string, Node> = Object.create(null)
    const names = new Set(Object.keys(input.children))
    if (!done || !Object.hasOwn(done, state._tag))
      for (const plan of plans) {
        if (!plan.from.has(state._tag)) continue
        let completed = 0
        for (const { name, done, parse } of plan.members) {
          if (!names.delete(name)) return invalid("Missing child", ["children", name])
          const result = await parse(input.children[name], [...path, "children", name])
          if (result._tag !== "ok") return result
          children[name] = result.value
          if (Object.hasOwn(done, result.value.state._tag)) completed++
        }
        if (completed === plan.members.length) {
          const first = plan.members[0]!
          const target = first.done[children[first.name]!.state._tag]!
          if (!plan.keeps(target))
            return invalid("Completion already left this visit", ["children", first.name])
        }
      }
    for (const name of names) return invalid("Inactive child", ["children", name])
    return { _tag: "ok", value: { state, children } }
  }
}

export interface Tree<M> {
  readonly save: (app: ActorOf<M>) => Promise<Saved>
  readonly restore: (text: unknown) => Promise<Restored<Position<StateOf<M>, RowsOf<M>>>>
}

/** Validate a whole declared tree as one versioned envelope. Work restarts on entry. */
export function tree<const M extends ChildModel>(
  model: M,
  options: Schemas<NoInfer<M>> & Options<Node>,
): Tree<M>
export function tree(model: ChildModel, options: Validators & Options<Node>): unknown {
  const parse = parser(model, { schemas: options })
  const schema: Schema<Node, Node> = {
    "~standard": {
      version: 1,
      async validate(input) {
        const result = await parse(input, [])
        if (result._tag === "schemaError") throw result.cause
        return result
      },
    },
  }
  const store = codec(schema, options)
  return {
    save: (app: Live) => store.save(capture(app)),
    restore: store.restore,
  }
}
