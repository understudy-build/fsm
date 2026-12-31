import { listen } from "./inbox.js"
import {
  cancelled,
  invalid,
  snapshot,
  stopped,
  trail,
  type Snapshot,
  type Variant,
} from "./model.js"
import { observers } from "./ref.js"
import { cursorOf } from "./ref.js"
import type { Cursor, Followed, Waiter } from "./send.js"
import type { Observable } from "./session.js"

export class Stopped extends Error {
  override readonly name = "Stopped"
  constructor() {
    super("Actor stopped before reaching the requested state")
  }
}

type Names<K> = K | readonly [K, ...K[]]
type Later<Step> = Step extends Followed<Snapshot, infer D> ? D : never
/** How a send ended: in one of the states K, or before it could reach any. */
export type Waited<S extends Snapshot, K, Step> = Step extends {
  status: "refused"
  reason: infer R
}
  ? { readonly status: "refused"; readonly reason: R }
  : Step extends { status: "stale" | "ignored" }
    ? { readonly status: Step["status"] }
    : | ({ status: "done" } & Variant<S, K & string>)
      | { status: "cancelled" }
      | { status: "stopped" }
      | (Step extends { status: "queued" } ? { status: "stale" } | Later<Step> : never)

/**
 * Follow a send to the first of these states that it reaches, across every task and timer it leads
 * to. Pass the send itself or a step you just got: `waitFor(view.send.pay(id), ["paid", "declined"])`.
 * The promise never rejects.
 */
export function waitFor<
  S extends Snapshot,
  const K extends S["state"],
  Step extends { readonly status: string },
>(sent: Step & Followed<S>, states: Names<K>): Promise<Waited<S, K, Step>>
/** Observe even transient commits of an actor without starting work or owning a subscription. */
export function waitFor<S extends Snapshot, const K extends S["state"]>(
  view: Observable<S>,
  target: Names<K> | { readonly state: Names<K>; readonly signal?: AbortSignal },
): Promise<Variant<S, K>>
export function waitFor(
  source: Observable<Snapshot> | Followed<Snapshot>,
  target: string | readonly string[] | { state: string | readonly string[]; signal?: AbortSignal },
): Promise<unknown> {
  const { state, signal } =
    typeof target === "string" || !("state" in target)
      ? { state: target, signal: undefined }
      : target
  const names = typeof state === "string" ? [state] : [...state]
  const sent = cursorOf(source)
  if (sent) return trackSend(sent, names)
  if (!("get" in source)) invalid("Pass waitFor the send itself, not a copy of it")
  return observe(source, { names, signal })
}

/** A wait can claim a send after earlier waits have already seen it. */
const follows = new WeakMap<Waiter, Cursor>()

function trackSend(sent: Cursor, names: readonly string[]) {
  const { inbox, deliveries } = sent.turn
  if (!inbox) invalid("Call waitFor right after its send")
  const waiters = (inbox.waiters ??= new Set())
  sent.waited = true
  return new Promise<unknown>((resolve) => {
    const settle = (result: unknown) => {
      waiters.delete(visit)
      resolve(result)
    }
    function visit(...[step, moment]: Parameters<Waiter>) {
      if (!moment.event) return settle(step)
      if (sent.index === undefined) return
      if (!("state" in step)) return moment.cursor === sent && settle(step)
      if (names.includes(step.state)) return settle({ status: "done", ...snapshot<Snapshot>(step) })
      const landed = step[trail]?.path[0]?.from ?? step.state
      if (
        moment.cursor !== sent &&
        step.kind === "enter" &&
        (moment.cursor?.waited || moment.request?.owns(landed))
      )
        settle(cancelled)
    }
    waiters.add(visit)
    follows.set(visit, sent)
    const start = sent.index
    if (start === undefined) return
    for (let i = start; i < deliveries.length && waiters.has(visit); i++) {
      const moment = deliveries[i]!
      visit(moment.step!, moment)
    }
    // A queued or later send cannot lose its wait to this one.
    for (const wait of waiters) {
      const previous = follows.get(wait)
      if (previous?.index !== undefined && (previous.turn !== sent.turn || previous.index < start))
        wait(deliveries[start]!.step!, deliveries[start]!)
    }
  })
}

function observe(
  view: Observable<Snapshot>,
  { names, signal }: { names: readonly string[]; signal: AbortSignal | undefined },
) {
  return new Promise<Snapshot>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason)
    const clear = () => {
      inbox.waiters?.delete(visit)
      signal?.removeEventListener("abort", abort)
    }
    function abort() {
      clear()
      reject(signal?.reason)
    }
    function visit(step: Parameters<Waiter>[0]) {
      if (step === stopped) {
        clear()
        reject(new Stopped())
      } else if ("state" in step && names.includes(step.state)) {
        clear()
        resolve(view.get())
      }
    }
    const now = view.get()
    if (names.includes(now.state)) return resolve(now)
    const inbox = view[observers]
    if (!inbox.lifetime) return reject(new Stopped())
    signal?.addEventListener("abort", abort, { once: true })
    listen(inbox, visit)
  })
}
