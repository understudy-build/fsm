import { child, type ChildOf, group, join, position, type TreeOf } from "../src/compose.js"
import * as f from "../src/index.js"
import { useMachine } from "../src/react.js"
import { simulate } from "../src/verify.js"

// Only its declaration decides whether a child is single, conditional, keyed or joined. The packed
// library must give the same answer in an app that leaves exactOptionalPropertyTypes off.
const panel = f.machine("visible", { visible: { hide: "hidden" }, hidden: { move: "visible" } })
const tab = f.machine("shown", { shown: { rename: "edited" }, edited: { save: "shown" } })
const player = f.machine("paused", {
  paused: f.on(f.discard, { play: "playing" }),
  playing: {
    pause: "paused",
    single: child(panel),
    options: child(panel, { done: {} }),
    conditional: child(panel, { when: () => true }),
    keyed: child(tab).each(() => ["a", "b"] as const),
    pair: join({ left: [panel, "hidden"], right: [panel, "hidden"] }, "paused"),
  },
})
const grouped = f.machine("a", {
  open: group({ a: { go: "b" }, b: { go: "a" } }, { shared: child(panel) }),
})
const nested = f.machine("on", { on: { player: child(player) } })

type Same<A, B> = [A, B] extends [B, A] ? true : false
declare function same<A, B>(equal: Same<A, B>): void
type Each<Child> = ReadonlyMap<"a" | "b", Child>

const { children } = f.actor(player)
type Handles = Required<typeof children>
same<Handles["single" | "options" | "conditional" | "left" | "right"], ChildOf<typeof panel>>(true)
same<Handles["keyed"], Each<ChildOf<typeof tab>>>(true)
children.single?.view.send.hide?.()
children.options?.view.send.hide?.()
children.conditional?.view.send.hide?.()
children.left?.view.send.hide?.()
children.right?.view.send.hide?.()
children.keyed?.get("a")?.view.send.rename?.()
// @ts-expect-error a single child is not a map
void children.single?.size
// @ts-expect-error each key has its own child
void children.keyed?.view
// Listing keyed children infers from each handle or view, and must keep its exact type.
const tabs = children.keyed ?? new Map<never, never>()
const listed = [...tabs].map(([key, item]) => ({ key, item }))
same<typeof listed, { key: "a" | "b"; item: ChildOf<typeof tab> }[]>(true)
for (const { item } of listed) item.view.send.rename?.()
// @ts-expect-error a listed child sends only the events of its machine
for (const { item } of listed) item.view.send.hide?.()
f.actor(grouped).children.shared?.view.send.hide?.()
f.actor(nested).children.player?.children.single?.view.send.hide?.()

export function usePlayer() {
  const view = useMachine(player)
  if (!view.is("playing")) return
  const { single, options, conditional, left, right, keyed } = view.children
  for (const item of [single, options, conditional, left, right]) item?.send.hide?.()
  keyed?.get("a")?.send.rename?.()
  same<NonNullable<typeof single>, f.ViewOf<typeof panel>>(true)
  same<NonNullable<typeof keyed>, Each<f.ViewOf<typeof tab>>>(true)
  const shown = [...(keyed ?? [])].map(([key, item]) => ({ key, item }))
  same<typeof shown, { key: "a" | "b"; item: f.ViewOf<typeof tab> }[]>(true)
  for (const { item } of shown) if (item.is("edited")) item.send.save()
  // @ts-expect-error a listed view must be narrowed before an event of one state
  for (const { item } of shown) item.send.save()
  // @ts-expect-error a single child is not a map
  void single?.size
  // @ts-expect-error each key has its own child
  void keyed?.send
}
export function useGrouped() {
  useMachine(grouped).children.shared?.send.hide?.()
  useMachine(nested).children.player?.children.single?.send.hide?.()
}

const { position: playing } = position(player).next.play()
const slots = playing.children
if (slots.single.is("visible")) slots.single.next.hide()
if (slots.options.is("visible")) slots.options.next.hide()
if (slots.conditional?.is("visible")) slots.conditional.next.hide()
if (slots.left?.is("visible")) slots.left.next.hide()
if (slots.right?.is("visible")) slots.right.next.hide()
same<typeof slots.keyed, Each<TreeOf<typeof tab>>>(true)
// @ts-expect-error a condition can leave the child out
void slots.conditional.state
// @ts-expect-error a join drops each member that finishes
void slots.left.state
playing.advance("single", (item) => (item.is("visible") ? item.next.hide() : item))
playing.advance("keyed", {
  key: "a",
  step: (item) => (item.is("shown") ? item.next.rename() : item),
})
// @ts-expect-error a single child has no key
playing.advance("single", { key: "a", step: (item) => item })
position(grouped).children.shared.is("visible")

const run = simulate(player)
run.children.single?.send("hide")
run.children.options?.send("hide")
run.children.conditional?.send("hide")
run.children.left?.send("hide")
run.children.right?.send("hide")
run.children.keyed?.get("a")?.send("rename")
// @ts-expect-error a single child is not a map
void run.children.single?.size
// @ts-expect-error each key has its own child
void run.children.keyed?.send
simulate(grouped).children.shared?.send("hide")
