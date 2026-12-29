export type Status = "waiting" | "running" | "done" | "failed" | "skipped"
export type Jobs = Readonly<Record<string, Status>>
export type Services = {
  readonly excluded: readonly string[]
  /** Runs one job. `discover` resolves to platforms, the others to an empty list. */
  run(job: string, signal: AbortSignal): Promise<readonly string[]>
}
export type Pipeline = {
  retry(job: string): void
  /** Jobs are `compile`, `discover`, `package` and one `test <platform>` per platform. */
  see(): Jobs
  stop(): void
}
