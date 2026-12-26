# Examples

The package includes the [example source files](../examples) in `node_modules/@understudy-build/fsm/examples/`. Copy the files you need into your app. Keep sibling files together and leave the `.js` suffix on relative imports in TypeScript. The examples use the same public imports as your app.

## Try a search

Copy [`city.ts`](../examples/city.ts) beside this snippet. The lookup runs locally. Selecting `input: "city"` lets the caller send a record while the service receives a string.

```ts
import * as f from "@understudy-build/fsm"

import { search } from "./city.js"

const app = f.actor(search)
const result = await app.view.send.search({ city: "Lyon" }).tasks.lookup
if (result.status === "done") console.log(result.value.place) // Fourvière
app.stop()
```

## Requests and workflows

| Goal                                                      | Files                                                                                         |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Report progress, reject invalid searches and emit outputs | [search.ts](../examples/search.ts)                                                            |
| Infer the selected item from a generic search function    | [picker.ts](../examples/picker.ts)                                                            |
| Keep partial results from concurrent requests             | [account.ts](../examples/account.ts)                                                          |
| Follow a payment through confirmation and a timeout       | [payment.ts](../examples/payment.ts) (Valibot)                                                |
| Give each visible game its own subscription               | [scoreboards.ts](../examples/scoreboards.ts)                                                  |
| Race a price quote against a deadline                     | [quote.ts](../examples/quote.ts) and [simulation](testing.md#simulate-timing-and-child-trees) |
| Reproduce an ordering bug between listeners               | [release.ts](../examples/release.ts) and [interleaving](testing.md#compare-callback-orders)   |

## Forms and editors

Install `valibot` for the auto-save machine or `zod@4` for the React form.

| Goal                                                                     | Files                                                                                                                                                                                                    |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Keep a draft after validation or a save fails                            | [post-form.tsx](../examples/post-form.tsx)                                                                                                                                                               |
| Debounce edits and save the newest draft after an in-flight write        | [auto-save.ts](../examples/auto-save.ts)                                                                                                                                                                 |
| Connect auto-save to an HTTP endpoint in React                           | [auto-save-react.tsx](../examples/auto-save-react.tsx), [auto-save-http.ts](../examples/auto-save-http.ts) and [auto-save.ts](../examples/auto-save.ts)                                                  |
| Preserve a draft across preview and editing                              | [editor.ts](../examples/editor.ts) and [auto-save.ts](../examples/auto-save.ts). For React, add [editor-react.tsx](../examples/editor-react.tsx) and [auto-save-http.ts](../examples/auto-save-http.ts). |
| Reconcile writes when the server may have saved a request that timed out | [documents.ts](../examples/documents.ts)                                                                                                                                                                 |

## Composition

| Goal                                                       | Files                                                                                           |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Share events across nested player states                   | [player.ts](../examples/player.ts)                                                              |
| Update playback and controls together                      | [overlay.ts](../examples/overlay.ts)                                                            |
| Attach media events and show controls only during playback | [video.ts](../examples/video.ts) and [video-react.tsx](../examples/video-react.tsx)             |
| Return an approval from a child to its parent              | [checkout.ts](../examples/checkout.ts)                                                          |
| Wait for two children and restore a partial join           | [socket.ts](../examples/socket.ts) and [socket-store.ts](../examples/socket-store.ts) (Valibot) |

See the [framework guide](frameworks.md) for standalone React, Vue, Svelte and Solid components.
