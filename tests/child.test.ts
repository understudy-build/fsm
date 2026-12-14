import { expect, expectTypeOf, test } from "vitest"
import {
  on,
  keyed,
  waitFor,
  actor,
  after,
  slot,
  emit,
  machine,
  state,
  stay,
  task,
  to,
} from "../src/index.js"
import { virtualClock } from "../src/verify.js"
import { dashboard } from "../examples/scoreboards.js"
import { openEditor } from "../examples/editor.js"

test("the draft survives preview, uses the editor clock and is revoked when the editor closes", async () => {
  const clock = virtualClock()
  const writes: { text: string; signal: AbortSignal }[] = []
  const pending = Promise.withResolvers<void>()
  const fresh = Promise.withResolvers<void>()
  const screen = openEditor(({ current }, { signal }) => {
    writes.push({ text: current, signal })
    return writes.length === 1 ? pending.promise : fresh.promise
  }, clock)
  const draft = () => screen.children.draft
  const first = draft()!
  const edit = first.at("idle")!.edit
  edit({ draft: "A" })
  clock.advance(1499)
  screen.send("preview")
  expect(draft()).toBe(first)
  expect(writes).toHaveLength(0)
  clock.advance(1)
  const late = first.at("saving")!.edit
  expect(writes.map((w) => w.text)).toEqual(["A"])
  screen.at("preview")!.close()
  expect(writes[0]!.signal.aborted).toBe(true)
  expect(draft()).toBeUndefined()
  screen.send("reopen")
  expect(draft()).not.toBe(first)
  expect(first.send({ _tag: "edit", draft: "late" })).toEqual({ _tag: "stale" })
  expect(first.at("saving")!.edit({ draft: "later" })).toEqual({ _tag: "stale" })
  expect(first.can({ _tag: "edit", draft: "late" })).toBe(false)
  expect(late({ draft: "old" })).toEqual({ _tag: "stale" })
  draft()!.at("idle")!.edit({ draft: "B" })
  clock.advance(1500)
  pending.resolve()
  await pending.promise
  expect(draft()!.get()).toEqual({ _tag: "saving", current: "B" })
  expect(writes[1]!.signal.aborted).toBe(false)
  fresh.resolve()
  await expect.poll(() => draft()!.get()).toEqual({ _tag: "idle" })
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
  draft.at("idle")!.edit({ draft: "B" })
  clock.advance(1500)
  screen.send("preview")
  jobs[0]!.reject(new Error("offline"))
  await expect.poll(() => draft.get()._tag).toBe("failed")
  screen.send("resume")
  expect(screen.children.draft).toBe(draft)
  draft.at("failed")!.retry()
  jobs[1]!.resolve()
  await expect.poll(() => draft.get()._tag).toBe("idle")
  screen.stop()
})

const price = state(({ amount }: { amount: number }) => ({ amount }))
const approval = machine("asking", {
  asking: { approve: "approved", reject: "denied" },
  approved: price({}),
  denied: {},
})
const checkout = machine("review", {
  review: { apply: "paid", cancel: "closed", replace: "review", update: stay(() => ({})) },
  paid: price({}),
  closed: {},
})

test("a typed child result only reaches the owning parent, including after re-entry", () => {
  const discount = slot(approval, {
    done: {
      approved: ({ amount }) => {
        expectTypeOf(amount).toEqualTypeOf<number>()
        return { _tag: "apply", amount }
      },
      denied: "cancel",
    },
  })
  const create = () => actor(checkout, { work: on({ review: discount }) }).start()
  const a = create()
  const b = create()
  const first = discount.get(a)!
  const approve = first.at("asking")!.approve
  a.send("update")
  expect(discount.get(a)).toBe(first)
  a.send("replace")
  expect(approve({ amount: 1 })).toEqual({ _tag: "stale" })
  expect(a.get()._tag).toBe("review")
  discount.get(a)!.at("asking")!.approve({ amount: 42 })
  expect(a.get()).toEqual({ _tag: "paid", amount: 42 })
  expect(discount.get(a)).toBeUndefined()
  discount.get(b)!.send("reject")
  expect(b.get()).toEqual({ _tag: "closed" })
  a.stop()
  b.stop()
})

test("a child delivers its final outputs before its result, and cannot start work after completion", () => {
  const trace: string[] = []
  const upload = machine("ready", {
    ready: { send: to("done", () => emit({}, { _tag: "receipt" })) },
    done: { reset: after(1, "ready") },
  })
  const transfer = slot(upload, {
    onOutput: { receipt: () => trace.push("receipt") },
    done: { done: "update" },
  })
  const clock = virtualClock()
  const app = actor(checkout, {
    clock,
    work: on({ review: transfer }),
    onStep: ({ event }) => trace.push(event._tag),
  }).start()
  transfer.get(app)!.send("send")
  expect(trace).toEqual(["receipt", "update"])
  expect(clock.pending).toBe(0)
  expect(transfer.get(app)).toBeUndefined()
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
  const worker = slot(taskModel, {
    tasks: {
      upload: (_, { signal }) => {
        signals.push(signal)
        return signals.length === 1 ? old.promise : fresh.promise
      },
    },
    done: { complete: "reject" },
  })
  const middle = slot(approval, { work: on({ asking: worker }), done: { denied: "cancel" } })
  const app = actor(checkout, { work: on({ review: middle }) }).start()
  const inner = middle.get(app)!
  expect(worker.get(inner)?.get()._tag).toBe("running")
  app.stop()
  expect(signals[0]!.aborted).toBe(true)
  expect(worker.get(inner)).toBeUndefined()
  app.start()
  old.resolve()
  await old.promise
  await Promise.resolve()
  expect(app.get()._tag).toBe("review")
  expect(signals[1]!.aborted).toBe(false)
  fresh.resolve()
  const closed = await waitFor(app, { tag: "closed", signal: AbortSignal.timeout(1000) })
  expectTypeOf(closed._tag).toEqualTypeOf<"closed">()
  expect(signals).toHaveLength(2)
  app.stop()
})

test("each key seeds one child and only removed games lose their visit", () => {
  const match = state(({ game, points }: { game: string; points: number }) => ({ game, points }))
  const game = machine("off", {
    off: { play: "live" },
    live: match({
      report: to("final", ({ game }, { points }: { points: number }) => ({ game, points })),
    }),
    final: match({}),
  })
  const games = slot(game, {
    initial: (game: string) => ({ _tag: "live", game, points: 0 }),
    done: { final: ({ game, points }) => ({ _tag: "score", game, points }) },
  })
  const board = actor(dashboard, { each: keyed({ keys: ({ games }) => games, run: games }) }).start()
  const a = games.get(board, "A")!
  const b = games.get(board, "B")!
  expect(b.get()).toEqual({ _tag: "live", game: "B", points: 0 })
  board.send({ _tag: "show", games: ["A", "A"] })
  expect(games.get(board, "A")).toBe(a)
  expect(games.get(board, "B")).toBeUndefined()
  board.send({ _tag: "show", games: ["B", "A"] })
  expect(b.send({ _tag: "report", points: 10 })).toEqual({ _tag: "stale" })
  expect(board.get().scores.size).toBe(0)
  games.get(board, "B")!.at("live")!.report({ points: 2 })
  expect(board.get().scores).toEqual(new Map([["B", 2]]))
  expect(games.get(board, "B")).toBeUndefined()
  expect(games.get(board, "A")).toBe(a)
  board.stop()
})

test("the parent state seeds a child and an initial result is queued without starting work", () => {
  const starts: number[] = []
  const review = slot(approval, {
    initial: ({ amount }: { amount: number }) => ({ _tag: "approved", amount }),
    done: { approved: ({ amount }) => ({ _tag: "apply", amount }) },
    work: on({
      approved: ({ amount }) => {
        starts.push(amount)
      },
    }),
  })
  const order = machine("open", {
    open: { buy: "review" },
    review: price({ apply: "paid" }),
    paid: price({}),
  })
  const app = actor(order, { work: on({ review }) }).start()
  app.at("open")!.buy({ amount: 42 })
  expect(app.get()).toEqual({ _tag: "paid", amount: 42 })
  expect(review.get(app)).toBeUndefined()
  expect(starts).toEqual([])
  app.stop()
})

test("a result queued after an exit cannot target a replacement visit", () => {
  const review = slot(approval, { done: { denied: "cancel" } })
  const app = actor(checkout, {
    work: on({ review }),
    onStep: ({ event }) => {
      if (event._tag !== "update") return
      app.send("replace")
      review.get(app)!.send("reject")
    },
  }).start()
  const first = review.get(app)!
  app.send("update")
  expect(app.get()._tag).toBe("review")
  expect(review.get(app)).not.toBe(first)
  expect(review.get(app)!.get()._tag).toBe("asking")
  app.stop()
})

test("the last parent reader releases descendants even if the child has readers", () => {
  const cleanups: string[] = []
  const dialog = slot(approval, {
    work: on({
      asking: () => () => {
        cleanups.push("dismiss")
      },
    }),
  })
  const order = actor(checkout, { work: on({ review: dialog }) })
  expect(dialog.get(order)).toBeUndefined()
  const leave = order.subscribe(() => {})
  const first = dialog.get(order)!
  const detach = first.subscribe(() => {})
  leave()
  expect(cleanups).toEqual(["dismiss"])
  expect(first.send("reject")).toEqual({ _tag: "stale" })
  expect(dialog.get(order)).toBeUndefined()
  const reopen = order.subscribe(() => {})
  expect(dialog.get(order)?.get()._tag).toBe("asking")
  detach()
  expect(cleanups).toEqual(["dismiss"])
  reopen()
  expect(cleanups).toEqual(["dismiss", "dismiss"])
})

test("a failing result mapper closes its child and reports to the parent", () => {
  const errors: unknown[] = []
  const cause = new Error("Approval expired")
  const dialog = slot(approval, {
    done: {
      denied: () => {
        throw cause
      },
    },
  })
  const order = actor(checkout, {
    work: on({ review: dialog }),
    onError: (error) => errors.push(error),
  }).start()
  dialog.get(order)!.send("reject")
  expect(errors).toEqual([cause])
  expect(dialog.get(order)).toBeUndefined()
  expect(order.get()._tag).toBe("review")
  order.stop()
})
