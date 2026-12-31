import type { Machine } from "./machine.js"
import type { Event, Snapshot } from "./model.js"
import {
  type Jobs,
  type Streams,
  type Branch,
  type Time,
  type Command,
  play,
  type StepCommand,
} from "./play.js"
import type { Tasks, Watches } from "./work.js"

export type Simulation<
  S extends Snapshot,
  E extends Event,
  O,
  R,
  P extends string,
  J extends Jobs,
  W extends Streams = {},
  T = {},
> = Branch<S, E, O, R, P, J, W, T, false> &
  Time & {
    readonly trace: readonly Command<Exclude<E, { type: P }>, J, W, T>[]
    readonly advance: (ms: number) => void
    readonly pause: () => void
    readonly resume: () => void
    readonly stop: () => void
  }

/** Start with one subscriber. The clock, tasks, and watches are controlled. */
export function simulate<S extends Snapshot, E extends Event, O, R, T, I, P extends E["type"]>(
  model: Machine<S, E, O, R, T, I, P>,
  history: NoInfer<Simulation<S, E, O, R, P, Tasks<S, E, T>, Watches<S, T>, T>["trace"]> = [],
): Simulation<S, E, O, R, P, Tasks<S, E, T>, Watches<S, T>, T> {
  return play(model, { history: history as readonly StepCommand[] }).view as unknown as Simulation<
    S,
    E,
    O,
    R,
    P,
    Tasks<S, E, T>,
    Watches<S, T>,
    T
  >
}
