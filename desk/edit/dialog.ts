import * as f from "@understudy-build/fsm"
import { match } from "@understudy-build/fsm/workflow"

import type { Problem, Ticket } from "../domain.ts"
import { decide, merge, open, type Change, type Draft } from "./draft.ts"
import type { Outcome } from "./saves.ts"

export type Notice = { kind: "invalid"; message: string } | { kind: "problem"; problem: Problem }
type Editing = { draft: Draft; notice?: Notice }
type Saving = { draft: Draft; ticket: Ticket; change: Change }

const subject = f.resource("subject", f.data<{ focus: () => void }>)

const conflict: Notice = {
  kind: "problem",
  problem: { code: "conflict", message: "This ticket changed while you were editing." },
}

// After a conflict the user has seen the latest values, so saving again replaces them.
function attempt({ draft, notice }: Editing, ticket: Ticket) {
  const seen = notice?.kind === "problem" && notice.problem.code === "conflict"
  const current = seen ? merge(draft, ticket) : draft
  return { ...decide(current, ticket), draft: current, ticket }
}

export const dialog = f.machine("closed", {
  closed: {
    edit: f.to("editing", (_, ticket: Ticket) => f.start("openSubject", { draft: open(ticket) })),
  },
  editing: f.on(f.data<Editing>, {
    openSubject: subject.call((field) => field.focus()),
    focusSubject: subject.call((field) => field.focus(), {
      when: ({ notice }) => notice?.kind === "invalid",
    }),
    change: f.stay(({ draft, notice }, change: Change) => ({
      draft: { ...draft, values: { ...draft.values, ...change } },
      ...(notice?.kind === "problem" && { notice }),
    })),
    reload: f.stay((_, ticket: Ticket) => ({ draft: open(ticket) })),
    submit: match(attempt, {
      unchanged: "closed",
      ready: f.to("saving", (_, { draft, ticket, change }) => ({ draft, ticket, change })),
      conflict: f.stay((_, { draft }) => ({ draft, notice: conflict })),
      invalid: f.stay((_, { draft, message }) =>
        f.start("focusSubject", { draft, notice: { kind: "invalid", message } }),
      ),
    }),
    cancel: "closed",
  }),
  saving: f.on(f.data<Saving>, {
    // Closing hides the form. The account finishes the save.
    cancel: "closed",
    save: f.task(f.data<Outcome>, {
      done: [
        f.to("closed", (_, outcome) => (outcome.status === "failed" ? f.skip : undefined)),
        f.to("editing", ({ draft }, outcome) =>
          outcome.status === "failed"
            ? { draft, notice: { kind: "problem" as const, problem: outcome.problem } }
            : { draft },
        ),
      ],
      fail: f.to("editing", ({ draft }) => ({ draft })),
    }),
  }),
})
