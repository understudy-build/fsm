# Schemas and persistence

TypeScript checks inferred state data at compile time. Use `f.schema` to parse untrusted values on entry and `@understudy-build/fsm/persist` to validate versioned JSON on restore.

| I want to                                     | Use                                                                    |
| --------------------------------------------- | ---------------------------------------------------------------------- |
| Validate untrusted user or server input       | [`f.schema`](#validate-state-fields)                                   |
| Persist a UI component's state across reloads | [`persister.bind`](#persist-in-ui-frameworks)                          |
| Persist an actor to `localStorage`/IndexedDB  | [`persister`, `asyncPersister`](#persist-to-localstorage-or-indexeddb) |
| Store and step a machine in a backend DB      | [`snapshot` + pure transitions](#persist-to-a-database-on-the-backend) |
| Upgrade snapshots from an older release       | [`migrate`](#migrate-versions-and-encode-non-json-values)              |
| Save a parent actor together with children    | [`tree`](#save-a-child-tree-and-resume-a-partial-join)                 |
| Continue timers and tasks after a reload      | [`tree`](#continue-running-work-after-a-restart)                       |

## Validate state fields

Pass any synchronous [Standard Schema v1](https://standardschema.dev/schema) validator (Zod, Valibot, ArkType, etc.). Here Zod 4 (`pnpm add zod@4`) parses strings into numbers, applies defaults, and rejects unknown keys at runtime:

```ts
import * as f from "@understudy-build/fsm"
import { z } from "zod"

const quantity = z.strictObject({
  units: z.string().regex(/^\d+$/).transform(Number),
  gift: z.boolean().default(false),
})

const cart = f.machine("empty", {
  empty: { add: "filled" }, // TypeScript infers that units is a string and gift is optional.
  // After parsing, the inferred data has a numeric units field and a required boolean gift.
  filled: f.on(f.schema(quantity), { clear: "empty" }),
})

const added = cart.next.add({ units: "3" })
if (added.status === "accepted") console.log(added.data) // { units: 3, gift: false }

const basket = f.actor(cart)
const step = basket.view.send.add?.({ units: "many" })
if (step?.status === "refused") {
  // TypeScript infers f.Invalid<"filled"> for this event.
  console.log(step.reason.type) // invalid
  console.log(step.reason.issues[0]?.path) // ["units"]
}
console.log(basket.get()) // { state: "empty" }
basket.stop()
```

- A bare [`done: "ready"`](work.md#choose-where-the-result-goes) also parses the task result if `ready` declares a schema.
- A mapper supplies the input instead. Use `f.to("ready", data => data)` to parse the source state's data when it already matches the schema's input type.
- When a validator returns issues, the step is `{ status: "refused", reason: { type: "invalid", state, issues } }`. The reason names the state that rejected the input. On a refused send, the actor keeps its current data, work and send handles. It emits no outputs and sends no subscriber update.
- `can` returns `false` for invalid input. If the validator itself throws, the exception [follows the same rules as a mapper exception](api.md#diagnose-a-missing-update).
- If a schema rejects an asynchronous reply, `onError` receives an `f.ValidationError` with the same issues. The [task outcome](work.md#choose-where-the-result-goes) still describes what the service returned.
- Validators must be synchronous and pure (they also run in `actor.can`, `replay`, and `verify`; async validators throw `TypeError`). For async validation, run `await persist.decode(schema, raw)` before sending.
- `initial` and restored snapshots already contain parsed output. Entering them skips the transform.

### Display a field error

Use `step.match` to show an error next to the field that failed validation. For a nested field, join the path segments in `reason.issues`.

```ts
import * as f from "@understudy-build/fsm"
import { z } from "zod"

const form = f.machine("empty", {
  empty: { submit: "ready" }, // Inferred input is { price: string }.
  // TypeScript infers { price: number } for ready from the schema output.
  ready: f.on(f.schema(z.strictObject({ price: z.string().regex(/^\d+$/).transform(Number) })), {
    reset: "empty",
  }),
})

const app = f.actor(form)
app.view.send.submit?.({ price: "25" })
console.log(app.get()) // { state: "ready", data: { price: 25 } }

app.view.send.reset?.()
const step = app.view.send.submit?.({ price: "free" })
const message = step?.match({
  // TypeScript infers a number for data.price and f.Invalid<"ready"> for reason.
  accepted: ({ data }) => `Price: ${data.price}`,
  refused: ({ reason }) => `Check ${reason.issues[0]?.path?.join(".") ?? "the form"}`,
  otherwise: ({ status }) => status, // Inferred as "queued" | "stale".
})
console.log(message) // Check price
console.log(app.get()) // { state: "empty" }
app.stop()
```

On `f.stay`, unchanged plain objects keep their references so keyed tasks can keep running. When a schema changes the type, [provide an encoder](#migrate-versions-and-encode-non-json-values) to save the parsed value and restore it later.

## Save and restore a snapshot

`persist.snapshot(machine)` creates a serializer/validator (`codec`) that turns states into versioned JSON strings and back. It requires zero extra configuration when every state either has no data or uses a non-transforming `f.schema`:

```ts
import * as f from "@understudy-build/fsm"
import * as persist from "@understudy-build/fsm/persist"

const door = f.machine("locked", { locked: { unlock: "open" }, open: { lock: "locked" } })
const codec = persist.snapshot(door)

// save() accepts a snapshot, step, or live view and serializes only the state.
const saved = codec.save(door.next.unlock())
if (saved.status !== "ok") throw Error(saved.status)
console.log(saved.value) // {"version":1,"value":{"state":"open"}}

const restored = codec.restore(saved.value)
if (restored.status !== "ok") throw Error(restored.status)
const app = f.actor(door, { initial: restored.value })
console.log(app.get()) // { state: "open" }
```

- States with inferred data or an explicit `f.data<T>` have no runtime validator, so supply one via `persist.snapshot(machine, { states: { open: schema } })`. States whose `f.schema` transforms input (e.g. `string -> number`) need [an output schema and `encode`](#migrate-versions-and-encode-non-json-values).
- States with [parallel regions](composition.md#run-regions-that-share-events) reuse each region's own schemas; if any region holds inferred data or uses `f.data<T>`, pass one schema for the whole parallel state (`states: { on: schema }`).
- Snapshot schemas must be synchronous (a promise produces `{ status: "schemaError" }`). `maxBytes` caps UTF-8 JSON size (default `1_048_576`, 1 MiB). You can also pass your own union schema in place of `machine`.

Bad JSON, failed validation, and storage errors **never throw** — check `result.status`:

| Call                                | Failure `status` values                                                                |
| ----------------------------------- | -------------------------------------------------------------------------------------- |
| `await persist.decode(schema, raw)` | `invalid` (with `issues`), `schemaError` (validator threw)                             |
| `codec.save(state)`                 | `invalid`, `schemaError`, `tooLarge`, `encodeError`                                    |
| `codec.restore(text)`               | `invalid`, `schemaError`, `tooLarge`, `invalidJSON`, `invalidSnapshot`, `wrongVersion` |
| `store.load(key)`                   | Any failure of `restore`, `missing`, `storageError` (storage threw)                    |
| `store.save(key, state)`            | Any failure of `save`, `storageError`                                                  |
| `store.remove(key)`                 | `storageError`                                                                         |

## Persist to localStorage or IndexedDB

`persister` wraps any synchronous key-value store (`localStorage`, `sessionStorage`). [`asyncPersister`](#async-storage-indexeddb-asyncstorage) wraps async stores (`IndexedDB`, React Native `AsyncStorage`).

### Sync storage (localStorage, sessionStorage)

```ts
import * as f from "@understudy-build/fsm"
import * as persist from "@understudy-build/fsm/persist"
import { z } from "zod"

const wizard = f.machine(
  { state: "name", data: "" },
  {
    name: f.on(f.schema(z.string()), { rename: f.stay(), next: "email" }),
    email: f.on(f.schema(z.string()), { rename: f.stay() }),
  },
)

// In a browser, pass `localStorage` directly instead of this in-memory map.
const entries = new Map<string, string>()
const memory: persist.SyncStorage = {
  getItem: (key) => entries.get(key) ?? null,
  setItem: (key, value) => void entries.set(key, value),
}

const store = persist.persister(memory, persist.snapshot(wizard), {
  onError: (failure) => console.error(failure.status),
})

function openWizard() {
  const loaded = store.load("onboarding")
  // Only a missing entry means this is a new wizard.
  if (loaded.status !== "ok" && loaded.status !== "missing") return loaded
  const app = f.actor(wizard, { initial: loaded.status === "ok" ? loaded.value : undefined })
  store.attach(app, "onboarding")
  return { status: "ok" as const, app }
}

const first = openWizard()
if (first.status === "ok") {
  first.app.view.send.rename("Ada")
  first.app.stop()
}

const second = openWizard()
if (second.status === "ok") {
  console.log(second.app.get()) // { state: "name", data: "Ada" }
  second.app.stop()
}

// An older app opens a draft written by a newer version.
const newer = JSON.stringify({ version: 2, value: { state: "name", data: "Ada" } })
entries.set("onboarding", newer)
console.log(openWizard().status) // wrongVersion
console.log(entries.get("onboarding") === newer) // true
```

- `attach` writes immediately and on every commit until you call the returned detach function or `app.stop()`. On a failed read, preserve the original entry until the user can recover it or choose to reset.
- Attaching does not count as subscribing and will not wake a `run: "observed"` actor.
- Pass `onError` to handle post-commit write failures (such as quota exceeded); otherwise they are silent. If `onError` itself throws, the commit still reaches every subscriber and the error is rethrown in a microtask.
- `store.remove(key)` needs a storage with `removeItem`. Without one it removes nothing and returns `storageError`.

### Persist in UI frameworks

Pass `persist: store.bind(key)` to `useMachine` in [React, Vue, Svelte, or Solid](frameworks.md). To tell the user that a saved draft did not open, [check the load result](#sync-storage-localstorage-sessionstorage) before mounting the editor and pass the snapshot as `initial`.

This React example runs in the browser. Mount it after hydration when rendering on the server.

```tsx
import * as f from "@understudy-build/fsm"
import * as persist from "@understudy-build/fsm/persist"
import { useMachine } from "@understudy-build/fsm/react"
import { useMemo } from "react"
import { z } from "zod"

const step = z.strictObject({ name: z.string() })
const wizard = f.machine(
  { state: "step", data: { name: "" } },
  {
    step: f.on(f.schema(step), {
      rename: f.stay(),
      finish: f.to("done", (data) => data),
    }),
    done: f.schema(step),
  },
)

const store = persist.persister(
  {
    getItem: (key) => window.localStorage.getItem(key),
    setItem: (key, value) => window.localStorage.setItem(key, value),
  },
  persist.snapshot(wizard),
)

export function Wizard({ id }: { id: string }) {
  const key = `wizard:${id}`
  const loaded = useMemo(() => store.load(key), [key])
  if (loaded.status !== "ok" && loaded.status !== "missing") {
    return <p role="alert">Couldn’t open this draft ({loaded.status}).</p>
  }
  const initial = loaded.status === "ok" ? loaded.value : wizard.initial
  return <Editor storageKey={key} initial={initial} />
}

type Props = { storageKey: string; initial: f.StateOf<typeof wizard> }

function Editor({ storageKey, initial }: Props) {
  // A new storage key resets the session. Passing initial skips the binding’s own read.
  const view = useMachine(wizard, { initial, persist: store.bind(storageKey) })
  return view.match({
    step: ({ data, send }) => (
      <>
        <input
          aria-label="Name"
          value={data.name}
          onChange={(e) => send.rename({ name: e.currentTarget.value })}
        />
        <button onClick={() => send.finish()}>Finish</button>
      </>
    ),
    done: ({ data }) => <output>Saved {data.name}</output>,
  })
}
```

- A **sync** binding loads before the first render (unless `initial` or `restore` is passed) and saves every commit.
- When a sync binding finds an entry that it cannot read, such as one from a newer version, the component starts fresh and saves nothing over it. `onError` receives `{ status: "unreadable", key, loaded }` on mount and for each state that is not saved. Call `store.remove(key)` to give the entry up and save again.
- Passing `initial` or `restore` skips that check, and the first commit replaces whatever the entry holds.
- An **async** binding cannot load synchronously before render: load first (e.g. route loader, React `use()`, or `await store.load(key)`) and pass a successful result’s `value` as `initial` or `restore`. Unmounting starts a flush of the last pending write.
- For server-rendered HTML, pass the same `initial` value on the server and the first client render to skip the synchronous storage read.

### Async storage (IndexedDB, AsyncStorage)

`asyncPersister` keeps at most one write in flight at a time, coalescing intermediate states that were superseded before the write starts. Use `throttleMs` (default `0`) to space out rapid writes. Bindings, `save` and `remove` for one key take turns, so an older write never lands after a newer change:

```ts
import * as f from "@understudy-build/fsm"
import * as persist from "@understudy-build/fsm/persist"
import { z } from "zod"

const notes = f.machine(
  { state: "editing", data: "" },
  {
    editing: f.on(f.schema(z.string()), { type: f.stay() }),
  },
)

const entries = new Map<string, string>()
const asyncStorage: persist.AsyncStorage = {
  async getItem(key) {
    return entries.get(key) ?? null
  },
  async setItem(key, value) {
    entries.set(key, value)
  },
}

const store = persist.asyncPersister(asyncStorage, persist.snapshot(notes), { throttleMs: 250 })
const loaded = await store.load("draft-1")
if (loaded.status !== "ok" && loaded.status !== "missing") throw loaded
const app = f.actor(notes, { initial: loaded.status === "ok" ? loaded.value : undefined })
const binding = store.attach(app, "draft-1")

app.view.send.type("First")
app.view.send.type("Final")
// Stop following the actor, then wait for the throttled and in-flight writes.
binding.stop()
await binding.flush()
app.stop()

const reloaded = await store.load("draft-1")
if (reloaded.status !== "ok") throw Error(reloaded.status)
console.log(reloaded.value) // { state: "editing", data: "Final" }
```

`binding.stop()` lets a write that still waits go out. `store.remove(key)` and `store.save(key, app)` replace it, so call `binding.stop()` before `remove` to keep the entry removed.

## Persist to a database on the backend

In an HTTP route or queue worker, skip `f.actor`: restore the saved snapshot, compute one pure transition with `machine.attempt`, and commit the new snapshot + `outputs` (outbox) in one optimistic-concurrency DB transaction:

```ts
import * as f from "@understudy-build/fsm"
import * as persist from "@understudy-build/fsm/persist"
import { emit, type OutputOf } from "@understudy-build/fsm/workflow"
import { z } from "zod"

const total = z.strictObject({ cents: z.number().int().nonnegative() })
const order = f.machine(
  { state: "draft", data: { cents: 0 } },
  {
    draft: f.on(f.schema(total), {
      add: f.stay(({ cents }, item: { cents: number }) => ({ cents: cents + item.cents })),
      submit: f.to("submitted", ({ cents }) =>
        cents ? emit({ cents }, { charge: cents }) : f.refuse("empty order"),
      ),
    }),
    submitted: f.schema(total),
  },
)

const codec = persist.snapshot(order)
const Event = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("add"), data: total }),
  z.strictObject({ type: z.literal("submit") }),
])

type Row = { snapshot: string; revision: number }
type Orders = {
  load(id: string): Promise<Row | undefined>
  // UPDATE orders SET snapshot = $1, state = $2, revision = revision + 1
  // WHERE id = $3 AND revision = $4, and insert `outputs` into an outbox table.
  save(
    id: string,
    next: Row & { state: string; outputs: readonly OutputOf<typeof order>[] },
  ): Promise<boolean>
}

export async function handle(orders: Orders, { id, body }: { id: string; body: unknown }) {
  // 1. Validate the incoming request body against the event schema.
  const event = await persist.decode(Event, body)
  if (event.status !== "ok") return { status: "badEvent" as const, error: event }

  // 2. Restore the saved snapshot (do NOT fall back to initial on corruption — that overwrites live data).
  const row = await orders.load(id)
  const current = row
    ? codec.restore(row.snapshot)
    : { status: "ok" as const, value: order.initial }
  if (current.status !== "ok") return { status: "corrupt" as const, error: current }

  // 3. Run a pure transition (no actor needed).
  const step = order.attempt(current.value, event.value)
  if (step.status !== "accepted") return step

  // 4. Persist snapshot + state + emitted outputs with optimistic concurrency on `revision`.
  const saved = codec.save(step)
  if (saved.status !== "ok") return { status: "saveFailed" as const, error: saved }
  const { state, outputs } = step
  const revision = row?.revision ?? 0
  const won = await orders.save(id, { snapshot: saved.value, revision, state, outputs })
  return won ? step : { status: "conflict" as const }
}
```

- Store the serialized snapshot in a `TEXT` column and `state` in a separate column for indexing/queries. If using Postgres `JSONB`, pass `JSON.stringify(row.snapshot)` to `codec.restore`.
- For machines with children, step a [`position`](composition.md#step-a-child-tree-without-an-actor) and save `step.position` with [`persist.tree`](#save-a-child-tree-and-resume-a-partial-join).

### Restore a running actor

Passing `{ initial: restored.value, tasks }` to `f.actor` enters the restored state again, with its tasks and full `f.after` delays. To carry on instead, save with `persist.tree` and pass `restore`: [running work continues](#continue-running-work-after-a-restart).

## Continue running work after a restart

`persist.snapshot` saves a state, and restoring it enters that state again: its tasks run anew and its timers get their full delay. `persist.tree` also saves the work of the current visit, so a reload or another process carries on from there. It takes any machine, with or without children:

```ts
import * as f from "@understudy-build/fsm"
import * as persist from "@understudy-build/fsm/persist"
import { virtualClock } from "@understudy-build/fsm/verify"

const checkout = f.machine("cart", {
  cart: { pay: "paying" },
  paying: {
    charge: f.task({ done: "paid", fail: "cart" }),
    expiry: f.after(60_000, "cart"),
  },
  paid: {},
})

const entries = new Map<string, string>()
const storage: persist.SyncStorage = {
  getItem: (key) => entries.get(key) ?? null,
  setItem: (key, value) => void entries.set(key, value),
}
const store = persist.persister(storage, persist.tree(checkout))
const runs: string[] = []

function open(now: number) {
  const clock = virtualClock() // Omit the clock in real apps.
  clock.advance(now)
  const loaded = store.load("order-1")
  if (loaded.status !== "ok" && loaded.status !== "missing") throw Error(loaded.status)
  const app = f.actor(checkout, {
    clock,
    restore: loaded.status === "ok" ? loaded.value : undefined,
    tasks: {
      charge(_, { runId }) {
        runs.push(runId) // Send it to the payment API as the idempotency key.
        return new Promise<void>(() => {})
      },
    },
  })
  store.attach(app, "order-1")
  return { app, clock }
}

const first = open(0)
first.app.view.send.pay?.()
first.app.stop() // The page closes while the charge is in flight.

const second = open(45_000) // It opens again 45 seconds later.
console.log(runs[0] === runs[1]) // true
second.clock.advance(15_000)
console.log(second.app.get().state) // cart
second.app.stop()
```

| Work of the saved visit                 | After `restore`                                                                                   |
| --------------------------------------- | ------------------------------------------------------------------------------------------------- |
| A task or `batch` that has not replied  | Runs again with the same `runId`                                                                  |
| A task that replied, a timer that fired | Stays finished until its key changes or the state is entered again                                |
| `f.after`, `debounce`                   | Fires at its original time, or at once if that time has passed. The time while nothing ran counts |
| `deadline`                              | Keeps its timestamp                                                                               |
| A call started with `f.start`           | Never replayed. Reconcile any unanswered write with its server.                                   |
| A resource's `run`                      | Waits for the new supply and resumes unfinished work with its saved `runId`.                      |
| `acquire`, `watch`                      | Reacquires resources and [restarts watches](activities.md#keep-live-handles-out-of-state)         |
| Work of children and regions            | Follows the same rules                                                                            |

- The task itself starts from the beginning, so a write can reach the server twice. `runId` lets the server recognize it: the ID stays the same for one run and differs for a retry that enters the state again. Every item of a `batch` gets the ID of the batch, so combine it with `id`.
- A save does not hold what a task returned. After `restore`, a step that keeps a finished task resolves `step.tasks.<name>` with `cancelled`. Keep a result that you need in the state data.
- A task that runs again reads the current data, and not what it was called with before. If the data can change while a write runs, name every field that the write sends in its `input` or `key`. With `key: () => 0`, a charge of 4 could run again as a charge of 7 under the same `runId`, and the server would refuse it or answer for the first one.
- An attached sync store writes the ID in the same tick in which the service starts. `asyncPersister` writes it a moment later, so a crash in between can repeat a run under a new ID. For such a write, store your own key in the state data before you enter the state that sends it.
- Several timers can be overdue. They fire in the order in which they were due, also across children and regions. Timers of one machine that share a due time fire in the order in which they started.
- Save a running actor. After `stop()` there is no work left to save. A `run: "observed"` actor that nobody has subscribed to also has none. Once its last subscriber leaves, it keeps what replied and tasks with `onUnsubscribe: "finish"`.
- A custom `clock` needs a `now` that goes on between processes, as `Date.now()` does.
- A step of a pure [`position`](composition.md#step-a-child-tree-without-an-actor) keeps the work that the step leaves running, also in a region that the step moves.
- If a [`when`](workflows.md#skip-a-state-that-has-nothing-to-do) rule moves on from the saved position at once, its step counts like any other. A task or timer whose key changes starts again, and the task gets a new `runId`.
- Loading drops saved work that the machine no longer declares for the saved state, and that work starts like any other. A record of the wrong shape makes the save `invalid`.
- The work of a machine is in the `work` field of its position, a list in the order in which it started. That of its regions is in `regions`. An older save has neither. It loads, and its work starts from the beginning. A `migrate` schema receives both fields: pass them on to continue, or drop them to start over, for example because the input of a task changed.

## Migrate versions and encode non-JSON values

- **Version migrations**: increment `version` (default `1`) when a state's stored shape changes, and add a `migrate` schema for each older version you still support. Each migrator transforms old JSON into valid input for the current version's schema.
- **Non-JSON values** (`Date`, `Map`, `Set`, `bigint`, `undefined`, `-0`, `NaN`/`Infinity`): provide `{ schema, encode }` on that state — `encode` converts runtime values to JSON, and `schema` parses them back:

```ts
import * as f from "@understudy-build/fsm"
import * as persist from "@understudy-build/fsm/persist"
import { z } from "zod"

const reminder = f.machine("idle", {
  idle: { schedule: "scheduled" },
  scheduled: f.on(f.data<Date>, { clear: "idle" }),
})

const codec = persist.snapshot(reminder, {
  version: 2,
  states: {
    scheduled: {
      schema: z.iso.datetime().transform((iso) => new Date(iso)), // JSON string -> Date
      encode: (at) => at.toISOString(), // Date -> JSON string
    },
  },
  migrate: {
    // Version 1 stored epoch milliseconds; convert to ISO string for v2's schema.
    1: z
      .strictObject({ state: z.literal("scheduled"), data: z.number().int().nonnegative() })
      .transform(({ state, data }) => ({ state, data: new Date(data).toISOString() })),
  },
})

const v1 = JSON.stringify({ version: 1, value: { state: "scheduled", data: 1_700_000_000_000 } })
const restored = codec.restore(v1)
if (restored.status !== "ok") throw Error(restored.status)
console.log(restored.value.data instanceof Date) // true

const saved = codec.save(restored.value)
if (saved.status !== "ok") throw Error(saved.status)
console.log(saved.value) // {"version":2,"value":{"state":"scheduled","data":"2023-11-14T22:13:20.000Z"}}
```

TypeScript requires `encode` whenever a schema's output type is not valid input for itself. When passing a single custom union schema, pass one top-level `encode`.

## Save a child tree and resume a partial join

`persist.tree(machine)` captures a parent, all active children, and any already-completed `join` members in one versioned JSON string. Each node follows the [same rules as `snapshot`](#save-and-restore-a-snapshot). Give it `states` for individual schemas and encoders, or `snapshot` for a single union schema.

Copy [`socket.ts`](../examples/socket.ts) and [`socket-store.ts`](../examples/socket-store.ts) beside this snippet and install Valibot with `pnpm add valibot`.

```ts
import * as f from "@understudy-build/fsm"

import { store } from "./socket-store.js"
import { socket } from "./socket.js"

const app = f.actor(socket)
app.children.reader?.view.send.finish?.({ bytes: 3 }) // 1 of 2 join members finishes

// Capture the tree BEFORE app.stop() (stopping closes children, making later saves `invalid`).
const saved = store.save(app)
app.stop()
if (saved.status !== "ok") throw Error(saved.status)

const restored = store.restore(saved.value)
if (restored.status !== "ok") throw Error(restored.status)

// Pass `restore` (not `initial`) to resume the full tree, including the already-finished reader.
const next = f.actor(socket, { restore: restored.value })
next.children.writer?.view.send.finish?.({ bytes: 5 })
const { state, data } = next.get()
if (state === "released") console.log(data.reader.bytes + data.writer.bytes) // 8
next.stop()
```

- Pass either `restore` or `initial`, never both. Restoring [continues tasks and timers](#continue-running-work-after-a-restart) and skips join members that already completed.
- `store.save` also accepts a pure [`position`](composition.md#step-a-child-tree-without-an-actor), and `persister` / `asyncPersister` accept a tree codec in `attach` and `bind` (saving child commits too). They save once every child of the current state has started. A child that failed to start keeps the tree from being saved, and `onError` receives `invalid` for each commit until it is replaced.
- When writing `migrate` schemas for keyed children, JSON keys carry a type prefix: `s:` (string), `n:` (number), or `b:` (bigint).
- A child whose completion the parent refused is saved with `completion: "refused"` and stays closed on restore (without saving the refusal reason). If a parent transition threw while handling a child's completion, `save` returns `invalid` until the parent leaves that state.
