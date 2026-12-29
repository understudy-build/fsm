import { fireEvent, within } from "@testing-library/dom"
import { expect, it } from "vitest"
import { createApp, createSSRApp, effectScope, h, nextTick } from "vue"
import { renderToString } from "vue/server-renderer"

import { drafts } from "../examples/auto-save.js"
// @vitest-environment happy-dom
import { openEditor } from "../examples/editor.js"
import { editor as screen } from "../examples/editor.js"
import { useActor, useMachine } from "../src/vue.js"
import { checkEditor, documentWork } from "./editor.js"
import { makeLamp } from "./lamp.js"
import { at } from "./record.js"

it("connects a store and an owned machine for the lifetime of a standalone effect scope", () => {
  const { lamp, active } = makeLamp()
  const { options, writes } = documentWork()
  const scope = effectScope()
  const { label, editor } = scope.run(() => ({
    label: useActor(lamp, (s) => s.state),
    editor: useMachine(drafts, options),
  }))!
  expect(active()).toBe(1)
  lamp.attempt("toggle")
  expect(label.value).toBe("on")
  editor.value.send.edit({ draft: "A" })
  options.clock.advance(1500)
  expect(editor.value.state).toBe("saving")
  expect(writes[0]!.signal.aborted).toBe(false)
  scope.stop()
  expect(active()).toBe(0)
  expect(writes[0]!.signal.aborted).toBe(true)
  lamp.attempt("toggle")
  expect(label.value).toBe("on")
})

it("renders on the server, subscribes on mount and releases work on unmount", async () => {
  const { lamp, active } = makeLamp()
  const Switch = {
    setup() {
      const label = useActor(lamp, (state) => state.state)
      return () => h("button", { onClick: () => lamp.attempt("toggle") }, label.value)
    },
  }
  expect(await renderToString(createSSRApp(Switch))).toContain("off")
  expect(active()).toBe(0)
  const root = document.createElement("div")
  const app = createApp(Switch)
  app.mount(root)
  fireEvent.click(within(root).getByRole("button", { name: "off" }))
  await nextTick()
  expect(within(root).getByRole("button", { name: "on" })).toBeDefined()
  expect(active()).toBe(1)
  app.unmount()
  expect(active()).toBe(0)
})

/** Two components that share one composable, which runs in a scope of its own. */
function shared() {
  const { lamp, active } = makeLamp()
  const scope = effectScope(true)
  let label: ReturnType<typeof useActor<ReturnType<typeof lamp.get>, string>> | undefined
  const useLabel = () => (label ??= scope.run(() => useActor(lamp, (state) => state.state))!)
  const mount = () => {
    const root = document.createElement("div")
    const app = createApp({
      setup() {
        const label = useLabel()
        return () => h("output", label.value)
      },
    })
    app.mount(root)
    return {
      text: () => within(root).getByRole("status").textContent,
      unmount: () => app.unmount(),
    }
  }
  return { lamp, active, scope, mount }
}

it("keeps a shared composable live when the component that ran it first unmounts", async () => {
  const { lamp, active, scope, mount } = shared()
  const first = mount()
  const second = mount()
  first.unmount()
  lamp.attempt("toggle")
  await nextTick()
  expect(second.text()).toBe("on")
  second.unmount()
  expect(active()).toBe(1)
  scope.stop()
  expect(active()).toBe(0)
})

it("starts nothing for a scope that stopped before the component mounted", () => {
  const { lamp, active } = makeLamp()
  const app = createApp({
    setup() {
      const scope = effectScope(true)
      scope.run(() => useActor(lamp))
      scope.stop()
      return () => null
    },
  })
  app.mount(document.createElement("div"))
  expect(active()).toBe(0)
  app.unmount()
})

checkEditor((props) => {
  const root = document.createElement("div")
  const app = createApp({
    setup() {
      const editor =
        "session" in props
          ? useActor(props.session)
          : "nested" in props
            ? useMachine(screen, props.nested)
            : useMachine(drafts, props.options)
      return () => {
        const view = editor.value
        const draft = "children" in view ? view.children.draft : view
        if (!draft) return null
        return h(
          "button",
          {
            onClick: () => {
              const { state, send } = draft
              send.edit({ draft: state === "idle" ? "A" : "B" })
            },
          },
          draft.state,
        )
      }
    },
  })
  app.mount(root)
  return { root, flush: nextTick, close: () => app.unmount() }
})

it("keeps the initial deadline cold during server rendering", async () => {
  const { options } = documentWork()
  const app = createSSRApp({
    setup() {
      const editor = useMachine(drafts, {
        ...options,
        initial: { state: "editing", data: { draft: "A" } },
      })
      return () => h("output", editor.value.state)
    },
  })
  expect(await renderToString(app)).toContain("editing")
  expect(options.clock.pending).toBe(0)
})

it("observes a shared child without taking ownership of its actor", () => {
  const { options } = documentWork()
  const app = openEditor(options.tasks.save, options.clock)
  const scope = effectScope()
  const editor = scope.run(() => useActor(app))!
  const child = app.children.draft!
  editor.value.children.draft!.send.edit({ draft: "A" })
  expect(at(editor.value.children.draft!)).toEqual(child.get())
  const previous = at(editor.value.children.draft!)
  scope.stop()
  child.attempt("edit", { draft: "B" })
  expect(child.get()).not.toEqual(previous)
  expect(at(editor.value.children.draft!)).toEqual(previous)
  app.stop()
})
