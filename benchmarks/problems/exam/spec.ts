import type { Clock } from "../clock.js"

export type Services = {
  readonly clock: Clock
  /** Plays the listening track. Settles when it ends, for any reason. */
  play(signal: AbortSignal): Promise<void>
}
export const minute = 60_000
export type Exam = {
  /** Moves from reading to listening. */
  listen(): void
  answer(): void
  openHelp(): void
  closeHelp(): void
  /** Submits from writing. */
  submit(): void
  /** `answers` counts the answers given. */
  see(): {
    screen: "reading" | "audio" | "questions" | "writing" | "submitted"
    help: boolean
    answers: number
  }
  stop(): void
}
