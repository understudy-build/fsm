import { Rules, type Call, type Pick, type Reply, type World } from "../judge.js"
import { limit, type Services, type Workspace } from "./spec.js"

const ids = ["A", "B", "C"]
class WorkspaceRules extends Rules<Workspace> {
  state: ReturnType<Workspace["see"]>["state"] = "running"
  windows: string[] = []
  asked = new Map<string, Call>()
  left = 0
  override waits = [1_000, 4_000, 9_999]
  view = () => ({ state: this.state, windows: this.windows })
  open = (app: Workspace, pick: Pick) => {
    const id = pick(ids)
    app.open(id)
    if (this.state === "running" && !this.windows.includes(id)) this.windows.push(id)
    return `open ${id}`
  }
  moves = [
    this.open,
    this.open,
    (app: Workspace) => {
      app.quit()
      if (this.state === "running") {
        this.state = this.windows.length ? "quitting" : "exited"
        this.left = limit
        for (const id of this.windows)
          if (!this.asked.has(id)) this.asked.set(id, this.start("close", id))
      }
      return "quit"
    },
  ]
  override reply = (_: Call, pick: Pick): Reply =>
    pick([
      { ok: true, value: true },
      { ok: true, value: true },
      { ok: true, value: false },
      { ok: false },
    ])
  settled(call: Call, { ok, value }: Reply) {
    const id = call.input as string
    this.asked.delete(id)
    if (ok && value) {
      this.windows = this.windows.filter((other) => other !== id)
      if (this.state === "quitting" && !this.windows.length) this.state = "exited"
    } else if (this.state === "quitting") this.state = "running"
  }
  override advance(ms: number) {
    if (this.state !== "quitting" || (this.left -= ms) > 0) return
    for (const id of this.windows) this.start("kill", id)
    for (const call of this.asked.values()) call.live = false
    this.state = "exited"
    this.windows = []
  }
}
export const rules = () => new WorkspaceRules()
export const services = (world: World): Services => ({
  clock: world.clock,
  close: (id, signal) => world.ask("close", id, { signal }),
  kill: (id) => world.tell("kill", id),
})
