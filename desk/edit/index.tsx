import { afterCommit, machine, onDispose, source } from "@understudy-build/fsm/dom"
import * as v from "valibot"

import { Assignee, Priority, Status, type Problem, type Ticket, type User } from "../domain.ts"
import { Icon } from "../icons.tsx"
import { dialog, type Notice } from "./dialog.ts"
import { clashes, fields, merge, type Change, type Draft, type Fields } from "./draft.ts"
import { saves, type Service } from "./saves.ts"

const priorities: Record<Priority, string> = {
  low: "Low",
  normal: "Normal",
  high: "High",
  urgent: "Urgent",
}
const statuses: Record<Status, string> = { open: "Open", pending: "Pending", closed: "Closed" }
const priorityOptions = Priority.options.map((value) => ({ value, title: priorities[value] }))
const statusOptions = Status.options.map((value) => ({ value, title: statuses[value] }))
const assigneeOptions = [
  { value: "", title: "Unassigned" },
  ...Assignee.options.map((value) => ({ value, title: value })),
]

function explain({ code, message }: Problem) {
  return code === "conflict"
    ? "This ticket changed elsewhere. Check the latest values, then save again."
    : message
}

type ChoiceProps = {
  label: string
  icon: string
  value: string
  options: readonly { value: string; title: string }[]
  latest: string | undefined
  disabled: boolean
  onPick: (value: string) => void
}
function Choice({ label, icon, value, options, latest, disabled, onPick }: ChoiceProps) {
  return (
    <div class="edit-choice">
      <label title={label}>
        <span class="edit-label">{label}</span>
        <span class="edit-pick" data-value={value}>
          <Icon name={icon} />
          <select
            value={value}
            disabled={disabled}
            onChange={(event) => onPick(event.currentTarget.value)}
          >
            {options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.title}
              </option>
            ))}
          </select>
          <Icon name="down" />
        </span>
      </label>
      {latest !== undefined && <small class="edit-latest">Latest: {latest}</small>}
    </div>
  )
}

type ChoicesProps = {
  values: Fields
  latest: Partial<Record<keyof Fields, string>>
  disabled: boolean
  onChange: (change: Change) => void
}
function Choices({ values, latest, disabled, onChange }: ChoicesProps) {
  return (
    <>
      <Choice
        label="Priority"
        icon="flag"
        value={values.priority}
        options={priorityOptions}
        latest={latest.priority}
        disabled={disabled}
        onPick={(value) => onChange({ priority: v.parse(Priority, value) })}
      />
      <Choice
        label="Assignee"
        icon="user"
        value={values.assignee ?? ""}
        options={assigneeOptions}
        latest={latest.assignee}
        disabled={disabled}
        onPick={(value) => onChange({ assignee: value ? v.parse(Assignee, value) : null })}
      />
      <Choice
        label="Status"
        icon="circle"
        value={values.status}
        options={statusOptions}
        latest={latest.status}
        disabled={disabled}
        onPick={(value) => onChange({ status: v.parse(Status, value) })}
      />
    </>
  )
}

function changedElsewhere(draft: Draft, live: Ticket): ChoicesProps["latest"] {
  return {
    ...(clashes(draft, { live, field: "subject" }) && { subject: live.subject }),
    ...(clashes(draft, { live, field: "priority" }) && { priority: priorities[live.priority] }),
    ...(clashes(draft, { live, field: "status" }) && { status: statuses[live.status] }),
    ...(clashes(draft, { live, field: "assignee" }) && { assignee: live.assignee ?? "Unassigned" }),
  }
}

type FormProps = {
  ticket: Ticket
  draft: Draft
  notice: Notice | undefined
  saving: boolean
  onChange: (change: Change) => void
  onSubmit: () => void
  onReload: () => void
  onClose: () => void
}
function Form({ ticket, draft, notice, saving, onChange, onSubmit, onReload, onClose }: FormProps) {
  const committed = afterCommit()
  let modal: HTMLDialogElement | undefined
  let subject: HTMLInputElement | undefined
  // A native close returns focus to the button that opened the dialog.
  onDispose(() => modal?.close())
  const values = saving ? draft.values : merge(draft, ticket).values
  const latest = saving ? {} : changedElsewhere(draft, ticket)
  const invalid = notice?.kind === "invalid" ? notice.message : undefined
  const problem = notice?.kind === "problem" ? notice.problem : undefined
  return (
    <dialog
      class="edit-dialog"
      aria-labelledby="edit-title"
      ref={(node) => {
        modal = node
        node.showModal()
        subject?.focus()
      }}
      onCancel={(event) => {
        // The native close event arrives late. Until then a click on Edit ticket would be lost.
        event.preventDefault()
        onClose()
      }}
      onClose={onClose}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault()
          onSubmit()
          committed(() => {
            if (subject?.ariaInvalid === "true") subject.focus()
          })
        }}
      >
        <header>
          <h2 id="edit-title">Edit ticket #{ticket.id}</h2>
          <button type="button" class="icon-button" aria-label="Close editor" onClick={onClose}>
            <Icon name="close" />
          </button>
        </header>
        <div class="edit-subject">
          <label htmlFor="edit-subject">Subject</label>
          <input
            id="edit-subject"
            type="text"
            value={values.subject}
            readOnly={saving}
            aria-invalid={invalid ? "true" : "false"}
            aria-describedby={invalid ? "edit-invalid" : undefined}
            onInput={(event) => onChange({ subject: event.currentTarget.value })}
            ref={(node) => {
              subject = node
            }}
          />
          {invalid && (
            <small id="edit-invalid" class="edit-invalid" role="alert">
              {invalid}
            </small>
          )}
          {latest.subject !== undefined && (
            <small class="edit-latest">Latest: {latest.subject}</small>
          )}
        </div>
        <div class="edit-choices">
          <Choices values={values} latest={latest} disabled={saving} onChange={onChange} />
        </div>
        {problem && (
          <div class="edit-problem" role="alert">
            <Icon name="alert" />
            <span>{explain(problem)}</span>
            {problem.code === "conflict" && (
              <button type="button" class="secondary" onClick={onReload}>
                Use latest
              </button>
            )}
          </div>
        )}
        <footer>
          <button type="button" class="secondary" onClick={onClose}>
            {saving ? "Close" : "Cancel"}
          </button>
          <button type="submit" class="primary" aria-busy={saving}>
            {saving ? "Saving…" : "Save changes"}
          </button>
        </footer>
      </form>
    </dialog>
  )
}

type Options = Service & { user: User }

/** Open once per signed-in account. Saves continue while the user visits other screens. */
export function editing({ user, ...service }: Options) {
  const jobs = saves(service)

  function Editor({ ticket }: { ticket: Ticket }) {
    const view = machine(dialog, {
      tasks: { save: ({ ticket, change }) => jobs.save(ticket, change) },
    })
    const activity = source(jobs.activity(ticket.id))
    const { edit, change, submit, reload, cancel } = view.send
    const notice = view.state === "editing" ? view.data.notice : undefined
    return (
      <div class="edit-tools" role="group" aria-label="Ticket properties">
        <Choices
          values={fields(ticket)}
          latest={{}}
          disabled={false}
          onChange={(change) => void jobs.save(ticket, change)}
        />
        <button
          type="button"
          class="icon-button"
          aria-label="Edit ticket"
          title="Edit ticket"
          onClick={(event) => {
            // WebKit can leave the previous control focused after a pointer click.
            event.currentTarget.focus({ preventScroll: true })
            edit?.(ticket)
          }}
        >
          <Icon name="edit" />
        </button>
        <span class="edit-status" role="status">
          {activity.kind === "saving" ? "Saving…" : ""}
        </span>
        {view.state === "closed" && activity.kind === "failed" && (
          <div class="edit-problem edit-failure" role="alert">
            <Icon name="alert" />
            <span>Not saved. {explain(activity.problem)}</span>
            {["offline", "failure", "conflict"].includes(activity.problem.code) && (
              <button type="button" class="secondary" onClick={() => jobs.retry(ticket)}>
                Retry
              </button>
            )}
            <button
              type="button"
              class="icon-button"
              aria-label="Dismiss"
              onClick={() => jobs.dismiss(ticket.id)}
            >
              <Icon name="close" />
            </button>
          </div>
        )}
        {view.state !== "closed" && (
          <Form
            ticket={ticket}
            draft={view.data.draft}
            notice={notice}
            saving={view.state === "saving"}
            onChange={(next) => change?.(next)}
            onSubmit={() => submit?.(ticket)}
            onReload={() => {
              reload?.(ticket)
              service.refresh(ticket.id)
            }}
            onClose={() => {
              // The user has read this failure in the form.
              if (notice?.kind === "problem") jobs.dismiss(ticket.id)
              cancel?.()
            }}
          />
        )}
      </div>
    )
  }

  function Summary({ ticket }: { ticket: Ticket }) {
    return (
      <div class="edit-tools" role="group" aria-label="Ticket properties">
        <span class="edit-pick" data-value={ticket.priority}>
          <Icon name="flag" />
          <span class="edit-label">Priority: </span>
          {priorities[ticket.priority]}
        </span>
        <span class="edit-pick">
          <Icon name="user" />
          <span class="edit-label">Assignee: </span>
          {ticket.assignee ?? "Unassigned"}
        </span>
        <span class="edit-pick" data-value={ticket.status}>
          <Icon name="circle" />
          <span class="edit-label">Status: </span>
          {statuses[ticket.status]}
        </span>
      </div>
    )
  }

  return { Tools: user.role === "viewer" ? Summary : Editor, stop: jobs.stop }
}
