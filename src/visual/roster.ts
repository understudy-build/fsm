import { caller, site } from "../facts.js"
import { birthOf, label, running, type Scope } from "../journal.js"
import { h, type Drawn } from "./dom.js"

/** An actor that the page did not start: a recording that runs again, or a production actor. */
export type Extra = { readonly scope: Scope; readonly name: string; readonly differs?: string }
type Hands = {
  readonly chosen: Scope | undefined
  readonly choose: (scope: Scope) => void
  readonly render: () => void
}

/** The actors that the panel can show, and what it calls them. */
export function roster(extras: Extra[]) {
  /** The actor behind each copy that a simulation runs. */
  const copies = new WeakMap<Scope, Scope>()
  const apps = () => {
    const live = running().filter(
      (scope) => !copies.has(scope) && !extras.some((extra) => extra.scope === scope),
    )
    const stopped = live.filter(({ over }) => over === "stop")
    // Stopped actors stay in memory until the engine collects them.
    return [
      ...live.filter(({ over }) => over !== "stop"),
      ...extras.map(({ scope }) => scope),
      ...stopped.slice(-5),
    ]
  }
  /** Actors of the same machine count up, in the order that the panel met them. */
  const numbers = new WeakMap<Scope, number>()
  const counts = new WeakMap<object, number>()
  function numberOf(scope: Scope) {
    const known = numbers.get(scope)
    if (known) return known
    const kind = scope.model ?? numbers
    const next = (counts.get(kind) ?? 0) + 1
    counts.set(kind, next)
    numbers.set(scope, next)
    return next
  }
  /** The file of a machine names it, with its line when the file has several. */
  function nameOf(scope: Scope): string {
    if (scope.above) return label(scope)
    const source = copies.get(scope)
    if (source) return nameOf(source)
    const extra = extras.find((item) => item.scope === scope)?.name
    if (extra) return extra
    const birth = ({ model }: Scope) =>
      /([^/\\]+?)\.\w+(:\d+):\d+$/.exec((model && caller(birthOf(model))) ?? "")
    const [, file = "actor", line] = birth(scope) ?? []
    const shares = apps().some((other) => other.model !== scope.model && birth(other)?.[1] === file)
    const number = numberOf(scope)
    return file + (shares && line ? line : "") + (number > 1 ? ` ${number}` : "")
  }

  /** The actors whose children are all listed. */
  const whole = new WeakSet<Scope>()
  function actors(list: readonly Scope[], { chosen, choose, render }: Hands): Drawn {
    const line = (scope: Scope): Drawn => {
      const below = [...scope.below]
      const visible = whole.has(scope) ? below : below.slice(0, 20)
      return h("li", { class: scope.over === "stop" ? "stopped" : undefined }, [
        h(
          "button",
          {
            type: "button",
            title: scope.above || copies.has(scope) ? undefined : site(scope),
            "aria-current": scope === chosen ? "true" : undefined,
            onclick: () => choose(scope),
          },
          [
            h("span", { class: "name" }, nameOf(scope)),
            h("span", { class: "state" }, scope.over === "stop" ? "stopped" : scope.read().state),
          ],
        ),
        below.length > 0 &&
          h("ul", {}, [
            ...visible.map(line),
            below.length > visible.length &&
              h("li", {}, [
                h(
                  "button",
                  {
                    type: "button",
                    onclick: () => {
                      whole.add(scope)
                      render()
                    },
                  },
                  `${below.length - visible.length} more`,
                ),
              ]),
          ]),
      ])
    }
    return h("nav", { class: "actors", "aria-label": "Actors" }, [
      h("h2", {}, "Actors"),
      list.length
        ? h("ul", {}, list.map(line))
        : h(
            "p",
            {},
            "No actor is in memory. Production builds do not list theirs: pass one to inspect.",
          ),
    ])
  }

  return { apps, copies, nameOf, actors }
}
