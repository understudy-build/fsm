import { firstAccount, type Place, type Services, type Session } from "./spec.js"

export function create({ signIn, verify }: Services): Session {
  let screen: ReturnType<Session["see"]>["screen"] = "projects"
  let account = firstAccount
  let next = firstAccount
  let place: Place | null = null
  let request: AbortController | undefined
  const drafts = new Map<string, string>()

  const signedIn = () => screen === "projects" || screen === "editing"
  const key = ({ project, field }: Place) => JSON.stringify([account, project, field])

  // A newer request, a cancellation or a stop replaces the request in progress.
  function drop() {
    request?.abort()
    request = undefined
  }
  function send<V>(call: (signal: AbortSignal) => Promise<V>, done: (value: V) => void) {
    drop()
    const mine = new AbortController()
    request = mine
    const settle = (finish: () => void) => {
      if (request !== mine) return
      request = undefined
      finish()
    }
    call(mine.signal).then(
      (value) => settle(() => done(value)),
      () => settle(() => {}),
    )
  }
  function enter() {
    if (next !== account) place = null
    account = next
    screen = place ? "editing" : "projects"
  }

  return {
    open(chosen) {
      if (!signedIn()) return
      place = chosen
      screen = "editing"
    },
    close() {
      if (screen !== "editing") return
      place = null
      screen = "projects"
    },
    edit(text) {
      if (screen === "editing" && place) drafts.set(key(place), text)
    },
    expire() {
      if (signedIn()) screen = "password"
    },
    password(name) {
      if (screen !== "password") return
      next = name
      send(
        (signal) => signIn(name, signal),
        (needsCode) => {
          if (needsCode) screen = "code"
          else enter()
        },
      )
    },
    code(code) {
      if (screen !== "code") return
      send(
        (signal) => verify(code, signal),
        (accepted) => {
          if (accepted) enter()
        },
      )
    },
    cancel() {
      if (signedIn()) return
      drop()
      place = null
      screen = "projects"
    },
    see() {
      const shown = screen === "editing" ? place : null
      return {
        screen,
        account: signedIn() ? account : null,
        place: shown,
        draft: shown && (drafts.get(key(shown)) ?? null),
        busy: request !== undefined,
      }
    },
    stop: drop,
  }
}
