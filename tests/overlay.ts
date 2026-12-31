import { fireEvent, within } from "@testing-library/dom"
import { expect, it } from "vitest"

import { player } from "../examples/overlay.js"
import { actor, type ActorOf } from "../src/index.js"
import { virtualClock, type VirtualClock } from "../src/virtualClock.js"

export type OverlayProps = { clock: VirtualClock } | { app: ActorOf<typeof player> }
type Overlay = {
  root: HTMLElement
  flush: () => void | Promise<void>
  close: () => void | Promise<void>
}

/** The same player and clicks run through the component lifecycle of each framework. */
export function checkOverlay(framework: string, mount: (props: OverlayProps) => Overlay) {
  it(`renders both regions of one commit in ${framework}, and stops their work on unmount`, async () => {
    const clock = virtualClock()
    const overlay = mount({ clock })
    await overlay.flush()
    const ui = within(overlay.root)
    fireEvent.click(ui.getByRole("button", { name: "paused pinned" }))
    await overlay.flush()
    expect(ui.getByRole("button", { name: "playing visible" })).toBeDefined()
    clock.advance(3000)
    await overlay.flush()
    fireEvent.click(ui.getByRole("button", { name: "playing hidden" }))
    await overlay.flush()
    fireEvent.click(ui.getByRole("button", { name: "paused pinned" }))
    await overlay.flush()
    expect(clock.pending).toBe(1)
    await overlay.close()
    expect(clock.pending).toBe(0)
  })

  it(`follows an actor and its regions in ${framework}`, async () => {
    const clock = virtualClock()
    const app = actor(player, { clock })
    const overlay = mount({ app })
    await overlay.flush()
    const ui = within(overlay.root)
    app.view.send.play()
    app.children.playback!.view.send.stall?.()
    clock.advance(3000)
    await overlay.flush()
    expect(ui.getByRole("button", { name: "buffering hidden" })).toBeDefined()
    await overlay.close()
    app.stop()
  })
}
