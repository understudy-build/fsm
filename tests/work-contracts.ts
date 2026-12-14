import * as f from "../src/index.js"
import { simulate } from "../src/verify.js"

export const count = f.machine("idle", {
  idle: { search: "loading" },
  loading: f.value<string>()({ lookup: f.task({ input: "value", done: "ready", fail: "idle" }) }),
  ready: f.value<number>()({}),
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
// @ts-expect-error objects use state
f.value<{ name: string }>()

export const build = f.machine("checking", {
  checking: {
    suite: f.batch<number>()(["api", "ui"], {
      done: f.to("review", (_, items) => ({ items })),
      fail: f.to("failed", (_, error) => ({ id: error.id })),
    }),
  },
  review: f.state<{ items: readonly f.Item<string, number>[] }>()({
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
  f.actor(build, { tasks: { suite } }).send("pass.when")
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
f.batch(["a"], { input: "ignored", done: "idle", fail: "idle" })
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
        f.to("done", () => f.emit({}, { _tag: "finished" })),
      ),
    },
    done: {},
  },
})
// @ts-expect-error a refusal inside an automatic chain never reaches the caller
export const impossible: f.ReasonOf<typeof pipeline> = "skip"
export const completed: f.OutputOf<typeof pipeline> = { _tag: "finished" }

type Suite = "lint" | "types"
export const selected = f.machine("idle", {
  idle: { run: "testing", sample: "sampling" },
  testing: f.state<{ ids: readonly Suite[] }>()({
    check: f.batch<number>()("ids", {
      done: f.to("done", (_, items) => ({ counts: items.map((item) => item.value) })),
      fail: f.to("failed", (_, error) => ({ id: error.id })),
    }),
  }),
  sampling: f.state<{ cases: readonly { label: Suite }[]; ids: number[] }>()({
    sample: f.batch(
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
export const watch = f.across([{ from: ["testing", "sampling"], run: () => {} }])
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
  check: f.batch<number>()("label", { done: "ready", fail: "failed" }),
})
