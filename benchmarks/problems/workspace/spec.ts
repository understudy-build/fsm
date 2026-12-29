import type { Clock } from "../clock.js"

export type Services = {
  readonly clock: Clock
  /** Asks a window to close. Resolves to false when it refuses, and rejects when it fails to answer. */
  close(id: string, signal: AbortSignal): Promise<boolean>
  /** Ends a window that did not answer in time. */
  kill(id: string): void
}
export const limit = 10_000
export type Workspace = {
  open(id: string): void
  quit(): void
  /** `windows` lists open windows in the order they were opened. */
  see(): { state: "running" | "quitting" | "exited"; windows: readonly string[] }
  stop(): void
}
