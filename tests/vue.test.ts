// @vitest-environment happy-dom
import { fireEvent, within } from "@testing-library/dom"
import { createApp, createSSRApp, effectScope, h, nextTick } from "vue"
import { renderToString } from "vue/server-renderer"
import { expect, it } from "vitest"
import { useActor, useMachine } from "../src/vue.js"
import { makeLamp } from "./lamp.js"
import { checkEditor, documentWork } from "./editor.js"
import { drafts } from "../examples/auto-save.js"
import { editor as screen } from "../examples/editor.js"

it("connects a store and an owned machine for the lifetime of a standalone effect scope", () => {
  const { lamp, active } = makeLamp()
  const { options, writes } = documentWork()
  const scope = effectScope()
  const { label, editor } = scope.run(() => ({
    label: useActor(lamp, (s) => s._tag),
    editor: useMachine(drafts, options),
  }))!
  expect(active()).toBe(1)
  lamp.send("toggle")
  expect(label.value).toBe("on")
  editor.value.actions.edit({ draft: "A" })
  options.clock.advance(1500)
  expect(editor.value.state._tag).toBe("saving")
  expect(writes[0]!.signal.aborted).toBe(false)
  scope.stop()
  expect(active()).toBe(0)
  expect(writes[0]!.signal.aborted).toBe(true)
  lamp.send("toggle")
  expect(label.value).toBe("on")
})

it("renders on the server, subscribes on mount and releases work on unmount", async () => {
  const { lamp, active } = makeLamp()
  const Switch = {
    setup() {
      const label = useActor(lamp, (state) => state._tag)
      return () => h("button", { onClick: () => lamp.send("toggle") }, label.value)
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
              const { state, actions } = draft
              actions.edit({ draft: state._tag === "idle" ? "A" : "B" })
            },
          },
          draft.state._tag,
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
        initial: { _tag: "editing", draft: "A" },
      })
      return () => h("output", editor.value.state._tag)
    },
  })
  expect(await renderToString(app)).toContain("editing")
  expect(options.clock.pending).toBe(0)
})
