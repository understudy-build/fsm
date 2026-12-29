import type { ChildModel } from "./activity.js"
import type { Codable, Shape, State, InferredRow } from "./author.js"
import type { None, Parallel, RowsOf } from "./child.js"
import {
  at,
  codec,
  isSchema,
  record,
  reject,
  validateSync,
  type Codec,
  type Decoded,
  type Encoder,
  type Options,
  type Path,
} from "./codec.js"
import { shape } from "./edge.js"
import { historyModels } from "./history.js"
import {
  invalid,
  snapshot as snapshotOf,
  type Fits,
  type IsVoid,
  type Snapshot,
  type StateOf,
  type Variant,
} from "./model.js"
import type { Schema } from "./schema.js"

type CanSaveDirectly<S, I> = [S] extends [I] ? true : false
type SnapshotArgs<S, I> =
  CanSaveDirectly<S, I> extends true
    ? [options?: Options<I> & Partial<Encoder<S, I>>]
    : [options: Options<I> & Encoder<S, I>]

/** A machine with the schemas that its rows declare. */
export type Described = ChildModel & {
  readonly [shape]?: ReadonlyMap<string, { readonly [shape]: Shape | undefined }>
  readonly groups?: Readonly<Record<string, { readonly names: readonly string[] }>> | undefined
}

type StateRule = Partial<Codable>
type RawStateEntry = Schema<unknown> | Codable
export type RawStates = Readonly<Record<string, RawStateEntry | undefined>>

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
export type NeedsStates<M> = None<RequiredStateKeys<M>> extends true ? false : true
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

export type SimpleStatesConfig<M> = {
  readonly [K in RequiredStateKeys<M>]: AnyStateEntry<DataAt<M, K>>
} & {
  readonly [K in OptionalStateKeys<M>]?: AnyStateEntry<DataAt<M, K>>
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
  const compiled = compileModelValidator(target as unknown as Described, opts)
  return codec(compiled.schema, { ...opts, encode: compiled.encode })
}

/** Check and encode the snapshots of one machine. */
export function compileModelValidator(
  model: Described,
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
        compileModelValidator(model as Described, { within: `${within}${name}.${region}.` })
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
