import { at } from "./record.js"
import { record } from "./record.js"
import { expect, expectTypeOf, test } from "vitest"
import {
  after,
  actor,
  group,
  join,
  machine,
  refuse,
  state,
  stay,
  to,
  type StateOf,
} from "../src/index.js"
import { callbacks } from "../src/follow.js"
import { analyze, replay, virtualClock } from "../src/verify.js"

test("Escape unwinds the nearest handler. A refusal consumes the event", () => {
  const picker = group({ empty: {}, highlighted: { escape: "editing" } }, { escape: "selected" })
  const editor = group(
    {
      ...picker.states,
      editing: { pick: "empty", highlight: "highlighted" },
      help: { escape: stay(() => refuse("busy")) },
    },
    { escape: "closed", cancel: "closed" },
  )
  const cell = machine("editing", {
    ...editor.states,
    closed: {},
    selected: { edit: "editing" },
  })
  const highlighted = cell.next.highlight()
  expectTypeOf(highlighted.next.escape().state).toEqualTypeOf<"editing">()
  expect(at(highlighted.next.escape().next.escape())).toEqual({ state: "closed" })
  expect(at(cell.next.pick().next.escape())).toEqual({ state: "selected" })
  expect(cell.step("help", "escape")).toEqual({ status: "refused", reason: "busy" })
  expect(replay(cell, ["pick", "cancel"]).at(-1)?.step).toMatchObject({ state: "closed" })
  expect(analyze(cell).pathTo("closed")).toHaveLength(1)
  expect(cell.states).toEqual(["empty", "highlighted", "editing", "help", "closed", "selected"])
})

test("shared mappers and matches narrow to the member states with their fields", () => {
  const doc = state<{ id: number }>()
  const open = group(
    { writing: doc({}), preview: doc({}) },
    {
      archive: to("archived", ({ id }) => ({ id })),
    },
  )
  const editor = machine("closed", {
    closed: { view: "preview" },
    ...open.states,
    archived: doc({}),
  })
  const id = (s: StateOf<typeof editor>) => (open.matches(s) ? s.data.id : undefined)
  const view = editor.next.view({ id: 8 })
  expect(id(at(view))).toBe(8)
  const archived = at(view.next.archive())
  expect(archived).toEqual({ state: "archived", data: { id: 8 } })
  expect(id(archived)).toBeUndefined()
})

test("a shared deadline survives navigation and starts fresh on return", () => {
  const open = group(
    { writing: { preview: "preview" }, preview: { edit: "writing" } },
    { close: "closed", expire: after(100, "closed") },
  )
  const editor = machine("writing", { ...open.states, closed: { open: "writing" } })
  const clock = virtualClock()
  const app = actor(editor, { clock })
  clock.advance(75)
  const close = app.view.send.close!
  app.attempt("preview")
  expect(close()).toEqual({ status: "stale" })
  clock.advance(25)
  expect(app.get()).toEqual({ state: "closed" })
  app.attempt("open")
  expect(clock.pending).toBe(1)
  app.view.send.close!()
  expect(clock.pending).toBe(0)
  app.stop()
})

test("grouped rows share a typed event", () => {
  const draft = state<{ draft: string }>()
  const open = group(
    {
      writing: draft({ edit: to("writing"), preview: "preview" }),
      preview: draft({
        edit: stay((_, { draft }: { draft: string }) => {
          expectTypeOf(draft).toEqualTypeOf<string>()
          return { draft }
        }),
      }),
    },
    { close: "closed" },
  )
  const editor = machine("closed", { closed: { edit: "writing" }, ...open.states })
  const view = editor.next.edit({ draft: "A" }).next.preview({ draft: "A" })
  const edited = view.next.edit({ draft: "B" })
  expect(at(edited)).toEqual({ state: "preview", data: { draft: "B" } })
  expect(at(edited.next.close())).toEqual({ state: "closed" })
})

test("group, join and follow preserve __proto__ as an own property", () => {
  const raw = Object.fromEntries([["__proto__", { go: "done" }]])
  const g = group(raw as Record<string, { go: "done" }>)
  expect(Object.hasOwn(g.states, "__proto__")).toBe(true)

  const sub = machine("open", { open: { finish: "done" }, done: {} })
  const members = Object.fromEntries([["__proto__", [sub, "done"] as const]]) as {
    readonly ["__proto__"]: readonly [typeof sub, "done"]
  }
  const joined = machine("wait", {
    wait: { all: join(members, "done") },
    done: {},
  })
  const seen: Record<string, unknown>[] = []
  const app = actor(
    record(joined, ({ event }) => {
      if (event.type === "all.done") seen.push(event.data as Record<string, unknown>)
    }),
    {},
  )
  const childRef = (app.children as Record<string, { attempt: (e: string) => unknown }>)["__proto__"]
  childRef!.attempt("finish")
  expect(app.get()).toEqual({ state: "done" })
  expect(seen).toHaveLength(1)
  expect(Object.hasOwn(seen[0]!, "__proto__")).toBe(true)
  expect(Object.getPrototypeOf(seen[0]!)).toBe(Object.prototype)
  app.stop()

  const taskFn = () => "ok"
  const forwarded = callbacks(() => ({
    tasks: Object.fromEntries([["__proto__", taskFn]]),
    children: Object.fromEntries([["__proto__", {}]]),
  }))
  expect(Object.hasOwn(forwarded.tasks!, "__proto__")).toBe(true)
  expect(Object.hasOwn(forwarded.children!, "__proto__")).toBe(true)

  // Optional group rows are rejected so negative narrowing stays sound.
  const partialRows: { a: {}; b?: {} } = { a: {} }
  // @ts-expect-error optional row keys cannot form a sound group membership check
  group(partialRows)
})
