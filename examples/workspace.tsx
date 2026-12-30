/** @jsxImportSource @understudy-build/fsm/dom */
import * as f from "@understudy-build/fsm"
import { actor, mount, type Source } from "@understudy-build/fsm/dom"

const reply = f.machine("idle", {
  idle: { queue: "held" },
  held: { undo: "idle", deadline: f.after(5_000, "sent") },
  sent: { queue: "held" },
})

function workspace(name: string) {
  const box = f.actor(reply)
  const status: Source<string> = {
    get: () => box.get().state,
    subscribe: (notify) => box.subscribe(() => notify()),
  }

  function Inbox() {
    const view = actor(box)
    const { queue, undo } = view.send
    return (
      <section>
        <output aria-label="Reply">{view.state}</output>
        {queue && <button onClick={queue}>Queue reply</button>}
        {undo && <button onClick={undo}>Undo</button>}
      </section>
    )
  }

  return { name, Inbox, status, stop: box.stop }
}

type Account = ReturnType<typeof workspace>

// Opening a desk owns both account actors. Switching screens replaces only
// the current mount. A slow import must never restore a departed screen.
export function desk(root: Element, load = () => import("./reports.js")) {
  const aster = workspace("Aster")
  const fern = workspace("Fern")
  let generation = 0
  let unmount: (() => void) | undefined

  async function report(account: Account) {
    const request = ++generation
    let route: typeof import("./reports.js")
    try {
      route = await load()
    } catch {
      if (request === generation)
        show(account, () => <p role="alert">Report unavailable. Open Reports to retry.</p>)
      return
    }
    if (request === generation) show(account, route.reports({ status: account.status }))
  }

  function show(account: Account, Body = account.Inbox) {
    generation++
    function Page() {
      return (
        <main>
          <button onClick={() => show(aster)}>Aster</button>
          <button onClick={() => show(fern)}>Fern</button>
          <button onClick={() => void report(account)}>Reports</button>
          <h1>{account.name} · Ticket 1042</h1>
          <Body />
        </main>
      )
    }
    unmount?.()
    unmount = mount(root, () => <Page />)
  }

  function close() {
    generation++
    const errors: unknown[] = []
    for (const release of [unmount, fern.stop, aster.stop]) {
      try {
        release?.()
      } catch (error) {
        errors.push(error)
      }
    }
    if (errors.length) throw new AggregateError(errors, "Workspace cleanup failed")
  }

  try {
    show(aster)
    return close
  } catch (error) {
    close()
    throw error
  }
}
