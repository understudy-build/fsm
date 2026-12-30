# Compose features in a large application

Assemble services once per account so workflows can continue while screens load or unmount.
Each domain supplies its [component factories](./dependency-injection.md) with the operations
they use.

## Keep a reply alive during navigation

In this example, the inbox can queue or undo a reply. Reports can only read its status. Both
accounts use ticket 1042. A five-second timer simulates successful delivery for one ticket per
account.

Use the [native renderer prototype](./rendering-framework.md#run-a-save-and-retry). From a
checkout containing `46b5ebb`, create a disposable copy.

```sh
demo=$(mktemp -d)
git archive 46b5ebb | tar -x -C "$demo"
cd "$demo"
pnpm install --frozen-lockfile
```

Create `examples/reports.tsx`. The module takes a [source](./rendering-framework.md#public-api)
and has no dependency on the inbox or its actor.

```tsx
/** @jsxImportSource @understudy-build/fsm/dom */
import { source, type Source } from "@understudy-build/fsm/dom"

export function reports({ status }: { status: Source<string> }) {
  return function Reports() {
    const current = source(status)
    return <output aria-label="Delivery report">{current}</output>
  }
}
```

Replace `examples/dom-demo.tsx` with this entry point.

```tsx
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

  async function loadReports() {
    const { reports } = await import("./reports.js")
    return reports({ status })
  }

  return { name, Inbox, loadReports, stop: box.stop }
}

const aster = workspace("Aster")
const fern = workspace("Fern")
let generation = 0
let unmount: (() => void) | undefined

async function navigate(account: ReturnType<typeof workspace>, route: "inbox" | "reports") {
  const request = ++generation
  let Body: () => Node
  try {
    Body = route === "inbox" ? account.Inbox : await account.loadReports()
  } catch {
    Body = () => <p role="alert">Report unavailable. Open Reports to retry.</p>
  }
  if (request !== generation) return

  function Page() {
    return (
      <section>
        <button onClick={() => void navigate(aster, "inbox")}>Aster</button>
        <button onClick={() => void navigate(fern, "inbox")}>Fern</button>
        <button onClick={() => void navigate(account, "reports")}>Reports</button>
        <h1>{account.name} · Ticket 1042</h1>
        <Body />
      </section>
    )
  }

  unmount?.()
  unmount = mount(document.body, () => <Page />)
}

void navigate(aster, "inbox")

export function stop() {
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
```

Run `pnpm demo:dom` and open the printed file URL. In Aster, press **Queue reply** and then
**Reports**. The report changes from **held** to **sent** while the inbox is absent. Switch to
**Fern**. Its ticket still reads **idle**. Return to **Aster** to see **sent**.

The demo bundles both modules in one file. The [module loading checks](#what-the-prototypes-established)
use a split ES module build so they can observe which files the browser downloads.

## Assign an owner to every resource

The small demo creates both workspaces up front. The support desk prototype opens an account on
first use and creates a delivery actor only when someone queues a reply.

| Owner       | Owns                                                      | Releases work when                               |
| ----------- | --------------------------------------------------------- | ------------------------------------------------ |
| Application | Query client, navigation, open accounts                   | The application shuts down.                      |
| Account     | Account-bound transport, outbox, drafts, shared summaries | The account signs out or the application closes. |
| Workflow    | One reply, its undo deadline and posting attempt          | Delivery succeeds, fails or is cancelled.        |
| Route       | Selection and filters local to the page                   | A later route replaces it.                       |
| Component   | Query observers, local actors and DOM listeners           | The component leaves its owner's tree.           |

Switching accounts keeps both sessions signed in. Preserve independent deadlines and drafts.
Bind the account before accepting commands. Include it in [cache keys](./dependency-injection.md#keep-reads-and-writes-on-the-same-document)
and address pending work by ticket within that account. A late reply must update its original
account even if another account now shows the same ticket number.

On sign-out, invalidate pending navigation, detach readers, stop the departing workspace and
remove its private cache entries. Keep the shared client available to other accounts. On
application shutdown, invalidate all pending navigation before releasing the workspaces and
client. Cleanup must continue if one release fails.

## Coordinate delivery and closing a ticket

The inbox decides when to close. Delivery owns the deadline and posting attempt. The account
connects them through the contract the inbox needs.

```ts
type Dependencies = {
  flush: (id: number) => Promise<"empty" | "sent" | "cancelled" | "failed">
  markClosed: (id: number) => void
}

export function closing({ flush, markClosed }: Dependencies) {
  const pending = new Set<number>()
  let stopped = false
  return {
    busy: (id: number) => pending.has(id),
    async close(id: number) {
      if (stopped || pending.has(id)) return
      pending.add(id)
      try {
        const outcome = await flush(id)
        if (!stopped && (outcome === "empty" || outcome === "sent")) markClosed(id)
      } finally {
        pending.delete(id)
      }
    },
    stop() {
      stopped = true
    },
  }
}
```

Wire `closing({ flush: delivery.flush, markClosed: api.markClosed })` at account startup. Validate
the ticket before flushing. While `busy(id)` is true, the inbox must block new replies on that
ticket. Other tickets stay usable.

- For a held reply, `flush` ends the undo window and starts posting. For a reply already in
  flight, it returns the same promise. An empty outbox for this ticket resolves to `"empty"`.
- A failed post restores the text for retry. Cancellation and failure both leave the ticket open.
- In the prototype, `markClosed` is a synchronous in-memory update. A remote status write needs
  its own pending state and typed failure result. Retrying that write must not resend a reply
  already accepted.

When two domains need each other's operations, give their shared workflow to the nearest common
owner. For example, an account can supply `flush` to closing and a draft restoration callback to
delivery. Neither feature needs to import the other's components.

## Load domains and screens independently

The shell selects a domain. Each domain selects its own screens and supplies their dependencies.
Keep imports of optional screens inside the loader. Share the downloaded module across accounts
and call its factory with the intended account's services.

```text
Account workspace
├── Outbox tray          ← pending replies and undo across routes
├── Inbox routes
│   └── Ticket           ← ticket reader and reply commands
└── Reporting routes
    └── Delivery report  ← read-only account summary
```

A newer navigation supersedes both success and failure of an older import. Check the request
after the last `await` and before replacing the page. A late import may finish downloading.
It must never start work for a departed account. Keep module initialization and component
factories free of resource acquisition.

Adding a required service to a screen should expose the missing argument at its domain's
factory call. If the domain already owns the service, update that call alone. When the service
is new to the application, also wire it at the boundary that owns its lifetime.

## What the prototypes established

Two separate fixtures used the native prototype at `46b5ebb`. The support desk exercised
delivery and navigation in Chromium. A generated application tested module loading and TypeScript
diagnostics. Use these scenarios as regression cases for the [proposed renderer](./rendering-framework.md#implementation-plan).

| Exercise                                                                                 | Observed result                                                                                                                                                                     |
| ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Queue replies two seconds apart, undo the second from another ticket and switch accounts | The first began posting at its original five-second deadline. The second draft returned to its ticket.                                                                              |
| Reject delivery during close, then retry                                                 | The ticket stayed open with its draft intact. The successful retry posted before close.                                                                                             |
| Delay the Reports import and switch accounts                                             | The late route did not replace the new inbox. Reports later received updates with zero inbox query observers.                                                                       |
| Navigate 100 pages of four generated rows                                                | The DOM element count stayed the same. Two readers observed the selected ticket. Of 101 cached tickets, only the active one remained after the configured 60 seconds of inactivity. |
| Generate ten domains with twenty TSX screens each                                        | All 200 screens type-checked. The first visit fetched one domain and one screen beyond the shell and shared code. A second visit in that domain fetched one more screen.            |
| Require an `audit` function on one generated screen                                      | TypeScript reported one missing argument in that domain's route module.                                                                                                             |

The desk simulated delivery, allowed one pending reply per ticket and generated four rows at a
time from 10,000 IDs per account. The cache test used a controlled clock and a 60-second
`gcTime` chosen for the fixture. The generated screens repeated a small template. These checks
leave production latency, retained memory and type-checking cost unmeasured. Durable delivery
and cross-tab coordination need separate tests.
