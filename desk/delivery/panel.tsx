import { actor, source } from "@understudy-build/fsm/dom"

import type { Account, User } from "../domain.ts"
import { Icon } from "../icons.tsx"
import { link } from "../routes.ts"
import type { Outbox } from "./outbox.ts"
import { Status } from "./status.tsx"

type Options = Pick<Outbox, "open" | "pending" | "storage" | "online"> & {
  account: Account
  user: User
}

export function panel({ open, pending, storage, online, account, user }: Options) {
  const agent = user.role === "agent"

  function Message({ id }: { id: number }) {
    // The list drops a message once it is a draft again or delivered.
    const view = actor(open(id))
    const job = view.state === "draft" ? undefined : view.data
    const { withdraw, retry, discard } = view.send
    const certain = (view.state === "held" || view.state === "waiting") && !view.data.uncertain
    const href = link({ account, screen: "inbox", id, filters: { q: "", filter: "all", page: 1 } })
    return (
      <li class="outbox-message" aria-label={"Message for #" + id}>
        <div class="outbox-body">
          <a data-nav="" href={href}>
            <span class="muted">#{id}</span> {job?.subject}
          </a>
          <p>
            {job?.draft.kind === "note" && <strong>Internal note · </strong>}
            {job?.draft[job.draft.kind]}
          </p>
          <Status view={view} online={online} />
        </div>
        {withdraw && certain && (
          <button class="secondary" aria-label={"Undo #" + id} onClick={withdraw}>
            <Icon name="undo" />
            Undo
          </button>
        )}
        {discard && (
          <button class="icon-button" aria-label={"Discard #" + id} onClick={discard}>
            <Icon name="trash" />
          </button>
        )}
        {retry && agent && (
          <button class="secondary" aria-label={"Retry #" + id} onClick={retry}>
            <Icon name="refresh" />
            Retry
          </button>
        )}
      </li>
    )
  }

  return function Outbox() {
    const ids = source(pending)
    const saved = source(storage)
    return (
      <section class="outbox" aria-label="Pending messages">
        {saved === "unsaved" && (
          <p class="outbox-warning" role="alert">
            <Icon name="alert" />
            This browser can’t save your work. Keep this page open until your messages are sent.
          </p>
        )}
        {saved === "unreadable" && (
          <p class="outbox-warning" role="alert">
            <Icon name="alert" />
            Earlier drafts and queued messages couldn’t be read. New ones are saved.
          </p>
        )}
        {ids.length === 0 && (
          <div class="outbox-empty">
            <Icon name="mail" />
            <p>Nothing waiting to send</p>
          </div>
        )}
        <ul>
          {ids.map((id) => (
            <Message key={id} id={id} />
          ))}
        </ul>
      </section>
    )
  }
}
