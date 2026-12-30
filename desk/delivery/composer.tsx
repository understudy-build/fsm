import * as f from "@understudy-build/fsm"
import { actor, machine } from "@understudy-build/fsm/dom"

import type { Ticket } from "../domain.ts"
import { Icon } from "../icons.tsx"
import type { Outbox } from "./outbox.ts"
import { Status } from "./status.tsx"
import { invalid } from "./workflow.ts"

const refusal = f.machine("none", {
  none: { show: "shown" },
  shown: f.on(f.data<string>, { show: f.stay(), clear: "none" }),
})

export function composer({
  open,
  queue,
  online,
  refresh,
}: Pick<Outbox, "open" | "queue" | "online"> & { refresh: (id: number) => void }) {
  return function Composer({ ticket }: { ticket: Ticket }) {
    let field: HTMLTextAreaElement
    const view = actor(open(ticket.id))
    const refused = machine(refusal)
    const draft = view.state === "draft" ? view.data : view.data.draft
    const { kind } = draft
    const text = draft[kind]
    const blocked = ticket.status === "closed" ? "Closed. Reopen this ticket to write." : ""
    const editable = view.state === "draft" && !blocked
    const error =
      view.state !== "draft"
        ? undefined
        : refused.state === "shown"
          ? refused.data
          : text.trim()
            ? invalid(text)
            : undefined
    const label = kind === "note" ? "Internal note" : "Reply"
    const { write, choose, withdraw, retry, accept } = view.send
    const certain = (view.state === "held" || view.state === "waiting") && !view.data.uncertain
    const newer = view.state === "conflict" && ticket.version > view.data.version

    function submit() {
      const reason = queue(ticket)
      if (reason) refused.send.show(reason)
      field.focus()
    }
    return (
      <form
        class={"composer " + kind}
        aria-label="Compose"
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
      >
        <fieldset class="composer-kind" role="radiogroup" aria-label="Message type">
          <label>
            <input
              type="radio"
              name="kind"
              value="reply"
              checked={kind === "reply"}
              disabled={!editable}
              onChange={() => {
                refused.send.clear?.()
                choose?.("reply")
              }}
            />
            <Icon name="reply" />
            Reply
          </label>
          <label>
            <input
              type="radio"
              name="kind"
              value="note"
              checked={kind === "note"}
              disabled={!editable}
              onChange={() => {
                refused.send.clear?.()
                choose?.("note")
              }}
            />
            <Icon name="note" />
            Internal note
          </label>
          <span class="composer-audience">
            {kind === "note" ? "Visible to your team only" : "To " + ticket.name}
          </span>
        </fieldset>
        <textarea
          ref={(node) => {
            field = node
          }}
          aria-label={label}
          aria-invalid={error ? "true" : undefined}
          aria-describedby={error ? "composer-error" : undefined}
          rows={3}
          placeholder={
            !editable ? "" : kind === "note" ? "Add context for your team…" : "Write a reply…"
          }
          value={text}
          readOnly={!editable}
          onInput={(event) => {
            refused.send.clear?.()
            write?.(event.currentTarget.value)
          }}
          onKeydown={(event) => {
            if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return
            event.preventDefault()
            if (editable && !event.repeat) submit()
          }}
        />
        {error && (
          <p id="composer-error" class="composer-error" role="alert">
            {error}
          </p>
        )}
        <div class="composer-actions">
          <Status view={view} online={online} />
          {blocked && <span class="muted">{blocked}</span>}
          {withdraw && (
            <button
              type="button"
              class="secondary"
              onClick={() => {
                withdraw()
                field.focus()
              }}
            >
              <Icon name="undo" />
              {certain ? "Undo" : "Edit"}
            </button>
          )}
          {retry && (
            <button type="button" class="primary" disabled={!!blocked} onClick={retry}>
              <Icon name="refresh" />
              Retry
            </button>
          )}
          {accept &&
            (newer ? (
              <button
                type="button"
                class="primary"
                disabled={!!blocked}
                onClick={() => accept(ticket.version)}
              >
                <Icon name="send" />
                Send anyway
              </button>
            ) : (
              <button type="button" class="primary" onClick={() => refresh(ticket.id)}>
                <Icon name="refresh" />
                Load latest
              </button>
            ))}
          {editable && <kbd>⌘/Ctrl ↵</kbd>}
          {editable && (
            <button type="submit" class="primary">
              <Icon name="send" />
              {kind === "note" ? "Add note" : "Send reply"}
            </button>
          )}
        </div>
      </form>
    )
  }
}
