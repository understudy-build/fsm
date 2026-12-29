/// <reference types="@vitest/browser-playwright" />
import { insert, render as renderSolid } from "@solidjs/web"
import { useEffect } from "react"
import { createRoot } from "react-dom/client"
import { createRenderEffect } from "solid-js"
import { flushSync, mount as mountSvelte, unmount } from "svelte"
import { expect, it, vi } from "vitest"
import { cdp } from "vitest/browser"
import { createApp, h, watchEffect } from "vue"

import * as f from "../../src/index.js"
import * as react from "../../src/react.js"
import * as solid from "../../src/solid.js"
import * as vue from "../../src/vue.js"
import { census, room, type RoomProps, type View } from "./room.js"
import Room from "./Room.svelte"

// Runs in Chromium only, which lets a test collect garbage. An object that survives a collection is
// held by the library, the adapter or the framework.

const mounts = 1_000
const batch = 50
/** A framework can hold on to the last component that it rendered. */
const spare = 10

/** Collect until almost nothing is alive. Vue's development build keeps apps for its devtools, for 3 s. */
async function release(alive: () => number, atMost = spare) {
  await vi.waitFor(
    async () => {
      await cdp().send("HeapProfiler.collectGarbage")
      // Reading a WeakRef keeps its object until the end of the turn, and the next try is a later one.
      expect(alive()).toBeLessThanOrEqual(atMost)
    },
    { timeout: 20_000, interval: 50 },
  )
}

type Mount = (props: RoomProps, root: Element) => () => unknown

function ReactRoom({ options, onview }: RoomProps) {
  const view = react.useMachine(room, options)
  useEffect(() => onview(view), [view, onview])
  return <output>{view.state}</output>
}
const adapters: Record<string, Mount> = {
  React(props, node) {
    const root = createRoot(node)
    root.render(<ReactRoom {...props} />)
    return () => root.unmount()
  },
  Vue({ options, onview }, node) {
    const app = createApp({
      setup() {
        const view = vue.useMachine(room, options)
        watchEffect(() => onview(view.value))
        return () => h("output", view.value.state)
      },
    })
    app.mount(node)
    return () => app.unmount()
  },
  Solid: ({ options, onview }, node) =>
    renderSolid(() => {
      const view = solid.useMachine(room, options)
      createRenderEffect(view, onview)
      const output = document.createElement("output")
      insert(output, () => view().state)
      return output
    }, node),
  Svelte(props, target) {
    const page = mountSvelte(Room, { target, props })
    flushSync()
    return () => unmount(page)
  },
}

/** Open a page of rooms at once, use them, and close them. */
async function visit(mount: Mount, { options, see, counts }: ReturnType<typeof census>) {
  const pages = Array.from({ length: batch }, () => {
    const root = document.createElement("div")
    let view: View | undefined
    const close = mount(
      {
        options: options(),
        onview: (next) => {
          view = next
          see(next)
        },
      },
      root,
    )
    return { root, close, view: () => view! }
  })
  // expect.poll would keep the pages until the end of the test.
  await vi.waitUntil(() => pages.every(({ view }) => view()))
  for (const { view } of pages) {
    const now = view()
    if (now.is("closed")) now.send.open()
  }
  await vi.waitUntil(() => pages.every(({ root }) => root.textContent === "opened"))
  for (const { view } of pages) {
    const now = view()
    if (now.is("opened")) now.children.typing?.send.type()
  }
  expect(counts.listener).toBe(batch)
  for (const { close } of pages) await close()
  await vi.waitUntil(() => counts.listener + counts.timer === 0)
}

it.each(Object.entries(adapters))(
  "%s keeps no actor, timer, listener or signal of an unmounted component",
  async (_, mount) => {
    const rooms = census()
    for (let done = 0; done < mounts; done += batch) await visit(mount, rooms)
    // At least the options, a signal and a view of each.
    expect(rooms.seen()).toBeGreaterThanOrEqual(3 * mounts)
    await release(rooms.alive)
  },
  60_000,
)

it("an actor that runs for hours keeps only its recent history", async () => {
  const model = f.machine(
    { state: "on", data: { n: 0 } },
    { on: f.on(f.data<{ n: number }>, { tick: f.to("on", ({ n }) => ({ n: n + 1 })) }) },
  )
  const app = f.actor(model)
  const seen: WeakRef<object>[] = []
  const alive = () => seen.filter((ref) => ref.deref()).length
  for (let round = 0; round < 100; round++) {
    for (let send = 0; send < 200; send++) {
      // A component that comes and goes while the actor stays.
      const leave = app.subscribe(() => {})
      app.view.send.tick()
      seen.push(new WeakRef(app.view), new WeakRef(app.get().data), new WeakRef(leave))
      leave()
    }
    await new Promise((resolve) => setTimeout(resolve))
  }
  // The development build remembers the last few hundred steps for the inspector.
  await release(alive, 2_000)
  expect(app.get().data.n).toBe(20_000)
  app.stop()
}, 60_000)
