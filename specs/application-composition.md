# Compose features in a large application

Assemble services once per account so workflows can continue while screens load or unmount.
Each domain supplies its [component factories](./dependency-injection.md) with the operations
they use.

## Keep a reply alive during navigation

In this example, the inbox can queue or undo a reply. Reports can only read its status. Both
accounts use ticket 1042. A five-second timer simulates successful delivery for one ticket per
account.

Run the [desk](../examples/desk.tsx) from the repository root.

```sh
pnpm install --frozen-lockfile
pnpm demo:dom examples/desk.tsx
```

Open the printed file URL. In Aster, press **Queue reply**, then **Reports**. The report
changes from **held** to **sent** while the inbox is absent. Switch to **Fern**. Its ticket
still reads **idle**. Return to **Aster** to see **sent**.

The [workspace](../examples/workspace.tsx) owns the actors and a single mount. Each navigation
advances a counter. The loader checks that counter before it calls a screen factory or shows
a load error. Closing the desk invalidates pending requests and stops both actors.

The [reports module](../examples/reports.tsx) takes a read-only source. It can display delivery
status without importing the inbox or receiving its actions.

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

The offline demo bundles both screens into one file. The [packed consumer](../tests/package/dom.mjs)
builds separate modules, checks that the entry excludes Reports and delays success and failure
across navigation and shutdown.

## Assign an owner to every resource

The small demo creates both workspaces up front. The [support desk](../tests/desk/main.tsx) opens an account on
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

## Run the application checks

Use [Relay](../desk/README.md) to work with persistent tickets over HTTP. Run `pnpm demo:relay`
to try two browser sessions, live changes and offline delivery. Run `pnpm test:relay` to exercise
the production build in Chromium. The [authoring audit](./support-desk-audit.md) covers the
application code required to implement these workflows with the public API.

Use the [multi-ticket desk](../tests/desk/demo.ts) to exercise account and delivery lifetimes.
Run these commands from the repository root with dependencies installed.

```sh
pnpm exec playwright install chromium
pnpm test:desk
pnpm demo:dom tests/desk/demo.ts
```

Open the printed file URL. Queue a reply, select another ticket and use **Undo** in the account
outbox. Return to the original ticket to find the draft. Arm **Fail next reply**, queue it
again and close the ticket. Retry the failed delivery before closing. Switch accounts, then sign
out of one of them. The other account retains its tickets and drafts.

The [Chromium checks](../tests/desk/check.mjs) build the application with the Vite plugin and
intercept module requests in memory. They exercise both the single-file demo and a production
build with separate route chunks. The [scale check](../tests/desk/scale.mjs) generates a fresh
application for each run. The smaller [packed consumer](../tests/package/dom.mjs) also runs under
`pnpm test:package`.

| Exercise                                                                                 | Observed result                                                                                                                                                                     |
| ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Queue replies two seconds apart, undo the second from another ticket and switch accounts | The first began posting at its original five-second deadline. The second draft returned to its ticket.                                                                              |
| Sign out while a close or route is pending                                               | The workspace stops, only its private queries leave the shared cache and a late import cannot restore it.                                                                           |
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

## Measure an edit across 200 screens

Run `pnpm bench:dev` with Chromium installed. The [development benchmark](../tests/desk/dev.mjs)
starts three fresh Vite servers and edits one screen seven times per server. It checks the
visible text after each hot update and requests a cached sibling to count unnecessary rebuilds.
An edit to this screen should leave that sibling cached.

The medians separate time to the first visible screen, time from Vite's file notification to
the updated transform, and time from the file write to the browser update. The last interval
includes the file watcher. Heap and resident memory deltas cover the Node process after garbage
collection. The browser and TypeScript service run in separate processes.
