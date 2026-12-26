import * as f from "@understudy-build/fsm"

const places = new Map([
  ["Paris", "Eiffel Tower"],
  ["Lyon", "Fourvière"],
])

async function lookup(city: string) {
  return { place: places.get(city) ?? "No match" }
}

export const search = f.machine("idle", {
  idle: { search: "loading" },
  // TypeScript infers { city: string } for loading and search from the selected input.
  loading: {
    search: f.to("loading"),
    lookup: f.run(lookup, { input: "city", done: "ready", fail: "failed" }),
  },
  ready: { search: "loading" }, // TypeScript infers { place: string } from lookup.
  failed: { search: "loading" },
})
