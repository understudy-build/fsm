# Schemas and persistence

Use `f.schema` to parse data entering a state. Use `@local/fsm/persist` to validate stored snapshots before restoring an actor. A snapshot contains the fields **after** any entry transforms.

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

Include `_tag` and all stored fields in the snapshot schema, then pass the restored value as `initial`.

```ts
import * as f from "@local/fsm"
import * as persist from "@local/fsm/persist"
import { z } from "zod"

const door = f.machine("locked", { locked: { unlock: "open" }, open: { lock: "locked" } })
const store = persist.snapshot(z.object({ _tag: z.enum(["locked", "open"]) }))

const saved = await store.save(door.next.unlock().state)
if (saved._tag !== "ok") throw Error(saved._tag)

const restored = await store.restore(saved.value)
if (restored._tag !== "ok") throw Error(restored._tag)
const app = f.actor(door, { initial: restored.value })
console.log(app.get()) // { _tag: "open" }
```

Defaults: `version: 1`, `maxBytes: 1_048_576` (1 MiB UTF-8 for the full envelope). Pass `migrate` schemas for older versions; each migration must output input for the current schema.

| Call                                | Failure `_tag` values                                                                  |
| ----------------------------------- | -------------------------------------------------------------------------------------- |
| `await persist.decode(schema, raw)` | `invalid` (issues), `schemaError` (validator threw)                                    |
| `await store.save(state)`           | `invalid`, `schemaError`, `tooLarge`, `encodeError`                                    |
| `await store.restore(text)`         | `invalid`, `schemaError`, `tooLarge`, `invalidJSON`, `invalidSnapshot`, `wrongVersion` |

- Supply `encode` for values JSON cannot round-trip (`Date`, `Map`, `Set`, `undefined`, `-0`, non-finite numbers, sparse arrays, getters; see [`tests/persist.test.ts`](../tests/persist.test.ts)).
- Starting a restored actor can repeat an in-flight write; use idempotency keys on durable mutations.
- For machines using [`f.history`](composition.md#nest-states-and-restore-history), recorded history lives on a non-enumerable `_history` property that `save` serializes automatically; validate the optional `_history` record in the snapshot schema.

## Save a child tree and resume a partial join

Use `persist.tree(model, { state, children })` with one schema per node. Construction checks child names even on inactive rows. This example uses [`socket.ts`](../examples/socket.ts) and [`socket-store.ts`](../examples/socket-store.ts) with Valibot (`pnpm add valibot`). Follow the [local import instructions](development.md#run-guide-examples-in-a-sibling-app) for a separate app.

```ts
import * as f from "@local/fsm"
import { socket } from "./socket.js"
import { store } from "./socket-store.js"

const app = f.actor(socket).start()
app.children.reader!.at("open")!.finish({ bytes: 3 })
const saved = await store.save(app)
app.stop()
if (saved._tag !== "ok") throw Error(saved._tag)

const restored = await store.restore(saved.value)
if (restored._tag !== "ok") throw Error(restored._tag)
const next = f.actor(socket, { restore: restored.value }).start()
next.children.writer!.at("open")!.finish({ bytes: 5 })
const state = next.get()
if (state._tag === "released") console.log(state.reader.bytes + state.writer.bytes) // 8
next.stop()
```

- `tree.save` captures active single, conditional, and keyed children plus completed join members synchronously before awaiting validation. Callbacks, pending promises, elapsed time, and queued events stay outside the envelope.
- Keyed child maps are serialized under type-prefixed JSON keys (`s:` for strings, `n:` for numbers, `b:` for bigints) so mixed keys like `1`, `"1"`, and `1n` do not collide; `migrate` schemas operate on those prefixed keys.
- `restore` and `initial` are mutually exclusive. Resupply services on restore: relative timers restart with full delay, absolute deadlines use saved timestamps, active tasks restart, and completed join members reuse saved results without re-running or re-emitting outputs ([`tests/tree-persist.test.ts`](../tests/tree-persist.test.ts)).
- Startup runs automatic transitions before starting children. A saved child survives a move between rows only when its group owns every row on the path.
- When a parent refuses a completion, the child node records `completion: "refused"` alongside `state` and `children`. Restore keeps the child closed without replaying the mapper or its outputs. The refusal reason stays out of the snapshot.
- If a parent mapper throws on child completion, `onError` receives the error, the child stays closed, and `save` returns `invalid` at that child path until the parent leaves the visit.
