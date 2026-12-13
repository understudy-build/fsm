// @vitest-environment happy-dom
import { insert, render } from "@solidjs/web"
import { fireEvent, within } from "@testing-library/dom"
import { flush } from "solid-js"
import { expect, it } from "vitest"
import { useActor, useMachine } from "../src/solid.js"
import { makeLamp } from "./lamp.js"
import { checkEditor } from "./editor.js"
import { drafts } from "../examples/auto-save.js"

it("updates a mounted signal and releases work when disposed", () => {
  const { lamp, active } = makeLamp()
  const root = document.createElement("div")
  const dispose = render(() => {
    const label = useActor(lamp, (state) => state._tag)
    const button = document.createElement("button")
    button.onclick = () => lamp.send("toggle")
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
    const editor = "session" in props ? useActor(props.session) : useMachine(drafts, props.options)
    const button = document.createElement("button")
    button.onclick = () => {
      const { state, actions } = editor()
      actions.edit({ draft: state._tag === "idle" ? "A" : "B" })
    }
    insert(button, () => editor().state._tag)
    return button
  }, root)
  return { root, flush, close }
})
