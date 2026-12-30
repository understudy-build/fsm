// @vitest-environment happy-dom
import { resolve } from "node:path"

import { fireEvent, screen, within } from "@testing-library/dom"
import * as fc from "fast-check"
import { build } from "vite"
import { expect, it } from "vitest"

import { application } from "../../src/compiler/graph.js"
import { lower } from "../../src/compiler/lower.js"
import { limit, runs } from "./budget.js"
import type { open } from "./notebook.js"

async function compile(optimize: boolean) {
  const entry = resolve(import.meta.dirname, "notebook.tsx")
  const project = application(process.cwd())
  try {
    project.entry(entry)
    expect(project.screens.get(entry)?.issues).toEqual([])
    const built = await build({
      configFile: false,
      logLevel: "silent",
      resolve: { tsconfigPaths: import.meta.env.MODE !== "dist" },
      define: { "process.env.NODE_ENV": '"production"' },
      plugins: [
        {
          name: "test-notebook",
          enforce: "pre",
          transform(code, file) {
            if (file !== entry) return
            const result = lower(code, { ...project.plan(file)!, optimize })
            for (const helper of ["aggregate", "edit", "lookup"])
              expect(result.includes(helper + " as ")).toBe(optimize)
            return result
          },
        },
      ],
      build: { write: false, lib: { entry, name: "notebook", formats: ["iife"] } },
    })
    if (!Array.isArray(built) || !built[0]) throw Error("Missing browser bundle")
    // Only the locally compiled test fixture executes here.
    // eslint-disable-next-line typescript/no-implied-eval
    return new Function(built[0].output[0].code + "\nreturn notebook.open")() as typeof open
  } finally {
    project.close()
  }
}

const action = fc.oneof(
  {
    weight: 3,
    arbitrary: fc.constantFrom("A", "B", "C", "ends", "reverse", "save", "save", "fail", "done"),
  },
  fc.record({ title: fc.string({ unit: fc.constantFrom("a", "b", "c"), maxLength: 10 }) }),
)
type Action = typeof action extends fc.Arbitrary<infer A> ? A : never
type Request = PromiseWithResolvers<void> & { signal: AbortSignal; title: string }

const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name })

// A plain array models the user's selection. A save captures the title at
// click time. Neither expected value is derived from the actor or renderer.
async function replay(mount: typeof open, visits: Action[][]) {
  for (const actions of visits) {
    const requests: Request[] = []
    const close = mount((title, { signal }) => {
      const job = Promise.withResolvers<void>()
      requests.push({ ...job, title, signal })
      return job.promise
    })
    let pending: Request | undefined
    try {
      const rows = screen.getAllByRole("listitem")
      const field = screen.getByRole<HTMLInputElement>("textbox", { name: "Title" })
      const status = screen.getByRole("status")
      const controls = ["A", "B", "C"].map((id, i) => {
        const row = rows[i]!
        return { id, row, toggle: within(row).getByRole("button", { name: id }) }
      })
      const reverse = button("Reverse")
      const ends = button("Toggle ends")
      field.focus()
      field.setSelectionRange(1, 3, "backward")
      let selection = [1, 3, "backward"]
      let title = "Notes"
      let marked: string[] = []
      let order = controls
      let label = "Save"
      const writes: string[] = []

      function save() {
        if (!pending) return button(label)
        return button(title === writes.at(-1) ? "Saving " + title : "Unsaved changes")
      }

      function check() {
        const visible = screen.getAllByRole("listitem")
        expect(visible).toHaveLength(3)
        order.forEach(({ id, row, toggle }, i) => {
          expect(visible[i] === row, "Position of " + id).toBe(true)
          expect(row.contains(toggle)).toBe(true)
          expect(toggle.textContent).toBe(id)
          expect(toggle.getAttribute("aria-pressed")).toBe(String(marked.includes(id)))
        })
        expect(status.isConnected).toBe(true)
        expect(status.textContent).toBe(marked.length + " selected")
        expect(document.activeElement === field).toBe(true)
        expect(field.value).toBe(title)
        expect([field.selectionStart, field.selectionEnd, field.selectionDirection]).toEqual(
          selection,
        )
        expect(save().disabled).toBe(!!pending)
        expect(requests.map((job) => job.title)).toEqual(writes)
        if (pending) expect(pending.signal.aborted).toBe(false)
      }

      check()
      for (const step of actions) {
        if (typeof step === "object") {
          field.value = step.title
          const end = step.title.length
          field.setSelectionRange(0, end, "backward")
          fireEvent.input(field)
          if (step.title) title = step.title
          selection = end ? [0, end, "backward"] : [title.length, title.length, "none"]
        } else if (step === "reverse") {
          reverse.click()
          order = order.toReversed()
        } else if (step === "save") {
          save().click()
          if (!pending) {
            writes.push(title)
            pending = requests.at(-1)!
          }
        } else if (step === "done" || step === "fail") {
          if (!pending) continue
          if (step === "done") pending.resolve()
          else pending.reject(Error("Offline"))
          pending = undefined
          label = step === "done" ? "Save again" : "Retry"
          await screen.findByRole("button", { name: label })
        } else {
          const ids = step === "ends" ? ["A", "C"] : [step]
          if (step === "ends") ends.click()
          else button(step).click()
          for (const id of ids)
            marked = marked.includes(id) ? marked.filter((value) => value !== id) : [...marked, id]
        }
        check()
      }
    } finally {
      close()
    }
    expect(screen.queryByRole("main")).toBeNull()
    if (pending) {
      expect(pending.signal.aborted).toBe(true)
      pending.resolve()
    }
  }
}

// Each sequence reopens the same bundle. Keep a pending save across the first
// teardown so a late reply cannot be mistaken for a write from the new editor.
const example: Action[][] = [
  [
    "A",
    "ends",
    { title: "Budget" },
    "save",
    "reverse",
    { title: "" },
    "fail",
    { title: "Notes" },
    "save",
    "done",
    "save",
  ],
  ["reverse", "B", "save", { title: "Change" }, "save", "fail", "save", "done"],
]

it(
  "preserves notebook behavior across optimized and conservative production builds",
  async () => {
    const conservative = await compile(false)
    const optimized = await compile(true)
    const visit = fc.array(action, { maxLength: 24 })
    // The nightly shards run the same suite independently. Let fast-check
    // pick and report a fresh seed in each shard.
    const options = process.env.FSM_SCALE ? {} : { seed: 457 }
    await fc.assert(
      fc.property(fc.array(visit, { minLength: 1, maxLength: 3 }), async (visits) => {
        await replay(conservative, visits)
        await replay(optimized, visits)
      }),
      { ...runs(32), ...options, examples: [[example]] },
    )
  },
  limit,
)
