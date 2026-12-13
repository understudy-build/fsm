import { expect, expectTypeOf, test } from "vitest"
import { across, actor, group, machine, refuse, state, stay, to, type StateOf } from "../src/index.js"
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
  expectTypeOf(highlighted.next.escape().state._tag).toEqualTypeOf<"editing">()
  expect(highlighted.next.escape().next.escape().state).toEqual({ _tag: "closed" })
  expect(cell.next.pick().next.escape().state).toEqual({ _tag: "selected" })
  expect(cell.step("help", "escape")).toEqual({ _tag: "refused", reason: "busy" })
  expect(replay(cell, ["pick", "cancel"]).at(-1)?.step).toMatchObject({ state: { _tag: "closed" } })
  expect(analyze(cell).pathTo("closed")).toHaveLength(1)
  expect(cell.states).toEqual(["empty", "highlighted", "editing", "help", "closed", "selected"])
})

test("shared mappers and matches narrow to the member states with their fields", () => {
  const doc = state(({ id }: { id: number }) => ({ id }))
  const open = group(
    { writing: doc({}), preview: doc({}) },
    {
      archive: to("archived", (source) => {
        expectTypeOf(source._tag).toEqualTypeOf<"writing" | "preview">()
        return { id: source.id }
      }),
    },
  )
  const editor = machine("closed", {
    closed: { view: "preview" },
    ...open.states,
    archived: doc({}),
  })
  const id = (s: StateOf<typeof editor>) => (open.matches(s) ? s.id : undefined)
  const view = editor.next.view({ id: 8 })
  expect(id(view.state)).toBe(8)
  const archived = view.next.archive().state
  expect(archived).toEqual({ _tag: "archived", id: 8 })
  expect(id(archived)).toBeUndefined()
})

test("a shared deadline survives navigation and starts fresh on return", () => {
  const open = group(
    { writing: { preview: "preview" }, preview: { edit: "writing" } },
    { close: "closed" },
  )
  const editor = machine("writing", { ...open.states, closed: { open: "writing" } })
  const clock = virtualClock()
  const app = actor(editor, {
    clock,
    watch: across([{ from: open.tags, run: (_, { after }) => after(100, "close") }]),
  }).start()
  clock.advance(75)
  const close = app.at("writing")!.close
  app.send("preview")
  expect(close()).toEqual({ _tag: "stale" })
  clock.advance(25)
  expect(app.get()).toEqual({ _tag: "closed" })
  app.send("open")
  expect(clock.pending).toBe(1)
  app.at("writing")!.close()
  expect(clock.pending).toBe(0)
  app.stop()
})

test("grouped rows share a typed event", () => {
  const draft = state(({ draft }: { draft: string }) => ({ draft }))
  const open = group(
    {
      writing: draft({ edit: "writing", preview: "preview" }),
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
  expect(edited.state).toEqual({ _tag: "preview", draft: "B" })
  expect(edited.next.close().state).toEqual({ _tag: "closed" })
})
