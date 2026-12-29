import type { Meeting, Services } from "./spec.js"

export function create({ publish, record, pick }: Services): Meeting {
  const devices = { mic: true, camera: false }
  const publications = new Map<string, AbortController>()
  let online = true
  let screen: string | undefined
  let picker: AbortController | undefined
  let recorder: AbortController | undefined

  const tracks = () => [
    ...(devices.mic ? ["mic"] : []),
    ...(devices.camera ? ["camera"] : []),
    ...(screen === undefined ? [] : [screen]),
  ]
  // Every change goes through here, so publications always match the active tracks.
  function sync() {
    const wanted = new Set(online ? tracks() : [])
    for (const [track, publication] of publications) {
      if (wanted.has(track)) continue
      publications.delete(track)
      publication.abort()
    }
    for (const track of wanted) {
      if (publications.has(track)) continue
      const publication = new AbortController()
      publications.set(track, publication)
      publish(track, publication.signal)
    }
  }
  sync()

  return {
    toggle(device) {
      devices[device] = !devices[device]
      sync()
    },
    share() {
      if (picker || screen !== undefined) return
      const request = new AbortController()
      picker = request
      pick(request.signal).then(
        (chosen) => {
          if (picker !== request) return
          picker = undefined
          screen = chosen
          sync()
        },
        () => {
          if (picker === request) picker = undefined
        },
      )
    },
    stopShare() {
      picker?.abort()
      picker = undefined
      screen = undefined
      sync()
    },
    record() {
      if (recorder) return
      recorder = new AbortController()
      record(recorder.signal)
    },
    stopRecording() {
      recorder?.abort()
      recorder = undefined
    },
    drop() {
      online = false
      sync()
    },
    reconnect() {
      online = true
      sync()
    },
    see: () => ({
      online,
      tracks: tracks(),
      picking: picker !== undefined,
      recording: recorder !== undefined,
    }),
    stop() {
      picker?.abort()
      recorder?.abort()
      for (const publication of publications.values()) publication.abort()
    },
  }
}
