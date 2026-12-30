import * as v from "valibot"
import { expect, expectTypeOf, test } from "vitest"

import { checkout, openCheckout } from "../examples/checkout.js"
import { editor } from "../examples/editor.js"
import { watch } from "../src/activities.js"
import { child, group, join, nest, observe, parallel, position } from "../src/compose.js"
import * as f from "../src/index.js"
import { simulate, virtualClock } from "../src/verify.js"
import { emit, Stopped, waitFor } from "../src/workflow.js"

test("a parent exit never publishes a sibling from the previous visit", () => {
  const lamp = f.machine("off", { off: { light: "on" }, on: {} })
  const panel = f.machine("open", {
    open: { close: "closed", left: child(lamp), right: child(lamp) },
    closed: {},
  })
  const app = f.actor(panel)
  const source = observe(app)
  const seen: string[][] = []
  source.subscribe(() => {
    const { state, children } = source.get()
    seen.push([state, ...Object.keys(children)])
  })
  app.attempt("close")
  expect(seen).toEqual([["closed"]])
  app.stop()
})

test("a completed child disappears from the parent view before its shared work cleans up", () => {
  const leaf = f.machine("open", {
    all: group({ open: { finish: "done" }, done: {} }, { feed: watch({}) }),
  })
  const model = f.machine("active", {
    active: { sub: child(leaf, { done: { done: "closed" } }) },
    closed: {},
  })
  const seen: unknown[] = []
  const app = f.actor(model, {
    children: {
      sub: {
        watch: { feed: () => () => seen.push(app.children.sub, observe(app).get().children.sub) },
      },
    },
  })
  app.children.sub!.view.send.finish!()
  expect(seen).toEqual([undefined, undefined])
  expect(app.get().state).toBe("closed")
  app.stop()
})

test("a faulty view subscriber cannot swallow a child's completion or another subscriber", () => {
  const errors: unknown[] = []
  const app = f.actor(checkout, { onError: (cause) => errors.push(cause) })
  const source = observe(app)
  const issue = new Error("subscriber")
  source.subscribe(() => {
    if (source.get().is("review")) throw issue
  })
  const seen: string[] = []
  const read = () => seen.push(source.get().state)
  const leave = source.subscribe(read)
  source.subscribe(read)
  leave()
  app.children.approval!.attempt("reject")
  expect(app.get()).toEqual({ state: "closed" })
  expect(errors).toEqual([issue])
  expect(seen).toEqual(["review", "closed"])
  app.stop()
  app.attempt("retry")
  expect(seen).toEqual(["review", "closed"])
  app.stop()
})

test("only the current approval can complete its checkout", () => {
  const app = openCheckout()
  const other = openCheckout()
  expect(Object.keys(app.view.send)).toEqual(["cancel"])
  const old = app.children.approval!.view.send.approve!
  app.attempt("cancel")
  expect(app.children.approval).toBeUndefined()
  app.attempt("retry")
  expect(old({ amount: 42 })).toEqual({ status: "stale" })
  expect(app.get()).toEqual({ state: "review" })
  app.children.approval!.view.send.reject!()
  expect(app.get()).toEqual({ state: "closed" })
  app.attempt("retry")
  app.children.approval!.view.send.approve!({ amount: 42 })
  expect(app.get()).toEqual({ state: "paid", data: { amount: 42 } })
  expect(app.children.approval).toBeUndefined()
  expect(other.children.approval?.get()).toEqual({ state: "asking" })
  other.stop()
  app.stop()
})

test("only the child can send its private completion to a live actor", () => {
  const app = f.actor(checkout)
  // @ts-expect-error even untyped callers cannot complete a child from outside
  expect(() => app.attempt("approval.done.denied")).toThrow("Internal event")
  expect(app.get()).toEqual({ state: "review" })
  app.stop()
})

const approve = f.machine("asking", {
  asking: { accept: "approved" },
  approved: f.data<{ amount: number; id: string }>,
})
const price = f.data<{ amount: number }>

test("a shared completion uses the current row and maps child fields once", () => {
  const order = f.machine("review", {
    pending: group(
      { review: { next: "confirm" }, confirm: {} },
      {
        check: child(approve, {
          done: { approved: f.to("paid", (_, { amount }) => ({ amount: amount * 100 })) },
        }),
      },
    ),
    paid: price,
  })
  const app = f.actor(order)
  const accept = app.children.check!.view.send.accept!
  app.attempt("next")
  accept({ amount: 2, id: "ignored" })
  expect(app.get()).toEqual({ state: "paid", data: { amount: 200 } })
  expect(app.children.check).toBeUndefined()
  app.stop()
})

test("a completion queued behind re-entry cannot finish the replacement visit", () => {
  const order = f.machine("review", {
    review: {
      check: child(approve, { done: { approved: f.to("paid", (_, { amount }) => ({ amount })) } }),
      update: f.stay(() => {}),
      replace: f.to("review"),
    },
    paid: price,
  })
  const app = f.actor(order)
  const off = app.subscribe(() => {
    off()
    app.attempt("replace")
    app.children.check!.view.send.accept!({ amount: 2, id: "old" })
  })
  const first = app.children.check!
  app.attempt("update")
  expect(app.get()).toEqual({ state: "review" })
  expect(app.children.check).not.toBe(first)
  expect(app.children.check?.get()).toEqual({ state: "asking" })
  app.stop()
})

test("an initial completion passes stored fields to a schema before any child work starts", () => {
  const clock = virtualClock()
  const result = f.machine(
    { state: "ready", data: { raw: "42" } },
    {
      ready: f.on(f.data<{ raw: string }>, { leave: f.after(1, "end") }),
      end: {},
    },
  )
  const flow = f.machine("start", {
    start: { check: child(result, { done: { ready: "paid" } }) },
    paid: f.schema(
      v.pipe(
        v.object({ raw: v.string() }),
        v.transform(({ raw }) => ({ amount: Number(raw) })),
      ),
    ),
  })
  const app = f.actor(flow, { clock })
  expect(app.get()).toEqual({ state: "paid", data: { amount: 42 } })
  expect(clock.pending).toBe(0)
  expect(app.children.check).toBeUndefined()
  app.stop()
})

test("the last unsubscribe pauses a draft and stop revokes it, including a retained reader", () => {
  const clock = virtualClock()
  const app = f.actor(editor, {
    clock,
    run: "observed",
    children: {
      draft: {
        tasks: {
          save: async (current, { signal }) => {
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
  first.view.send.edit!({ draft: "A" })
  leave()
  expect(clock.pending).toBe(0)
  expect(app.children.draft).toBe(first)
  first.view.send.edit!({ draft: "B" })
  expect(clock.pending).toBe(0)
  app.subscribe(() => {})
  expect(app.children.draft).toBe(first)
  expect(first.get()).toEqual({ state: "editing", data: { draft: "B" } })
  expect(clock.pending).toBe(1)
  app.stop()
  expect(first.attempt("edit", { draft: "stale" })).toEqual({ status: "stale" })
  expect(app.children.draft).toBeUndefined()
  detach()
})

test("simulation shares virtual time and replays across the editor group", () => {
  const page = simulate(editor)
  page.children.draft!.send("edit", { draft: "A" })
  page.send("preview")
  page.advance(1500)
  const job = page.children.draft!.job("save")
  expect(job.input).toBe("A")
  job.resolve()
  expect(simulate(editor, page.trace).children.draft!.get()).toEqual({
    state: "saved",
    data: { draft: "A" },
  })
})

test("invalid child declarations fail when the parent graph is built", () => {
  expect(() =>
    f.machine("review", {
      // @ts-expect-error the completion target must exist
      review: { check: child(approve, { done: { approved: "missing" } }) },
    }),
  ).toThrow("Unknown target")
  expect(() =>
    f.machine("review", {
      // @ts-expect-error no such child state
      review: { check: child(approve, { done: { typo: "review" } }) },
    }),
  ).toThrow("Unknown child state")
  expect(() =>
    f.machine("review", {
      review: { check: child(approve, { done: { approved: "paid" } }) },
      // @ts-expect-error private reply names cannot double as public events
      paid: { "check.done.approved": "review" },
    }),
  ).toThrow("conflicts with a reply")
  expect(() =>
    f.machine("review", {
      // @ts-expect-error a child name belongs to one owner
      review: { check: child(approve), next: "other" },
      // @ts-expect-error matching declarations do not establish a shared owner
      other: { check: child(approve) },
    }),
  ).toThrow("Conflicting child")
  // @ts-expect-error a join without members would never end
  expect(() => join({}, "released")).toThrow("Expected named join members")
})

test("a pause while a child computes its input keeps that child from starting", () => {
  const model = f.machine("draft", { draft: { open: "review" }, review: { check: child(approve) } })
  let leave = () => {}
  const app = f.actor(model, {
    run: "observed",
    children: {
      check: {
        initial() {
          leave()
          return "asking"
        },
      },
    },
  })
  leave = app.subscribe(() => {})
  app.attempt("open")
  expect(app.children.check).toBeUndefined()
  app.subscribe(() => {})
  expect(app.children.check?.get()).toEqual({ state: "asking" })
  app.stop()
})

test("only an explicit group shares a keyed child across rows", () => {
  const leaf = f.machine("fresh", { fresh: { edit: "changed" }, changed: {} })
  const items = child(leaf).each(() => ["key"])
  expect(() =>
    f.machine("one", {
      // @ts-expect-error reusing a declaration cannot share a visit
      one: { items, go: "two" },
      // @ts-expect-error this row needs its own name or an explicit group
      two: { items },
    }),
  ).toThrow("Conflicting child items")

  const model = f.machine("one", {
    pages: group({ one: { go: "two" }, two: { file: "archive" } }, { items }),
    archive: nest("empty", { empty: {} })(),
  })
  const app = f.actor(model)
  const first = app.children.items!.get("key")!
  first.attempt("edit")
  app.attempt("go")
  expect(app.children.items!.get("key")).toBe(first)
  app.stop()
  const step = position(model).advance("items", {
    key: "key",
    step: (node) => {
      if (!node.is("fresh")) throw Error("expected fresh")
      return node.next.edit()
    },
  })
  if (step.status !== "accepted") throw Error(step.status)
  expect(step.position.next.go().position.children.items.get("key")?.state).toBe("changed")
})

test("bound child outputs precede completion and a throwing completion mapper reports to the parent", () => {
  const events: unknown[] = []
  const receipt = f.machine("waiting", {
    waiting: { issue: f.to("issued", () => emit({ amount: -1 }, { type: "print", copies: 2 })) },
    issued: f.data<{ amount: number }>,
  })
  const invalid = new RangeError("Negative total")
  const flow = f.machine("review", {
    review: {
      receipt: child(receipt, {
        done: {
          issued: f.to("paid", (_, { amount }) => {
            if (amount < 0) throw invalid
            return { amount }
          }),
        },
      }),
    },
    paid: price,
  })
  const app = f.actor(flow, {
    children: { receipt: { onOutput: ({ copies }) => events.push(copies) } },
    onError: (cause) => events.push(cause),
  })
  app.children.receipt!.attempt("issue")
  expect(events).toEqual([2, invalid])
  expect(app.children.receipt).toBeUndefined()
  expect(app.get()).toEqual({ state: "review" })
  app.stop()
})

test("actor checks the child's services even when the editor starts closed", () => {
  const initial = "closed"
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

test("actor asks for the watch of a child before any state starts it", () => {
  const feed = f.machine("on", { on: { ticks: watch({}) } })
  const page = f.machine("closed", { closed: { open: "open" }, open: { feed: child(feed) } })
  // @ts-expect-error an untyped caller omitted the watch
  expect(() => f.actor(page, { children: { feed: {} } })).toThrow('Missing watch for "ticks"')
})

test("actor rejects a service or a child that a machine without children does not name", () => {
  const form = f.machine("saving", {
    saving: { save: f.task({ done: "saved", fail: "saved" }) },
    saved: {},
  })
  const save = async () => {}
  const start = (options: object) => () => f.actor(form, { tasks: { save }, ...options } as never)
  expect(start({ tasks: { save, svae: save } })).toThrow("Unknown task binding")
  expect(start({ watch: { save } })).toThrow("Unknown watch binding")
  expect(start({ children: { save: {} } })).toThrow("Unknown child binding")
  // Neither a machine nor a region without work loads the scheduler that checks the names above.
  const lamp = f.machine("off", { off: { flip: "on" }, on: {} })
  const room = f.machine("on", { on: parallel({ lamp }) })
  expect(() => f.actor(lamp, { tasks: { save } } as never)).toThrow("Unknown binding")
  expect(() => f.actor(room, { tasks: { save } } as never)).toThrow("Unknown binding")
  expect(() => f.actor(room, { children: { lamp: { tasks: { save } } } } as never)).toThrow(
    "Unknown binding",
  )
})

test("malformed rows report the event location", () => {
  // @ts-expect-error a number cannot be a transition
  expect(() => f.machine("a", { a: { x: 42 } })).toThrow("Missing mapper at a.x")
})

test("a completed shared child stays absent until the next group visit", () => {
  const flow = f.machine("first", {
    panel: group(
      { first: {}, second: { back: "first" } },
      {
        check: child(approve, { done: { approved: "second" } }),
        leave: "closed",
      },
    ),
    closed: { open: "first" },
  })
  const app = f.actor(flow)
  const first = app.children.check!
  first.view.send.accept!({ amount: 1, id: "1" })
  expect(app.get()).toEqual({ state: "second", data: { amount: 1, id: "1" } })
  expectTypeOf<f.DataOf<typeof flow, "second">>().toEqualTypeOf<{ amount: number; id: string }>()
  expect(app.children.check).toBeUndefined()
  app.attempt("back")
  expect(app.children.check).toBeUndefined()
  app.attempt("leave")
  app.attempt("open")
  expect(app.children.check?.get().state).toBe("asking")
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
    state: { review: void; paid: { amount: number }; closed: void }
    event: { cancel: void }
  }>()({
    initial: "review",
    states: {
      review: {
        check: child(approve, {
          done: { approved: f.to("paid", (_, { amount }) => ({ amount })) },
        }),
        upload: child(upload, { done: { saved: "closed" } }),
        timeout: f.after(100, "closed"),
        cancel: "closed",
      },
      paid: price,
      closed: {},
    },
  })
  const request = Promise.withResolvers<void>()
  const app = f.actor(parent, {
    clock,
    children: { upload: { tasks: { send: () => request.promise } } },
  })
  const accept = app.children.check!.view.send.accept!
  expect(clock.pending).toBe(1)
  request.resolve()
  await expect.poll(app.get).toEqual({ state: "closed" })
  expect(clock.pending).toBe(0)
  expect(app.children.check).toBeUndefined()
  expect(app.children.upload).toBeUndefined()
  expect(accept({ amount: 42, id: "late" })).toEqual({ status: "stale" })
  app.stop()
})

test("an initial completion aborts running siblings and skips later work", () => {
  const clock = virtualClock()
  const running = f.machine("busy", {
    busy: { load: f.task({ done: "end", fail: "end" }) },
    end: {},
  })
  const flow = f.machine("opening", {
    opening: {
      first: child(running),
      ready: child(approve, { done: { asking: "closed" } }),
      last: child(running),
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
  const app = f.actor(flow, { clock, children: { first: { tasks }, last: { tasks } } })
  expect(app.get()).toEqual({ state: "closed" })
  expect(signals.map((signal) => signal.aborted)).toEqual([true])
  expect(clock.pending).toBe(0)
  expect(app.children.first).toBeUndefined()
  expect(app.children.last).toBeUndefined()
  app.stop()
})

test("a completion that re-enters its only row starts a fresh child", () => {
  const flow = f.machine("review", {
    review: f.on(f.discard, { check: child(approve, { done: { approved: "review" } }) }),
  })
  const app = f.actor(flow)
  const accept = app.children.check!.view.send.accept!
  accept({ amount: 1, id: "first" })
  expect(app.children.check?.get()).toEqual({ state: "asking" })
  expect(accept({ amount: 1, id: "late" })).toEqual({ status: "stale" })
  app.stop()
})

test("grouped tasks, timers, and watches share one lifetime across sibling states", async () => {
  const clock = virtualClock()
  const signals: AbortSignal[] = []
  const work = Promise.withResolvers<void>()
  const model = f.machine("editing", {
    open: group(
      { editing: { preview: "preview" }, preview: { edit: "editing" } },
      {
        close: "closed",
        limit: f.after(100, "closed"),
        sync: f.task({ done: "closed", fail: "closed" }),
        feed: watch({}),
      },
    ),
    closed: {},
  })
  const app = f.actor(model, {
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
  expect(signals).toHaveLength(2)
  app.attempt("preview")
  expect(signals.every((s) => !s.aborted)).toBe(true)
  expect(signals).toHaveLength(2)
  clock.advance(100)
  expect(app.get()).toEqual({ state: "closed" })
  expect(signals.every((s) => s.aborted)).toBe(true)
  app.stop()
})

test("a child wait observes completion before closure and never follows a replacement", async () => {
  const app = openCheckout()
  const first = app.children.approval!
  const pending = waitFor(first, "approved")
  app.attempt("cancel")
  await expect(pending).rejects.toBeInstanceOf(Stopped)
  await expect(waitFor(first, "denied")).rejects.toBeInstanceOf(Stopped)
  expect(first.view.send.reject!()).toEqual({ status: "stale" })
  app.attempt("retry")
  const second = app.children.approval!
  const approved = waitFor(second, "approved")
  const denied = waitFor(second, "denied")
  second.view.send.approve!({ amount: 42 })
  const result = await approved
  expectTypeOf(result.data.amount).toEqualTypeOf<number>()
  expect(result).toEqual({ state: "approved", data: { amount: 42 } })
  await expect(denied).rejects.toBeInstanceOf(Stopped)
  expect(app.get()).toEqual({ state: "paid", data: { amount: 42 } })
  app.stop()
})
