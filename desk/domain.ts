import * as v from "valibot"

export const Account = v.picklist(["aster", "fern"])
export type Account = v.InferOutput<typeof Account>
export const Identity = v.picklist(["maya", "alex"])
export type Identity = v.InferOutput<typeof Identity>
const User = v.object({
  id: Identity,
  name: v.string(),
  role: v.picklist(["agent", "viewer"]),
})
export type User = v.InferOutput<typeof User>
export const Session = v.object({ user: v.nullable(User) })
const Filter = v.picklist(["all", "mine", "unassigned", "urgent", "closed"])
export type Filter = v.InferOutput<typeof Filter>
export const positive = v.pipe(v.number(), v.safeInteger(), v.minValue(1))
export const Filters = v.object({
  q: v.pipe(v.string(), v.maxLength(120)),
  filter: Filter,
  page: positive,
})
export type Filters = v.InferOutput<typeof Filters>
export const Status = v.picklist(["open", "pending", "closed"])
export type Status = v.InferOutput<typeof Status>
export const Priority = v.picklist(["low", "normal", "high", "urgent"])
export type Priority = v.InferOutput<typeof Priority>
export const Assignee = v.picklist(["Maya Chen", "Jon Bell", "Nina Park"])
const Message = v.object({
  id: v.string(),
  author: v.string(),
  kind: v.picklist(["customer", "reply", "note"]),
  text: v.string(),
  at: v.number(),
})
const properties = {
  id: positive,
  version: positive,
  subject: v.string(),
  name: v.string(),
  email: v.string(),
  company: v.string(),
  status: Status,
  priority: Priority,
  assignee: v.nullable(Assignee),
  updated: v.number(),
}
export const Ticket = v.object({ ...properties, messages: v.array(Message) })
export type Ticket = v.InferOutput<typeof Ticket>
export const previewSize = 160
/** An inbox row. The message history belongs to the ticket's own request. */
const Summary = v.object({ ...properties, preview: v.string() })
export type Summary = v.InferOutput<typeof Summary>
export const pageSize = 12
export const Page = v.object({
  items: v.array(Summary),
  total: v.pipe(v.number(), v.safeInteger(), v.minValue(0)),
})
export type Page = v.InferOutput<typeof Page>
const count = v.pipe(v.number(), v.safeInteger(), v.minValue(0))
export const Counts = v.object({
  all: count,
  mine: count,
  unassigned: count,
  urgent: count,
  closed: count,
})
export const Patch = v.pipe(
  v.strictObject({
    version: positive,
    status: v.exactOptional(Status),
    priority: v.exactOptional(Priority),
    assignee: v.exactOptional(v.nullable(Assignee)),
    subject: v.exactOptional(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(120))),
  }),
  v.check((value) => Object.keys(value).length > 1),
)
export type Patch = v.InferOutput<typeof Patch>
export const Reply = v.strictObject({
  key: v.pipe(v.string(), v.uuid()),
  version: positive,
  kind: v.picklist(["reply", "note"]),
  text: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(4000)),
})
export type Reply = v.InferOutput<typeof Reply>
export const Change = v.object({ id: positive, version: positive })
export const Problem = v.object({
  code: v.picklist([
    "invalid",
    "unauthorized",
    "forbidden",
    "missing",
    "conflict",
    "offline",
    "failure",
  ]),
  message: v.string(),
})
export type Problem = v.InferOutput<typeof Problem>
