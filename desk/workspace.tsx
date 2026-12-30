import { QueryClient } from "@tanstack/query-core"
import { mount, source, onDispose } from "@understudy-build/fsm/dom"
import { query } from "@understudy-build/fsm/query"

import { online, viewport } from "./browser.ts"
import { delivery } from "./delivery/index.tsx"
import type { Account, User } from "./domain.ts"
import { editing } from "./edit/index.tsx"
import type { service } from "./http.ts"
import { Avatar, Brand, Icon } from "./icons.tsx"
import { conversations } from "./inbox.tsx"
import type { ReportOptions } from "./reports.tsx"
import { inbox, link, navigation, views, type Navigation, type Route } from "./routes.ts"

const narrow = viewport("(max-width: 1030px)")

function open(dialog: HTMLDialogElement, trigger?: HTMLElement) {
  trigger?.focus({ preventScroll: true })
  dialog.showModal()
}

function showShortcuts(trigger?: HTMLElement) {
  const dialog = document.querySelector<HTMLDialogElement>("#shortcuts")
  if (dialog) open(dialog, trigger)
}

function shortcuts(event: KeyboardEvent) {
  if (event.metaKey || event.ctrlKey || event.altKey || document.querySelector("dialog[open]"))
    return
  const target = event.target
  if (target instanceof HTMLElement && target.matches("input,textarea,select,[contenteditable]"))
    return
  if (event.key === "/") {
    const input = document.querySelector<HTMLInputElement>("#search")
    if (input) {
      event.preventDefault()
      input.focus()
      input.select()
    }
  } else if (event.key === "?") {
    showShortcuts()
  } else if (event.key === "j" || event.key === "k") {
    const rows = Array.from(document.querySelectorAll<HTMLAnchorElement>(".row[data-nav]"))
    const index = rows.findIndex((el) => el.ariaCurrent === "page")
    const next = rows[index + (event.key === "j" ? 1 : -1)]
    if (next) {
      event.preventDefault()
      next.click()
      next.scrollIntoView({ block: "nearest" })
    }
  }
}

function Shortcuts() {
  let dialog: HTMLDialogElement
  return (
    <dialog
      id="shortcuts"
      aria-label="Keyboard shortcuts"
      ref={(element) => {
        dialog = element
      }}
    >
      <header class="line">
        <h2>Keyboard shortcuts</h2>
        <button class="icon-button" aria-label="Close shortcuts" onClick={() => dialog.close()}>
          <Icon name="close" />
        </button>
      </header>
      <div class="line">
        Search tickets<kbd>/</kbd>
      </div>
      <div class="line">
        Next and previous tickets<kbd>J / K</kbd>
      </div>
      <div class="line">
        Send reply<kbd>Ctrl or ⌘ + Enter</kbd>
      </div>
      <div class="line">
        Close dialog<kbd>Esc</kbd>
      </div>
    </dialog>
  )
}

function reports(context: ReportOptions) {
  return function Reports() {
    let disposed = false
    let release: (() => void) | undefined
    onDispose(() => {
      disposed = true
      release?.()
    })
    function load(node: HTMLElement) {
      void import("./reports.tsx")
        .then(({ report }) => {
          if (disposed) return
          const Report = report(context)
          node.replaceChildren()
          release = mount(node, Report)
        })
        .catch(() => {
          if (!disposed) node.textContent = "Report unavailable. Reload to try again."
        })
    }
    return (
      <div class="panel" ref={load}>
        Loading report…
      </div>
    )
  }
}

type Session = {
  user: User
  nav: Navigation
  logout: () => void
  hasUnsent: () => boolean
  connect: ReturnType<typeof service>["connect"]
}
function workspace(account: Account, { user, nav, connect, logout, hasUnsent }: Session) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 15000, gcTime: 60000 } },
  })
  client.mount()
  const api = connect(account, client)
  const mail = delivery({ account, user, send: api.send, refresh: api.refresh })
  const edit = editing({ account, user, client, patch: api.patch, refresh: api.refresh })
  const Inbox = conversations({
    account,
    client,
    nav,
    api,
    Composer: mail.Composer,
    Tools: edit.Tools,
  })
  const Reports = reports({ account, client, totals: api.counts })
  const { Outbox } = mail

  function Side() {
    let confirm: HTMLDialogElement
    const current = source(nav)
    const available = source(online)
    const queue = source(mail.count)
    const totals = query(client, api.counts)
    const selected = current?.screen === "inbox" ? current.filters.filter : current?.screen
    return (
      <aside class="sidebar">
        <Brand />
        <div class="account">
          <span class={"monogram " + account}>{account === "aster" ? "A" : "F"}</span>
          <strong>{account === "aster" ? "Aster" : "Fern"}</strong>
          <Icon name="switch" />
          <select
            aria-label="Workspace"
            value={account}
            onChange={(e) => {
              const next = e.currentTarget.value
              if (next === "aster" || next === "fern") nav.go(inbox(next))
            }}
          >
            <option value="aster">Aster</option>
            <option value="fern">Fern</option>
          </select>
        </div>
        <nav aria-label="Ticket views">
          <h3>Views</h3>
          {views.map((view) => (
            <a
              key={view.id}
              class="nav-button"
              data-nav=""
              href={link(inbox(account, view.id))}
              aria-current={selected === view.id ? "page" : undefined}
            >
              <Icon name={view.icon} />
              {view.title}
              <span>{totals.data?.[view.id]}</span>
            </a>
          ))}
          <h3>Workspace</h3>
          <a
            data-nav=""
            class="nav-button"
            href={link({ account, screen: "outbox" })}
            aria-current={selected === "outbox" ? "page" : undefined}
          >
            <Icon name="send" />
            Outbox<span>{queue}</span>
          </a>
          <a
            data-nav=""
            class="nav-button"
            href={link({ account, screen: "reports" })}
            aria-current={selected === "reports" ? "page" : undefined}
          >
            <Icon name="report" />
            Reports
          </a>
        </nav>
        <div class="spacer" />
        <button class="nav-button keys" onClick={(event) => showShortcuts(event.currentTarget)}>
          <Icon name="keys" />
          Keyboard shortcuts<kbd>?</kbd>
        </button>
        <footer>
          <Avatar name={user.name} />
          <div>
            <strong>{user.name}</strong>
            <small>{available ? user.role : "Offline"}</small>
          </div>
          <button
            class="icon-button"
            aria-label="Sign out"
            title="Sign out"
            onClick={(event) => (hasUnsent() ? open(confirm, event.currentTarget) : logout())}
          >
            <Icon name="logout" />
          </button>
        </footer>
        <dialog
          class="sign-out"
          aria-labelledby="sign-out-title"
          ref={(element) => {
            confirm = element
          }}
        >
          <h2 id="sign-out-title">Discard unsent messages?</h2>
          <p>Signing out clears drafts and queued messages in both workspaces on this browser.</p>
          <div class="line">
            <button class="secondary" onClick={() => confirm.close()}>
              Cancel
            </button>
            <button
              class="primary"
              onClick={() => {
                confirm.close()
                logout()
              }}
            >
              Discard and sign out
            </button>
          </div>
        </dialog>
      </aside>
    )
  }
  function Workspace() {
    const current = source(nav)
    const connected = source(online)
    const small = source(narrow)
    let drawer: HTMLDialogElement
    return (
      <div class="workspace">
        {small ? (
          <>
            <div class="mobile">
              <button
                class="icon-button"
                aria-label="Open navigation"
                onClick={(event) => open(drawer, event.currentTarget)}
              >
                <Icon name="menu" />
              </button>
              <Brand />
              <span>{account}</span>
            </div>
            <dialog
              class="drawer"
              aria-label="Navigation"
              ref={(node) => {
                drawer = node
              }}
              onClick={(event) => {
                if (event.target instanceof Element && event.target.closest("a")) drawer.close()
              }}
            >
              <button
                aria-label="Close navigation"
                class="icon-button close-drawer"
                onClick={() => drawer.close()}
              >
                <Icon name="close" />
              </button>
              <Side />
            </dialog>
          </>
        ) : (
          <div class="rail">
            <Side />
          </div>
        )}
        <Shortcuts />
        <div class="surface">
          {!connected && (
            <div class="offline" role="status">
              Offline · Replies will wait for your connection.
            </div>
          )}
          {current?.screen === "inbox" ? (
            <Inbox filters={current.filters} id={current.id} />
          ) : current?.screen === "outbox" ? (
            <section class="panel mail-panel">
              <h1>Outbox</h1>
              <Outbox />
            </section>
          ) : (
            <Reports />
          )}
        </div>
      </div>
    )
  }
  return {
    hasUnsent: mail.hasUnsent,
    show(root: Element) {
      api.refresh()
      const stop = api.watch()
      const remove = mount(root, Workspace)
      return () => {
        stop()
        remove()
      }
    },
    stop(clear: boolean) {
      edit.stop()
      if (clear) mail.clear()
      else mail.stop()
      client.unmount()
      client.clear()
    },
  }
}

export function start(root: Element, options: Omit<Session, "nav" | "hasUnsent">) {
  const sessions = new Map<Account, ReturnType<typeof workspace>>()
  const nav = navigation(visit)
  let active: Account | undefined
  let release: (() => void) | undefined
  function visit(target: Route | undefined) {
    if (target && active === target.account) return
    release?.()
    active = target?.account
    if (!target) {
      release = mount(root, () => (
        <div class="empty">
          <h1>Unknown link</h1>
          <a href="/aster/inbox" data-nav="">
            Open inbox
          </a>
        </div>
      ))
      return
    }
    const session = sessions.get(target.account)
    if (session) release = session.show(root)
  }
  // Both local accounts can have a previously queued reply waiting to resume.
  const hasUnsent = () => Array.from(sessions.values()).some((session) => session.hasUnsent())
  for (const account of ["aster", "fern"] as const)
    sessions.set(account, workspace(account, { ...options, nav, hasUnsent }))
  visit(nav.get())
  document.addEventListener("keydown", shortcuts)
  return (clear = false) => {
    document.removeEventListener("keydown", shortcuts)
    nav.stop()
    release?.()
    for (const session of sessions.values()) session.stop(clear)
  }
}
