export type Device = "mic" | "camera"
export type Services = {
  /** Sends one track to the room until the signal aborts. */
  publish(track: string, signal: AbortSignal): void
  /** Records until the signal aborts. */
  record(signal: AbortSignal): void
  /** Opens the system picker. Rejects when the user dismisses it. */
  pick(signal: AbortSignal): Promise<string>
}
export type Meeting = {
  toggle(device: Device): void
  share(): void
  stopShare(): void
  record(): void
  stopRecording(): void
  drop(): void
  reconnect(): void
  /** Tracks are listed as microphone, camera, screen. */
  see(): { online: boolean; tracks: readonly string[]; picking: boolean; recording: boolean }
  stop(): void
}
