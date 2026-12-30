import { insert, render as renderSolid } from "@solidjs/web"
// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { Activity, StrictMode } from "react"
import { flush as flushSolid } from "solid-js"
import { mount as mountSvelte, tick, unmount } from "svelte"
import { afterEach, expect, it } from "vitest"
import { createApp, h, nextTick } from "vue"

import { player } from "../examples/overlay.js"
import { actor, type ViewOf } from "../src/index.js"
import * as react from "../src/react.js"
import * as solid from "../src/solid.js"
import { virtualClock } from "../src/verify.js"
import * as vue from "../src/vue.js"
import { checkOverlay, type OverlayProps } from "./overlay.js"
import Overlay from "./Overlay.svelte"

afterEach(cleanup)

const label = ({ children }: ViewOf<typeof player>) =>
  `${children.playback.state} ${children.controls.state}`
function toggle({ children, send }: ViewOf<typeof player>) {
  if (children.playback.is("paused")) children.playback.send.play()
  else send.pause()
}

function Owned({ clock }: { clock: ReturnType<typeof virtualClock> }) {
  const view = react.useMachine(player, { clock })
  return <button onClick={() => toggle(view)}>{label(view)}</button>
}
function Followed({ app }: Extract<OverlayProps, { app: unknown }>) {
  const view = react.useActor(app)
  return <button onClick={() => toggle(view)}>{label(view)}</button>
}

checkOverlay("React", (props) => {
  const screen = render(
    <StrictMode>
      {"app" in props ? <Followed app={props.app} /> : <Owned clock={props.clock} />}
    </StrictMode>,
  )
  return { root: screen.container, flush: () => act(async () => {}), close: () => screen.unmount() }
})

checkOverlay("Vue", (props) => {
  const root = document.createElement("div")
  const app = createApp({
    setup() {
      const view = "app" in props ? vue.useActor(props.app) : vue.useMachine(player, props)
      return () => h("button", { onClick: () => toggle(view.value) }, label(view.value))
    },
  })
  app.mount(root)
  return { root, flush: nextTick, close: () => app.unmount() }
})

checkOverlay("Solid", (props) => {
  const root = document.createElement("div")
  const close = renderSolid(() => {
    const view = "app" in props ? solid.useActor(props.app) : solid.useMachine(player, props)
    const button = document.createElement("button")
    button.onclick = () => toggle(view())
    insert(button, () => label(view()))
    return button
  }, root)
  return { root, flush: flushSolid, close }
})

checkOverlay("Svelte", (props) => {
  const root = document.createElement("div")
  const component = mountSvelte(Overlay, { target: root, props })
  return { root, flush: tick, close: () => unmount(component) }
})

it("renders only the readers of the region that moved", () => {
  const app = actor(player, { clock: virtualClock() })
  let renders = 0
  function Controls() {
    renders++
    return <p>{react.useActor(app.children.controls!, ({ state }) => state)}</p>
  }
  render(<Controls />)
  act(() => void app.view.send.seek(4))
  expect(renders).toBe(1)
  act(() => void app.view.send.play())
  expect(screen.getByText("visible")).toBeDefined()
  expect(renders).toBe(2)
  app.stop()
})

it.skipIf(!Activity)(
  "stops the regions of a hidden tree, and continues from their states",
  async () => {
    const clock = virtualClock()
    const tree = (mode: "visible" | "hidden") => (
      <Activity mode={mode}>
        <Owned clock={clock} />
      </Activity>
    )
    const { rerender } = render(tree("visible"))
    fireEvent.click(screen.getByRole("button"))
    await act(async () => rerender(tree("hidden")))
    expect(clock.pending).toBe(0)
    await act(async () => rerender(tree("visible")))
    expect(screen.getByRole("button").textContent).toBe("playing visible")
    act(() => clock.advance(3000))
    fireEvent.click(screen.getByRole("button", { name: "playing hidden" }))
    expect(screen.getByRole("button").textContent).toBe("paused pinned")
  },
)

it.skipIf(!Activity)("answers the sends of a region again once a hidden tree is back", async () => {
  const clock = virtualClock()
  const steps: unknown[] = []
  function Play() {
    const { children } = react.useMachine(player, { clock })
    const { playback } = children
    return (
      <button
        onClick={() =>
          steps.push((playback.is("paused") ? playback.send.play() : playback.send.pause()).status)
        }
      >
        {playback.state}
      </button>
    )
  }
  const tree = (mode: "visible" | "hidden") => (
    <Activity mode={mode}>
      <Play />
    </Activity>
  )
  const { rerender } = render(tree("visible"))
  await act(async () => rerender(tree("hidden")))
  await act(async () => rerender(tree("visible")))
  fireEvent.click(screen.getByRole("button", { name: "paused" }))
  fireEvent.click(screen.getByRole("button", { name: "playing" }))
  expect(steps).toEqual(["accepted", "accepted"])
  expect(screen.getByRole("button").textContent).toBe("paused")
})
