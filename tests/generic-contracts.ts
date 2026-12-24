import { createPicker } from "../examples/picker.js"
import { batch, resource, watch } from "../src/activities.js"
import { child, group, history, join, nest, parallel, position } from "../src/compose.js"
import * as f from "../src/index.js"
import { persister, snapshot, tree } from "../src/persist.js"
import { useMachine as useReact } from "../src/react.js"
import { mermaid, replay, simulate, verify } from "../src/verify.js"
import { useMachine as useVue } from "../src/vue.js"
import { emit, type OutputOf, waitFor, when } from "../src/workflow.js"

// The part of a Standard Schema that the library reads.
type Schema<Out, In> = {
  readonly "~standard": {
    readonly version: 1
    readonly types?: { readonly input: In; readonly output: Out }
    readonly validate: (
      input: unknown,
    ) => { readonly value: Out } | { readonly issues: readonly { readonly message: string }[] }
  }
}

// Each function below is generic, so its machine is checked while the type parameter is still open.
type User = { id: string; name: string }
type City = { id: string; city: string }
declare const user: User
declare const city: City
declare const findUsers: (query: string) => Promise<User[]>
declare const findCities: (query: string) => Promise<City[]>
type Same<A, B> = (<X>() => X extends A ? 1 : 2) extends <X>() => X extends B ? 1 : 2 ? true : false
declare function same<A, B>(equal: Same<A, B>): void

const users = createPicker(findUsers)
if (users.view.is("picked")) same<typeof users.view.data, User>(true)
if (users.view.is("open")) {
  same<typeof users.view.data, User[]>(true)
  users.view.send.pick(user)
  // @ts-expect-error a city is not a user
  users.view.send.pick(city)
  // @ts-expect-error a pick needs its item
  users.view.send.pick()
}
// @ts-expect-error a picker has no close
users.view.send.close?.()
const cities = createPicker(findCities)
if (cities.view.is("picked")) same<typeof cities.view.data, City>(true)

export function searchBy<Key>(lookup: (key: Key) => Promise<User>) {
  return f.machine("idle", {
    idle: { search: "loading" },
    loading: { lookup: f.run(lookup, { done: "ready", fail: "idle" }) },
    ready: {},
  })
}
declare const findUser: (city: City) => Promise<User>
const byCity = searchBy(findUser)
same<f.DataOf<typeof byCity, "loading">, City>(true)
byCity.next.search(city)
// @ts-expect-error the lookup takes a city
byCity.next.search(user)

export function lookupByKey<Key, Value>(read: (key: Key) => Promise<Value>) {
  return f.machine("idle", {
    idle: { open: "loading" },
    loading: { read: f.run(read, { input: "key", done: "ready", fail: "idle" }) },
    ready: {},
  })
}

// A task result wrapped in an object, bound inside the function.
export function remote<T extends { a: string }>(load: (id: string) => Promise<T>) {
  const m = f.machine("idle", {
    idle: { open: "loading" },
    loading: f.on(f.data<string>, { load: f.task({ done: "ready", fail: "failed" }) }),
    ready: f.on(f.data<{ value: T }>, { open: "loading" }),
    failed: { open: "loading" },
  })
  return f.actor(m, { tasks: { load: async (id) => ({ value: await load(id) }) } })
}
const loaded = remote(async (id) => ({ a: id, b: 1 }))
if (loaded.view.is("ready"))
  same<typeof loaded.view.data, { value: { a: string; b: number } }>(true)

// An event that carries a bare T, stored through a mapper.
export function pick<T>(first: T) {
  const m = f.machine(
    { state: "one", data: { item: first } },
    {
      one: f.on(f.data<{ item: T }>, {
        choose: f.stay((_: { item: T }, item: T) => ({ item })),
        clear: "none",
      }),
      none: {},
    },
  )
  return f.actor(m)
}
const picked = pick(user)
if (picked.view.is("one")) picked.view.send.choose(user)
// @ts-expect-error a city is not a user
if (picked.view.is("one")) picked.view.send.choose(city)

// An explicit contract. A bare destination stores its data only when its row declares it.
export function contract<T>() {
  type Contract = {
    state: { idle: void; loading: string; ready: { value: T }; last: T; failed: void }
    event: { open: string; keep: void }
  }
  f.machine<Contract>()({
    initial: "idle",
    starts: ["ready", "failed", "last"],
    states: {
      // @ts-expect-error loading has no row data, so it would drop the id
      idle: { open: "loading" },
      loading: {},
      ready: {},
      last: {},
      failed: {},
    },
  })
  return f.machine<Contract>()({
    initial: "idle",
    states: {
      idle: { open: "loading" },
      loading: f.on(f.data<string>, {
        load: f.task(f.data<{ value: T }>, { done: "ready", fail: "failed" }),
      }),
      ready: f.on(f.data<{ value: T }>, {
        open: "loading",
        keep: f.to("last", ({ value }) => value),
      }),
      last: { open: "loading" },
      failed: { open: "loading" },
    },
  })
}
const contracted = contract<User>()
same<f.DataOf<typeof contracted, "last">, User>(true)
f.actor(contracted, { tasks: { load: async () => ({ value: user }) } })
// @ts-expect-error a city is not a user
f.actor(contracted, { tasks: { load: async () => ({ value: city }) } })
f.machine<{ state: { idle: void; loading: string }; event: { open: string } }>()({
  initial: "idle",
  // @ts-expect-error a concrete contract follows the same rule
  states: { idle: { open: "loading" }, loading: {} },
})

// A task that returns a bare T, mapped into the state.
export function mapped<T>(load: (id: string) => Promise<T>) {
  const m = f.machine("idle", {
    idle: { open: "loading" },
    loading: f.on(f.data<string>, {
      load: f.task(f.data<T>, { done: f.to("ready", (_, value) => ({ value })), fail: "failed" }),
    }),
    ready: f.on(f.data<{ value: T }>, { open: "loading" }),
    failed: { open: "loading" },
  })
  return f.actor(m, { tasks: { load } })
}
const mappedUser = mapped(async () => user)
if (mappedUser.view.is("ready")) same<typeof mappedUser.view.data, { value: User }>(true)

// A factory leaves the services to a concrete caller.
export function wrapped<T>() {
  return f.machine("idle", {
    idle: { open: "loading" },
    loading: f.on(f.data<string>, {
      load: f.task(f.data<{ value: T }>, { done: "ready", fail: "failed" }),
    }),
    ready: f.on(f.data<{ value: T }>, { open: "loading" }),
    failed: { open: "loading" },
  })
}
f.actor(wrapped<number>(), { tasks: { load: async (id) => ({ value: id.length }) } })
// @ts-expect-error the caller chose a number
f.actor(wrapped<number>(), { tasks: { load: async (id) => ({ value: id }) } })
// @ts-expect-error the caller has to bind the task
f.actor(wrapped<number>())

export function toggle<T>(value: T) {
  const app = f.actor(
    f.machine("off", { off: { on: "on" }, on: f.on(f.data<{ value: T }>, { off: "off" }) }),
  )
  app.view.send.on?.({ value })
  return app
}

// What works on a concrete machine works on an open one, inside the function that declares it.
export function useEverything<Item extends { id: string }, Reason>(
  item: Item,
  load: (id: string) => Promise<Item>,
  explain: (cause: unknown) => Reason,
) {
  const m = f.machine("idle", {
    idle: { open: "loading" },
    loading: f.on(f.data<string>, {
      load: f.task(f.data<Item>, { done: "ready", fail: f.to("failed", (_, cause) => cause) }),
    }),
    ready: f.on(f.data<Item>, {
      open: "loading",
      rename: f.stay((current, id: string) => ({ ...current, id })),
      replace: f.stay(),
      save: f.to("named", ({ id }) => ({ id })),
      report: f.to("failed", (_, reason: Reason): unknown => reason),
    }),
    named: f.data<{ id: string }>,
    failed: f.on(f.data<unknown>, { open: "loading" }),
  })
  const ready = m.next.open("1").next["load.done"](item)
  const data: Item = ready.data
  const name: string = ready.next.save().data.id
  ready.next.replace(item)
  // @ts-expect-error a name is not an item
  ready.next.replace("1")
  // @ts-expect-error an item is not a query
  m.next.open(item)
  // @ts-expect-error open needs a query
  m.next.open()

  const step = m.step("idle", { type: "open", data: "1" })
  const query: string = step.data
  const again = m.step({ state: "ready", data: item }, { type: "replace", data: item })
  const kept: Item = again.data
  // @ts-expect-error idle has no item to replace
  m.step("idle", { type: "replace", data: item })
  m.attempt({ state: "ready", data: item }, "save")
  m.attempt({ state: "ready", data: item }, { type: "replace", data: item })
  // @ts-expect-error a ready state holds an item
  m.attempt({ state: "ready", data: "1" }, "save")
  m.can("idle", { type: "open", data: "1" })

  const app = f.actor(m, { tasks: { load } })
  f.actor(m, { tasks: { load }, initial: { state: "ready", data: item } })
  // @ts-expect-error a ready actor starts with an item
  f.actor(m, { tasks: { load }, initial: { state: "ready", data: "1" } })
  // @ts-expect-error the task is missing
  f.actor(m)
  // @ts-expect-error the task is missing
  f.actor(m, { tasks: {} })
  // @ts-expect-error a string is not an item
  f.actor(m, { tasks: { load: async () => "1" } })
  // @ts-expect-error the task name is misspelled
  f.actor(m, { tasks: { laod: load } })

  const { view } = app
  if (view.is("ready")) {
    const current: Item = view.data
    view.send.replace(current)
    view.send.report(explain(current.id))
    // @ts-expect-error a string is not an item
    view.send.replace("1")
    // @ts-expect-error a string is not a reason
    view.send.report("1")
  }
  // @ts-expect-error the state name is misspelled
  view.is("raedy")
  const label: string = view.match({
    idle: () => "",
    loading: ({ data }) => data,
    ready: ({ data }) => data.id,
    named: ({ data }) => data.id,
    failed: ({ data }) => String(data),
  })
  const shown: Item | undefined = view.match({
    ready: ({ data }) => data,
    otherwise: () => undefined,
  })
  // @ts-expect-error a state is missing
  view.match({ idle: () => 1 })
  app.attempt("open", "1")
  app.attempt("replace", item)
  // @ts-expect-error a string is not an item
  app.attempt("replace", "1")
  // @ts-expect-error a task outcome is private
  app.attempt("load.done", item)

  const sent = view.send.open?.("1")
  async function wait() {
    if (!sent) return
    const result = await waitFor(sent, ["ready", "failed"])
    if (result.status === "done" && result.state === "ready") return result.data satisfies Item
    const outcome = await sent.tasks.load
    if (outcome?.status === "done") return outcome.value satisfies Item
    const { data } = await waitFor(app, "ready")
    return data satisfies Item
  }
  return { app, data, name, query, kept, label, shown, wait, m }
}
const everything = useEverything(user, async () => user, String)
same<Awaited<ReturnType<typeof everything.wait>>, User | undefined>(true)
same<typeof everything.shown, User | undefined>(true)
if (everything.app.view.is("ready")) {
  everything.app.view.send.report("offline")
  // @ts-expect-error a reason is a string here
  everything.app.view.send.report(1)
}
const opened = everything.m.next.open("1").next["load.done"](user)
same<typeof opened.data, User>(true)
// @ts-expect-error a city is not a user
everything.m.next.open("1").next["load.done"](city)
same<f.DataOf<typeof everything.m, "ready">, User>(true)
everything.m.attempt({ state: "ready", data: user }, { type: "replace", data: user })
// @ts-expect-error a city is not a user
everything.m.attempt({ state: "ready", data: user }, { type: "replace", data: city })
export async function follow() {
  const settled = await waitFor(everything.app, "ready")
  same<typeof settled.data, User>(true)
}

// T can be any type. The caller sees the type it chose.
function box<T>(load: () => Promise<T>) {
  const m = f.machine("empty", {
    empty: { fill: "full", fetch: "loading" },
    loading: { load: f.task(f.data<T>, { done: "full", fail: "empty" }) },
    full: f.on(f.data<T>, { clear: "empty" }),
  })
  return f.actor(m, { tasks: { load } })
}
const text = box(async () => "a")
text.view.send.fill?.("b")
// @ts-expect-error a number is not a string
text.view.send.fill?.(1)
if (text.view.is("full")) same<typeof text.view.data, string>(true)
const either = box<User | string>(async () => "a")
either.view.send.fill?.(user)
either.view.send.fill?.("a")
// @ts-expect-error a number is neither
either.view.send.fill?.(1)
if (either.view.is("full")) same<typeof either.view.data, User | string>(true)
const signal = box<void>(async () => {})
signal.view.send.fill?.()
// @ts-expect-error a signal carries nothing
signal.view.send.fill?.(1)
if (signal.view.is("full")) signal.view.data satisfies void
const nothing = box<undefined>(async () => undefined)
nothing.view.send.fill?.()
if (nothing.view.is("full")) same<typeof nothing.view.data, undefined>(true)
const anything = box<unknown>(async () => 1)
anything.view.send.fill?.(1)
if (anything.view.is("full")) same<typeof anything.view.data, unknown>(true)

// Faults that do not depend on T.
export function faults<T, U extends { id: string }>(value: T) {
  const full = f.data<T>
  // @ts-expect-error the destination is misspelled
  f.machine("empty", { empty: { fill: "ful" }, full })
  f.machine("empty", {
    // @ts-expect-error the destination of a task is misspelled
    empty: { load: f.task(f.data<T>, { done: "ful", fail: "empty" }) },
  })
  f.machine("empty", {
    // @ts-expect-error a string is not a T
    empty: { load: f.task(f.data<string>, { done: "full", fail: "empty" }) },
    full,
  })
  // @ts-expect-error a string is not a T
  f.machine("empty", { empty: { fill: f.to("full", () => "a") }, full })
  f.machine("empty", {
    // @ts-expect-error a string is not a T
    empty: { fill: f.to("held", (_, value: string) => ({ value })) },
    held: f.data<{ value: T }>,
  })
  f.machine("empty", {
    // @ts-expect-error one T is not the other
    empty: { fill: f.to("full", (_, value: U) => value) },
    full,
  })
  // @ts-expect-error decode untyped data first
  f.machine("empty", { empty: { fill: f.to("full", (): any => value) }, full })
  // @ts-expect-error entering full takes a T
  f.machine("empty", { empty: { fill: f.to("full", () => {}) }, full })
  f.machine("empty", {
    // @ts-expect-error the mapper returns a field that held does not declare
    empty: { fill: f.to("held", (_, value: T) => ({ value, extra: 1 })) },
    held: f.data<{ value: T }>,
  })
  f.machine("empty", {
    // @ts-expect-error extra is unknown even when the other field comes from an open type
    empty: { fill: f.to("held", (_, { id }: U) => ({ id, extra: 1 })) },
    held: f.data<{ id: string }>,
  })
  // @ts-expect-error no event leads to lost
  f.machine("empty", { empty: { fill: "full" }, full, lost: {} })
  f.machine("empty", {
    empty: { fill: "full" },
    // @ts-expect-error a bare name leads to another state
    full: f.on(full, { fill: "full" }),
  })
  // @ts-expect-error full starts with its data
  f.machine("full", { full })
  // @ts-expect-error a string is not a T
  f.machine({ state: "full", data: "a" }, { full })
  f.machine({ state: "full", data: value }, { full })
  f.machine("empty", {
    empty: { fill: "full" },
    // @ts-expect-error the T can change while the task runs
    full: f.on(full, {
      replace: f.stay(),
      save: f.task(f.data<T>, { done: f.stay((_, next) => next), fail: "empty" }),
    }),
  })
  const held = f.machine("empty", { empty: { fill: "held" }, held: f.data<{ value: T }> })
  const extra = { value, extra: 1 }
  // @ts-expect-error the state would store extra
  held.next.fill(extra)
  // @ts-expect-error the state would store extra
  f.actor(held).attempt("fill", extra)
  const fetching = f.machine("loading", {
    loading: { load: f.task({ done: "held", fail: "loading" }) },
    held: f.data<{ value: T }>,
  })
  f.actor(fetching, { tasks: { load: async () => ({ value }) } })
  // @ts-expect-error the state would store extra
  f.actor(fetching, { tasks: { load: async () => extra } })
}

// Refusals, outputs and automatic rules next to a bare T.
export function decide<T>(accept: (value: T) => boolean) {
  const m = f.machine("empty", {
    empty: {
      fill: f.to("full", (_, value: T) => (accept(value) ? value : f.refuse("rejected"))),
      ring: f.to("full", (_, value: T) => emit(value, { type: "rang", value })),
      try: [
        f.to("full", (_, value: T) => (accept(value) ? value : f.skip)),
        f.to("empty", () => {}),
      ],
    },
    full: f.on(f.data<T>, { check: when(accept, "empty"), wait: f.after(10, "empty") }),
  })
  // @ts-expect-error the machine reports outputs
  f.actor(m)
  return f.actor(m, { onOutput: ({ value }) => void accept(value) })
}
const decided = decide((value: User) => value.id === "1")
const verdict = decided.view.send.fill?.(user)
if (verdict?.status === "refused") same<typeof verdict.reason, "rejected">(true)
export function output<T>(value: T) {
  const m = f.machine("idle", { idle: { ring: f.stay(() => emit(undefined, value)) } })
  f.actor(m, { onOutput: (item) => item satisfies T })
  // @ts-expect-error the machine reports outputs
  f.actor(m)
  return value satisfies OutputOf<typeof m>
}

// Hooks.
export function usePicker<Item extends { id: string }>(
  search: (query: string) => Promise<Item[]>,
  onPick: (item: Item) => void,
) {
  const picker = pickerOf<Item>()
  const view = useReact(picker, { tasks: { search } })
  // @ts-expect-error the hook needs the task
  useReact(picker)
  // @ts-expect-error a search returns items
  useReact(picker, { tasks: { search: async () => [1] } })
  if (view.is("picked")) onPick(view.data)
  return view
}
export function useVuePicker<Item extends { id: string }>(
  search: (query: string) => Promise<Item[]>,
) {
  const picker = pickerOf<Item>()
  // @ts-expect-error the composable needs the task
  useVue(picker)
  return useVue(picker, { tasks: { search } })
}
function pickerOf<Item>() {
  return f.machine("closed", {
    closed: { type: "searching" },
    searching: f.on(f.data<string>, {
      search: f.task(f.data<Item[]>, { done: "open", fail: "closed" }),
    }),
    open: f.on(f.data<Item[]>, { pick: "picked" }),
    picked: f.data<Item>,
  })
}
export function useUsers() {
  const view = usePicker(findUsers, ({ name }) => name.trim())
  if (view.is("picked")) same<typeof view.data, User>(true)
  if (view.is("open")) view.send.pick(user)
  // @ts-expect-error a city is not a user
  if (view.is("open")) view.send.pick(city)
  const ref = useVuePicker(findUsers)
  if (ref.value.is("picked")) same<typeof ref.value.data, User>(true)
}

// Machines built from generic parts.
export function editor<T extends { id: string }>(value: T, save: (value: T) => Promise<void>) {
  const flat = f.machine("closed", {
    closed: { open: "viewing" },
    page: group(
      {
        viewing: f.on(f.data<T>, { edit: "editing" }),
        editing: f.on(f.data<T>, { change: f.stay() }),
      },
      {
        close: "closed",
        feed: watch<T>()({ key: () => 0, each: f.to("viewing", (_: T, next: T) => next) }),
      },
    ),
  })
  const app = f.actor(flat, { watch: { feed: (_, { push }) => push(value) } })
  // @ts-expect-error the feed pushes values
  f.actor(flat, { watch: { feed: (_, { push }) => push(1) } })
  if (app.view.is(flat.groups.page)) app.view.data satisfies T
  if (app.view.is("editing")) app.view.send.change(value)

  const nested = f.machine("closed", {
    closed: { open: "page", resume: history("page") },
    page: nest("viewing", {
      viewing: f.on(f.data<T>, { edit: "editing" }),
      editing: f.on(f.data<T>, {
        save: f.task(f.data<void>, { done: "viewed", fail: "viewed" }),
      }),
      viewed: {},
    })({ close: "closed" }),
  })
  void nested

  const form = f.machine(
    { state: "draft", data: value },
    {
      draft: f.on(f.data<T>, { change: f.stay(), send: f.to("sent", (draft) => draft) }),
      sent: f.data<T>,
    },
  )
  const parent = f.machine("open", {
    open: { form: child(form, { done: { sent: f.to("saving", (_, sent) => sent) } }) },
    saving: f.on(f.data<T>, { save: f.task(f.data<void>, { done: "closed", fail: "closed" }) }),
    closed: {},
  })
  const owner = f.actor(parent, { tasks: { save } })
  // @ts-expect-error the save task is missing
  f.actor(parent)
  // @ts-expect-error a save takes the sent value
  f.actor(parent, { tasks: { save: async (value: number) => void value } })
  owner.children.form?.view.send.change?.(value)
  // @ts-expect-error a string is not a T
  owner.children.form?.view.send.change?.("a")
  return { app, owner }
}
const pages = editor(user, async () => {})
if (pages.app.view.is("editing")) pages.app.view.send.change(user)
// @ts-expect-error a city is not a user
if (pages.app.view.is("editing")) pages.app.view.send.change(city)
pages.owner.children.form?.view.send.change?.(user)
if (pages.owner.view.is("saving")) same<typeof pages.owner.view.data, User>(true)

export function work<T, P>(load: (id: string) => Promise<T>, progress: P) {
  const m = f.machine("idle", {
    idle: { many: "loading", hold: "holding" },
    loading: f.on(f.data<{ ids: string[] }>, {
      load: batch<T>()("ids", {
        done: f.to("ready", (_, items) => items.map(({ value }) => value)),
        fail: "idle",
      }),
    }),
    holding: {
      hold: resource<T>()({ done: f.to("ready", (_, value) => [value]), fail: "idle" }),
    },
    ready: f.on(f.data<readonly T[]>, {
      send: f.task(
        { result: f.data<void>, progress: f.data<P> },
        { key: () => 0, each: f.stay((all) => all), done: "idle", fail: "idle" },
      ),
    }),
  })
  const release = async (value: T) => void value
  const hold = () => load("1")
  const send = async (_: readonly T[], { push }: { push: (value: P) => void }) => push(progress)
  f.actor(m, { tasks: { load, hold, "hold.release": release, send } })
  f.actor(m, {
    tasks: { load, hold, "hold.release": release, send: async (_, { push }) => push(progress) },
  })
  // @ts-expect-error a held resource needs its release
  f.actor(m, { tasks: { load, hold, send } })
  f.actor(m, {
    // @ts-expect-error progress is a P
    tasks: { load, hold, "hold.release": release, send: async (_, { push }) => push("1") },
  })
  return m
}
export function simulated<T>(value: T) {
  const sim = simulate(pickerOf<T>())
  sim.send("type", "a")
  sim.job("search").resolve([value])
  sim.send("pick", value)
  // @ts-expect-error a string is not a T
  sim.send("pick", "a")
  const cursor = position(pickerOf<T>(), { state: "open", data: [value] })
  if (cursor.is("open")) cursor.next.pick(value)
}

// The services and data of a child keep their open types.
export function family<T>(value: T, load: () => Promise<T>) {
  const loader = f.machine("loading", {
    loading: { fill: "full", load: f.task(f.data<T>, { done: "full", fail: "loading" }) },
    full: f.data<T>,
  })
  const parent = f.machine("open", {
    open: { one: child(loader, { done: { full: f.to("closed", () => {}) } }) },
    closed: {},
  })
  const app = f.actor(parent, { children: { one: { tasks: { load } } } })
  app.children.one?.view.send.fill?.(value)
  // @ts-expect-error the child needs its task
  f.actor(parent)
  // @ts-expect-error a load returns a T
  f.actor(parent, { children: { one: { tasks: { load: async () => "a" } } } })

  const both = f.machine("open", {
    open: { pair: join({ a: [loader, "full"], b: [loader, "full"] }, "done") },
    done: f.data<{ a: T; b: T }>,
  })
  const pair = f.actor(both, { children: { a: { tasks: { load } }, b: { tasks: { load } } } })
  if (pair.view.is("done")) pair.view.data.a satisfies T
  // @ts-expect-error each member needs its task
  f.actor(both, { children: { a: { tasks: { load } } } })
  f.machine("open", {
    // @ts-expect-error done also expects c
    open: { pair: join({ a: [loader, "full"], b: [loader, "full"] }, "done") },
    done: f.data<{ a: T; b: T; c: 1 }>,
  })
  return pair
}

// A field of what T extends can name an input.
export function select<Item extends { id: string }>(
  first: Item,
  load: (id: string) => Promise<Item>,
) {
  const m = f.machine(
    { state: "loading", data: first },
    {
      loading: f.on(f.data<Item>, {
        load: f.task(f.data<Item>, { input: "id", done: "ready", fail: "failed" }),
      }),
      ready: f.data<Item>,
      failed: {},
    },
  )
  const wrong = f.on(f.data<Item>, {
    // @ts-expect-error an item may have no size
    load: f.task(f.data<Item>, { input: "size", done: "ready", fail: "failed" }),
  })
  void wrong
  f.machine("idle", {
    idle: { open: "listed" },
    // @ts-expect-error a list has no field to select
    listed: f.on(f.data<Item[]>, {
      load: f.task(f.data<Item>, { input: "length", done: "ready", fail: "idle" }),
    }),
    ready: f.data<Item>,
  })
  // @ts-expect-error the service receives a string
  f.actor(m, { tasks: { load: async (size: number) => (size ? first : first) } })
  return f.actor(m, { tasks: { load: (id) => load(id) } })
}

// Data typed by the caller goes into a state that declares less, as it does without T.
export function widen<Item extends { id: string }>(
  item: Item,
  describe: (item: { id: string }) => string,
) {
  const m = f.machine("empty", {
    empty: { fill: "full", put: f.to("full", (_, value: Item) => value) },
    full: f.on(f.data<{ id: string }>, { name: f.to("named", describe) }),
    named: f.data<string>,
  })
  m.next.fill(item)
  const extra = { ...item, extra: 1 }
  // @ts-expect-error the state would store extra
  m.next.fill(extra)
  const app = f.actor(m, { initial: { state: "full", data: item } })
  app.attempt("fill", item)
  return app
}

// A validator decides the type it takes and the type it gives.
export function parsed<T, Raw>(validator: Schema<T, Raw>, raw: Raw) {
  const m = f.machine("empty", {
    empty: { fill: "full" },
    full: f.on(f.schema(validator), { clear: "empty" }),
  })
  const app = f.actor(m)
  app.view.send.fill?.(raw)
  // @ts-expect-error a string is not a Raw
  app.view.send.fill?.("a")
  if (app.view.is("full")) app.view.data satisfies T
  return app
}

export function tools<T>(value: T, codec: Schema<T, T>, storage: Storage) {
  const m = f.machine("empty", {
    empty: { fill: "full" },
    full: f.on(f.data<T>, { clear: "empty" }),
  })
  verify(m, { events: () => [{ type: "fill", data: value }, "clear"] })
  const [last] = replay(m, [{ type: "fill", data: value }, "clear"])
  if (last?.prev.state === "full") last.prev.data satisfies T
  // @ts-expect-error a string is not a T
  replay(m, [{ type: "fill", data: "a" }])
  mermaid(m)
  const saved = snapshot(m, { states: { full: codec } })
  // @ts-expect-error a T has no schema of its own
  snapshot(m)
  persister(storage, saved)
  return tree(m, { states: { full: codec } })
}

// Regions that share an event, one of which stores the T.
export function regions<T, Reason>(
  load: () => Promise<T>,
  { value, check }: { value: T; check: (value: T) => Reason },
) {
  const list = f.machine("empty", {
    empty: { choose: "chosen", fetch: "loading" },
    loading: { load: f.task(f.data<T>, { done: "chosen", fail: "empty" }) },
    chosen: f.on(f.data<T>, { clear: "empty" }),
  })
  const bar = f.machine("hidden", { hidden: { choose: "shown" }, shown: { clear: "hidden" } })
  const held = f.machine("none", {
    none: { put: "some", ask: f.stay((_, value: T) => f.refuse(check(value))) },
    some: f.on(f.data<{ value: T }>, { clear: "none" }),
  })
  const screen = f.machine("on", {
    on: parallel({ list, bar, held })({ leave: "off" }),
    off: { back: "on" },
  })
  // @ts-expect-error a region needs its services
  f.actor(screen)
  // @ts-expect-error a string is not a T
  f.actor(screen, { children: { list: { tasks: { load: async () => "1" } } } })
  f.machine("on", {
    on: parallel({
      // @ts-expect-error the regions disagree on the data of choose
      list,
      // @ts-expect-error and both are named
      count: f.machine("zero", { zero: { choose: "one" }, one: f.data<number> }),
    }),
  })
  const app = f.actor(screen, { children: { list: { tasks: { load } } } })
  if (app.view.is("on")) {
    app.view.send.choose(value)
    app.view.send.put({ value })
    // @ts-expect-error a string is not a T
    app.view.send.choose("a")
    // @ts-expect-error a string is not a T
    app.view.send.put({ value: "a" })
    const { list, bar, held } = app.view.children
    if (list.is("chosen")) list.data satisfies T
    if (list.is("empty")) list.send.choose(value)
    if (bar.is("hidden")) bar.send.choose(value)
    // @ts-expect-error the list needs the T
    if (bar.is("hidden")) bar.send.choose()
    if (held.is("some")) held.data.value satisfies T
    // @ts-expect-error the state name is misspelled
    list.is("chsoen")
  }
  return app
}
const split = regions(async () => user, { value: user, check: () => "closed" as const })
if (split.view.is("on")) {
  split.view.send.choose(user)
  // @ts-expect-error a city is not a user
  split.view.send.choose(city)
  const asked = split.view.send.ask(user)
  if (asked.status === "refused") same<typeof asked.reason, "closed">(true)
  const { list } = split.view.children
  if (list.is("chosen")) same<typeof list.data, User>(true)
}
