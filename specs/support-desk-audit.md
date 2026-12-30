# What building Relay taught us about the native renderer

Relay keeps the previous results while a search runs and shows a new ticket's subject before its messages arrive. The [async comparison](./async-rendering.md) found that TanStack Query and a local search machine cover these cases. The renderer gained one lifecycle function, `afterCommit()`, so a component can focus an invalid field as soon as the DOM shows the error.

[Run Relay](../desk/README.md) with `pnpm demo:relay`. The app uses the built package's public exports, the Vite compiler, TanStack Query and Valibot. Its [TypeScript project](../desk/tsconfig.json) removes the repository's paths to library source. The [browser scenarios](../desk/check.mjs) load production assets and exercise a local HTTP server with a fresh data directory per test.

## Put work where it can finish

[The workspace](../desk/workspace.tsx) creates a query client, editing service and outbox per account. Both accounts open at sign-in because either can have queued work from an earlier visit. Only the visible account subscribes to server events. This choice suits two known workspaces. For hundreds of accounts, open the active account and those with saved jobs.

| Change                | What stays alive                                                 | What ends                                                                                        |
| --------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Select another ticket | The account's draft, undo timer, queued saves and cached queries | The previous ticket's dialog, customer card and detail observer                                  |
| Open Reports          | The same account services and event stream                       | The inbox observers and composer subscription                                                    |
| Switch accounts       | Both accounts' clients and delivery actors                       | The old screen and its event stream                                                              |
| Reload                | Saved drafts, original deadlines and message keys                | Browser actors and the in-memory cache                                                           |
| Sign out              | Server tickets and delivered messages                            | Browser workflows, cached private data and the departing profile's local drafts in both accounts |

The [inbox](../desk/inbox.tsx) receives two components, `Tools` and `Composer`, plus read operations. The factories choose which controls the user's role permits. The server independently checks the session and role. [Reports](../desk/reports.tsx) receives the account, query client and count query. It has no dependency on editing or delivery.

The [search field](../desk/search.tsx) owns the text being typed. The URL describes the results on screen. After a 100 ms pause or **Enter**, the field loads the new page through the account’s query client. Only the latest search can update the URL, and only if the agent stayed on the same route. A failed search leaves the previous list and conversation available for work.

The two hardest workflows use different ownership rules.

- [Editing](../desk/edit/saves.ts) serializes writes per ticket. Pending fields overlay the newest server copy in the detail and every cached list. A failed write removes the overlay. Restoring a snapshot from the start of the request would erase intervening updates. Shared [query keys](../desk/keys.ts) keep reads, invalidation and rollback in agreement.
- [Delivery](../desk/delivery/workflow.ts) keeps one workflow per opened ticket. It saves the draft, original deadline, version and message key. The server checks an existing key before checking the version. If the browser loses the acknowledgment, the same request can succeed even though the first attempt advanced the version.

```mermaid
stateDiagram-v2
    [*] --> draft
    draft --> held: Queue
    held --> draft: Undo
    held --> waiting: Deadline reached
    waiting --> draft: Withdraw
    waiting --> sending: Online and retry due
    sending --> draft: Confirmed
    sending --> waiting: Timeout or lost connection
    sending --> conflict: Ticket changed
    conflict --> waiting: Agent accepts newer version
    conflict --> draft: Edit or discard
    sending --> failed: Other rejection
    failed --> waiting: Retry
    failed --> draft: Edit or discard
```

A ticket version covers messages and properties. Even your own change of priority during the undo window can require a review. A closed ticket must be reopened before another reply. Test this policy with users before introducing separate versions for individual fields.

## What changed after building Relay

| Failure                                                                                                                         | Change                                                                                                                                                                                        | Remaining limit                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| A ref captured a changing ticket. Rendering failed after a successful HTTP response, leaving “Opening conversation…” on screen. | The [compiler](../src/compiler/refs.ts) points to captures it can prove, including props passed within a file. [SelectFirst](../desk/inbox.tsx) now takes the same ID as key and prop.        | If only runtime values reveal the capture, the development error names the component and the sources it can trace. |
| A local `function submit()` in the [composer](../desk/delivery/composer.tsx) could not read the current ticket.                 | A function and a `const` arrow now capture the same inputs, including across an `await`.                                                                                                      | Declare reactive handlers before use. The compiler suggests a rewrite for unsupported hoisting or reassignment.    |
| An invalid subject needed focus after validation. A late dialog close could also swallow another Edit click.                    | The [editor](../desk/edit/index.tsx) uses `afterCommit()` to check the field, focuses the trigger before opening, handles Escape immediately and closes on disposal.                          | The callback reads the committed DOM. An independent deferred update or network response can still be pending.     |
| Search briefly showed zero matches between keystrokes.                                                                          | [Search](../desk/search.tsx) keeps the last page until the new list succeeds. A superseded search releases its observer.                                                                      | A pause over 100 ms can start another request. A shared request continues for its other readers.                   |
| Paging offline could display an impossible range. The shortcuts dialog could open inside a hidden drawer.                       | [Pagination](../desk/inbox.tsx) keeps rows only for the same view and search, hides stale ranges and distinguishes offline work. [Shortcuts](../desk/workspace.tsx) lives outside the drawer. | A failed page request shows Retry. Back restores the old page and draft.                                           |

Coverage caught an implicit initial state in Login and a redundant ignore in the outbox. The [browser checks](../desk/check.mjs) also hold requests open to verify what agents can read, click and edit before a response arrives. State coverage alone cannot check those interactions.

Account factories still own editing, delivery and the query cache. The [Reports route](../desk/workspace.tsx) guards its import against disposal and releases its nested mount. Revisit a framework loader when another independent screen needs that behavior.

## Measure when a conversation becomes readable

Returning summaries cut the first 12-row response from 200,454 to 4,550 bytes on the large fixture, a 97.7% reduction. Opening an unseen conversation now costs a separate request. With 80 ms of simulated latency, the median wait for the first message rose from 22.7 to 109.85 ms. The subject appeared after 21.1 ms. The previous build sent 12 complete conversations before the first selection.

Run `pnpm bench:relay` with Chromium installed for the default 48-ticket workspace. Run `pnpm bench:relay --large` for 10,000 tickets in Aster and 80 messages in each of the newest 48 conversations. The large run sets 80 ms of latency on list and detail requests in Chromium with no bandwidth cap. Both runs use temporary storage.

[The benchmark](../desk/measure.mjs) starts a separate Node process and a fresh browser context five times. Each run signs in over HTTP before navigation, opens six unseen conversations with **J**, then revisits them with **K**. It waits for the heading and first message before sending the next key. Chromium reports each element's first paint through Element Timing. The frame check counts animation frames with no ticket heading between selections. It cannot detect every layout shift.

The table reports medians on macOS arm64 with Node 26.12.1 and Chromium 160.0.8195.19. The two large runs used the same fixture and measurement script on the build before the changes and the updated build. The previous build is a historical comparison.

| Measurement                               | Samples per build |    Default | Large, full histories | Large, summaries |
| ----------------------------------------- | ----------------: | ---------: | --------------------: | ---------------: |
| First inbox response                      |                 5 |    4,403 B |             200,454 B |          4,550 B |
| Navigation to heading                     |                 5 |      80 ms |                152 ms |           132 ms |
| Navigation to first message               |                 5 |      96 ms |                152 ms |           236 ms |
| First visit, keydown to heading           |                30 |    20.8 ms |               22.7 ms |          21.1 ms |
| First visit, keydown to first message     |                30 |   38.45 ms |               22.7 ms |        109.85 ms |
| Revisit, keydown to first message         |                30 |    20.7 ms |               22.5 ms |         22.25 ms |
| Server resident memory                    |                 5 | 103.58 MiB |            220.09 MiB |          217 MiB |
| Renderer JavaScript heap after collection |                 5 |   2.67 MiB |              3.89 MiB |         3.81 MiB |

No run recorded a frame without a ticket heading during keyboard navigation. Memory readings follow the twelve selections. Vite estimated 42.82 kB of gzipped JavaScript and 5.44 kB of gzipped CSS for the entry. Reports added 0.68 kB of gzipped JavaScript on first use. The local server serves uncompressed assets.

The service uses one file and synchronous replacement on write. These numbers describe headless Chromium and loopback HTTP on one machine. They do not predict remote network latency, concurrent server capacity or long-session memory growth.

## Limits of this exercise

- The demo profile picker lets anyone select an agent. Production deployment needs an identity provider, account authorization and a shared transactional store.
- The outbox survives reloads in browser storage. A page must be open for delivery to run. Two writing tabs in one profile can overwrite each other's local drafts. Separate browser profiles exercise live server conflicts without sharing draft storage.
- The automated checks cover keyboard navigation, focus, mobile layout and accessible control names in Chromium, Firefox and WebKit. Screen-reader testing and physical touch devices remain unverified.
