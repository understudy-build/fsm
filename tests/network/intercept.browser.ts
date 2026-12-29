import { setupWorker } from "msw/browser"

// Stands in for intercept.ts in a real browser, where a service worker sees the requests.
const worker = setupWorker()

/** The service worker does not pass on that the page gave up on a request. */
export const seesAborts: boolean = false
export const server = {
  // The page also loads its own modules, so requests without a handler go through.
  start: () => worker.start({ quiet: true, onUnhandledFrame: "bypass" }),
  stop: () => worker.stop(),
  use: worker.use.bind(worker),
  resetHandlers: () => worker.resetHandlers(),
}
