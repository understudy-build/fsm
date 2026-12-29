import type { Preview, Services } from "./spec.js"

type Process = { revision: number; controller: AbortController }

export function create({ serve }: Services): Preview {
  let last = 0
  let current: Process | undefined
  let building: Process[] = []
  let crashed: number | null = null

  return {
    build() {
      const process: Process = { revision: ++last, controller: new AbortController() }
      crashed = null
      building.push(process)
      serve(process.revision, {
        signal: process.controller.signal,
        ready() {
          if (!building.includes(process)) return
          const replaced = building.filter(({ revision }) => revision < process.revision)
          if (current) replaced.push(current)
          building = building.filter(({ revision }) => revision > process.revision)
          current = process
          for (const { controller } of replaced) controller.abort()
        },
      }).catch(() => {
        if (process === current) current = undefined
        else if (building.includes(process))
          building = building.filter((other) => other !== process)
        else return
        crashed = process.revision
      })
    },
    see: () => ({
      current: current?.revision ?? null,
      building: building.map(({ revision }) => revision),
      crashed,
    }),
    stop() {
      current?.controller.abort()
      for (const { controller } of building) controller.abort()
    },
  }
}
