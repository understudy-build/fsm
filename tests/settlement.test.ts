import { emit, type OutputOf } from "../src/output.js"
import { expect, test } from "vitest"
import * as f from "../src/index.js"

const instant = f.machine("done", { done: {} })
const noisy = f.machine("boot", {
  boot: {
    ready: f.when(
      () => true,
      f.to("live", () => emit({}, { _tag: "started" })),
    ),
  },
  live: {},
})

test("an immediate parent exit prevents a later sibling from starting", () => {
  const panel = f.machine("idle", {
    idle: { open: "open" },
    open: {
      first: f.child(instant, { done: { done: "closed" } }),
      second: f.child(noisy),
    },
    closed: {},
  })
  const outputs: OutputOf<typeof noisy>[] = []
  const app = f.actor(panel, { children: { second: { onOutput: (out) => outputs.push(out) } } }).start()
  app.at("idle")!.open()
  const step = f.position(panel).next.open()
  expect(app.get()).toEqual({ _tag: "closed" })
  expect(step.state).toEqual(app.get())
  expect(outputs).toEqual([])
  expect(step.outputs).toEqual(outputs)
  app.stop()
})

test("nested startup replies settle before the caller narrows the parent", () => {
  const check = f.machine("checking", {
    checking: { result: f.child(instant, { done: { done: "approved" } }) },
    approved: {},
  })
  const panel = f.machine("idle", {
    idle: { submit: "waiting" },
    waiting: { check: f.child(check, { done: { approved: "accepted" } }) },
    accepted: { reset: "idle" },
  })
  const app = f.actor(panel).start()
  app.at("idle")!.submit()
  const { position } = f.position(panel).next.submit()
  expect(position.state).toEqual(app.get())
  // @ts-expect-error a child reply may have already left the declared destination
  const waiting: "waiting" = position.state._tag
  void waiting
  if (!position.is("accepted")) throw Error("missing second reply")
  const idle: "idle" = position.next.reset().state._tag
  expect(idle).toBe("idle")
  app.stop()
})

test("a keyed completion removes later keys before their startup outputs", () => {
  const jobs = f.machine("boot", {
    boot: {
      finish: f.when(
        () => true,
        f.to("done", () => emit({}, { _tag: "started" })),
      ),
    },
    done: {},
  })
  const parent = f.machine("idle", {
    idle: { open: "open" },
    open: f.state<{ ids: readonly number[] }>()({
      jobs: f.child(jobs).each("ids", {
        done: { done: f.stay(() => ({ ids: [] })) },
      }),
    }),
  })
  const outputs: OutputOf<typeof jobs>[] = []
  const app = f.actor(parent, { children: { jobs: { onOutput: (out) => outputs.push(out) } } }).start()
  const input = { ids: [1, 2, 3] }
  app.at("idle")!.open(input)
  const step = f.position(parent).next.open(input)
  expect(step.state).toEqual(app.get())
  expect(outputs).toEqual([{ _tag: "started" }])
  expect(step.outputs).toEqual(outputs)
  app.stop()
})

test("join results preserve own names on either immutable branch", () => {
  const side = f.machine("on", { on: { stop: "off" }, off: {} })
  const panel = f.machine("open", {
    open: {
      both: f.join({ ["__proto__"]: [side, "off"], right: [side, "off"] }, "closed"),
      constructor: f.child(side, { when: () => false }),
    },
    closed: {},
  })
  const start = f.position(panel)
  expect(start.children.constructor).toBeUndefined()
  const app = f.actor(panel).start()
  for (const name of ["__proto__", "right"] as const) {
    app.children[name]!.at("on")!.stop()
  }
  expect(app.get()._tag).toBe("closed")
  if (!start.hasChild("__proto__")) throw Error()
  const left = start.advance("__proto__", (child) => {
    if (!child.is("on")) throw Error()
    return child.next.stop()
  }).position
  if (!left.is("open") || !left.hasChild("right")) throw Error()
  const end = left.advance("right", (child) => {
    if (!child.is("on")) throw Error()
    return child.next.stop()
  })
  expect(end.state).toEqual(app.get())
  expect(start.hasChild("__proto__")).toBe(true)
  app.stop()
})

test("a completion can activate a large family without reselecting keys for every sibling", () => {
  const size = 1_001
  let selections = 0
  const ids = Array.from({ length: size }, (_, i) => i)
  const model = f.machine("boot", {
    boot: { ready: f.child(instant, { done: { done: f.to("open", () => ({ count: 0 })) } }) },
    open: f.state<{ count: number }>()({
      jobs: f.child(instant).each(
        () => {
          selections++
          return ids
        },
        {
          done: { done: f.stay(({ count }) => ({ count: count + 1 })) },
        },
      ),
    }),
  })
  const pure = f.position(model)
  expect(pure.state).toEqual({ _tag: "open", count: size })
  expect(selections).toBe(size + 1)
  selections = 0
  const app = f.actor(model).start()
  expect(app.get()).toEqual(pure.state)
  expect(selections).toBe(size + 1)
  app.stop()
})

test("mixed work keeps declaration order and revokes an earlier watch on immediate exit", () => {
  const model = f.machine("open", {
    open: {
      first: f.watch({}),
      check: f.child(instant, { done: { done: "closed" } }),
      last: f.watch({}),
    },
    closed: {},
  })
  const events: string[] = []
  const app = f
    .actor(model, {
      watch: {
        first() {
          events.push("first")
          return () => {
            events.push("closed")
          }
        },
        last() {
          events.push("last")
        },
      },
    })
    .start()
  expect(app.get()).toEqual(f.position(model).state)
  expect(events).toEqual(["first", "closed"])
  app.stop()
})

test("a same-tag completion may start a fresh visit after a stay", () => {
  const panel = f.machine(
    { _tag: "open", enabled: false },
    {
      open: f.state<{ enabled: boolean }>()({
        enable: f.stay(() => ({ enabled: true })),
        item: f.child(instant, {
          when: ({ enabled }) => enabled,
          done: { done: f.to("open", () => ({ enabled: false })) },
        }),
      }),
    },
  )
  const step = f.position(panel).next.enable()
  expect(step.kind).toBe("enter")
  // @ts-expect-error a startup completion may re-enter even when the public route stays
  const stayed: "stay" = step.kind
  void stayed
  const app = f.actor(panel).start()
  const previous = app.at("open")!.enable
  previous()
  expect(app.get()).toEqual(step.state)
  expect(previous()).toEqual({ _tag: "stale" })
  app.stop()
})

test("a terminal position has no descendants, even when its row declares a child", () => {
  const leaf = f.machine("on", { on: {} })
  const inner = f.machine("ready", { ready: { finish: "done" }, done: { desc: f.child(leaf) } })
  const outer = f.machine("open", {
    open: { sub: f.child(inner, { done: { done: "closed" } }) },
    closed: {},
  })
  const start = f.position(outer)
  if (!start.is("open")) throw Error()
  const result = start.advance("sub", (sub) => {
    if (!sub.is("ready")) throw Error()
    const step = sub.next.finish()
    expect(step.position.children.desc).toBeUndefined()
    // @ts-expect-error reaching the owning exit suppresses descendants
    const desc: f.TreeOf<typeof leaf> = step.position.children.desc
    void desc
    return step
  })
  expect(result.state._tag).toBe("closed")
})

test("key changes and child steps agree with a live actor for all three-action traces", () => {
  const item = f.machine("new", {
    new: { edit: "edited" },
    edited: { save: f.to("saved", () => emit({}, { _tag: "saved" })) },
    saved: {},
  })
  const panel = f.machine(
    { _tag: "open", ids: [1, 2] as readonly number[], count: 0 },
    {
      open: f.state<{ ids: readonly number[]; count: number }>()({
        select: f.stay(({ count }, { ids }: { ids: number[] }) => ({ ids, count })),
        items: f.child(item).each("ids", {
          done: {
            saved: f.stay(({ ids, count }, { id }) =>
              emit({ ids, count: count + 1 }, { _tag: "counted", id }),
            ),
          },
        }),
      }),
    },
  )
  const actions = [1, 2, [1], [2, 1]]
  const traces = actions.flatMap((a) => actions.flatMap((b) => actions.map((c) => [a, b, c])))
  for (const trace of traces) {
    const outputs: (OutputOf<typeof item> | OutputOf<typeof panel>)[] = []
    const app = f
      .actor(panel, {
        children: { items: { onOutput: (out) => outputs.push(out) } },
        onOutput: (out) => outputs.push(out),
      })
      .start()
    const initial = f.position(panel)
    let pos = initial
    for (const action of trace) {
      outputs.length = 0
      if (typeof action === "number") {
        const ref = app.children.items?.get(action)
        if (ref?.get()._tag === "new") ref.at("new")!.edit()
        else ref?.at("edited")!.save()
        const result = pos.advance("items", {
          key: action,
          step: (child) => {
            if (child.is("new")) return child.next.edit()
            if (child.is("edited")) return child.next.save()
            throw Error("completed child still active")
          },
        })
        expect(result._tag, JSON.stringify(trace)).toBe(ref ? "accepted" : "missing")
        expect(result._tag === "accepted" ? result.outputs : []).toEqual(outputs)
        if (result._tag === "accepted") pos = result.position
      } else {
        app.at("open")!.select({ ids: action })
        const result = pos.next.select({ ids: action })
        expect(result.outputs).toEqual(outputs)
        pos = result.position
      }
      expect(pos.state, JSON.stringify(trace)).toEqual(app.get())
      expect([...pos.children.items].map(([key, child]) => [key, child.state])).toEqual(
        [...(app.children.items ?? [])].map(([key, child]) => [key, child.get()]),
      )
    }
    expect(initial.children.items.get(1)?.state._tag).toBe("new")
    app.stop()
  }
})

test("stopping the parent while computing child input prevents startup", () => {
  const model = f.machine("open", { open: { child: f.child(noisy) } })
  let starts = 0
  const app = f.actor(model, {
    children: {
      child: {
        initial: () => {
          app.stop()
          return { _tag: "boot" }
        },
        onOutput: () => {
          starts++
        },
      },
    },
  })
  app.start()
  expect(starts).toBe(0)
  expect(app.children.child).toBeUndefined()
})

test("a restart during cleanup keeps the replacement sibling visible", () => {
  const item = f.machine("live", { live: { listen: f.watch({}) } })
  const model = f.machine("open", { open: { first: f.child(item), second: f.child(instant) } })
  let restart = true
  const app = f.actor(model, {
    children: {
      first: {
        watch: {
          listen: () => () => {
            if (restart) app.start()
          },
        },
      },
    },
  })
  app.start()
  const ref = app.children.second
  app.stop()
  restart = false
  expect(app.children.second).not.toBe(ref)
  expect(f.observe(app).get().children.second?.state).toEqual({ _tag: "done" })
  app.stop()
})

test("an owned exit skips descendant selectors and work guards, then cleans up the old visit", () => {
  const events: string[] = []
  const leaf = f.machine("on", { on: { update: "on" } })
  const check = f.machine("ready", {
    ready: {
      finish: f.to("done", () => emit({}, { _tag: "finished" })),
      feed: f.watch({}),
      current: f.child(leaf),
    },
    done: {
      items: f.child(leaf).each(() => [NaN]),
      monitor: f.watch({
        when: () => {
          throw Error("terminal guard")
        },
      }),
    },
  })
  const panel = f.machine("checking", {
    checking: { check: f.child(check, { done: { done: "closed" } }) },
    closed: {},
  })
  const start = f.position(panel)
  if (!start.is("checking")) throw Error()
  const pure = start.advance("check", (child) => {
    if (!child.is("ready")) throw Error()
    return child.next.finish()
  })
  const app = f
    .actor(panel, {
      children: {
        check: {
          onOutput: () => events.push(update()._tag),
          watch: {
            feed: () => () => events.push("cleanup"),
            monitor() {
              events.push("started")
            },
          },
        },
      },
    })
    .start()
  const update = app.children.check!.children.current!.at("on")!.update
  app.children.check!.at("ready")!.finish()
  expect(app.get()).toEqual(pure.state)
  expect(app.get()._tag).toBe("closed")
  expect(events).toEqual(["cleanup", "stale"])
  expect(app.children.check).toBeUndefined()
  app.stop()
})

test("live child views follow selection order without replacing retained children", () => {
  const item = f.machine("active", { active: { edit: "changed" }, changed: {} })
  const model = f.machine(
    { _tag: "open", ids: [1, 2] as readonly number[] },
    {
      open: f.state<{ ids: readonly number[] }>()({
        select: f.stay((_, { ids }: { ids: number[] }) => ({ ids })),
        items: f.child(item).each("ids"),
      }),
    },
  )
  const app = f.actor(model).start()
  const source = f.observe(app)
  const before = source.get().children.items!
  const first = app.children.items!.get(1)!
  const orders: number[][] = []
  const leave = source.subscribe(() => orders.push([...source.get().children.items!.keys()]))
  const ids = [2, 1]
  app.at("open")!.select({ ids })
  const pure = f.position(model).next.select({ ids }).position
  expect(orders).toEqual([ids])
  expect([...before.keys()]).toEqual([1, 2])
  expect([...source.get().children.items!.keys()]).toEqual([...pure.children.items.keys()])
  expect(source.get().children.items!.get(1)).toBe(before.get(1))
  expect(app.children.items!.get(1)).toBe(first)
  app.at("open")!.select({ ids: [3, 1, 2] })
  first.at("active")!.edit()
  const items = source.get().children.items!
  expect([...items.keys()]).toEqual([3, 1, 2])
  expect(items.get(1)?.state._tag).toBe("changed")
  leave()
  app.stop()
})
