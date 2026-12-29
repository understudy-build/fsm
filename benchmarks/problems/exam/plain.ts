import { minute, type Exam, type Services } from "./spec.js"

export function create({ clock, play }: Services): Exam {
  let screen: ReturnType<Exam["see"]>["screen"] = "reading"
  let help = false
  let answers = 0
  let audio: AbortController | undefined
  let cancelSection: (() => void) | undefined
  const cancelExam = clock.schedule(30 * minute, submit)

  function leaveListening() {
    cancelSection?.()
    cancelSection = undefined
    audio?.abort()
    audio = undefined
  }
  function submit() {
    leaveListening()
    cancelExam()
    screen = "submitted"
    help = false
  }

  return {
    listen() {
      if (screen !== "reading" || help) return
      screen = "audio"
      cancelSection = clock.schedule(5 * minute, () => {
        leaveListening()
        screen = "writing"
      })
      const playing = new AbortController()
      audio = playing
      const end = () => {
        if (audio !== playing) return
        audio = undefined
        screen = "questions"
      }
      play(playing.signal).then(end, end)
    },
    answer() {
      if (!help && screen !== "audio" && screen !== "submitted") answers++
    },
    openHelp() {
      if (screen !== "submitted") help = true
    },
    closeHelp() {
      help = false
    },
    submit() {
      if (screen === "writing" && !help) submit()
    },
    see: () => ({ screen, help, answers }),
    stop() {
      leaveListening()
      cancelExam()
    },
  }
}
