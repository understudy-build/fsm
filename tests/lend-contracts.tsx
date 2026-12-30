/** @jsxImportSource @understudy-build/fsm/dom */
import * as f from "@understudy-build/fsm"
import { element, elements, machine, type ElementRef } from "@understudy-build/fsm/dom"

const field = f.resource("field", f.data<{ readonly select: () => void }>)
const form = f.machine("on", {
  on: {
    go: f.stay(() => f.start("select", undefined)),
    select: field.call((field) => field.select()),
  },
})

function Field({ field }: { field: ElementRef<HTMLInputElement> }) {
  return <input ref={field} />
}

export function Form() {
  const input = element<HTMLInputElement>()
  const rows = elements<HTMLLIElement, string, number>()
  const view = machine(form, { resources: { field: input } })
  return (
    <form onSubmit={() => view.send.go()}>
      <Field field={input} />
      <input ref={(node) => node.select()} />
      {/* @ts-expect-error a button is no input */}
      <button ref={input} />
      <ul lend={rows.of("page 1")}>
        <li lend={rows.at(1)} />
        {/* @ts-expect-error rows are numbered */}
        <li lend={rows.at("1")} />
        {/* @ts-expect-error a list places each row by its ID */}
        <li lend={rows} />
        {/* @ts-expect-error a row is a list item */}
        <button lend={rows.at(2)} />
      </ul>
    </form>
  )
}

export function Mapped() {
  const input = element<HTMLInputElement>()
  const view = machine(form, {
    resources: { field: input.map((node) => ({ select: () => node.setSelectionRange(0, 1) })) },
  })
  // @ts-expect-error undefined already means that nothing is there
  input.map((node) => node.form?.id)
  return <input ref={input} name={view.state} />
}

export function Missing() {
  // @ts-expect-error the machine needs a field
  const view = machine(form)
  return <output>{view.state}</output>
}

export function Wrong() {
  const button = element<HTMLButtonElement>()
  // @ts-expect-error a button cannot select its text
  const view = machine(form, { resources: { field: button } })
  return <output>{view.state}</output>
}

type Target = { readonly result: string; readonly id: number }
const row = f.resource("row", {
  key: f.data<Target>,
  value: f.data<{ readonly focus: () => void } | null>,
})
const list = f.machine(
  { state: "on", data: { result: "page 1", id: 1 } },
  {
    on: f.on(f.data<Target>, {
      focus: row.watch()((row) => row?.focus(), { at: (target) => target }),
    }),
  },
)
const sure = f.resource("row", {
  key: f.data<Target>,
  value: f.data<{ readonly focus: () => void }>,
})
const hasty = f.machine(
  { state: "on", data: { result: "page 1", id: 1 } },
  {
    on: f.on(f.data<Target>, {
      focus: sure.watch()((row) => row.focus(), { at: (target) => target }),
    }),
  },
)

export function List() {
  const rows = elements<HTMLLIElement, string, number>()
  const view = machine(list, { resources: { row: rows } })
  // @ts-expect-error a result can come without the row
  const other = machine(hasty, { resources: { row: rows } })
  return <output>{view.state === other.state}</output>
}
