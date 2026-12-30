import * as f from "@understudy-build/fsm"

type Box = "content-box" | "border-box"
type Open = {
  readonly box: Box
  /** Round widths down to this. */
  readonly step: number
  readonly width?: number
  readonly pressed: number
}

const panel = f.resource("panel", f.data<HTMLElement>)

/** Two subscriptions to one node. Each has its own lifetime, and neither knows of the other. */
export const layout = f.machine("closed", {
  closed: {
    open: f.to("open", (): Open => ({ box: "content-box", step: 1, pressed: 0 })),
  },
  open: f.on(f.data<Open>, {
    // The observer takes its box once, so another box needs another observer.
    measure: panel.watch<number>()(
      (panel, { input, push }) => {
        const observer = new ResizeObserver(([entry]) => push(entry!.contentRect.width))
        observer.observe(panel, { box: input })
        return () => observer.disconnect()
      },
      {
        input: "box",
        // The step only shapes a value. The reducer reads the latest one without a new observer.
        each: f.stay((open, width) => ({
          ...open,
          width: Math.floor(width / open.step) * open.step,
        })),
      },
    ),
    press: panel.watch()(
      (panel, { push }) => {
        const press = () => push()
        panel.addEventListener("pointerdown", press)
        return () => panel.removeEventListener("pointerdown", press)
      },
      { key: () => 0, each: f.stay((open) => ({ ...open, pressed: open.pressed + 1 })) },
    ),
    measureBy: f.stay((open, box: Box) => ({ ...open, box })),
    snap: f.stay((open, step: number) => ({ ...open, step })),
    close: "closed",
  }),
})
