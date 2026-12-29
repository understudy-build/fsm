"use client"

import { useMachine } from "@understudy-build/fsm/react"

import { places } from "./places"

export function Screen({ city }: { city: string }) {
  const view = useMachine(places, { initial: { state: "loading", data: { city } } })
  return (
    <main>
      <output>
        {view.match({
          loading: ({ data }) => `Loading ${data.city}`,
          ready: ({ data }) => `${data.place}: ${data.votes}`,
          failed: () => "Failed",
        })}
      </output>
      <button type="button" disabled={view.state !== "ready"} onClick={() => view.send.vote?.()}>
        Vote
      </button>
    </main>
  )
}
