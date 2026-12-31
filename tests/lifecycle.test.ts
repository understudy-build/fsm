import { expect, it, vi } from "vitest"

import { call } from "../src/activities.js"
import { child } from "../src/compose.js"
import * as f from "../src/index.js"

type Feed = { readonly room: string; readonly push: (text: string) => void; stops: number }
type Wire = {
  readonly listen: (room: string, push: (text: string) => void) => () => void
  readonly hint: (text: string) => string
  readonly post: (text: string, signal: AbortSignal) => Promise<string>
}
type Hooks = {
  start?: (feed: Feed) => void
  stop?: (feed: Feed) => void
  hint?: (text: string) => void
}

/** A connection that records what it is asked. A hook acts from inside it, as a careless one would. */
function wire(hooks: Hooks = {}) {
  const feeds: Feed[] = []
  const hints: string[] = []
  const posts: ({ text: string; signal: AbortSignal } & PromiseWithResolvers<string>)[] = []
  const lent: Wire = {
    listen(room, push) {
      const feed = { room, push, stops: 0 }
      feeds.push(feed)
      hooks.start?.(feed)
      return () => {
        feed.stops++
        hooks.stop?.(feed)
      }
    },
    hint(text) {
      hints.push(text)
      hooks.hint?.(text)
      return text + "!"
    },
    post(text, signal) {
      const reply = Promise.withResolvers<string>()
      posts.push({ text, signal, ...reply })
      return reply.promise
    },
  }
  return {
    lent,
    feeds,
    hints,
    posts,
    open: () => feeds.filter(({ stops }) => !stops).map(({ room }) => room),
  }
}

const line = f.resource("line", f.data<Wire>)
type Room = { readonly log: readonly string[]; readonly muted?: boolean }
const note = (room: Room, text: string): Room => ({ ...room, log: [...room.log, text] })
const room = f.machine(
  { state: "in", data: { log: [] } },
  {
    in: f.on(f.data<Room>, {
      leave: "out",
      mute: f.stay((room) => ({ ...room, muted: true })),
      refresh: f.stay((room) => note(room, "refresh")),
      feed: f.watch(line, f.data<string>)((line, { push }) => line.listen("room", push), {
        key: () => "room",
        each: f.stay(note),
      }),
      hint: f.stay((room, text: string) => f.start({ typing: text }, room)),
      typing: f.call(line)((line, { input }) => line.hint(input), {
        input: f.data<string>,
        when: ({ muted }) => !muted,
        done: f.stay(note),
        unavailable: "ignore",
      }),
      post: f.stay((room, text: string) => f.start({ write: text }, room)),
      write: f.call(line)((line, { input, signal }) => line.post(input, signal), {
        input: f.data<string>,
        key: (text) => text,
        done: f.stay(note),
        fail: f.stay((room, { input, kind }) => note(room, `${input} ${kind}`)),
      }),
    }),
    out: { enter: f.to("in", (): Room => ({ log: [] })) },
  },
)
const upload = f.machine("sending", {
  sending: {
    send: f.run(line)((line, { signal }) => line.post("file", signal), {
      done: f.to("sent", (_, receipt) => receipt),
      fail: f.to("failed", (_, { kind }) => kind),
    }),
  },
  sent: f.data<string>,
  failed: f.data<string>,
})
const tick = () => new Promise<void>((resolve) => setImmediate(resolve))
const enter = (line: f.Supply<Wire>, run?: "observed") =>
  f.actor(room, { resources: { line }, ...(run && { run }) })
const log = (app: ReturnType<typeof enter>) => app.get().data?.log

/** A supply that counts who follows it, and lets a test decide when its commit has landed. */
function screen(value: Wire) {
  const source = f.slot(value)
  const waiting: ((ok: boolean) => void)[] = []
  let followers = 0
  return {
    ...source,
    followers: () => followers,
    settle: (use: (ok: boolean) => void) => void waiting.push(use),
    subscribe(notify: () => void) {
      followers++
      const leave = source.subscribe(notify)
      return () => {
        followers--
        leave()
      }
    },
    land: (ok = true) => waiting.splice(0).forEach((use) => use(ok)),
  }
}

it("tells one loan from the next, even when the same object is lent again", () => {
  const lines = f.slot<Wire>()
  const app = enter(lines)
  const [one, two] = [wire(), wire()]
  const first = lines.attach(one.lent)
  lines.attach(one.lent)
  expect(one.feeds.map(({ stops }) => stops)).toEqual([1, 0])
  one.feeds[0]!.push("old")
  one.feeds[1]!.push("new")
  expect(log(app)).toEqual(["new"])
  lines.attach(two.lent)
  const last = lines.attach(one.lent)
  // Its loan ended twice over, so it takes nothing back.
  first()
  expect([one.open(), two.open()]).toEqual([["room"], []])
  last()
  last()
  expect(one.open()).toEqual([])
  expect(lines.get()).toBeUndefined()
})

it("silences every borrower before the first of them cleans up", () => {
  const apps: ReturnType<typeof enter>[] = []
  const one = wire({
    stop() {
      for (const { push } of one.feeds) push("stale")
      for (const app of apps) app.attempt("post", "late")
    },
  })
  const lines = f.slot<Wire>()
  const detach = lines.attach(one.lent)
  apps.push(enter(lines), enter(lines))
  detach()
  expect(one.feeds.map(({ stops }) => stops)).toEqual([1, 1])
  expect(one.posts).toEqual([])
  for (const app of apps) {
    expect(log(app)).toContain("late unavailable")
    expect(log(app)).not.toContain("stale")
  }
})

it("finishes a setup that lends something else, and cleans it up once before the next", () => {
  const order: string[] = []
  const lines = f.slot<Wire>()
  const next = wire({ start: () => order.push("next starts") })
  const one = wire({
    start(feed) {
      lines.attach(next.lent)
      feed.push("stale")
      order.push("one started")
    },
    stop: () => order.push("one stops"),
  })
  const app = enter(lines)
  lines.attach(one.lent)
  expect(order).toEqual(["one started", "one stops", "next starts"])
  expect(one.feeds[0]!.stops).toBe(1)
  expect(log(app)).toEqual([])
  app.stop()
  expect(next.feeds[0]!.stops).toBe(1)
})

it("starts only on the last loan when a cleanup lends one too", () => {
  const lines = f.slot<Wire>()
  const [middle, last] = [wire(), wire()]
  const one = wire({
    stop(feed) {
      // A step now would start work, if the old subscription were already forgotten.
      app.attempt("refresh")
      feed.push("stale")
      lines.attach(last.lent)
    },
  })
  const app = enter(lines)
  lines.attach(one.lent)
  lines.attach(middle.lent)
  expect([middle.feeds.length, last.feeds.length]).toEqual([0, 1])
  expect(log(app)).toEqual(["refresh"])
})

it("checks a waiting message against the loan again when its turn comes", () => {
  const lines = f.slot<Wire>()
  const [one, two] = [wire(), wire()]
  lines.attach(one.lent)
  const app = enter(lines)
  let once = true
  app.subscribe(() => {
    if (!once) return
    once = false
    one.feeds[0]!.push("queued")
    lines.attach(two.lent)
  })
  app.attempt("refresh")
  expect(log(app)).toEqual(["refresh"])
  two.feeds[0]!.push("live")
  expect(log(app)).toEqual(["refresh", "live"])
})

it("loses a request whose reply had not arrived, and never sends it to the next loan", async () => {
  const lines = f.slot<Wire>()
  const [one, two] = [wire(), wire()]
  lines.attach(one.lent)
  const app = enter(lines)
  app.attempt("post", "a")
  one.posts[0]!.resolve("a sent")
  lines.attach(two.lent)
  await tick()
  expect(log(app)).toEqual(["a lost"])
  expect(one.posts[0]!.signal.aborted).toBe(true)
  expect(two.posts).toEqual([])
})

it("still hears of a loss when another step comes first", () => {
  const lines = f.slot<Wire>()
  const detach = lines.attach(wire().lent)
  const app = enter(lines)
  app.attempt("post", "a")
  const leave = app.subscribe(() => {
    leave()
    app.attempt("mute")
    detach()
  })
  app.attempt("refresh")
  expect(log(app)).toEqual(["refresh", "a lost"])
})

it("does not repeat a lost request when the last subscriber leaves before the machine hears", () => {
  const one = wire()
  const waiting = f.machine(
    { state: "sending", data: 0 },
    {
      sending: f.on(f.data<number>, {
        poke: f.stay((count) => count + 1),
        send: f.run(line)((line, { signal }) => line.post("file", signal), {
          key: () => 0,
          done: "sent",
          fail: "failed",
        }),
      }),
      sent: {},
      failed: {},
    },
  )
  const lines = f.slot<Wire>()
  const detach = lines.attach(one.lent)
  const app = f.actor(waiting, { run: "observed", resources: { line: lines } })
  const leave = app.subscribe(() => {
    detach()
    leave()
    lines.attach(one.lent)
  })
  app.attempt("poke")
  app.subscribe(() => {})
  expect(app.get().state).toBe("failed")
  expect(one.posts).toHaveLength(1)
})

it("keeps the answer of a call that ends its own loan", () => {
  const lines = f.slot<Wire>()
  const one = wire({ hint: () => detach() })
  const detach = lines.attach(one.lent)
  const app = enter(lines)
  app.attempt("hint", "bye")
  expect(log(app)).toEqual(["bye!"])
  expect(one.open()).toEqual([])
})

it("drops a call that the same turn corrects, and keeps it through other steps", () => {
  const one = wire()
  const lines = screen(one.lent)
  const app = enter(lines)
  app.attempt("hint", "wrong")
  app.attempt("mute")
  lines.land()
  expect(one.hints).toEqual([])
  const other = enter(lines)
  other.attempt("hint", "right")
  other.attempt("refresh")
  expect(one.hints).toEqual([])
  lines.land()
  lines.land()
  expect(one.hints).toEqual(["right"])
})

it("tells nobody about a corrected call that had nothing to act on", () => {
  const onError = vi.fn()
  const machine = f.machine("bad", {
    bad: {
      check: f.stay(() => f.start("show", undefined)),
      show: f.call(line)((line) => line.hint("bad"), { when: () => false }),
    },
  })
  const app = f.actor(machine, { onError, resources: { line: f.slot<Wire>() } })
  app.attempt("check")
  expect(onError).not.toHaveBeenCalled()
})

it("forgets a call when what it was to show never appears, while other work waits on", () => {
  const one = wire()
  const lines = screen(one.lent)
  const app = enter(lines)
  app.attempt("post", "a")
  lines.land(false)
  app.attempt("refresh")
  lines.land()
  expect(one.posts).toEqual([])
  expect(one.open()).toEqual(["room"])
})

it("lets a moment pass while nothing is lent, and says what was not sent", () => {
  const onError = vi.fn()
  const lines = f.slot<Wire>()
  const app = f.actor(room, { onError, resources: { line: lines } })
  app.attempt("hint", "typing")
  expect(onError).not.toHaveBeenCalled()
  app.attempt("post", "a")
  const one = wire()
  lines.attach(one.lent)
  app.attempt("refresh")
  expect([one.hints, one.posts]).toEqual([[], []])
  expect(log(app)).toEqual(["a unavailable", "refresh"])
})

it("does not save up calls for the next subscriber", () => {
  const one = wire()
  const app = enter(f.slot(one.lent), "observed")
  app.attempt("hint", "before")
  app.attempt("post", "before")
  const leave = app.subscribe(() => {})
  expect(one.open()).toEqual(["room"])
  leave()
  expect(one.open()).toEqual([])
  app.attempt("post", "between")
  app.subscribe(() => {})
  expect([one.hints, one.posts]).toEqual([[], []])
  expect(log(app)).toEqual(["before unavailable", "between unavailable"])
})

it("finishes each started call while nobody observes, and posts none of them twice", async () => {
  const one = wire()
  const app = enter(f.slot(one.lent), "observed")
  const leave = app.subscribe(() => {})
  app.attempt("post", "a")
  app.attempt("post", "b")
  leave()
  one.posts[0]!.resolve("a sent")
  await tick()
  expect(log(app)).toEqual(["a sent"])
  app.subscribe(() => {})
  one.posts[1]!.resolve("b sent")
  await tick()
  expect(log(app)).toEqual(["a sent", "b sent"])
  expect(one.posts.map(({ text }) => text)).toEqual(["a", "b"])
})

it("does not start a call that waited for the screen when its last subscriber left", () => {
  const one = wire()
  const lines = screen(one.lent)
  const app = enter(lines, "observed")
  const leave = app.subscribe(() => {})
  app.attempt("post", "a")
  leave()
  app.subscribe(() => {})
  lines.land()
  expect(one.posts).toEqual([])
  expect(log(app)).toEqual(["a unavailable"])
})

it("finishes a request while nobody observes, and then lets go of the supply", async () => {
  const one = wire()
  const lines = { ...screen(one.lent), settle: (use: (ok: boolean) => void) => use(true) }
  const app = f.actor(upload, { run: "observed", resources: { line: lines } })
  const leave = app.subscribe(() => {})
  leave()
  expect(lines.followers()).toBe(1)
  app.subscribe(() => {})()
  expect(one.posts).toHaveLength(1)
  one.posts[0]!.resolve("receipt")
  await tick()
  expect(app.get()).toEqual({ state: "sent", data: "receipt" })
  expect(lines.followers()).toBe(0)
})

it("hears of a loss while nobody observes", () => {
  const lines = f.slot<Wire>()
  const detach = lines.attach(wire().lent)
  const app = f.actor(upload, { run: "observed", resources: { line: lines } })
  app.subscribe(() => {})()
  detach()
  expect(app.get()).toEqual({ state: "failed", data: "lost" })
})

it("ends work in a child with its parent, and expires the calls of a paused one", () => {
  const one = wire()
  const parent = f.machine("open", { open: { close: "shut", room: child(room) }, shut: {} })
  const app = f.actor(parent, {
    run: "observed",
    children: { room: { resources: { line: f.slot(one.lent) } } },
  })
  const leave = app.subscribe(() => {})
  const inner = app.children.room!
  leave()
  inner.attempt("post", "a")
  app.subscribe(() => {})
  expect(one.posts).toEqual([])
  expect(inner.get().data?.log).toEqual(["a unavailable"])
  expect(one.open()).toEqual(["room"])
  app.attempt("close")
  expect(one.open()).toEqual([])
})

it("does not start later what an endless turn asked for", () => {
  const one = wire()
  const app = f.actor(room, { maxSteps: 5, resources: { line: f.slot(one.lent) } })
  const leave = app.subscribe(() => void app.attempt("refresh"))
  expect(() => app.attempt("post", "a")).toThrow(f.FeedbackLoop)
  leave()
  app.attempt("refresh")
  expect(one.posts).toEqual([])
})

it("stops from inside a cleanup, and releases everything once", () => {
  const one = wire({ stop: () => app.stop() })
  const lines = screen(one.lent)
  const app = enter(lines)
  lines.land()
  lines.attach(wire().lent)
  expect(one.feeds.map(({ stops }) => stops)).toEqual([1])
  expect(lines.followers()).toBe(0)
  app.stop()
  expect(one.feeds[0]!.stops).toBe(1)
})

it("lets go of a supply that ends the actor while it subscribes", () => {
  const lines = f.slot(wire().lent)
  let left = 0
  let stop = () => {}
  const app = f.actor(room, {
    run: "observed",
    resources: {
      line: {
        ...lines,
        subscribe() {
          stop()
          return () => void left++
        },
      },
    },
  })
  stop = app.stop
  app.subscribe(() => {})
  expect(left).toBe(1)
})

it("releases the supply itself when the last demand ends", () => {
  const one = wire()
  const lines = screen(one.lent)
  const app = enter(lines)
  lines.land()
  expect(lines.followers()).toBe(1)
  app.attempt("leave")
  expect(lines.followers()).toBe(0)
  app.attempt("enter")
  lines.land()
  expect(lines.followers()).toBe(1)
  app.stop()
  expect(lines.followers()).toBe(0)
})

it("stops following a supply when a pending call expires at delivery", () => {
  const lines = screen(wire().lent)
  const model = f.machine("editing", {
    editing: {
      hint: f.stay(() => f.start("send", undefined)),
      send: f.call(line)((wire) => wire.hint("typing"), { when: () => false }),
    },
  })
  const app = f.actor(model, { resources: { line: lines } })
  app.attempt("hint")
  expect(lines.followers()).toBe(1)
  lines.land()
  expect(lines.followers()).toBe(0)
  app.stop()
})

it("lets a subscription fail without a route, until its loan ends", () => {
  const onError = vi.fn()
  const fails: ((cause: unknown) => void)[] = []
  const model = f.machine("on", {
    on: { feed: f.watch(line)((_, { fail }) => void fails.push(fail), {}) },
  })
  const lines = f.slot(wire().lent)
  f.actor(model, { onError, resources: { line: lines } })
  fails[0]!("cut")
  lines.attach(wire().lent)
  fails[0]!("late")
  fails[1]!("cut again")
  expect(onError.mock.calls).toEqual([["cut"], ["cut again"]])
})

it("starts the work of the state first, then the calls in the order of the step", () => {
  const order: string[] = []
  const tool = f.resource("tool", f.data<(name: string) => void>)
  const model = f.machine("idle", {
    idle: { go: f.to("on", () => f.start({ last: 1, first: 2 }, undefined)) },
    on: {
      first: call((n: number) => void order.push("first " + n)),
      last: f.call(tool)((use) => use("last"), { input: f.data<number> }),
      feed: f.watch(tool)((use) => use("feed"), {}),
    },
  })
  const app = f.actor(model, {
    resources: { tool: f.slot((name: string) => void order.push(name)) },
  })
  app.view.send.go?.()
  expect(order).toEqual(["feed", "last", "first 2"])
})

it("asks the supply again for work that another start brings along", () => {
  const one = wire()
  const lines = screen(one.lent)
  const model = f.machine(
    { state: "asking", data: 0 },
    {
      asking: f.on(f.data<number>, {
        ask: f.stay((count) => f.start("send", count)),
        send: f.call(line)((wire) => wire.hint("sent"), {
          done: f.to("open", () => undefined),
        }),
      }),
      open: { feed: f.watch(line)((wire) => wire.listen("room", () => {}), {}) },
    },
  )
  const app = f.actor(model, { resources: { line: lines } })
  app.attempt("ask")
  lines.land()
  expect(app.get().state).toBe("open")
  // The screen has not shown the new state yet.
  expect(one.open()).toEqual([])
  lines.land()
  expect(one.open()).toEqual(["room"])
})

it("waits for the cleanup of a lost subscription, even when its reader leaves and returns meanwhile", () => {
  const order: string[] = []
  const lines = f.slot<Wire>()
  const next = wire({ start: () => order.push("next starts") })
  const one = wire({
    stop() {
      leave()
      app.subscribe(() => {})
      order.push("one stopped")
    },
  })
  lines.attach(one.lent)
  const app = enter(lines, "observed")
  const leave = app.subscribe(() => {})
  lines.attach(next.lent)
  expect(order).toEqual(["one stopped", "next starts"])
  expect(next.open()).toEqual(["room"])
})

it("ends a call that replied as soon as nobody looks, not after the next step", async () => {
  const one = wire()
  const app = f.actor(room, {
    resources: { line: f.slot(one.lent) },
    run: "observed",
    onError: () => leave(),
  })
  const leave = app.subscribe(() => {})
  app.attempt("post", "a")
  one.posts[0]!.signal.addEventListener("abort", () => aborted.push(app.get().data))
  const aborted: unknown[] = []
  one.posts[0]!.reject("offline")
  await tick()
  // Its failure leaves while the reply is on its way, so the abort comes before the step.
  expect(aborted).toEqual([{ log: [] }])
  expect(log(app)).toEqual(["a failed"])
})

it("releases a call whose synchronous reply the step limit discarded", () => {
  const lines = screen(wire().lent)
  // The call finishes in the same turn as its event.
  const { settle: _settle, ...supply } = lines
  const model = f.machine("on", {
    on: {
      go: f.stay(() => f.start("send", undefined)),
      send: f.call(line)((wire) => wire.hint("a"), { done: "off" }),
    },
    off: {},
  })
  const app = f.actor(model, { resources: { line: supply }, maxSteps: 1 })
  expect(() => app.attempt("go")).toThrow(f.FeedbackLoop)
  expect(app.get().state).toBe("on")
  expect(lines.followers()).toBe(0)
  app.stop()
})

it("drops a call still waiting for a commit when a later turn hits its step limit", () => {
  const one = wire()
  const lines = screen(one.lent)
  const model = f.machine("on", {
    on: {
      go: f.stay(() => f.start("send", undefined)),
      send: f.call(line)((wire) => wire.hint("a")),
      loop: f.stay(),
    },
  })
  const app = f.actor(model, { resources: { line: lines }, maxSteps: 3 })
  app.attempt("go")
  const leave = app.subscribe(() => void app.attempt("loop"))
  expect(() => app.attempt("loop")).toThrow(f.FeedbackLoop)
  leave()
  lines.land()
  expect(one.hints).toEqual([])
  expect(lines.followers()).toBe(0)
  app.stop()
})

it("reports a loss at acceptance even before the replacement notification arrives", async () => {
  const one = wire()
  const lines = f.slot(one.lent)
  let withdraw = false
  let connected = true
  const app = f.actor(upload, {
    resources: {
      line: {
        ...lines,
        get() {
          return connected ? one.lent : undefined
        },
        publication() {
          const value = connected ? one.lent : undefined
          // The owner withdraws after the first read, before the queued reply gets its turn.
          if (withdraw) connected = false
          return value
        },
      },
    },
  })
  withdraw = true
  one.posts[0]!.resolve("too late")
  await tick()
  expect(app.get()).toEqual({ state: "failed", data: "lost" })
  expect(one.posts[0]!.signal.aborted).toBe(true)
  app.stop()
})

it("stops following a lost call even when only the actor handles its error", () => {
  const lines = screen(wire().lent)
  const model = f.machine("on", {
    on: {
      go: f.stay(() => f.start("send", undefined)),
      send: f.call(line)((wire, { signal }) => wire.post("file", signal)),
    },
  })
  const errors: unknown[] = []
  const app = f.actor(model, { resources: { line: lines }, onError: (cause) => errors.push(cause) })
  app.attempt("go")
  lines.land()
  lines.attach(wire().lent)
  expect(errors).toHaveLength(1)
  expect(lines.followers()).toBe(0)
  app.stop()
})

const dialler = f.machine("on", { on: { dial: f.watch({}) } })
const talk = f.resource("talk", f.data<(text: string) => void>)
const editor = f.machine("open", {
  open: {
    lock: f.watch(talk)((say) => {
      say("lock")
      return () => say("unlock")
    }, {}),
  },
})
const link = child(dialler)
const draft = child(editor)
it.each([
  ["before", f.machine("open", { open: { close: "closed", link, draft }, closed: {} })],
  ["after", f.machine("open", { open: { close: "closed", draft, link }, closed: {} })],
])("lets a borrower say goodbye when its lender is declared %s it", (_, page) => {
  const heard: string[] = []
  const line = f.slot<(text: string) => void>()
  function dial() {
    let live = true
    const detach = line.attach((text) => void heard.push(live ? text : `lost ${text}`))
    return () => {
      detach()
      live = false
      heard.push("hang up")
    }
  }
  const app = f.actor(page, {
    children: { link: { watch: { dial } }, draft: { resources: { talk: line } } },
  })
  app.attempt("close")
  expect(heard).toEqual(["lock", "unlock", "hang up"])
  app.stop()
})
