# Schemas and persistence

Use `f.schema` to parse data entering a state. Use `@local/fsm/persist` in two layers: synchronous versioned JSON codecs (`persist.snapshot`, `persist.tree`) for any storage backend, and optional key-value persisters (`persist.persister`, `persist.asyncPersister`) for `localStorage`, IndexedDB, or `AsyncStorage`. Use `persist.decode` for untrusted wire events.

## Validate state fields

Choose a synchronous [Standard Schema v1](https://standardschema.dev/schema) validator. This example uses Zod 4 (`pnpm add zod@4`). Its strict object rejects extra keys. [`f.state<T>()`](api.md#choose-what-enters-state) would keep them.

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
console.log(added.state) // { units: 3, gift: false, _tag: "filled" }

const basket = f.actor(cart)
try {
  basket.at("empty")?.add({ units: "many" })
} catch (error) {
  if (!(error instanceof f.ValidationError)) throw error
  console.log(error.issues[0]?.path) // ["units"]
}
console.log(basket.get()) // { _tag: "empty" }
```

Callers pass a string for `units`. Readers, guards and tasks receive a number. The validator must return a plain record with enumerable own properties and no `_tag`. To parse a [task result](work.md#choose-where-the-result-goes), supply it through a mapper.

- Bare public transitions strip `_tag` before parsing; mappers supply schema input directly. Refused and skipped branches skip parsing.
- Failed direct sends throw `f.ValidationError` without changing state or notifying subscribers. [Queued errors](api.md#diagnose-a-missing-update) route to `onError`.
- Keep schemas synchronous and pure because `can`, replay, and `verify` execute them. Returning a promise throws `TypeError`; run async checks via `persist.decode` before dispatch.
- `initial` and restored snapshots must already hold parsed output so transforms do not run twice.

## Save and restore a snapshot

`persist.snapshot(model, options?)` creates a synchronous, storage-independent codec directly from a machine. `save(state)` serializes `{ version, state }` and validates the encoded UTF-8 JSON before returning; `restore(raw)` parses, migrates, and validates it back into a typed state.

```mermaid
flowchart LR
  State["State, Actor, or Position"] -->|codec.save| Json["Versioned JSON string"]
  Json -->|persister or SQL UPDATE| Storage["localStorage, IDB, or DB"]
  Storage -->|persister or SQL SELECT| Raw["Raw string"]
  Raw -->|codec.restore| Value["Validated state or position"]
  Value -->|initial / restore / attempt| Next["Actor, Position, or Step"]
```

When every stateful row is dataless or uses a non-transforming `f.schema`, pass the machine directly with no extra schema definition.

```ts
import * as f from "@local/fsm"
import * as persist from "@local/fsm/persist"

const door = f.machine("locked", { locked: { unlock: "open" }, open: { lock: "locked" } })
const codec = persist.snapshot(door)

const saved = codec.save(door.next.unlock().state)
if (saved._tag !== "ok") throw Error(saved._tag)
console.log(saved.value) // {"version":1,"state":{"_tag":"open"}}

const restored = codec.restore(saved.value)
if (restored._tag !== "ok") throw Error(restored._tag)
const app = f.actor(door, { initial: restored.value })
console.log(app.get()) // { _tag: "open" }
```

Defaults: `version: 1`, `maxBytes: 1_048_576` (1 MiB UTF-8 for the full envelope). Snapshot validators must be synchronous; returning a Promise produces `schemaError`.

| Call                                   | Failure `_tag` values                                                                  |
| -------------------------------------- | -------------------------------------------------------------------------------------- |
| `await persist.decode(schema, raw)`    | `invalid` (issues), `schemaError` (validator threw)                                    |
| `codec.save(state)`                    | `invalid`, `schemaError`, `tooLarge`, `encodeError`                                    |
| `codec.restore(text)`                  | `invalid`, `schemaError`, `tooLarge`, `invalidJSON`, `invalidSnapshot`, `wrongVersion` |
| `store.load` / `store.save` / `remove` | Codec failures above plus `missing` (on `load`) and `storageError` (storage threw)     |

- Rows declared with `f.state<T>()` or an entry-transforming `f.schema` (stored output differs from entry input) require an entry in `states: { [tag]: schema | { schema, encode } }`. You can also pass a standalone tagged union schema to `persist.snapshot(unionSchema, options?)`.
- For machines using [`f.history`](composition.md#nest-states-and-restore-history), `persist.snapshot(model)` validates and restores the non-enumerable `_history` record automatically.

## Persist to localStorage or IndexedDB

`persist.persister(storage, codec, options?)` wraps synchronous `{ getItem, setItem, removeItem? }` stores (`localStorage`, `sessionStorage`), and `persist.asyncPersister(storage, codec, options?)` wraps async stores (IndexedDB, React Native `AsyncStorage`, Redis).

### Sync storage (localStorage, sessionStorage)

```ts
import * as f from "@local/fsm"
import * as persist from "@local/fsm/persist"
import { z } from "zod"

const step = z.strictObject({ index: z.number().int().min(1), name: z.string() })
const done = z.strictObject({ name: z.string() })

const wizard = f.machine(
  { _tag: "step", index: 1, name: "" },
  {
    step: f.schema(step)({
      rename: f.stay(({ index }, { name }: { name: string }) => ({ index, name })),
      finish: f.to("done", ({ name }) => ({ name })),
    }),
    done: f.schema(done)({}),
  },
)

const codec = persist.snapshot(wizard)

function openWizard(key: string, storage: persist.SyncStorage = localStorage) {
  const store = persist.persister(storage, codec)
  const loaded = store.load(key)
  const app = f.actor(wizard, {
    initial: loaded._tag === "ok" ? loaded.value : undefined,
  })
  const detach = store.attach(app, key)
  return { app, detach }
}

// In a browser, call `openWizard("onboarding")` to use `localStorage`.
const entries = new Map<string, string>()
const memory: persist.SyncStorage = {
  getItem: (key) => entries.get(key) ?? null,
  setItem: (key, value) => void entries.set(key, value),
  removeItem: (key) => void entries.delete(key),
}

const first = openWizard("onboarding", memory)
first.app.at("step")!.rename({ name: "Ada" })
first.detach()

const second = openWizard("onboarding", memory)
console.log(second.app.get()) // { index: 1, name: "Ada", _tag: "step" }
second.detach()
```

### Persist in UI frameworks

Pass `persist: store.bind(key)` to `useMachine` in [`@local/fsm/react`, `vue`, `svelte`, or `solid`](frameworks.md) for either a flat `snapshot` or a `persist.tree` codec.

```tsx
import * as f from "@local/fsm"
import * as persist from "@local/fsm/persist"
import { useMachine } from "@local/fsm/react"
import { z } from "zod"

const step = z.strictObject({ name: z.string() })
const wizard = f.machine(
  { _tag: "step", name: "" },
  {
    step: f.schema(step)({
      rename: f.stay((_, { name }: { name: string }) => ({ name })),
      finish: f.to("done", ({ name }) => ({ name })),
    }),
    done: f.schema(step)({}),
  },
)

const store = persist.persister(localStorage, persist.snapshot(wizard))

export function Wizard({ id }: { id: string }) {
  const view = useMachine(wizard, { persist: store.bind(`wizard:${id}`) })
  return view.match({
    step: ({ state, send }) => (
      <>
        <input value={state.name} onChange={(e) => send.rename({ name: e.currentTarget.value })} />
        <button onClick={() => send.finish()}>Finish</button>
      </>
    ),
    done: ({ state }) => <output>Saved {state.name}</output>,
  })
}
```

- Sync `persister.bind(key)` hydrates synchronously when neither `initial` nor `restore` is supplied, attaches passively after mount, switches sessions when `key` changes in React, and detaches on unmount.
- `asyncPersister.bind(key)` attaches on mount and flushes queued writes on unmount. Load its initial value before mounting (via a loader, React `use()`, or `await store.load(key)`) and pass it as `initial` or `restore` so tasks do not start on default state.
- In SSR apps, pass server-rendered `initial` or `restore` (which takes precedence over `bind(key)`'s `load`), or mount inside a client-only boundary so `localStorage` does not diverge from server HTML.

### Async storage (IndexedDB, AsyncStorage)

`asyncPersister` runs at most one write at a time per attached actor, drops superseded intermediate states, and defaults `throttleMs` to `0`.

```ts
import * as f from "@local/fsm"
import * as persist from "@local/fsm/persist"
import { z } from "zod"

const notes = f.machine(
  { _tag: "editing", text: "" },
  {
    editing: f.schema(z.strictObject({ text: z.string() }))({
      type: f.stay((_, { text }: { text: string }) => ({ text })),
    }),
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
const app = f.actor(notes, { initial: loaded._tag === "ok" ? loaded.value : undefined })
const binding = store.attach(app, "draft-1")

app.at("editing")!.type({ text: "First" })
app.at("editing")!.type({ text: "Final" })
await binding.flush()
binding.stop()

const reloaded = await store.load("draft-1")
if (reloaded._tag !== "ok") throw Error(reloaded._tag)
console.log(reloaded.value) // { text: "Final", _tag: "editing" }
```

- `attach(app, key)` observes commits passively: it never starts or pins `f.task`, `f.after`, or `f.watch` work, automatically tracks child commits on `persist.tree` codecs, and detaches on `app.stop()`.
- Pass `{ onError }` to `persister` or `asyncPersister` to observe `storageError` (such as `QuotaExceededError` or Safari private-mode failures) and codec failures during `attach`.

## Persist to a database on the backend

For stateless HTTP handlers or queue consumers, skip `f.actor` and KV persisters: use `codec.restore` and `codec.save` directly with `machine.attempt` inside your repository's transaction or optimistic-lock check.

```ts
import { emit, type OutputOf } from "@local/fsm/output"
import * as f from "@local/fsm"
import * as persist from "@local/fsm/persist"
import { z } from "zod"

const draft = z.strictObject({ cents: z.number().int().nonnegative() })
const active = z.strictObject({ cents: z.number().int().positive() })

const order = f.machine(
  { _tag: "draft", cents: 0 },
  {
    draft: f.schema(draft)({
      add: f.stay(({ cents }, { cents: delta }: { cents: number }) => ({ cents: cents + delta })),
      submit: f.to("submitted", ({ cents }) =>
        cents <= 0 ? f.refuse("empty order") : emit({ cents }, { _tag: "charge", cents }),
      ),
    }),
    submitted: f.schema(active)({
      confirm: f.to("paid", ({ cents }) => ({ cents })),
      cancel: f.to("cancelled", ({ cents }) => ({ cents })),
    }),
    paid: f.schema(active)({}),
    cancelled: f.schema(active)({}),
  },
)

const codec = persist.snapshot(order)

const Event = z.discriminatedUnion("_tag", [
  z.strictObject({ _tag: z.literal("add"), cents: z.number().int().positive() }),
  z.strictObject({ _tag: z.literal("submit") }),
  z.strictObject({ _tag: z.literal("confirm") }),
  z.strictObject({ _tag: z.literal("cancel") }),
])

type OrderRow = { readonly snapshot: string; readonly revision: number }
type OrderRepo = {
  load(id: string): Promise<OrderRow | null>
  // In SQL: INSERT ... ON CONFLICT DO NOTHING (for revision 0) or
  // UPDATE orders SET state_tag = $1, snapshot = $2, revision = revision + 1
  // WHERE id = $3 AND revision = $4, plus writing `outputs` to an outbox table in the same tx.
  save(
    id: string,
    next: {
      tag: f.StateOf<typeof order>["_tag"]
      snapshot: string
      revision: number
      outputs: readonly OutputOf<typeof order>[]
    },
  ): Promise<boolean>
}

async function handleOrderEvent(repo: OrderRepo, id: string, rawEvent: unknown) {
  const row = await repo.load(id)
  let state: f.StateOf<typeof order> = order.initial
  if (row) {
    const restored = codec.restore(row.snapshot)
    if (restored._tag !== "ok") return { _tag: "corruptSnapshot" as const, error: restored }
    state = restored.value
  }

  const event = await persist.decode(Event, rawEvent)
  if (event._tag !== "ok") return { _tag: "badEvent" as const, error: event }

  const step = order.attempt(state, event.value)
  if (step._tag !== "accepted") return step

  const saved = codec.save(step.state)
  if (saved._tag !== "ok") return { _tag: "saveFailed" as const, error: saved }

  const committed = await repo.save(id, {
    tag: step.state._tag,
    snapshot: saved.value,
    revision: row?.revision ?? 0,
    outputs: step.outputs,
  })
  return committed ? { _tag: "ok" as const, state: step.state } : { _tag: "conflict" as const }
}

const rows = new Map<string, OrderRow>()
const outbox: OutputOf<typeof order>[] = []
const repo: OrderRepo = {
  async load(id) {
    return rows.get(id) ?? null
  },
  async save(id, { snapshot, revision, outputs }) {
    const current = rows.get(id)
    if ((current?.revision ?? 0) !== revision) return false
    rows.set(id, { snapshot, revision: revision + 1 })
    outbox.push(...outputs)
    return true
  },
}

await handleOrderEvent(repo, "ord-1", { _tag: "add", cents: 2500 })
await handleOrderEvent(repo, "ord-1", { _tag: "submit" })
const paid = await handleOrderEvent(repo, "ord-1", { _tag: "confirm" })
if (paid._tag !== "ok") throw Error(paid._tag)
console.log(paid.state, outbox) // { cents: 2500, _tag: "paid" } [ { _tag: "charge", cents: 2500 } ]
```

- Store `saved.value` in a `TEXT` column so exact UTF-8 bytes round-trip untouched, and store `step.state._tag` in an indexed sibling column for state queries. With `JSONB`, pass `JSON.stringify(row.snapshot)` to `codec.restore` and avoid relying on key order or exact byte formatting.
- Surface corrupt backend rows instead of falling back to `machine.initial`, so a missing migration cannot overwrite live records.
- For stateless backend workflows with `f.child` or `f.join`, restore a pure [`f.position(model, { restore })`](composition.md#step-a-child-tree-without-an-actor), advance it, and pass `step.position` directly to `treeCodec.save(...)` without starting an actor.
- For long-lived backend actors running `f.task` or timers, restore with `{ initial: restored.value, tasks }` (or `{ restore: restored.value }` for trees) and call `.start()`. Restoring re-runs active tasks (use idempotency keys on durable writes) and restarts relative `f.after` delays from scratch; store an absolute timestamp and use [`f.deadline`](timing.md#absolute-deadlines-and-debounce) when deadlines must survive restarts.

## Migrate versions and encode non-JSON values

Increment `version` and provide `migrate` schemas for older versions; each migration outputs input for the current schema, which `restore` validates again. Supply per-state `{ schema, encode }` (or top-level `encode` for standalone union schemas) for values JSON cannot round-trip (`Date`, `Map`, `Set`, `bigint`, `undefined`, `-0`, non-finite numbers, sparse arrays, or getters; see [`tests/persist.test.ts`](../tests/persist.test.ts)).

```ts
import * as f from "@local/fsm"
import * as persist from "@local/fsm/persist"
import { z } from "zod"

const reminder = f.machine("idle", {
  idle: { schedule: "scheduled" },
  scheduled: f.state<{ at: Date }>()({ clear: "idle" }),
})

const codec = persist.snapshot(reminder, {
  version: 2,
  states: {
    scheduled: {
      schema: z.strictObject({ at: z.iso.datetime().transform((iso) => new Date(iso)) }),
      encode: ({ at }) => ({ at: at.toISOString() }),
    },
  },
  migrate: {
    1: z
      .strictObject({ _tag: z.literal("scheduled"), atMs: z.number().int().nonnegative() })
      .transform(({ _tag, atMs }) => ({ _tag, at: new Date(atMs).toISOString() })),
  },
})

const v1 = JSON.stringify({ version: 1, state: { _tag: "scheduled", atMs: 1_700_000_000_000 } })
const restored = codec.restore(v1)
if (restored._tag !== "ok") throw Error(restored._tag)
if (restored.value._tag !== "scheduled") throw Error("expected scheduled")
console.log(restored.value.at instanceof Date) // true

const saved = codec.save(restored.value)
if (saved._tag !== "ok") throw Error(saved._tag)
console.log(saved.value) // {"version":2,"state":{"_tag":"scheduled","at":"2023-11-14T22:13:20.000Z"}}
```

TypeScript requires `encode` whenever a state schema's output type is not assignable to its input type (such as `Date` or `bigint` parsed from a string).

## Save a child tree and resume a partial join

Use `persist.tree(model, options?)` to snapshot a parent and its declared children in one envelope. When every parent and child row is dataless or uses non-transforming `f.schema`, `persist.tree(model)` needs no manual schemas; otherwise pass `states` overrides or explicit `state` schemas per node. Construction checks child and state names even on inactive rows. This example uses [`socket.ts`](../examples/socket.ts) and the `persist.tree` codec exported as `store` from [`socket-store.ts`](../examples/socket-store.ts) with Valibot (`pnpm add valibot`). Follow the [local import instructions](development.md#run-guide-examples-in-a-sibling-app) for a separate app.

```ts
import * as f from "@local/fsm"
import { socket } from "./socket.js"
import { store } from "./socket-store.js"

const app = f.actor(socket).start()
app.children.reader!.at("open")!.finish({ bytes: 3 })
const saved = store.save(app)
app.stop()
if (saved._tag !== "ok") throw Error(saved._tag)

const restored = store.restore(saved.value)
if (restored._tag !== "ok") throw Error(restored._tag)
const next = f.actor(socket, { restore: restored.value }).start()
next.children.writer!.at("open")!.finish({ bytes: 5 })
const state = next.get()
if (state._tag === "released") console.log(state.reader.bytes + state.writer.bytes) // 8
next.stop()
```

- `tree.save` accepts either a live actor (`ActorOf<M>`) or an immutable [`f.position`](composition.md#step-a-child-tree-without-an-actor) (`TreeOf<M>`). For a live actor, call `save(app)` before `app.stop()` (stopping discards active children, causing `save` to return `invalid`). Callbacks, pending promises, elapsed time, and queued events stay outside the envelope.
- `persister(storage, treeCodec)` and `asyncPersister(storage, treeCodec)` support both `attach(app, key)` and `useMachine(..., { persist: store.bind(key) })`, persisting parent and child commits passively without saving after `app.stop()`.
- Keyed child maps are serialized under type-prefixed JSON keys (`s:` for strings, `n:` for numbers, `b:` for bigints) so mixed keys like `1`, `"1"`, and `1n` do not collide; `migrate` schemas operate on those prefixed keys.
- `restore` and `initial` are mutually exclusive. Resupply services on restore: relative timers restart with full delay, absolute deadlines use saved timestamps, active tasks restart, and completed join members reuse saved results without re-running or re-emitting outputs ([`tests/tree-persist.test.ts`](../tests/tree-persist.test.ts)).
- Startup runs automatic transitions before starting children. A saved child survives a move between rows only when its group owns every row on the path.
- When a parent refuses a completion, the child node records `completion: "refused"` alongside `state` and `children`. Restore keeps the child closed without replaying the mapper or its outputs. The refusal reason stays out of the snapshot.
- If a parent mapper throws on child completion, `onError` receives the error, the child stays closed, and `save` returns `invalid` at that child path until the parent leaves the visit.
