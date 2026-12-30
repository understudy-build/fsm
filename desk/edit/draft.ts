import * as v from "valibot"

import { Patch, type Ticket } from "../domain.ts"

export type Fields = Pick<Ticket, "subject" | "status" | "priority" | "assignee">
export type Change = Partial<Fields>
type Field = keyof Fields
const names = ["subject", "status", "priority", "assignee"] as const

export function fields({ subject, status, priority, assignee }: Fields): Fields {
  return { subject, status, priority, assignee }
}

// `base` is what the ticket said when editing began. A field equal to its base is untouched.
export type Draft = { base: Fields; values: Fields }

export function open(ticket: Fields): Draft {
  return { base: fields(ticket), values: fields(ticket) }
}

/** Untouched fields follow the live ticket. Touched fields keep the user's value. */
export function merge({ base, values }: Draft, live: Fields): Draft {
  function choose<K extends Field>(field: K): Fields[K] {
    return values[field] === base[field] ? live[field] : values[field]
  }
  return {
    base: fields(live),
    values: {
      subject: choose("subject"),
      status: choose("status"),
      priority: choose("priority"),
      assignee: choose("assignee"),
    },
  }
}

/** True when someone else gave a touched field a third value. */
export function clashes({ base, values }: Draft, { live, field }: { live: Fields; field: Field }) {
  return (
    values[field] !== base[field] && live[field] !== base[field] && live[field] !== values[field]
  )
}

type Decision =
  | { kind: "unchanged" }
  | { kind: "conflict" }
  | { kind: "invalid"; message: string }
  | { kind: "ready"; change: Change }

export function decide(draft: Draft, live: Ticket): Decision {
  const { values } = merge(draft, live)
  const subject = values.subject.trim()
  const change: Change = {}
  if (subject !== live.subject) change.subject = subject
  if (values.status !== live.status) change.status = values.status
  if (values.priority !== live.priority) change.priority = values.priority
  if (values.assignee !== live.assignee) change.assignee = values.assignee
  if (!Object.keys(change).length) return { kind: "unchanged" }

  const result = v.safeParse(Patch, { version: live.version, ...change })
  if (!result.success) {
    const tooLong = result.issues.some((issue) => issue.type === "max_length")
    return {
      kind: "invalid",
      message: tooLong ? "Use 120 characters or fewer." : "Enter a subject.",
    }
  }
  return names.some((field) => clashes(draft, { live, field }))
    ? { kind: "conflict" }
    : { kind: "ready", change }
}
