import { limit, type Services, type Workspace } from "./spec.js"

export function create({ clock, close, kill }: Services): Workspace {
  let state: ReturnType<Workspace["see"]>["state"] = "running"
  let windows: string[] = []
  let cancelLimit: (() => void) | undefined
  const asked = new Map<string, AbortController>()

  function leaveQuit(next: "running" | "exited") {
    cancelLimit?.()
    cancelLimit = undefined
    state = next
  }
  function ask(id: string) {
    const request = new AbortController()
    asked.set(id, request)
    const answer = (closed: boolean) => {
      if (asked.get(id) !== request) return
      asked.delete(id)
      if (closed) {
        windows = windows.filter((other) => other !== id)
        if (state === "quitting" && !windows.length) leaveQuit("exited")
      } else if (state === "quitting") leaveQuit("running")
    }
    close(id, request.signal).then(answer, () => answer(false))
  }
  function abandon() {
    const requests = [...asked.values()]
    asked.clear()
    for (const request of requests) request.abort()
  }

  return {
    open(id) {
      if (state === "running" && !windows.includes(id)) windows = [...windows, id]
    },
    quit() {
      if (state !== "running") return
      if (!windows.length) return leaveQuit("exited")
      state = "quitting"
      cancelLimit = clock.schedule(limit, () => {
        const remaining = windows
        windows = []
        leaveQuit("exited")
        abandon()
        for (const id of remaining) kill(id)
      })
      for (const id of windows) if (!asked.has(id)) ask(id)
    },
    see: () => ({ state, windows }),
    stop() {
      cancelLimit?.()
      abandon()
    },
  }
}
