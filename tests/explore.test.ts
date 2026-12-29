import { expect, test } from "vitest"

import { batch, deadline, debounce, resource, watch } from "../src/activities.js"
import { child, group, join, parallel } from "../src/compose.js"
import * as f from "../src/index.js"
import { explore } from "../src/verify.js"

type View = {
  readonly get: () => unknown
  readonly pending: readonly { readonly name: string; readonly input: unknown }[]
  readonly streams: readonly { readonly name: string; readonly input: unknown }[]
  readonly children: object
  readonly steps: readonly unknown[]
}
type Search = Parameters<typeof explore>[1]

/** Explore twice: once as usual, and once with a rule that reads the history, which merges nothing. */
function compare(model: object, options: object) {
  const seen = { merged: new Set<string>(), every: new Set<string>() }
  const run = (into: Set<string>, history: boolean) =>
    explore(
      model as never,
      {
        ...options,
        maxSchedules: 200_000,
        invariants: {
          look(view: View) {
            if (history) void view.steps
            into.add(show(view))
            return true
          },
        },
      } as unknown as Search,
    )
  return { merged: run(seen.merged, false), every: run(seen.every, true), seen }
}
function show(view: View): string {
  const below = Object.entries(view.children).map(([name, item]) => [
    name,
    item instanceof Map
      ? [...item].map(([key, one]) => [String(key), show(one as View)])
      : show(item as View),
  ])
  const inputs = [...view.pending, ...view.streams].map(({ name, input }) => [name, input])
  return JSON.stringify([view.get(), inputs, below])
}

const job = f.machine("busy", {
  busy: { work: f.task({ done: "done", fail: "busy" }), limit: f.after(5, "done") },
  done: {},
})
const answers = [{ value: undefined }, { error: "x" }]
type Draft = { readonly text: string }

/** The group timer tells which state it closed. Time spent before `go` decides who fires first. */
const race = (ms: number) =>
  f.machine(
    { state: "typing", data: { at: "typing" } },
    {
      form: group(
        {
          typing: f.on(f.data<{ at: string }>, {
            go: f.to("saving", () => ({ at: "saving" })),
            tick: f.after(
              5,
              f.stay((data) => data),
            ),
          }),
          saving: f.on(f.data<{ at: string }>, { own: f.after(4, "saved") }),
        },
        {
          expiry: f.after(
            ms,
            f.to("closed", (data) => data),
          ),
        },
      ),
      closed: f.data<{ at: string }>,
      saved: f.discard,
    },
  )

const cases: Record<string, { model: object; depth: number; options: object }> = {
  // Every log entry holds the other field, so a route through another moment tells itself apart.
  "timers that are due together in the order in which they started": {
    depth: 3,
    model: f.machine(
      { state: "on", data: { a: 0, b: 0, log: "" } },
      {
        on: f.on(f.data<{ a: number; b: number; log: string }>, {
          a: f.stay((data) => ({ ...data, a: 1 - data.a })),
          b: f.stay((data) => ({ ...data, b: 1 - data.b })),
          left: f.after(5, {
            key: ({ a }) => a,
            next: f.stay((data) => ({ ...data, log: `${data.log}a${data.b}` })),
          }),
          right: f.after(5, {
            key: ({ b }) => b,
            next: f.stay((data) => ({ ...data, log: `${data.log}b${data.a}` })),
          }),
        }),
      },
    ),
    options: { events: ["a", "b"], tasks: {} },
  },
  "an event that sets an absolute deadline": {
    depth: 4,
    model: f.machine("idle", {
      idle: { arm: f.to("armed", (_, at: number) => ({ at })) },
      armed: f.on(f.data<{ at: number }>, {
        cut: deadline(({ at }) => at, "cut"),
        own: f.after(4, "own"),
      }),
      cut: {},
      own: {},
    }),
    options: { events: [{ type: "arm", data: 6 }], tasks: {}, advances: [3] },
  },
  "a group timer that an own timer races": {
    depth: 4,
    model: race(5),
    options: { events: ["go"], tasks: {}, advances: [3] },
  },
  "a stop between two timers and the same moment inside a longer advance": {
    depth: 5,
    model: race(18),
    options: { events: ["go"], tasks: {}, advances: [10] },
  },
  "a send while nobody subscribes": {
    depth: 3,
    model: f.machine("idle", {
      idle: { go: "busy" },
      busy: { work: f.task({ onUnsubscribe: "finish", done: "idle", fail: "idle" }) },
    }),
    options: { events: ["go"], tasks: { work: answers }, lifecycle: ["pause"] },
  },
  "a batch with some answers in": {
    depth: 6,
    model: f.machine("idle", {
      idle: { go: "sending" },
      sending: { mail: batch<string>()([1, 2, 3], { done: "sent", fail: "idle" }) },
      sent: f.data<readonly { id: number; value: string }[]>,
    }),
    options: { events: ["go"], tasks: { mail: [{ value: "a" }, { value: "b" }, { error: "x" }] } },
  },
  "a resource whose release depends on its receipt": {
    depth: 6,
    model: f.machine("free", {
      free: { take: "held" },
      held: { drop: "free", lock: resource<string>()({ done: f.stay(), fail: "free" }) },
    }),
    options: {
      events: ["take", "drop"],
      tasks: { lock: [{ value: "a" }, { value: "b" }], "lock.release": [{ value: undefined }] },
    },
  },
  "a restart key that is an object of a sample": {
    depth: 5,
    model: f.machine("idle", {
      idle: {
        edit: f.to("saving", (_, draft: Draft) => ({ draft, saves: 0 })),
        blank: f.to("saving", () => ({ draft: { text: "same" }, saves: 0 })),
      },
      saving: f.on(f.data<{ draft: Draft; saves: number }>, {
        edit: f.stay((data, draft: Draft) => ({ ...data, draft })),
        save: f.task({
          input: "draft",
          done: f.stay((data) => ({ ...data, saves: data.saves + 1 })),
          fail: "idle",
        }),
      }),
    }),
    options: {
      events: [{ type: "edit", data: { text: "same" } }, "blank"],
      tasks: { save: [{ value: undefined }] },
    },
  },
  "a debounce, a task and a group under pauses": {
    depth: 5,
    model: f.machine("typing", {
      form: group(
        { typing: { edit: f.stay(), save: debounce(4, "saving") }, saving: { edit: "typing" } },
        {
          sync: f.task({ onUnsubscribe: "finish", done: f.stay(), fail: "closed" }),
          expiry: f.after(9, "closed"),
        },
      ),
      closed: {},
    }),
    options: {
      events: ["edit"],
      tasks: { sync: answers },
      advances: [1],
      lifecycle: ["pause", "resume"],
    },
  },
  "children, a join and regions": {
    depth: 5,
    model: f.machine("open", {
      open: { pair: join({ one: [job, "done"], two: [job, "done"] }, "joined"), skip: "joined" },
      joined: f.on(f.discard, { on: "both" }),
      both: parallel({ left: job, right: job })({ note: child(job), back: "open" }),
    }),
    options: {
      events: ["skip", "on", "back"],
      tasks: {},
      children: Object.fromEntries(
        ["one", "two", "left", "right", "note"].map((name) => [
          name,
          { events: [], tasks: { work: answers } },
        ]),
      ),
    },
  },
}

test.each(Object.entries(cases))(
  "merging equal situations loses nothing: %s",
  (_, { model, depth, options }) => {
    const { merged, every, seen } = compare(model, { ...options, depth })
    expect(merged.status).not.toBe("crashed")
    expect(every.status).toBe("limited")
    expect(merged.schedules).toBeLessThan(every.schedules)
    expect([...seen.merged].sort()).toEqual([...seen.every].sort())
  },
)

const lamp = f.machine("off", { off: { flip: "on" }, on: { flip: "off", dim: f.after(5, "off") } })

test("a search finishes once it knows every situation", () => {
  const result = explore(lamp, { events: ["flip"], tasks: {}, depth: 100, invariants: {} })
  expect(result.status).toBe("checked")
  expect(result.schedules).toBeLessThan(20)
})

test("a rule about the past still fails when it first looks back late in the search", () => {
  // The first two states have been merged by the time the rule reads how it got there.
  const result = explore(lamp, {
    events: ["flip"],
    tasks: {},
    depth: 6,
    invariants: {
      "never three": (view) => view.get().state === "off" || view.steps.length < 3,
    },
  })
  expect(result).toMatchObject({ status: "broken", invariant: "never three", step: 3 })
})

test("a rule about the time sees every moment", () => {
  const result = explore(lamp, {
    events: ["flip"],
    tasks: {},
    depth: 6,
    invariants: { early: (view) => view.get().state === "on" || view.now < 10 },
  })
  expect(result).toMatchObject({ status: "broken", invariant: "early", now: 10 })
})

test("a stream that still has an older input makes another situation", () => {
  type Room = { readonly n: number; readonly marked: boolean }
  const model = f.machine("idle", {
    idle: { start: f.to("on", (_, n: number) => ({ n, marked: false })) },
    on: f.on(f.data<Room>, {
      reset: f.stay((data) => ({ ...data, n: 0 })),
      // Only a room that was reset takes the mark, so no other order of events gets there.
      mark: f.stay(({ n }) => ({ n, marked: n === 0 })),
      feed: watch({ key: () => 0, each: f.stay((data) => data) }),
    }),
  })
  const events = [
    { type: "start", data: 1 },
    { type: "start", data: 2 },
    { type: "reset" },
    { type: "mark" },
  ]
  const { merged, seen } = compare(model, {
    depth: 3,
    events,
    tasks: {},
    watch: { feed: [{ value: undefined }] },
  })
  expect(merged.status).not.toBe("crashed")
  expect(seen.merged).toEqual(seen.every)
})

test("a machine can read the order of its fields, so the search keeps it apart", () => {
  const model = f.machine("idle", {
    idle: { start: f.to("on", (_, draft: Record<string, number>) => ({ draft, first: "" })) },
    on: f.on(f.data<{ draft: Record<string, number>; first: string }>, {
      look: f.stay(({ draft }) => ({ draft, first: Object.keys(draft)[0]! })),
    }),
  })
  const events = [
    { type: "start", data: { a: 1, b: 2 } },
    { type: "start", data: { b: 2, a: 1 } },
    { type: "look" },
  ]
  const { merged, seen } = compare(model, { depth: 2, events, tasks: {} })
  expect(merged.status).not.toBe("crashed")
  expect(seen.merged).toEqual(seen.every)
})

test("an object that the module holds identifies work as a sample does", () => {
  const [one, two] = [{ q: "x" }, { q: "x" }]
  type Search = { readonly query: object; readonly n: number }
  const model = f.machine("idle", {
    idle: {
      left: f.to("on", () => ({ query: one, n: 0 })),
      right: f.to("on", () => ({ query: two, n: 0 })),
    },
    on: f.on(f.data<Search>, {
      bump: f.stay((data) => ({ ...data, n: data.n + 1 })),
      // This starts the task again only after "right".
      pick: f.stay((data) => ({ ...data, query: one })),
      find: f.task(f.data<number>, {
        key: ({ query }) => query,
        done: f.stay((data) => data),
        fail: f.stay((data) => data),
      }),
    }),
  })
  const events = ["left", "right", "bump", "pick"]
  const { merged, seen } = compare(model, { depth: 3, events, tasks: { find: [{ value: 7 }] } })
  expect(merged.status).not.toBe("crashed")
  expect(seen.merged).toEqual(seen.every)
})

test("two objects that look the same stay apart before either of them is a key", () => {
  const [one, two] = [{ q: "x" }, { q: "x" }]
  type Search = { readonly query: object; readonly n: number }
  const model = f.machine("idle", {
    idle: {
      left: f.to("ready", () => ({ query: one, n: 0 })),
      right: f.to("ready", () => ({ query: two, n: 0 })),
    },
    ready: f.on(f.data<Search>, { go: f.to("on", (data) => data) }),
    on: f.on(f.data<Search>, {
      pick: f.stay((data) => ({ ...data, query: one })),
      find: f.task(f.data<undefined>, {
        key: ({ query }) => query,
        done: f.stay((data) => ({ ...data, n: data.n + 1 })),
        fail: f.stay((data) => data),
      }),
    }),
  })
  const events = ["left", "right", "go", "pick"]
  const tasks = { find: [{ value: undefined }] }
  const { merged, seen } = compare(model, { depth: 5, events, tasks })
  expect(merged.status).not.toBe("crashed")
  expect(seen.merged).toEqual(seen.every)
})

test("a search never tries more schedules than it may, and tells how many it tried", () => {
  const model = f.machine("idle", {
    idle: { start: f.to("on", (_, draft: object) => draft) },
    on: f.on(f.data<object>, {
      work: f.task({ key: (draft) => draft, done: f.stay((data) => data), fail: "idle" }),
    }),
  })
  const events = Array.from({ length: 50 }, (_, i) => ({ type: "start" as const, data: { i } }))
  for (const maxSchedules of [60, 1_000]) {
    let starts = 0
    const result = explore(model, {
      depth: 2,
      maxSchedules,
      events,
      tasks: { work: [{ value: undefined }] },
      // Each schedule ends where the rules look at it once, as no time passes here.
      invariants: { count: () => (starts++, true) },
    })
    expect(result.schedules).toBe(starts)
    expect(starts).toBeLessThanOrEqual(maxSchedules)
  }
})

const field = (enumerable: boolean) =>
  Object.defineProperty({}, "n", { value: 1, enumerable, writable: true, configurable: true })
const from = (index: number) => Object.assign(/x/g, { lastIndex: index })
class Refusal extends Error {}
test.each([
  ["where a pattern goes on", from(0), from(3), (value: RegExp) => value.lastIndex],
  ["a hidden field", field(true), field(false), (value: object) => Object.keys(value).length],
  [
    "a hidden field of an error",
    new Error("x"),
    Object.defineProperty(new Error("x"), "code", { value: 1 }),
    (value: object) => "code" in value,
  ],
  [
    "the class of an error",
    new Error("x"),
    new Refusal("x"),
    (value: object) => value instanceof Refusal,
  ],
])("a search tells data apart by %s", (_, one, two, read: (value: never) => unknown) => {
  const model = f.machine("idle", {
    idle: { left: f.to("on", () => ({ value: one })), right: f.to("on", () => ({ value: two })) },
    on: f.on(f.data<{ value: object }>, {
      look: f.to("seen", ({ value }) => ({ read: read(value as never) })),
    }),
    seen: f.on(f.data<{ read: unknown }>, {}),
  })
  const { seen } = compare(model, { depth: 3, events: ["left", "right", "look"] })
  expect(seen.merged).toEqual(seen.every)
})

test("a search that learns something still finds the shortest way first", () => {
  const model = f.machine("a", {
    a: { ping: f.stay(), go: "b" },
    b: { more: "c" },
    c: { end: "d" },
    d: {},
  })
  const result = explore(model, {
    depth: 4,
    events: ["ping", "go", "more", "end"],
    tasks: {},
    invariants: {
      direct: (view) =>
        view.get().state === "b" ? view.steps.length < 2 : view.get().state !== "d",
    },
  })
  expect(result).toMatchObject({ status: "broken", trace: [{ kind: "send" }, { kind: "send" }] })
})
