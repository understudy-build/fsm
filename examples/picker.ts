import * as f from "@understudy-build/fsm"

/** Search for items of any type and pick one. The search decides what an item is. */
export function createPicker<Item>(search: (query: string) => Promise<Item[]>) {
  const picker = f.machine("closed", {
    closed: { type: "searching" },
    searching: {
      type: f.to("searching"),
      search: f.run(search, { done: "open", fail: "failed" }),
    },
    open: { type: "searching", pick: "picked" },
    picked: f.on(f.data<Item>, { type: "searching" }),
    failed: { type: "searching" },
  })
  return f.actor(picker)
}
