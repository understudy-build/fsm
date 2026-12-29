import { Rules, type Call, type Pick, type Reply, type World } from "../judge.js"
import type { Pipeline, Services, Status } from "./spec.js"

class PipelineRules extends Rules<Pipeline> {
  jobs = new Map<string, Status>([
    ["compile", "waiting"],
    ["discover", "waiting"],
    ["package", "waiting"],
  ])
  constructor() {
    super()
    this.scan()
  }
  view = () => Object.fromEntries(this.jobs)
  scan() {
    const satisfied = (job: string) => ["done", "skipped"].includes(this.jobs.get(job)!)
    for (const [job, status] of this.jobs) {
      if (status !== "waiting") continue
      const others = [...this.jobs.keys()].filter((other) => other !== job)
      const needs = job === "package" ? others : job.startsWith("test") ? ["compile"] : []
      if (!needs.every(satisfied)) continue
      this.jobs.set(job, "running")
      this.start("run", job)
    }
  }
  moves = [
    (app: Pipeline, pick: Pick) => {
      const job = pick([...this.jobs.keys()])
      app.retry(job)
      if (this.jobs.get(job) === "failed") {
        this.jobs.set(job, "waiting")
        this.scan()
      }
      return `retry ${job}`
    },
  ]
  override reply = ({ input }: Call, pick: Pick): Reply => ({
    ok: pick([true, true, true, false]),
    value:
      input === "discover"
        ? pick([[], ["linux"], ["linux", "mac"], ["windows", "mac"], ["windows"]])
        : [],
  })
  settled({ input }: Call, { ok, value }: Reply) {
    this.jobs.set(input as string, ok ? "done" : "failed")
    if (ok)
      for (const platform of value as string[])
        this.jobs.set(`test ${platform}`, platform === "windows" ? "skipped" : "waiting")
    this.scan()
  }
}
export const rules = () => new PipelineRules()
export const services = (world: World): Services => ({
  excluded: ["windows"],
  run: (job, signal) => world.ask("run", job, { signal }),
})
