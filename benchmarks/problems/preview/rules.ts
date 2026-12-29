import { Rules, type Call, type Request, type World } from "../judge.js"
import type { Preview, Services } from "./spec.js"

class PreviewRules extends Rules<Preview> {
  last = 0
  current: Call | undefined
  building: Call[] = []
  crashed: number | null = null
  override progress = { serve: [null] }
  view = () => ({
    current: this.current ? (this.current.input as number) : null,
    building: this.building.map(({ input }) => input as number),
    crashed: this.crashed,
  })
  moves = [
    (app: Preview) => {
      app.build()
      this.crashed = null
      this.building.push(this.start("serve", ++this.last))
      return "build"
    },
  ]
  override reply = () => ({ ok: false })
  override pushed(call: Call) {
    const index = this.building.indexOf(call)
    if (index < 0) return
    for (const old of [this.current, ...this.building.slice(0, index)]) if (old) old.live = false
    this.current = call
    this.building = this.building.slice(index + 1)
  }
  settled(call: Call) {
    this.crashed = call.input as number
    if (call === this.current) this.current = undefined
    this.building = this.building.filter((other) => other !== call)
  }
  override aborting(app: Preview, { input }: Request) {
    return app.see().current === input
      ? `stopped revision ${String(input)} while it was on screen`
      : undefined
  }
}
export const rules = () => new PreviewRules()
export const services = (world: World): Services => ({
  serve: (revision, { signal, ready }) => world.ask("serve", revision, { signal, push: ready }),
})
