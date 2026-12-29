import * as f from "@understudy-build/fsm"
import { watch } from "@understudy-build/fsm/activities"

import type { Jobs, Pipeline, Services } from "./spec.js"

type Release = { jobs: Jobs; excluded: readonly string[] }

function scan(jobs: Jobs): Jobs {
  const satisfied = (job: string) => jobs[job] === "done" || jobs[job] === "skipped"
  function ready(job: string) {
    if (job === "package")
      return Object.keys(jobs).every((other) => other === job || satisfied(other))
    return !job.startsWith("test ") || satisfied("compile")
  }
  return Object.fromEntries(
    Object.entries(jobs).map(([job, status]) => [
      job,
      status === "waiting" && ready(job) ? "running" : status,
    ]),
  )
}

const pipeline = f.machine(
  { state: "open", data: { jobs: {}, excluded: [] } },
  {
    open: f.on(f.data<Release>, {
      retry: f.stay(({ jobs, excluded }, job: string) =>
        jobs[job] === "failed"
          ? { jobs: scan({ ...jobs, [job]: "waiting" }), excluded }
          : f.refuse("not failed"),
      ),
      run: watch<readonly string[]>()(
        ({ jobs }: Release) => Object.keys(jobs).filter((job) => jobs[job] === "running"),
        {
          each: f.stay(({ jobs, excluded }, { id, value: platforms }) => {
            const tests = platforms.map((platform) => [
              `test ${platform}`,
              excluded.includes(platform) ? "skipped" : "waiting",
            ])
            return { jobs: scan({ ...jobs, [id]: "done", ...Object.fromEntries(tests) }), excluded }
          }),
          fail: f.stay(({ jobs, excluded }, { id }) => ({
            jobs: { ...jobs, [id]: "failed" as const },
            excluded,
          })),
        },
      ),
    }),
  },
)

export function create({ excluded, run }: Services): Pipeline {
  const app = f.actor(pipeline, {
    initial: {
      state: "open",
      data: {
        jobs: scan({ compile: "waiting", discover: "waiting", package: "waiting" }),
        excluded,
      },
    },
    watch: { run: (job, { signal, push, fail }) => void run(job, signal).then(push, fail) },
  })
  return {
    retry: (job) => void app.view.send.retry(job),
    see: () => app.get().data.jobs,
    stop: () => app.stop(),
  }
}
