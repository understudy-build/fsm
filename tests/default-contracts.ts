import { child, parallel, group, nest } from "../src/compose.js"
import * as f from "../src/index.js"
import { useMachine } from "../src/react.js"

const lookup = async (city: string) => ({ place: city })
export const direct = f.machine("idle", {
  idle: { search: "loading" },
  loading: {
    search: f.to("loading"),
    lookup: f.run(lookup, { done: "ready", fail: "failed" }),
    timeout: f.after(10_000, "failed"),
  },
  ready: { search: "loading" },
  failed: { search: "loading" },
})

export const model = f.machine("idle", {
  idle: { search: "loading" },
  loading: {
    lookup: f.run(lookup, { input: "city", done: "ready", fail: "idle" }),
    cancel: "idle",
  },
  ready: f.data<{ place: string }>,
})
f.actor(model)
f.actor(model, { tasks: { lookup: async (city) => ({ place: city.toUpperCase() }) } })
useMachine(model)
model.next.search({ city: "Lyon" }).data.city.trim()
// @ts-expect-error a named input requires the record even when ready declares its own data
model.next.search("Lyon")
// @ts-expect-error a service needs its input even on a direct start
f.actor(model, { initial: "loading" })
// @ts-expect-error an override takes the selected string
f.actor(model, { tasks: { lookup: async (id: number) => ({ place: String(id) }) } })
// @ts-expect-error override result still checked
f.actor(model, { tasks: { lookup: async () => 123 } })
// @ts-expect-error unknown task
f.actor(model, { tasks: { oops: async () => ({ place: "" }) } })

const byId = async (id: number) => ({ id })

const start = {
  loading: { read: f.run(byId, { done: "ready", fail: "failed" }) },
  ready: {},
  failed: {},
}
f.machine({ state: "loading", data: 42 }, start)
// @ts-expect-error starting in the service's state requires its input
f.machine("loading", start)
// @ts-expect-error an initial value cannot change the service parameter type
f.machine({ state: "loading", data: "42" }, start)

export const guardedLookup = f.machine("idle", {
  idle: { load: "loading" },
  loading: {
    read: f.run(byId, {
      when: (id) => id > 0,
      key: (id) => id.toFixed(),
      done: "ready",
      fail: "idle",
    }),
  },
  ready: {},
})
// @ts-expect-error a guard reads the same number as the service
f.run(byId, { when: (id: string) => Boolean(id), done: "ready", fail: "idle" })

declare const stock: (
  sku?: string,
) => Promise<{ type: "available"; count: number } | { type: "missing"; sku: string }>
export const inventory = f.machine("idle", {
  idle: { check: "checking", refresh: "refreshing" },
  checking: {
    stock: f.run(stock, {
      by: "type",
      match: { available: "ready", missing: "missing" },
      fail: "idle",
    }),
  },
  refreshing: { refreshCache: f.run(async () => {}, { done: "idle", fail: "idle" }) },
  ready: {},
  missing: {},
})

declare const log: (data: any) => Promise<void>
const logged = f.machine("idle", {
  idle: { write: "writing" },
  writing: { log: f.run(log, { input: "entry", done: "idle", fail: "idle" }) },
})
const entry = logged.next.write({ entry: "message" }).data.entry
// @ts-expect-error a named field for an untyped service is unknown
entry.toUpperCase()

export const combined = f.machine("idle", {
  idle: { load: "loading" },
  loading: {
    locate: f.run(lookup, { input: "city", done: "ready", fail: "idle" }),
    profile: f.run(byId, { input: "user", done: "ready", fail: "idle" }),
    // An untyped dependency cannot erase the requirements of its siblings.
    log: f.run(log, { done: "idle", fail: "idle" }),
  },
  ready: {},
})
const loading = combined.next.load({ city: "Paris", user: 1 })
loading.data.city.trim()
loading.data.user.toFixed()
// @ts-expect-error the state needs both services' inputs
combined.next.load({ city: "Paris" })
// @ts-expect-error the user id is numeric
combined.next.load({ city: "Paris", user: "one" })
// @ts-expect-error the inferred input is exact
combined.next.load({ city: "Paris", user: 1, typo: true })

export const either = f.machine("idle", {
  idle: { load: "loading", denied: f.to("loading", () => f.refuse("denied")) },
  loading: {
    read: f.run(async (key: number | string) => String(key), { done: "ready", fail: "idle" }),
  },
  ready: {},
})
either.next.load(1)
either.next.load("one")
// @ts-expect-error a single service accepts either key, but still requires one
either.next.load()

const explicit = f.machine("idle", {
  idle: { open: "loading" },
  loading: f.on(f.data<{ id: number; title: string }>, {
    read: f.run(byId, { input: "id", done: "ready", fail: "idle" }),
  }),
  ready: {},
})
explicit.next.open({ id: 1, title: "Ada" }).data.title.trim()
// @ts-expect-error a service reading one field cannot drop the rest of the contract
explicit.next.open({ id: 1 })

export const sequence = f.machine("idle", {
  idle: { load: "finding" },
  finding: { find: f.task({ done: "loading", fail: "idle" }) },
  loading: { read: f.run(byId, { input: "id", done: "ready", fail: "idle" }) },
  ready: {},
})
f.actor(sequence, { tasks: { find: async () => ({ id: 1 }) } })
// @ts-expect-error the injected task must provide the next service's input
f.actor(sequence, { tasks: { find: async () => ({ id: "one" }) } })

// A service can use part of a previous result. All entries into loading need the full result.
const find = async (email: string) => ({ id: 1, email })
const profile = async (id: string | number) => ({ name: String(id) })
export const directory = f.machine("idle", {
  idle: { open: "finding", resume: "loading" },
  finding: { find: f.run(find, { done: "loading", fail: "idle" }) },
  loading: {
    profile: f.run(profile, {
      input: "id",
      done: f.to("ready", (_, result) => result.name),
      fail: "idle",
    }),
  },
  ready: {},
})

// An explicit source gives an inline mapper the full record, even with a selector.
const contact = f.machine("idle", {
  idle: { open: "loading" },
  loading: f.on(f.returns(find), {
    profile: f.run(profile, {
      input: "id",
      done: f.to("ready", ({ email }, result) => ({ email, name: result.name })),
      fail: "idle",
    }),
  }),
  ready: {},
})
const opened = contact.next.open({ id: 1, email: "ada@example.org" })
opened.next["profile.done"]({ name: "Ada" }).data.email.trim()
// @ts-expect-error returns unwraps the promise before typing state data
contact.next.open(find("ada@example.org"))

// The nested entry and the flat group share both services, under their local names.
export const places = f.machine("closed", {
  closed: { open: "screen", list: "screen.list" },
  screen: nest("map", {
    views: group(
      { map: {}, list: {} },
      { lookup: f.run(lookup, { input: "city", done: "ready", fail: "closed" }) },
    ),
  })({ profile: f.run(byId, { input: "user", done: "ready", fail: "closed" }) }),
  ready: {},
})

// A signal cannot satisfy a service's input, even if its label is a string.
f.machine("idle", {
  idle: {
    search: "loading",
    // @ts-expect-error the timer has no city
    retry: f.after(100, "loading"),
    // @ts-expect-error a failure cannot stand in for the city
    restore: f.run(async () => {}, { done: "idle", fail: "loading" }),
    // @ts-expect-error the label selects a state without delivering a city
    choose: f.task(f.data<"retry">, { match: { retry: "loading" }, fail: "idle" }),
  },
  loading: { lookup: f.run(lookup, { done: "ready", fail: "idle" }) },
  ready: {},
})

f.machine("idle", {
  idle: { load: f.to("loading", () => ({ id: "invalid" })) },
  loading: {
    // @ts-expect-error the incoming string cannot be passed to a numeric service
    read: f.run(byId, { input: "id", done: "ready", fail: "idle" }),
  },
  ready: {},
})
declare const field: string
// @ts-expect-error an arbitrary string cannot establish which field the event must supply
f.run(lookup, { input: field, done: "ready", fail: "idle" })
const inline = f.machine("idle", {
  idle: { search: "loading" },
  loading: f.on(f.data<{ city: string }>, {
    load: f.run(
      async (city, { signal }) => {
        signal.throwIfAborted()
        return city.toUpperCase()
      },
      { input: "city", done: "ready", fail: "idle" },
    ),
  }),
  ready: f.data<string>,
})
f.actor(inline)
f.actor(f.machine("on", { on: { box: child(model) } }))
f.actor(f.machine("on", { on: parallel({ box: model }) }))

export const titles = f.machine("idle", {
  idle: { search: "loading", restore: "ready" },
  loading: f.on(f.data<string>, {
    lookup: f.run(async (query) => ({ title: query.trim() }), {
      done: { to: "ready", map: (_, result) => result.title },
      fail: "idle",
    }),
  }),
  ready: {},
})

// With no state declaration, the selected field comes from the service parameter.
const locations = f.machine("idle", {
  idle: { search: "loading" },
  loading: {
    lookup: f.run(lookup, {
      input: "city",
      done: { to: "ready", map: ({ city }, result) => ({ city, label: result.place }) },
      fail: "idle",
    }),
  },
  ready: {},
})
const lyon = locations.next.search({ city: "Lyon" }).next["lookup.done"]({ place: "Fourvière" })
lyon.data.label.toUpperCase()
// @ts-expect-error the selected field keeps the service parameter type
locations.next.search({ city: 42 })

const mixed = f.machine("start", {
  start: { read: f.run(async () => "abc", { done: "retry", fail: "stop" }) },
  retry: f.on(f.data<string>, { write: f.task({ done: "stop", fail: "stop" }) }),
  stop: {},
})
// @ts-expect-error write has no implementation
f.actor(mixed)
f.actor(mixed, {
  tasks: {
    write: async (data) => {
      data.trim()
    },
  },
})
const shared = f.machine("start", {
  start: { go: "a" },
  connected: group({ a: f.data<string> }, { read: f.run(lookup, { done: "stop", fail: "stop" }) }),
  stop: f.discard,
})
f.actor(shared)

// @ts-expect-error a progress type needs a route for each update
f.task({ result: f.data<string>, progress: f.data<number> }, { done: "ready", fail: "idle" })
// @ts-expect-error each requires the type of the updates
f.task(f.data<string>, { each: "loading", done: "ready", fail: "idle" })

f.on(f.data<{ city: number }>, {
  // @ts-expect-error the selected field is a number
  lookup: f.run(lookup, { input: "city", done: "ready", fail: "idle" }),
})
f.on(f.data<string>, {
  // @ts-expect-error a service must return a promise
  read: f.run((value: string) => value, { done: "ready", fail: "idle" }),
})
const extra = async (city: string) => ({ place: city, secret: true })
f.machine("idle", {
  idle: { search: "loading" },
  // @ts-expect-error a direct result cannot smuggle an undeclared field into trusted state
  loading: f.on(f.data<string>, { lookup: f.run(extra, { done: "ready", fail: "idle" }) }),
  ready: f.data<{ place: string }>,
})

f.machine(
  { state: "a", data: "first" },
  {
    // @ts-expect-error an inherited service must declare how changing data affects the request
    editor: group(
      {
        a: f.on(f.data<string>, { open: "b" }),
        b: f.data<string>,
      },
      {
        lookup: f.task({ done: "saved", fail: "saved" }),
      },
    ),
    saved: {},
  },
)

const mapped = f.machine("idle", {
  idle: { search: "loading" },
  loading: f.on(f.data<{ city: string }>, {
    lookup: f.run(lookup, {
      input: "city",
      done: f.to("ready", ({ city }, result) => ({ city, place: result.place })),
      fail: "idle",
    }),
  }),
  ready: f.data<{ city: string; place: string }>,
})
f.actor(mapped)

type Routes = { done: "idle"; fail: "idle" }
declare const routes: Routes | (Routes & { when: () => boolean })
const guarded = f.machine("idle", {
  idle: f.on(f.discard, { load: "busy" }),
  busy: {
    read: f.run(async () => 1, routes),
    count: f.task(f.data<number>, routes),
  },
})
const sent = f.actor(guarded, { tasks: { count: async () => 2 } }).view.send.load!()
type GuardedTasks = Awaited<typeof sent.settled>
const skipped: { [K in keyof GuardedTasks]: GuardedTasks[K]["status"] } = {
  read: "skipped",
  count: "skipped",
}
void skipped

// Resolve a service's destination before deriving other entries into that row.
const cached = f.machine("idle", {
  idle: { search: "loading", retry: "retrying", restore: "ready" },
  loading: f.on(f.data<string>, {
    load: f.run(lookup, { done: "ready", fail: "idle" }),
  }),
  retrying: { read: f.task({ done: "ready", fail: "idle" }) },
  ready: {},
})
cached.next.restore({ place: "Tower" }).data.place.trim()
// @ts-expect-error a public event must supply the service's result
cached.next.restore()
// @ts-expect-error a reply must supply exactly the inferred fields
cached.next.retry().next["read.done"]({ place: "Tower", hidden: true })
// @ts-expect-error the unbound task still needs an implementation
f.actor(cached)
// @ts-expect-error the unbound task must return the same shape
f.actor(cached, { tasks: { read: async () => ({ city: "Paris" }) } })
f.actor(cached, { tasks: { read: async () => ({ place: "Tower" }) } })
// @ts-expect-error starting directly in ready requires data
f.actor(cached, { initial: "ready", tasks: { read: async () => ({ place: "" }) } })

const unbound = f.machine("idle", {
  idle: { load: f.task({ done: "ready", fail: "idle" }) },
  ready: {},
})
// @ts-expect-error an injected service alone has no result type to infer
f.actor(unbound, { tasks: { load: async () => 1 } })
const transformed = f.machine("idle", {
  idle: { load: f.run(async () => 1, { done: f.to("ready", () => "one"), fail: "idle" }) },
  ready: {},
})
transformed.next["load.done"](1).data.toUpperCase()
f.machine("idle", {
  // @ts-expect-error a failure may deliver anything, not just a number
  idle: { load: f.run(async () => 1, { done: "ready", fail: "ready" }) },
  ready: {},
})

declare const destination: "first" | "second"
const routed = f.machine("reading", {
  reading: { read: f.run(async () => 1, { done: f.to(destination), fail: "reading" }) },
  first: {},
  second: {},
})
routed.next["read.done"](1).data.toFixed()

const nested = f.machine("screen", {
  screen: nest("busy", {
    busy: { read: f.run(async () => 42, { done: "ready", fail: "offline" }) },
    ready: { retry: "busy" },
    offline: {},
  })(),
})
nested.next["read.done"](42).data.toFixed()
// @ts-expect-error local destinations stay typed after the group is flattened
nested.next["read.done"]("42")

const declared = f.machine<{ state: { busy: void; ready: number }; event: {} }>()
declared({
  initial: "busy",
  states: {
    busy: { read: f.run(async () => 1, { done: "ready", fail: "busy" }) },
    ready: {},
  },
})
declared({
  initial: "busy",
  states: {
    // @ts-expect-error the service returns a string instead of the declared number
    busy: { read: f.run(async () => "one", { done: "ready", fail: "busy" }) },
    ready: {},
  },
})

declare const untyped: () => Promise<any>
export const unchecked = f.machine("loading", {
  loading: { read: f.run(untyped, { done: "ready", fail: "loading" }) },
  ready: {},
})
declare const response: f.DataOf<typeof unchecked, "ready">
// @ts-expect-error an untyped service cannot authorize property access
void response.place

f.machine("idle", {
  idle: { start: f.to("ready", () => ({ id: 42 })) },
  // @ts-expect-error destructuring a plain row must not let an untyped property through
  ready: { inc: f.stay(({ id }) => ({ id: id.nonexistent() })) },
})

f.machine("idle", {
  idle: {
    missing: f.to("failed", () => ({ error: "unavailable" })),
    lookup: f.to("failed", () => ({ query: "lake", error: "timeout" })),
  },
  // @ts-expect-error only one incoming transition supplies a query
  failed: { retry: f.to("idle", ({ query }: { query: string }) => void query) },
})

f.machine("idle", {
  idle: {
    load: f.run(async () => "one", { done: "ready", fail: "idle" }),
    // @ts-expect-error a label alone cannot supply the data that ready needs
    watch: f.task(f.data<"stop">, { match: { stop: "ready" }, fail: "idle" }),
  },
  ready: {},
})

declared({
  initial: "busy",
  states: {
    busy: { read: f.run(async () => 1, { done: "ready", fail: "busy" }) },
    // @ts-expect-error a discarded result cannot provide a required number
    ready: f.discard,
  },
})
