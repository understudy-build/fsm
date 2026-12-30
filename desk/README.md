# Relay support desk

Relay uses the native FSM renderer to edit shared tickets and deliver replies across navigation, reloads and network interruptions. It runs on your machine with a local HTTP service and two sample workspaces.

From the repository root, use Node 24.11 or newer and pnpm.

```sh
pnpm install --frozen-lockfile
pnpm demo:relay
```

Open the printed URL, normally `http://127.0.0.1:4173`. Choose **Maya Chen** to edit tickets or **Alex Reed** to read them. The server checks the role on every write. Anyone with access to this demo can choose either profile. Use fictional data and keep the server on loopback.

## Try a conversation

1. Open Aster ticket **#1042**. Type a reply, switch to **Internal note**, then switch back. Each field keeps its own text.
2. Choose **Send reply** and open **Outbox**. Use **Undo** within five seconds to return the message to drafts. Switching workspaces or reloading preserves the deadline.
3. Switch to **Fern**. Its ticket **#1042** belongs to another customer. Return to Aster to continue the reply.
4. Open **Reports** and choose a view. Share the resulting URL to preserve the workspace, view, search, page and selected ticket.

Press **/** to search, **J** or **K** to move through a page, **Ctrl+Enter** or **⌘+Enter** to submit, and **?** for shortcuts. **Esc** closes a dialog. On a phone, use **Back to tickets** and **Open navigation**.

## Try two agents

Open the same ticket in a separate browser profile or private window. Sign in as Maya in both. Open **Edit ticket** in the first window and change the subject. Save another subject in the second window. The first editor keeps your text and shows the latest value. Save to review the conflict, then choose **Use latest** or save again to replace that value.

The two profiles have independent draft stores. Tabs in the same profile share a session and local storage. Use one writing tab per profile. Concurrent tabs can overwrite each other's local drafts.

## Interrupt a send

With a ticket already open, disconnect the browser, send a reply and wait for the **Offline** notice in the outbox. Reconnect to send it. If the ticket changed, review the conversation before choosing **Send anyway**. Reopen a closed ticket first.

The browser needs the server to load the app. A queued send resumes on the next signed-in visit if you close the page. A retry uses the original message key. Editing an unconfirmed send creates a new key, so check the conversation first.

The server records replies in the conversation. It does not send email.

## Storage and reset

- One server process owns `artifacts/relay-data/desk.json`. It stores sessions and tickets. Restarting the process preserves both workspaces.
- Drafts and queued messages live in browser storage by workspace and identity. Sign out to clear them. If storage is unavailable, keep the page open until delivery finishes.
- To start over, sign out, stop the server, move the data file aside and run `pnpm demo:relay` again. The server seeds 48 tickets per workspace.

## Check the app

```sh
pnpm exec playwright install chromium
pnpm test:relay
pnpm bench:relay
pnpm bench:relay --large
```

The large run gives Aster 10,000 tickets, puts 80 messages in each of the newest 48 conversations and adds 80 ms of Chromium network latency to ticket requests. Compare `inboxBytes` with the time to open a conversation for the first time. `emptyFrames` counts animation frames with no ticket heading during keyboard navigation.

The tests default to Chromium. To run the same scenarios in the other CI browsers, install them with `pnpm exec playwright install firefox webkit` and use `RELAY_BROWSER=firefox pnpm test:relay` or `RELAY_BROWSER=webkit pnpm test:relay`.

Both the test and benchmark commands build the library and type-check the app against its public declarations. The tests and benchmark use temporary storage and ephemeral ports. See the [authoring audit](../specs/support-desk-audit.md) for the design decisions, measured costs and remaining limitations.
