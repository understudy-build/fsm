import * as f from "@understudy-build/fsm"
import * as v from "valibot"

import { Problem, positive, Reply, type Ticket } from "../domain.ts"

export const undoWindow = 5_000
const retryDelay = 10_000
const requestLimit = 30_000

type Kind = Reply["kind"]

// A note never shares its text with the reply, so switching modes cannot send it to a customer.
const Draft = v.strictObject({
  kind: Reply.entries.kind,
  reply: v.string(),
  note: v.string(),
})
export type Draft = v.InferOutput<typeof Draft>
export const blank: Draft = { kind: "reply", reply: "", note: "" }

const job = {
  draft: Draft,
  subject: v.string(),
  key: Reply.entries.key,
  version: positive,
  // An earlier attempt ended without an answer, so the desk may already have this message.
  uncertain: v.boolean(),
}
const Job = v.strictObject(job)
export type Job = v.InferOutput<typeof Job>
const Held = v.strictObject({ ...job, due: v.pipe(v.number(), v.minValue(0)) })
const Waiting = v.strictObject({ ...job, delay: v.pipe(v.number(), v.minValue(0)) })
const Failed = v.strictObject({ ...job, problem: Problem })

export const Saved = v.variant("state", [
  v.strictObject({ state: v.literal("draft"), data: Draft }),
  v.strictObject({ state: v.literal("held"), data: Held }),
  v.strictObject({ state: v.literal("waiting"), data: Waiting }),
  v.strictObject({ state: v.literal("sending"), data: Job }),
  v.strictObject({ state: v.literal("conflict"), data: Job }),
  v.strictObject({ state: v.literal("failed"), data: Failed }),
])
export type Saved = v.InferOutput<typeof Saved>

export function invalid(text: string) {
  const [issue] = v.safeParse(Reply.entries.text, text).issues ?? []
  if (!issue) return
  return issue.type === "max_length"
    ? `Shorten this to ${issue.requirement.toLocaleString("en-US")} characters.`
    : "Write a message first."
}

export function requestBody({ draft, key, version }: Job) {
  return v.parse(Reply, { key, version, kind: draft.kind, text: draft[draft.kind] })
}

function problem(error: unknown): Problem {
  const result = v.safeParse(Problem, error)
  return result.success
    ? result.output
    : { code: "failure", message: "The desk did not confirm this message." }
}

/** The fields every phase shares, without a deadline, delay or problem of the phase it leaves. */
export function base({ draft, subject, key, version, uncertain }: Job): Job {
  return { draft, subject, key, version, uncertain }
}

type Order = Pick<Job, "subject" | "key" | "version"> & { due: number }

const withdraw = f.to("draft", ({ draft }: Job) => draft)
const clear = f.to("draft", ({ draft }: Job): Draft => ({ ...draft, [draft.kind]: "" }))
const release = f.to("waiting", (job: Job) => ({ ...base(job), delay: 0 }))
const attempt = f.to("sending", base)

export const workflow = f.machine(
  { state: "draft", data: blank },
  {
    draft: f.on(f.data<Draft>, {
      write: f.stay((draft, text: string) => ({ ...draft, [draft.kind]: text })),
      choose: f.stay((draft, kind: Kind) => ({ ...draft, kind })),
      queue: f.to("held", (draft, order: Order) => {
        const reason = invalid(draft[draft.kind])
        return reason ? f.refuse(reason) : { ...order, draft, uncertain: false }
      }),
    }),
    held: f.on(f.data<v.InferOutput<typeof Held>>, {
      withdraw,
      hold: f.task({ input: "due", done: release, fail: release }),
    }),
    waiting: f.on(f.data<v.InferOutput<typeof Waiting>>, {
      withdraw,
      connect: f.task({ input: "delay", done: attempt, fail: attempt }),
    }),
    sending: f.on(f.data<Job>, {
      deliver: f.task(f.data<Ticket>, {
        done: clear,
        fail: [
          f.to("conflict", (job, error) => (problem(error).code === "conflict" ? job : f.skip)),
          f.to("waiting", (job, error) =>
            problem(error).code === "offline"
              ? { ...job, uncertain: true, delay: retryDelay }
              : f.skip,
          ),
          f.to("failed", (job, error) => {
            const reason = problem(error)
            return {
              ...job,
              uncertain: job.uncertain || reason.code === "failure",
              problem: reason,
            }
          }),
        ],
      }),
      expire: f.after(
        requestLimit,
        f.to("waiting", (job) => ({ ...job, uncertain: true, delay: retryDelay })),
      ),
    }),
    conflict: f.on(f.data<Job>, {
      withdraw,
      discard: clear,
      // Keep the key: if an unanswered attempt did arrive, the desk returns it instead of posting twice.
      accept: f.to("waiting", (job, version: number) =>
        version > job.version ? { ...job, version, delay: 0 } : f.refuse("same version"),
      ),
    }),
    failed: f.on(f.data<v.InferOutput<typeof Failed>>, {
      withdraw,
      discard: clear,
      retry: release,
    }),
  },
)
