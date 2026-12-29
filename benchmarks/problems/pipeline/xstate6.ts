import { createActor, createAsyncLogic, setup, types } from "xstate6"

import type { Jobs, Pipeline, Services } from "./spec.js"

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
    schemas: {
      context: types<{ jobs: Jobs }>(),
      events: {
        retry: types<{ job: string }>(),
        passed: types<{ job: string; platforms: readonly string[] }>(),
        failed: types<{ job: string }>(),
      },
    },
    actors: {
      // A child that fails takes its parent down, so a failure is an output.
      run: createAsyncLogic<readonly string[] | null, string>({
        run: ({ input: job, signal }) => run(job, signal).catch(() => null),
      }),
    },
  }).createMachine({
    context: { jobs: { compile: "waiting", discover: "waiting", package: "waiting" } },
    always: ({ context: { jobs } }, enq) => {
      const next = ready(jobs)
      if (!next.length) return
      for (const job of next)
        enq.subscribeTo(enq.spawn("run", { input: job }), {
          done: (platforms) =>
            platforms ? { type: "passed", job, platforms } : { type: "failed", job },
        })
      const running = Object.fromEntries(next.map((job) => [job, "running" as const]))
      return { context: { jobs: { ...jobs, ...running } } }
    },
    on: {
      retry: ({ context: { jobs }, event: { job } }) =>
        jobs[job] === "failed" ? { context: { jobs: { ...jobs, [job]: "waiting" } } } : undefined,
      passed: ({ context: { jobs }, event: { job, platforms } }) => {
        const tests = platforms.map((platform) => [
          `test ${platform}`,
          excluded.includes(platform) ? "skipped" : "waiting",
        ])
        return { context: { jobs: { ...jobs, [job]: "done", ...Object.fromEntries(tests) } } }
      },
      failed: ({ context: { jobs }, event: { job } }) => ({
        context: { jobs: { ...jobs, [job]: "failed" } },
      }),
    },
  })

  const app = createActor(pipeline).start()
  return {
    retry: (job) => app.trigger.retry({ job }),
    see: () => app.getSnapshot().context.jobs,
    stop: () => void app.stop(),
  }
}
