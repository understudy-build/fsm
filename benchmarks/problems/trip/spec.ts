export const kinds = ["train", "hotel", "rental"] as const
export type Kind = (typeof kinds)[number]
export type Services = {
  /** Resolves to a reference. The provider can still accept after the signal aborts. */
  reserve(kind: Kind, signal: AbortSignal): Promise<string>
  release(reference: string): Promise<void>
}
export type Trip = {
  book(): void
  cancel(): void
  /** Releases again every reservation whose release failed. */
  retry(): void
  /** `held` lists confirmed references that are not released yet, sorted. */
  see(): {
    state: "idle" | "booking" | "booked" | "cancelling" | "cancelled"
    held: readonly string[]
  }
  stop(): void
}
