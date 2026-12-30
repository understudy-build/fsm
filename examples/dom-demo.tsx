/** @jsxImportSource @understudy-build/fsm/dom */
import { QueryClient } from "@tanstack/query-core"
import { mount } from "@understudy-build/fsm/dom"

import { documents, type Store } from "./auto-save-dom.js"

function memory(account: string, initial: string): Store {
  const files = new Map([["notes", initial]])
  return {
    account,
    async read(id, signal) {
      signal.throwIfAborted()
      return files.get(id) ?? ""
    },
    async write(id, { text, signal }) {
      signal.throwIfAborted()
      files.set(id, text)
    },
  }
}

const client = new QueryClient()
const work = documents({ client, store: memory("work", "Budget") })
const home = documents({ client, store: memory("home", "Recipes") })

function Page() {
  return (
    <main>
      <h1>Shared notebook</h1>
      <p>
        Each account has a document called notes. Pause for 1.5 seconds to save. Reload to reset.
      </p>
      <div class="columns">
        <section aria-label="Work">
          <h2>Work</h2>
          <work.Editor id="notes" />
          <h3>Last saved</h3>
          <work.Preview id="notes" />
        </section>
        <section aria-label="Home">
          <h2>Home</h2>
          <home.Editor id="notes" />
          <h3>Last saved</h3>
          <home.Preview id="notes" />
        </section>
      </div>
    </main>
  )
}

function start() {
  client.mount()
  try {
    return mount(document.body, () => <Page />)
  } catch (error) {
    shutdown()
    throw error
  }
}

function shutdown() {
  client.unmount()
  client.clear()
}

const unmount = start()

export function close() {
  try {
    unmount()
  } finally {
    shutdown()
  }
}
