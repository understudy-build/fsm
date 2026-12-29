import * as f from "@understudy-build/fsm"
import { group } from "@understudy-build/fsm/compose"

import { minute, type Exam, type Services } from "./spec.js"

type Sheet = { answers: number; help: boolean }
const sheet = f.data<Sheet>
const keep = (current: Sheet) => current
const uncovered = (current: Sheet) => (current.help ? f.refuse("covered") : current)
const finish = ({ answers }: Sheet) => ({ answers, help: false })
const answer = f.stay(({ answers, help }: Sheet) =>
  help ? f.refuse("covered") : { answers: answers + 1, help },
)

const exam = f.machine(
  { state: "reading", data: { answers: 0, help: false } },
  {
    open: group(
      {
        reading: f.on(sheet, { answer, listen: f.to("audio", uncovered) }),
        listening: group(
          {
            audio: f.on(sheet, {
              play: f.task(f.data<void>, {
                key: () => 0,
                done: f.to("questions", keep),
                fail: f.to("questions", keep),
              }),
            }),
            questions: f.on(sheet, { answer }),
          },
          { section: f.after(5 * minute, f.to("writing", keep)) },
        ),
        writing: f.on(sheet, {
          answer,
          submit: f.to("submitted", (current) =>
            current.help ? f.refuse("covered") : finish(current),
          ),
        }),
      },
      {
        openHelp: f.stay(({ answers }: Sheet) => ({ answers, help: true })),
        closeHelp: f.stay(({ answers }: Sheet) => ({ answers, help: false })),
        limit: f.after(30 * minute, f.to("submitted", finish)),
      },
    ),
    submitted: sheet,
  },
)

export function create({ clock, play }: Services): Exam {
  const app = f.actor(exam, { clock, tasks: { play: (_, { signal }) => play(signal) } })
  return {
    listen: () => void app.attempt("listen"),
    answer: () => void app.attempt("answer"),
    openHelp: () => void app.attempt("openHelp"),
    closeHelp: () => void app.attempt("closeHelp"),
    submit: () => void app.attempt("submit"),
    see() {
      const { state, data } = app.get()
      return { screen: state, help: data.help, answers: data.answers }
    },
    stop: () => app.stop(),
  }
}
