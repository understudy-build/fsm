import { watch } from "../../src/activities.js"
import { child } from "../../src/compose.js"
import * as f from "../../src/index.js"

// A screen with one of each kind of work: a task, a timer, a subscription and a child with its own.

const typing = f.machine("still", {
  still: { type: "typing" },
  typing: { type: f.to("typing"), stop: f.after(60_000, "still") },
})
export const room = f.machine("closed", {
  closed: { open: "opened" },
  opened: {
    history: f.task({ done: "closed", fail: "closed" }),
    refresh: f.after(60_000, "closed"),
    messages: watch({}),
    typing: child(typing),
    close: "closed",
  },
})

export type View = f.ActorOf<typeof room>["view"]

/** Counts what the rooms hold, and remembers their objects without keeping them alive. */
export function census() {
  const counts = { listener: 0, timer: 0 }
  const objects: WeakRef<object>[] = []
  const see = (object: object) => void objects.push(new WeakRef(object))
  /** An actor holds its options for as long as it lives. */
  function options() {
    const settings = {
      clock: {
        schedule(ms: number, fire: () => void) {
          counts.timer++
          const id = setTimeout(fire, ms)
          return () => {
            counts.timer--
            clearTimeout(id)
          }
        },
      },
      tasks: {
        history: (_: unknown, { signal }: { signal: AbortSignal }) => {
          see(signal)
          return new Promise<void>(() => {})
        },
      },
      watch: {
        messages: () => {
          const read = () => {}
          counts.listener++
          window.addEventListener("message", read)
          return () => {
            counts.listener--
            window.removeEventListener("message", read)
          }
        },
      },
    }
    see(settings)
    return settings
  }
  return {
    counts,
    options,
    see,
    alive: () => objects.filter((object) => object.deref()).length,
    seen: () => objects.length,
  }
}
export type RoomProps = {
  options: ReturnType<ReturnType<typeof census>["options"]>
  onview: (view: View) => void
}
