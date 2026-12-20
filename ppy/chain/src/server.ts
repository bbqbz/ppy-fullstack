import http from "node:http"
import type { Chain } from "./chain.ts"

export type RunningServer = {
  url: string
  port: number
  close: () => Promise<void>
}

export async function startServer(chain: Chain, opts: { port: number; host?: string }): Promise<RunningServer> {
  const host = opts.host ?? "127.0.0.1"
  const server = http.createServer(async (req, res) => {
    res.setHeader("access-control-allow-origin", "*")
    res.setHeader("access-control-allow-methods", "GET,POST,OPTIONS")
    res.setHeader("access-control-allow-headers", "content-type")
    if (req.method === "OPTIONS") {
      res.writeHead(204)
      res.end()
      return
    }
    if (req.method === "GET" && req.url === "/health") {
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ ok: true, chainId: chain.chainId, block: chain.latestBlock().number }))
      return
    }
    if (req.method !== "POST") {
      res.writeHead(404)
      res.end()
      return
    }
    const body = await readBody(req)
    let payload: unknown
    try {
      payload = JSON.parse(body || "{}")
    } catch {
      res.writeHead(400, { "content-type": "application/json" })
      res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }))
      return
    }
    if (Array.isArray(payload)) {
      const out = []
      for (const item of payload) out.push(await one(chain, item))
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify(out))
      return
    }
    const out = await one(chain, payload)
    res.writeHead(200, { "content-type": "application/json" })
    res.end(JSON.stringify(out))
  })
  await new Promise<void>((resolve) => server.listen(opts.port, host, () => resolve()))
  const address = server.address()
  const port = typeof address === "object" && address ? address.port : opts.port
  return {
    url: `http://${host}:${port}`,
    port,
    close: () =>
      new Promise((resolve, reject) => {
        chain.stop()
        server.close((error) => (error ? reject(error) : resolve()))
      }),
  }
}

async function one(chain: Chain, payload: unknown): Promise<Record<string, unknown>> {
  const msg = (payload ?? {}) as { id?: unknown; method?: string; params?: unknown[] }
  try {
    const result = await chain.rpc(String(msg.method ?? ""), msg.params ?? [])
    return { jsonrpc: "2.0", id: msg.id ?? null, result }
  } catch (error) {
    const coded = error as { code?: number; message?: string }
    return {
      jsonrpc: "2.0",
      id: msg.id ?? null,
      error: { code: coded.code ?? -32000, message: coded.message ?? "error" },
    }
  }
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on("data", (chunk) => chunks.push(Buffer.from(chunk)))
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")))
    req.on("error", reject)
  })
}
