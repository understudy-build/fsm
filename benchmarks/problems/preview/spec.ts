export type Services = {
  /** Runs one revision. Calls `ready` once it can serve, and rejects when the process crashes. */
  serve(revision: number, scope: { signal: AbortSignal; ready: () => void }): Promise<never>
}
export type Preview = {
  /** Builds the next revision, starting from 1. */
  build(): void
  /** `building` lists revisions from oldest to newest. `crashed` is the last revision that failed. */
  see(): { current: number | null; building: readonly number[]; crashed: number | null }
  stop(): void
}
