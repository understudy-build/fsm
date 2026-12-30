import { beforeEach } from "vitest"

// Every abort and every failed reply creates an error, and their stack traces take a fifth of the
// time. A failure still prints its seed, its path and the smallest case, and a replay outside the
// nightly config has the traces. Vitest sets the limit itself before each file.
beforeEach(() => {
  Error.stackTraceLimit = 0
})
