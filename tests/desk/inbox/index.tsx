/** @jsxImportSource @understudy-build/fsm/dom */
import * as f from "@understudy-build/fsm"
import { machine, source } from "@understudy-build/fsm/dom"
import { query } from "@understudy-build/fsm/query"

import { first, total } from "../sample.js"
import type { openAccount } from "./account.js"

const selection = f.machine(
  { state: "open", data: first },
  {
    open: f.on(f.data<number>, { select: f.stay() }),
  },
)
const size = 4
type Dependencies = ReturnType<typeof openAccount>["inbox"]
type Props = { id: number }
export function inbox({ client, detail, row, ticket, edit, queue, close, undo }: Dependencies) {
  function Row({ id, active, select }: Props & { active: boolean; select: (id: number) => void }) {
    const item = ticket(id)
    const snapshot = source(row(id))
    return (
      <button class="ticket" aria-pressed={active} onClick={() => select(id)}>
        <span class="line">
          <strong>{item.name}</strong>
          <small>#{id}</small>
        </span>
        <span class="subject">{item.subject}</span>
        {snapshot.phase !== "open" && (
          <span class="flag" aria-label={snapshot.phase} title={snapshot.phase}>
            ●
          </span>
        )}
      </button>
    )
  }
  function Header({ id }: Props) {
    const data = query(client, detail(id))
    const snapshot = source(row(id))
    return (
      <div class="line header">
        <strong>{data.data?.subject ?? "Opening…"}</strong>
        <span class={snapshot.phase === "failed" ? "badge failure" : "badge"}>
          {snapshot.phase}
        </span>
      </div>
    )
  }
  function Conversation({ id }: Props) {
    const data = query(client, detail(id))
    const snapshot = source(row(id))
    return (
      <section aria-label="Conversation" class="conversation">
        <Header id={id} />
        <div class="person">
          <strong>{data.data?.name}</strong> · #{id}
        </div>
        <p class="request">{data.data?.request}</p>
        {snapshot.last && <p class="sent">You · {snapshot.last}</p>}
        {snapshot.phase === "failed" && (
          <p role="alert">Delivery failed. Draft restored. Ticket open.</p>
        )}
        {snapshot.phase !== "closed" && (
          <div class="compose">
            <textarea
              aria-label="Reply"
              disabled={snapshot.locked}
              placeholder="Write a reply"
              rows={2}
              value={snapshot.text}
              onInput={(e) => edit(id, e.currentTarget.value)}
            />
            <div class="controls">
              <button class="action" disabled={!snapshot.canClose} onClick={() => void close(id)}>
                Close ticket
              </button>
              {snapshot.phase === "held" ? (
                <button class="primary" onClick={() => undo(id)}>
                  Undo reply
                </button>
              ) : (
                <button
                  class="primary"
                  disabled={snapshot.locked || !snapshot.text.trim()}
                  onClick={() => queue(id)}
                >
                  {snapshot.phase === "failed" ? "Retry reply" : "Queue reply"}
                </button>
              )}
            </div>
          </div>
        )}
        {snapshot.phase === "closed" && <p class="done">Conversation closed</p>}
      </section>
    )
  }
  function Inbox() {
    const view = machine(selection)
    const id = view.data
    const start = first + Math.floor((id - first) / size) * size
    const page = Array.from({ length: size }, (_, i) => ({ id: start + i }))
    const { select } = view.send
    return (
      <div class="split">
        <nav class="list" aria-label="Conversations">
          {page.map((ticket) => (
            <Row key={ticket.id} id={ticket.id} active={id === ticket.id} select={select} />
          ))}
          <div class="pager">
            <button
              aria-label="Previous page"
              disabled={start === first}
              onClick={() => select(start - size)}
            >
              ‹
            </button>
            <span>
              {start - first + 1}–{start - first + size} of {total.toLocaleString("en-US")}
            </span>
            <button
              aria-label="Next page"
              disabled={start + size >= first + total}
              onClick={() => select(start + size)}
            >
              ›
            </button>
          </div>
        </nav>
        <Conversation key={id} id={id} />
      </div>
    )
  }
  return Inbox
}
