import type { TaskOf } from "@understudy-build/fsm"
import { useMachine } from "@understudy-build/fsm/react"

import { search } from "./cases.js"

export function Search({
  lookup,
  onSelect,
}: {
  lookup: TaskOf<typeof search, "lookup">
  onSelect: (place: string) => void
}) {
  const { send, state } = useMachine(search, { tasks: { lookup } })
  async function submit(city: string) {
    const { lookup } = await send.search({ city }).settled
    if (lookup.status === "done") onSelect(lookup.value.place)
  }
  return (
    <section>
      <button onClick={() => void submit("Paris")}>Paris</button>
      <button onClick={() => void submit("Lyon")}>Lyon</button>
      <output>{state}</output>
    </section>
  )
}
