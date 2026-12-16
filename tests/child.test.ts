import { expect, expectTypeOf, test } from "vitest"
import {
  waitFor,
  actor,
  after,
  child,
  emit,
  machine,
  state,
  stay,
  task,
  to,
  watch,
  type ChildOf,
} from "../src/index.js"
import { virtualClock } from "../src/verify.js"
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
  screen.attempt("preview")
  expect(draft()).toBe(first)
  expect(writes).toHaveLength(0)
  clock.advance(1)
  const late = first.at("saving")!.edit
  expect(writes.map((w) => w.text)).toEqual(["A"])
  screen.at("preview")!.close()
  expect(writes[0]!.signal.aborted).toBe(true)
  expect(draft()).toBeUndefined()
  screen.attempt("reopen")
  expect(draft()).not.toBe(first)
  expect(first.attempt({ _tag: "edit", draft: "late" })).toEqual({ _tag: "stale" })
  expect(first.at("saving")).toBeUndefined()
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
  screen.attempt("preview")
  jobs[0]!.reject(new Error("offline"))
  await expect.poll(() => draft.get()._tag).toBe("failed")
  screen.attempt("resume")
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

test("a typed child result only reaches the owning parent, including after re-entry", () => {
  const checkout = machine("review", {
    review: {
      cancel: "closed",
      replace: "review",
      update: stay(() => ({})),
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
    paid: price({}),
    closed: {},
  })
  const create = () => actor(checkout).start()
  const a = create()
  const b = create()
  const first = a.children.discount!
  const approve = first.at("asking")!.approve
  a.attempt("update")
  expect(a.children.discount).toBe(first)
  a.attempt("replace")
  expect(approve({ amount: 1 })).toEqual({ _tag: "stale" })
  expect(a.get()._tag).toBe("review")
  a.children.discount!.at("asking")!.approve({ amount: 42 })
  expect(a.get()).toEqual({ _tag: "paid", amount: 42 })
  expect(a.children.discount).toBeUndefined()
  b.children.discount!.attempt("reject")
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
  const checkout = machine("review", {
    review: {
      transfer: child(upload, { done: { done: stay(() => ({})) } }),
    },
  })
  const clock = virtualClock()
  const app = actor(checkout, {
    clock,
    children: { transfer: { onOutput: { receipt: () => trace.push("receipt") } } },
    onStep: ({ event }) => trace.push(event._tag),
  }).start()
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
    approved: price({}),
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
  }).start()
  const inner = app.children.middle!
  expect(inner.children.worker?.get()._tag).toBe("running")
  app.stop()
  expect(signals[0]!.aborted).toBe(true)
  expect(inner.children.worker).toBeUndefined()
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
  type Board = { games: readonly string[]; scores: ReadonlyMap<string, number> }
  const keyedBoard = machine(
    { _tag: "live", games: ["A", "B"] as readonly string[], scores: new Map<string, number>() },
    {
      live: state<Board>()({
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
        initial: (id) => ({ _tag: "live", game: id, points: 0 }),
      },
    },
  }).start()
  const a = board.children.games!.get("A")!
  const b = board.children.games!.get("B")!
  expect(b.get()).toEqual({ _tag: "live", game: "B", points: 0 })
  board.attempt({ _tag: "show", games: ["A", "A"] })
  expect(board.children.games?.get("A")).toBe(a)
  expect(board.children.games?.get("B")).toBeUndefined()
  board.attempt({ _tag: "show", games: ["B", "A"] })
  expect(b.attempt({ _tag: "report", points: 10 })).toEqual({ _tag: "stale" })
  expect(board.get().scores.size).toBe(0)
  board.children.games!.get("B")!.at("live")!.report({ points: 2 })
  expect(board.get().scores).toEqual(new Map([["B", 2]]))
  expect(board.children.games?.get("B")).toBeUndefined()
  expect(board.children.games?.get("A")).toBe(a)
  board.stop()
})

test("the parent state seeds a child and an initial result is queued without starting work", () => {
  const starts: number[] = []
  const tracked = machine("asking", {
    asking: { approve: "approved", reject: "denied" },
    approved: price({ track: watch({}) }),
    denied: {},
  })
  const order = machine("open", {
    open: { buy: "review" },
    review: price({
      review: child(tracked, { done: { approved: "paid" } }),
    }),
    paid: price({}),
  })
  const app = actor(order, {
    children: {
      review: {
        initial: ({ amount }) => ({ _tag: "approved", amount }),
        watch: {
          track: ({ amount }) => {
            starts.push(amount)
          },
        },
      },
    },
  }).start()
  app.at("open")!.buy({ amount: 42 })
  expect(app.get()).toEqual({ _tag: "paid", amount: 42 })
  expect(app.children.review).toBeUndefined()
  expect(starts).toEqual([])
  app.stop()
})

test("a result queued after an exit cannot target a replacement visit", () => {
  const checkout = machine("review", {
    review: {
      replace: "review",
      update: stay(() => ({})),
      review: child(approval, { done: { denied: "closed" } }),
    },
    closed: {},
  })
  const app = actor(checkout, {
    onStep: ({ event }) => {
      if (event._tag !== "update") return
      app.attempt("replace")
      app.children.review!.attempt("reject")
    },
  }).start()
  const first = app.children.review!
  app.attempt("update")
  expect(app.get()._tag).toBe("review")
  expect(app.children.review).not.toBe(first)
  expect(app.children.review!.get()._tag).toBe("asking")
  app.stop()
})

test("the last parent reader releases descendants even if the child has readers", () => {
  const cleanups: string[] = []
  const dialogModel = machine("asking", {
    asking: { approve: "approved", reject: "denied", observe: watch({}) },
    approved: price({}),
    denied: {},
  })
  const checkout = machine("review", {
    review: { dialog: child(dialogModel) },
  })
  const order = actor(checkout, {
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
  expect(first.attempt("reject")).toEqual({ _tag: "stale" })
  expect(order.children.dialog).toBeUndefined()
  const reopen = order.subscribe(() => {})
  expect(order.children.dialog?.get()._tag).toBe("asking")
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
  }).start()
  order.children.dialog!.attempt("reject")
  expect(errors).toEqual([cause])
  expect(order.children.dialog).toBeUndefined()
  expect(order.get()._tag).toBe("review")
  order.stop()
})

test("the entire outgoing tree is stale before the first sibling cleanup", () => {
  const sub = machine("live", { live: { poke: stay(() => emit({}, { _tag: "nested" })) } })
  const leaf = machine("live", {
    live: {
      poke: stay(() => emit({}, { _tag: "poked" })),
      hold: watch<void>()({ each: stay(() => emit({}, { _tag: "pushed" })) }),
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
        onOutput: ({ _tag }) => outputs.push(_tag),
        children: { sub: { onOutput: ({ _tag }) => outputs.push(_tag) } },
        watch: {
          hold(_, { push }) {
            return pushes.push(push) === 1 ? () => cleanup() : undefined
          },
        },
      },
    },
  }).start()
  const b = app.children.items!.get("B")!
  const direct = b.at("live")!.poke
  const nested = b.children.sub!.at("live")!.poke
  cleanup = () => {
    results.push(app.get()._tag, direct(), nested())
    pushes[1]!()
  }
  app.at("open")!.close()
  expect(results).toEqual(["closed", { _tag: "stale" }, { _tag: "stale" }])
  expect(outputs).toEqual([])
  app.stop()
})

test("keyed child done passes { id, value } to projectors and restricts .each to unconfigured builders", () => {
  const worker = machine("running", {
    running: { finish: "finished" },
    finished: state<{ score: number }>().pick(["score"])({}),
  })
  const parent = machine(
    { _tag: "open", ids: ["A"] as readonly string[] },
    {
      open: state<{ ids: readonly string[] }>()({
        workers: child(worker).each("ids", { done: { finished: "recorded" } }),
      }),
      recorded: state(
        ({
          id,
          value,
        }: {
          id: string
          value: { readonly _tag: "finished"; readonly score: number }
        }) => ({
          id,
          value,
        }),
      )({}),
    },
  )
  const app = actor(parent).start()
  app.children.workers!.get("A")!.at("running")!.finish({ score: 9 })
  expect(app.get()).toEqual({
    _tag: "recorded",
    id: "A",
    value: { _tag: "finished", score: 9 },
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
  const srApp = actor(singleAtRuntime).start()
  expect(srApp.children.solo?.get()._tag).toBe("running")
  expect(srApp.children.empty).toBeUndefined()
  expectTypeOf(srApp.children.empty).toEqualTypeOf<
    ReadonlyMap<never, ChildOf<typeof worker>> | undefined
  >()
  srApp.stop()
})
