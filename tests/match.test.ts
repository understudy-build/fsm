import { expect, it } from "vitest"

import { call } from "../src/activities.js"
import { nest } from "../src/compose.js"
import * as f from "../src/index.js"
import { match } from "../src/workflow.js"

type Form = { text: string }
function validate({ text }: Form) {
  return text.trim()
    ? ({ kind: "valid", value: text.trim() } as const)
    : ({ kind: "invalid", message: "Required" } as const)
}

it("reads the draft once, including for the last branch, and keeps both destinations visible", () => {
  let checks = 0
  const dialog = f.machine(
    { state: "editing", data: { text: "" } },
    {
      editing: f.on(f.data<Form>, {
        change: f.stay((_, text: string) => ({ text })),
        submit: match(
          (form: Form) => {
            checks++
            return validate(form)
          },
          {
            valid: f.to("saving", (_, result) => result.value),
            invalid: f.stay((form, result) => f.start({ report: result.message }, form)),
          },
        ),
        report: call((message: string) => message.length),
      }),
      saving: f.data<string>,
    },
  )
  const invalid = dialog.next.submit()
  expect(checks).toBe(1)
  expect(invalid.starts).toEqual([{ name: "report", input: "Required" }])
  expect(dialog.next.change(" Good ").next.submit()).toMatchObject({
    state: "saving",
    data: "Good",
  })
  expect(checks).toBe(2)
  expect(dialog.edges.filter((edge) => edge.event === "submit").map((edge) => edge.to)).toEqual([
    "saving",
    "editing",
  ])
})

it("decides again for each step, even from the same data", () => {
  const answers = ["low", "high", "low"] as const
  let turn = 0
  const dice = f.machine("ready", {
    ready: {
      roll: match(() => ({ kind: answers[turn++]! }), { high: "won", low: "lost" }),
    },
    won: {},
    lost: {},
  })
  const { roll } = dice.next
  expect([roll().state, roll().state, roll().state]).toEqual(["lost", "won", "lost"])
})

it("resolves local names and preserves the payload of a nested decision", () => {
  const page = f.machine("dialog", {
    dialog: nest("editing", {
      editing: {
        submit: match((_, text: string) => validate({ text }), {
          invalid: "cancelled",
          valid: f.to("saved", (_, { value }) => value),
        }),
      },
      saved: f.data<string>,
      cancelled: {},
    })(),
  })
  expect(page.next.submit("  hi ")).toMatchObject({ state: "dialog.saved", data: "hi" })
  expect(page.next.submit("  ").state).toBe("dialog.cancelled")
})

it("decides once on a private task reply", () => {
  let checks = 0
  const page = f.machine("loading", {
    loading: {
      fetch: f.task(f.data<string>, {
        done: match(
          (_, text: string) => {
            checks++
            return validate({ text })
          },
          {
            invalid: "failed",
            valid: f.to("saved", (_, { value }) => value),
          },
        ),
        fail: "failed",
      }),
    },
    failed: {},
    saved: f.data<string>,
  })
  expect(page.step("loading", { type: "fetch.done", data: " hello " })).toMatchObject({
    state: "saved",
    data: "hello",
  })
  expect(checks).toBe(1)
})

it("matches a tagged value immediately, without a machine", () => {
  function describe(result: ReturnType<typeof validate>) {
    return match(result, {
      valid: ({ value }) => value.length,
      invalid: ({ message }) => message,
    })
  }
  expect(describe(validate({ text: " Nice " }))).toBe(4)
  expect(describe(validate({ text: "" }))).toBe("Required")
})

it("allows by and match as ordinary names of decision cases", () => {
  const decide = (_: unknown, accept: boolean) =>
    accept ? ({ kind: "by" } as const) : ({ kind: "match" } as const)
  const model = f.machine("waiting", {
    waiting: { reply: match(decide, { by: "ready", match: f.stay(() => undefined) }) },
    ready: {},
  })
  expect(model.next.reply(true).state).toBe("ready")
  expect(model.next.reply(false).state).toBe("waiting")
})

it("handles a callable tagged value without treating it as a decision", () => {
  const value = Object.assign(() => 42, { kind: "answer" as const })
  expect(match(value, { answer: (get) => get() })).toBe(42)
})
