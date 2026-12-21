import { emit, type OutputOf } from "../src/output.js"
import { batch, type Item } from "../src/batch.js"
import * as f from "../src/index.js"
import { simulate } from "../src/verify.js"

export const count = f.machine("idle", {
  idle: { search: "loading" },
  loading: f.state<string>()({ lookup: f.task({ input: "value", done: "ready", fail: "idle" }) }),
  ready: f.state<number>()({}),
})
const city: f.InputOf<typeof count, "loading"> = "Paris"
const size: f.DataOf<typeof count, "ready"> = 5
export const lookup: f.TaskOf<typeof count, "lookup"> = async (text) => text.length
export function scalarChecks(view: f.ViewOf<typeof count, "idle">) {
  view.actions.search(city)
  // @ts-expect-error a primitive action accepts the string itself
  view.actions.search({ value: city })
  // @ts-expect-error wrong primitive
  count.next.search(1)
  // @ts-expect-error the selected result is a number
  f.actor(count, { tasks: { lookup: async () => city } })
  count.next.search(city).next["lookup.done"]({ value: size })
}
// @ts-expect-error undefined denotes an absent payload
f.state<undefined>()

export const build = f.machine("checking", {
  checking: {
    suite: batch<number>()(["api", "ui"], {
      done: f.to("review", (_, items) => ({ items })),
      fail: f.to("failed", (_, error) => ({ id: error.id })),
    }),
  },
  review: f.state<{ items: readonly Item<string, number>[] }>()({
    pass: f.when(({ items }) => items.every(({ value }) => value === 0), "passed"),
    expire: f.debounce(500, "passed"),
  }),
  passed: {},
  failed: f.state<{ id: "api" | "ui" }>()({}),
})
export const suite: f.TaskOf<typeof build, "suite"> = async (id, { signal }) => {
  signal.throwIfAborted()
  const key: "api" | "ui" = id
  return key.length
}
export function batchChecks() {
  const sim = simulate(build)
  // @ts-expect-error unknown item
  sim.job("suite", "cli")
  // @ts-expect-error a settlement supplies one count
  sim.job("suite", "ui").resolve("ok")
  // @ts-expect-error automatic decisions are not actions
  f.actor(build, { tasks: { suite } }).attempt("pass.when")
}
export const booking = f.machine("idle", {
  idle: { book: "reserving" },
  reserving: f.state<{ expires: number; receipt?: string }>()({
    timeout: f.deadline(({ expires }) => expires, "idle"),
    room: f.resource<string>()({
      done: f.stay(({ expires }, receipt) => ({ expires, receipt })),
      fail: "idle",
    }),
  }),
})
export const release: f.TaskOf<typeof booking, "room.release"> = async (receipt) => {
  receipt.trim()
}
export function bookingChecks() {
  // @ts-expect-error acquisition requires a matching release
  f.actor(booking, { tasks: { room: async () => "receipt" } })
  // @ts-expect-error a release receives the same receipt type
  f.actor(booking, { tasks: { room: async () => "r", "room.release": async (_receipt: number) => {} } })
}
// @ts-expect-error automatic target must exist
f.machine("idle", { idle: { advance: f.when(() => true, "typo") } })
// @ts-expect-error deadlines use numeric timestamps
f.deadline(() => "tomorrow", "idle")

f.machine("idle", {
  idle: {
    // @ts-expect-error a release binding cannot shadow a task
    room: f.resource<string>()({ done: "idle", fail: "idle" }),
    "room.release": f.task({ done: "idle", fail: "idle" }),
  },
})
// @ts-expect-error batches receive one ID per item
batch(["a"], { input: "ignored", done: "idle", fail: "idle" })
// @ts-expect-error resources compensate on unsubscribe
f.resource<number>()({ onUnsubscribe: "finish", done: "idle", fail: "idle" })
const saved = f.machine("idle", {
  idle: { resume: f.history("open") },
  open: f.nest("form", { form: { close: "idle" } })(),
})
export const empty: f.InputOf<typeof saved, "open"> = undefined
export const bare: f.DataOf<typeof saved, "open.form"> = undefined

export const pipeline = f.machine<{
  state: f.Cases<{ idle: void; queued: void; running: void; done: void }>
  event: { _tag: "start" }
}>()({
  initial: "idle",
  states: {
    idle: { start: "queued" },
    queued: { advance: f.when(() => true, "running") },
    running: {
      check: f.when(
        () => true,
        f.to("idle", () => f.refuse("skip")),
      ),
      advance: f.when(
        () => true,
        f.to("done", () => emit({}, { _tag: "finished" })),
      ),
    },
    done: {},
  },
})
// @ts-expect-error a refusal inside an automatic chain never reaches the caller
export const impossible: f.ReasonOf<typeof pipeline> = "skip"
export const completed: OutputOf<typeof pipeline> = { _tag: "finished" }

type Suite = "lint" | "types"
export const selected = f.machine("idle", {
  idle: { run: "testing", sample: "sampling" },
  testing: f.state<{ ids: readonly Suite[] }>()({
    check: batch<number>()("ids", {
      done: f.to("done", (_, items) => ({ counts: items.map((item) => item.value) })),
      fail: f.to("failed", (_, error) => ({ id: error.id })),
    }),
  }),
  sampling: f.state<{ cases: readonly { label: Suite }[]; ids: number[] }>()({
    sample: batch(
      ({ cases }) => cases.map(({ label }) => label),
      ({ to }) => ({
        done: to("done", (_, items) => ({
          counts: items.map(({ value }) => {
            // @ts-expect-error unchecked results need narrowing
            value.toFixed()
            return Number(value)
          }),
        })),
        fail: to("failed", (_, { id }) => ({ id })),
      }),
    ),
  }),
  done: f.state<{ counts: number[] }>()({}),
  failed: f.state<{ id: Suite }>()({}),
})
export const check: f.TaskOf<typeof selected, "check"> = async (id) => {
  const key: Suite = id
  return key.length
}
export const run = simulate(selected)
const watched = f.machine("idle", {
  ...f.group({ idle: { next: "busy" }, busy: {} }, { feed: f.watch<number>()({ each: "busy" }) })
    .states,
})
export const feedRunner: f.WatchOf<typeof watched, "feed"> = (_, { push }) => {
  push(1)
}
// @ts-expect-error check returns a number for each selected ID
export const wrongCount: f.TaskOf<typeof selected, "check"> = async () => "bad"
export function selectionChecks() {
  // @ts-expect-error sample IDs are suite names, not numbers from the other field
  run.job("sample", 1)
  // @ts-expect-error an unchecked suite is not selected
  run.job("check", "other")
}
f.state<{ label: string }>()({
  // @ts-expect-error the selected field must contain a list of IDs
  check: batch<number>()("label", { done: "ready", fail: "failed" }),
})

const form = f.machine("draft", { draft: { send: "sent" }, sent: {} })
const panel = f.machine("open", {
  open: { form: f.child(form, { done: { sent: f.to("closed", () => f.refuse("denied")) } }) },
  closed: {},
})
export const review = f.position(panel)

const documents = f.child(form).each(() => ["one"])
f.machine("open", {
  // @ts-expect-error only a group or nest can declare a shared child
  open: { documents },
  // @ts-expect-error reusing the declaration does not share the owner
  closed: { documents },
})
const receipt = f.join({ form: [form, "sent"] }, "closed")
f.machine("open", {
  // @ts-expect-error a join needs one explicit owner
  open: { receipt },
  // @ts-expect-error two ordinary rows cannot own this join
  closed: { receipt },
})

const retry = f.machine("loading", {
  loading: { load: f.task({ done: "ready", fail: "failed" }) },
  ready: { "load.each": "loading" },
  failed: {},
})
export function taskProgress() {
  f.actor(retry, {
    tasks: {
      load: async (_, scope) => {
        // @ts-expect-error a public event in another state cannot enable progress
        scope.push()
      },
    },
  })
  // @ts-expect-error the simulator offers the same capabilities as the task
  simulate(retry).job("load").push()
  const upload = f.machine("running", {
    running: { send: f.task<void, number>()({ each: f.stay(() => ({})), done: "end", fail: "end" }) },
    end: {},
  })
  f.actor(upload, { tasks: { send: async (_, { push }) => push(1) } })
  const job = simulate(upload).job("send")
  job.push(1)
  // @ts-expect-error progress takes the declared number
  job.push("1")
}

type Notice = { _tag: "add" | "remove"; count: number }
f.watch<Notice>()({
  match: {
    // @ts-expect-error a notice has a count, even when both tags share one record
    add: f.stay((_, value: { text: string }) => ({ text: value.text.toUpperCase() })),
    remove: f.stay((_, notice) => {
      const tag: "remove" = notice._tag
      return { tag, count: notice.count }
    }),
  },
})
const byRevision = { each: "end", key: (s: { revision: number }) => s.revision } as const
const byInput = { each: "end", input: "revision" } as const
f.state<{ ids: string[]; revision: number }>()({
  // @ts-expect-error the keyed watch already selects its restart keys
  events: f.watch<number>()("ids", byRevision),
  // @ts-expect-error the keyed runner takes the item ID as its input
  ticks: f.watch("ids", byInput),
  current: f.watch<number>()({ ...byRevision, ...byInput }),
})

const keyed = f.watch<number>()(() => ["a"], { each: "end" })
const extended = { ...keyed, spec: { ...keyed.spec, input: "revision" } }
f.machine("open", {
  // @ts-expect-error machine validation also rejects unsupported options on composed declarations
  open: { events: extended },
  end: {},
})

// Without input or key, work keeps the data it read at the start. Another edge that can
// change that data has to say what happens to the running request.
type Query = { query: string }
const query = f.state<Query>()
const typing = f.stay((_, { query }: Query) => ({ query }))
const answer = f.state<Query & { hit: string }>()({})
const found = f.to("ready", ({ query }: Query, hit: string) => ({ query, hit }))
const outcome = { done: found, fail: "idle" } as const
f.machine("idle", {
  idle: { search: "loading" },
  // @ts-expect-error a late Rome answer could land on a Paris query
  loading: query({ search: typing, lookup: f.task<string>()(outcome) }),
  ready: answer,
})
f.machine("idle", {
  idle: { search: "loading" },
  loading: query({ search: "loading", lookup: f.task<string>()(outcome) }),
  ready: answer,
})
const pinned = { key: () => 0, ...outcome } as const
f.machine("idle", {
  idle: { search: "loading" },
  loading: query({ search: typing, lookup: f.task<string>()(pinned) }),
  ready: answer,
})
const same = f.stay(({ query }: Query) => ({ query }))
f.machine("idle", {
  idle: { search: "loading" },
  // Its own replies cannot make a request stale, and a watch without replies stores nothing.
  loading: query({
    load: f.task<string, number>()({ each: same, done: same, fail: same }),
    title: f.watch({}),
  }),
})
f.machine("idle", {
  idle: { search: "loading" },
  // @ts-expect-error a sibling task can change the query
  loading: query({
    lookup: f.task<string>()(outcome),
    suggest: f.task({ input: "query", done: same, fail: "idle" }),
  }),
  ready: answer,
})
f.machine("idle", {
  idle: { search: "loading" },
  // @ts-expect-error a timer can change the query
  loading: query({ lookup: f.task<string>()(outcome), tick: f.after(10, same) }),
  ready: answer,
})
f.machine("idle", {
  idle: { search: "loading" },
  // @ts-expect-error a stream can change the query
  loading: query({
    lookup: f.task<string>()(outcome),
    feed: f.watch<string>()({ input: "query", each: same }),
  }),
  ready: answer,
})
f.machine("idle", {
  idle: { search: "loading" },
  // @ts-expect-error an awaited stay can change the query
  loading: query({
    lookup: f.task<string>()(outcome),
    search: f.request(typing, { until: ["ready"] }),
  }),
  ready: answer,
})
f.machine("idle", {
  idle: { search: "loading" },
  // @ts-expect-error a child result can change the query
  loading: query({
    lookup: f.task<string>()(outcome),
    picker: f.child(retry, { done: { ready: same } }),
  }),
  ready: answer,
})
f.machine("idle", {
  idle: { search: "loading" },
  // @ts-expect-error a resource keeps the receipt for its first query
  loading: query({ search: typing, room: f.resource<string>()({ done: same, fail: "idle" }) }),
})
f.machine("idle", {
  idle: { search: "loading" },
  // @ts-expect-error a subscription keeps reporting on its first query
  loading: query({ search: typing, feed: f.watch<string>()({ each: same }) }),
})
const row = query({ lookup: f.task<string>()(outcome) })
const page = f.group({ loading: row }, { search: typing })
// @ts-expect-error the group's handler can change the query
f.machine("idle", { idle: { search: "loading" }, ...page.states, ready: answer })
const results = f.group(
  { list: query({ map: "map" }), map: query({}) },
  { lookup: f.task<string>()(outcome) },
)
// @ts-expect-error a shared task outlives the move to its sibling
f.machine("idle", { idle: { search: "list" }, ...results.states, ready: answer })
const tabs = { list: query({ map: "map" }), map: query({ list: "list" }) }
// @ts-expect-error a nested task outlives moves inside its group
f.machine("idle", {
  idle: { search: "results" },
  results: f.nest("list", tabs)({ lookup: f.task<string>()(outcome) }),
  ready: answer,
})
f.machine("idle", {
  idle: { search: "results" },
  results: f.nest("list", tabs)({ lookup: f.task<string>()(pinned) }),
  ready: answer,
})
f.machine<{
  state: f.Cases<{ idle: void; loading: Query; ready: Query & { hit: string } }>
  event: f.Cases<{ search: Query }>
}>()({
  initial: "idle",
  states: {
    idle: { search: f.to("loading", (_, { query }) => ({ query })) },
    loading: {
      search: typing,
      // @ts-expect-error explicit contracts follow the same rule
      lookup: f.task<string>()({ done: found, fail: "idle" }),
    },
    ready: {},
  },
})
