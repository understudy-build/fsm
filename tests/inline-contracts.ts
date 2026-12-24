import { watch } from "../src/activities.js"
import { child, group, join, nest, parallel, position } from "../src/compose.js"
import * as f from "../src/index.js"
import { snapshot, tree } from "../src/persist.js"
import * as react from "../src/react.js"
import * as solid from "../src/solid.js"
import * as svelte from "../src/svelte.js"
import { explore, interleave, replay, simulate, verify } from "../src/verify.js"
import * as vue from "../src/vue.js"
import { emit } from "../src/workflow.js"

// A machine written in the call must behave like one named first, whatever else the call passes.
type Same<A, B> =
  (<X>() => X extends A ? 1 : 2) extends <X>() => X extends B ? 1 : 2 ? unknown : { differs: A }
declare function same<A>(named: A): <B>(inline: B & Same<A, B>) => void

const lamp = f.machine("off", { off: { flip: "on" }, on: { flip: "off" } })
const options = { maxSteps: 10 }
same(f.actor(lamp))(f.actor(f.machine("off", { off: { flip: "on" }, on: { flip: "off" } })))
same(f.actor(lamp))(f.actor(f.machine("off", { off: { flip: "on" }, on: { flip: "off" } }), {}))
same(f.actor(lamp))(
  f.actor(f.machine("off", { off: { flip: "on" }, on: { flip: "off" } }), { maxSteps: 10 }),
)
same(f.actor(lamp))(
  f.actor(f.machine("off", { off: { flip: "on" }, on: { flip: "off" } }), { initial: "on" }),
)
same(f.actor(lamp))(
  f.actor(f.machine("off", { off: { flip: "on" }, on: { flip: "off" } }), options),
)
same(f.actor(lamp))(
  f.actor(f.machine("off", { off: { flip: "on" }, on: { flip: "off" } }), {
    onError: (cause) => {
      // @ts-expect-error a cause is unknown until checked
      void cause.message
    },
  }),
)
// @ts-expect-error a named machine of another shape is not the same
same(f.actor(lamp))(f.actor(f.machine("off", { off: {} }), {}))

const hidden = f.machine({
  initial: "off",
  states: { off: { flip: "on" }, on: { flip: "off", trip: "off" } },
  internal: ["trip"],
})
same(f.actor(hidden, options))(
  f.actor(
    f.machine({
      initial: "off",
      states: { off: { flip: "on" }, on: { flip: "off", trip: "off" } },
      internal: ["trip"],
    }),
    { maxSteps: 10 },
  ),
)
type Lamp = { state: { off: void; on: void }; event: { flip: void } }
f.actor(
  f.machine<Lamp>()({ initial: "off", states: { off: { flip: "on" }, on: { flip: "off" } } }),
  {
    maxSteps: 10,
  },
).view.send.flip()
// @ts-expect-error a contract without its table is not a machine
f.actor(f.machine<Lamp>(), {})

// The table and the options both take their callback types from context.
const search = f.machine("idle", {
  idle: { search: "loading" },
  loading: f.on(f.data<{ query: string }>, {
    cancel: "idle",
    lookup: f.task(f.data<number>, {
      input: "query",
      done: f.to("ready", ({ query }, hits) => ({ query, hits })),
      fail: "idle",
    }),
  }),
  ready: f.on(f.data<{ query: string; hits: number }>, {
    close: f.to("idle", () => emit(undefined, "closed")),
  }),
})
const found = f.actor(
  f.machine("idle", {
    idle: { search: "loading" },
    loading: f.on(f.data<{ query: string }>, {
      cancel: "idle",
      lookup: f.task(f.data<number>, {
        input: "query",
        done: f.to("ready", ({ query }, hits) => ({ query, hits })),
        fail: "idle",
      }),
    }),
    ready: f.on(f.data<{ query: string; hits: number }>, {
      close: f.to("idle", () => emit(undefined, "closed")),
    }),
  }),
  {
    tasks: {
      lookup: async (query, { signal }) => {
        signal.throwIfAborted()
        // @ts-expect-error a query is text
        query.toFixed()
        return query.length
      },
    },
    onOutput: (output) => {
      const closed: "closed" = output
      void closed
    },
  },
)
same(f.actor(search, { tasks: { lookup: async () => 1 }, onOutput: () => {} }))(found)
found.view.send.search?.({ query: "lake" })
// @ts-expect-error a search needs its query
found.view.send.search?.()
// @ts-expect-error only the worker can finish a lookup
found.attempt("lookup.done", 1)

const feed = f.actor(
  f.machine("open", {
    open: { ticks: watch<number>()({ each: "late" }), box: child(lamp) },
    late: {},
  }),
  { watch: { ticks: (_, { push }) => (push(1), () => {}) } },
)
feed.children.box?.view.send.flip()
f.actor(
  f.machine("shut", {
    shut: { open: "door", lift: "dry" },
    door: nest("ajar", { ajar: { push: "wide" }, wide: {} })({ close: "shut" }),
    roof: group({ dry: { rain: "wet" }, wet: {} }, { close: "shut" }),
  }),
  { initial: "door.wide" },
).view.send.close?.()

// Regions, with every machine named or every machine written in the call.
const lit = f.machine("lit", { lit: { dim: "dark" }, dark: { light: "lit" } })
const room = f.actor(
  f.machine("on", {
    on: parallel({
      lamp: f.machine("off", { off: { flip: "on" }, on: { flip: "off" } }),
      lit: f.machine("lit", { lit: { dim: "dark" }, dark: { light: "lit" } }),
    }),
  }),
  { maxSteps: 10 },
)
same(f.actor(f.machine("on", { on: parallel({ lamp, lit }) })))(room)
same(f.actor(lamp).view.state)(room.view.children.lamp.state)
f.actor(f.machine("on", { on: parallel({ lamp, lit }) }), {
  // @ts-expect-error the option is named maxSteps
  maxStep: 10,
})
f.actor(
  f.machine("on", {
    on: parallel({
      busy: f.machine("busy", {
        busy: { lookup: f.task({ done: "idle", fail: "idle" }) },
        idle: {},
      }),
    }),
  }),
  // @ts-expect-error the lookup task of the region has no implementation
  {},
)

// A machine that stores the type parameter of the function around it.
function named<T>(load: (query: string) => Promise<T>) {
  const picker = f.machine("idle", {
    idle: { search: "loading" },
    loading: f.on(f.data<string>, { lookup: f.task(f.data<T>, { done: "ready", fail: "idle" }) }),
    ready: f.data<T>,
  })
  return f.actor(picker, { tasks: { lookup: load } })
}
function inline<T>(load: (query: string) => Promise<T>) {
  return f.actor(
    f.machine("idle", {
      idle: { search: "loading" },
      loading: f.on(f.data<string>, { lookup: f.task(f.data<T>, { done: "ready", fail: "idle" }) }),
      ready: f.data<T>,
    }),
    { tasks: { lookup: (query) => load(query.trim()) } },
  )
}
const size = async (query: string) => query.length
same(named(size))(inline(size))
export function wrong<T>() {
  return f.actor(
    f.machine("loading", {
      loading: { lookup: f.task(f.data<T>, { done: "ready", fail: "loading2" }) },
      loading2: {},
      ready: f.data<T>,
    }),
    // @ts-expect-error text is not the type of the caller
    { tasks: { lookup: async () => "text" } },
  )
}

// Every mistake in the options is still an error.
// @ts-expect-error the lookup task has no implementation
f.actor(f.machine("busy", { busy: { lookup: f.task({ done: "idle", fail: "idle" }) }, idle: {} }))
f.actor(
  f.machine("busy", { busy: { lookup: f.task({ done: "idle", fail: "idle" }) }, idle: {} }),
  // @ts-expect-error the lookup task has no implementation
  {},
)
f.actor(f.machine("busy", { busy: { lookup: f.task({ done: "idle", fail: "idle" }) }, idle: {} }), {
  // @ts-expect-error the option is named tasks
  task: { lookup: async () => {} },
})
f.actor(f.machine("busy", { busy: { lookup: f.task({ done: "idle", fail: "idle" }) }, idle: {} }), {
  tasks: { lookup: async () => {} },
  // @ts-expect-error the option is named maxSteps
  maxStep: 10,
})
f.actor(
  f.machine("busy", {
    busy: { lookup: f.task(f.data<string>, { done: "ready", fail: "busy2" }) },
    busy2: {},
    ready: f.data<string>,
  }),
  // @ts-expect-error the state stores text
  { tasks: { lookup: async () => 1 } },
)
f.actor(f.machine("off", { off: { flip: "on" }, on: { flip: "off" } }), {
  // @ts-expect-error the machine has no such state
  initial: "broken",
})
f.actor(f.machine("idle", { idle: { open: "page" }, page: f.data<{ title: string }> }), {
  // @ts-expect-error a page has no secret
  initial: { state: "page", data: { title: "Notes", secret: 1 } },
})
f.actor(f.machine("off", { off: { flip: "on" }, on: { flip: "off" } }), {
  // @ts-expect-error the machine has no outputs
  onOutput: () => {},
})

// Every mistake in the table is still an error.
// @ts-expect-error unknown destination
f.actor(f.machine("off", { off: { flip: "onn" }, on: {} }), { maxSteps: 10 })
// @ts-expect-error unknown initial state
f.actor(f.machine("of", { off: {} }), { maxSteps: 10 })
// @ts-expect-error nothing leads to never
f.actor(f.machine("off", { off: {}, never: {} }), { maxSteps: 10 })
// @ts-expect-error a bare name cannot name its own state
f.actor(f.machine("off", { off: { flip: "off" } }), { maxSteps: 10 })
// @ts-expect-error a draft needs its starting data
f.actor(f.machine("draft", { draft: f.data<string> }), { maxSteps: 10 })

export function useInline() {
  const view = react.useMachine(lamp)
  same(view)(
    react.useMachine(f.machine("off", { off: { flip: "on" }, on: { flip: "off" } }), { key: 1 }),
  )
  same(view)(
    vue.useMachine(f.machine("off", { off: { flip: "on" }, on: { flip: "off" } }), options).value,
  )
  same(view)(
    svelte.useMachine(f.machine("off", { off: { flip: "on" }, on: { flip: "off" } }), options)
      .current,
  )
  same(view)(
    solid.useMachine(f.machine("off", { off: { flip: "on" }, on: { flip: "off" } }), options)(),
  )
  // @ts-expect-error the lookup task has no implementation
  react.useMachine(f.machine("a", { a: { lookup: f.task({ done: "b", fail: "b" }) }, b: {} }), {})
  // @ts-expect-error the lookup task has no implementation
  vue.useMachine(f.machine("a", { a: { lookup: f.task({ done: "b", fail: "b" }) }, b: {} }), {})
  // @ts-expect-error the lookup task has no implementation
  svelte.useMachine(f.machine("a", { a: { lookup: f.task({ done: "b", fail: "b" }) }, b: {} }), {})
  // @ts-expect-error the lookup task has no implementation
  solid.useMachine(f.machine("a", { a: { lookup: f.task({ done: "b", fail: "b" }) }, b: {} }), {})
}

same(join({ one: [lamp, "on"] }, "done"))(
  join({ one: [f.machine("off", { off: { flip: "on" }, on: { flip: "off" } }), "on"] }, "done"),
)
// @ts-expect-error the member has no such state
join({ one: [f.machine("off", { off: { flip: "on" }, on: { flip: "off" } }), "onn"] }, "done")
same(child(lamp, { done: { on: "lit" } }))(
  child(f.machine("off", { off: { flip: "on" }, on: { flip: "off" } }), { done: { on: "lit" } }),
)
child(f.machine("off", { off: { flip: "on" }, on: { flip: "off" } }), {
  // @ts-expect-error the child has no such state
  done: { onn: "lit" },
})
same(position(lamp, "on"))(
  position(f.machine("off", { off: { flip: "on" }, on: { flip: "off" } }), "on"),
)
// @ts-expect-error the machine has no such state
position(f.machine("off", { off: { flip: "on" }, on: { flip: "off" } }), "onn")
same(simulate(lamp, []))(
  simulate(f.machine("off", { off: { flip: "on" }, on: { flip: "off" } }), []),
)
explore(f.machine("off", { off: { flip: "on" }, on: { flip: "off" } }), {
  events: ["flip"],
  tasks: {},
  invariants: {
    known: (view) => {
      const name: "off" | "on" = view.get().state
      return !!name
    },
  },
})
explore(f.machine("off", { off: { flip: "on" }, on: { flip: "off" } }), {
  // @ts-expect-error the machine has no such event
  events: ["flop"],
  tasks: {},
  invariants: {},
})
same(verify(lamp, {}))(
  verify(f.machine("off", { off: { flip: "on" }, on: { flip: "off" } }), {
    goal: ({ state }) => {
      const name: "off" | "on" = state
      return name === "on"
    },
  }),
)
same(replay(lamp, ["flip"]))(
  replay(f.machine("off", { off: { flip: "on" }, on: { flip: "off" } }), ["flip"]),
)
same(interleave(lamp, { lanes: [["flip"]] }))(
  interleave(f.machine("off", { off: { flip: "on" }, on: { flip: "off" } }), { lanes: [["flip"]] }),
)
same(snapshot(lamp, {}))(
  snapshot(f.machine("off", { off: { flip: "on" }, on: { flip: "off" } }), {}),
)
same(tree(lamp, {}))(tree(f.machine("off", { off: { flip: "on" }, on: { flip: "off" } }), {}))
