import { assign, createActor, fromPromise, setup } from "xstate"

import { xstateClock } from "../xstate-clock.js"
import { minute, type Exam, type Services } from "./spec.js"

export function create({ clock, play }: Services): Exam {
  const exam = setup({
    types: {
      context: {} as { answers: number; help: boolean },
      events: {} as
        | { type: "listen" }
        | { type: "answer" }
        | { type: "openHelp" }
        | { type: "closeHelp" }
        | { type: "submit" },
    },
    actors: { play: fromPromise<void>(({ signal }) => play(signal)) },
    guards: { uncovered: ({ context }) => !context.help },
    actions: { count: assign({ answers: ({ context }) => context.answers + 1 }) },
    delays: { exam: 30 * minute, section: 5 * minute },
  }).createMachine({
    context: { answers: 0, help: false },
    initial: "open",
    states: {
      open: {
        after: { exam: "submitted" },
        on: {
          openHelp: { actions: assign({ help: true }) },
          closeHelp: { actions: assign({ help: false }) },
        },
        exit: assign({ help: false }),
        initial: "reading",
        states: {
          reading: {
            on: {
              answer: { guard: "uncovered", actions: "count" },
              listen: { guard: "uncovered", target: "listening" },
            },
          },
          listening: {
            after: { section: "writing" },
            initial: "audio",
            states: {
              audio: { invoke: { src: "play", onDone: "questions", onError: "questions" } },
              questions: { on: { answer: { guard: "uncovered", actions: "count" } } },
            },
          },
          writing: {
            on: {
              answer: { guard: "uncovered", actions: "count" },
              submit: { guard: "uncovered", target: "#submitted" },
            },
          },
        },
      },
      submitted: { id: "submitted" },
    },
  })

  const app = createActor(exam, { clock: xstateClock(clock) }).start()
  return {
    listen: () => app.send({ type: "listen" }),
    answer: () => app.send({ type: "answer" }),
    openHelp: () => app.send({ type: "openHelp" }),
    closeHelp: () => app.send({ type: "closeHelp" }),
    submit: () => app.send({ type: "submit" }),
    see() {
      const { value, context } = app.getSnapshot()
      const open = value === "submitted" ? value : value.open
      return { screen: typeof open === "string" ? open : open.listening, ...context }
    },
    stop: () => void app.stop(),
  }
}
