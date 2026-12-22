import { observers, type Observable } from "./actor.js"
import { Trail } from "./ref.js"
import type { Followed, Moment, Sending, Waiter } from "./send.js"
import { cancelled, invalid, snapshot, stopped, trail, type Snapshot, type Variant } from "./model.js"

export class Stopped extends Error {
  override readonly name = "Stopped"
  constructor() {
    super("Actor stopped before reaching the requested state")
  }
}

type Names<K> = K | readonly [K, ...K[]]
/** How a send ended: in one of the states K, or before it could reach any. */
export type Waited<S extends Snapshot, K, Step> =
  | ({ status: "done" } & Variant<S, K & string>)
  | { status: "cancelled" }
  | { status: "stopped" }
  | { status: "stale" }
  | Extract<Step, { status: "refused" }>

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
    typeof target === "string" || !("state" in target) ? { state: target, signal: undefined } : target
  const names = typeof state === "string" ? [state] : [...state]
  const sent = Trail.of(source)
  if (sent) return trackSend(sent, names)
  if (!("get" in source)) invalid("Pass waitFor the send itself, not a copy or a proxy of it")
  return observe(source, { names, signal })
}

/** The message behind every wait on a send. */
const follows = new WeakMap<Waiter, Moment>()

/** Search the record after a moment. Its end is null when the record has closed. */
function seek(from: Moment, to?: Moment) {
  let moment: Moment | null | undefined = from
  while (moment && moment !== to) moment = moment.next
  return moment
}

function trackSend(sent: Sending, names: readonly string[]) {
  // The record has closed, so what followed this send is lost.
  if (seek(sent) === null) invalid("Call waitFor right after its send")
  sent.waited = true
  const { waiters } = sent
  return new Promise<unknown>((resolve) => {
    function settle(result: unknown) {
      waiters.delete(visit)
      resolve(result)
    }
    function visit(...[step, moment]: Parameters<Waiter>) {
      if (!moment.event) return settle(step)
      if (!sent.step) return
      if (!("state" in step)) return moment === sent && settle(step)
      if (names.includes(step.state)) return settle({ status: "done", ...snapshot<Snapshot>(step) })
      const landed = step[trail]?.path[0]?.from ?? step.state
      // Work that a later send starts belongs to that send, even when it ends in one of these states.
      if (moment !== sent && step.kind === "enter" && (moment.waited || moment.request?.owns(landed)))
        settle(cancelled)
    }
    waiters.add(visit)
    let moment: Moment | null | undefined = sent
    while (moment?.step && waiters.has(visit)) {
      visit(moment.step, moment)
      moment = moment.next
    }
    // Earlier waits saw this send before anyone waited for it. Now it can end them.
    for (const wait of waiters) {
      const earlier = follows.get(wait)
      if (sent.step && earlier?.step && !seek(sent, earlier)) wait(sent.step, sent)
    }
    follows.set(visit, sent)
  })
}

function observe(
  view: Observable<Snapshot>,
  { names, signal }: { names: readonly string[]; signal: AbortSignal | undefined },
) {
  return new Promise<Snapshot>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason)
    const clear = () => {
      waiters?.delete(visit)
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
    const waiters = view[observers]
    if (!waiters) return reject(new Stopped())
    signal?.addEventListener("abort", abort, { once: true })
    waiters.add(visit)
  })
}
