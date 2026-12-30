/** @jsxImportSource @understudy-build/fsm/dom */
import * as f from "@understudy-build/fsm"
import { machine, mount } from "@understudy-build/fsm/dom"

const notes = ["A", "B", "C"].map((id) => ({ id }))
const order = f.machine("first", {
  first: { reverse: "last" },
  last: { reverse: "first" },
})

const marks = f.machine(
  { state: "open", data: new Set<string>() },
  {
    open: f.on(f.data<Set<string>>, {
      toggle: f.stay((before, id: string) => {
        const next = new Set(before)
        if (!next.delete(id)) next.add(id)
        return next
      }),
    }),
  },
)

const draft = f.machine(
  { state: "editing", data: "Notes" },
  {
    editing: f.on(f.data<string>, {
      rename: f.to("editing", (_, title: string) => title || f.refuse("required")),
    }),
  },
)

const save = f.machine("idle", {
  idle: { submit: "saving" },
  saving: f.on(f.data<{ title: string }>, {
    persist: f.task({ input: "title", done: "saved", fail: "failed" }),
  }),
  failed: { retry: "saving" },
  saved: { submit: "saving" },
})

export function open(persist: f.TaskOf<typeof save, "persist">) {
  function Save({ title }: { title: string }) {
    const view = machine(save, { tasks: { persist } })
    switch (view.state) {
      case "saving":
        if (title !== view.data.title) break
        return <button disabled>Saving {view.data.title}</button>
      case "failed":
        return <button onClick={() => view.send.retry({ title })}>Retry</button>
      case "saved":
        return <button onClick={() => view.send.submit({ title })}>Save again</button>
      case "idle":
        return <button onClick={() => view.send.submit({ title })}>Save</button>
    }
    return <button disabled>Unsaved changes</button>
  }

  function Editor() {
    const view = machine(draft)
    return (
      <section>
        <input
          aria-label="Title"
          value={view.data}
          onInput={(e) => view.send.rename(e.currentTarget.value)}
        />
        <Save title={view.data} />
      </section>
    )
  }

  function Notebook() {
    const { data: selected, send } = machine(marks)
    const sort = machine(order)
    const rows = sort.state === "first" ? notes : notes.toReversed()
    const count = rows.filter((note) => selected.has(note.id)).length
    return (
      <main>
        <button onClick={sort.send.reverse}>Reverse</button>
        <button
          onClick={() => {
            send.toggle("A")
            send.toggle("C")
          }}
        >
          Toggle ends
        </button>
        <output>{count} selected</output>
        <ul>
          {rows.map((note) => (
            <li key={note.id}>
              <button aria-pressed={selected.has(note.id)} onClick={() => send.toggle(note.id)}>
                {note.id}
              </button>
              {note.id === "A" && <Editor />}
            </li>
          ))}
        </ul>
      </main>
    )
  }
  return mount(document.body, () => <Notebook />)
}
