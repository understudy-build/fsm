import { expect, expectTypeOf, test } from "vitest"

import { group, history, join, nest } from "../src/compose.js"
import { callbacks } from "../src/follow.js"
import {
  after,
  actor,
  machine,
  refuse,
  on,
  data,
  stay,
  task,
  to,
  type StateOf,
} from "../src/index.js"
import { analyze, replay, virtualClock } from "../src/verify.js"
import { waitFor } from "../src/workflow.js"
import { at } from "./record.js"
import { record } from "./record.js"

test("Escape unwinds the nearest handler. A refusal consumes the event", () => {
  const cell = machine("editing", {
    editor: group(
      {
        picker: group({ empty: {}, highlighted: { escape: "editing" } }, { escape: "selected" }),
        editing: { pick: "empty", highlight: "highlighted", assist: "help" },
        help: { escape: stay(() => refuse("busy")) },
      },
      { escape: "closed", cancel: "closed" },
    ),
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
  const doc = data<{ id: number }>
  const editor = machine("closed", {
    closed: { view: "preview" },
    open: group(
      { writing: doc, preview: on(doc, { edit: "writing" }) },
      { archive: to("archived", ({ id }) => ({ id })) },
    ),
    archived: doc,
  })
  const id = (s: StateOf<typeof editor>) => (editor.groups.open.matches(s) ? s.data.id : undefined)
  const view = editor.next.view({ id: 8 })
  expect(id(at(view))).toBe(8)
  const archived = at(view.next.archive())
  expect(archived).toEqual({ state: "archived", data: { id: 8 } })
  expect(id(archived)).toBeUndefined()
})

type City = { city: string }
const city = data<City>
const forecast = machine("idle", {
  idle: { search: "loading" },
  open: group({
    loading: on(data<City>, {
      load: task({ input: "city", done: to("shown", ({ city }) => ({ city })), fail: "idle" }),
    }),
    shown: on(data<City>, { again: to("loading", ({ city }) => ({ city })) }),
  }),
})
const declared = machine<{
  state: { idle: void; loading: City; shown: City }
  event: { search: City; again: void }
}>()({
  initial: "idle",
  states: {
    idle: { search: to("loading", (_, place) => place) },
    open: group({
      loading: on(city, {
        load: task({ input: "city", done: to("shown", ({ city }) => ({ city })), fail: "idle" }),
      }),
      shown: on(city, { again: to("loading", ({ city }) => ({ city })) }),
    }),
  },
})

test("work and events inside a group read the data of their own state", async () => {
  const asked: string[] = []
  const load = async (city: string) => {
    asked.push(city)
  }
  const app = actor(forecast, { tasks: { load } })
  app.attempt("search", { city: "Lyon" })
  await waitFor(app, "shown")
  app.attempt("again")
  await waitFor(app, "shown")
  expect(app.get()).toEqual({ state: "shown", data: { city: "Lyon" } })
  app.stop()

  const other = actor(declared, { tasks: { load } })
  other.attempt("search", { city: "Nice" })
  await waitFor(other, "shown")
  expect(other.get()).toEqual({ state: "shown", data: { city: "Nice" } })
  other.stop()
  expect(asked).toEqual(["Lyon", "Lyon", "Nice"])
})

test("a shared deadline survives navigation and starts fresh on return", () => {
  const editor = machine("writing", {
    open: group(
      { writing: { preview: "preview" }, preview: { edit: "writing" } },
      { close: "closed", expire: after(100, "closed") },
    ),
    closed: { open: "writing" },
  })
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
  const draft = data<{ draft: string }>
  const editor = machine("closed", {
    closed: { edit: "writing" },
    open: group(
      {
        writing: on(draft, { edit: to("writing"), preview: "preview" }),
        preview: on(draft, {
          edit: stay((_, { draft }: { draft: string }) => {
            expectTypeOf(draft).toEqualTypeOf<string>()
            return { draft }
          }),
        }),
      },
      { close: "closed" },
    ),
  })
  const view = editor.next.edit({ draft: "A" }).next.preview({ draft: "A" })
  const edited = view.next.edit({ draft: "B" })
  expect(at(edited)).toEqual({ state: "preview", data: { draft: "B" } })
  expect(at(edited.next.close())).toEqual({ state: "closed" })
})

test("two groups in one machine keep their own events and membership", () => {
  const wizard = machine("name", {
    form: group({ name: { next: "email" }, email: { next: "sending" } }, { cancel: "closed" }),
    delivery: group(
      { sending: { fail: "failed" }, failed: { retry: "sending" } },
      { drop: "closed" },
    ),
    closed: {},
  })
  const { form, delivery } = wizard.groups
  expect(wizard.states).toEqual(["name", "email", "sending", "failed", "closed"])
  expect([form.names, delivery.names]).toEqual([
    ["name", "email"],
    ["sending", "failed"],
  ])
  expect(wizard.attempt("sending", "cancel")).toEqual({ status: "ignored" })
  expect(wizard.next.next().next.next().next.drop().state).toBe("closed")

  const app = actor(wizard)
  const step = () => {
    const { view } = app
    if (view.is(form)) {
      expectTypeOf(view.state).toEqualTypeOf<"name" | "email">()
      view.send.cancel satisfies () => unknown
      return "form"
    }
    if (view.is(delivery)) return view.match({ sending: () => "sending", failed: () => "failed" })
    expectTypeOf(view.state).toEqualTypeOf<"closed">()
    return view.state
  }
  expect(step()).toBe("form")
  app.attempt("next")
  app.attempt("next")
  expect(step()).toBe("sending")
  app.attempt("drop")
  expect(step()).toBe("closed")
  app.stop()
})

test("a repeated name throws instead of replacing a state", () => {
  const pages = group({ first: { next: "second" }, second: {} })
  // @ts-expect-error both groups declare a second state
  expect(() => machine("first", { pages, other: group({ second: {} }) })).toThrow(
    'Duplicate state name "second"',
  )
  // @ts-expect-error a row repeats a grouped state
  expect(() => machine("first", { second: {}, pages })).toThrow('Duplicate state name "second"')
  // @ts-expect-error a group repeats the name of its own state
  expect(() => machine("first", { first: pages })).toThrow('Duplicate state name "first"')
  expect(() =>
    machine("open", {
      // @ts-expect-error a flat group shares names with its siblings inside a nested group
      open: nest("first", { pages, first: {} })(),
    }),
  ).toThrow('Duplicate state name "open.first"')
})

test("shared work cannot be replaced by an event of the same name", () => {
  expect(() =>
    machine("one", {
      // @ts-expect-error the second state would silently drop the timer
      pages: group({ one: { next: "two" }, two: { late: "off" } }, { late: after(5, "off") }),
      off: {},
    }),
  ).toThrow("Conflicting activity late")
})

test("a flat group shares its events and work with a nested group inside it", () => {
  const clock = virtualClock()
  const editor = machine("writing", {
    open: group(
      {
        writing: { menu: "menu" },
        menu: nest("empty", { empty: { pick: "full" }, full: { back: "writing" }, closed: {} })({
          reset: "empty",
        }),
      },
      { close: "closed", idle: after(100, "closed") },
    ),
    closed: { resume: history("menu") },
  })
  const { open, menu } = editor.groups
  expect(open.names).toEqual(["writing", "menu.empty", "menu.full", "menu.closed"])
  // The group sits outside the menu, so its target is the outer state.
  expect(editor.step("menu.full", "close").state).toBe("closed")
  expect(editor.step("menu.full", "reset").state).toBe("menu.empty")

  const app = actor(editor, { clock })
  clock.advance(60)
  app.attempt("menu")
  app.attempt("pick")
  expect([app.view.is(open), app.view.is(menu), clock.pending]).toEqual([true, true, 1])
  clock.advance(40)
  expect(app.get()).toEqual({ state: "closed", history: { menu: { state: "menu.full" } } })
  app.attempt("resume")
  expect(app.get().state).toBe("menu.full")
  app.stop()
})

test("a flat group inside a nested group keeps one path segment per nested group", () => {
  const exam = machine("test", {
    test: nest("reading", {
      audio: group(
        { playing: { ended: "reading" }, reading: { listen: "playing" } },
        { skip: "review" },
      ),
      review: {},
    })({ submit: "sent" }),
    sent: {},
  })
  expect(exam.initial).toEqual({ state: "test.reading" })
  expect(exam.states).toEqual(["test.playing", "test.reading", "test.review", "sent"])
  expect(exam.groups["test.audio"].names).toEqual(["test.playing", "test.reading"])
  const playing = exam.next.listen()
  expectTypeOf(playing.next.skip().state).toEqualTypeOf<"test.review">()
  expect(playing.next.skip().next.submit().state).toBe("sent")
})

test("a contract table takes groups", () => {
  const form = machine<{
    state: { name: void; email: void; done: { id: number } }
    event: { next: void; cancel: void; send: { id: number } }
  }>()({
    initial: "name",
    states: {
      form: group(
        {
          name: { next: "email" },
          email: { send: to("done", (_, { id }: { id: number }) => ({ id })) },
        },
        { cancel: "name" },
      ),
      done: {},
    },
  })
  const email = form.next.next()
  expect(form.groups.form.matches(email)).toBe(true)
  expect(email.next.cancel().state).toBe("name")
  expect(at(email.next.send({ id: 4 }))).toEqual({ state: "done", data: { id: 4 } })
})

test("group, join and follow preserve __proto__ as an own property", () => {
  const raw = Object.fromEntries([["__proto__", { go: "done" }]]) as {
    readonly ["__proto__"]: { readonly go: "done" }
  }
  const odd = machine("__proto__", { odd: group(raw), done: {} })
  expect(odd.states).toEqual(["__proto__", "done"])
  expect(odd.next.go().state).toBe("done")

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
  const childRef = (app.children as Record<string, { attempt: (e: string) => unknown }>)[
    "__proto__"
  ]
  childRef!.attempt("finish")
  expect(app.get()).toEqual({ state: "done", data: { ["__proto__"]: undefined } })
  expect(seen).toHaveLength(1)
  expect(Object.hasOwn(seen[0]!, "__proto__")).toBe(true)
  expect(Object.getPrototypeOf(seen[0]!)).toBe(Object.prototype)
  app.stop()

  const taskFn = () => "ok"
  const forwarded = callbacks({ plans: [] }, () => ({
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
