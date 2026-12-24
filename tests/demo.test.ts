// @vitest-environment happy-dom
import { readFileSync } from "node:fs"

import { fireEvent, within } from "@testing-library/dom"
import { expect, it } from "vitest"

import { mount } from "../demo/app.js"

function editor() {
  const page = new DOMParser().parseFromString(readFileSync("demo/index.html", "utf8"), "text/html")
  const root = document.importNode(page.querySelector("main")!, true)
  document.body.replaceChildren(root)
  mount(root)
  const controls = within(root)
  return {
    click(name: string) {
      fireEvent.click(controls.getByRole("button", { name }))
    },
    ...controls,
  }
}

it("lets the reader unmount, finish one save, then resume and commit the next", async () => {
  const ui = editor()
  ui.click("Unmount editor")
  ui.click("Finish A")
  expect(await ui.findByText(/B will wait/)).toBeDefined()
  expect(ui.getByText(/Requests A$/)).toBeDefined()
  ui.click("Remount editor")
  ui.click("Finish B")
  expect(await ui.findByText(/latest draft is saved/)).toBeDefined()
  expect(ui.getAllByText("Saved")).toHaveLength(2)
  expect(ui.getByText(/Requests A → B$/)).toBeDefined()
})

it("retries the latest draft after a failure and resets the experiment", async () => {
  const ui = editor()
  ui.click("Fail A")
  fireEvent.click(await ui.findByRole("button", { name: "Retry B" }))
  await ui.findByRole("button", { name: "Finish B" })
  ui.click("Reset")
  expect(ui.getByRole("button", { name: "Finish A" })).toBeDefined()
  expect(ui.getByText("Waiting")).toBeDefined()
})
