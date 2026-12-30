/** @jsxImportSource @understudy-build/fsm/dom */
import * as f from "@understudy-build/fsm"
import { machine, mount } from "@understudy-build/fsm/dom"

const draft = f.machine(
  { state: "editing", data: "Notes" },
  { editing: f.on(f.data<string>, { edit: f.stay((_, text: string) => text) }) },
)

function Draft() {
  const view = machine(draft)
  return (
    <input
      aria-label="Draft"
      value={view.data}
      onInput={(e) => view.send.edit(e.currentTarget.value)}
    />
  )
}

const order = f.machine("ascending", {
  ascending: { reverse: "descending" },
  descending: { reverse: "ascending" },
})

export function fieldnotes(size: number) {
  const notes = Array.from({ length: size }, (_, id) => ({ id, title: "Note " + id }))
  const marks = f.machine(
    { state: "open", data: new Set<number>() },
    {
      open: f.on(f.data<ReadonlySet<number>>, {
        toggle: f.stay((before, id: number) => {
          const next = new Set(before)
          if (!next.delete(id)) next.add(id)
          return next
        }),
        invert: f.stay(
          (before) => new Set(notes.filter((note) => !before.has(note.id)).map((note) => note.id)),
        ),
      }),
    },
  )

  function Fieldnotes() {
    const { data: selected, send } = machine(marks)
    const sort = machine(order)
    const rows = sort.state === "ascending" ? notes : notes.toReversed()
    const count = rows.filter((note) => selected.has(note.id)).length
    return (
      <main>
        <button onClick={send.invert}>Invert</button>
        <button onClick={sort.send.reverse} aria-pressed={sort.state === "descending"}>
          {sort.state === "ascending" ? "Newest first" : "Oldest first"}
        </button>
        <output>{count} selected</output>
        <ul>
          {rows.map((note) => (
            <li key={note.id}>
              <button aria-pressed={selected.has(note.id)} onClick={() => send.toggle(note.id)}>
                {note.title}
              </button>
              {note.id === 0 && <Draft />}
            </li>
          ))}
        </ul>
      </main>
    )
  }
  return mount(document.body, () => <Fieldnotes />)
}

export function roastery(size: number) {
  const blends = Array.from({ length: size }, (_, id) => ({ id, cents: 400 + (id % 101) }))
  const cart = f.machine(
    { state: "open", data: new Map<number, number>() },
    {
      open: f.on(f.data<ReadonlyMap<number, number>>, {
        add: f.stay((before, id: number) => new Map(before).set(id, (before.get(id) ?? 0) + 1)),
        all: f.stay((before) => new Map(blends.map(({ id }) => [id, (before.get(id) ?? 0) + 1]))),
      }),
    },
  )
  function Roastery() {
    const { data: quantities, send } = machine(cart)
    const subtotal = blends.reduce(
      (sum, blend) => sum + blend.cents * (quantities.get(blend.id) ?? 0),
      0,
    )
    const delivery = subtotal === 0 || subtotal >= 12500 ? 0 : 800
    return (
      <main>
        <button onClick={send.all}>Add one of each</button>
        <output>
          {subtotal} + {delivery} = {subtotal + delivery}
        </output>
        <ul>
          {blends.map((blend) => (
            <li key={blend.id}>
              <button onClick={() => send.add(blend.id)}>
                Blend {blend.id} × {quantities.get(blend.id) ?? 0}
              </button>
              <span>{blend.cents * (quantities.get(blend.id) ?? 0)}</span>
            </li>
          ))}
        </ul>
      </main>
    )
  }
  return mount(document.body, () => <Roastery />)
}
