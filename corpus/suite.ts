import { emit } from "../src/output.js"
import { machine, stay, type Model, type Tagged } from "../src/index.js"

type Result = void | Tagged | readonly Tagged[]
type Step<D> = { run(data: D, payload: unknown): Result }["run"]
type Input = Tagged & { payload?: unknown }
type Samples<H> = {
  [K in keyof H & string]: H[K] extends (data: never, ...args: infer P) => unknown
    ? (...args: P) => { _tag: K; payload?: P[0] }
    : never
}
type Sample<H> = ReturnType<Samples<H>[keyof H & string]>
type Effect<R> = R extends readonly Tagged[] ? R[number] : Extract<R, Tagged>

type Expected<D, O> = { [K in keyof D]?: Readonly<D[K]> } & { _tag?: never; $outputs?: readonly O[] }
type Rows<D, E, O> = Record<string, [E, ...(E | Expected<D, O>)[], Expected<D, O>][]>
export type Frame = {
  row: number
  event: Tagged
  data: object
  outputs: readonly Tagged[]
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
    type State = { _tag: "active"; data: D }
    const row = Object.fromEntries(
      Object.entries(steps).map(([name, step]) => [
        name,
        stay((current: State, event: Input) => {
          const data = structuredClone(current.data)
          const result = step(data, structuredClone(event.payload))
          return result === undefined ? { data } : emit({ data }, structuredClone(result))
        }),
      ]),
    )
    const model = machine<{ state: State; event: Input; output: Tagged }>()({
      initial: { _tag: "active", data: initial },
      states: { active: row },
    })
    // Schedules use the source's positional arguments to build tagged events.
    const events = Object.fromEntries(
      Object.keys(steps).map((_tag) => [
        _tag,
        (...args: unknown[]) => (args.length ? { _tag, payload: args[0] } : { _tag }),
      ]),
    ) as Samples<H>
    const replay = record(path, { model, data: (state) => state.data, events })
    return {
      runs(build: (events: Samples<H>) => Rows<D, Sample<H>, Effect<ReturnType<H[keyof H]>>>) {
        replay.runs(build)
      },
    }
  }

  function example<S extends Tagged, E extends Tagged, O extends Tagged, R>(
    path: string,
    model: Model<S, E, O, R>,
  ) {
    return record(path, { model, data: ({ _tag, ...fields }) => fields, events: undefined })
  }

  function record<S extends Tagged, D extends object, E extends Tagged, O extends Tagged, R, F>(
    path: string,
    { model, data, events }: { model: Model<S, E, O, R>; data: (state: S) => D; events: F },
  ) {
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
                if (item._tag !== undefined) {
                  const step = model.attempt(state, item)
                  if (step._tag !== "accepted")
                    throw new Error(label + ": " + item._tag + " was " + step._tag)
                  state = step.state
                  outputs.push(...step.outputs)
                  frames.push({
                    row,
                    event: item,
                    data: data(state),
                    outputs: step.outputs,
                    checks: [],
                  })
                } else {
                  const frame = frames.at(-1)
                  if (!frame || frame.row !== row || frame.checks.length || !Object.keys(item).length)
                    throw new Error(label + ": each checkpoint needs inputs and observations")
                  for (const [field, expected] of Object.entries(item)) {
                    const actual =
                      field === "$outputs" ? outputs.slice() : data(state)[field as keyof D]
                    frame.checks.push({ field, actual, expected })
                  }
                  outputs.length = 0
                }
              }
              if (!frames.at(-1)?.checks.length) throw new Error(label + ": missing final checkpoint")
            }
            return frames
          },
        }))
        examples.push({ path, initial: data(model.initial), runs })
      },
    }
  }
  return { cases, example, examples }
}
