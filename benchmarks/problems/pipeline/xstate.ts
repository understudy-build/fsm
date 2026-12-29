import { createActor, enqueueActions, fromCallback, setup } from "xstate"

import type { Jobs, Pipeline, Services } from "./spec.js"

type Reply =
  | { type: "passed"; job: string; platforms: readonly string[] }
  | { type: "failed"; job: string }

function ready(jobs: Jobs) {
  const satisfied = (job: string) => jobs[job] === "done" || jobs[job] === "skipped"
  return Object.keys(jobs).filter((job) => {
    if (jobs[job] !== "waiting") return false
    if (job === "package")
      return Object.keys(jobs).every((other) => other === job || satisfied(other))
    return !job.startsWith("test ") || satisfied("compile")
  })
}

export function create({ excluded, run }: Services): Pipeline {
  const pipeline = setup({
    types: {
      context: {} as { jobs: Jobs },
      events: {} as { type: "retry"; job: string } | Reply,
    },
    actors: {
      run: fromCallback<{ type: "none" }, string>(({ input: job, sendBack }) => {
        const work = new AbortController()
        run(job, work.signal).then(
          (platforms) => sendBack({ type: "passed", job, platforms } satisfies Reply),
          () => sendBack({ type: "failed", job } satisfies Reply),
        )
        return () => work.abort()
      }),
    },
    actions: {
      scan: enqueueActions(({ context: { jobs }, enqueue }) => {
        const next = ready(jobs)
        for (const job of next) enqueue.spawnChild("run", { id: job, input: job })
        enqueue.assign({
          jobs: { ...jobs, ...Object.fromEntries(next.map((job) => [job, "running" as const])) },
        })
      }),
    },
  }).createMachine({
    context: { jobs: { compile: "waiting", discover: "waiting", package: "waiting" } },
    entry: "scan",
    on: {
      retry: {
        guard: ({ context, event }) => context.jobs[event.job] === "failed",
        actions: [
          enqueueActions(({ context, event, enqueue }) => {
            enqueue.assign({ jobs: { ...context.jobs, [event.job]: "waiting" } })
          }),
          "scan",
        ],
      },
      passed: {
        actions: [
          enqueueActions(({ context, event: { job, platforms }, enqueue }) => {
            const tests = platforms.map((platform) => [
              `test ${platform}`,
              excluded.includes(platform) ? "skipped" : "waiting",
            ])
            enqueue.stopChild(job)
            enqueue.assign({
              jobs: { ...context.jobs, [job]: "done", ...Object.fromEntries(tests) },
            })
          }),
          "scan",
        ],
      },
      failed: {
        actions: enqueueActions(({ context, event: { job }, enqueue }) => {
          enqueue.stopChild(job)
          enqueue.assign({ jobs: { ...context.jobs, [job]: "failed" } })
        }),
      },
    },
  })

  const app = createActor(pipeline).start()
  return {
    retry: (job) => app.send({ type: "retry", job }),
    see: () => app.getSnapshot().context.jobs,
    stop: () => void app.stop(),
  }
}
