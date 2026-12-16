// @vitest-environment happy-dom
import { insert, render } from "@solidjs/web"
import { fireEvent, within } from "@testing-library/dom"
import { flush } from "solid-js"
import { expect, it } from "vitest"
import { useActor, useMachine } from "../src/solid.js"
import { makeLamp } from "./lamp.js"
import { checkEditor } from "./editor.js"
import { drafts } from "../examples/auto-save.js"
import { editor as screen } from "../examples/editor.js"

it("updates a mounted signal and releases work when disposed", () => {
  const { lamp, active } = makeLamp()
  const root = document.createElement("div")
  const dispose = render(() => {
    const label = useActor(lamp, (state) => state._tag)
    const button = document.createElement("button")
    button.onclick = () => lamp.attempt("toggle")
    insert(button, label)
    return button
  }, root)
  flush()
  fireEvent.click(within(root).getByRole("button", { name: "off" }))
  flush()
  expect(within(root).getByRole("button", { name: "on" })).toBeDefined()
  expect(active()).toBe(1)
  dispose()
  expect(active()).toBe(0)
})

checkEditor((props) => {
  const root = document.createElement("div")
  const close = render(() => {
    const editor =
      "session" in props
        ? useActor(props.session)
        : "nested" in props
          ? useMachine(screen, props.nested)
          : useMachine(drafts, props.options)
    function draft() {
      const view = editor()
      return "children" in view ? view.children.draft : view
    }
    const button = document.createElement("button")
    button.onclick = () => {
      const { state, actions } = draft()!
      actions.edit({ draft: state._tag === "idle" ? "A" : "B" })
    }
    insert(button, () => draft()?.state._tag)
    return button
  }, root)
  return { root, flush, close }
})
