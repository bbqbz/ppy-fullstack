import { ethers } from "ethers"
import { MldsaWallet } from "../../../chain/src/keys.ts"

export type Deployment = {
  ppyRpc: string
  bscRpc: string
  ppyChainId: number
  bscChainId: number
  ppySymbol: string
  bscSymbol: string
  wrappedSymbol: string
  lock: string
  bbnb: string
  factory: string
  graduateAt: string
  sampleToken: string | null
}

export type DevAccount = { name: string; address: string; seedHex?: string | null; privateKey?: string | null }

export async function rpc(url: string, method: string, params: unknown[] = []): Promise<any> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  })
  const body = await response.json()
  if (body.error) throw new Error(body.error.message || "rpc error")
  return body.result
}

// JSON-RPC batch: many chain reads in one HTTP request. The public RPC answers a single
// call in ~0.7-1s, so reading the launchpad token by token took tens of seconds.
export async function rpcBatch(url: string, calls: Array<{ method: string; params?: unknown[] }>): Promise<any[]> {
  const out: any[] = []
  for (let start = 0; start < calls.length; start += 120) {
    const chunk = calls.slice(start, start + 120)
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(chunk.map((call, i) => ({ jsonrpc: "2.0", id: i, method: call.method, params: call.params ?? [] }))),
    })
    const body = await response.json()
    if (!Array.isArray(body)) {
      // Node without batch support: fall back to a few parallel single calls.
      const single = await Promise.all(chunk.map((call) => rpc(url, call.method, call.params ?? [])))
      out.push(...single)
      continue
    }
    const byId = new Map<number, any>(body.map((item: any) => [Number(item.id), item]))
    for (let i = 0; i < chunk.length; i++) {
      const item = byId.get(i)
      if (!item || item.error) out.push(null)
      else out.push(item.result)
    }
  }
  return out
}

export async function loadDeployment(): Promise<Deployment> {
  const response = await fetch(`${import.meta.env.BASE_URL}deployments.json`)
  if (!response.ok) throw new Error("missing deployment")
  return response.json()
}

export async function devAccounts(url: string): Promise<DevAccount[]> {
  const result = await rpc(url, "ppy_devAccounts")
  return result.accounts
}

export function short(value: string, head = 6, tail = 4): string {
  if (!value) return ""
  if (value.length <= head + tail + 3) return value
  return `${value.slice(0, head + 2)}…${value.slice(-tail)}`
}

export function ether(value: bigint | string): string {
  const amount = typeof value === "bigint" ? value : BigInt(value)
  const text = ethers.formatEther(amount)
  if (text.includes(".")) {
    const [whole, frac] = text.split(".")
    return `${whole}.${frac.slice(0, 4)}`.replace(/\.?0+$/, (m) => (m.startsWith(".") ? "" : m))
  }
  return text
}

function absoluteRpc(url: string): string {
  if (/^https?:/i.test(url)) return url
  return new URL(url, location.origin).toString()
}

export async function sendPpy(rpcUrl: string, seedHex: string, tx: { to?: string | null; data?: string; value?: bigint }) {
  const wallet = MldsaWallet.fromSeed(ethers.getBytes(seedHex))
  const provider = new ethers.JsonRpcProvider(absoluteRpc(rpcUrl))
  const nonce = await provider.getTransactionCount(wallet.address)
  const gas = await provider.estimateGas({
    from: wallet.address,
    to: tx.to ?? undefined,
    data: tx.data ?? "0x",
    value: tx.value ?? 0n,
  })
  const network = await provider.getNetwork()
  const raw = wallet.signTx({
    chainId: network.chainId,
    nonce: BigInt(nonce),
    maxPriorityFeePerGas: 1_000_000_000n,
    maxFeePerGas: 2_000_000_000n,
    gasLimit: gas + 120_000n,
    to: tx.to ?? null,
    value: tx.value ?? 0n,
    data: ethers.getBytes(tx.data ?? "0x"),
  })
  const hash = await provider.send("eth_sendRawTransaction", [raw])
  const receipt = await provider.waitForTransaction(hash)
  if (!receipt || receipt.status !== 1) throw new Error("transaction failed")
  return receipt
}

export async function sendBsc(rpcUrl: string, privateKey: string, tx: { to?: string | null; data?: string; value?: bigint }) {
  const provider = new ethers.JsonRpcProvider(absoluteRpc(rpcUrl))
  const wallet = new ethers.Wallet(privateKey, provider)
  const sent = await wallet.sendTransaction({
    to: tx.to ?? undefined,
    data: tx.data ?? "0x",
    value: tx.value ?? 0n,
  })
  const receipt = await sent.wait()
  if (!receipt || receipt.status !== 1) throw new Error("transaction failed")
  return receipt
}

export const lockAbi = ["function lock(address ppyRecipient) payable"]
export const bbnbAbi = [
  "function balanceOf(address) view returns (uint256)",
  "function burn(uint256 amount, address bscRecipient)",
  "function symbol() view returns (string)",
]
export const factoryAbi = [
  "function tokenCount() view returns (uint256)",
  "function allTokens(uint256) view returns (address)",
  "function graduateAt() view returns (uint256)",
  "function curves(address) view returns (address creator, uint256 realQuote, uint256 tokenSold, bool graduated, address pair)",
  "function createToken(string,string,string,string,string,string,string,bytes32) returns (address)",
  "function predictToken(bytes32) view returns (address)",
  "function buy(address) payable",
  "function sell(address,uint256)",
  "event Created(address indexed token, address indexed creator, string name, string symbol)",
  "event Traded(address indexed token, address indexed trader, bool isBuy, uint256 quoteAmount, uint256 tokenAmount)",
]
export const tokenAbi = [
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function description() view returns (string)",
  "function image() view returns (string)",
  "function telegram() view returns (string)",
  "function twitter() view returns (string)",
  "function website() view returns (string)",
  "function createdAt() view returns (uint256)",
  "function totalSupply() view returns (uint256)",
  "function balanceOf(address) view returns (uint256)",
  "function approve(address,uint256) returns (bool)",
  "function graduated() view returns (bool)",
  "function pair() view returns (address)",
]
export const pairAbi = [
  "function buy() payable",
  "function sell(uint256)",
  "event Swapped(address indexed trader, bool isBuy, uint256 quoteAmount, uint256 tokenAmount)",
]
