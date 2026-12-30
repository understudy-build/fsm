import * as f from "@understudy-build/fsm"

export type Hit = { readonly id: string; readonly title: string }
/** The hits of one search. The next search makes another list, even when it finds the same records. */
export type Hits = readonly Hit[]
type Target = { readonly result: Hits; readonly id: string }
type Row = { readonly focus: () => void; readonly scrollIntoView: () => void }
type Listed = { readonly hits: Hits; readonly missed?: string }
type Revealing = { readonly hits: Hits; readonly target: Target }

/** Null once the page shows the result without this row. */
const row = f.resource("row", { key: f.data<Target>, value: f.data<Row | null> })

// Another search answers another question, even when it finds the same record. It ends the old intent.
const arrive = f.to("listed", (_: Listed | Revealing, hits: Hits) => ({ hits }))
const reveal = f.to("revealing", ({ hits }: Listed | Revealing, id: string) => ({
  hits,
  target: { result: hits, id },
}))
const settle = f.to("listed", ({ hits }: Revealing) => ({ hits }))

/**
 * To reveal a row is an intent that waits for a slow list, so it is a state: this machine says what
 * ends it. To peek is a call: it acts on a row that is there now, or fails.
 */
export const results = f.machine(
  { state: "listed", data: { hits: [] } },
  {
    listed: f.on(f.data<Listed>, {
      arrive,
      reveal,
      peek: f.stay(({ hits }, id: string) => f.start({ scroll: { result: hits, id } }, { hits })),
      scroll: row.call(
        (row, { input }) => {
          row?.scrollIntoView()
          return row ? undefined : input.id
        },
        {
          input: f.data<Target>,
          at: (target) => target,
          done: f.stay(({ hits }, missed) => (missed === undefined ? { hits } : { hits, missed })),
          fail: f.stay(({ hits }, { input }) => ({ hits, missed: input.id })),
        },
      ),
    }),
    revealing: f.on(f.data<Revealing>, {
      arrive,
      reveal,
      // The user went elsewhere.
      settle,
      focus: row.run(
        async (row) => {
          row?.focus()
          return row !== null
        },
        {
          input: "target",
          at: (target) => target,
          done: f.to("listed", ({ hits, target }, found) =>
            found ? { hits } : { hits, missed: target.id },
          ),
          fail: settle,
        },
      ),
    }),
  },
)
