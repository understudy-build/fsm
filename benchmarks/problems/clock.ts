export type Clock = {
  readonly now?: number
  readonly schedule: (ms: number, fire: () => void) => () => void
}
