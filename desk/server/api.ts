import { randomUUID } from "node:crypto"
import type { IncomingMessage, ServerResponse } from "node:http"

import * as v from "valibot"

import {
  Account,
  type Change,
  type Counts,
  type Filter,
  Filters,
  Identity,
  type Page,
  Patch,
  type Problem,
  Reply,
  type Session,
  type Summary,
  type Ticket,
  type User,
  pageSize,
  positive,
  previewSize,
} from "../domain.ts"
import { openStore } from "./store.ts"

const cookie = "desk_session"
const bodyLimit = 64 * 1024
const users: Record<Identity, User> = {
  maya: { id: "maya", name: "Maya Chen", role: "agent" },
  alex: { id: "alex", name: "Alex Reed", role: "viewer" },
}
const statuses = {
  invalid: 400,
  unauthorized: 401,
  forbidden: 403,
  missing: 404,
  conflict: 409,
  failure: 500,
  offline: 503,
} satisfies Record<Problem["code"], number>

const SignIn = v.strictObject({ as: Identity })
const Digits = v.pipe(v.string(), v.digits(), v.transform(Number), positive)
const Query = v.pipe(
  v.object({
    q: v.optional(v.string(), ""),
    filter: v.optional(v.string(), "all"),
    page: v.optional(Digits, "1"),
  }),
  Filters,
)

const matches: Record<Filter, (ticket: Ticket, user: User) => boolean> = {
  all: (ticket) => ticket.status !== "closed",
  mine: (ticket, user) => ticket.status !== "closed" && ticket.assignee === user.name,
  unassigned: (ticket) => ticket.status !== "closed" && ticket.assignee === null,
  urgent: (ticket) => ticket.status !== "closed" && ticket.priority === "urgent",
  closed: (ticket) => ticket.status === "closed",
}

class Refusal extends Error {
  readonly code: Problem["code"]
  constructor(code: Problem["code"], message: string) {
    super(message)
    this.code = code
  }
}

function decode<const S extends v.GenericSchema>(schema: S, input: unknown): v.InferOutput<S> {
  const result = v.safeParse(schema, input)
  if (result.success) return result.output
  const [issue] = result.issues
  const path = v.getDotPath(issue)
  throw new Refusal("invalid", path === null ? issue.message : `${path}: ${issue.message}`)
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  // Reads past the limit without keeping it: leaving the loop early would drop the connection.
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size <= bodyLimit) chunks.push(chunk)
  }
  if (size > bodyLimit) throw new Refusal("invalid", "The request body is too large.")
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"))
  } catch {
    throw new Refusal("invalid", "The request body must be JSON.")
  }
}

function send(res: ServerResponse, body: unknown) {
  res.writeHead(res.statusCode, { "Content-Type": "application/json", "Cache-Control": "no-store" })
  res.end(JSON.stringify(body))
}

// Counts code points, so a cut never splits an emoji into invalid text.
const opening = new RegExp(`^.{0,${previewSize}}`, "su")
function summarize({ messages, ...properties }: Ticket): Summary {
  return { ...properties, preview: opening.exec(messages.at(-1)?.text ?? "")?.[0] ?? "" }
}

function search(
  tickets: readonly Ticket[],
  { user, q, filter, page }: Filters & { user: User },
): Page {
  const terms = q.toLowerCase().split(/\s+/)
  const found = tickets
    .filter((ticket) => {
      if (!matches[filter](ticket, user)) return false
      const { id, subject, name, email, company } = ticket
      const text = `#${id} ${subject} ${name} ${email} ${company}`.toLowerCase()
      return terms.every((term) => text.includes(term))
    })
    .sort((a, b) => b.updated - a.updated || b.id - a.id)
  const items = found.slice((page - 1) * pageSize, page * pageSize).map(summarize)
  return { items, total: found.length }
}

function count(tickets: readonly Ticket[], user: User): v.InferOutput<typeof Counts> {
  const total = (filter: Filter) => tickets.filter((ticket) => matches[filter](ticket, user)).length
  return {
    all: total("all"),
    mine: total("mine"),
    unassigned: total("unassigned"),
    urgent: total("urgent"),
    closed: total("closed"),
  }
}

export function createApi({ directory }: { directory: string }) {
  const store = openStore(directory)
  const streams = new Set<{ account: Account; token: string; res: ServerResponse }>()

  function readSession(req: IncomingMessage) {
    const token = req.headers.cookie
      ?.split("; ")
      .find((pair) => pair.startsWith(`${cookie}=`))
      ?.slice(cookie.length + 1)
    return store.read().sessions.find((session) => session.token === token)
  }

  function endStreams(token?: string) {
    for (const stream of streams) {
      if (token === undefined || stream.token === token) stream.res.end()
    }
  }

  /** Replaces the caller's session, which also ends the streams opened under it. */
  function changeSession(
    identity: Identity | null,
    { req, res }: { req: IncomingMessage; res: ServerResponse },
  ) {
    const previous = readSession(req)
    const token = randomUUID()
    const { sessions, tickets } = store.read()
    const others = sessions.filter((session) => session !== previous)
    if (previous || identity) {
      store.write({ sessions: identity ? [...others, { token, identity }] : others, tickets })
    }
    if (previous) endStreams(previous.token)
    const value = identity ? `${cookie}=${token}` : `${cookie}=; Max-Age=0`
    res.setHeader("Set-Cookie", `${value}; Path=/api; HttpOnly; SameSite=Strict`)
    send(res, { user: identity && users[identity] } satisfies v.InferOutput<typeof Session>)
  }

  function findTicket(account: Account, id: number) {
    const ticket = store.read().tickets[account].find((ticket) => ticket.id === id)
    if (!ticket) throw new Refusal("missing", `Ticket #${id} does not exist.`)
    return ticket
  }

  function save(
    current: Ticket,
    { account, changes }: { account: Account; changes: Partial<Ticket> },
  ): Ticket {
    const next = { ...current, ...changes, version: current.version + 1, updated: Date.now() }
    const { sessions, tickets } = store.read()
    const updated = tickets[account].map((ticket) => (ticket === current ? next : ticket))
    store.write({ sessions, tickets: { ...tickets, [account]: updated } })
    const change: v.InferOutput<typeof Change> = { id: next.id, version: next.version }
    for (const stream of streams) {
      if (stream.account === account) stream.res.write(`data: ${JSON.stringify(change)}\n\n`)
    }
    return next
  }

  function requireVersion(ticket: Ticket, version: number) {
    if (ticket.version !== version) {
      throw new Refusal("conflict", `Ticket #${ticket.id} changed since you opened it.`)
    }
  }

  function update(
    { version, ...changes }: Patch,
    { account, id }: { account: Account; id: number },
  ) {
    const ticket = findTicket(account, id)
    requireVersion(ticket, version)
    return save(ticket, { account, changes })
  }

  function reply(
    body: Reply,
    { account, id, author }: { account: Account; id: number; author: string },
  ) {
    const ticket = findTicket(account, id)
    const { key, version, kind, text } = body
    const sent = ticket.messages.find((message) => message.id === key)
    if (sent) {
      if (sent.kind === kind && sent.text === text) return ticket
      throw new Refusal("conflict", "This reply key was already used for another message.")
    }
    requireVersion(ticket, version)
    if (ticket.status === "closed")
      throw new Refusal("invalid", "Reopen this ticket before replying.")
    const message = { id: key, author, kind, text, at: Date.now() }
    return save(ticket, { account, changes: { messages: [...ticket.messages, message] } })
  }

  function openStream(
    res: ServerResponse,
    { account, token }: { account: Account; token: string },
  ) {
    const stream = { account, token, res }
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" })
    res.write("retry: 1000\n\n")
    streams.add(stream)
    res.on("close", () => streams.delete(stream))
  }

  async function route(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(`http://desk${req.url}`)
    const [scope, resource, id, action, ...rest] = url.pathname.split("/").slice(2)
    const { origin, host } = req.headers
    // Other localhost ports are the same site, so SameSite cookies alone would let them write.
    if (req.method !== "GET" && origin !== undefined && origin !== `http://${host}`) {
      throw new Refusal("forbidden", "Requests must come from the desk itself.")
    }

    if (scope === "session" && resource === undefined) {
      if (req.method === "GET") {
        const session = readSession(req)
        return send(res, { user: session ? users[session.identity] : null } satisfies v.InferOutput<
          typeof Session
        >)
      }
      if (req.method === "POST") {
        return changeSession(decode(SignIn, await readBody(req)).as, { req, res })
      }
      if (req.method === "DELETE") return changeSession(null, { req, res })
    }

    const session = readSession(req)
    const unauthorized = new Refusal("unauthorized", "Sign in to continue.")
    if (!session) throw unauthorized
    const user = users[session.identity]
    if (req.method !== "GET" && user.role === "viewer") {
      throw new Refusal("forbidden", "Viewers cannot change tickets.")
    }

    const missing = new Refusal("missing", "This address does not exist.")
    if (!v.is(Account, scope) || rest.length > 0) throw missing
    const { tickets } = store.read()
    switch ([req.method, resource, id && ":id", action].filter(Boolean).join(" ")) {
      case "GET tickets":
        return send(
          res,
          search(tickets[scope], { user, ...decode(Query, Object.fromEntries(url.searchParams)) }),
        )
      case "GET counts":
        return send(res, count(tickets[scope], user))
      case "GET events":
        return openStream(res, { account: scope, token: session.token })
      case "GET tickets :id":
        return send(res, findTicket(scope, decode(Digits, id)))
      case "PATCH tickets :id": {
        const body = decode(Patch, await readBody(req))
        if (session !== readSession(req)) throw unauthorized
        return send(res, update(body, { account: scope, id: decode(Digits, id) }))
      }
      case "POST tickets :id replies": {
        const body = decode(Reply, await readBody(req))
        if (session !== readSession(req)) throw unauthorized
        return send(res, reply(body, { account: scope, id: decode(Digits, id), author: user.name }))
      }
      default:
        throw missing
    }
  }

  return {
    async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
      try {
        await route(req, res)
      } catch (error) {
        if (res.destroyed) return
        if (!(error instanceof Refusal)) console.error(error)
        const { code, message } =
          error instanceof Refusal
            ? error
            : new Refusal("failure", "The desk could not complete the request.")
        res.statusCode = statuses[code]
        send(res, { code, message } satisfies Problem)
      }
    },
    close: () => endStreams(),
  }
}
