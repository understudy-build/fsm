import * as f from "../src/index.js"
import { match } from "../src/workflow.js"

type Result = { kind: "invalid"; message: string } | { kind: "ok"; value: number }
const decide = (_: unknown, n: number): Result =>
  n > 0 ? { kind: "ok", value: n } : { kind: "invalid", message: "Positive only" }

// @ts-expect-error a decision must cover each result
match(decide, { ok: "done" })
// @ts-expect-error no such outcome
match(decide, { ok: "done", invalid: "idle", extra: "done" })
const machine = f.machine("editing", {
  editing: {
    submit: match(decide, {
      invalid: f.stay((_, result) => {
        // @ts-expect-error this arm only receives invalid results
        void result.value
        return undefined
      }),
      ok: f.to("done", (_, { value }) => value),
    }),
  },
  done: f.data<number>,
})
machine.next.submit(4)
// @ts-expect-error submit still takes a number
machine.next.submit("no")

f.machine("editing", {
  editing: {
    // @ts-expect-error a route has to name an existing destination
    submit: match(decide, { invalid: "editing", ok: "missing" }),
  },
})
f.machine("editing", {
  editing: {
    // @ts-expect-error a chosen route still has to produce the destination's data
    submit: match(decide, { invalid: "editing", ok: f.to("done", () => "wrong") }),
  },
  done: f.data<number>,
})
f.machine("editing", {
  // @ts-expect-error a chosen route has to start a call in the destination
  editing: {
    submit: match(decide, {
      invalid: f.stay(() => f.start("focus", undefined)),
      ok: "done",
    }),
  },
  done: {},
})

declare const result: Result
const label: number | string = match(result, {
  ok: ({ value }) => value,
  invalid: ({ message }) => message,
})
void label
// @ts-expect-error a value match must cover every case
match(result, { ok: () => 1 })
// @ts-expect-error a value match cannot add cases
match(result, { ok: () => 1, invalid: () => 2, extra: () => 3 })
declare const open: { kind: string }
// @ts-expect-error an open string cannot be matched exhaustively
match(open, { ok: () => true })
// @ts-expect-error a decision also requires a finite tag
match(() => open, { ok: "done" })
declare const pattern: { kind: `event-${string}` }
// @ts-expect-error patterns have no finite set of handlers
match(pattern, {})
// @ts-expect-error patterns have no finite set of routes
match(() => pattern, {})
