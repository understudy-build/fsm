import type { Provider } from "./activity.js"
import { loan } from "./borrow.js"
import { type IsAny, invalid } from "./model.js"
import { type Settings, type Options, type Operation, request, bindTask } from "./request.js"
import type { Resource } from "./resource.js"
import type { Running } from "./resourceRun.js"
import { implementation } from "./service.js"
import type { Request } from "./task.js"
import type { Route } from "./to.js"
import type { Task } from "./work.js"

// An untyped parameter must not erase the other services' requirements.
// Use the input key as the inference site. The spec itself depends on this
// parameter when TypeScript checks an inline key or when callback.
type Parameter<K, I> = IsAny<K, I> extends true ? unknown : I
type SelectedInput<K extends string, I> = Record<K, Parameter<K, I>>
// A widened string guarantees no field.
type Selection<K extends string, I, R> = Settings<NoInfer<SelectedInput<K, I>>, R> & {
  readonly input: {} extends Record<K, 1> ? never : K
}
type ServiceInput<S, I, K extends keyof S> = unknown extends S
  ? I
  : NoInfer<[K] extends [never] ? S : S[K]>

// TypeScript checks a nested to() while a plain row's data is still never. Only a service that takes the whole state can
// supply that type. Check for input before inferring its key from the spec.
type Whole<S, K, I> = [S] extends [never]
  ? Parameter<K, I>
  : unknown extends S
    ? Parameter<K, I>
    : S

// A list of branches also has a map method. Give a single route its own context so
// TypeScript can infer the service result before checking the mapper's parameters.
type Mapped<S, V, D> = Options<S> & {
  readonly done: Route<S, V, string | null, D>
  readonly each?: never
  readonly by?: never
  readonly match?: never
}

// On an invalid call TypeScript keeps the partial spec. Leave a missing
// failure route unreachable so only run() reports it, not the whole machine.
type RunSpec<R> = (unknown extends R
  ? unknown
  : R extends { fail: unknown }
    ? R
    : R & { readonly fail: never }) &
  Provider<{ bound: true }>

// Infer the resource from the argument alone. Otherwise this overload also changes
// how ordinary runs infer the data of an undeclared destination state.
/** Wait for the resource and run a request for this visit. */
export function run<N extends string, V, K>(source: Resource<N, V, K>): NoInfer<Running<N, V, K>>
// Keep S visible in the return type so on(data<T>, ...) can supply it before
// TypeScript checks an inline service. Otherwise I comes from the function.
/** Bind an async service. A mapper in `done` or `match` knows its result, even of an inline service. */
export function run<S, I, V, const D, const R, const K extends keyof S & string = never>(
  run: Task<ServiceInput<S, I, K>, V>,
  spec: Settings<S, R> &
    (
      | (Mapped<NoInfer<Whole<S, K, I>>, V, D> & { readonly input?: never })
      | (Mapped<NoInfer<S>, V, D> & { readonly input: string })
    ) &
    (R extends { input: unknown } ? { readonly input: K & keyof S } : unknown),
): Request<S & (unknown extends S ? Parameter<K, I> : unknown), V, RunSpec<R>>
/** Use the state as the service input. Without a declaration, its parameter supplies the state type. */
export function run<
  S,
  I,
  V,
  const R,
  const M,
  const B extends string = never,
  const K extends keyof S & string = never,
>(
  run: Task<ServiceInput<S, I, K>, V>,
  spec: Settings<S, R> &
    Operation<NoInfer<Whole<S, K, I>>, V, R, M, B> & {
      readonly input?: K
    },
): Request<S & (unknown extends S ? Parameter<K, I> : unknown), V, RunSpec<R>>
/** With a named input, the mapper still receives the whole state. */
export function run<I, V, const K extends string, const D, const R>(
  run: Task<I, V>,
  spec: Selection<K, I, R> & Mapped<NoInfer<SelectedInput<K, I>>, V, D>,
): Request<SelectedInput<K, I>, V, RunSpec<R>>
/** A named input requires that field on the state. */
export function run<I, V, const K extends string, const R, const M, const B extends string = never>(
  run: Task<I, V>,
  // TypeScript reports the last overload on failure. Check fail before input
  // and keep a whole-state mapper valid when no key was supplied.
  spec: Operation<NoInfer<string extends K ? Parameter<K, I> : SelectedInput<K, I>>, V, R, M, B> &
    Selection<K, I, R>,
): Request<SelectedInput<K, I>, V, RunSpec<R>>
export function run(
  source: Task<never, unknown> | Resource<string, unknown, unknown>,
  spec?: unknown,
): unknown {
  if (typeof source !== "function") {
    if (source?.[loan]) return source[loan].run(source.name, { request, bindTask })
    invalid("Expected a function or resource")
  }
  return request(spec, { bind: bindTask, service: { [implementation]: source } })
}
