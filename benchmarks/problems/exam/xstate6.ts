import { createActor, createAsyncLogic, setup, types } from "xstate6"

import { xstateClock } from "../xstate-clock.js"
import { minute, type Exam, type Services } from "./spec.js"

type Sheet = { answers: number; help: boolean }
const answer = ({ context }: { context: Sheet }) =>
  context.help ? undefined : { context: { answers: context.answers + 1 } }

export function create({ clock, play }: Services): Exam {
  const exam = setup({
    schemas: {
      context: types<Sheet>(),
      events: {
        listen: types<{}>(),
        answer: types<{}>(),
        openHelp: types<{}>(),
        closeHelp: types<{}>(),
        submit: types<{}>(),
      },
    },
    actors: { play: createAsyncLogic<void>({ run: ({ signal }) => play(signal) }) },
    delays: { exam: 30 * minute, section: 5 * minute },
  }).createMachine({
    context: { answers: 0, help: false },
    initial: "open",
    states: {
      open: {
        after: { exam: { target: "submitted" } },
        on: {
          openHelp: { context: { help: true } },
          closeHelp: { context: { help: false } },
        },
        exit: () => ({ context: { help: false } }),
        initial: "reading",
        states: {
          reading: {
            on: {
              answer,
              listen: ({ context }) => (context.help ? undefined : { target: "listening" }),
            },
          },
          listening: {
            after: { section: { target: "writing" } },
            initial: "audio",
            states: {
              audio: {
                invoke: {
                  src: "play",
                  onDone: { target: "questions" },
                  onError: { target: "questions" },
                },
              },
              questions: { on: { answer } },
            },
          },
          writing: {
            on: {
              answer,
              submit: ({ context }) => (context.help ? undefined : { target: "#submitted" }),
            },
          },
        },
      },
      submitted: { id: "submitted" },
    },
  })

  const app = createActor(exam, { clock: xstateClock(clock) }).start()
  return {
    listen: () => app.trigger.listen(),
    answer: () => app.trigger.answer(),
    openHelp: () => app.trigger.openHelp(),
    closeHelp: () => app.trigger.closeHelp(),
    submit: () => app.trigger.submit(),
    see() {
      const { value, context } = app.getSnapshot()
      const open = value === "submitted" ? value : value.open
      return { screen: typeof open === "string" ? open : open.listening, ...context }
    },
    stop: () => void app.stop(),
  }
}
