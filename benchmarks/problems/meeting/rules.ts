import { Rules, type Call, type Pick, type Reply, type World } from "../judge.js"
import type { Device, Meeting, Services } from "./spec.js"

class MeetingRules extends Rules<Meeting> {
  online = true
  devices = new Set<Device>(["mic"])
  screen: string | undefined
  picker: Call | undefined
  recorder: Call | undefined
  published = new Map<string, Call>()
  constructor() {
    super()
    this.publish()
  }
  tracks() {
    const devices = (["mic", "camera"] as const).filter((device) => this.devices.has(device))
    return this.screen === undefined ? devices : [...devices, this.screen]
  }
  view = () => ({
    online: this.online,
    tracks: this.tracks(),
    picking: this.picker !== undefined,
    recording: this.recorder !== undefined,
  })
  publish() {
    const wanted = this.online ? this.tracks() : []
    for (const [track, call] of this.published)
      if (!wanted.includes(track)) {
        call.live = false
        this.published.delete(track)
      }
    for (const track of wanted)
      if (!this.published.has(track)) this.published.set(track, this.start("publish", track))
  }
  act =
    (
      name: "drop" | "reconnect" | "share" | "stopShare" | "record" | "stopRecording",
      change: () => void,
    ) =>
    (app: Meeting) => {
      app[name]()
      change()
      this.publish()
      return name
    }
  toggle = (app: Meeting, pick: Pick) => {
    const device = pick(["mic", "camera"] as const)
    app.toggle(device)
    if (!this.devices.delete(device)) this.devices.add(device)
    this.publish()
    return `toggle ${device}`
  }
  share = this.act("share", () => {
    if (this.screen === undefined) this.picker ??= this.start("pick", null)
  })
  moves = [
    this.toggle,
    this.toggle,
    this.share,
    this.share,
    this.act("drop", () => (this.online = false)),
    this.act("reconnect", () => (this.online = true)),
    this.act("stopShare", () => {
      this.screen = undefined
      if (this.picker) this.picker.live = false
      this.picker = undefined
    }),
    this.act("record", () => (this.recorder ??= this.start("record", null))),
    this.act("stopRecording", () => {
      if (this.recorder) this.recorder.live = false
      this.recorder = undefined
    }),
  ]
  // Publications and recordings end only when the meeting aborts them.
  override reply(call: Call, pick: Pick): Reply {
    return { ok: pick([true, true, false]), value: `screen ${this.calls.indexOf(call)}` }
  }
  settled(call: Call, { ok, value }: Reply) {
    if (call !== this.picker) return
    this.picker = undefined
    if (ok) this.screen = value as string
    this.publish()
  }
}
export const rules = () => new MeetingRules()
export const services = (world: World): Services => ({
  publish: (track, signal) => world.stream("publish", track, signal),
  record: (signal) => world.stream("record", null, signal),
  pick: (signal) => world.ask("pick", null, { signal }),
})
