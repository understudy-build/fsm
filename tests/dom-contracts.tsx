/** @jsxImportSource @understudy-build/fsm/dom */
import type { QueryClient } from "@tanstack/query-core"
import * as f from "@understudy-build/fsm"
import {
  actor,
  batch,
  deferred,
  Fragment,
  machine,
  source,
  type Source,
} from "@understudy-build/fsm/dom"
import { query } from "@understudy-build/fsm/query"

import { documents, type Store } from "../examples/auto-save-dom.js"
import { drafts } from "../examples/auto-save.js"
import { DraftForm } from "../examples/draft-form.js"

export function Types(client: QueryClient) {
  // @ts-expect-error the save task is required
  machine(drafts)
  // @ts-expect-error workflow services have checked names
  machine(drafts, { tasks: { save: async () => {}, typo: async () => {} } })
  const view = machine(drafts, {
    tasks: {
      save: async (text) => {
        text.toUpperCase()
      },
    },
  })
  // @ts-expect-error edits take an object
  view.send.edit("wrong")
  // @ts-expect-error the private task completion is never a user action
  view.send.save()
  const result = query(client, {
    queryKey: ["text", view.state],
    enabled: view.state !== "saving",
    queryFn: async ({ queryKey }) => queryKey[1],
    placeholderData: (previous) => previous,
    select: (text) => text.length,
  })
  // @ts-expect-error the selected result is a number
  result.data?.toUpperCase()
  const { edit, retry } = view.send
  const text = String(result.data ?? "")
  const form = (
    <DraftForm key={view.state} text={text} status={view.state} onEdit={edit} onRetry={retry} />
  )
  const group = <Fragment key={1}>{form}</Fragment>
  // @ts-expect-error a component key must be a string or number
  const badKey = <Lamp key={{ id: 1 }} />
  // @ts-expect-error a fragment follows the same key contract
  const badGroup = <Fragment key={false}>{form}</Fragment>
  const badText = (
    // @ts-expect-error the child needs a string, even when the value comes from Query
    <DraftForm text={result.data ?? 0} status={view.state} onEdit={edit} onRetry={retry} />
  )
  // @ts-expect-error a retry cannot supply an edit payload
  const badRetry = <DraftForm text={text} status={view.state} onEdit={edit} onRetry={edit} />
  // @ts-expect-error disabled is boolean
  const wrong = <button disabled="yes" />
  // @ts-expect-error a textarea event is not a video event
  const invalid = <textarea onInput={(e) => e.currentTarget.play()} />
  return (
    <div>
      {group}
      {badKey}
      {badGroup}
      {badText}
      {badRetry}
      {wrong}
      {invalid}
      {result.data?.toFixed()}
    </div>
  )
}

export function Lamp() {
  const view = machine(f.machine("off", { off: { power: "on" }, on: { power: "off" } }))
  return <button onClick={view.send.power}>{view.state}</button>
}

export function Borrowed({
  session,
  store,
}: {
  session: f.ActorOf<typeof drafts>
  store: Source<string>
}) {
  const view = actor(session)
  const name = source(store)
  const length: number = name.length
  const preview = deferred(name)
  // @ts-expect-error a deferred string keeps its original type
  preview.toFixed()
  // @ts-expect-error a borrowed action still checks the edit payload
  view.send.edit(name)
  // @ts-expect-error the store supplies a string
  name.toFixed()
  return (
    <button title={name} data-length={length} onClick={() => view.send.edit({ draft: name })}>
      {preview.toUpperCase()}
    </button>
  )
}

export function grouped(session: f.ActorOf<typeof drafts>) {
  const result = batch(() => session.view.send.edit({ draft: "Edited" }))
  // @ts-expect-error a synchronous batch returns the action result directly
  result.then()
  return result.status
}

export function Accounts(client: QueryClient, store: Store) {
  // @ts-expect-error a client alone cannot bind a document store
  documents({ client })
  const invalid = { ...store, write: async (_id: string, _options: { text: number }) => {} }
  // @ts-expect-error a draft is text
  documents({ client, store: invalid })
  const work = documents({ client, store })
  return <work.Editor id="notes" />
}
