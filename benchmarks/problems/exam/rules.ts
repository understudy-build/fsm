import { Rules, type Call, type World } from "../judge.js"
import { minute, type Exam, type Services } from "./spec.js"

class ExamRules extends Rules<Exam> {
  now = 0
  screen: ReturnType<Exam["see"]>["screen"] = "reading"
  help = false
  answers = 0
  section = Infinity
  audio: Call | undefined
  override waits = [minute, 2 * minute, 4 * minute, 9 * minute]
  view = () => ({ screen: this.screen, help: this.help, answers: this.answers })
  show(screen: typeof this.screen) {
    if (this.audio && screen !== "audio") this.audio.live = false
    this.screen = screen
    if (screen === "submitted") this.help = false
  }
  answer = (app: Exam) => {
    app.answer()
    if (!this.help && this.screen !== "audio" && this.screen !== "submitted") this.answers++
    return "answer"
  }
  moves = [
    this.answer,
    this.answer,
    (app: Exam) => {
      app.listen()
      if (this.screen === "reading" && !this.help) {
        this.show("audio")
        this.section = this.now + 5 * minute
        this.audio = this.start("play", null)
      }
      return "listen"
    },
    (app: Exam) => {
      app.openHelp()
      if (this.screen !== "submitted") this.help = true
      return "open help"
    },
    (app: Exam) => {
      app.closeHelp()
      this.help = false
      return "close help"
    },
    (app: Exam) => {
      app.submit()
      if (this.screen === "writing" && !this.help) this.show("submitted")
      return "submit"
    },
  ]
  override advance(ms: number) {
    this.now += ms
    const listening = this.screen === "audio" || this.screen === "questions"
    if (listening && this.now >= this.section) this.show("writing")
    if (this.now >= 30 * minute) this.show("submitted")
  }
  settled() {
    this.show("questions")
  }
}
export const rules = () => new ExamRules()
export const services = (world: World): Services => ({
  clock: world.clock,
  play: (signal) => world.ask("play", null, { signal }),
})
