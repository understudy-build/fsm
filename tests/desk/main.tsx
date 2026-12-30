/** @jsxImportSource @understudy-build/fsm/dom */
import { QueryClient } from "@tanstack/query-core"
import { mount, source } from "@understudy-build/fsm/dom"

import { tray } from "./delivery/tray.js"
import { openAccount, type AccountApi } from "./inbox/account.js"
import { inbox } from "./inbox/index.js"
import { release } from "./release.js"
import { accounts, sample, type Account } from "./sample.js"

type Route = "inbox" | "reports"

function workspace(client: QueryClient, api: AccountApi) {
  const session = openAccount({ client, api })
  function Faults() {
    const armed = source(session.faults.armed)
    return (
      <button class="fault" aria-pressed={armed} onClick={session.faults.toggle}>
        {armed ? "Failure armed" : "Fail next reply"}
      </button>
    )
  }
  return {
    Inbox: inbox(session.inbox),
    Tray: tray(session.tray),
    Faults,
    summary: session.reports,
    stop: session.stop,
  }
}

export function start(root: Element, connect: (account: Account) => AccountApi = sample) {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 60_000 } } })
  client.mount()
  const sessions = new Map<Account, ReturnType<typeof workspace>>()
  let generation = 0
  let remove: (() => void) | undefined
  let stopped = false

  function detach() {
    const unmount = remove
    remove = undefined
    unmount?.()
  }

  function signOut(account: Account) {
    generation++
    const leaving = sessions.get(account)
    if (!leaving) return
    sessions.delete(account)
    try {
      release([detach, leaving.stop])
    } finally {
      const next = sessions.keys().next()
      if (next.done) {
        remove = mount(root, () => (
          <nav class="desk" aria-label="Sign in">
            {accounts.map((name) => (
              <button key={name} onClick={() => void navigate(name, "inbox")}>
                Sign in to {name}
              </button>
            ))}
          </nav>
        ))
      } else void navigate(next.value, "inbox")
    }
  }

  async function navigate(account: Account, route: Route) {
    if (stopped) return
    const visit = ++generation
    let report: typeof import("./reports/index.js") | undefined
    if (route === "reports") {
      try {
        report = await import("./reports/index.js")
      } catch {
        // A failed module fetch may stay cached until the next page load.
      }
      if (visit !== generation) return
    }

    const current = sessions.get(account) ?? workspace(client, connect(account))
    sessions.set(account, current)
    const { Tray, Inbox, Faults } = current
    function Unavailable() {
      return <p role="alert">Reports unavailable. Reload the page to retry.</p>
    }
    const Body = route === "inbox" ? Inbox : (report?.reports(current.summary) ?? Unavailable)
    function Page() {
      return (
        <div class="desk">
          <header class="bar">
            <nav aria-label="Account" class="accounts">
              {accounts.map((name) => (
                <button
                  key={name}
                  aria-pressed={account === name}
                  onClick={() => void navigate(name, route)}
                >
                  {name}
                </button>
              ))}
            </nav>
            <nav aria-label="Screens" class="tabs">
              <button
                aria-pressed={route === "inbox"}
                onClick={() => void navigate(account, "inbox")}
              >
                Inbox
              </button>
              <button
                aria-pressed={route === "reports"}
                onClick={() => void navigate(account, "reports")}
              >
                Reports
              </button>
            </nav>
            <button onClick={() => signOut(account)}>Sign out</button>
          </header>
          <Body />
          <Tray />
          <footer class="line">
            <small>Five seconds to undo · simulated delivery</small>
            <Faults />
          </footer>
        </div>
      )
    }
    detach()
    remove = mount(root, () => <Page />)
  }

  void navigate("Aster", "inbox")
  return {
    client,
    stop() {
      if (stopped) return
      stopped = true
      generation++
      const stops = Array.from(sessions.values(), (session) => session.stop)
      sessions.clear()
      release([detach, ...stops, () => client.unmount(), () => client.clear()])
    },
  }
}
