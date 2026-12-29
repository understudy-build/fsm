import { createActor, createAsyncLogic, setup, types } from "xstate6"

import { firstAccount, type Place, type Services, type Session } from "./spec.js"

const draftKey = (account: string, { project, field }: Place) =>
  JSON.stringify([account, project, field])

export function create({ signIn, verify }: Services): Session {
  const session = setup({
    schemas: {
      context: types<{
        account: string
        next: string
        code: string
        place: Place | null
        drafts: Readonly<Record<string, string>>
      }>(),
      events: {
        open: types<{ place: Place }>(),
        close: types<{}>(),
        edit: types<{ text: string }>(),
        expire: types<{}>(),
        password: types<{ account: string }>(),
        code: types<{ code: string }>(),
        cancel: types<{}>(),
      },
    },
    actors: {
      signIn: createAsyncLogic<boolean, string>({
        run: ({ input, signal }) => signIn(input, signal),
      }),
      verify: createAsyncLogic<boolean, string>({
        run: ({ input, signal }) => verify(input, signal),
      }),
    },
  }).createMachine({
    context: { account: firstAccount, next: firstAccount, code: "", place: null, drafts: {} },
    initial: "signedIn",
    states: {
      signedIn: {
        initial: "projects",
        on: {
          expire: { target: "signedOut" },
          open: ({ event }) => ({ target: ".editing", context: { place: event.place } }),
        },
        states: {
          projects: {},
          editing: {
            on: {
              close: { target: "projects", context: { place: null } },
              edit: ({ context: { account, place, drafts }, event }) =>
                place
                  ? { context: { drafts: { ...drafts, [draftKey(account, place)]: event.text } } }
                  : undefined,
            },
          },
        },
      },
      signedOut: {
        initial: "password",
        on: { cancel: { target: "signedIn", context: { place: null } } },
        states: {
          password: {
            initial: "idle",
            on: {
              password: ({ event }) => ({
                target: ".busy",
                reenter: true,
                context: { next: event.account },
              }),
            },
            states: {
              idle: {},
              busy: {
                invoke: {
                  src: "signIn",
                  input: ({ context }) => context.next,
                  onDone: ({ event }) => ({ target: event.output ? "#code" : "#entering" }),
                  onError: { target: "idle" },
                },
              },
            },
          },
          code: {
            id: "code",
            initial: "idle",
            on: {
              code: ({ event }) => ({
                target: ".busy",
                reenter: true,
                context: { code: event.code },
              }),
            },
            states: {
              idle: {},
              busy: {
                invoke: {
                  src: "verify",
                  input: ({ context }) => context.code,
                  onDone: ({ event }) => ({ target: event.output ? "#entering" : "idle" }),
                  onError: { target: "idle" },
                },
              },
            },
          },
        },
      },
      entering: {
        id: "entering",
        type: "choice",
        choice: ({ context: { account, next, place } }) =>
          place !== null && account === next
            ? { target: "signedIn.editing" }
            : { target: "signedIn", context: { account: next, place: null } },
      },
    },
  })

  const app = createActor(session).start()
  return {
    open: (place) => app.trigger.open({ place }),
    close: () => app.trigger.close(),
    edit: (text) => app.trigger.edit({ text }),
    expire: () => app.trigger.expire(),
    password: (account) => app.trigger.password({ account }),
    code: (code) => app.trigger.code({ code }),
    cancel: () => app.trigger.cancel(),
    see() {
      const page = app.getSnapshot()
      const { account, place, drafts } = page.context
      const signedIn = page.matches("signedIn")
      const shown = page.matches({ signedIn: "editing" }) ? place : null
      return {
        screen: signedIn
          ? shown
            ? "editing"
            : "projects"
          : page.matches({ signedOut: "code" })
            ? "code"
            : "password",
        account: signedIn ? account : null,
        place: shown,
        draft: shown && (drafts[draftKey(account, shown)] ?? null),
        busy:
          page.matches({ signedOut: { password: "busy" } }) ||
          page.matches({ signedOut: { code: "busy" } }),
      }
    },
    stop: () => void app.stop(),
  }
}
