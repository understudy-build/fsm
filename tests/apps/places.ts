import * as f from "@understudy-build/fsm"

// The machine of every app. The page starts it with the city that the server chose.

/** The number of screens whose work runs, which the check reads. */
declare global {
  var screens: number | undefined
}

async function find(city: string): Promise<string> {
  // The check reads the log of the server, where no task may start.
  if (typeof window === "undefined") console.log("A task ran on the server")
  return city === "Lyon" ? "Fourvière" : "Nowhere"
}
function stay(_: unknown, { signal }: { signal: AbortSignal }): Promise<never> {
  globalThis.screens = (globalThis.screens ?? 0) + 1
  signal.addEventListener("abort", () => (globalThis.screens = globalThis.screens! - 1))
  return new Promise(() => {})
}

export const places = f.machine(
  { state: "loading", data: { city: "" } },
  {
    loading: f.on(f.data<{ city: string }>, {
      find: f.run(find, {
        input: "city",
        done: f.to("ready", (_, place) => ({ place, votes: 0 })),
        fail: "failed",
      }),
    }),
    ready: f.on(f.data<{ place: string; votes: number }>, {
      vote: f.stay(({ place, votes }) => ({ place, votes: votes + 1 })),
      visit: f.run(stay, { key: () => 0, done: "failed", fail: "failed" }),
    }),
    failed: {},
  },
)
