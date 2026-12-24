import { machine, on, data, stay, type Event, type Model, type Snapshot } from "../src/index.js"
import { emit } from "../src/workflow.js"

// The outputs belong to the reviewed model. The library passes them on as they are.
type Output = { readonly _tag: string }
type Result = void | Output | readonly Output[]
type Step<D> = { run(data: D, payload: unknown): Result }["run"]
type Samples<H> = {
  [K in keyof H & string]: H[K] extends (data: never, ...args: infer P) => unknown
    ? (...args: P) => { type: K; data?: P[0] }
    : never
}
type Sample<H> = ReturnType<Samples<H>[keyof H & string]>
type Effect<R> = R extends readonly Output[] ? R[number] : Extract<R, Output>

type Expected<D, O> = { [K in keyof D]?: Readonly<D[K]> } & {
  type?: never
  $outputs?: readonly O[]
}
type Rows<D, E, O> = Record<string, [E, ...(E | Expected<D, O>)[], Expected<D, O>][]>
export type Frame = {
  row: number
  event: Event
  data: object
  outputs: readonly unknown[]
  checks: { field: string; actual: unknown; expected: unknown }[]
}
export type Run = { name: string; rows: number; play: () => Frame[] }
export type Example = { path: string; initial: object; runs: Run[] }

/** The test runner and offline inspector execute the same inputs through the same public model. */
export function suite() {
  const examples: Example[] = []
  // The source documents describe imperative updates. Keep the copying policy
  // here in the replay fixture, with one ordinary stay transition per input.
  function cases<D extends object, const H extends Record<string, Step<D>>>(
    path: string,
    { initial, steps }: { initial: D; steps: H },
  ) {
    const row = Object.fromEntries(
      Object.entries(steps).map(([name, step]) => [
        name,
        stay((current: D, payload: unknown) => {
          const data = structuredClone(current)
          const result = step(data, structuredClone(payload))
          if (result === undefined) return data
          const outputs = structuredClone(Array.isArray(result) ? result : [result]) as [Output]
          return emit(data, ...outputs)
        }),
      ]),
    )
    type State = { state: "active"; data: D }
    // A generic row hides its events, so name the model that each case replays.
    const model = machine({
      initial: { state: "active", data: initial },
      states: { active: on(data<D>, row) },
    } as never) as unknown as Model<State, Event, Output>
    // Schedules use the source's positional arguments to build events.
    const events = Object.fromEntries(
      Object.keys(steps).map((type) => [
        type,
        (...args: unknown[]) => (args.length ? { type, data: args[0] } : { type }),
      ]),
    ) as Samples<H>
    const replay = record(path, { model, events })
    return {
      runs(build: (events: Samples<H>) => Rows<D, Sample<H>, Effect<ReturnType<H[keyof H]>>>) {
        replay.runs(build)
      },
    }
  }

  function example<S extends Snapshot, E extends Event, O, R>(
    path: string,
    model: Model<S, E, O, R>,
  ) {
    return record(path, { model, events: undefined })
  }

  function record<S extends Snapshot, E extends Event, O, R, F>(
    path: string,
    { model, events }: { model: Model<S, E, O, R>; events: F },
  ) {
    type D = S["data"] & object
    const stored = (state: S) => state.data as D
    return {
      runs(build: (events: F) => Rows<D, E, O>) {
        const runs = Object.entries(build(events)).map(([name, rows]) => ({
          name,
          rows: rows.length,
          play() {
            let state = model.initial
            const frames: Frame[] = []
            for (const [row, items] of rows.entries()) {
              const label = path + " / " + name + " row " + (row + 1)
              const outputs: O[] = []
              for (const item of items) {
                if (item.type !== undefined) {
                  const step = model.attempt(state, item)
                  if (step.status !== "accepted")
                    throw new Error(label + ": " + item.type + " was " + step.status)
                  state = step
                  outputs.push(...step.outputs)
                  frames.push({
                    row,
                    event: item,
                    data: stored(state),
                    outputs: step.outputs,
                    checks: [],
                  })
                } else {
                  const frame = frames.at(-1)
                  if (
                    !frame ||
                    frame.row !== row ||
                    frame.checks.length ||
                    !Object.keys(item).length
                  )
                    throw new Error(label + ": each checkpoint needs inputs and observations")
                  for (const [field, expected] of Object.entries(item)) {
                    const actual =
                      field === "$outputs" ? outputs.slice() : stored(state)[field as keyof D]
                    frame.checks.push({ field, actual, expected })
                  }
                  outputs.length = 0
                }
              }
              if (!frames.at(-1)?.checks.length)
                throw new Error(label + ": missing final checkpoint")
            }
            return frames
          },
        }))
        examples.push({ path, initial: stored(model.initial), runs })
      },
    }
  }
  return { cases, example, examples }
}
