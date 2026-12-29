import { virtualClock } from "@understudy-build/fsm/verify"

import type { Services as Downloads, Shelf } from "./downloads/spec.js"
import type { Exam, Services as Exams } from "./exam/spec.js"
import type { Meeting, Services as Meetings } from "./meeting/spec.js"
import type { Pipeline, Services as Pipelines } from "./pipeline/spec.js"
import type { Preview, Services as Previews } from "./preview/spec.js"
import type { Services as Sessions, Session } from "./session/spec.js"
import type { Services as Trips, Trip } from "./trip/spec.js"
import type { Services as Workspaces, Workspace } from "./workspace/spec.js"

/** Prepares one workload of `size` items, then runs `ops` operations when called. */
type Load<S, A> = (
  create: (services: S) => A,
  size: number,
) => { ops: number; run: () => void | Promise<void>; check: () => boolean; stop: () => void }

async function idle() {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}
/** A new promise each time, because a shared one would keep every stopped app in memory. */
const pending = () => new Promise<never>(() => {})
const updates = 2_000
function repeat(act: (index: number) => void) {
  for (let i = 0; i < updates; i++) act(i)
}

const downloads: Load<Downloads, Shelf> = (create, size) => {
  const reports: ((bytes: number) => void)[] = []
  const app = create({
    open(_, { push }) {
      reports.push(push)
      return pending()
    },
  })
  for (let i = 0; i < size; i++) app.add(`file ${i}`)
  return {
    ops: updates,
    run: () => repeat((i) => reports[i % size]!(1)),
    check: () => app.see()["file 0"]!.bytes === updates / size,
    stop: app.stop,
  }
}
const meeting: Load<Meetings, Meeting> = (create) => {
  let published = 0
  const app = create({ publish: () => void published++, record() {}, pick: () => pending() })
  return {
    ops: updates,
    run: () => repeat(() => app.toggle("camera")),
    check: () => published === 1 + updates / 2,
    stop: app.stop,
  }
}
const preview: Load<Previews, Preview> = (create, size) => {
  const ready: (() => void)[] = []
  const app = create({
    serve(_, scope) {
      ready.push(scope.ready)
      return pending()
    },
  })
  for (let i = 0; i < size; i++) app.build()
  return {
    ops: size,
    run: () => ready.forEach((report) => report()),
    check: () => app.see().current === size,
    stop: app.stop,
  }
}
const exam: Load<Exams, Exam> = (create) => {
  const app = create({ clock: virtualClock(), play: () => pending() })
  return {
    ops: updates,
    run: () => repeat(() => app.answer()),
    check: () => app.see().answers === updates,
    stop: app.stop,
  }
}
const workspace: Load<Workspaces, Workspace> = (create, size) => {
  const agree: (() => void)[] = []
  const app = create({
    clock: virtualClock(),
    close: () => new Promise((resolve) => agree.push(() => resolve(true))),
    kill() {},
  })
  for (let i = 0; i < size; i++) app.open(`window ${i}`)
  return {
    ops: size,
    run() {
      app.quit()
      for (const reply of agree) reply()
      return idle()
    },
    check: () => app.see().state === "exited",
    stop: app.stop,
  }
}
const session: Load<Sessions, Session> = (create, size) => {
  const app = create({ signIn: () => pending(), verify: () => pending() })
  for (let i = 0; i < size; i++) {
    app.open({ project: "P", field: `field ${i}` })
    app.edit("text")
  }
  return {
    ops: updates,
    run: () => repeat((i) => app.edit(`text ${i}`)),
    check: () => app.see().draft === `text ${updates - 1}`,
    stop: app.stop,
  }
}
const trip: Load<Trips, Trip> = (create) => {
  let last = 0
  const app = create({ reserve: async () => `ref ${++last}`, release: async () => {} })
  const cycles = 200
  return {
    ops: cycles,
    async run() {
      for (let i = 0; i < cycles; i++) {
        app.book()
        await idle()
        app.cancel()
        await idle()
      }
    },
    check: () => last === 3 * cycles && app.see().state === "cancelled",
    stop: app.stop,
  }
}
const pipeline: Load<Pipelines, Pipeline> = (create, size) => {
  const platforms = Array.from({ length: size }, (_, i) => `platform ${i}`)
  let packaged = false
  const app = create({
    excluded: [],
    async run(job) {
      if (job === "package") packaged = true
      return job === "discover" ? platforms : []
    },
  })
  return {
    ops: size,
    async run() {
      for (let i = 0; i < 6; i++) await idle()
    },
    check: () => packaged && app.see()["package"] === "done",
    stop: app.stop,
  }
}

export const loads = { downloads, meeting, preview, exam, workspace, session, trip, pipeline }
export const operations = {
  downloads: "one progress report",
  meeting: "one camera toggle",
  preview: "one revision becoming ready",
  exam: "one answer",
  workspace: "one window closing",
  session: "one draft edit",
  trip: "one trip booked and cancelled",
  pipeline: "one test job",
}
/** Problems whose data grows. The others have a fixed size. */
export const growing = ["downloads", "preview", "workspace", "session", "pipeline"]
