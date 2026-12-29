import console from "node:console"

import { setupServer } from "msw/node"
import { vi } from "vitest"

const node = setupServer()

/** Whether a handler learns that the client gave up on its request. */
export const seesAborts = true
export const server = {
  start() {
    // happy-dom prints each abort and error status that a test asks for. It holds Node's console,
    // which Vitest has replaced for the tests.
    vi.spyOn(console, "error").mockImplementation(() => {})
    node.listen({ onUnhandledFrame: "error" })
  },
  stop: () => node.close(),
  use: node.use.bind(node),
  resetHandlers: () => node.resetHandlers(),
}
