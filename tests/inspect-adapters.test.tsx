// @vitest-environment happy-dom
import { cleanup, render } from "@testing-library/react"
import { createRoot, flush } from "solid-js"
import { mount, unmount } from "svelte"
import { afterEach, expect, test } from "vitest"
import { effectScope } from "vue"

import * as f from "../src/index.js"
import { explain } from "../src/inspect.js"
import * as react from "../src/react.js"
import * as solid from "../src/solid.js"
import * as svelte from "../src/svelte.js"
import * as vue from "../src/vue.js"
import Inspected from "./Inspected.svelte"

const door = f.machine("open", { open: { close: "closed" }, closed: { open: "open" } })
type Door = f.ActorOf<typeof door>

afterEach(cleanup)

/** What each adapter hands to a component, and how to close it. */
const adapters: Record<string, (app?: Door) => { held: object; close: () => void }> = {
  react(app) {
    const seen: { view?: object } = {}
    function Door() {
      seen.view = app ? react.useActor(app) : react.useMachine(door)
      return null
    }
    const page = render(<Door />)
    return { held: seen.view!, close: () => page.unmount() }
  },
  vue(app) {
    const scope = effectScope()
    const held = scope.run(() => (app ? vue.useActor(app) : vue.useMachine(door)))!
    return { held, close: () => scope.stop() }
  },
  solid(app) {
    const { held, close } = createRoot((close) => ({
      held: app ? solid.useActor(app) : solid.useMachine(door),
      close,
    }))
    flush()
    return { held, close }
  },
  svelte(app) {
    const component = mount(Inspected, {
      target: document.createElement("div"),
      props: { open: () => (app ? svelte.useActor(app) : svelte.useMachine(door)) },
    })
    return { held: component.held, close: () => void unmount(component) }
  },
}

test.for(Object.keys(adapters))("%s: explains what its hooks return", (name) => {
  const owned = adapters[name]!()
  expect(explain(owned.held)).toMatch(/^open for \d+ ms/)
  expect(explain(owned.held, "open")).toContain('"open" would be ignored')

  const app = f.actor(door)
  app.attempt("close")
  const shared = adapters[name]!(app)
  expect(explain(shared.held)).toMatch(/^closed for \d+ ms[^]*close +open → closed/)

  owned.close()
  shared.close()
  app.stop()
})
