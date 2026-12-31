# Pattern matching

`match` returns the selected handler’s value. TypeScript infers the union of the handlers’ return types. Omit `otherwise` to make a missing state or status a compile error. Add it to handle the remaining variants together. `f.task` and `f.run` enforce the same exhaustiveness on finite or tagged-union results via `match`.

```ts
import * as f from "@understudy-build/fsm"

async function checkStock(
  sku: string,
): Promise<{ type: "available"; count: number } | { type: "backorder"; days: number }> {
  return sku === "tea" ? { type: "available", count: 4 } : { type: "backorder", days: 3 }
}

const inventory = f.machine("idle", {
  idle: {
    check: f.to("checking", (_, sku: string) => (sku.trim() ? sku.trim() : f.refuse("empty sku"))),
  },
  checking: {
    lookup: f.run(checkStock, {
      by: "type",
      // Exhaustive over checkStock's variants; bare targets store their narrowed variant.
      match: { available: "inStock", backorder: "backorder" },
      fail: "failed",
    }),
  },
  inStock: { reset: "idle" },
  backorder: { reset: "idle" },
  failed: { reset: "idle" },
})

const app = f.actor(inventory)
const view = app.view
if (view.is("idle")) {
  const step = view.send.check("tea")

  // 1. Match the immediate send step by status ("accepted" | "refused" | "queued" | "stale").
  const immediate = step.match({
    accepted: ({ state }) => `entered ${state}`,
    refused: ({ reason }) => `refused: ${reason}`,
    otherwise: ({ status }) => status, // Narrowed to "queued" | "stale".
  })
  console.log(immediate) // entered checking

  // 2. Match the awaited task outcome by status.
  const reply = await step.tasks.lookup
  const outcome = reply.match({
    done: ({ value }) => (value.type === "available" ? `${value.count} left` : `${value.days}d`),
    refused: ({ reason }) => reason,
    otherwise: ({ status }) => status, // Narrowed to "failed" | "cancelled" | "stopped" | "stale".
  })
  console.log(outcome) // 4 left

  // settled is a record. Each named outcome has its own match method.
  const all = await step.settled
  console.log(all.lookup.match({ done: () => "found", otherwise: () => "unavailable" })) // found
}

// 3. Match the live view by state (omitting otherwise requires every state).
const label = app.view.match({
  idle: () => "Ready",
  checking: ({ data }) => `Checking ${data}`,
  inStock: ({ data }) => `In stock (${data.count})`,
  backorder: ({ data }) => `Ships in ${data.days} days`,
  failed: () => "Unavailable",
})
console.log(label) // In stock (4)

app.stop()
```

A state named `otherwise` shares the fallback handler with every omitted state. Check `rest.state` in the fallback to distinguish them.

| Matcher                                             | Discriminant               | Details                                                                                                                                               |
| --------------------------------------------------- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`f.select(view, target)`](../api.md#select-a-view) | `view.state`               | Returns the matching view or `undefined`. Accepts a state, prefix or group.                                                                           |
| `view.match(arms)`                                  | `view.state`               | Exhaustive over states of a live view ([narrow a live view](../api.md#narrow-a-live-view)).                                                           |
| `step.match(arms)`                                  | `step.status`              | Exhaustive over statuses reachable from that `view.send` call ([diagnose a missing update](../api.md#diagnose-a-missing-update)).                     |
| `result.match(arms)`                                | `result.status`            | Exhaustive over outcomes of `await step.tasks.<name>` or one entry in `await step.settled` ([handle interruptions](../work.md#handle-interruptions)). |
| `f.task` / `f.run` `match` (with optional `by`)     | String union or `by` field | Declaratively routes every task result variant to a state or mapper ([choose where the result goes](../work.md#choose-where-the-result-goes)).        |
| `f.match(value, { by, match })`                     | `by` field                 | Standalone exhaustive switch for emitted outputs or plain snapshots ([handle each kind of output](../workflows.md#handle-each-kind-of-output)).       |
