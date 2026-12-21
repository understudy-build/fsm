import { emit } from "../src/output.js"
import { waitFor, Stopped } from "../src/wait.js"
import { expect, expectTypeOf, test } from "vitest"
import * as v from "valibot"
import * as f from "../src/index.js"
import { observe } from "../src/binding.js"
import { simulate, virtualClock } from "../src/verify.js"
import { checkout, openCheckout } from "../examples/checkout.js"
import { editor } from "../examples/editor.js"

test("a parent exit never publishes a sibling from the previous visit", () => {
  const lamp = f.machine("off", { off: { light: "on" }, on: {} })
  const panel = f.machine("open", {
    open: { close: "closed", left: f.child(lamp), right: f.child(lamp) },
    closed: {},
  })
  const app = f.actor(panel).start()
  const source = observe(app)
  const seen: string[][] = []
  source.subscribe(() => {
    const { state, children } = source.get()
    seen.push([state._tag, ...Object.keys(children)])
  })
  app.attempt("close")
  expect(seen).toEqual([["closed"]])
  app.stop()
})

test("a completed child disappears from the parent view before its shared work cleans up", () => {
  const group = f.group({ open: { finish: "done" }, done: {} }, { feed: f.watch({}) })
  const leaf = f.machine("open", group.states)
  const model = f.machine("active", {
    active: { sub: f.child(leaf, { done: { done: "closed" } }) },
    closed: {},
  })
  const seen: unknown[] = []
  const app = f
    .actor(model, {
      children: {
        sub: {
          watch: { feed: () => () => seen.push(app.children.sub, observe(app).get().children.sub) },
        },
      },
    })
    .start()
  app.children.sub!.at("open")!.finish()
  expect(seen).toEqual([undefined, undefined])
  expect(app.get()._tag).toBe("closed")
  app.stop()
})

test("a faulty view subscriber cannot swallow a child's completion or another subscriber", () => {
  const errors: unknown[] = []
  const app = f.actor(checkout, { onError: (cause) => errors.push(cause) }).start()
  const source = observe(app)
  const issue = new Error("subscriber")
  source.subscribe(() => {
    if (source.get().is("review")) throw issue
  })
  const seen: string[] = []
  const read = () => seen.push(source.get().state._tag)
  const leave = source.subscribe(read)
  source.subscribe(read)
  leave()
  app.children.approval!.attempt("reject")
  expect(app.get()).toEqual({ _tag: "closed" })
  expect(errors).toEqual([issue])
  expect(seen).toEqual(["review", "closed"])
  app.stop()
  app.start().attempt("retry")
  expect(seen).toEqual(["review", "closed"])
  app.stop()
})

test("only the current approval can complete its checkout", () => {
  const app = openCheckout()
  const other = openCheckout()
  expect(Object.keys(app.at("review")!)).toEqual(["cancel"])
  const old = app.children.approval!.at("asking")!.approve
  app.attempt("cancel")
  expect(app.children.approval).toBeUndefined()
  app.attempt("retry")
  expect(old({ amount: 42 })).toEqual({ _tag: "stale" })
  expect(app.get()).toEqual({ _tag: "review" })
  app.children.approval!.at("asking")!.reject()
  expect(app.get()).toEqual({ _tag: "closed" })
  app.attempt("retry")
  app.children.approval!.at("asking")!.approve({ amount: 42 })
  expect(app.get()).toEqual({ _tag: "paid", amount: 42 })
  expect(app.children.approval).toBeUndefined()
  expect(other.children.approval?.get()).toEqual({ _tag: "asking" })
  other.stop()
  app.stop()
})

test("only the child can send its private completion to a live actor", () => {
  const app = f.actor(checkout).start()
  // @ts-expect-error even untyped callers cannot complete a child from outside
  expect(() => app.attempt("approval.done.denied")).toThrow("Internal event")
  expect(app.get()).toEqual({ _tag: "review" })
  app.stop()
})

const approve = f.machine("asking", {
  asking: { accept: "approved" },
  approved: f.state<{ amount: number; id: string }>()({}),
})
const price = f.state<{ amount: number }>()

test("a shared completion uses the current row and maps child fields once", () => {
  const group = f.group(
    { review: { next: "confirm" }, confirm: {} },
    {
      check: f.child(approve, {
        done: { approved: f.to("paid", (_, { amount }) => ({ amount: amount * 100 })) },
      }),
    },
  )
  const order = f.machine("review", { ...group.states, paid: price({}) })
  const app = f.actor(order).start()
  const accept = app.children.check!.at("asking")!.accept
  app.attempt("next")
  accept({ amount: 2, id: "ignored" })
  expect(app.get()).toEqual({ _tag: "paid", amount: 200 })
  expect(app.children.check).toBeUndefined()
  app.stop()
})

test("a completion queued behind re-entry cannot finish the replacement visit", () => {
  const order = f.machine("review", {
    review: {
      check: f.child(approve, { done: { approved: "paid" } }),
      update: f.stay(() => ({})),
      replace: "review",
    },
    paid: price({}),
  })
  const app = f.actor(order).start()
  const off = app.subscribe(() => {
    off()
    app.attempt("replace")
    app.children.check!.at("asking")!.accept({ amount: 2, id: "old" })
  })
  const first = app.children.check!
  app.attempt("update")
  expect(app.get()).toEqual({ _tag: "review" })
  expect(app.children.check).not.toBe(first)
  expect(app.children.check?.get()).toEqual({ _tag: "asking" })
  app.stop()
})

test("an initial completion passes stored fields to a schema before any child work starts", () => {
  const clock = virtualClock()
  const result = f.machine(
    { _tag: "ready", raw: "42" },
    {
      ready: f.state<{ raw: string }>()({ leave: f.after(1, "end") }),
      end: {},
    },
  )
  const flow = f.machine("start", {
    start: { check: f.child(result, { done: { ready: "paid" } }) },
    paid: f.schema(
      v.pipe(
        v.object({ raw: v.string() }),
        v.transform(({ raw }) => ({ amount: Number(raw) })),
      ),
    )({}),
  })
  const app = f.actor(flow, { clock }).start()
  expect(app.get()).toEqual({ _tag: "paid", amount: 42 })
  expect(clock.pending).toBe(0)
  expect(app.children.check).toBeUndefined()
  app.stop()
})

test("the last unsubscribe and stop revoke a draft, including a retained reader", () => {
  const clock = virtualClock()
  const app = f.actor(editor, {
    clock,
    children: {
      draft: {
        tasks: {
          save: async ({ current }, { signal }) => {
            expectTypeOf(current).toEqualTypeOf<string>()
            expectTypeOf(signal).toEqualTypeOf<AbortSignal>()
          },
        },
      },
    },
  })
  expect(app.children.draft).toBeUndefined()
  const leave = app.subscribe(() => {})
  const first = app.children.draft!
  const detach = first.subscribe(() => {})
  first.at("idle")!.edit({ draft: "A" })
  leave()
  expect(clock.pending).toBe(0)
  expect(app.children.draft).toBeUndefined()
  app.start()
  const second = app.children.draft!
  expect(second).not.toBe(first)
  app.stop()
  app.start()
  expect(second.attempt({ _tag: "edit", draft: "stale" })).toEqual({ _tag: "stale" })
  expect(app.children.draft?.get()).toEqual({ _tag: "idle" })
  detach()
  app.stop()
})

test("simulation shares virtual time and replays across the editor group", () => {
  const page = simulate(editor)
  page.children.draft!.send({ _tag: "edit", draft: "A" })
  page.send("preview")
  page.advance(1500)
  const job = page.children.draft!.job("save")
  expect(job.input.current).toBe("A")
  job.resolve()
  expect(simulate(editor, page.trace).children.draft!.get()).toEqual({ _tag: "idle" })
})

test("invalid child declarations fail when the parent graph is built", () => {
  expect(() =>
    f.machine("review", {
      // @ts-expect-error the completion target must exist
      review: { check: f.child(approve, { done: { approved: "missing" } }) },
    }),
  ).toThrow("Unknown target")
  expect(() =>
    f.machine("review", {
      // @ts-expect-error no such child state
      review: { check: f.child(approve, { done: { typo: "review" } }) },
    }),
  ).toThrow("Unknown child state")
  expect(() =>
    f.machine("review", {
      review: { check: f.child(approve, { done: { approved: "paid" } }) },
      // @ts-expect-error private reply names cannot double as public events
      paid: { "check.done.approved": "review" },
    }),
  ).toThrow("conflicts with a reply")
  expect(() =>
    f.machine("review", {
      // @ts-expect-error a child name belongs to one owner
      review: { check: f.child(approve) },
      // @ts-expect-error matching declarations do not establish a shared owner
      other: { check: f.child(approve) },
    }),
  ).toThrow("Conflicting child")
})

test("only an explicit group shares a keyed child across rows", () => {
  const leaf = f.machine("fresh", { fresh: { edit: "changed" }, changed: {} })
  const items = f.child(leaf).each(() => ["key"])
  expect(() =>
    f.machine("one", {
      // @ts-expect-error reusing a declaration cannot share a visit
      one: { items, go: "two" },
      // @ts-expect-error this row needs its own name or an explicit group
      two: { items },
    }),
  ).toThrow("Conflicting child items")

  const group = f.group({ one: { go: "two" }, two: {} }, { items })
  const model = f.machine("one", { ...group.states, archive: f.nest("empty", { empty: {} })() })
  const app = f.actor(model).start()
  const first = app.children.items!.get("key")!
  first.attempt("edit")
  app.attempt("go")
  expect(app.children.items!.get("key")).toBe(first)
  app.stop()
  const step = f.position(model).advance("items", {
    key: "key",
    step: (node) => {
      if (!node.is("fresh")) throw Error("expected fresh")
      return node.next.edit()
    },
  })
  if (step._tag !== "accepted") throw Error(step._tag)
  expect(step.position.next.go().position.children.items.get("key")?.state._tag).toBe("changed")
})

test("bound child outputs precede completion and a throwing completion mapper reports to the parent", () => {
  const events: unknown[] = []
  const receipt = f.machine("waiting", {
    waiting: { issue: f.to("issued", () => emit({ amount: -1 }, { _tag: "print", copies: 2 })) },
    issued: f.state<{ amount: number }>()({}),
  })
  const invalid = new RangeError("Negative total")
  const flow = f.machine("review", {
    review: {
      receipt: f.child(receipt, {
        done: {
          issued: f.to("paid", (_, { amount }) => {
            if (amount < 0) throw invalid
            return { amount }
          }),
        },
      }),
    },
    paid: price({}),
  })
  const app = f
    .actor(flow, {
      children: { receipt: { onOutput: ({ copies }) => events.push(copies) } },
      onError: (cause) => events.push(cause),
    })
    .start()
  app.children.receipt!.attempt("issue")
  expect(events).toEqual([2, invalid])
  expect(app.children.receipt).toBeUndefined()
  expect(app.get()).toEqual({ _tag: "review" })
  app.stop()
})

test("actor checks the child's services even when the editor starts closed", () => {
  const initial = { _tag: "closed" } as const
  const save = async () => {}
  // @ts-expect-error an untyped caller omitted the task
  expect(() => f.actor(editor, { initial })).toThrow('Missing task for "save"')
  expect(() =>
    // @ts-expect-error unknown child
    f.actor(editor, { initial, children: { draft: { tasks: { save } }, typo: {} } }),
  ).toThrow("Unknown child binding")
  expect(() =>
    // @ts-expect-error unknown service
    f.actor(editor, { initial, children: { draft: { tasks: { save, typo: save } } } }),
  ).toThrow("Unknown task binding")
})

test("malformed rows report the event location", () => {
  // @ts-expect-error a number cannot be a transition
  expect(() => f.machine("a", { a: { x: 42 } })).toThrow("Missing mapper at a.x")
})

test("a completed shared child stays absent until the next group visit", () => {
  const panel = f.group(
    { first: {}, second: { back: "first" } },
    {
      check: f.child(approve, { done: { approved: "second" } }),
      leave: "closed",
    },
  )
  const flow = f.machine("first", { ...panel.states, closed: { open: "first" } })
  const app = f.actor(flow).start()
  const first = app.children.check!
  first.at("asking")!.accept({ amount: 1, id: "1" })
  expect(app.get()._tag).toBe("second")
  expect(app.children.check).toBeUndefined()
  app.attempt("back")
  expect(app.children.check).toBeUndefined()
  app.attempt("leave")
  app.attempt("open")
  expect(app.children.check?.get()._tag).toBe("asking")
  expect(app.children.check).not.toBe(first)
  app.stop()
})

test("an explicit parent routes the child's task result and cancels its sibling and deadline", async () => {
  const clock = virtualClock()
  const upload = f.machine("sending", {
    sending: { send: f.task({ done: "saved", fail: "failed" }) },
    saved: {},
    failed: {},
  })
  const parent = f.machine<{
    state: f.Cases<{ review: void; paid: { amount: number }; closed: void }>
    event: f.Cases<{ cancel: void }>
  }>()({
    initial: "review",
    states: {
      review: {
        check: f.child(approve, { done: { approved: "paid" } }),
        upload: f.child(upload, { done: { saved: "closed" } }),
        timeout: f.after(100, "closed"),
        cancel: "closed",
      },
      paid: price({}),
      closed: {},
    },
  })
  const request = Promise.withResolvers<void>()
  const app = f
    .actor(parent, { clock, children: { upload: { tasks: { send: () => request.promise } } } })
    .start()
  const accept = app.children.check!.at("asking")!.accept
  expect(clock.pending).toBe(1)
  request.resolve()
  await expect.poll(app.get).toEqual({ _tag: "closed" })
  expect(clock.pending).toBe(0)
  expect(app.children.check).toBeUndefined()
  expect(app.children.upload).toBeUndefined()
  expect(accept({ amount: 42, id: "late" })).toEqual({ _tag: "stale" })
  app.stop()
})

test("an initial completion aborts running siblings and skips later work", () => {
  const clock = virtualClock()
  const running = f.machine("busy", { busy: { load: f.task({ done: "end", fail: "end" }) }, end: {} })
  const flow = f.machine("opening", {
    opening: {
      first: f.child(running),
      ready: f.child(approve, { done: { asking: "closed" } }),
      last: f.child(running),
      timeout: f.after(100, "closed"),
    },
    closed: {},
  })
  const signals: AbortSignal[] = []
  const tasks: f.TasksOf<typeof running> = {
    load: (_, { signal }) => {
      signals.push(signal)
      return new Promise<void>(() => {})
    },
  }
  const app = f.actor(flow, { clock, children: { first: { tasks }, last: { tasks } } }).start()
  expect(app.get()).toEqual({ _tag: "closed" })
  expect(signals.map((signal) => signal.aborted)).toEqual([true])
  expect(clock.pending).toBe(0)
  expect(app.children.first).toBeUndefined()
  expect(app.children.last).toBeUndefined()
  app.stop()
})

test("a completion that re-enters its only row starts a fresh child", () => {
  const flow = f.machine("review", {
    review: { check: f.child(approve, { done: { approved: "review" } }) },
  })
  const app = f.actor(flow).start()
  const accept = app.children.check!.at("asking")!.accept
  accept({ amount: 1, id: "first" })
  expect(app.children.check?.get()).toEqual({ _tag: "asking" })
  expect(accept({ amount: 1, id: "late" })).toEqual({ _tag: "stale" })
  app.stop()
})

test("grouped tasks, timers, and watches share one lifetime across sibling states", async () => {
  const clock = virtualClock()
  const signals: AbortSignal[] = []
  const work = Promise.withResolvers<void>()
  const open = f.group(
    { editing: { preview: "preview" }, preview: { edit: "editing" } },
    {
      close: "closed",
      limit: f.after(100, "closed"),
      sync: f.task({ done: "closed", fail: "closed" }),
      feed: f.watch({}),
    },
  )
  const model = f.machine("editing", { ...open.states, closed: {} })
  const app = f
    .actor(model, {
      clock,
      tasks: {
        sync: (_, { signal }) => {
          signals.push(signal)
          return work.promise
        },
      },
      watch: {
        feed: (_, { signal }) => {
          signals.push(signal)
        },
      },
    })
    .start()
  expect(signals).toHaveLength(2)
  app.attempt("preview")
  expect(signals.every((s) => !s.aborted)).toBe(true)
  expect(signals).toHaveLength(2)
  clock.advance(100)
  expect(app.get()).toEqual({ _tag: "closed" })
  expect(signals.every((s) => s.aborted)).toBe(true)
  app.stop()
})

test("a child wait observes completion before closure and never follows a replacement", async () => {
  const app = openCheckout()
  const first = app.children.approval!
  const pending = waitFor(first, "approved")
  app.attempt("cancel")
  await expect(pending).rejects.toBeInstanceOf(Stopped)
  await expect(waitFor(first, "asking")).rejects.toBeInstanceOf(Stopped)
  expect(first.at("asking")).toBeUndefined()
  app.attempt("retry")
  const second = app.children.approval!
  const approved = waitFor(second, "approved")
  const denied = waitFor(second, "denied")
  second.at("asking")!.approve({ amount: 42 })
  const result = await approved
  expectTypeOf(result.amount).toEqualTypeOf<number>()
  expect(result).toEqual({ _tag: "approved", amount: 42 })
  await expect(denied).rejects.toBeInstanceOf(Stopped)
  expect(second.at("approved")).toBeUndefined()
  expect(app.get()).toEqual({ _tag: "paid", amount: 42 })
  app.stop()
})
