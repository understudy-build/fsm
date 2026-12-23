# Schemas and persistence

`f.schema` parses data on its way into a state. `@local/fsm/persist` turns a state into a versioned JSON string and back.

| I want to                                  | Use                                                                        |
| ------------------------------------------ | -------------------------------------------------------------------------- |
| Check data a user or a server sends        | [`f.schema`](#validate-state-fields)                                       |
| Keep a component's state across reloads    | [`persister.bind`](#persist-in-ui-frameworks)                              |
| Keep an actor's state in browser storage   | [`persister`, `asyncPersister`](#persist-to-localstorage-or-indexeddb)     |
| Store a state in a database                | [`snapshot` with a pure transition](#persist-to-a-database-on-the-backend) |
| Read snapshots written by an older release | [`migrate`](#migrate-versions-and-encode-non-json-values)                  |
| Save a parent with its children            | [`tree`](#save-a-child-tree-and-resume-a-partial-join)                     |

## Validate state fields

Use any synchronous [Standard Schema v1](https://standardschema.dev/schema) validator. This example uses Zod 4 (`pnpm add zod@4`), whose strict object rejects the extra keys that [`f.state<T>()`](api.md#choose-what-enters-state) would keep.

```ts
import * as f from "@local/fsm"
import { z } from "zod"

const quantity = z.strictObject({
  units: z.string().regex(/^\d+$/).transform(Number),
  gift: z.boolean().default(false),
})

const cart = f.machine("empty", {
  empty: { add: "filled" },
  filled: f.schema(quantity)({ clear: "empty" }),
})

const added = cart.next.add({ units: "3" })
console.log(added.data) // { units: 3, gift: false }

const basket = f.actor(cart)
try {
  basket.view.send.add?.({ units: "many" })
} catch (error) {
  if (!(error instanceof f.ValidationError)) throw error
  console.log(error.issues[0]?.path) // ["units"]
}
console.log(basket.get()) // { state: "empty" }
```

- The schema parses what a transition delivers: the event's data, or what a mapper returns. To parse a [task result](work.md#choose-where-the-result-goes), pass it through a mapper.
- A direct send that fails throws `f.ValidationError`, changes nothing and notifies nobody. A [queued one](api.md#diagnose-a-missing-update) goes to `onError`.
- Keep schemas synchronous and pure: `can`, replay and `verify` run them too. One that returns a promise throws `TypeError`. For an async check, `await persist.decode(schema, raw)` before the send.
- `initial` and restored snapshots hold parsed output. They are not parsed again, so a transform never runs twice.

## Save and restore a snapshot

`persist.snapshot(machine)` returns a codec that works with any storage. It needs no more configuration when every state has no data or uses an `f.schema` that does not transform.

```ts
import * as f from "@local/fsm"
import * as persist from "@local/fsm/persist"

const door = f.machine("locked", { locked: { unlock: "open" }, open: { lock: "locked" } })
const codec = persist.snapshot(door)

const saved = codec.save(door.next.unlock())
if (saved.status !== "ok") throw Error(saved.status)
console.log(saved.value) // {"version":1,"value":{"state":"open"}}

const restored = codec.restore(saved.value)
if (restored.status !== "ok") throw Error(restored.status)
const app = f.actor(door, { initial: restored.value })
console.log(app.get()) // { state: "open" }
```

`save` also takes a step or a view and stores only the state.

- A row declared with `f.state<T>()` has nothing to check it with, so give it a schema: `states: { open: schema }`. A row whose `f.schema` transforms its input needs [a schema of the stored output](#migrate-versions-and-encode-non-json-values).
- A state with [regions](composition.md#run-regions-that-share-events) is checked by the rows of each region. If one of them declares `f.state<T>()`, give the state one schema for all its regions: `states: { on: schema }`.
- Snapshot schemas must be synchronous too. A promise gives `schemaError`.
- `maxBytes` limits the whole JSON string, in UTF-8 bytes (default `1_048_576`, 1 MiB).
- To check the whole `{ state, data }` value with your own union, pass that schema in place of the machine.

Bad data and failing storage never throw. Check `status`:

| Call                                | Failure `status` values                                                                |
| ----------------------------------- | -------------------------------------------------------------------------------------- |
| `await persist.decode(schema, raw)` | `invalid` (issues), `schemaError` (validator threw)                                    |
| `codec.save(state)`                 | `invalid`, `schemaError`, `tooLarge`, `encodeError`                                    |
| `codec.restore(text)`               | `invalid`, `schemaError`, `tooLarge`, `invalidJSON`, `invalidSnapshot`, `wrongVersion` |
| `store.load(key)`                   | Any failure of `restore`, `missing`, `storageError` (storage threw)                    |
| `store.save(key, state)`            | Any failure of `save`, `storageError`                                                  |
| `store.remove(key)`                 | `storageError`                                                                         |

## Persist to localStorage or IndexedDB

`persister` takes a synchronous store with `getItem` and `setItem`, such as `localStorage`. [`asyncPersister`](#async-storage-indexeddb-asyncstorage) takes one that returns promises.

### Sync storage (localStorage, sessionStorage)

```ts
import * as f from "@local/fsm"
import * as persist from "@local/fsm/persist"
import { z } from "zod"

const wizard = f.machine(
  { state: "name", data: "" },
  {
    name: f.schema(z.string())({ rename: f.stay(), next: "email" }),
    email: f.schema(z.string())({ rename: f.stay() }),
  },
)

// In a browser, use `localStorage` instead.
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
  const app = f.actor(wizard, { initial: loaded.status === "ok" ? loaded.value : undefined })
  store.attach(app, "onboarding")
  return app
}

const first = openWizard()
first.view.send.rename("Ada")
first.stop()
console.log(openWizard().get()) // { state: "name", data: "Ada" }
```

- `attach` saves the current state at once, then every commit. It overwrites the stored entry, so handle a failed `load` first if you want to keep what is there.
- It returns a function that detaches. Stopping the actor detaches too.
- Attaching starts no work and does not count as a subscriber.
- `onError` receives failures after a commit, such as a full `localStorage`. Without it they are silent.

### Persist in UI frameworks

Pass `persist: store.bind(key)` to `useMachine` in [any of the four adapters](frameworks.md).

```tsx
import * as f from "@local/fsm"
import * as persist from "@local/fsm/persist"
import { useMachine } from "@local/fsm/react"
import { z } from "zod"

const step = z.strictObject({ name: z.string() })
const wizard = f.machine(
  { state: "step", data: { name: "" } },
  {
    step: f.schema(step)({
      rename: f.stay(),
      finish: f.to("done", ({ name }) => ({ name })),
    }),
    done: f.schema(step),
  },
)

const store = persist.persister(localStorage, persist.snapshot(wizard))

export function Wizard({ id }: { id: string }) {
  const view = useMachine(wizard, { persist: store.bind(`wizard:${id}`) })
  return view.match({
    step: ({ data, send }) => (
      <>
        <input value={data.name} onChange={(e) => send.rename({ name: e.currentTarget.value })} />
        <button onClick={() => send.finish()}>Finish</button>
      </>
    ),
    done: ({ data }) => <output>Saved {data.name}</output>,
  })
}
```

- A sync binding loads the stored state before the first render, unless you pass `initial` or `restore`. It then saves every commit, including the first one the machine's own work makes.
- In React, a new bound key switches sessions, so you do not need to repeat it as `key`.
- An async binding cannot load in time. Load first (in a route loader, with React's `use()`, or with `await store.load(key)`) and pass the result as `initial` or `restore`. It flushes its last write on unmount.
- When the server renders the component, pass `initial` from the server or mount it on the client only. Otherwise the stored state does not match the server's HTML.

### Async storage (IndexedDB, AsyncStorage)

An attached actor has one write in flight at a time and skips states that a newer one has replaced. `throttleMs` spaces the writes out (default `0`).

```ts
import * as f from "@local/fsm"
import * as persist from "@local/fsm/persist"
import { z } from "zod"

const notes = f.machine(
  { state: "editing", data: "" },
  {
    editing: f.schema(z.string())({ type: f.stay() }),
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
const app = f.actor(notes, { initial: loaded.status === "ok" ? loaded.value : undefined })
const binding = store.attach(app, "draft-1")

app.view.send.type("First")
app.view.send.type("Final")
await binding.flush()
binding.stop()

const reloaded = await store.load("draft-1")
if (reloaded.status !== "ok") throw Error(reloaded.status)
console.log(reloaded.value) // { state: "editing", data: "Final" }
```

`stop()` can drop a write that is still waiting, so `await flush()` first. `attach` and `onError` otherwise behave as they do for sync storage.

## Persist to a database on the backend

In a request handler or a queue consumer, no actor is needed: restore the state, take one pure step, and save it with the outputs in one transaction.

```ts
import * as f from "@local/fsm"
import { emit, type OutputOf } from "@local/fsm/workflow"
import * as persist from "@local/fsm/persist"
import { z } from "zod"

const total = z.strictObject({ cents: z.number().int().nonnegative() })
const order = f.machine(
  { state: "draft", data: { cents: 0 } },
  {
    draft: f.schema(total)({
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
  // WHERE id = $3 AND revision = $4, and insert `outputs` in an outbox table.
  save(
    id: string,
    next: Row & { state: string; outputs: readonly OutputOf<typeof order>[] },
  ): Promise<boolean>
}

export async function handle(orders: Orders, { id, body }: { id: string; body: unknown }) {
  const event = await persist.decode(Event, body)
  if (event.status !== "ok") return { status: "badEvent" as const, error: event }

  const row = await orders.load(id)
  const current = row ? codec.restore(row.snapshot) : { status: "ok" as const, value: order.initial }
  if (current.status !== "ok") return { status: "corrupt" as const, error: current }

  const step = order.attempt(current.value, event.value)
  if (step.status !== "accepted") return step

  const saved = codec.save(step)
  if (saved.status !== "ok") return { status: "saveFailed" as const, error: saved }
  const { state, outputs } = step
  const revision = row?.revision ?? 0
  const won = await orders.save(id, { snapshot: saved.value, revision, state, outputs })
  return won ? step : { status: "conflict" as const }
}
```

- Report a snapshot that does not restore. Falling back to `order.initial` would overwrite a live order after a forgotten migration.
- Store the snapshot in a `TEXT` column, and `state` beside it to query by. A `JSONB` column returns a parsed value, so pass `JSON.stringify(row.snapshot)` to `restore`.
- With children, step a [`position`](composition.md#step-a-child-tree-without-an-actor) and pass `step.position` to the `save` of a [`persist.tree`](#save-a-child-tree-and-resume-a-partial-join) codec.

### Restore a running actor

`f.actor(machine, { initial: restored.value, tasks })` starts the work of the restored state again. Use idempotency keys on writes that must not happen twice. `f.after` restarts with its full delay: when a deadline must survive a restart, store a timestamp and use [`deadline`](timing.md#absolute-deadlines-and-debounce).

## Migrate versions and encode non-JSON values

Raise `version` (default `1`) when the stored shape changes, and add one `migrate` schema for each older version you still accept. It turns the old value into input for the current schema, which then validates it.

JSON cannot hold a `Date`, `Map`, `Set`, `bigint`, `undefined`, `-0` or a non-finite number. Give such a state `{ schema, encode }`: `encode` writes the JSON and `schema` reads it back.

```ts
import * as f from "@local/fsm"
import * as persist from "@local/fsm/persist"
import { z } from "zod"

const reminder = f.machine("idle", {
  idle: { schedule: "scheduled" },
  scheduled: f.state<Date>()({ clear: "idle" }),
})

const codec = persist.snapshot(reminder, {
  version: 2,
  states: {
    scheduled: {
      schema: z.iso.datetime().transform((iso) => new Date(iso)),
      encode: (at) => at.toISOString(),
    },
  },
  migrate: {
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

TypeScript requires `encode` when the output of a schema is not valid input for it. With your own union schema, pass one top-level `encode`.

## Save a child tree and resume a partial join

`persist.tree(machine)` saves a parent and its children together. Like `snapshot`, it needs schemas only for rows without one: give each machine in the tree its `states`, or `snapshot` for one schema covering its whole state. This example uses [`socket.ts`](../examples/socket.ts) and the codec in [`socket-store.ts`](../examples/socket-store.ts), which needs Valibot (`pnpm add valibot`). In a separate app, [copy both files first](development.md#run-guide-examples-in-a-sibling-app).

```ts
import * as f from "@local/fsm"
import { socket } from "./socket.js"
import { store } from "./socket-store.js"

const app = f.actor(socket)
app.children.reader?.view.send.finish?.({ bytes: 3 })
const saved = store.save(app)
app.stop()
if (saved.status !== "ok") throw Error(saved.status)

const restored = store.restore(saved.value)
if (restored.status !== "ok") throw Error(restored.status)
const next = f.actor(socket, { restore: restored.value })
next.children.writer?.view.send.finish?.({ bytes: 5 })
const { state, data } = next.get()
if (state === "released") console.log(data.reader.bytes + data.writer.bytes) // 8
next.stop()
```

- Call `save(app)` before `app.stop()`. Stopping closes the children, so a later save returns `invalid`. `save` also takes a [`position`](composition.md#step-a-child-tree-without-an-actor).
- Pass `restore` or `initial`, not both. Active tasks and `f.after` delays start again, and deadlines keep their timestamps. A join member that had finished keeps its result: it does not run or emit again.
- Persisters accept a tree codec in both `attach` and `bind`. They save child commits too.
- If you write a `migrate` schema for keyed children, their JSON keys carry a type prefix: `s:` for strings, `n:` for numbers, `b:` for bigints.
- A child whose result the parent refused is saved with `completion: "refused"` and stays closed after a restore. The reason is not saved.
- If a parent mapper throws while handling a child's result, `save` returns `invalid` until the parent leaves that state.
