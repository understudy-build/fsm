import { Rules, type Call, type Pick, type Reply, type World } from "../judge.js"
import { firstAccount, type Place, type Services, type Session } from "./spec.js"

const places: Place[] = [
  { project: "P", field: "amount" },
  { project: "P", field: "title" },
  { project: "Q", field: "amount" },
]
class SessionRules extends Rules<Session> {
  screen: ReturnType<Session["see"]>["screen"] = "projects"
  account = firstAccount
  place: Place | null = null
  drafts = new Map<string, string>()
  request: Call | undefined
  next = ""
  edits = 0
  key = () => JSON.stringify([this.account, this.place])
  view = () => {
    const signedIn = this.screen === "projects" || this.screen === "editing"
    const editing = this.screen === "editing"
    return {
      screen: this.screen,
      account: signedIn ? this.account : null,
      place: editing ? this.place : null,
      draft: editing ? (this.drafts.get(this.key()) ?? null) : null,
      busy: this.request !== undefined,
    }
  }
  drop() {
    if (this.request) this.request.live = false
    this.request = undefined
  }
  enter() {
    if (this.next !== this.account) this.place = null
    this.account = this.next
    this.screen = this.place ? "editing" : "projects"
  }
  signedIn = () => this.screen === "projects" || this.screen === "editing"
  open = (app: Session, pick: Pick) => {
    const place = pick(places)
    app.open(place)
    if (this.signedIn()) {
      this.place = place
      this.screen = "editing"
    }
    return `open ${place.project} ${place.field}`
  }
  edit = (app: Session) => {
    const text = `text ${++this.edits}`
    app.edit(text)
    if (this.screen === "editing") this.drafts.set(this.key(), text)
    return "edit"
  }
  password = (app: Session, pick: Pick) => {
    const account = pick(["ann", "ann", "bob"])
    app.password(account)
    if (this.screen === "password") {
      this.drop()
      this.next = account
      this.request = this.start("signIn", account)
    }
    return `password ${account}`
  }
  code = (app: Session) => {
    app.code("123")
    if (this.screen === "code") {
      this.drop()
      this.request = this.start("verify", "123")
    }
    return "code"
  }
  moves = [
    this.open,
    this.open,
    this.edit,
    this.edit,
    this.password,
    this.password,
    this.password,
    this.code,
    this.code,
    (app: Session) => {
      app.expire()
      if (this.signedIn()) this.screen = "password"
      return "expire"
    },
    (app: Session) => {
      app.close()
      if (this.screen === "editing") {
        this.screen = "projects"
        this.place = null
      }
      return "close"
    },
    (app: Session) => {
      app.cancel()
      if (!this.signedIn()) {
        this.drop()
        this.place = null
        this.screen = "projects"
      }
      return "cancel"
    },
  ]
  override reply = (_: Call, pick: Pick): Reply =>
    pick([{ ok: true, value: true }, { ok: true, value: false }, { ok: false }])
  settled(call: Call, { ok, value }: Reply) {
    this.request = undefined
    if (!ok) return
    if (call.name === "signIn" && value) this.screen = "code"
    else if (call.name === "signIn" || value) this.enter()
  }
}
export const rules = () => new SessionRules()
export const services = (world: World): Services => ({
  signIn: (account, signal) => world.ask("signIn", account, { signal }),
  verify: (code, signal) => world.ask("verify", code, { signal }),
})
