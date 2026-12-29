import { http, type HttpResponse } from "msw/http"
import { afterAll, afterEach, beforeAll, vi } from "vitest"

import { server } from "./intercept.js"

export { server }

export const origin = "http://api.test"

/** Intercept the requests of this file on the wire. A request without a handler fails its test. */
export function network() {
  beforeAll(() => server.start())
  afterEach(() => server.resetHandlers())
  afterAll(() => server.stop())
}

export type Call = {
  readonly url: URL
  readonly text: string
  /** Aborts when the client gives up on the request, if the interceptor can tell. */
  readonly signal: AbortSignal
  readonly reply: (response: Response | HttpResponse<any>) => void
}

/** An endpoint that answers when the test says so, in any order. */
export function endpoint(method: "delete" | "get" | "post" | "put", path: string) {
  const calls: Call[] = []
  server.use(
    http[method](path, async ({ request }) => {
      const text = await request.text()
      return new Promise<Response>((resolve) => {
        const reply = (response: Response | HttpResponse<any>) => resolve(response as Response)
        calls.push({ url: new URL(request.url), text, signal: request.signal, reply })
      })
    }),
  )
  /** Wait for the call at this index to reach the server. */
  const call = (index: number) =>
    vi.waitFor(() => {
      const found = calls[index]
      if (!found) throw new Error(`${method} ${path} received ${calls.length} calls`)
      return found
    })
  return { calls, call }
}
