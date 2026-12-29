import * as f from "../src/index.js"

export const row = f.machine(
  { state: "ready", data: { picks: 0, total: 0 } },
  {
    ready: f.on(f.data<{ picks: number; total: number }>, {
      pick: f.stay(({ picks, total }) => ({ picks: picks + 1, total })),
      add: f.stay(({ picks, total }) => ({ picks, total: total + 1 })),
    }),
  },
)
export type RowProps = {
  app: f.ActorOf<typeof row>
  /** Called whenever a part of the screen renders. */
  show: (part: "row" | "total", value: number) => string
}
export type RowsProps = { apps: readonly RowProps["app"][]; show: RowProps["show"] }
