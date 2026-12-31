import { structuralKey } from "./key.js"
import { type Snapshot, type Event, type Model, type Input, toEvent, snapshot } from "./model.js"
import { type StateKey, identity } from "./traversal.js"

// Lexicographic successor of a multiset permutation. Each run of equal indices
// represents one ordered feed, so no permutations within a feed are generated.
function advanceOrder(order: number[]) {
  let i = order.length - 2
  while (i >= 0 && order[i]! >= order[i + 1]!) i--
  if (i < 0) return false
  let j = order.length - 1
  while (order[j]! <= order[i]!) j--
  ;[order[i], order[j]] = [order[j]!, order[i]!]
  for (let l = i + 1, r = order.length - 1; l < r; l++, r--) {
    ;[order[l], order[r]] = [order[r]!, order[l]!]
  }
  return true
}

type Observation<S, O, R> = S & {
  readonly outputs: readonly O[]
  readonly refusals: readonly R[]
}
type Witness<S, E, O, R> = Observation<S, O, R> & { readonly trace: readonly E[] }
export type Interleavings<S, E, O, R> = { readonly schedules: number; readonly steps: number } & (
  | { readonly status: "same"; readonly first: Witness<S, E, O, R> }
  | {
      readonly status: "different"
      readonly first: Witness<S, E, O, R>
      readonly other: Witness<S, E, O, R>
    }
  | { readonly status: "limited"; readonly reason: "maxSchedules" | "maxSteps" }
  | { readonly status: "crashed"; readonly trace: readonly E[]; readonly cause: unknown }
)

/** Compare every legal merge of ordered event sources. Stop at the first differing outcome.
 * Supply observe to compare only what the caller can see. Includes fixed setup and follow-up. */
export function interleave<S extends Snapshot, E extends Event, O, R>(
  model: Model<S, E, O, R>,
  options: {
    readonly before?: readonly NoInfer<Input<E>>[]
    readonly lanes: readonly (readonly NoInfer<Input<E>>[])[]
    readonly after?: readonly NoInfer<Input<E>>[]
    /** Compare states by name and key while still comparing outputs and refusals. */
    readonly key?: StateKey<S>
    /** Replace the entire comparison, including the state key. */
    readonly observe?: (result: Observation<S, O, R>) => unknown
    readonly maxSchedules?: number
    readonly maxSteps?: number
  },
): Interleavings<S, E, O, R> {
  const {
    before = [],
    lanes,
    after = [],
    observe,
    key,
    maxSchedules = 10000,
    maxSteps = 100000,
  } = options
  for (const [name, n] of Object.entries({ maxSchedules, maxSteps })) {
    if (!Number.isSafeInteger(n) || n < 0) throw new RangeError(`Invalid ${name} bound: ${n}`)
  }
  let steps = 0,
    schedules = 0
  const length = lanes.reduce((n, lane) => n + lane.length, before.length + after.length)
  if (length > maxSteps) return { status: "limited", reason: "maxSteps", schedules, steps }
  const feeds = lanes.filter((lane) => lane.length)
  const order = feeds.flatMap((lane, index) => lane.map(() => index))
  function* schedule() {
    yield* before
    const next = feeds.map(() => 0)
    for (const lane of order) {
      const offset = next[lane]!
      yield feeds[lane]![offset]!
      next[lane] = offset + 1
    }
    yield* after
  }
  let first: Witness<S, E, O, R> | undefined, baseline: string | undefined
  do {
    if (schedules === maxSchedules)
      return { status: "limited", reason: "maxSchedules", schedules, steps }
    if (steps + length > maxSteps)
      return { status: "limited", reason: "maxSteps", schedules, steps }
    const trace: E[] = []
    const outputs: O[] = []
    const refusals: R[] = []
    let state = model.initial
    for (const input of schedule()) {
      const event = toEvent<E>(input)
      trace.push(event)
      steps++
      try {
        const result = model.attempt(state, event)
        if (result.status === "accepted") {
          state = snapshot<S>(result)
          for (const effect of result.outputs) outputs.push(effect)
        } else if (result.status === "refused") refusals.push(result.reason)
      } catch (cause) {
        return { status: "crashed", cause, trace, schedules, steps }
      }
    }
    schedules++
    const result = { ...state, outputs, refusals }
    let outcome: string
    try {
      outcome = structuralKey(
        observe ? observe(result) : { state: identity(state, key), outputs, refusals },
      )
    } catch (cause) {
      return { status: "crashed", cause, trace, schedules, steps }
    }
    if (!first) {
      first = { ...result, trace }
      baseline = outcome
    } else if (outcome !== baseline)
      return { status: "different", first, other: { ...result, trace }, schedules, steps }
  } while (advanceOrder(order))
  return { status: "same", first, schedules, steps }
}
