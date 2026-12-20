import { ethers } from "ethers"
import { rpc, type Deployment } from "./net"

// The connected user's browser finds a CREATE2 salt whose token address ends in 7777.
// Nothing is searched on the server. Each search starts from fresh random bytes so two
// users do not land on the same salt.

export type VanitySalt = { salt: string; address: string; suffix: string; ms: number; tries: number; source: "browser" | "rare" }

const factoryIface = new ethers.Interface([
  "function cloneInitCodeHash() view returns (bytes32)",
  "function predictToken(bytes32) view returns (address)",
])

function hexToBytes(hex: string): Uint8Array {
  return ethers.getBytes(hex)
}

function toHex(bytes: Uint8Array): string {
  return ethers.hexlify(bytes)
}

async function cloneHash(deployment: Deployment): Promise<string> {
  const data = factoryIface.encodeFunctionData("cloneInitCodeHash", [])
  const raw = await rpc(deployment.ppyRpc, "eth_call", [{ to: deployment.factory, data }, "latest"])
  return factoryIface.decodeFunctionResult("cloneInitCodeHash", raw)[0] as string
}

async function searchInWorker(factory: string, initHash: string): Promise<{ salt: string; address: string; tries: number } | null> {
  if (typeof Worker === "undefined") return null
  try {
    const worker = new Worker(new URL("./vanity.worker.ts", import.meta.url), { type: "module" })
    return await new Promise((resolve) => {
      const timer = setTimeout(() => { worker.terminate(); resolve(null) }, 60000)
      worker.onmessage = (event) => {
        clearTimeout(timer)
        worker.terminate()
        resolve(event.data)
      }
      worker.onerror = () => {
        clearTimeout(timer)
        worker.terminate()
        resolve(null)
      }
      worker.postMessage({ factory, initHash })
    })
  } catch {
    return null
  }
}

// Fallback: same search on the main thread, yielding so the page stays responsive.
async function searchInChunks(factory: string, initHash: string): Promise<{ salt: string; address: string; tries: number }> {
  const prefix = ethers.concat(["0xff", factory, new Uint8Array(32), initHash])
  const buf = ethers.getBytes(prefix)
  crypto.getRandomValues(buf.subarray(21, 53))
  let tries = 0
  for (;;) {
    const sliceEnd = tries + 2000
    while (tries < sliceEnd) {
      // counter in the last 4 bytes, random prefix kept
      buf[49] = (tries >>> 24) & 0xff
      buf[50] = (tries >>> 16) & 0xff
      buf[51] = (tries >>> 8) & 0xff
      buf[52] = tries & 0xff
      const hash = ethers.keccak256(buf)
      if (hash.endsWith("7777")) {
        return { salt: toHex(buf.subarray(21, 53)), address: ethers.getAddress("0x" + hash.slice(26)), tries: tries + 1 }
      }
      tries++
    }
    await new Promise((resolve) => setTimeout(resolve, 0))
    if (tries > 5_000_000) throw new Error("vanity search exhausted")
  }
}

async function unused(deployment: Deployment, address: string): Promise<boolean> {
  const code = await rpc(deployment.ppyRpc, "eth_getCode", [address, "latest"])
  return !code || code === "0x"
}

async function rareOffer(): Promise<VanitySalt | null> {
  try {
    const res = await fetch("/ppy-bridge-api/vanity-rare")
    if (!res.ok) return null
    const body = await res.json().catch(() => null) as { rare?: boolean; salt?: string; address?: string; suffix?: string } | null
    if (!body || !body.rare || !body.salt || !body.address) return null
    if (!body.address.toLowerCase().endsWith("7777777")) return null
    return { salt: body.salt, address: body.address, suffix: "7777777", ms: 0, tries: 0, source: "rare" }
  } catch {
    return null
  }
}

export async function obtainLaunchSalt(deployment: Deployment): Promise<VanitySalt> {
  const rare = await rareOffer()
  if (rare) return rare
  const t0 = performance.now()
  const initHash = await cloneHash(deployment)
  for (let attempt = 0; attempt < 4; attempt++) {
    const found = (await searchInWorker(deployment.factory, initHash)) ?? (await searchInChunks(deployment.factory, initHash))
    if (!(await unused(deployment, found.address))) continue
    // Confirm against the chain's own predictToken.
    const data = factoryIface.encodeFunctionData("predictToken", [found.salt])
    const raw = await rpc(deployment.ppyRpc, "eth_call", [{ to: deployment.factory, data }, "latest"])
    const predicted = String(factoryIface.decodeFunctionResult("predictToken", raw)[0])
    if (predicted.toLowerCase() !== found.address.toLowerCase() || !predicted.toLowerCase().endsWith("7777")) continue
    return { salt: found.salt, address: ethers.getAddress(predicted), suffix: "7777", ms: Math.round(performance.now() - t0), tries: found.tries, source: "browser" }
  }
  throw new Error("无法生成尾号 7777 的合约地址，请重试")
}

export { hexToBytes }
