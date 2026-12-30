# Keep the previous screen while the next one loads

Use TanStack Query's `keepPreviousData` for Relay's list and render each region as its response
arrives. Do not add a transition API to the renderer. Holding a whole route until every response
arrives took about 75 lines of application code, delayed the faster response and still needed
every per-region loading state for the Back button.

## Run the comparison

Run these commands from the repository root.

```sh
pnpm exec vitest run tests/async
pnpm build
node scripts/dom.mjs tests/async/demo.tsx
```

Open the printed file URL. Three copies of a small desk have separate caches. The list takes
1.5 s and a conversation 0.6 s. Press **Next page**, **Refund** or **Open escalation** in each
copy, or search for `fail` to reject the list.

[The desk](../tests/async/desk.tsx) renders the same list and conversation in three modes.

- `plain` changes the route at once and queries the new keys, as Relay originally did.
- `kept` adds `placeholderData: keepPreviousData` to the list query.
- `held` puts the next route in a local machine, loads the list and conversation, then changes
  the route. A `QueryObserver` holds each request so that leaving aborts it.

[The checks](../tests/async/desk.test.tsx) render all three through the public DOM and query
modules. The test decides when each intercepted HTTP response arrives.

## What the user sees

| Situation                              | `plain`                                      | `kept`                                   | `held`                                      |
| -------------------------------------- | -------------------------------------------- | ---------------------------------------- | ------------------------------------------- |
| Slow search or page                    | New address, empty list                      | New address, old rows marked as updating | Old address and rows, with Cancel           |
| Next pressed twice                     | Next is disabled until the total returns     | Page 3, page 2 aborted                   | Page 3, page 2 aborted                      |
| Slow conversation, row already in list | New subject, no Reply until the text arrives | Same as `plain`                          | Old conversation, still open for replies    |
| New list and conversation, one slow    | Each appears on arrival                      | Each appears on arrival                  | Neither appears until both arrive           |
| List fails                             | Error at the new address, conversation stays | Same as `plain`. The old rows disappear  | Old page stays, with Retry and Dismiss      |
| Conversation fails                     | Error in the conversation, new list stays    | Same as `plain`                          | Old page stays, even though the list loaded |
| User backs out                         | Back aborts and shows the cached page        | Same as `plain`                          | Cancel aborts. The address never changed    |
| Row chosen while a page loads          | One request for the page                     | One request for the page                 | The page request is aborted and sent again  |
| Desk closes                            | Requests abort                               | Requests abort                           | Requests abort and no navigation follows    |

`keepPreviousData` works through the existing `query()` binding without a runtime change.

With `held`, a failed navigation leaves the old page usable. Three costs make that tradeoff hard to justify for Relay.

- The slowest response sets the wait for the whole page.
- Back changes the browser's address before the application can load anything. A held screen
  therefore still needs the loading and error states of the direct one.
- Each new destination restarts the machine's task. Requests shared by the old and new
  destinations are dropped and repeated unless the application transfers them.

## What Relay uses

[Pagination](../desk/inbox.tsx) changes the URL immediately. A scoped `placeholderData`
callback keeps rows only when the view and search term match. Until the page arrives,
the footer reports progress and the list has no automatic selection. Each retained row
links to the page that supplied it. Switching to Closed clears the open tickets immediately.

[Search](../desk/search.tsx) waits for the list before publishing the new URL. That keeps
the previous page usable if the search fails. The search owns a temporary `QueryObserver`
so changing the text or leaving the route releases its request. Query cancels the fetch
when the last observer leaves. Calling `client.cancelQueries` would cancel it for every reader.

The conversation shows its new subject from the list summary while it loads. Only the matching
detail response can supply messages and the reply form. Reusing the previous conversation as
placeholder data could put one customer's messages under another customer's name.

Reconsider a shared helper when a second workflow must keep a whole page after a failed load.

## Limits

The experiment uses an in-memory route. The Back check changes that route from outside the
screen and does not exercise `popstate`. The checks run in happy-dom. The delays in the demo are
illustrative, so this comparison makes no performance claim.
