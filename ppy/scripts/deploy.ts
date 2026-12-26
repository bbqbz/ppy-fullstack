import fs from "node:fs"
import path from "node:path"
import { ethers } from "ethers"
import { artifacts } from "../contracts/compile.ts"
import { BSC_DEV_KEYS, PPY_DEV_KEYS } from "../chain/src/keys.ts"
import { sendPpy, sendBsc } from "./tx.ts"

const ppyRpc = process.env.PPY_RPC ?? "http://127.0.0.1:8545"
const bscRpc = process.env.BSC_RPC ?? "http://127.0.0.1:8546"
const compiled = artifacts()
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..")

async function waitRpc(url: string) {
  for (let i = 0; i < 50; i++) {
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
      })
      if (response.ok) return
    } catch {
      // node still booting
    }
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  throw new Error(`RPC 未就绪: ${url}`)
}

function deployData(name: string, args: unknown[] = []): string {
  const art = compiled[name]
  return art.bytecode + new ethers.Interface(art.abi).encodeDeploy(args).slice(2)
}

await waitRpc(ppyRpc)
await waitRpc(bscRpc)

const ppyDeployer = PPY_DEV_KEYS.deployer
const ppyAlice = PPY_DEV_KEYS.alice
const ppyRelayer = PPY_DEV_KEYS.relayer
const ppyBobKey = PPY_DEV_KEYS.bob
const threshold = ethers.parseEther("20")

const lockRc = await sendBsc(bscRpc, BSC_DEV_KEYS.relayer, {
  data: deployData("BnbLock", [ethers.computeAddress(BSC_DEV_KEYS.relayer)]),
})
const ppyRelayerAddr = ethers.computeAddress(ppyRelayer)
const ppyDeployerAddr = ethers.computeAddress(ppyDeployer)
const bbnbRc = await sendPpy(ppyRpc, ppyRelayer, {
  data: deployData("Bbnb", [ppyRelayerAddr]),
})
const pqFactoryRc = await sendPpy(ppyRpc, ppyDeployer, {
  data: deployData("PqAccountFactory", []),
})
const factoryRc = await sendPpy(ppyRpc, ppyDeployer, {
  data: deployData("LaunchFactory", [threshold]),
})
const lock = lockRc.contractAddress!
const bbnb = bbnbRc.contractAddress!
const pqFactory = pqFactoryRc.contractAddress!
const factory = factoryRc.contractAddress!

const factoryIface = new ethers.Interface(compiled.LaunchFactory.abi)
const tokenIface = new ethers.Interface(compiled.MemeToken.abi)
const ppyBob = ppyBobKey
const ppyProvider = new ethers.JsonRpcProvider(ppyRpc)
await sendPpy(ppyRpc, ppyAlice, { to: ethers.computeAddress(ppyBob), value: ethers.parseEther("100") })

function icon(letter: string, color: string): string {
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='128' height='128'><rect width='128' height='128' rx='28' fill='${color}'/><text x='64' y='84' text-anchor='middle' font-size='64' fill='white' font-family='sans-serif'>${letter}</text></svg>`
  return "data:image/svg+xml," + encodeURIComponent(svg)
}

async function createToken(name: string, symbol: string, description: string, color: string): Promise<string> {
  const receipt = await sendPpy(ppyRpc, ppyAlice, {
    to: factory,
    data: factoryIface.encodeFunctionData("createToken", [
      name, symbol, description, icon(symbol.slice(0, 1), color), "", "", "https://ppy.local",
    ]),
  })
  const topic = ethers.id("Created(address,address,string,string)")
  const createdLog = receipt.logs.find((log) => log.topics[0] === topic)
  if (!createdLog) throw new Error(`missing token ${symbol}`)
  return ethers.getAddress("0x" + createdLog.topics[1].slice(-40))
}

async function buy(wallet: string, token: string, amount: string) {
  await sendPpy(ppyRpc, wallet, {
    to: factory,
    data: factoryIface.encodeFunctionData("buy", [token]),
    value: ethers.parseEther(amount),
  })
}

async function sellFraction(wallet: string, token: string, numerator: bigint, denominator: bigint) {
  const raw = await ppyProvider.call({ to: token, data: tokenIface.encodeFunctionData("balanceOf", [wallet.address]) })
  const amount = BigInt(raw) * numerator / denominator
  if (amount === 0n) return
  await sendPpy(ppyRpc, wallet, {
    to: factory,
    data: factoryIface.encodeFunctionData("sell", [token, amount]),
  })
}

async function setClock(unix: number | null) {
  await fetch(ppyRpc, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ppy_setClock", params: [unix] }),
  })
}

const now = Math.floor(Date.now() / 1000)
const start = now - 48 * 3600
await setClock(start)

const specs = [
  { name: "烧烤币", symbol: "ROAST", description: "两天里来回成交，用来看 K 线。", color: "#c2410c", buy: 0.22, sellEvery: 2, bursts: 16 },
  { name: "热油锅", symbol: "WOK", description: "成交来回较多。", color: "#ea580c", buy: 0.28, sellEvery: 2, bursts: 14 },
  { name: "蜜汁翅", symbol: "WING", description: "进度停在中段。", color: "#d97706", buy: 0.35, sellEvery: 4, bursts: 12 },
  { name: "辣椒猫", symbol: "CHILI", description: "快要毕业。", color: "#dc2626", buy: 0.4, sellEvery: 5, bursts: 12 },
  { name: "夜市串", symbol: "SKEWER", description: "进度最高的还在曲线上的代币。", color: "#b45309", buy: 0.45, sellEvery: 0, bursts: 12 },
  { name: "毕业烟", symbol: "SMOKE", description: "已经募满并进入交易池。", color: "#44403c", buy: 0.4, sellEvery: 0, bursts: 10 },
  { name: "蒜香虾", symbol: "SHRIMP", description: "成交不多。", color: "#e11d48", buy: 0.12, sellEvery: 3, bursts: 8 },
]

const tokens = new Map<string, string>()
for (const [index, spec] of specs.entries()) {
  await setClock(start + index * 120)
  tokens.set(spec.symbol, await createToken(spec.name, spec.symbol, spec.description, spec.color))
}

for (let i = 0; i < 18; i++) {
  const burst = start + Math.floor(((i + 1) / 18) * (now - 300 - start))
  const wave = 0.55 + 0.9 * Math.abs(Math.sin(i / 2.2))
  for (const spec of specs) {
    if (i >= spec.bursts) continue
    const token = tokens.get(spec.symbol)!
    const wallet = i % 2 === 0 ? ppyAlice : ppyBob
    const amount = (spec.buy * wave).toFixed(4)
    await setClock(burst)
    await buy(wallet, token, amount)
    await setClock(burst + 25)
    await buy(i % 2 === 0 ? ppyBob : ppyAlice, token, (spec.buy * wave * 0.45).toFixed(4))
    if (spec.sellEvery > 0 && i % spec.sellEvery === spec.sellEvery - 1) {
      await setClock(burst + 50)
      await sellFraction(wallet, token, 1n, 3n)
    }
  }
}

async function realQuote(token: string): Promise<bigint> {
  const raw = await ppyProvider.call({ to: factory, data: factoryIface.encodeFunctionData("curves", [token]) })
  return BigInt(factoryIface.decodeFunctionResult("curves", raw).realQuote)
}

async function topUp(token: string, target: string) {
  const have = await realQuote(token)
  const want = ethers.parseEther(target)
  if (have >= want) return
  await buy(ppyAlice, token, ethers.formatEther(want - have))
}

await setClock(now - 90)
await topUp(tokens.get("WING")!, "12")
await topUp(tokens.get("CHILI")!, "16")
await topUp(tokens.get("SKEWER")!, "19")
await topUp(tokens.get("SMOKE")!, "20")
await setClock(now - 3600)
const lime = await createToken("青柠汁", "LIME", "刚上架，进度还很低。", "#65a30d")
await setClock(now - 2400)
await buy(ppyBob, lime, "0.4")
await setClock(now - 600)
await buy(ppyAlice, lime, "0.6")
await setClock(null)
const sample = tokens.get("ROAST") ?? null

const deployment = {
  ppyRpc,
  bscRpc,
  ppyChainId: 323820,
  bscChainId: 97,
  ppySymbol: "PPY",
  bscSymbol: "OKB",
  wrappedSymbol: "bOKB",
  lock,
  bbnb,
  factory,
  pqFactory,
  graduateAt: threshold.toString(),
  sampleToken: sample,
}
fs.mkdirSync(path.join(root, "deployments"), { recursive: true })
fs.mkdirSync(path.join(root, "apps/web/public"), { recursive: true })
fs.writeFileSync(path.join(root, "deployments/local.json"), JSON.stringify(deployment, null, 2))
fs.writeFileSync(path.join(root, "apps/web/public/deployments.json"), JSON.stringify(deployment, null, 2))
console.log(JSON.stringify(deployment, null, 2))
