import { virtualClock } from "@understudy-build/fsm/verify"

/** One request that a solution made. The schedule decides when and how it ends. */
export type Request = {
  readonly name: string
  readonly input: unknown
  readonly signal: AbortSignal
  open: boolean
  endless?: true
  push: (value: never) => void
  settle: (reply: Reply) => void
}
export type Reply = { ok: boolean; value?: unknown }
type Scope = { signal?: AbortSignal; push?: (value: never) => void }

/** The outside world of one run. Requests stay open until the schedule answers them. */
export class World {
  readonly clock = virtualClock()
  readonly requests: Request[] = []
  aborting: ((request: Request) => void) | undefined

  ask<V>(name: string, input: unknown, { signal, push }: Scope = {}): Promise<V> {
    const { promise, resolve, reject } = Promise.withResolvers<V>()
    const request: Request = {
      name,
      input,
      signal: signal ?? new AbortController().signal,
      open: true,
      push: push ?? (() => {}),
      settle({ ok, value }) {
        if (!request.open) return
        request.open = false
        if (ok) resolve(value as V)
        else reject(new Error("offline"))
      },
    }
    request.signal.addEventListener("abort", () => request.open && this.aborting?.(request))
    this.requests.push(request)
    return promise
  }

  /** Work that runs until its signal aborts, so it never replies. */
  stream(name: string, input: unknown, signal: AbortSignal) {
    void this.ask(name, input, { signal })
    this.requests.at(-1)!.endless = true
  }

  /** A request that nobody waits for. */
  tell(name: string, input: unknown) {
    void this.ask(name, input)
    this.requests.at(-1)!.open = false
  }
}

/** A request that the rules expect. `either` allows it to be aborted or left running. */
export type Call = {
  readonly name: string
  readonly input: unknown
  live: boolean | "either"
  request?: Request
}
export type App = { see: () => unknown; stop: () => void }
export type Pick = <T>(items: readonly T[]) => T

/** The rules of one problem, written as a second, deliberately simple implementation. */
export abstract class Rules<A extends App> {
  readonly calls: Call[] = []
  /** Names of requests that report progress, with the values to report. */
  readonly progress: Readonly<Record<string, readonly unknown[]>> = {}
  readonly waits: readonly number[] = []
  /** User actions. Repeat one to make it more likely. */
  abstract readonly moves: readonly ((app: A, pick: Pick) => string)[]
  abstract view(): unknown
  abstract settled(call: Call, reply: Reply): void
  reply(_call: Call, pick: Pick): Reply {
    return { ok: pick([true, true, false]) }
  }
  pushed(_call: Call, _value: unknown): void {}
  advance(_ms: number): void {}
  /** Checks what the screen shows at the moment a request is aborted. */
  aborting(_app: A, _request: Request): string | undefined {
    return undefined
  }
  protected start(name: string, input: unknown): Call {
    const call: Call = { name, input, live: true }
    this.calls.push(call)
    return call
  }
}

function random(seed: number) {
  let state = seed * 7919 + 1
  return () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32
}
async function idle() {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}
const text = (value: unknown) =>
  JSON.stringify(value, (_, item: unknown) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1)))
      : item,
  )

/** Plays one random schedule. Returns the first rule the solution breaks. */
export async function judge<A extends App>(
  create: (world: World) => A,
  { rules: create_, seed, length = 30 }: { rules: () => Rules<A>; seed: number; length?: number },
): Promise<string | undefined> {
  const next = random(seed)
  next()
  const pick: Pick = (items) => items[Math.floor(next() * items.length)]!
  const world = new World()
  const rules: Rules<A> = create_()
  const past: string[] = []
  let app: A | undefined
  let fault: string | undefined
  let seen = 0
  let expected = 0

  function check(): string | undefined {
    const waiting = rules.calls.slice(expected).filter((call) => !call.request)
    for (const request of world.requests.slice(seen)) {
      const index = waiting.findIndex(
        (call) => call.name === request.name && text(call.input) === text(request.input),
      )
      if (index < 0) return `unexpected request ${request.name} ${text(request.input)}`
      waiting.splice(index, 1)[0]!.request = request
    }
    if (waiting[0]) return `missing request ${waiting[0].name} ${text(waiting[0].input)}`
    seen = world.requests.length
    expected = rules.calls.length
    for (const { name, input, live, request } of rules.calls) {
      if (!request!.open || live === "either") continue
      if (request!.signal.aborted === live)
        return `${live ? "aborted" : "still running"}: ${name} ${text(input)}`
    }
    const [actual, wanted] = [text(app!.see()), text(rules.view())]
    return actual === wanted ? fault : `shows ${actual} instead of ${wanted}`
  }

  try {
    app = create(world)
    world.aborting = (request) => (fault ??= rules.aborting(app!, request))
    await idle()
    let broken = check()
    for (let i = 0; i < length && !broken; i++) {
      const open = rules.calls.filter(({ request }) => request?.open && !request.endless)
      const live = open.filter((call) => call.live)
      const reporting = open.filter(({ name }) => rules.progress[name])
      const kinds = ["move", "move", "move"]
      if (open.length) kinds.push("reply", "reply")
      if (reporting.length) kinds.push("progress", "progress")
      if (rules.waits.length) kinds.push("wait")
      const kind = pick(kinds)
      if (kind === "move") past.push(pick(rules.moves)(app, pick))
      else if (kind === "wait") {
        const ms = pick(rules.waits)
        past.push(`wait ${ms}`)
        world.clock.advance(ms)
        rules.advance(ms)
      } else if (kind === "progress") {
        const call = pick(reporting)
        const value = pick(rules.progress[call.name]!)
        past.push(`${call.name} ${text(call.input)} reports ${text(value)}`)
        call.request!.push(value as never)
        if (call.live) rules.pushed(call, value)
      } else {
        const call = pick(live.length && pick([true, true, false]) ? live : open)
        const reply = rules.reply(call, pick)
        past.push(`${call.name} ${text(call.input)} replies ${text(reply)}`)
        call.request!.settle(reply)
        if (call.live) rules.settled(call, reply)
        call.live = false
      }
      await idle()
      broken = check()
    }
    app.stop()
    await idle()
    broken ??= world.requests.some(({ open, signal }) => open && !signal.aborted)
      ? rules.calls.some(({ live, request }) => live === true && !request!.signal.aborted)
        ? "left a request running after stop"
        : undefined
      : undefined
    return broken && `${broken}, after ${past.join("; ")}`
  } catch (cause) {
    try {
      app?.stop()
    } catch {
      // The first failure is the one to report.
    }
    return `threw ${String(cause)}, after ${past.join("; ")}`
  }
}
