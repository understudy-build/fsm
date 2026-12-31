import type { ChildModel } from "./activity.js"
import { type Options, type Encoder, type Codec, isSchema, codec } from "./codec.js"
import { type StateOf, type Snapshot, snapshot as snapshotOf } from "./model.js"
import type { Schema } from "./schema.js"
import {
  type RequiredStateKeys,
  type DataAt,
  type AnyStateEntry,
  type OptionalStateKeys,
  type NeedsStates,
  compileModelValidator,
  type Described,
} from "./states.js"

type CanSaveDirectly<S, I> = [S] extends [I] ? true : false
type SnapshotArgs<S, I> =
  CanSaveDirectly<S, I> extends true
    ? [options?: Options<I> & Partial<Encoder<S, I>>]
    : [options: Options<I> & Encoder<S, I>]

type StateEntryCheck<D, E> = E extends {
  readonly schema: Schema<D, infer I>
  readonly encode: unknown
}
  ? { readonly schema: Schema<D, I>; readonly encode: (data: D) => I }
  : Schema<D, D>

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

export type { Codec, Restored, Saved } from "./codec.js"
