import { createServer, type IncomingMessage, type Server } from "node:http"
import type { AddressInfo } from "node:net"

import type { Request, Response } from "../graph.js"
import { decode } from "./decode.js"

const limit = 4_000_000

/**
 * Answer the inspector of an app that runs on this machine. The socket is bound to the loopback
 * address. A page from elsewhere can still reach that address through the browser, so its origin and
 * the host name it used are checked as well.
 */
export function serve(
  respond: (request: Request) => Response,
  { port }: { readonly port: number },
): Promise<{ readonly port: number; readonly close: () => Promise<void> }> {
  const server = createServer((request, reply) => {
    const { origin, host } = request.headers
    const send = (status: number, body?: Response) => {
      reply.writeHead(status, {
        ...(body && { "content-type": "application/json" }),
        "access-control-allow-origin": origin ?? "",
        "access-control-allow-headers": "content-type",
        "access-control-allow-private-network": "true",
        vary: "origin",
      })
      reply.end(body && JSON.stringify(body))
    }
    const refuse = (status: number, why: string) => {
      reply.writeHead(status, { "content-type": "text/plain" })
      reply.end(why + "\n")
    }
    if (!local(`http://${host}`) || !local(origin))
      return refuse(403, "Only a page served from this machine can use the editor.")
    if (request.method === "OPTIONS") return send(204)
    if (request.method !== "POST") return refuse(405, "The editor answers POST requests.")
    // Any page can post a form or plain text without asking first, but not JSON.
    if (!/^application\/json\b/.test(request.headers["content-type"] ?? ""))
      return refuse(415, "The editor reads JSON.")
    void body(request).then(
      (text) => {
        if (text === undefined) return refuse(413, "This request is too large.")
        const asked = decode(text)
        if (typeof asked === "string") return refuse(400, asked)
        try {
          send(200, respond(asked))
        } catch (cause) {
          send(200, {
            status: "failed",
            why: cause instanceof Error ? cause.message : String(cause),
          })
        }
      },
      () => request.destroy(),
    )
  })
  return new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject)
      resolve({ port: (server.address() as AddressInfo).port, close: () => close(server) })
    })
  })
}

const close = (server: Server) =>
  new Promise<void>((resolve) => {
    server.close(() => resolve())
    server.closeAllConnections()
  })

/** Whether an address names this machine. A name that only resolves to it does not. */
function local(address: string | undefined) {
  if (!address || !URL.canParse(address)) return false
  const { hostname, protocol } = new URL(address)
  return (
    /^https?:$/.test(protocol) && /^(localhost|.+\.localhost|127\.0\.0\.1|\[::1\])$/.test(hostname)
  )
}

async function body(request: IncomingMessage): Promise<string | undefined> {
  const parts: Buffer[] = []
  let size = 0
  for await (const part of request as AsyncIterable<Buffer>) {
    size += part.length
    if (size > limit) return undefined
    parts.push(part)
  }
  return Buffer.concat(parts).toString("utf8")
}
