// SVG masks keep the icons in the surrounding text color. The renderer
// creates HTML elements, so an inline <svg> would have the wrong namespace.
const strokes: Record<string, string> = {
  inbox: "M3 14 6 5h12l3 9v5H3z M3 14h5l2 2h4l2-2h5",
  user: "M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0z M4 21a8 7 0 0 1 16 0",
  users:
    "M12 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0z M2 20a6 6 0 0 1 12 0 M16 4a4 4 0 0 1 0 8 M17 15q5 1 5 5",
  urgent: "M12 3 2 20h20z M12 9v4m0 3v.2",
  check: "M4 12l5 5L20 6",
  done: "M21 12a9 9 0 1 1-9-9q2 0 3 .5 M8 11l4 4L21 5",
  send: "M21 3 3 10l8 3 3 8z M11 13 21 3",
  report: "M3 20h18 M6 16v-5m6 5V4m6 12V8",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0z M15 15l6 6",
  clock: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z M12 7v5l3 2",
  edit: "M4 16 16 4q2-2 4 0t0 4L8 20l-5 1z M14 6l4 4",
  flag: "M5 21V4q4-2 7 0t7 0v10q-4 2-7 0t-7 0",
  circle: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z",
  close: "M6 6l12 12M18 6 6 18",
  right: "m9 6 6 6-6 6",
  left: "m15 6-6 6 6 6",
  up: "m6 15 6-6 6 6",
  down: "m6 9 6 6 6-6",
  switch: "m8 9 4-4 4 4m-8 6 4 4 4-4",
  alert: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z M12 7v6m0 3v.1",
  note: "M4 3h16v12l-6 6H4z M14 21v-6h6 M8 8h8m-8 4h4",
  reply: "M10 6 3 12l7 6v-4q7 0 11 5 0-11-11-10z",
  undo: "M4 4v7h7 M4 11a9 8 0 1 1 2 8",
  refresh: "M4 4v7h7 M4 11a8 8 0 0 1 15-3 M20 20v-7h-7 M20 13a8 8 0 0 1-15 3",
  trash: "M4 6h16M9 6V3h6v3m3 0-1 15H7L6 6m4 4v7m4-7v7",
  mail: "M3 5h18v14H3z M3 6l9 7 9-7",
  logout: "M10 4H4v16h6 M9 12h12m-5-5 5 5-5 5",
  link: "M9 15l6-6 M8 10 5 13a4 4 0 0 0 6 6l3-3 M16 14l3-3a4 4 0 0 0-6-6l-3 3",
  keys: "M2 5h20v14H2z M6 9h.1m3.9 0h.1m3.9 0h.1m3.9 0h.1M6 12h.1m3.9 0h.1m3.9 0h.1m3.9 0h.1M8 15h8",
  menu: "M3 6h18M3 12h18M3 18h18",
  info: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z M12 11v5m0-9v.1",
  arrow: "M4 12h16m-6-6 6 6-6 6",
}
const masks = Object.fromEntries(
  Object.entries(strokes).map(([name, d]) => {
    const shape = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`
    return [name, `mask-image:url("data:image/svg+xml,${encodeURIComponent(shape)}")`]
  }),
)
export function Icon({ name }: { name: string }) {
  return <span aria-hidden="true" class="icon" style={masks[name] ?? ""} />
}

export function Brand() {
  return (
    <div class="brand">
      <span class="mark" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
      Relay
    </div>
  )
}

export function Avatar({ name }: { name: string }) {
  const initials = name
    .split(" ")
    .map((part) => part.charAt(0))
    .slice(0, 2)
    .join("")
  const tone = (name.charCodeAt(0) + name.length) % 6
  return (
    <span class={"avatar tone-" + tone} aria-hidden="true">
      {initials}
    </span>
  )
}
