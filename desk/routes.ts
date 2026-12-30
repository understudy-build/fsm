import * as v from "valibot"

import { Account, Filters, positive, type Filter } from "./domain.ts"

export type Route = { account: Account } & (
  | { screen: "inbox"; filters: Filters; id?: number }
  | { screen: "reports" | "outbox" }
)
export const views: { id: Filter; title: string; icon: string }[] = [
  { id: "all", title: "Inbox", icon: "inbox" },
  { id: "mine", title: "Assigned to me", icon: "user" },
  { id: "unassigned", title: "Unassigned", icon: "users" },
  { id: "urgent", title: "Urgent", icon: "urgent" },
  { id: "closed", title: "Closed", icon: "done" },
]

export function inbox(account: Account, filter: Filter = "all"): Route {
  return { account, screen: "inbox", filters: { q: "", page: 1, filter } }
}

const idFromPath = v.pipe(v.string(), v.regex(/^[1-9]\d*$/), v.toNumber(), positive)
export function route(url: URL): Route | undefined {
  if (url.pathname === "/") return inbox("aster")
  const match = /^\/(aster|fern)\/(inbox|reports|outbox)(?:\/([^/]+))?\/?$/.exec(url.pathname)
  if (!match) return
  const account = v.parse(Account, match[1])
  const screen = match[2]
  const id = match[3]
  if (screen === "reports" || screen === "outbox") return id ? undefined : { screen, account }
  const params = url.searchParams
  for (const key of ["page", "filter", "q"]) if (params.getAll(key).length > 1) return
  const page = v.safeParse(idFromPath, params.get("page") ?? "1")
  if (!page.success) return
  const filters = v.safeParse(Filters, {
    q: params.get("q") ?? "",
    page: page.output,
    filter: params.get("filter") ?? "all",
  })
  if (!filters.success) return
  const base = { account, screen: "inbox" as const, filters: filters.output }
  if (!id) return base
  const parsed = v.safeParse(idFromPath, id)
  return parsed.success ? { ...base, id: parsed.output } : undefined
}

export function link(target: Route) {
  let path = "/" + target.account + "/" + target.screen
  if (target.screen !== "inbox") return path
  if (target.id) path += "/" + target.id
  const params = new URLSearchParams()
  const { filter, page, q } = target.filters
  if (filter !== "all") params.set("filter", filter)
  if (q) params.set("q", q)
  if (page !== 1) params.set("page", String(page))
  return path + (params.size ? "?" + params.toString() : "")
}

export function navigation(onVisit: (target: Route | undefined) => void) {
  let current = route(new URL(location.href))
  const readers = new Set<() => void>()
  function publish(target: Route | undefined) {
    current = target
    onVisit(target)
    for (const listener of Array.from(readers)) listener()
  }
  function go(target: Route, { replace = false } = {}) {
    const path = link(target)
    if (path === location.pathname + location.search) return
    if (replace) history.replaceState(null, "", path)
    else history.pushState(null, "", path)
    publish(target)
  }
  function click(event: MouseEvent) {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.altKey
    )
      return
    const anchor =
      event.target instanceof Element
        ? event.target.closest<HTMLAnchorElement>("a[data-nav]")
        : null
    if (!anchor || anchor.origin !== location.origin) return
    const target = route(new URL(anchor.href))
    if (!target) return
    event.preventDefault()
    go(target)
  }
  function back() {
    publish(route(new URL(location.href)))
  }
  window.addEventListener("popstate", back)
  document.addEventListener("click", click)
  return {
    get: () => current,
    subscribe(listener: () => void) {
      readers.add(listener)
      return () => readers.delete(listener)
    },
    go,
    stop() {
      window.removeEventListener("popstate", back)
      document.removeEventListener("click", click)
      readers.clear()
    },
  }
}
export type Navigation = ReturnType<typeof navigation>
