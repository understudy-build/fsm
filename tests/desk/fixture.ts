import { start } from "./main.js"
import { sample, type Account } from "./sample.js"

// The test owns the history so it can observe work that escapes sign-out or shutdown.
export function run(root: Element) {
  const history: { account: Account; events: string[] }[] = []
  const desk = start(root, (account) => {
    const events: string[] = []
    history.push({ account, events })
    return sample(account, (event) => events.push(event))
  })
  const cache = desk.client.getQueryCache()
  return {
    stop: desk.stop,
    history,
    queries: () =>
      cache.getAll().map((query) => ({
        key: query.queryKey,
        readers: query.getObserversCount(),
      })),
    failRelease() {
      const unsubscribe = cache.subscribe((event) => {
        if (event.type === "removed") {
          unsubscribe()
          throw new Error("Cache listener failed")
        }
      })
    },
  }
}
