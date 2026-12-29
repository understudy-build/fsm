export type Status = "running" | "paused" | "failed" | "done"
export type Services = {
  /** Reports each chunk through `push` and resolves when the file is complete. */
  open(
    request: { id: string; from: number },
    scope: { signal: AbortSignal; push: (bytes: number) => void },
  ): Promise<void>
}
export type Shelf = {
  add(id: string): void
  remove(id: string): void
  pause(id: string): void
  resume(id: string): void
  pauseAll(): void
  see(): Record<string, { status: Status; bytes: number }>
  stop(): void
}
