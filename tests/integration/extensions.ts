import * as f from "@understudy-build/fsm"

const build = f.machine("idle", {
  idle: { start: "testing" },
  testing: {
    check: f.batch<number>()(["unit", "api"], {
      done: f.to("ready", (_, results) => ({ results })),
      fail: f.to("failed", (_, failure) => ({ failure })),
    }),
  },
  ready: f.data<{ results: readonly f.Item<string, number>[] }>,
  failed: f.data<{ failure: f.BatchFailure<string> }>,
})
export async function run() {
  const app = f.actor(build, { tasks: { check: async (id) => (id === "api" ? 1 : 2) } })
  const waiting = f.waitFor(app, "ready")
  const job = app.view.send.start!()
  const [{ check }, state] = await Promise.all([job.settled, waiting])
  if (check.status !== "done" || state.data.results.map((item) => item.value).join(",") !== "2,1")
    throw Error("Batch result out of order")
  const stopped = f.waitFor(app, "idle").then(
    () => false,
    (e: unknown) => e instanceof f.Stopped,
  )
  app.stop()
  if (!(await stopped)) throw Error("Missing stop notification")
}
