import { Rules, type Call, type Pick, type Reply, type World } from "../judge.js"
import type { Services, Shelf, Status } from "./spec.js"

type Row = { status: Status; bytes: number; call: Call }
const ids = ["A", "B", "C"]

class ShelfRules extends Rules<Shelf> {
  readonly files = new Map<string, Row>()
  override progress = { open: [10, 25] }
  view = () =>
    Object.fromEntries([...this.files].map(([id, { status, bytes }]) => [id, { status, bytes }]))
  open = (id: string, from: number) => this.start("open", { id, from })
  halt(row: Row | undefined) {
    if (row?.status !== "running") return
    row.status = "paused"
    row.call.live = false
  }
  add = (app: Shelf, pick: Pick) => {
    const id = pick(ids)
    app.add(id)
    if (!this.files.has(id))
      this.files.set(id, { status: "running", bytes: 0, call: this.open(id, 0) })
    return `add ${id}`
  }
  resume = (app: Shelf, pick: Pick) => {
    const id = pick(ids)
    app.resume(id)
    const row = this.files.get(id)
    if (row?.status === "paused" || row?.status === "failed") {
      row.status = "running"
      row.call = this.open(id, row.bytes)
    }
    return `resume ${id}`
  }
  moves = [
    this.add,
    this.add,
    this.resume,
    this.resume,
    (app: Shelf, pick: Pick) => {
      const id = pick(ids)
      app.pause(id)
      this.halt(this.files.get(id))
      return `pause ${id}`
    },
    (app: Shelf, pick: Pick) => {
      const id = pick(ids)
      app.remove(id)
      this.halt(this.files.get(id))
      this.files.delete(id)
      return `remove ${id}`
    },
    (app: Shelf) => {
      app.pauseAll()
      for (const row of this.files.values()) this.halt(row)
      return "pause all"
    },
  ]
  row = (call: Call) => [...this.files.values()].find((row) => row.call === call)!
  override pushed(call: Call, bytes: number) {
    this.row(call).bytes += bytes
  }
  settled(call: Call, { ok }: Reply) {
    this.row(call).status = ok ? "done" : "failed"
  }
}
export const rules = () => new ShelfRules()
export const services = (world: World): Services => ({
  open: (request, scope) => world.ask("open", request, scope),
})
