import { corpus } from "../corpus/index.js"
import type { Frame } from "../corpus/suite.js"

type Note = {
  code: string
  file: string
  title: string
  schedule: Record<string, { input: string; observation: string }[]>
}

function format(value: unknown, pretty = false) {
  return (
    JSON.stringify(
      value,
      (_, v: unknown) => {
        if (v instanceof Map) return { Map: [...v] }
        if (v instanceof Set) return { Set: [...v] }
        if (typeof v === "number" && !Number.isFinite(v)) return String(v)
        if (typeof v === "bigint") return v + "n"
        if (v === undefined) return "undefined"
        return v
      },
      pretty ? 2 : undefined,
    ) ?? "undefined"
  )
}

export function mount(root: HTMLElement, notes: Record<string, Note>) {
  const option = (text: string) => {
    const item = document.createElement("option")
    item.value = item.textContent = text
    return item
  }
  const label = (selector: string) => root.querySelector<HTMLElement>(selector)!
  const button = (id: string) => root.querySelector<HTMLButtonElement>("#" + id)!
  const filter = root.querySelector<HTMLInputElement>("#filter")!
  const cases = root.querySelector<HTMLSelectElement>("#case")!
  const runs = root.querySelector<HTMLSelectElement>("#run")!
  const timeline = label("#steps")
  const panel = label("#panel")
  const find = () => corpus.find((c) => c.path === cases.value)!
  const total = corpus.reduce((n, c) => n + c.runs.length, 0)
  label("#totals").textContent = corpus.length + " cases · " + total + " runs"
  let frames: Frame[] = []
  let position = 0
  function render(i: number) {
    const current = find()
    const frame = frames[i]!
    const prev = frames[i - 1]?.data ?? current.initial
    position = i
    button("prev").disabled = button("restart").disabled = i === 0
    button("last").disabled = button("next").disabled = i === frames.length - 1
    label("#position").textContent = "Event " + (i + 1) + " of " + frames.length
    timeline.querySelector("[aria-current]")?.removeAttribute("aria-current")
    const selected = timeline.children[i] as HTMLElement
    selected.setAttribute("aria-current", "step")
    timeline.scrollLeft =
      selected.offsetLeft - timeline.offsetLeft - (timeline.clientWidth - selected.offsetWidth) / 2
    const note = notes[current.path]!.schedule[runs.value]![frame.row]!
    label("#input").textContent = note.input
    label("#observed").textContent = frames[i + 1]?.row === frame.row ? "" : note.observation
    label("#call").textContent =
      frame.event._tag + "(" + ("payload" in frame.event ? format(frame.event.payload) : "") + ")"
    const body = label("tbody")
    body.replaceChildren()
    for (const key of new Set([...Object.keys(prev), ...Object.keys(frame.data)])) {
      const before = format(Reflect.get(prev, key))
      const after = format(Reflect.get(frame.data, key))
      if (before === after) continue
      const row = document.createElement("tr")
      for (const text of [key, before, after]) {
        const cell = document.createElement("td")
        const code = document.createElement("code")
        code.textContent = text.length > 280 ? text.slice(0, 279) + "…" : text
        cell.append(code)
        row.append(cell)
      }
      body.append(row)
    }
    if (!body.children.length) {
      const cell = document.createElement("td")
      cell.colSpan = 3
      cell.textContent = "No fields changed."
      const row = document.createElement("tr")
      row.append(cell)
      body.append(row)
    }
    label("#effects pre").textContent = frame.outputs.length ? format(frame.outputs, true) : "None"
    label("#snapshot pre").textContent = format(frame.data, true)
  }
  function play(preferred?: number) {
    const current = find()
    const run = current.runs.find((r) => r.name === runs.value)!
    frames = run.play()
    timeline.replaceChildren()
    frames.forEach(({ event }, index) => {
      const step = document.createElement("button")
      const number = document.createElement("span")
      number.textContent = String(index + 1)
      step.append(number, event._tag)
      step.onclick = () => render(index)
      timeline.append(step)
    })
    render(Math.min(preferred ?? 0, frames.length - 1))
  }
  function open(preferred?: string) {
    const current = find()
    const note = notes[current.path]!
    label("#title").textContent = note.title
    label("#source summary").textContent = "TypeScript model · " + note.file
    label("#source pre").textContent = note.code
    runs.replaceChildren(...current.runs.map((r) => option(r.name)))
    if (preferred && current.runs.some((run) => run.name === preferred)) runs.value = preferred
    play(preferred ? 1 : 0)
  }
  function search(preferred?: string) {
    const needle = filter.value.trim().toLowerCase()
    const matches = corpus.filter((c) =>
      (c.path + " " + notes[c.path]!.title).toLowerCase().includes(needle),
    )
    panel.hidden = runs.disabled = cases.disabled = !matches.length
    label("#empty").hidden = !!matches.length
    cases.replaceChildren(...matches.map((c) => option(c.path)))
    if (!matches.length) {
      runs.replaceChildren()
      return
    }
    if (preferred) cases.value = preferred
    open(preferred ? "Compile first" : undefined)
  }
  filter.oninput = () => search()
  cases.onchange = () => open()
  runs.onchange = () => play()
  button("restart").onclick = () => render(0)
  button("prev").onclick = () => render(position - 1)
  button("next").onclick = () => render(position + 1)
  button("last").onclick = () => render(frames.length - 1)
  search("original/graphs/pipeline")
}
