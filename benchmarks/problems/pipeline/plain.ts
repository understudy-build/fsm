import type { Pipeline, Services, Status } from "./spec.js"

export function create({ excluded, run }: Services): Pipeline {
  const stop = new AbortController()
  const jobs = new Map<string, Status>([
    ["compile", "waiting"],
    ["discover", "waiting"],
    ["package", "waiting"],
  ])

  const satisfied = (job: string) => jobs.get(job) === "done" || jobs.get(job) === "skipped"
  function ready(job: string) {
    if (job === "package")
      return [...jobs.keys()].every((other) => other === job || satisfied(other))
    return !job.startsWith("test ") || satisfied("compile")
  }
  function scan() {
    for (const [job, status] of jobs) if (status === "waiting" && ready(job)) start(job)
  }
  function start(job: string) {
    jobs.set(job, "running")
    run(job, stop.signal).then(
      (platforms) => {
        jobs.set(job, "done")
        // Add the tests before looking for ready jobs, or packaging could start without them.
        for (const platform of platforms)
          jobs.set(`test ${platform}`, excluded.includes(platform) ? "skipped" : "waiting")
        if (!stop.signal.aborted) scan()
      },
      () => jobs.set(job, "failed"),
    )
  }
  scan()

  return {
    retry(job) {
      if (jobs.get(job) !== "failed") return
      jobs.set(job, "waiting")
      scan()
    },
    see: () => Object.fromEntries(jobs),
    stop: () => stop.abort(),
  }
}
