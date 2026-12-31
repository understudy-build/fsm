import * as f from "../src/index.js"
import * as r from "../src/resources.js"

// @ts-expect-error the call name comes first
f.start(undefined, "focus")

type Editor = { state: { idle: void; editing: void }; event: { edit: void } }
const field = r.resource("field", f.data<{ focus(): void }>)
const editing = { focus: r.call(field)((field) => field.focus()) }
const edit = f.machine<Editor>()({
  initial: "idle",
  states: {
    idle: { edit: f.to("editing", () => f.start("focus", undefined)) },
    editing,
  },
})
f.actor(edit, { resources: { field: r.slot({ focus() {} }) } })
// @ts-expect-error a contract cannot waive the required supply
f.actor(edit)
f.machine<Editor>()({
  initial: "idle",
  states: {
    // @ts-expect-error misspelled call, even on a machine with explicit events
    idle: { edit: f.to("editing", () => f.start("foucs", undefined)) },
    editing,
  },
})

const player = r.resource("player", f.data<{ play(): Promise<void> }>)
const playback = f.machine("starting", {
  starting: {
    begin: r.run(player)((player) => player.play(), { done: "playing", fail: "blocked" }),
  },
  playing: {},
  blocked: {},
})
const resources = { player: r.slot({ play: async () => {} }) }
f.actor(playback, { resources })
// @ts-expect-error a borrowed service is supplied through resources alone
f.actor(playback, { resources, tasks: { begin: async () => {} } })
