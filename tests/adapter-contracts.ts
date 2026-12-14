import * as f from "../src/index.js"
import { player } from "../examples/player.js"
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

const file = f.state(({ file }: { file: string }) => ({ file }))
export const upload = f.machine("idle", {
  idle: { start: "uploading" },
  uploading: file({ cancel: "idle", sent: "confirming", fail: "failed", dialog: f.child(door) }),
  confirming: file({ cancel: "idle", accept: "success" }),
  failed: { retry: "uploading" },
  success: {},
})

export function useUpload(name: "retry" | "cancel") {
  const view = react.useMachine(upload)
  view.actions.cancel?.()
  if (view.actions.cancel) {
    view.actions.cancel()
    // @ts-expect-error a nested property check narrows that property alone
    view.state.file.trim()
  }
  if (view.is("uploading")) {
    view.state.file.trim()
    view.actions.cancel()
    view.children.dialog?.actions.close?.()
    // @ts-expect-error a child may still be mounting
    view.children.dialog.actions.close?.()
    // @ts-expect-error only a failed upload can retry
    view.actions.retry()
  }
  if (view.can("cancel")) {
    // @ts-expect-error both uploading and confirming own cancel
    const single: "uploading" = view.state._tag
    void single
    const tag: "uploading" | "confirming" = view.state._tag
    void tag
    view.state.file.trim()
    view.actions.cancel()
    // @ts-expect-error both states can cancel, only one can accept
    view.actions.accept()
  } else {
    // @ts-expect-error a state without cancel has no file
    void view.state.file
  }
  if (!view.can(name)) {
    // @ts-expect-error a dynamic check cannot rule out either owner
    const tag: "idle" | "success" = view.state._tag
    void tag
  }
  if (view.can("retry")) {
    view.actions.retry({ file: "A" })
    // @ts-expect-error retry still requires the file
    view.actions.retry()
    // @ts-expect-error the failed row cannot own a dialog
    view.children.dialog?.actions.close?.()
  }
  // @ts-expect-error public actions only
  view.can("missing")
  // @ts-expect-error unknown state
  view.is("other")
  // @ts-expect-error missing success
  view.match({ idle: () => 0, uploading: () => 1, confirming: () => 2, failed: () => 3 })
  const label: string | number = view.match({
    idle: ({ actions }) => {
      // @ts-expect-error absent actions are not keys inside an exact arm
      void actions.retry
      return 0
    },
    uploading: ({ state, actions, children }) => {
      actions.cancel()
      children.dialog?.actions.close?.()
      // @ts-expect-error mount is still optional
      children.dialog.actions.close?.()
      return state.file
    },
    confirming: ({ actions }) => actions.accept()._tag,
    failed: ({ actions }) => actions.retry({ file: "B" })._tag,
    success: () => 4,
  })
  void label
  return view
}

export function usePlayer() {
  const view = react.useMachine(player)
  if (view.is(player.groups.active)) {
    view.actions.pause()
    // @ts-expect-error not every active leaf can seek
    view.actions.seek()
    // @ts-expect-error the group cannot replay
    view.actions.replay()
  }
  if (view.can("seek")) {
    const tag: "active.playing" = view.state._tag
    void tag
  }
  // @ts-expect-error a timer is not an action
  view.can("timeout.after")
  return view
}

const possible: { stop?: "ended" } = {}
const dynamic = machine<{
  state: f.Cases<{ running: { file: string }; ended: void }>
  event: f.Cases<{ stop: void }>
}>()({
  initial: { _tag: "running", file: "log" },
  states: { running: possible, ended: {} },
})

export function useOptionalRow() {
  const view = react.useMachine(dynamic)
  view.actions.stop?.()
  if (view.can("stop")) {
    view.actions.stop()
    view.state.file.trim()
  } else {
    // @ts-expect-error a missing optional action cannot rule out its row
    const ended: "ended" = view.state._tag
    void ended
  }
}

const page = f.machine("left", {
  left: f.nest("start", { start: { switch: "right" } })(),
  right: f.nest("start", { start: { back: "left" } })(),
  closed: {},
})

export function usePage(left: boolean) {
  const view = react.useMachine(page)
  const { groups } = page
  // @ts-expect-error a false result must not exclude states outside the actual group
  const wider: f.Membership<"left.start" | "right.start"> = groups.left
  void wider
  if (!view.is(left ? groups.left : groups.right)) {
    // @ts-expect-error the untested group is still possible
    const tag: "closed" = view.state._tag
    void tag
  }
  if (view.is(groups.right)) {
    view.actions.back()
    // @ts-expect-error only the left page has switch
    view.actions.switch()
  }
}

export function activeControls(view: f.ViewOf<typeof player, "active">) {
  view.actions.pause()
  // @ts-expect-error a state outside this group cannot be assumed
  view.actions.retry()
  // @ts-expect-error seeking must be handled too
  view.match({ "active.buffering": () => 1, "active.playing": () => 2 })
  return view.match({
    "active.buffering": ({ actions }) => actions.ready(),
    "active.playing": ({ actions }) => actions.seek(),
    "active.seeking": ({ actions }) => actions.wait(),
  })
}

export function remaining(view: f.ViewOf<typeof upload>) {
  if (view.is("uploading")) {
    return view.match({ uploading: ({ state, children }) => children.dialog?.state._tag ?? state.file })
  }
  if (view.can("cancel")) return view.match({ confirming: ({ state }) => state.file })
  return view.match(
    { failed: ({ actions }) => actions.retry({ file: "A" }) },
    {
      otherwise: ({ state, actions }) => {
        const tag: "idle" | "success" = state._tag
        // @ts-expect-error retry was already handled
        actions.retry()
        return tag
      },
    },
  )
}

export function video(view: f.ViewOf<typeof player>) {
  if (view.is(player.groups.active)) {
    return view.match({
      "active.buffering": () => 1,
      "active.playing": () => 2,
      "active.seeking": () => 3,
    })
  }
  return view.match({ paused: () => 0, ended: () => 4, failed: () => 5 })
}

export function fallback(view: f.ViewOf<typeof upload>) {
  return view.match(
    { idle: () => "idle", failed: () => "failed" },
    {
      otherwise(rest) {
        if (rest.can("cancel")) {
          rest.state.file.trim()
          if (rest.is("uploading")) {
            rest.children.dialog?.actions.close?.()
            return rest.actions.cancel()._tag
          }
          return rest.match({ confirming: ({ actions }) => actions.accept()._tag })
        }
        // @ts-expect-error the failed branch was handled
        rest.actions.retry({ file: "x" })
        return rest.match({ success: () => "ok" })
      },
    },
  )
}

export const monitor: f.WatchOf<typeof player, "active"> = (state, scope) => {
  const tag: "active.buffering" | "active.playing" | "active.seeking" = state._tag
  void tag
  scope.send("pause")
  // @ts-expect-error generated replies are private
  scope.send("timeout.after")
}
export const saveDraft: f.TaskOf<typeof drafts, "save"> = async ({ current }) => {
  current.trim()
}
// @ts-expect-error the named service must be part of the machine
const missingTask: f.TaskOf<typeof drafts, "typo"> = undefined
void missingTask

import * as v from "valibot"
const parsed = f.machine("idle", {
  idle: { open: "edit" },
  edit: f.nest("draft", {
    draft: f.schema(
      v.pipe(
        v.object({ raw: v.string() }),
        v.transform(({ raw }) => ({ id: Number(raw) })),
      ),
    )({}),
  })(),
})
export const form: f.InputOf<typeof parsed, "edit"> = { raw: "1" }
export const data: f.DataOf<typeof parsed, "edit.draft"> = { id: 1 }
// @ts-expect-error a parsed id cannot enter a row that needs raw text
export const invalidForm: f.InputOf<typeof parsed, "edit.draft"> = { id: 1 }

export function usePanel() {
  const door = f.machine("closed", { closed: { open: "opened" }, opened: { close: "closed" } })
  const panels = f.machine("a", { a: { switch: "b" }, b: { switch: "a" } })
  const view = react.useMachine(panels, {
    work: f.on({
      a: f.slot(light, { as: "panel" }),
      b: f.slot(door, { as: "panel" }),
    }),
  })
  if (view.is("a")) {
    view.children.panel?.actions.toggle()
    // @ts-expect-error this panel contains a lamp
    view.children.panel?.actions.open()
  }
  view.match({
    a: ({ children }) => children.panel?.actions.toggle(),
    b: ({ children }) => children.panel?.actions.open?.(),
  })
}
// @ts-expect-error the two nested groups own separate child lifetimes
f.machine("a", {
  a: f.nest("x", { x: { next: "b" } })({ lamp: f.child(light) }),
  b: f.nest("y", { y: {} })({ lamp: f.child(light) }),
})
// @ts-expect-error a join cannot span two unrelated nested owners
f.machine("a", {
  a: f.nest("x", { x: { next: "b" } })({
    pair: f.join({ first: [light, "on"], second: [light, "on"] }, "done"),
  }),
  b: f.nest("y", { y: {} })({ pair: f.join({ first: [light, "on"], second: [light, "on"] }, "done") }),
  done: {},
})
