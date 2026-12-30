/** @jsxImportSource @understudy-build/fsm/dom */
import * as f from "@understudy-build/fsm"
import { machine, mount, onDispose } from "@understudy-build/fsm/dom"

const job = f.machine(
  { state: "ready", data: 0 },
  {
    ready: f.on(f.data<number>, { next: f.stay((n) => n + 1), start: "busy" }),
    busy: { finish: "done" },
    done: {},
  },
)

const disclosure = f.machine("Show details", {
  "Show details": { toggle: "Hide details" },
  "Hide details": { toggle: "Show details" },
})

export function open(screen: "guard" | "group" | "nested" | "switch" | "factory") {
  const disposed: string[] = []
  function Notice({ text }: { text: string }) {
    onDispose(() => disposed.push(text))
    return <output>{text}</output>
  }

  function Guard() {
    const view = machine(job)
    switch (view.state) {
      case "ready":
        if (view.data >= 2) break
        return (
          <>
            <Notice text="Waiting" />
            <button onClick={view.send.next}>Tick {view.data}</button>
          </>
        )
      case "busy":
        return <button onClick={view.send.finish}>Finish</button>
      case "done":
        return <Notice text="Done" />
    }
    const details = machine(disclosure)
    return (
      <>
        <button onClick={details.send.toggle}>{details.state}</button>
        <button onClick={view.send.start}>Start</button>
      </>
    )
  }

  function Group() {
    const view = machine(job)
    switch (view.state) {
      case "ready":
        if (view.data === 1) return <button onClick={view.send.start}>Start</button>
      // fallthrough
      default:
      case "busy":
        if (view.state === "ready") return <button onClick={view.send.next}>Next</button>
        break
      case "done":
        return <output>Done</output>
    }
    return <button onClick={view.send.finish}>Finish</button>
  }

  function Nested() {
    const view = machine(job)
    const title = "Start"
    if (view.state === "ready") {
      const title = "Next"
      if (view.data > 0) {
        if (view.data > 1) return <button onClick={view.send.start}>Run</button>
      } else if (view.data === 0) return <button onClick={view.send.next}>{title}</button>
    } else if (view.state === "busy") return <button onClick={view.send.finish}>Finish</button>
    else return <output>Done</output>
    return <button onClick={view.send.next}>{title}</button>
  }

  function Switch() {
    const view = machine(job)
    switch (view.state) {
      case "ready": {
        switch (view.data % 2) {
          case 0:
            if (view.data === 0) break
            return <button onClick={view.send.start}>Start</button>
          default:
            if (view.data === 1) return <button onClick={view.send.next}>Odd</button>
            throw Error("Unexpected counter")
        }
        if (view.data === 0) break
        throw Error("Expected to leave both switches")
      }
      case "busy":
        return <button onClick={view.send.finish}>Finish</button>
      case "done":
        return <output>Done</output>
    }
    return <button onClick={view.send.next}>Even</button>
  }

  function factory(this: { label: string }, _name: string) {
    return () => {
      const view = machine(job)
      switch (view.state) {
        case "ready":
          if (view.data === 0) break
          return <button onClick={view.send.start}>Start</button>
        case "busy":
          return <button onClick={view.send.finish}>Finish</button>
        case "done":
          return <output>Done</output>
      }
      return (
        <button onClick={view.send.next}>
          {this.label} {arguments[0]}
        </button>
      )
    }
  }

  const screens = {
    guard: Guard,
    group: Group,
    nested: Nested,
    switch: Switch,
    factory: factory.call({ label: "Next" }, "job"),
  }
  return { close: mount(document.body, screens[screen]), disposed }
}
