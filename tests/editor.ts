import { fireEvent, within } from "@testing-library/dom"
import { expect, it } from "vitest"

import { drafts } from "../examples/auto-save.js"
import { actor, type ActorOf, type TasksOf } from "../src/index.js"
import { virtualClock } from "../src/virtualClock.js"

export function documentWork() {
  const clock = virtualClock()
  const writes: { text: string; signal: AbortSignal; done: () => void }[] = []
  const tasks: TasksOf<typeof drafts> = {
    save(current, { signal }) {
      return new Promise<void>((done) => writes.push({ text: current, signal, done }))
    },
  }
  return { writes, options: { tasks, clock } }
}

function nested({ clock, tasks }: ReturnType<typeof documentWork>["options"]) {
  return { clock, children: { draft: { tasks } } }
}

export type EditorProps =
  | { nested: ReturnType<typeof nested> }
  | { session: ActorOf<typeof drafts> }
  | { options: ReturnType<typeof documentWork>["options"] }

type Editor = {
  root: HTMLElement
  flush: () => void | Promise<void>
  close: () => void | Promise<void>
}

/** The same document and user actions run through each frametasks's real component lifecycle. */
export function checkEditor(mount: (props: EditorProps) => Editor) {
  it.each(["owned", "nested"])(
    "observes the %s draft and aborts its write on unmount",
    async (owner) => {
      const { writes, options } = documentWork()
      const editor = mount(owner === "nested" ? { nested: nested(options) } : { options })
      await editor.flush()
      const ui = within(editor.root)
      fireEvent.click(ui.getByRole("button", { name: "idle" }))
      await editor.flush()
      expect(ui.getByRole("button", { name: "editing" })).toBeDefined()
      options.clock.advance(1500)
      await editor.flush()
      expect(ui.getByRole("button", { name: "saving" })).toBeDefined()
      expect(writes.map((w) => w.text)).toEqual(["A"])
      await editor.close()
      expect(writes[0]!.signal.aborted).toBe(true)
    },
  )

  it.each(["pause", "continue"] as const)(
    "lets the document owner %s the queue without a view",
    async (policy) => {
      const { writes, options } = documentWork()
      const session = actor(drafts, {
        ...options,
        run: policy === "pause" ? "observed" : undefined,
      })
      const first = mount({ session })
      await first.flush()
      fireEvent.click(within(first.root).getByRole("button", { name: "idle" }))
      options.clock.advance(1500)
      await first.flush()
      fireEvent.click(within(first.root).getByRole("button", { name: "saving" }))
      await first.close()
      expect(writes[0]!.signal.aborted).toBe(false)
      writes[0]!.done()
      await expect.poll(session.get).toEqual({ state: "saving", data: { current: "B" } })
      expect(writes.map((w) => w.text)).toEqual(policy === "continue" ? ["A", "B"] : ["A"])
      const next = mount({ session })
      await next.flush()
      expect(within(next.root).getByRole("button", { name: "saving" })).toBeDefined()
      expect(writes.map((w) => w.text)).toEqual(["A", "B"])
      await next.close()
      session.stop()
      expect(writes[1]!.signal.aborted).toBe(true)
    },
  )
}
