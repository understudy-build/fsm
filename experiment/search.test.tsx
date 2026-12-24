import { fireEvent, render, act } from "@testing-library/react"
import * as f from "@understudy-build/fsm"
import { StrictMode } from "react"
// @vitest-environment happy-dom
import { it, expect, vi } from "vitest"

import { search } from "./cases.js"
import { Search } from "./consumer.js"

function setup() {
  const paris = Promise.withResolvers<{ place: string }>()
  const lyon = Promise.withResolvers<{ place: string }>()
  const lookup: f.TaskOf<typeof search, "lookup"> = (city) =>
    city === "Paris" ? paris.promise : lyon.promise
  return { paris, lyon, lookup }
}
it("correlates requests and rejects stale actions even across same-tag reentry", async () => {
  const { lookup, paris, lyon } = setup()
  const app = f.actor(search, { tasks: { lookup } })
  const submit = app.view.send.search!
  const first = submit({ city: "Paris" })
  expect(app.get().state).toBe("loading")
  const second = app.view.send.search!({ city: "Lyon" })
  expect(await first.settled).toEqual({ lookup: { status: "cancelled" } })
  expect(await submit({ city: "Paris" }).settled).toEqual({ lookup: { status: "stale" } })
  paris.resolve({ place: "Paris" })
  lyon.resolve({ place: "Lyon" })
  expect(await second.settled).toEqual({ lookup: { status: "done", value: { place: "Lyon" } } })
  expect(app.get()).toEqual({ state: "ready", data: { place: "Lyon" } })
  app.stop()
})
it("settles on cancellation, failure, and actor stop", async () => {
  const { lookup, lyon } = setup()
  const app = f.actor(search, { tasks: { lookup } })
  const first = app.view.send.search!({ city: "Paris" })
  expect(app.view.send.cancel!().status).toBe("accepted")
  expect(await first.settled).toEqual({ lookup: { status: "cancelled" } })
  const second = app.view.send.search!({ city: "Lyon" })
  lyon.reject("offline")
  expect(await second.settled).toEqual({ lookup: { status: "failed", error: "offline" } })
  expect(app.get().state).toBe("failed")
  const third = app.view.send.search!({ city: "Paris" })
  app.stop()
  expect(await third.settled).toEqual({ lookup: { status: "stopped" } })
})
it("handles reentrant replacement before first service starts", async () => {
  const { lookup, lyon } = setup()
  const nested: Promise<unknown>[] = []
  const app = f.actor(search, { tasks: { lookup } })
  app.subscribe((state) => {
    if (state.state === "loading" && state.data.city === "Paris")
      nested.push(app.view.send.search!({ city: "Lyon" }).settled)
  })
  const first = app.view.send.search!({ city: "Paris" })
  lyon.resolve({ place: "Lyon" })
  expect(await first.settled).toEqual({ lookup: { status: "cancelled" } })
  expect(await nested[0]).toEqual({ lookup: { status: "done", value: { place: "Lyon" } } })
  app.stop()
})
it("selects only the latest city under Strict Mode", async () => {
  const { lookup, paris, lyon } = setup()
  const selections: string[] = []
  const ui = render(
    <StrictMode>
      <Search lookup={lookup} onSelect={(place) => selections.push(place)} />
    </StrictMode>,
  )
  fireEvent.click(ui.getByRole("button", { name: "Paris" }))
  fireEvent.click(ui.getByRole("button", { name: "Lyon" }))
  await act(async () => {
    paris.resolve({ place: "Paris" })
    lyon.resolve({ place: "Lyon" })
  })
  expect(ui.getByRole("status").textContent).toBe("ready")
  expect(selections).toEqual(["Lyon"])
  ui.unmount()
})
it("revokes a request when its owner unmounts", async () => {
  const { lookup, paris } = setup()
  const onSelect = vi.fn()
  const ui = render(<Search lookup={lookup} onSelect={onSelect} />)
  fireEvent.click(ui.getByRole("button", { name: "Paris" }))
  ui.unmount()
  await act(async () => {
    paris.resolve({ place: "Paris" })
  })
  expect(onSelect).not.toHaveBeenCalled()
})
