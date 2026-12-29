import * as f from "@understudy-build/fsm"

import { firstAccount, type Place, type Services, type Session } from "./spec.js"

type User = { account: string; drafts: Readonly<Record<string, string>> }
type Editing = User & { place: Place }
type SignedOut = User & { place: Place | null }
type Attempt = SignedOut & { next: string }

const draftKey = (account: string, { project, field }: Place) =>
  JSON.stringify([account, project, field])
const leave = ({ account, drafts }: User) => ({ account, drafts })
const open = f.to("editing", ({ account, drafts }: User, place: Place) => ({
  account,
  drafts,
  place,
}))
const submit = f.to("signingIn", ({ account, drafts, place }: SignedOut, next: string) => ({
  account,
  drafts,
  place,
  next,
}))
const verify = f.to("verifying", ({ account, drafts, place, next }: Attempt, code: string) => ({
  account,
  drafts,
  place,
  next,
  code,
}))
const resume = f.to("editing", ({ account, drafts, place, next }: Attempt) =>
  place && next === account ? { account, drafts, place } : f.skip,
)
const start = f.to("projects", ({ drafts, next }: Attempt) => ({ account: next, drafts }))
const cancel = f.to("projects", leave)

const session = f.machine(
  { state: "projects", data: { account: firstAccount, drafts: {} } },
  {
    projects: f.on(f.data<User>, {
      open,
      expire: f.to("password", (user) => ({ ...user, place: null })),
    }),
    editing: f.on(f.data<Editing>, {
      open,
      close: f.to("projects", leave),
      edit: f.stay(({ account, drafts, place }, text: string) => ({
        account,
        drafts: { ...drafts, [draftKey(account, place)]: text },
        place,
      })),
      expire: f.to("password", (current) => current),
    }),
    password: f.on(f.data<SignedOut>, { password: submit, cancel }),
    signingIn: f.on(f.data<Attempt>, {
      password: submit,
      cancel,
      signIn: f.task(f.data<boolean>, {
        input: "next",
        done: [f.to("code", (current, needsCode) => (needsCode ? current : f.skip)), resume, start],
        fail: f.to("password", ({ account, drafts, place }) => ({ account, drafts, place })),
      }),
    }),
    code: f.on(f.data<Attempt>, { code: verify, cancel }),
    verifying: f.on(f.data<Attempt & { code: string }>, {
      code: verify,
      cancel,
      verify: f.task(f.data<boolean>, {
        input: "code",
        done: [
          f.to("code", ({ account, drafts, place, next }, accepted) =>
            accepted ? f.skip : { account, drafts, place, next },
          ),
          resume,
          start,
        ],
        fail: f.to("code", ({ account, drafts, place, next }) => ({
          account,
          drafts,
          place,
          next,
        })),
      }),
    }),
  },
)

export function create({ signIn, verify }: Services): Session {
  const app = f.actor(session, {
    tasks: {
      signIn: (account, { signal }) => signIn(account, signal),
      verify: (code, { signal }) => verify(code, signal),
    },
  })
  const signedOut = { account: null, place: null, draft: null }
  return {
    open: (place) => void app.attempt("open", place),
    close: () => void app.attempt("close"),
    edit: (text) => void app.attempt("edit", text),
    expire: () => void app.attempt("expire"),
    password: (account) => void app.attempt("password", account),
    code: (code) => void app.attempt("code", code),
    cancel: () => void app.attempt("cancel"),
    see: () =>
      app.view.match({
        projects: ({ data: { account } }) => ({
          screen: "projects" as const,
          account,
          place: null,
          draft: null,
          busy: false,
        }),
        editing: ({ data: { account, drafts, place } }) => ({
          screen: "editing" as const,
          account,
          place,
          draft: drafts[draftKey(account, place)] ?? null,
          busy: false,
        }),
        password: () => ({ screen: "password" as const, busy: false, ...signedOut }),
        signingIn: () => ({ screen: "password" as const, busy: true, ...signedOut }),
        code: () => ({ screen: "code" as const, busy: false, ...signedOut }),
        verifying: () => ({ screen: "code" as const, busy: true, ...signedOut }),
      }),
    stop: () => app.stop(),
  }
}
