import { expect, expectTypeOf, test } from "vitest"

import { openEditor } from "../examples/editor.js"
import { watch } from "../src/activities.js"
import { child, type ChildOf } from "../src/compose.js"
import { actor, after, machine, on, data, stay, task, to } from "../src/index.js"
import { virtualClock } from "../src/verify.js"
import { emit } from "../src/workflow.js"
import { record } from "./record.js"

test("the draft survives preview, uses the editor clock and is revoked when the editor closes", async () => {
  const clock = virtualClock()
  const writes: { text: string; signal: AbortSignal }[] = []
  const pending = Promise.withResolvers<void>()
  const fresh = Promise.withResolvers<void>()
  const screen = openEditor((current, { signal }) => {
    writes.push({ text: current, signal })
    return writes.length === 1 ? pending.promise : fresh.promise
  }, clock)
  const draft = () => screen.children.draft
  const first = draft()!
  const edit = first.view.send.edit!
  edit({ draft: "A" })
  clock.advance(1499)
  screen.attempt("preview")
  expect(draft()).toBe(first)
  expect(writes).toHaveLength(0)
  clock.advance(1)
  const late = first.view.send.edit!
  expect(writes.map((w) => w.text)).toEqual(["A"])
  screen.view.send.close!()
  expect(writes[0]!.signal.aborted).toBe(true)
  expect(draft()).toBeUndefined()
  screen.attempt("reopen")
  expect(draft()).not.toBe(first)
  expect(first.attempt("edit", { draft: "late" })).toEqual({ status: "stale" })
  expect(first.view.send.edit!({ draft: "late" })).toEqual({ status: "stale" })
  expect(first.can("edit", { draft: "late" })).toBe(false)
  expect(late({ draft: "old" })).toEqual({ status: "stale" })
  draft()!.view.send.edit!({ draft: "B" })
  clock.advance(1500)
  pending.resolve()
  await pending.promise
  expect(draft()!.get()).toEqual({ state: "saving", data: { current: "B" } })
  expect(writes[1]!.signal.aborted).toBe(false)
  fresh.resolve()
  await expect.poll(() => draft()!.get()).toEqual({ state: "idle" })
  screen.stop()
  expect(draft()).toBeUndefined()
})

test("a write can fail in preview and retry on the same draft after returning", async () => {
  const clock = virtualClock()
  const jobs: PromiseWithResolvers<void>[] = []
  const screen = openEditor(() => {
    const job = Promise.withResolvers<void>()
    jobs.push(job)
    return job.promise
  }, clock)
  const draft = screen.children.draft!
  draft.view.send.edit!({ draft: "B" })
  clock.advance(1500)
  screen.attempt("preview")
  jobs[0]!.reject(new Error("offline"))
  await expect.poll(() => draft.get().state).toBe("failed")
  screen.attempt("resume")
  expect(screen.children.draft).toBe(draft)
  draft.view.send.retry!()
  jobs[1]!.resolve()
  await expect.poll(() => draft.get().state).toBe("idle")
  screen.stop()
})

const price = data<{ amount: number }>
const approval = machine("asking", {
  asking: { approve: "approved", reject: "denied" },
  approved: price,
  denied: {},
})

test("a typed child result only reaches the owning parent, including after re-entry", () => {
  const checkout = machine("review", {
    review: {
      cancel: "closed",
      replace: to("review"),
      update: stay(() => {}),
      discount: child(approval, {
        done: {
          approved: to("paid", (_, { amount }) => {
            expectTypeOf(amount).toEqualTypeOf<number>()
            return { amount }
          }),
          denied: "closed",
        },
      }),
    },
    paid: price,
    closed: {},
  })
  const create = () => actor(checkout)
  const a = create()
  const b = create()
  const first = a.children.discount!
  const approve = first.view.send.approve!
  a.attempt("update")
  expect(a.children.discount).toBe(first)
  a.attempt("replace")
  expect(approve({ amount: 1 })).toEqual({ status: "stale" })
  expect(a.get().state).toBe("review")
  a.children.discount!.view.send.approve!({ amount: 42 })
  expect(a.get()).toEqual({ state: "paid", data: { amount: 42 } })
  expect(a.children.discount).toBeUndefined()
  b.children.discount!.attempt("reject")
  expect(b.get()).toEqual({ state: "closed" })
  a.stop()
  b.stop()
})

test("a child delivers its final outputs before its result, and cannot start work after completion", () => {
  const trace: string[] = []
  const upload = machine("ready", {
    ready: { send: to("done", () => emit(undefined, { type: "receipt" })) },
    done: { reset: after(1, "ready") },
  })
  const checkout = machine("review", {
    review: {
      transfer: child(upload, { done: { done: stay(() => {}) } }),
    },
  })
  const clock = virtualClock()
  const app = actor(
    record(checkout, ({ event }) => trace.push(event.type)),
    {
      clock,
      children: { transfer: { onOutput: () => trace.push("receipt") } },
    },
  )
  app.children.transfer!.attempt("send")
  expect(trace).toEqual(["receipt", "transfer.done.done"])
  expect(clock.pending).toBe(0)
  expect(app.children.transfer).toBeUndefined()
  app.stop()
})

test("stopping an ancestor aborts a pending grandchild and suppresses late replies", async () => {
  const old = Promise.withResolvers<void>()
  const fresh = Promise.withResolvers<void>()
  const signals: AbortSignal[] = []
  const taskModel = machine("running", {
    running: { upload: task({ done: "complete", fail: "failed" }) },
    complete: {},
    failed: {},
  })
  const middleModel = machine("asking", {
    asking: {
      approve: "approved",
      reject: "denied",
      worker: child(taskModel, { done: { complete: "denied" } }),
    },
    approved: price,
    denied: {},
  })
  const checkout = machine("review", {
    review: {
      middle: child(middleModel, { done: { denied: "closed" } }),
    },
    closed: {},
  })
  const app = actor(checkout, {
    children: {
      middle: {
        children: {
          worker: {
            tasks: {
              upload: (_, { signal }) => {
                signals.push(signal)
                return signals.length === 1 ? old.promise : fresh.promise
              },
            },
          },
        },
      },
    },
  })
  const inner = app.children.middle!
  expect(inner.children.worker?.get().state).toBe("running")
  app.stop()
  expect(signals[0]!.aborted).toBe(true)
  expect(inner.children.worker).toBeUndefined()
  old.resolve()
  await old.promise
  await Promise.resolve()
  expect(app.get().state).toBe("review")
  expect(signals).toHaveLength(1)
})

test("each key seeds one child and only removed games lose their visit", () => {
  const match = data<{ game: string; points: number }>
  const game = machine("off", {
    off: { play: "live" },
    live: on(match, {
      report: to("final", ({ game }, { points }: { points: number }) => ({ game, points })),
    }),
    final: on(match, {}),
  })
  type Board = { games: readonly string[]; scores: ReadonlyMap<string, number> }
  const keyedBoard = machine(
    {
      state: "live",
      data: { games: ["A", "B"] as readonly string[], scores: new Map<string, number>() },
    },
    {
      live: on(data<Board>, {
        show: stay(({ scores }, { games }: { games: string[] }) => {
          const keep = new Set(games)
          return { games: [...games], scores: new Map([...scores].filter(([g]) => keep.has(g))) }
        }),
        games: child(game).each("games", {
          done: {
            final: stay(({ games, scores }, { id, value: { points } }) => ({
              games,
              scores: new Map(scores).set(id, points),
            })),
          },
        }),
      }),
    },
  )
  const board = actor(keyedBoard, {
    children: {
      games: {
        initial: (id) => ({ state: "live", data: { game: id, points: 0 } }),
      },
    },
  })
  const a = board.children.games!.get("A")!
  const b = board.children.games!.get("B")!
  expect(b.get()).toEqual({ state: "live", data: { game: "B", points: 0 } })
  board.attempt("show", { games: ["A", "A"] })
  expect(board.children.games?.get("A")).toBe(a)
  expect(board.children.games?.get("B")).toBeUndefined()
  board.attempt("show", { games: ["B", "A"] })
  expect(b.attempt("report", { points: 10 })).toEqual({ status: "stale" })
  expect(board.get().data.scores.size).toBe(0)
  board.children.games!.get("B")!.view.send.report!({ points: 2 })
  expect(board.get().data.scores).toEqual(new Map([["B", 2]]))
  expect(board.children.games?.get("B")).toBeUndefined()
  expect(board.children.games?.get("A")).toBe(a)
  board.stop()
})

test("the parent state seeds a child and an initial result is queued without starting work", () => {
  const starts: number[] = []
  const tracked = machine("asking", {
    asking: { approve: "approved", reject: "denied" },
    approved: on(price, { track: watch({}) }),
    denied: {},
  })
  const order = machine("open", {
    open: { buy: "review" },
    review: on(price, {
      review: child(tracked, { done: { approved: "paid" } }),
    }),
    paid: price,
  })
  const app = actor(order, {
    children: {
      review: {
        initial: ({ amount }) => ({ state: "approved", data: { amount } }),
        watch: {
          track: ({ amount }) => {
            starts.push(amount)
          },
        },
      },
    },
  })
  app.view.send.buy!({ amount: 42 })
  expect(app.get()).toEqual({ state: "paid", data: { amount: 42 } })
  expect(app.children.review).toBeUndefined()
  expect(starts).toEqual([])
  app.stop()
})

test("a result queued after an exit cannot target a replacement visit", () => {
  const checkout = machine("review", {
    review: {
      replace: to("review"),
      update: stay(() => {}),
      review: child(approval, { done: { denied: "closed" } }),
    },
    closed: {},
  })
  const app = actor(checkout)
  const off = app.subscribe(() => {
    off()
    app.attempt("replace")
    app.children.review!.attempt("reject")
  })
  const first = app.children.review!
  app.attempt("update")
  expect(app.get().state).toBe("review")
  expect(app.children.review).not.toBe(first)
  expect(app.children.review!.get().state).toBe("asking")
  app.stop()
})

test("the last parent reader releases descendants even if the child has readers", () => {
  const cleanups: string[] = []
  const dialogModel = machine("asking", {
    asking: { approve: "approved", reject: "denied", observe: watch({}) },
    approved: price,
    denied: {},
  })
  const checkout = machine("review", {
    review: { dialog: child(dialogModel) },
  })
  const order = actor(checkout, {
    run: "observed",
    children: {
      dialog: {
        watch: {
          observe: () => () => {
            cleanups.push("dismiss")
          },
        },
      },
    },
  })
  expect(order.children.dialog).toBeUndefined()
  const leave = order.subscribe(() => {})
  const first = order.children.dialog!
  const detach = first.subscribe(() => {})
  leave()
  expect(cleanups).toEqual(["dismiss"])
  expect(first.attempt("reject")).toEqual({ status: "stale" })
  expect(order.children.dialog).toBeUndefined()
  const reopen = order.subscribe(() => {})
  expect(order.children.dialog?.get().state).toBe("asking")
  detach()
  expect(cleanups).toEqual(["dismiss"])
  reopen()
  expect(cleanups).toEqual(["dismiss", "dismiss"])
})

test("a failing result mapper closes its child and reports to the parent", () => {
  const errors: unknown[] = []
  const cause = new Error("Approval expired")
  const checkout = machine("review", {
    review: {
      dialog: child(approval, {
        done: {
          denied: to("closed", () => {
            throw cause
          }),
        },
      }),
    },
    closed: {},
  })
  const order = actor(checkout, {
    onError: (error) => errors.push(error),
  })
  order.children.dialog!.attempt("reject")
  expect(errors).toEqual([cause])
  expect(order.children.dialog).toBeUndefined()
  expect(order.get().state).toBe("review")
  order.stop()
})

test("the entire outgoing tree is stale before the first sibling cleanup", () => {
  const sub = machine("live", { live: { poke: stay(() => emit(undefined, { type: "nested" })) } })
  const leaf = machine("live", {
    live: {
      poke: stay(() => emit(undefined, { type: "poked" })),
      hold: watch<void>()({ each: stay(() => emit(undefined, { type: "pushed" })) }),
      sub: child(sub),
    },
  })
  const host = machine("open", {
    open: { close: "closed", items: child(leaf).each(() => ["A", "B"]) },
    closed: {},
  })
  const outputs: string[] = []
  const results: unknown[] = []
  const pushes: (() => void)[] = []
  let cleanup: () => void
  const app = actor(host, {
    children: {
      items: {
        onOutput: ({ type }) => outputs.push(type),
        children: { sub: { onOutput: ({ type }) => outputs.push(type) } },
        watch: {
          hold(_, { push }) {
            return pushes.push(push) === 1 ? () => cleanup() : undefined
          },
        },
      },
    },
  })
  const b = app.children.items!.get("B")!
  const direct = b.view.send.poke!
  const nested = b.children.sub!.view.send.poke!
  cleanup = () => {
    results.push(app.get().state, direct(), nested())
    pushes[1]!()
  }
  app.view.send.close!()
  expect(results).toEqual(["closed", { status: "stale" }, { status: "stale" }])
  expect(outputs).toEqual([])
  app.stop()
})

test("keyed child done passes { id, value } to trusted destinations and restricts .each to unconfigured builders", () => {
  const worker = machine("running", {
    running: { finish: "finished" },
    finished: data<{ score: number }>,
  })
  const parent = machine(
    { state: "open", data: { ids: ["A"] as readonly string[] } },
    {
      open: on(data<{ ids: readonly string[] }>, {
        workers: child(worker).each("ids", { done: { finished: "recorded" } }),
      }),
      recorded: data<{ id: string; value: { readonly score: number } }>,
    },
  )
  const app = actor(parent)
  app.children.workers!.get("A")!.view.send.finish!({ score: 9 })
  expect(app.get()).toEqual({
    state: "recorded",
    data: { id: "A", value: { score: 9 } },
  })
  app.stop()

  const configured = child(worker, { done: { finished: "recorded" } })
  expect("each" in configured).toBe(false)
  // @ts-expect-error .each is unavailable after options are supplied
  void configured.each
  const keyed = child(worker).each("ids")
  // @ts-expect-error .each cannot be chained twice
  void keyed.each

  // Single child() rejects excess keys at compile time and ignores them at runtime; .each(() => []) stays a Map.
  const badOpts = { when: () => true, keys: () => ["x"] as const }
  // @ts-expect-error keys is not allowed on single child()
  child(worker, badOpts)
  const singleAtRuntime = machine("open", {
    open: {
      solo: child(worker, badOpts as { when: () => boolean }),
      empty: child(worker).each(() => [] as readonly never[]),
    },
  })
  const srApp = actor(singleAtRuntime)
  expect(srApp.children.solo?.get().state).toBe("running")
  expect(srApp.children.empty).toBeUndefined()
  expectTypeOf(srApp.children.empty).toEqualTypeOf<
    ReadonlyMap<never, ChildOf<typeof worker>> | undefined
  >()
  srApp.stop()
})
