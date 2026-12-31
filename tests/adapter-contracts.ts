import { drafts } from "../examples/auto-save.js"
import { editor } from "../examples/editor.js"
import { paymentMachine } from "../examples/payment.js"
import { player } from "../examples/player.js"
import { search } from "../examples/search.js"
import { watch, type WatchOf } from "../src/activities.js"
import { child, type ChildOf, group, join, type Membership, nest } from "../src/compose.js"
import * as f from "../src/index.js"
import { actor, machine, type TasksOf } from "../src/index.js"
import * as react from "../src/react.js"
import * as solid from "../src/solid.js"
import * as svelte from "../src/svelte.js"
import * as vue from "../src/vue.js"

const light = machine("off", { off: { toggle: "on" }, on: { toggle: "off" } })
const tasks: TasksOf<typeof drafts> = { save: async () => {} }
const session = actor(drafts, { tasks })

export function useEditors(draft: ChildOf<typeof drafts>) {
  const local = react.useMachine(drafts, {
    tasks: {
      async save(current, { signal }) {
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
  local.send.edit({ draft: "" })
  local.send.retry?.()
  // @ts-expect-error only the failed state offers retry
  local.send.retry()
  // @ts-expect-error an edit requires the draft
  local.send.edit()
  // @ts-expect-error only the worker can finish a save
  local.send["save.done"]()
  // @ts-expect-error no deadline send on a shared actor either
  vue.useActor(session).value.send["debounce.after"]()
  // @ts-expect-error a task needs its service
  react.useMachine(drafts)
  // @ts-expect-error the supplied work must cover saving
  solid.useMachine(drafts, { tasks: {} })
  // @ts-expect-error a machine that emits requires onOutput even without tasks
  svelte.useMachine(search)
  vue.useMachine(paymentMachine, {
    tasks: {
      pay: async () => "paid" as const,
      confirm: async () => ({ type: "paid" }) as const,
    },
    // @ts-expect-error payment also emits failures
    onOutput: { redirect() {} },
  })
  return editors
}

export function useLight() {
  react.useMachine(light).send.toggle()
  vue.useMachine(light).value.send.toggle()
  svelte.useMachine(light).current.send.toggle()
  solid.useMachine(light)().send.toggle()
  const observed = machine("off", {
    off: { toggle: "on", idle: watch({}), rooms: watch()(() => [1], {}) },
    on: { toggle: "off" },
  })
  return react.useMachine(observed, {
    watch: {
      idle(data) {
        const none: undefined = data
        void none
      },
      rooms(room) {
        room.toFixed()
      },
    },
  })
}

const door = machine("open", { open: { close: "closed" }, closed: { open: "open" } })
const keyedDoor = machine("open", {
  open: { close: "closed", draft: child(drafts).each(() => ["a", "b"] as const) },
  closed: { open: "open" },
})
export function useDocument() {
  const app = react.useMachine(editor, { children: { draft: { tasks } } })
  const { children } = app
  children.draft?.send.edit({ draft: "hello" })
  children.draft?.send.retry?.()
  if (children.draft?.state === "saving") children.draft.data.current.toLowerCase()
  // @ts-expect-error a child may be inactive
  children.draft.send.edit({ draft: "hi" })
  // @ts-expect-error named children are checked
  void children.other
  // @ts-expect-error task outcomes stay private
  children.draft?.send["save.done"]()
  // @ts-expect-error child's inputs stay typed
  children.draft?.send.edit({ draft: 123 })
  // @ts-expect-error option names stay checked
  react.useMachine(door, { watcher: [] })
  const options = { children: { draft: { tasks } } }
  vue.useMachine(editor, options).value.children.draft?.send.edit({ draft: "text" })
  solid.useMachine(editor, options)().children.draft?.send.edit({ draft: "text" })
  svelte.useMachine(editor, options).current.children.draft?.send.edit({ draft: "text" })
  const games = react.useMachine(keyedDoor, { children: { draft: { tasks } } })
  games.children.draft?.get("a")?.send.edit({ draft: "hi" })
  // @ts-expect-error string keys only
  games.children.draft?.get(1)

  // @ts-expect-error unknown child name rejected
  react.useMachine(editor, { children: { draft: { tasks }, missing: { tasks } } })
  // @ts-expect-error named children must still supply required work
  react.useMachine(editor, { children: { draft: {} } })
  react
    .useMachine(editor, {
      children: { draft: { initial: { state: "editing", data: { draft: "hi" } }, tasks } },
    })
    .children.draft?.send.edit({ draft: "next" })
  // @ts-expect-error a static starting state cannot widen the child's state union
  react.useMachine(editor, { children: { draft: { initial: { state: "misspelled" }, tasks } } })
  // @ts-expect-error a static starting state needs its fields
  react.useMachine(editor, { children: { draft: { initial: { state: "editing" }, tasks } } })
  react.useMachine(editor, {
    // @ts-expect-error the starting state must use the declared field types
    children: { draft: { initial: { state: "editing", data: { draft: 12 } }, tasks } },
  })
  return app
}

const file = f.data<{ file: string }>
export const upload = f.machine("idle", {
  idle: { start: "uploading" },
  uploading: f.on(file, {
    cancel: "idle",
    sent: "confirming",
    fail: "failed",
    dialog: child(door),
  }),
  confirming: f.on(file, { cancel: "idle", accept: "success" }),
  failed: { retry: "uploading" },
  success: {},
})

export function useUpload(name: "retry" | "cancel") {
  const view = react.useMachine(upload)
  view.send.cancel?.()
  if (view.send.cancel) {
    view.send.cancel()
    // @ts-expect-error a nested property check narrows that property alone
    view.data.file.trim()
  }
  if (view.is("uploading")) {
    view.data.file.trim()
    view.send.cancel()
    view.children.dialog?.send.close?.()
    // @ts-expect-error a child may still be mounting
    view.children.dialog.send.close?.()
    // @ts-expect-error only a failed upload can retry
    view.send.retry()
  }
  if (view.accepts("cancel")) {
    // @ts-expect-error both uploading and confirming own cancel
    const single: "uploading" = view.state
    void single
    const tag: "uploading" | "confirming" = view.state
    void tag
    view.data.file.trim()
    view.send.cancel()
    // @ts-expect-error both states can cancel, only one can accept
    view.send.accept()
  } else {
    // @ts-expect-error a state without cancel has no file
    void view.data.file
  }
  if (!view.accepts(name)) {
    // @ts-expect-error a dynamic check cannot rule out either owner
    const tag: "idle" | "success" = view.state
    void tag
  }
  if (view.accepts("retry")) {
    view.send.retry({ file: "A" })
    // @ts-expect-error retry still requires the file
    view.send.retry()
    // @ts-expect-error the failed row cannot own a dialog
    view.children.dialog?.send.close?.()
  }
  // @ts-expect-error public send only
  view.accepts("missing")
  // @ts-expect-error unknown state
  view.is("other")
  // @ts-expect-error missing success
  view.match({ idle: () => 0, uploading: () => 1, confirming: () => 2, failed: () => 3 })
  const label: string | number = view.match({
    idle: ({ send }) => {
      // @ts-expect-error absent send are not keys inside an exact arm
      void send.retry
      return 0
    },
    uploading: ({ data, send, children }) => {
      send.cancel()
      children.dialog?.send.close?.()
      // @ts-expect-error mount is still optional
      children.dialog.send.close?.()
      return data.file
    },
    confirming: ({ send }) => send.accept().status,
    failed: ({ send }) => send.retry({ file: "B" }).status,
    success: () => 4,
  })
  void label
  return view
}

export function usePlayer() {
  const view = react.useMachine(player)
  if (view.is(player.groups.active)) {
    view.send.pause()
    // @ts-expect-error not every active leaf can seek
    view.send.seek()
    // @ts-expect-error the group cannot replay
    view.send.replay()
  }
  if (view.accepts("seek")) {
    const tag: "active.playing" = view.state
    void tag
  }
  // @ts-expect-error a timer is not an action
  view.accepts("timeout.after")
  return view
}

const possible: { stop?: "ended" } = {}
const dynamic = machine<{
  state: { running: { file: string }; ended: void }
  event: { stop: void }
}>()({
  initial: { state: "running", data: { file: "log" } },
  states: { running: possible, ended: {} },
})

export function useOptionalRow() {
  const view = react.useMachine(dynamic)
  view.send.stop?.()
  if (view.accepts("stop")) {
    view.send.stop()
    view.data.file.trim()
  } else {
    // @ts-expect-error a missing optional action cannot rule out its row
    const ended: "ended" = view.state
    void ended
  }
}

const page = f.machine("left", {
  left: nest("start", { start: { switch: "right", close: "closed" } })(),
  right: nest("start", { start: { back: "left" } })(),
  closed: {},
})

export function usePage(left: boolean) {
  const view = react.useMachine(page)
  const { groups } = page
  // @ts-expect-error a false result must not exclude states outside the actual group
  const wider: Membership<"left.start" | "right.start"> = groups.left
  void wider
  if (!view.is(left ? groups.left : groups.right)) {
    // @ts-expect-error the untested group is still possible
    const tag: "closed" = view.state
    void tag
  }
  if (view.is(groups.right)) {
    view.send.back()
    // @ts-expect-error only the left page has switch
    view.send.switch()
  }
}

export function activeControls(view: f.ViewOf<typeof player, "active">) {
  view.send.pause()
  // @ts-expect-error a state outside this group cannot be assumed
  view.send.retry()
  // @ts-expect-error seeking must be handled too
  view.match({ "active.buffering": () => 1, "active.playing": () => 2 })
  return view.match({
    "active.buffering": ({ send }) => send.ready(),
    "active.playing": ({ send }) => send.seek(),
    "active.seeking": ({ send }) => send.wait(),
  })
}

export function remaining(view: f.ViewOf<typeof upload>) {
  if (view.is("uploading")) {
    return view.match({ uploading: ({ data, children }) => children.dialog?.state ?? data.file })
  }
  if (view.accepts("cancel")) return view.match({ confirming: ({ data }) => data.file })
  return view.match({
    failed: ({ send }) => send.retry({ file: "A" }),
    otherwise: ({ state, send }) => {
      const tag: "idle" | "success" = state
      // @ts-expect-error retry was already handled
      send.retry()
      return tag
    },
  })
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
  return view.match({
    idle: () => "idle",
    failed: () => "failed",
    otherwise(rest) {
      if (rest.accepts("cancel")) {
        rest.data.file.trim()
        if (rest.is("uploading")) {
          rest.children.dialog?.send.close?.()
          return rest.send.cancel().status
        }
        return rest.match({ confirming: ({ send }) => send.accept().status })
      }
      // @ts-expect-error the failed branch was handled
      rest.send.retry({ file: "x" })
      return rest.match({ success: () => "ok" })
    },
  })
}

const monitoredPlayer = f.machine("paused", {
  paused: { play: "active" },
  active: nest("buffering", {
    buffering: { ready: "playing" },
    playing: { wait: "buffering" },
  })({ pause: "paused", feed: watch<"pause">()({ match: { pause: "paused" } }) }),
})
export const monitor: WatchOf<typeof monitoredPlayer, "feed"> = (data, channel) => {
  const none: undefined = data
  void none
  channel.push("pause")
  // @ts-expect-error only declared match arms are accepted
  channel.push("timeout")
}
export const saveDraft: f.TaskOf<typeof drafts, "save"> = async (current) => {
  current.trim()
}
// @ts-expect-error the named service must be part of the machine
const missingTask: f.TaskOf<typeof drafts, "typo"> = undefined
void missingTask

import * as v from "valibot"
const parsed = f.machine("idle", {
  idle: { open: "edit" },
  edit: nest("draft", {
    draft: f.schema(
      v.pipe(
        v.object({ raw: v.string() }),
        v.transform(({ raw }) => ({ id: Number(raw) })),
      ),
    ),
  })(),
})
export const form: f.InputOf<typeof parsed, "edit"> = { raw: "1" }
export const data: f.DataOf<typeof parsed, "edit.draft"> = { id: 1 }
// @ts-expect-error a parsed id cannot enter a row that needs raw text
export const invalidForm: f.InputOf<typeof parsed, "edit.draft"> = { id: 1 }

export const reader = f.machine("closed", {
  closed: { open: "page", peek: "cover" },
  book: group(
    { page: f.data<{ page: number }>, cover: f.data<{ title: string }> },
    { close: "closed" },
  ),
})
export const leaf: f.DataOf<typeof reader, "book"> = { page: 1 }
// A flat group has no entry state, so its input is that of any state.
export const cover: f.InputOf<typeof reader, "book"> = { title: "Tides" }
// @ts-expect-error no state in the group stores an author
export const author: f.DataOf<typeof reader, "book"> = { author: "Ada" }

export function usePanel() {
  const gate = f.machine("closed", { closed: { open: "opened" }, opened: { close: "closed" } })
  const panels = f.machine("a", {
    a: { switch: "b", lamp: child(light) },
    b: { switch: "a", gate: child(gate) },
  })
  const view = react.useMachine(panels)
  if (view.is("a")) {
    view.children.lamp?.send.toggle()
    // @ts-expect-error gate is inactive in state a
    view.children.gate?.send.open()
  }
  view.match({
    a: ({ children }) => children.lamp?.send.toggle(),
    b: ({ children }) => children.gate?.send.open?.(),
  })
}
f.machine("a", {
  // @ts-expect-error the two nested groups own separate child lifetimes
  a: nest("x", { x: { next: "b" } })({ lamp: child(light) }),
  // @ts-expect-error each group reports its own copy
  b: nest("y", { y: {} })({ lamp: child(light) }),
})
f.machine("a", {
  // @ts-expect-error a join cannot span two unrelated nested owners
  a: nest("x", { x: { next: "b" } })({
    pair: join({ first: [light, "on"], second: [light, "on"] }, "done"),
  }),
  // @ts-expect-error each group reports its own copy
  b: nest("y", { y: {} })({ pair: join({ first: [light, "on"], second: [light, "on"] }, "done") }),
  done: {},
})

export function selectViews(which: "idle" | "saving") {
  const view = solid.useMachine(editor, { children: { draft: { tasks } } })()
  const open = f.select(view, editor.groups.open)
  if (open) {
    open.state satisfies "writing" | "preview"
    open.send.close()
    // @ts-expect-error only closed can reopen
    open.send.reopen()
  }
  const saving = f.select(open?.children.draft, "saving")
  saving satisfies f.ViewOf<typeof drafts, "saving"> | undefined
  saving?.data.queued?.trim()
  saving?.send.edit({ draft: "new" })
  // @ts-expect-error saves can only retry after a failure
  saving?.send.retry()
  // @ts-expect-error the child is optional and may be in a different state
  void saving.data.current
  const draft = f.select(view.children.draft, which)
  if (draft) {
    draft.state satisfies "idle" | "saving"
    // @ts-expect-error the selected state might be idle
    void draft.data.current
  }
  const active = f.select(react.useMachine(player), "active")
  active?.send.pause()
  active?.match({ "active.buffering": () => 1, otherwise: () => 2 })
  // @ts-expect-error the prefix includes buffering and seeking too
  active?.send.wait()
  // @ts-expect-error the full name is active.playing
  f.select(active, "playing")
  // @ts-expect-error a flat group uses its membership object
  f.select(view, "open")
  // @ts-expect-error this group belongs to another machine
  f.select(view, player.groups.active)
  // @ts-expect-error snapshots have no view methods
  f.select(editor.initial, "writing")
  const games = react.useMachine(keyedDoor, { children: { draft: { tasks } } })
  f.select(games.children.draft?.get("a"), "failed")?.send.retry()
}
