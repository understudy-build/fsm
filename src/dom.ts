import {
  observe,
  own,
  type Source,
  type Viewed,
  type Checked,
  type Omitted,
  type MachineView,
  type OwnOptions,
} from "./binding.js"
import { deferred as delay, follow, sample, intrinsic, source as read, view } from "./dom/bind.js"
import type { Machine } from "./machine.js"
import type { Event, Snapshot } from "./model.js"

export { type Source } from "./binding.js"
export { afterCommit } from "./dom/commit.js"
export {
  element,
  elements,
  type Address,
  type ElementRef,
  type ElementRefs,
} from "./dom/element.js"
export { onDispose } from "./dom/owner.js"
export { Fragment } from "./dom/jsx-runtime.js"
export { batch } from "./dom/transaction.js"
export { mount } from "./dom/structure.js"

/** Show the initial value immediately and prepare later values in interruptible slices. */
export const deferred: <T>(value: T) => T = /* @__PURE__ */ intrinsic(delay)

export const source: <V>(input: Source<V>) => V = /* @__PURE__ */ intrinsic(
  <V>(input: () => Source<V>) => follow(input, sample),
)

/** Borrow an actor without stopping it on disposal. */
export const actor: <V>(app: Viewed<V>) => V = /* @__PURE__ */ intrinsic(
  <V>(app: () => Viewed<V>) => follow(app, (session) => sample(view(observe(session)))),
)

/** Create one actor per component. Disposal stops all its work. */
declare function create<
  S extends Snapshot,
  E extends Event,
  O,
  R,
  T,
  I,
  P extends E["type"],
  const C extends object = never,
>(
  model: Machine<S, E, O, R, T, I, P>,
  options: Checked<C, S, T, O, OwnOptions<S, E, O, T>, "persist">,
): MachineView<S, Exclude<E, { type: P }>, T>
declare function create<
  S extends Snapshot,
  E extends Event,
  O,
  R,
  T,
  I,
  P extends E["type"],
  A extends readonly unknown[],
>(
  model: Machine<S, E, O, R, T, I, P>,
  ...options: Omitted<A, T, O, OwnOptions<S, E, O, T>>
): MachineView<S, Exclude<E, { type: P }>, T>
const ownView = <S extends Snapshot, E extends Event, O, R, T, I, P extends E["type"]>(
  model: Machine<S, E, O, R, T, I, P>,
  options?: OwnOptions<S, E, O, T>,
): (() => MachineView<S, Exclude<E, { type: P }>, T>) =>
  read(view(own<S, E, O, R, T, I, P>(model, options)))

export const machine: typeof create = /* @__PURE__ */ intrinsic(ownView)
