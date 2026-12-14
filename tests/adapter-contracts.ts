import { editor } from "../examples/editor.js"
import { drafts } from "../examples/auto-save.js"
import { paymentMachine } from "../examples/payment.js"
import { search } from "../examples/search.js"
import { across, keyed, on, actor, slot, machine, type ChildOf, type TasksOf } from "../src/index.js"
import * as react from "../src/react.js"
import * as vue from "../src/vue.js"
import * as svelte from "../src/svelte.js"
import * as solid from "../src/solid.js"

const light = machine("off", { off: { toggle: "on" }, on: { toggle: "off" } })
const tasks: TasksOf<typeof drafts> = { save: async () => {} }
const session = actor(drafts, { tasks })
export const draftSlot = slot(drafts, { tasks })

export function useEditors(draft: ChildOf<typeof drafts>) {
  const local = react.useMachine(drafts, {
    tasks: {
      async save({ current }, { signal }) {
        current.toUpperCase()
        signal.throwIfAborted()
        // @ts-expect-error a draft is text
        current.toFixed()
      },
    },
  })
  const editors: (typeof local)[] = [
    vue.useMachine(drafts, { tasks }).value,
    svelte.useMachine(drafts, { tasks }).current,
    solid.useMachine(drafts, { tasks })(),
    react.useActor(draft),
    vue.useActor(draft).value,
    svelte.useActor(draft).current,
    solid.useActor(draft)(),
    react.useActor(session),
    vue.useActor(session).value,
    svelte.useActor(session).current,
    solid.useActor(session)(),
  ]
  local.actions.edit({ draft: "" })
  local.actions.retry?.()
  // @ts-expect-error only the failed state offers retry
  local.actions.retry()
  // @ts-expect-error an edit requires the draft
  local.actions.edit()
  // @ts-expect-error only the worker can finish a save
  local.actions["save.done"]()
  // @ts-expect-error no deadline actions on a shared actor either
  vue.useActor(session).value.actions["debounce.after"]()
  // @ts-expect-error a task needs its service
  react.useMachine(drafts)
  // @ts-expect-error the supplied work must cover saving
  solid.useMachine(drafts, { tasks: {} })
  // @ts-expect-error a machine that emits requires onOutput even without tasks
  svelte.useMachine(search)
  vue.useMachine(paymentMachine, {
    tasks: {
      pay: async () => "paid" as const,
      confirm: async () => ({ _tag: "paid" }) as const,
    },
    // @ts-expect-error payment also emits failures
    onOutput: { redirect() {} },
  })
  return editors
}

export function useLight() {
  react.useMachine(light).actions.toggle()
  vue.useMachine(light).value.actions.toggle()
  svelte.useMachine(light).current.actions.toggle()
  solid.useMachine(light)().actions.toggle()
  return react.useMachine(light, {
    watch: across([
      {
        from: ["off"],
        run(state) {
          const tag: "off" = state._tag
          void tag
        },
      },
    ]),
    each: keyed({
      keys: () => [1],
      run(room) {
        room.toFixed()
      },
    }),
  })
}

const door = machine("open", { open: { close: "closed" }, closed: { open: "open" } })
export function useDocument() {
  const draft = slot(drafts, { as: "draft", tasks })
  const app = react.useMachine(editor, { children: { draft: { tasks } } })
  const { children } = app
  children.draft?.actions.edit({ draft: "hello" })
  children.draft?.actions.retry?.()
  if (children.draft?.state._tag === "saving") children.draft.state.current.toLowerCase()
  // @ts-expect-error a child may be inactive
  children.draft.actions.edit({ draft: "hi" })
  // @ts-expect-error named children are checked
  void children.other
  // @ts-expect-error task outcomes stay private
  children.draft?.actions["save.done"]()
  // @ts-expect-error child's inputs stay typed
  children.draft?.actions.edit({ draft: 123 })
  // @ts-expect-error option names stay checked
  react.useMachine(door, { watcher: [] })
  const options = { work: on({ open: draft }) }
  vue.useMachine(door, options).value.children.draft?.actions.edit({ draft: "text" })
  solid.useMachine(door, options)().children.draft?.actions.edit({ draft: "text" })
  svelte.useMachine(door, options).current.children.draft?.actions.edit({ draft: "text" })
  const games = react.useMachine(door, { each: keyed({ keys: () => ["a", "b"], run: draft }) })
  games.children.draft?.get("a")?.actions.edit({ draft: "hi" })
  // @ts-expect-error string keys only
  games.children.draft?.get(1)

  // @ts-expect-error a child cannot be installed on a misspelled row
  react.useMachine(door, { work: on({ open: draftSlot, missing: draftSlot }) })
  // @ts-expect-error a watch must name real parent states
  react.useMachine(door, { watch: across([{ from: ["missing"], run: draftSlot }]) })
  react.useMachine(door, {
    // @ts-expect-error completion cannot forge a parent event
    work: on({ open: slot(light, { as: "switch", done: { on: "missing" } }) }),
  })
  // @ts-expect-error named children must still supply required work
  react.useMachine(door, { work: on({ open: slot(drafts, { as: "draft" }) }) })
  const recovery = slot(drafts, { as: "save", initial: { _tag: "editing", draft: "hi" }, tasks })
  react
    .useMachine(door, { work: on({ open: recovery }) })
    .children.save?.actions.edit({ draft: "next" })
  // @ts-expect-error a static starting state cannot widen the child's state union
  slot(drafts, { as: "save", initial: { _tag: "misspelled" }, tasks })
  // @ts-expect-error a static starting state needs its fields
  slot(drafts, { as: "save", initial: { _tag: "editing" }, tasks })
  // @ts-expect-error the starting state must use the declared field types
  slot(drafts, { as: "save", initial: { _tag: "editing", draft: 12 }, tasks })
  return app
}
