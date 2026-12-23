import * as f from "../src/index.js"

/** Search for items of any type and pick one. The search decides what an item is. */
export function createPicker<Item>(search: (query: string) => Promise<Item[]>) {
  const picker = f.machine("closed", {
    closed: { type: "searching" },
    searching: f.state<string>()({
      type: f.to("searching"),
      search: f.task<Item[]>()({ done: "open", fail: "failed" }),
    }),
    open: f.state<Item[]>()({ type: "searching", pick: "picked" }),
    picked: f.state<Item>()({ type: "searching" }),
    failed: { type: "searching" },
  })
  return f.actor(picker, { tasks: { search } })
}
