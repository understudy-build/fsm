export type Place = { readonly project: string; readonly field: string }
export type Services = {
  /** Resolves to true when the account also needs a code. */
  signIn(account: string, signal: AbortSignal): Promise<boolean>
  /** Resolves to false when the code is wrong. */
  verify(code: string, signal: AbortSignal): Promise<boolean>
}
export type Session = {
  open(place: Place): void
  close(): void
  edit(text: string): void
  expire(): void
  password(account: string): void
  code(code: string): void
  cancel(): void
  /** `account` is null while signed out. `busy` is true during a request. */
  see(): {
    screen: "projects" | "editing" | "password" | "code"
    account: string | null
    place: Place | null
    draft: string | null
    busy: boolean
  }
  stop(): void
}
export const firstAccount = "ann"
