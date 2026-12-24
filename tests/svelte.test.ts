// @vitest-environment happy-dom
import { fireEvent, within } from "@testing-library/dom"
import { mount, tick, unmount } from "svelte"
import { expect, it } from "vitest"

import { checkEditor } from "./editor.js"
import Editor from "./Editor.svelte"
import { makeLamp } from "./lamp.js"
import Lamp from "./Lamp.svelte"

it("tracks reads in the template and releases work on unmount", async () => {
  const { lamp, active } = makeLamp()
  const target = document.createElement("div")
  const component = mount(Lamp, { target, props: { lamp } })
  const initial = component.readLabel()
  expect(component.readLabel()).toBe(initial)
  fireEvent.click(within(target).getByRole("button", { name: "off" }))
  await tick()
  expect(within(target).getByRole("button", { name: "on" })).toBeDefined()
  const next = component.readLabel()
  expect(next).not.toBe(initial)
  expect(component.readLabel()).toBe(next)
  expect(active()).toBe(1)
  await unmount(component)
  expect(active()).toBe(0)
})

checkEditor((props) => {
  const root = document.createElement("div")
  const component = mount(Editor, { target: root, props })
  return { root, flush: tick, close: () => unmount(component) }
})
