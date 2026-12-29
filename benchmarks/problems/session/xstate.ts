import { assign, createActor, fromPromise, setup } from "xstate"

import { firstAccount, type Place, type Services, type Session } from "./spec.js"

const draftKey = (account: string, { project, field }: Place) =>
  JSON.stringify([account, project, field])

export function create({ signIn, verify }: Services): Session {
  const session = setup({
    types: {
      context: {} as {
        account: string
        next: string
        code: string
        place: Place | null
        drafts: Readonly<Record<string, string>>
      },
      events: {} as
        | { type: "open"; place: Place }
        | { type: "close" }
        | { type: "edit"; text: string }
        | { type: "expire" }
        | { type: "password"; account: string }
        | { type: "code"; code: string }
        | { type: "cancel" },
    },
    actors: {
      signIn: fromPromise<boolean, string>(({ input, signal }) => signIn(input, signal)),
      verify: fromPromise<boolean, string>(({ input, signal }) => verify(input, signal)),
    },
    actions: { forget: assign({ place: null }) },
  }).createMachine({
    context: { account: firstAccount, next: firstAccount, code: "", place: null, drafts: {} },
    initial: "signedIn",
    states: {
      signedIn: {
        initial: "projects",
        on: {
          expire: "signedOut",
          open: { target: ".editing", actions: assign({ place: ({ event }) => event.place }) },
        },
        states: {
          projects: {},
          editing: {
            on: {
              close: { target: "projects", actions: "forget" },
              edit: {
                actions: assign({
                  drafts: ({ context: { account, place, drafts }, event }) =>
                    place ? { ...drafts, [draftKey(account, place)]: event.text } : drafts,
                }),
              },
            },
          },
        },
      },
      signedOut: {
        initial: "password",
        on: { cancel: { target: "signedIn", actions: "forget" } },
        states: {
          password: {
            initial: "idle",
            on: {
              password: {
                target: ".busy",
                reenter: true,
                actions: assign({ next: ({ event }) => event.account }),
              },
            },
            states: {
              idle: {},
              busy: {
                invoke: {
                  src: "signIn",
                  input: ({ context }) => context.next,
                  onDone: [
                    { guard: ({ event }) => event.output, target: "#code" },
                    { target: "#entering" },
                  ],
                  onError: "idle",
                },
              },
            },
          },
          code: {
            id: "code",
            initial: "idle",
            on: {
              code: {
                target: ".busy",
                reenter: true,
                actions: assign({ code: ({ event }) => event.code }),
              },
            },
            states: {
              idle: {},
              busy: {
                invoke: {
                  src: "verify",
                  input: ({ context }) => context.code,
                  onDone: [
                    { guard: ({ event }) => event.output, target: "#entering" },
                    { target: "idle" },
                  ],
                  onError: "idle",
                },
              },
            },
          },
        },
      },
      entering: {
        id: "entering",
        always: [
          {
            guard: ({ context: { account, next, place } }) => place !== null && account === next,
            target: "signedIn.editing",
          },
          {
            target: "signedIn",
            actions: assign({ account: ({ context }) => context.next, place: null }),
          },
        ],
      },
    },
  })

  const app = createActor(session).start()
  return {
    open: (place) => app.send({ type: "open", place }),
    close: () => app.send({ type: "close" }),
    edit: (text) => app.send({ type: "edit", text }),
    expire: () => app.send({ type: "expire" }),
    password: (account) => app.send({ type: "password", account }),
    code: (code) => app.send({ type: "code", code }),
    cancel: () => app.send({ type: "cancel" }),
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
