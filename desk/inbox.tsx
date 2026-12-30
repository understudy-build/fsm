import type { QueryClient } from "@tanstack/query-core"
import * as f from "@understudy-build/fsm"
import { afterCommit, machine, source } from "@understudy-build/fsm/dom"
import { query } from "@understudy-build/fsm/query"

import { viewport } from "./browser.ts"
import { pageSize, type Ticket, type Summary, type Filters, type Account } from "./domain.ts"
import type { Api } from "./http.ts"
import { Avatar, Icon } from "./icons.tsx"
import { link, views, type Navigation } from "./routes.ts"
import { searchBox } from "./search.tsx"

const wide = viewport("(min-width: 761px)")
const contact = f.machine("hidden", {
  hidden: { toggle: "visible" },
  visible: { toggle: "hidden" },
})

const time = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" })
const day = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" })
function date(at: number) {
  return new Date(at).toDateString() === new Date().toDateString()
    ? time.format(at)
    : day.format(at)
}
function failure(error: Error | null) {
  return error?.message ?? "Try again in a moment."
}

type Reader = ({ ticket }: { ticket: Ticket }) => Node
type InboxOptions = {
  account: Account
  client: QueryClient
  api: Pick<Api, "list" | "ticket" | "refresh">
  nav: Pick<Navigation, "go" | "get" | "subscribe">
  Composer: Reader
  Tools: Reader
}

export function conversations({ account, client, api, nav, Composer, Tools }: InboxOptions) {
  const Search = searchBox({ client, list: api.list, nav, desktop: wide.get })
  // The row names the conversation at once. Only the ticket's own request can fill it in.
  function Detail({
    id,
    filters,
    row,
  }: {
    id: number
    filters: Filters
    row: Summary | undefined
  }) {
    const detail = query(client, api.ticket(id))
    const ticket = detail.data
    const known = ticket ?? row
    const profile = machine(contact)
    const visible = profile.state === "visible"
    return (
      <div class="thread">
        <header class="subject">
          <div class="thread-bar">
            <a
              data-nav=""
              class="back icon-button"
              aria-label="Back to tickets"
              href={link({ account, screen: "inbox", filters })}
            >
              <Icon name="left" />
            </a>
            <span class="number">#{id}</span>
            {known && <span class={"status " + known.status}>{known.status}</span>}
            <div class="spacer" />
            {known && (
              <button
                class="contact-toggle"
                aria-label={
                  profile.state === "hidden" ? "Customer details" : "Hide customer details"
                }
                aria-expanded={visible}
                onClick={profile.send.toggle}
              >
                <Icon name="info" />
                Customer
              </button>
            )}
          </div>
          {known && <h1>{known.subject}</h1>}
          {ticket && <Tools ticket={ticket} />}
          {known && visible && (
            <div class="contact">
              <Avatar name={known.name} />
              <div>
                <strong>{known.name}</strong> · {known.company}
                <br />
                <a href={"mailto:" + known.email}>{known.email}</a>
              </div>
              <button
                class="icon-button"
                aria-label="Close customer details"
                onClick={profile.send.toggle}
              >
                <Icon name="close" />
              </button>
            </div>
          )}
        </header>
        {ticket ? (
          <>
            <section class="messages" aria-label="Conversation" aria-live="polite">
              {ticket.messages.map((message) => (
                <article key={message.id} class={"message " + message.kind}>
                  <Avatar name={message.author} />
                  <div class="content">
                    <div class="byline">
                      <strong>{message.author}</strong>
                      {message.kind === "note" ? (
                        <small class="note-label">
                          <Icon name="note" />
                          Internal note
                        </small>
                      ) : (
                        <span class="recipient">
                          {message.kind === "customer" ? "to Support" : "to " + ticket.name}
                        </span>
                      )}
                      <span class="spacer" />
                      <time title={new Date(message.at).toLocaleString()}>{date(message.at)}</time>
                    </div>
                    <p>{message.text}</p>
                  </div>
                </article>
              ))}
            </section>
            <div class="reply-slot">
              <Composer ticket={ticket} />
            </div>
          </>
        ) : detail.isError ? (
          <div class="empty" role="alert">
            <h2>Couldn’t open ticket #{id}</h2>
            <p>{failure(detail.error)}</p>
            <button class="secondary" onClick={() => void detail.refetch()}>
              Retry
            </button>
            <a data-nav="" href={link({ account, screen: "inbox", filters })}>
              Return to list
            </a>
          </div>
        ) : (
          <p class="empty" role="status">
            {detail.isPaused ? "Reconnect to open this conversation." : "Opening conversation…"}
          </p>
        )}
      </div>
    )
  }
  // Resolve the first result once. Live reordering must never replace a draft.
  function SelectFirst({ id }: { id: number }) {
    const committed = afterCommit()
    return (
      <p
        class="empty"
        role="status"
        ref={() => {
          const current = nav.get()
          if (current?.screen !== "inbox" || current.id) return
          committed(() => {
            if (nav.get() === current) nav.go({ ...current, id }, { replace: true })
          })
        }}
      >
        Opening conversation…
      </p>
    )
  }
  function Inbox({ filters, id }: { filters: Filters; id: number | undefined }) {
    const list = query(client, {
      ...api.list(filters),
      placeholderData: (previous) =>
        previous?.filters.filter === filters.filter && previous.filters.q === filters.q
          ? previous
          : undefined,
    })
    const updating = list.isPlaceholderData
    const origin = list.data?.filters ?? filters
    const rows = list.data?.items ?? []
    const total = list.data?.total ?? 0
    const title = views.find((view) => view.id === filters.filter)?.title
    const start = (filters.page - 1) * pageSize
    const desktop = source(wide)
    const first = desktop && !updating ? rows[0]?.id : undefined
    const row = rows.find((row) => row.id === id)
    const page = filters.page
    return (
      <div class="inbox" data-open={id !== undefined}>
        <section class="queue" aria-label="Tickets">
          <header class="queue-head">
            <div class="line">
              <h2>{title}</h2>
              {list.data && <span class="total">{total}</span>}
              <div class="spacer" />
              <button
                class="icon-button"
                type="button"
                aria-label="Refresh tickets"
                onClick={() => api.refresh()}
              >
                <Icon name="refresh" />
              </button>
            </div>
            <Search filters={filters} />
          </header>
          <div class="ticket-list" aria-busy={list.isFetching}>
            {list.isError && (
              <div class="empty" role="alert">
                <p>{failure(list.error)}</p>
                <button class="secondary" onClick={() => void list.refetch()}>
                  Retry
                </button>
              </div>
            )}
            {list.isPending && (
              <p class="empty" role="status">
                {list.isPaused ? "Reconnect to load these tickets." : "Loading tickets…"}
              </p>
            )}
            {list.isSuccess && !updating && !rows.length && (
              <div class="empty">
                <Icon name="search" />
                <h3>No matching tickets</h3>
                <a
                  data-nav=""
                  href={link({
                    account,
                    screen: "inbox",
                    filters: { q: "", page: 1, filter: "all" },
                  })}
                >
                  Show inbox
                </a>
              </div>
            )}
            {rows.map((ticket) => (
              <a
                data-nav=""
                class="row"
                key={ticket.id}
                href={link({ account, screen: "inbox", filters: origin, id: ticket.id })}
                aria-current={ticket.id === id ? "page" : undefined}
                aria-label={"#" + ticket.id + " " + ticket.subject}
              >
                <Avatar name={ticket.name} />
                <div class="preview">
                  <div class="line">
                    <strong>{ticket.name}</strong>
                    <time>{date(ticket.updated)}</time>
                  </div>
                  <div class="row-title">
                    {ticket.priority === "urgent" && (
                      <span title="Urgent" class="urgent">
                        <Icon name="flag" />
                      </span>
                    )}
                    {ticket.subject}
                  </div>
                  <p>{ticket.preview}</p>
                </div>
              </a>
            ))}
          </div>
          <footer class="paging">
            {updating && (
              <span role="status">
                {list.isPaused ? "Reconnect to load these tickets." : "Updating tickets…"}
              </span>
            )}
            {!updating && rows.length > 0 && (
              <span>
                {start + 1}–{start + rows.length} of {total}
              </span>
            )}
            <div class="spacer" />
            <button
              class="icon-button"
              disabled={page === 1}
              aria-label="Previous page"
              onClick={() =>
                nav.go({ account, screen: "inbox", filters: { ...filters, page: page - 1 } })
              }
            >
              <Icon name="left" />
            </button>
            <button
              class="icon-button"
              disabled={page * pageSize >= total}
              aria-label="Next page"
              onClick={() =>
                nav.go({ account, screen: "inbox", filters: { ...filters, page: page + 1 } })
              }
            >
              <Icon name="right" />
            </button>
          </footer>
        </section>
        <section class="detail" aria-label="Ticket">
          {id ? (
            <Detail key={id} id={id} filters={filters} row={row} />
          ) : first ? (
            <SelectFirst key={first} id={first} />
          ) : desktop && (list.isPending || updating) ? (
            <p class="empty" role="status">
              {list.isPaused ? "Reconnect to open a conversation." : "Opening conversation…"}
            </p>
          ) : (
            <div class="empty">
              <Icon name="inbox" />
              Select a ticket
            </div>
          )}
        </section>
      </div>
    )
  }
  return Inbox
}
