// Optional local experiment. This script reads sibling implementations.
import assert from "node:assert/strict"
import { resolve } from "node:path"
import { setImmediate } from "node:timers/promises"
import { test } from "node:test"
import { build } from "esbuild"

const siblings = process.env.FSM_PROJECTS ?? ".."
const result = await build({
  stdin: {
    contents: `
      export {actor as mini} from ${JSON.stringify(resolve(siblings, "mini-fsm/src/index.ts"))}
      export {autoSaveMachine} from ${JSON.stringify(resolve(siblings, "blog/src/components/demos/StateMachine/autoSaveMachine.ts"))}
      export {createAutoSave as turn} from ${JSON.stringify(resolve(siblings, "turn-v1/examples/mini-fsm/auto-save.ts"))}
      export {autoSave} from "./examples/auto-save.ts"
      export {run} from ${JSON.stringify(resolve(siblings, "turn-v2/src/index.ts"))}
      export {search} from ${JSON.stringify(resolve(siblings, "turn-v2/examples/search.ts"))}
      export {race} from ${JSON.stringify(resolve(siblings, "waystate/examples/race.ts"))}
      export {searchBox} from "./examples/search.ts"
    `,
    resolveDir: process.cwd(),
  },
  alias: { "@understudy-build/mini-fsm": resolve(siblings, "mini-fsm/src/index.ts") },
  format: "esm",
  platform: "node",
  bundle: true,
  write: false,
})
const { mini, autoSaveMachine, turn, autoSave, run, search, race, searchBox } = await import(
  "data:text/javascript;base64," + Buffer.from(result.outputFiles[0].contents).toString("base64")
)
const implementations = {
  "mini-fsm": (save) => mini(autoSaveMachine, { deps: { save } }),
  "turn-v1": turn,
  prototype: autoSave,
}
for (const [name, create] of Object.entries(implementations)) {
  test(name + " with an in-flight save, queued edit and unmount", async ({ mock }) => {
    mock.timers.enable({ apis: ["setTimeout"] })
    const writes = []
    const actor = create((draft, signal) => {
      const result = Promise.withResolvers()
      writes.push({ draft, signal, result })
      return result.promise
    })
    const leave = actor.subscribe(() => {})
    const send = actor.attempt ?? actor.send
    send({ _tag: "edit", draft: "A" })
    mock.timers.tick(1500)
    send({ _tag: "edit", draft: "B" })
    leave()
    const aborted = writes[0].signal.aborted
    writes[0].result.resolve()
    await setImmediate()
    const atRest = actor.get()
    assert.equal(writes.length, 1)
    actor.subscribe(() => {})
    if (aborted) {
      writes[1].result.resolve()
      await setImmediate()
    }
    const calls = writes.map((w) => w.draft)
    assert.equal(aborted, name === "turn-v1")
    assert.equal(atRest.current, aborted ? "A" : "B")
    assert.deepEqual(calls, aborted ? ["A", "A", "B"] : ["A", "B"])
    console.log({ name, aborted, atRest, calls })
    actor.stop()
  })
}

test("cancel and repeat the same request, then deliver the first reply", async () => {
  const way = race()
  assert.equal(way.first().status, "stale")
  assert.equal(way.second().status, "ok")
  assert.equal(way.getSnapshot().data.body, "New story")
  way.stop()

  const store = run(search)
  const first = store.current.send.search("story").snapshot
  first.send.cancel()
  const second = store.current.send.search("story").snapshot
  assert.equal(first.send.resolve(["Old story"]).code, "stale")
  assert.equal(second.send.resolve(["New story"]).ok, true)
  assert.deepEqual(store.current.data.results, ["New story"])
  store.stop()

  const requests = []
  const box = searchBox(
    () => {
      const request = Promise.withResolvers()
      requests.push(request)
      return request.promise
    },
    () => {},
  ).start()
  box.at("idle").search({ query: "story" })
  const cancel = box.at("loading").cancel
  cancel()
  box.at("idle").search({ query: "story" })
  assert.equal(cancel()._tag, "stale")
  requests[0].resolve(["Old story"])
  requests[1].resolve(["New story"])
  await setImmediate()
  assert.deepEqual(box.get().hits, ["New story"])
  box.stop()
})
