import { expect, test } from "vitest"

import { watch } from "../src/activities.js"
import * as compose from "../src/compose.js"
import * as f from "../src/index.js"
import { explore, simulate } from "../src/verify.js"
import { emit, type OutputOf, when } from "../src/workflow.js"
import { at } from "./record.js"

const instant = f.machine("done", { done: {} })
const noisy = f.machine("boot", {
  boot: {
    ready: when(
      () => true,
      f.to("live", () => emit(undefined, { type: "started" })),
    ),
  },
  live: {},
})

test("an immediate parent exit prevents a later sibling from starting", () => {
  const panel = f.machine("idle", {
    idle: { open: "open" },
    open: {
      first: compose.child(instant, { done: { done: "closed" } }),
      second: compose.child(noisy),
    },
    closed: {},
  })
  const outputs: OutputOf<typeof noisy>[] = []
  const app = f.actor(panel, { children: { second: { onOutput: (out) => outputs.push(out) } } })
  app.view.send.open!()
  const step = compose.position(panel).next.open()
  expect(app.get()).toEqual({ state: "closed" })
  expect(at(step)).toEqual(app.get())
  expect(outputs).toEqual([])
  expect(step.outputs).toEqual(outputs)
  app.stop()
})

test("nested startup replies settle before the caller narrows the parent", () => {
  const check = f.machine("checking", {
    checking: { result: compose.child(instant, { done: { done: "approved" } }) },
    approved: {},
  })
  const panel = f.machine("idle", {
    idle: { submit: "waiting" },
    waiting: { check: compose.child(check, { done: { approved: "accepted" } }) },
    accepted: { reset: "idle" },
  })
  const app = f.actor(panel)
  app.view.send.submit!()
  const { position } = compose.position(panel).next.submit()
  expect(at(position)).toEqual(app.get())
  // @ts-expect-error a child reply may have already left the declared destination
  const waiting: "waiting" = position.state
  void waiting
  if (!position.is("accepted")) throw Error("missing second reply")
  const idle: "idle" = position.next.reset().state
  expect(idle).toBe("idle")
  app.stop()
})

test("a keyed completion removes later keys before their startup outputs", () => {
  const jobs = f.machine("boot", {
    boot: {
      finish: when(
        () => true,
        f.to("done", () => emit(undefined, { type: "started" })),
      ),
    },
    done: {},
  })
  const parent = f.machine("idle", {
    idle: { open: "open" },
    open: f.on(f.data<{ ids: readonly number[] }>, {
      jobs: compose.child(jobs).each("ids", {
        done: { done: f.stay(() => ({ ids: [] })) },
      }),
    }),
  })
  const outputs: OutputOf<typeof jobs>[] = []
  const app = f.actor(parent, { children: { jobs: { onOutput: (out) => outputs.push(out) } } })
  const input = { ids: [1, 2, 3] }
  app.view.send.open!(input)
  const step = compose.position(parent).next.open(input)
  expect(at(step)).toEqual(app.get())
  expect(outputs).toEqual([{ type: "started" }])
  expect(step.outputs).toEqual(outputs)
  app.stop()
})

test("join results preserve own names on either immutable branch", () => {
  const side = f.machine("on", { on: { stop: "off" }, off: {} })
  const panel = f.machine("open", {
    open: {
      both: compose.join({ ["__proto__"]: [side, "off"], right: [side, "off"] }, "closed"),
      constructor: compose.child(side, { when: () => false }),
    },
    closed: {},
  })
  const start = compose.position(panel)
  expect(start.children.constructor).toBeUndefined()
  const app = f.actor(panel)
  for (const name of ["__proto__", "right"] as const) {
    app.children[name]!.view.send.stop!()
  }
  expect(app.get().state).toBe("closed")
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
  expect(at(end)).toEqual(app.get())
  expect(start.hasChild("__proto__")).toBe(true)
  app.stop()
})

test("a completion can activate a large family without reselecting keys for every sibling", () => {
  const size = 1_001
  let selections = 0
  const ids = Array.from({ length: size }, (_, i) => i)
  const model = f.machine("boot", {
    boot: { ready: compose.child(instant, { done: { done: f.to("open", () => ({ count: 0 })) } }) },
    open: f.on(f.data<{ count: number }>, {
      jobs: compose.child(instant).each(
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
  const pure = compose.position(model)
  expect(at(pure)).toEqual({ state: "open", data: { count: size } })
  expect(selections).toBe(size + 1)
  selections = 0
  const app = f.actor(model)
  expect(app.get()).toEqual(at(pure))
  expect(selections).toBe(size + 1)
  app.stop()
})

test("mixed work keeps declaration order and revokes an earlier watch on immediate exit", () => {
  const model = f.machine("open", {
    open: {
      first: watch({}),
      check: compose.child(instant, { done: { done: "closed" } }),
      last: watch({}),
    },
    closed: {},
  })
  const events: string[] = []
  const app = f.actor(model, {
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
  expect(app.get()).toEqual(at(compose.position(model)))
  expect(events).toEqual(["first", "closed"])
  app.stop()
})

test("a same-tag completion may start a fresh visit after a stay", () => {
  const panel = f.machine(
    { state: "open", data: { enabled: false } },
    {
      open: f.on(f.data<{ enabled: boolean }>, {
        enable: f.stay(() => ({ enabled: true })),
        item: compose.child(instant, {
          when: ({ enabled }) => enabled,
          done: { done: f.to("open", () => ({ enabled: false })) },
        }),
      }),
    },
  )
  const step = compose.position(panel).next.enable()
  expect(step.kind).toBe("enter")
  // @ts-expect-error a startup completion may re-enter even when the public route stays
  const stayed: "stay" = step.kind
  void stayed
  const app = f.actor(panel)
  const previous = app.view.send.enable!
  previous()
  expect(app.get()).toEqual(at(step))
  expect(previous()).toEqual({ status: "stale" })
  app.stop()
})

test("a terminal position has no descendants, even when its row declares a child", () => {
  const leaf = f.machine("on", { on: {} })
  const inner = f.machine("ready", {
    ready: { finish: "done" },
    done: { desc: compose.child(leaf) },
  })
  const outer = f.machine("open", {
    open: { sub: compose.child(inner, { done: { done: "closed" } }) },
    closed: {},
  })
  const start = compose.position(outer)
  if (!start.is("open")) throw Error()
  const result = start.advance("sub", (sub) => {
    if (!sub.is("ready")) throw Error()
    const step = sub.next.finish()
    expect(step.position.children.desc).toBeUndefined()
    // @ts-expect-error reaching the owning exit suppresses descendants
    const desc: compose.TreeOf<typeof leaf> = step.position.children.desc
    void desc
    return step
  })
  expect(result.state).toBe("closed")
})

test("key changes and child steps agree with a live actor for all three-action traces", () => {
  const item = f.machine("new", {
    new: { edit: "edited" },
    edited: { save: f.to("saved", () => emit(undefined, { type: "saved" })) },
    saved: {},
  })
  const panel = f.machine(
    { state: "open", data: { ids: [1, 2] as readonly number[], count: 0 } },
    {
      open: f.on(f.data<{ ids: readonly number[]; count: number }>, {
        select: f.stay(({ count }, { ids }: { ids: number[] }) => ({ ids, count })),
        items: compose.child(item).each("ids", {
          done: {
            saved: f.stay(({ ids, count }, { id }) =>
              emit({ ids, count: count + 1 }, { type: "counted", id }),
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
    const app = f.actor(panel, {
      children: { items: { onOutput: (out) => outputs.push(out) } },
      onOutput: (out) => outputs.push(out),
    })
    const initial = compose.position(panel)
    let pos = initial
    for (const action of trace) {
      outputs.length = 0
      if (typeof action === "number") {
        const ref = app.children.items?.get(action)
        if (ref?.get().state === "new") ref.view.send.edit!()
        else ref?.view.send.save!()
        const result = pos.advance("items", {
          key: action,
          step: (child) => {
            if (child.is("new")) return child.next.edit()
            if (child.is("edited")) return child.next.save()
            throw Error("completed child still active")
          },
        })
        expect(result.status, JSON.stringify(trace)).toBe(ref ? "accepted" : "missing")
        expect(result.status === "accepted" ? result.outputs : []).toEqual(outputs)
        if (result.status === "accepted") pos = result.position
      } else {
        app.view.send.select!({ ids: action })
        const result = pos.next.select({ ids: action })
        expect(result.outputs).toEqual(outputs)
        pos = result.position
      }
      expect(at(pos), JSON.stringify(trace)).toEqual(app.get())
      expect([...pos.children.items].map(([key, child]) => [key, at(child)])).toEqual(
        [...(app.children.items ?? [])].map(([key, child]) => [key, child.get()]),
      )
    }
    expect(initial.children.items.get(1)?.state).toBe("new")
    app.stop()
  }
})

test("stopping the parent while computing child input prevents startup", () => {
  const model = f.machine("open", { open: { child: compose.child(noisy) } })
  let starts = 0
  const app = f.actor(model, {
    run: "observed",
    children: {
      child: {
        initial: () => {
          app.stop()
          return "boot"
        },
        onOutput: () => {
          starts++
        },
      },
    },
  })
  app.subscribe(() => {})
  expect(starts).toBe(0)
  expect(app.children.child).toBeUndefined()
})

test("a reader returning during cleanup keeps every sibling running and visible", () => {
  const item = f.machine("live", { live: { listen: watch({}) } })
  const model = f.machine("open", {
    open: { first: compose.child(item), second: compose.child(instant) },
  })
  let restart = true
  let listening = 0
  const app = f.actor(model, {
    run: "observed",
    children: {
      first: {
        watch: {
          listen: () => {
            listening++
            return () => {
              listening--
              if (restart) app.subscribe(() => {})
            }
          },
        },
      },
    },
  })
  const leave = app.subscribe(() => {})
  const ref = app.children.second
  leave()
  restart = false
  expect(listening).toBe(1)
  expect(app.children.second).toBe(ref)
  expect(compose.observe(app).get().children.second).toMatchObject({ state: "done" })
  app.stop()
})

test("an owned exit skips descendant selectors and work guards, then cleans up the old visit", () => {
  const events: string[] = []
  const leaf = f.machine("on", { on: { update: f.to("on") } })
  const check = f.machine("ready", {
    ready: {
      finish: f.to("done", () => emit(undefined, { type: "finished" })),
      feed: watch({}),
      current: compose.child(leaf),
    },
    done: {
      items: compose.child(leaf).each(() => [NaN]),
      monitor: watch({
        when: () => {
          throw Error("terminal guard")
        },
      }),
    },
  })
  const panel = f.machine("checking", {
    checking: { check: compose.child(check, { done: { done: "closed" } }) },
    closed: {},
  })
  const start = compose.position(panel)
  if (!start.is("checking")) throw Error()
  const pure = start.advance("check", (child) => {
    if (!child.is("ready")) throw Error()
    return child.next.finish()
  })
  const app = f.actor(panel, {
    children: {
      check: {
        onOutput: () => events.push(update().status),
        watch: {
          feed: () => () => events.push("cleanup"),
          monitor() {
            events.push("started")
          },
        },
      },
    },
  })
  const update = app.children.check!.children.current!.view.send.update!
  app.children.check!.view.send.finish!()
  expect(app.get()).toEqual(at(pure))
  expect(app.get().state).toBe("closed")
  expect(events).toEqual(["cleanup", "stale"])
  expect(app.children.check).toBeUndefined()
  app.stop()
})

const item = f.machine("active", { active: { edit: "changed" }, changed: {} })
const list = f.machine(
  { state: "open", data: { ids: [1, 2] as readonly number[] } },
  {
    open: f.on(f.data<{ ids: readonly number[] }>, {
      select: f.stay((_, { ids }: { ids: number[] }) => ({ ids })),
      items: compose.child(item).each("ids"),
    }),
  },
)

test("live child views follow selection order without replacing retained children", () => {
  const app = f.actor(list)
  const source = compose.observe(app)
  const before = source.get().children.items!
  const first = app.children.items!.get(1)!
  const orders: number[][] = []
  const leave = source.subscribe(() => orders.push([...source.get().children.items!.keys()]))
  const ids = [2, 1]
  app.view.send.select!({ ids })
  const pure = compose.position(list).next.select({ ids }).position
  expect(orders).toEqual([ids])
  expect([...before.keys()]).toEqual([1, 2])
  expect([...source.get().children.items!.keys()]).toEqual([...pure.children.items.keys()])
  expect(source.get().children.items!.get(1)).toBe(before.get(1))
  expect(app.children.items!.get(1)).toBe(first)
  app.view.send.select!({ ids: [3, 1, 2] })
  first.view.send.edit!()
  const items = source.get().children.items!
  expect([...items.keys()]).toEqual([3, 1, 2])
  expect(items.get(1)?.state).toBe("changed")
  leave()
  app.stop()
})

test("simulation and replay keep retained children in selection order", () => {
  const app = f.actor(list)
  const sim = simulate(list)
  const first = sim.children.items!.get(1)!
  first.send("edit")
  for (const ids of [
    [2, 1],
    [3, 1, 2],
    [3, 1],
  ]) {
    app.attempt("select", { ids })
    sim.send("select", { ids })
    expect([...sim.children.items!.keys()]).toEqual([...app.children.items!.keys()])
    expect(sim.children.items!.get(1)).toBe(first)
  }
  const replay = simulate(list, sim.trace)
  expect([...replay.children.items!.keys()]).toEqual([3, 1])
  expect(replay.children.items!.get(1)!.get().state).toBe("changed")
  app.stop()
})

test("exploration tries equally short child commands in selection order", () => {
  const result = explore(list, {
    events: [{ type: "select", data: { ids: [2, 1] } }],
    tasks: {},
    children: { items: { events: ["edit"], tasks: {} } },
    invariants: {
      unchanged: ({ get, children }) =>
        get().data.ids[0] === 1 ||
        [...children.items!.values()].every((child) => child.get().state === "active"),
    },
  })
  if (result.status !== "broken") throw Error("missing counterexample")
  expect(result.trace).toMatchObject([{ kind: "send" }, { kind: "child", item: 2 }])
  expect(simulate(list, result.trace).children.items!.get(2)!.get().state).toBe("changed")
})
