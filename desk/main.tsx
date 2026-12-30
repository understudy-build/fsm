import * as f from "@understudy-build/fsm"
import { mount, machine } from "@understudy-build/fsm/dom"

import type { Identity, User } from "./domain.ts"
import { service } from "./http.ts"
import { Brand, Icon, Avatar } from "./icons.tsx"
import { start } from "./workspace.tsx"

const signIn = f.machine("ready", {
  ready: { choose: "pending" },
  pending: f.on(f.data<Identity>, { open: f.task({ done: "complete", fail: "failed" }) }),
  complete: {},
  failed: { choose: "pending" },
})

const root = document.querySelector<HTMLElement>("#app")!
let teardown: ((clear?: boolean) => void) | undefined
let version = 0
let signingOut = false
const channel = new BroadcastChannel("relay-session")
function broadcast(action: "login" | "logout") {
  // BroadcastChannel only reaches this origin and takes a single argument.
  // oxlint-disable-next-line unicorn/require-post-message-target-origin
  channel.postMessage(action)
}
const api = service(() => {
  if (!signingOut) show(null)
})

function Login() {
  const view = machine(signIn, {
    tasks: {
      open: async (id, { signal }) => {
        const session = await api.login(id, signal)
        signal.throwIfAborted()
        if (!session.user) throw new Error("No session")
        broadcast("login")
        show(session.user)
      },
    },
  })
  const busy = view.state === "pending" || view.state === "complete"
  const { choose } = view.send
  return (
    <section class="signin">
      <div class="poster" aria-hidden="true">
        <Brand />
        <div class="signal">
          <i />
          <i />
          <i />
        </div>
        <div class="caption">
          <span>Customer support workspace</span>
        </div>
      </div>
      <div class="gate">
        <Brand />
        <div class="welcome">
          <h1>Sign in to Relay</h1>
          {view.state === "ready" && <p>Choose a demo profile to open the support desk.</p>}
          {busy && <p role="status">Signing in…</p>}
          <button class="identity" disabled={busy} onClick={() => choose?.("maya")}>
            <Avatar name="Maya Chen" />
            <span>
              <strong>Maya Chen</strong>
              <small>Agent · Edit and reply</small>
            </span>
            <Icon name="arrow" />
          </button>
          <button class="identity" disabled={busy} onClick={() => choose?.("alex")}>
            <Avatar name="Alex Reed" />
            <span>
              <strong>Alex Reed</strong>
              <small>Viewer · Read only</small>
            </span>
            <Icon name="arrow" />
          </button>
          {view.state === "failed" && (
            <p role="alert">Couldn’t sign in. Check your connection and try again.</p>
          )}
        </div>
      </div>
    </section>
  )
}

async function logout() {
  if (signingOut) return
  signingOut = true
  try {
    await api.logout()
    broadcast("logout")
    history.replaceState(null, "", "/")
    show(null, true)
  } catch {
    const warning = document.createElement("div")
    warning.className = "logout-error"
    warning.setAttribute("role", "alert")
    warning.textContent = "Sign out failed. Reconnect and try again."
    root.querySelector(".logout-error")?.remove()
    root.append(warning)
  } finally {
    signingOut = false
  }
}

function show(user: User | null, clear = false) {
  version++
  teardown?.(clear)
  root.replaceChildren()
  teardown = user
    ? start(root, { user, connect: api.connect, logout: () => void logout() })
    : mount(root, Login)
}

async function resume() {
  const attempt = ++version
  try {
    const { user } = await api.session()
    if (attempt === version) show(user)
  } catch {
    if (attempt !== version) return
    teardown?.()
    teardown = mount(root, () => (
      <div class="empty" role="alert">
        <p>Can’t connect to Relay.</p>
        <button class="secondary" onClick={() => void resume()}>
          Retry
        </button>
      </div>
    ))
  }
}

channel.onmessage = ({ data }) => {
  if (data === "logout") show(null, true)
  else if (data === "login") location.reload()
}
window.addEventListener("pagehide", () => {
  version++
  teardown?.()
  teardown = undefined
})
window.addEventListener("pageshow", (event) => {
  if (event.persisted) void resume()
})
void resume()
