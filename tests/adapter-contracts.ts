import { drafts } from "../examples/auto-save.js"
import { paymentMachine } from "../examples/payment.js"
import { search } from "../examples/search.js"
import { actor, child, machine, type ChildOf, type TasksOf } from "../src/index.js"
import * as react from "../src/react.js"
import * as vue from "../src/vue.js"
import * as svelte from "../src/svelte.js"
import * as solid from "../src/solid.js"

const light = machine("off", { off: { toggle: "on" }, on: { toggle: "off" } })
const work: TasksOf<typeof drafts> = { saving: async () => {} }
const session = actor(drafts, { work })
export const draftSlot = child(drafts, { work })

export function useEditors(draft: ChildOf<typeof drafts>) {
  const local = react.useMachine(drafts, {
    work: {
      async saving({ current }, { signal }) {
        current.toUpperCase()
        signal.throwIfAborted()
        // @ts-expect-error a draft is text
        current.toFixed()
      },
    },
  })
  const editors: (typeof local)[] = [
    vue.useMachine(drafts, { work }).value,
    svelte.useMachine(drafts, { work }).current,
    solid.useMachine(drafts, { work })(),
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
  local.actions["saving.done"]()
  // @ts-expect-error no deadline actions on a shared actor either
  vue.useActor(session).value.actions["editing.after"]()
  // @ts-expect-error a task needs its service
  react.useMachine(drafts)
  // @ts-expect-error the supplied work must cover saving
  solid.useMachine(drafts, { work: {} })
  // @ts-expect-error a machine that emits requires onOutput even without tasks
  svelte.useMachine(search)
  vue.useMachine(paymentMachine, {
    work: {
      paying: async () => "paid" as const,
      confirming: async () => ({ _tag: "paid" }) as const,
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
    watch: [
      {
        from: ["off"],
        run(state) {
          const tag: "off" = state._tag
          void tag
        },
      },
    ],
    each: {
      keys: () => [1],
      run(room) {
        room.toFixed()
      },
    },
  })
}

const door = machine("open", { open: { close: "closed" }, closed: { open: "open" } })
export function useDocument() {
  const draft = child(drafts, { as: "draft", work })
  const app = react.useMachine(door, { watch: [{ from: ["open"], run: draft }] })
  const { children } = app
  children.draft?.actions.edit({ draft: "hello" })
  children.draft?.actions.retry?.()
  if (children.draft?.state._tag === "saving") children.draft.state.current.toLowerCase()
  // @ts-expect-error a child may be inactive
  children.draft.actions.edit({ draft: "hi" })
  // @ts-expect-error named children are checked
  void children.other
  // @ts-expect-error task outcomes stay private
  children.draft?.actions["saving.done"]()
  // @ts-expect-error child's inputs stay typed
  children.draft?.actions.edit({ draft: 123 })
  // @ts-expect-error option names stay checked
  react.useMachine(door, { watcher: [] })
  const options = { work: { open: draft } }
  vue.useMachine(door, options).value.children.draft?.actions.edit({ draft: "text" })
  solid.useMachine(door, options)().children.draft?.actions.edit({ draft: "text" })
  svelte.useMachine(door, options).current.children.draft?.actions.edit({ draft: "text" })
  const keyed = react.useMachine(door, { each: { keys: () => ["a", "b"], run: draft } })
  keyed.children.draft?.get("a")?.actions.edit({ draft: "hi" })
  // @ts-expect-error string keys only
  keyed.children.draft?.get(1)

  // @ts-expect-error a child cannot be installed on a misspelled row
  react.useMachine(door, { work: { open: draftSlot, missing: draftSlot } })
  // @ts-expect-error a watch must name real parent states
  react.useMachine(door, { watch: [{ from: ["missing"], run: draftSlot }] })
  // @ts-expect-error completion cannot forge a parent event
  react.useMachine(door, { work: { open: child(light, { as: "switch", done: { on: "missing" } }) } })
  // @ts-expect-error named children must still supply required work
  react.useMachine(door, { work: { open: child(drafts, { as: "draft" }) } })
  const recovery = child(drafts, { as: "save", initial: { _tag: "editing", draft: "hi" }, work })
  react.useMachine(door, { work: { open: recovery } }).children.save?.actions.edit({ draft: "next" })
  // @ts-expect-error a static starting state cannot widen the child's state union
  child(drafts, { as: "save", initial: { _tag: "misspelled" }, work })
  // @ts-expect-error a static starting state needs its fields
  child(drafts, { as: "save", initial: { _tag: "editing" }, work })
  // @ts-expect-error the starting state must use the declared field types
  child(drafts, { as: "save", initial: { _tag: "editing", draft: 12 }, work })
  return app
}
