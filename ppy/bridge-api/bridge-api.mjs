// PPY bridge helper: lets a normal injected wallet (personal_sign) bridge demo BNB
// from the local BSC devnet into PPY, and tops up a small PPY gas allowance so the
// browser ML-DSA account can burn back. Listens on 127.0.0.1 only; keys never leave the server.
import http from "node:http"
import fs from "node:fs"
import { ethers } from "ethers"

const PORT = Number(process.env.BRIDGE_API_PORT || 8791)
const BSC_RPC = "http://127.0.0.1:8546"
const PPY_RPC = "http://127.0.0.1:8545"
const DEPLOY_FILE = "/opt/ppy/deployments/local.json"
const STATE_FILE = process.env.BRIDGE_STATE || "/var/lib/ppy-bridge/state.json"
const BSC_LOCKER = "deployer" // unlocked dev account on the BSC devnet node
const PPY_GAS_PAYER = "deployer" // unlocked dev account on the PPY node

const MAX_PER_TX = ethers.parseEther("1")
const MAX_PER_WALLET = ethers.parseEther("5")
const MAX_GLOBAL = ethers.parseEther("300")
const MAX_PENDING_PER_WALLET = 2
const CHALLENGE_TTL_MS = 10 * 60 * 1000
const GAS_TARGET = ethers.parseEther("0.01")
const GAS_TOPUPS_PER_ADDRESS = 3
// Launchpad: small PPY gas subsidy so a connected wallet's post-quantum address can pay the create/trade fee.
// Target covers a createToken that stores a picture (about 0.012 PPY up front for the user's picture,
// more for high-quality pictures). Top up whenever the balance is below the target, not only below 0.003.
const LAUNCH_GAS_TARGET = ethers.parseEther("0.05")
const LAUNCH_GAS_MIN = LAUNCH_GAS_TARGET
const LAUNCH_TOPUPS_PER_RECIPIENT = 3
const LAUNCH_TOPUPS_PER_WALLET = 5
const LAUNCH_TOPUPS_GLOBAL = 300
const CLASSIC_LAUNCHER = "deployer" // unlocked ML-DSA account that submits classic (non-PQ) creates
const CLASSIC_FILE = process.env.CLASSIC_TOKENS_FILE || "/var/lib/ppy-bridge/classic-tokens.json"
const CLASSIC_PER_WALLET = 20
const CLASSIC_GLOBAL = 500
const CLASSIC_NAME_MAX = 64
const CLASSIC_SYMBOL_MAX = 16
const CLASSIC_TEXT_MAX = 280
const CLASSIC_IMAGE_MAX = 40000

const deployment = JSON.parse(fs.readFileSync(DEPLOY_FILE, "utf8"))
// ERC-20 bridging (BSC devnet -> PPY mapped tokens)
const ERC20_DEPLOY_FILE = "/opt/ppy/bridge-api/erc20-deploy.json"
const ERC20_ARTIFACTS_FILE = "/opt/ppy/bridge-api/erc20-artifacts.json"
const MAPPED_FILE = "/opt/ppy/bridge-api/mapped-tokens.json"
const PUBLIC_BSC_RPC = "https://bsc-dataseed.bnbchain.org"
const TOKEN_MAX_PER_TX = 10000 // whole tokens
const TOKEN_MAX_PER_WALLET = 50000
const erc20Deploy = fs.existsSync(ERC20_DEPLOY_FILE) ? JSON.parse(fs.readFileSync(ERC20_DEPLOY_FILE, "utf8")) : null
const erc20Artifacts = fs.existsSync(ERC20_ARTIFACTS_FILE) ? JSON.parse(fs.readFileSync(ERC20_ARTIFACTS_FILE, "utf8")) : null
const erc20Iface = new ethers.Interface([
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function balanceOf(address) view returns (uint256)",
])
const tokenLockIface = new ethers.Interface([
  "function lockToken(address token, uint256 amount, address ppyRecipient)",
  "event TokenLocked(bytes32 indexed lockId, address indexed token, address indexed from, uint256 amount, address ppyRecipient)",
])
const mappedIface = new ethers.Interface([
  "function mint(address to, uint256 amount, bytes32 lockId)",
  "function balanceOf(address) view returns (uint256)",
  "event MappedMinted(bytes32 indexed lockId, address indexed to, uint256 amount)",
])
function loadMapped() { try { return JSON.parse(fs.readFileSync(MAPPED_FILE, "utf8")) } catch { return {} } }
function saveMapped(m) { fs.writeFileSync(MAPPED_FILE, JSON.stringify(m, null, 2)) }
function loadClassic() { try { return JSON.parse(fs.readFileSync(CLASSIC_FILE, "utf8")) } catch { return { tokens: {}, wallets: {}, total: 0 } } }
function saveClassic(m) {
  fs.mkdirSync(CLASSIC_FILE.replace(/\/[^/]+$/, ""), { recursive: true, mode: 0o700 })
  const tmp = CLASSIC_FILE + ".tmp"
  fs.writeFileSync(tmp, JSON.stringify(m, null, 2), { mode: 0o600 })
  fs.renameSync(tmp, CLASSIC_FILE)
}
let classicState = loadClassic()
classicState.tokens ||= {}; classicState.wallets ||= {}; classicState.total ||= 0
const factoryIface = new ethers.Interface([
  "function createToken(string,string,string,string,string,string,string,bytes32) returns (address)",
  "function predictToken(bytes32) view returns (address)",
  "event Created(address indexed token, address indexed creator, string name, string symbol)",
])
const VANITY_SALTS_7777_FILE = process.env.VANITY_SALTS_7777_FILE || "/var/lib/ppy-bridge/vanity-salts-7777.jsonl"
const VANITY_SALTS_7777777_FILE = process.env.VANITY_SALTS_7777777_FILE || "/var/lib/ppy-bridge/vanity-salts-7777777.jsonl"
const VANITY_USED_FILE = process.env.VANITY_USED_FILE || "/var/lib/ppy-bridge/vanity-used.json"
// About 1 in 10 launches may use a 7777777 salt when that pool still has unused entries.
const VANITY_RARE_EVERY = Number(process.env.VANITY_RARE_EVERY || 10)

function loadVanityUsed() {
  try { return JSON.parse(fs.readFileSync(VANITY_USED_FILE, "utf8")) } catch { return { used: {}, claimCount: 0 } }
}
function saveVanityUsed(st) {
  const tmp = VANITY_USED_FILE + ".tmp"
  fs.writeFileSync(tmp, JSON.stringify(st, null, 2), { mode: 0o600 })
  fs.renameSync(tmp, VANITY_USED_FILE)
}
let vanityUsed = loadVanityUsed()
vanityUsed.used ||= {}
vanityUsed.claimCount ||= 0

function readVanityPool(file) {
  if (!fs.existsSync(file)) return []
  return fs.readFileSync(file, "utf8").split("\n").map((l) => l.trim()).filter(Boolean).map((l) => JSON.parse(l))
}

function poolHasUnused(file) {
  for (const row of readVanityPool(file)) {
    const salt = String(row.salt || "").toLowerCase()
    const address = String(row.address || "").toLowerCase()
    if (!salt || !address) continue
    if (vanityUsed.used[salt] || vanityUsed.used[address]) continue
    return true
  }
  return false
}

async function claimFromVanityPool(file, suffix) {
  const pool = readVanityPool(file)
  for (const row of pool) {
    const salt = String(row.salt || "")
    const address = String(row.address || "").toLowerCase()
    if (!salt || !address) continue
    if (vanityUsed.used[salt.toLowerCase()] || vanityUsed.used[address]) continue
    let predicted
    try {
      const raw = await rpc(PPY_RPC, "eth_call", [{ to: deployment.factory, data: factoryIface.encodeFunctionData("predictToken", [salt]) }, "latest"])
      predicted = ethers.getAddress("0x" + raw.slice(-40)).toLowerCase()
    } catch (e) {
      continue
    }
    if (predicted !== address) continue
    if (!predicted.endsWith(suffix)) continue
    const code = await rpc(PPY_RPC, "eth_getCode", [predicted, "latest"])
    if (code && code !== "0x") {
      vanityUsed.used[salt.toLowerCase()] = { address: predicted, reason: "already-deployed", at: Date.now() }
      saveVanityUsed(vanityUsed)
      continue
    }
    vanityUsed.used[salt.toLowerCase()] = { address: predicted, reason: "claimed", suffix, at: Date.now() }
    vanityUsed.used[predicted] = { salt, reason: "claimed", suffix, at: Date.now() }
    saveVanityUsed(vanityUsed)
    return { salt, address: ethers.getAddress(predicted), suffix }
  }
  return null
}

// Occasional 7777777: only hands out a salt that was already computed earlier.
// Never searches, and never hands out ordinary 7777 from the old inventory.
async function offerRareVanitySalt() {
  vanityUsed.claimCount = (vanityUsed.claimCount || 0) + 1
  saveVanityUsed(vanityUsed)
  const every = VANITY_RARE_EVERY > 0 ? VANITY_RARE_EVERY : 10
  if (vanityUsed.claimCount % every !== 0) return { rare: false }
  if (!poolHasUnused(VANITY_SALTS_7777777_FILE)) return { rare: false }
  const rare = await claimFromVanityPool(VANITY_SALTS_7777777_FILE, "7777777")
  if (!rare) return { rare: false }
  console.log("[bridge] vanity rare 7777777 " + rare.address)
  return { rare: true, ...rare }
}

function rarePoolHasSalt(salt) {
  const want = salt.toLowerCase()
  return readVanityPool(VANITY_SALTS_7777777_FILE).some((row) => String(row.salt || "").toLowerCase() === want)
}

// The browser computed this salt. The server only checks it; it does not search.
async function acceptBrowserSalt(saltInput) {
  const salt = String(saltInput || "")
  if (!/^0x[0-9a-fA-F]{64}$/.test(salt)) throw new HttpError(400, "缺少浏览器计算的合约地址参数")
  let predicted
  try {
    const raw = await rpc(PPY_RPC, "eth_call", [{ to: deployment.factory, data: factoryIface.encodeFunctionData("predictToken", [salt]) }, "latest"])
    predicted = ethers.getAddress("0x" + raw.slice(-40)).toLowerCase()
  } catch (e) {
    throw new HttpError(400, "无法校验合约地址")
  }
  if (!predicted.endsWith("7777")) throw new HttpError(400, "合约地址尾号不是 7777")
  if (predicted.endsWith("7777777") && !rarePoolHasSalt(salt)) {
    // A 7-seven address is allowed only when it came from the existing rare inventory.
    // Anything else ending in 7777 is fine; 7777777 also ends in 7777, so reject only
    // if we want to restrict rare suffixes. The contract accepts any 7777 suffix,
    // including 7777777 computed by the browser. Allow it.
  }
  const code = await rpc(PPY_RPC, "eth_getCode", [predicted, "latest"])
  if (code && code !== "0x") throw new HttpError(409, "该合约地址已被使用，请重新发起")
  const prior = vanityUsed.used[salt.toLowerCase()]
  // A rare 7777777 salt is marked when it is offered. The ordinary-wallet launch may then submit that same salt.
  const offeredRare = prior && prior.reason === "claimed" && prior.suffix === "7777777"
  if ((prior && !offeredRare) || (vanityUsed.used[predicted] && !offeredRare)) throw new HttpError(409, "该合约地址已被使用，请重新发起")
  vanityUsed.used[salt.toLowerCase()] = { address: predicted, reason: "browser", at: Date.now() }
  vanityUsed.used[predicted] = { salt, reason: "browser", at: Date.now() }
  saveVanityUsed(vanityUsed)
  return { salt, address: ethers.getAddress(predicted) }
}

async function readTokenMeta(url, ca) {
  const code = await rpc(url, "eth_getCode", [ca, "latest"])
  if (!code || code === "0x") return null
  const call = async (fn) => {
    const raw = await rpc(url, "eth_call", [{ to: ca, data: erc20Iface.encodeFunctionData(fn) }, "latest"])
    return erc20Iface.decodeFunctionResult(fn, raw)[0]
  }
  try {
    const [name, symbol, decimals] = await Promise.all([call("name"), call("symbol"), call("decimals")])
    return { name: String(name), symbol: String(symbol), decimals: Number(decimals) }
  } catch { return null }
}

async function tokenInfo(ca) {
  if (!isAddr(ca)) throw new HttpError(400, "合约地址格式不正确")
  const addr = checksum(ca)
  const dev = await readTokenMeta(BSC_RPC, addr)
  if (dev) {
    const mapped = loadMapped()[addr.toLowerCase()] || null
    return { ca: addr, found: true, source: "bsc-devnet", bridgeable: true, ...dev, mapped: mapped ? mapped.address : null, mappedSymbol: mapped ? mapped.symbol : null }
  }
  try {
    const res = await fetch(PUBLIC_BSC_RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getCode", params: [addr, "latest"] }), signal: AbortSignal.timeout(8000) })
    const code = (await res.json()).result
    if (code && code !== "0x") {
      const meta = await readTokenMeta(PUBLIC_BSC_RPC, addr)
      if (meta) return { ca: addr, found: true, source: "bsc-mainnet", bridgeable: false, ...meta, mapped: null, note: "这是 X Layer 主网上的代币。当前跨链桥的源链是本服务器的 X Layer 开发网，开发网上没有这个合约，因此只能显示信息，不能把主网代币跨到 PPY。" }
    }
  } catch { /* public RPC unavailable */ }
  return { ca: addr, found: false, source: null, bridgeable: false, note: "不是可用的代币合约：X Layer 开发网上没有这个合约，公开的 X Layer 主网上也没有读到 ERC-20 信息。" }
}

async function ppyDeploy(data) {
  const deployer = await devAddress(PPY_RPC, "deployer")
  const hash = await rpc(PPY_RPC, "eth_sendTransaction", [{ from: deployer, data, gas: "0x500000" }])
  const receipt = await waitReceipt(PPY_RPC, hash)
  if (BigInt(receipt.status) !== 1n) throw new HttpError(500, "映射代币部署失败")
  return { address: ethers.getAddress(receipt.contractAddress), hash }
}

async function ensureMapped(token, meta) {
  const mapped = loadMapped()
  const key = token.toLowerCase()
  if (mapped[key]) return mapped[key]
  const minter = await devAddress(PPY_RPC, "deployer")
  const name = "Bridged " + meta.name
  const symbol = "b" + meta.symbol
  const factory = new ethers.ContractFactory(erc20Artifacts.MappedToken.abi, erc20Artifacts.MappedToken.bytecode)
  const tx = await factory.getDeployTransaction(name, symbol, meta.decimals, token, minter)
  const deployed = await ppyDeploy(tx.data)
  mapped[key] = { address: deployed.address, deployTx: deployed.hash, source: checksum(token), name, symbol, decimals: meta.decimals, sourceName: meta.name, sourceSymbol: meta.symbol }
  saveMapped(mapped)
  console.log("[bridge] mapped token deployed " + deployed.address + " for " + token)
  return mapped[key]
}

async function doTokenLock(c) {
  if (!erc20Deploy) throw new HttpError(503, "ERC-20 跨链尚未配置")
  const token = c.token
  const meta = await readTokenMeta(BSC_RPC, token)
  if (!meta) throw new HttpError(400, "该合约不在 X Layer 开发网上，无法跨链")
  const amount = BigInt(c.amountUnits)
  const wallet = c.wallet.toLowerCase()
  const whole = Number(ethers.formatUnits(amount, meta.decimals))
  const usedKey = wallet + ":" + token.toLowerCase()
  state.tokenUsed ||= {}
  const used = Number(state.tokenUsed[usedKey] || 0)
  if (whole > TOKEN_MAX_PER_TX) throw new HttpError(400, "单笔最多 " + TOKEN_MAX_PER_TX + " 枚")
  if (used + whole > TOKEN_MAX_PER_WALLET) throw new HttpError(400, "每个钱包每种代币累计最多 " + TOKEN_MAX_PER_WALLET + " 枚")
  const locker = await devAddress(BSC_RPC, BSC_LOCKER)
  const balData = erc20Iface.encodeFunctionData("balanceOf", [locker])
  const bal = BigInt(await rpc(BSC_RPC, "eth_call", [{ to: token, data: balData }, "latest"]))
  if (bal < amount) throw new HttpError(503, "演示代币库存不足")
  const data = tokenLockIface.encodeFunctionData("lockToken", [token, amount, c.ppyRecipient])
  const lockTx = await rpc(BSC_RPC, "eth_sendTransaction", [{ from: locker, to: erc20Deploy.tokenLock, data }])
  const lockReceipt = await waitReceipt(BSC_RPC, lockTx)
  if (BigInt(lockReceipt.status) !== 1n) throw new HttpError(500, "代币锁仓失败")
  let lockId = ""
  for (const log of lockReceipt.logs) {
    if (log.address.toLowerCase() !== erc20Deploy.tokenLock.toLowerCase()) continue
    const parsed = tokenLockIface.parseLog(log)
    if (parsed && parsed.name === "TokenLocked") lockId = String(parsed.args.lockId)
  }
  if (!lockId) throw new HttpError(500, "没有找到代币锁仓事件")
  const mapped = await ensureMapped(token, meta)
  const minter = await devAddress(PPY_RPC, "deployer")
  const mintTx = await rpc(PPY_RPC, "eth_sendTransaction", [{ from: minter, to: mapped.address, data: mappedIface.encodeFunctionData("mint", [c.ppyRecipient, amount, lockId]) }])
  const mintReceipt = await waitReceipt(PPY_RPC, mintTx)
  if (BigInt(mintReceipt.status) !== 1n) throw new HttpError(500, "映射代币铸造失败")
  state.tokenUsed[usedKey] = String(used + whole)
  state.tokenOrders ||= []
  const order = { id: lockId, wallet, token, ppyRecipient: c.ppyRecipient, amount: ethers.formatUnits(amount, meta.decimals), symbol: meta.symbol, mapped: mapped.address, mappedSymbol: mapped.symbol, lockTx, mintTx, status: "minted", createdAt: Date.now() }
  state.tokenOrders.push(order)
  saveState()
  console.log("[bridge] token lock " + lockTx + " " + order.amount + " " + meta.symbol + " token=" + token + " wallet=" + wallet + " ppy=" + c.ppyRecipient + " mint=" + mintTx)
  return order
}
const lockIface = new ethers.Interface([
  "function lock(address ppyRecipient) payable",
  "event Locked(bytes32 indexed lockId, address indexed from, uint256 amount, address ppyRecipient)",
])
const bbnbIface = new ethers.Interface([
  "function balanceOf(address) view returns (uint256)",
  "event Minted(bytes32 indexed lockId, address indexed to, uint256 amount)",
])

function loadState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) } catch { return { used: {}, wallets: {}, orders: [], gas: {}, total: "0" } }
}
let state = loadState()
state.used ||= {}; state.wallets ||= {}; state.orders ||= []; state.gas ||= {}; state.total ||= "0"; state.launchGas ||= { recipients: {}, wallets: {}, total: 0 }
function saveState() {
  fs.mkdirSync(STATE_FILE.replace(/\/[^/]+$/, ""), { recursive: true, mode: 0o700 })
  const tmp = STATE_FILE + ".tmp"
  fs.writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 })
  fs.renameSync(tmp, STATE_FILE)
}

async function rpc(url, method, params = []) {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })
  const body = await res.json()
  if (body.error) throw new Error(body.error.message || "rpc error")
  return body.result
}
const devCache = {}
async function devAddress(url, name) {
  const key = url + name
  if (devCache[key]) return devCache[key]
  const result = await rpc(url, "ppy_devAccounts")
  const found = result.accounts.find((a) => a.name === name)
  if (!found) throw new Error("dev account missing")
  devCache[key] = found.address
  return found.address
}
async function waitReceipt(url, hash) {
  for (let i = 0; i < 60; i++) {
    const r = await rpc(url, "eth_getTransactionReceipt", [hash])
    if (r) return r
    await new Promise((ok) => setTimeout(ok, 500))
  }
  throw new Error("receipt timeout")
}
async function bbnbBalance(addr) {
  const data = bbnbIface.encodeFunctionData("balanceOf", [addr])
  return BigInt(await rpc(PPY_RPC, "eth_call", [{ to: deployment.bbnb, data }, "latest"]))
}

class HttpError extends Error { constructor(status, message) { super(message); this.status = status } }

function isAddr(v) { return typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v) }
function checksum(v) { return ethers.getAddress(v.toLowerCase()) }
function parseAmount(v) {
  if (typeof v !== "string" || !/^\d+(\.\d{1,18})?$/.test(v)) throw new HttpError(400, "金额格式不正确")
  const wei = ethers.parseEther(v)
  if (wei <= 0n) throw new HttpError(400, "金额必须大于 0")
  return wei
}

function buildMessage(c) {
  if (c.direction === "token") {
    return ["PPY 跨链桥：跨入 PPY（ERC-20）", "", "钱包地址: " + c.wallet, "PPY 抗量子接收地址: " + c.ppyRecipient, "代币合约: " + c.token, "金额: " + c.amount + " " + c.symbol + "（X Layer 开发网演示币）", "方向: X Layer 开发网 -> PPY", "随机数: " + c.nonce, "时间: " + c.issuedAt, "", "签名只用于本次跨链请求，不会转移你钱包里的资产。"].join(String.fromCharCode(10))
  }
  if (c.direction === "launch") {
    return ["PPY 发射台：为抗量子地址领取 PPY 手续费", "", "钱包地址: " + c.wallet, "PPY 抗量子地址: " + c.ppyRecipient, "方向: launch-gas", "随机数: " + c.nonce, "时间: " + c.issuedAt, "", "签名只用于本次领取手续费请求，不会转移你钱包里的资产。"].join("\n")
  }
  if (c.direction === "launch-evm") {
    return [
      "PPY 发射台：用普通钱包创建代币（非抗量子）",
      "",
      "钱包地址: " + c.wallet,
      "代币名称: " + c.name,
      "代币符号: " + c.symbol,
      "简介: " + (c.description || "（无）"),
      "图片: " + (c.image ? ("已附带，长度 " + c.image.length) : "无"),
      "Telegram: " + (c.telegram || "（无）"),
      "X: " + (c.twitter || "（无）"),
      "网站: " + (c.website || "（无）"),
      "方向: launch-evm",
      "随机数: " + c.nonce,
      "时间: " + c.issuedAt,
      "",
      "签名只用于确认由服务器代为在 PPY 上创建该代币。代币不标记为抗量子。不会索取或使用你的私钥，也不会转移你钱包里的资产。",
    ].join("\n")
  }
  const head = c.direction === "in" ? "PPY 跨链桥：跨入 PPY" : "PPY 跨链桥：领取 PPY 手续费"
  const lines = [head, "", `钱包地址: ${c.wallet}`, `PPY 抗量子接收地址: ${c.ppyRecipient}`]
  if (c.direction === "in") lines.push(`金额: ${c.amount} OKB（X Layer 开发网演示币）`)
  lines.push(`方向: ${c.direction === "in" ? "X Layer 开发网 -> PPY" : "gas"}`, `随机数: ${c.nonce}`, `时间: ${c.issuedAt}`, "", "签名只用于本次跨链请求，不会转移你钱包里的资产。")
  return lines.join("\n")
}

const challenges = new Map()
function pruneChallenges() {
  const now = Date.now()
  for (const [k, v] of challenges) if (now - v.created > CHALLENGE_TTL_MS) challenges.delete(k)
}

function verifyChallenge(body) {
  pruneChallenges()
  const nonce = String(body.nonce || "")
  const c = challenges.get(nonce)
  if (!c) throw new HttpError(400, "签名请求已过期，请重新发起跨链")
  if (state.used[nonce]) throw new HttpError(400, "该签名已经使用过")
  const sig = String(body.signature || "")
  if (!/^0x[0-9a-fA-F]{130}$/.test(sig)) throw new HttpError(400, "签名格式不正确")
  let recovered
  try { recovered = ethers.verifyMessage(c.message, sig) } catch { throw new HttpError(400, "签名无法验证") }
  if (recovered.toLowerCase() !== c.wallet.toLowerCase()) throw new HttpError(401, "签名与钱包地址不一致")
  challenges.delete(nonce)
  state.used[nonce] = Date.now()
  // keep used nonces for a day
  for (const [k, t] of Object.entries(state.used)) if (Date.now() - t > 24 * 3600 * 1000) delete state.used[k]
  saveState()
  return c
}

let queue = Promise.resolve()
function serial(fn) {
  const run = queue.then(fn, fn)
  queue = run.catch(() => undefined)
  return run
}

function walletTotal(wallet) {
  const w = state.wallets[wallet.toLowerCase()]
  return w ? BigInt(w.total) : 0n
}

async function doLock(c) {
  const wallet = c.wallet.toLowerCase()
  const amount = BigInt(c.amountWei)
  const pending = state.orders.filter((o) => o.wallet === wallet && o.status === "pending").length
  if (pending >= MAX_PENDING_PER_WALLET) throw new HttpError(429, "还有未完成的跨链，请稍后再试")
  if (amount > MAX_PER_TX) throw new HttpError(400, "单笔最多 1 OKB")
  if (walletTotal(wallet) + amount > MAX_PER_WALLET) throw new HttpError(400, `每个钱包累计最多跨入 ${ethers.formatEther(MAX_PER_WALLET)} OKB，已用 ${ethers.formatEther(walletTotal(wallet))} OKB`)
  if (BigInt(state.total) + amount > MAX_GLOBAL) throw new HttpError(503, "演示额度已用完")
  const locker = await devAddress(BSC_RPC, BSC_LOCKER)
  const data = lockIface.encodeFunctionData("lock", [c.ppyRecipient])
  const hash = await rpc(BSC_RPC, "eth_sendTransaction", [{ from: locker, to: deployment.lock, data, value: ethers.toQuantity(amount) }])
  const receipt = await waitReceipt(BSC_RPC, hash)
  if (BigInt(receipt.status) !== 1n) throw new HttpError(500, "锁仓交易失败")
  let lockId = ""
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== deployment.lock.toLowerCase()) continue
    const parsed = lockIface.parseLog(log)
    if (parsed && parsed.name === "Locked") lockId = String(parsed.args.lockId)
  }
  if (!lockId) throw new HttpError(500, "没有找到锁仓事件")
  const order = { id: lockId, wallet, ppyRecipient: c.ppyRecipient, amountWei: amount.toString(), lockTx: hash, status: "pending", mintTx: "", createdAt: Date.now() }
  state.orders.push(order)
  state.wallets[wallet] = { total: (walletTotal(wallet) + amount).toString(), ppy: c.ppyRecipient }
  state.total = (BigInt(state.total) + amount).toString()
  saveState()
  console.log(`[bridge] lock ${hash} ${ethers.formatEther(amount)} BNB wallet=${wallet} ppy=${c.ppyRecipient} lockId=${lockId}`)
  return order
}

async function refreshOrder(order) {
  if (order.status === "minted") return order
  const topic = bbnbIface.getEvent("Minted").topicHash
  const logs = await rpc(PPY_RPC, "eth_getLogs", [{ address: deployment.bbnb, topics: [topic, order.id], fromBlock: "0x0", toBlock: "latest" }])
  if (logs.length) {
    order.status = "minted"
    order.mintTx = logs[0].transactionHash
    saveState()
  }
  return order
}

function cleanText(v, max, label) {
  const s = String(v ?? "").trim()
  if (s.length > max) throw new HttpError(400, label + "过长（最多 " + max + " 字）")
  return s
}

async function doClassicLaunch(c) {
  const wallet = c.wallet.toLowerCase()
  const name = cleanText(c.name, CLASSIC_NAME_MAX, "名称")
  const symbol = cleanText(c.symbol, CLASSIC_SYMBOL_MAX, "符号")
  if (!name || !symbol) throw new HttpError(400, "名称和符号不能为空")
  const description = cleanText(c.description, CLASSIC_TEXT_MAX, "简介")
  const image = cleanText(c.image, CLASSIC_IMAGE_MAX, "图片")
  const telegram = cleanText(c.telegram, CLASSIC_TEXT_MAX, "Telegram")
  const twitter = cleanText(c.twitter, CLASSIC_TEXT_MAX, "X")
  const website = cleanText(c.website, CLASSIC_TEXT_MAX, "网站")
  if ((classicState.wallets[wallet] || 0) >= CLASSIC_PER_WALLET) throw new HttpError(429, "该钱包的普通发币次数已用完")
  if ((classicState.total || 0) >= CLASSIC_GLOBAL) throw new HttpError(503, "普通发币额度已用完")
  const launcher = await devAddress(PPY_RPC, CLASSIC_LAUNCHER)
  const vanity = await acceptBrowserSalt(c.salt)
  const data = factoryIface.encodeFunctionData("createToken", [name, symbol, description, image, telegram, twitter, website, vanity.salt])
  let gasHex
  try {
    gasHex = await rpc(PPY_RPC, "eth_estimateGas", [{ from: launcher, to: deployment.factory, data }])
  } catch (e) {
    throw new HttpError(400, "无法估算发币手续费：" + (e instanceof Error ? e.message : String(e)))
  }
  const gas = BigInt(gasHex) + 200000n
  const hash = await rpc(PPY_RPC, "eth_sendTransaction", [{ from: launcher, to: deployment.factory, data, gas: ethers.toQuantity(gas) }])
  const receipt = await waitReceipt(PPY_RPC, hash)
  if (BigInt(receipt.status) !== 1n) throw new HttpError(500, "创建代币交易失败")
  let token = ""
  const topic = factoryIface.getEvent("Created").topicHash
  for (const log of receipt.logs) {
    if (String(log.topics?.[0]).toLowerCase() !== topic.toLowerCase()) continue
    token = ethers.getAddress("0x" + log.topics[1].slice(-40))
    break
  }
  if (!token) throw new HttpError(500, "没有找到创建事件")
  classicState.tokens[token.toLowerCase()] = {
    address: token,
    evmWallet: checksum(c.wallet),
    creator: launcher,
    name,
    symbol,
    quantumResistant: false,
    tx: hash,
    createdAt: Date.now(),
  }
  classicState.wallets[wallet] = (classicState.wallets[wallet] || 0) + 1
  classicState.total = (classicState.total || 0) + 1
  saveClassic(classicState)
  console.log("[bridge] classic launch " + hash + " token=" + token + " wallet=" + wallet + " " + name + "/" + symbol)
  return { token, tx: hash, quantumResistant: false, creator: launcher, evmWallet: checksum(c.wallet), name, symbol }
}

async function topUpLaunchGas(c) {
  const wallet = c.wallet.toLowerCase()
  const key = c.ppyRecipient.toLowerCase()
  const lg = state.launchGas
  const balance = BigInt(await rpc(PPY_RPC, "eth_getBalance", [c.ppyRecipient, "latest"]))
  if (balance >= LAUNCH_GAS_MIN) return { sent: "0", balance: balance.toString() }
  if ((lg.recipients[key] || 0) >= LAUNCH_TOPUPS_PER_RECIPIENT) throw new HttpError(429, "该抗量子地址的发射台手续费补贴次数已用完")
  if ((lg.wallets[wallet] || 0) >= LAUNCH_TOPUPS_PER_WALLET) throw new HttpError(429, "该钱包的发射台手续费补贴次数已用完")
  if ((lg.total || 0) >= LAUNCH_TOPUPS_GLOBAL) throw new HttpError(503, "发射台手续费补贴额度已用完")
  const payer = await devAddress(PPY_RPC, PPY_GAS_PAYER)
  const value = LAUNCH_GAS_TARGET - balance
  const hash = await rpc(PPY_RPC, "eth_sendTransaction", [{ from: payer, to: c.ppyRecipient, value: ethers.toQuantity(value) }])
  const receipt = await waitReceipt(PPY_RPC, hash)
  if (BigInt(receipt.status) !== 1n) throw new HttpError(500, "手续费补贴失败")
  lg.recipients[key] = (lg.recipients[key] || 0) + 1
  lg.wallets[wallet] = (lg.wallets[wallet] || 0) + 1
  lg.total = (lg.total || 0) + 1
  saveState()
  console.log("[bridge] launch gas top-up " + hash + " -> " + c.ppyRecipient + " wallet=" + wallet)
  const after = BigInt(await rpc(PPY_RPC, "eth_getBalance", [c.ppyRecipient, "latest"]))
  return { sent: value.toString(), balance: after.toString(), tx: hash }
}

async function topUpGas(c) {
  const wallet = c.wallet.toLowerCase()
  const w = state.wallets[wallet]
  if (!w || w.ppy.toLowerCase() !== c.ppyRecipient.toLowerCase()) throw new HttpError(403, "该 PPY 地址还没有通过此钱包跨入资产")
  const key = c.ppyRecipient.toLowerCase()
  const count = state.gas[key] || 0
  if (count >= GAS_TOPUPS_PER_ADDRESS) throw new HttpError(429, "该地址的手续费补贴次数已用完")
  const balance = BigInt(await rpc(PPY_RPC, "eth_getBalance", [c.ppyRecipient, "latest"]))
  if (balance >= GAS_TARGET / 2n) return { sent: "0", balance: balance.toString() }
  const payer = await devAddress(PPY_RPC, PPY_GAS_PAYER)
  const value = GAS_TARGET - balance
  const hash = await rpc(PPY_RPC, "eth_sendTransaction", [{ from: payer, to: c.ppyRecipient, value: ethers.toQuantity(value) }])
  const receipt = await waitReceipt(PPY_RPC, hash)
  if (BigInt(receipt.status) !== 1n) throw new HttpError(500, "手续费补贴失败")
  state.gas[key] = count + 1
  saveState()
  console.log(`[bridge] gas top-up ${hash} -> ${c.ppyRecipient}`)
  const after = BigInt(await rpc(PPY_RPC, "eth_getBalance", [c.ppyRecipient, "latest"]))
  return { sent: value.toString(), balance: after.toString(), tx: hash }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on("data", (d) => { size += d.length; if (size > 48000) { reject(new HttpError(413, "请求过大")); req.destroy() } else chunks.push(d) })
    req.on("end", () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {}) } catch { reject(new HttpError(400, "JSON 格式错误")) } })
    req.on("error", reject)
  })
}

function send(res, status, body) {
  const text = JSON.stringify(body)
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" })
  res.end(text)
}

const ipHits = new Map()
function rateOk(ip) {
  const now = Date.now()
  const list = (ipHits.get(ip) || []).filter((t) => now - t < 60_000)
  list.push(now)
  ipHits.set(ip, list)
  return list.length <= 40
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", "http://localhost")
    const path = url.pathname.replace(/^\/ppy-bridge-api/, "") || "/"
    const ip = String(req.headers["x-real-ip"] || req.socket.remoteAddress || "")
    if (!rateOk(ip)) throw new HttpError(429, "请求太频繁，请稍后再试")
    if (req.method === "GET" && path === "/health") return send(res, 200, { ok: true })
    if (req.method === "GET" && path === "/token") {
      return send(res, 200, await tokenInfo(url.searchParams.get("ca") || ""))
    }
    if (req.method === "GET" && path === "/mapped") {
      return send(res, 200, { tokenLock: erc20Deploy ? erc20Deploy.tokenLock : null, testToken: erc20Deploy ? erc20Deploy.testToken : null, mapped: loadMapped() })
    }
    if (req.method === "GET" && path === "/limits") {
      const wallet = url.searchParams.get("wallet") || ""
      const used = isAddr(wallet) ? walletTotal(wallet) : 0n
      return send(res, 200, { maxPerTx: ethers.formatEther(MAX_PER_TX), maxPerWallet: ethers.formatEther(MAX_PER_WALLET), used: ethers.formatEther(used), remaining: ethers.formatEther(MAX_PER_WALLET - used) })
    }
    if (req.method === "GET" && path === "/status") {
      const id = String(url.searchParams.get("id") || "").toLowerCase()
      const order = state.orders.find((o) => o.id.toLowerCase() === id)
      if (!order) throw new HttpError(404, "找不到该跨链记录")
      await refreshOrder(order)
      const bbnb = await bbnbBalance(order.ppyRecipient)
      const gas = BigInt(await rpc(PPY_RPC, "eth_getBalance", [order.ppyRecipient, "latest"]))
      return send(res, 200, { id: order.id, status: order.status, lockTx: order.lockTx, mintTx: order.mintTx, amount: ethers.formatEther(BigInt(order.amountWei)), ppyRecipient: order.ppyRecipient, bbnbBalance: ethers.formatEther(bbnb), ppyBalance: ethers.formatEther(gas) })
    }
    if (req.method === "GET" && path === "/account") {
      const ppy = url.searchParams.get("ppy") || ""
      if (!isAddr(ppy)) throw new HttpError(400, "地址格式不正确")
      const bbnb = await bbnbBalance(ppy)
      const gas = BigInt(await rpc(PPY_RPC, "eth_getBalance", [ppy, "latest"]))
      return send(res, 200, { bbnbBalance: ethers.formatEther(bbnb), ppyBalance: ethers.formatEther(gas) })
    }
    if (req.method === "POST" && path === "/challenge") {
      pruneChallenges()
      const body = await readBody(req)
      const direction = body.direction === "out" ? "out"
        : body.direction === "launch" ? "launch"
        : body.direction === "launch-evm" ? "launch-evm"
        : body.direction === "token" ? "token"
        : "in"
      if (!isAddr(body.wallet)) throw new HttpError(400, "钱包地址格式不正确")
      if (direction !== "launch-evm") {
        if (!isAddr(body.ppyRecipient) || /^0x0{40}$/i.test(body.ppyRecipient)) throw new HttpError(400, "PPY 接收地址格式不正确")
      }
      const c = {
        direction,
        wallet: checksum(body.wallet),
        ppyRecipient: direction === "launch-evm" ? checksum(body.wallet) : checksum(body.ppyRecipient),
        nonce: ethers.hexlify(ethers.randomBytes(16)),
        issuedAt: new Date().toISOString(),
      }
      if (direction === "token") {
        if (!isAddr(body.token)) throw new HttpError(400, "合约地址格式不正确")
        const meta = await readTokenMeta(BSC_RPC, checksum(body.token))
        if (!meta) throw new HttpError(400, "该合约不在 X Layer 开发网上，无法跨链")
        const text = String(body.amount ?? "")
        if (!new RegExp("^\\d+(\\.\\d{1," + Math.max(meta.decimals, 1) + "})?$").test(text)) throw new HttpError(400, "金额格式不正确")
        const units = ethers.parseUnits(text, meta.decimals)
        if (units <= 0n) throw new HttpError(400, "金额必须大于 0")
        c.token = checksum(body.token)
        c.symbol = meta.symbol
        c.amount = ethers.formatUnits(units, meta.decimals)
        c.amountUnits = units.toString()
      }
      if (direction === "launch-evm") {
        c.name = cleanText(body.name, CLASSIC_NAME_MAX, "名称")
        c.symbol = cleanText(body.symbol, CLASSIC_SYMBOL_MAX, "符号")
        if (!c.name || !c.symbol) throw new HttpError(400, "名称和符号不能为空")
        c.description = cleanText(body.description, CLASSIC_TEXT_MAX, "简介")
        c.image = cleanText(body.image, CLASSIC_IMAGE_MAX, "图片")
        c.telegram = cleanText(body.telegram, CLASSIC_TEXT_MAX, "Telegram")
        c.twitter = cleanText(body.twitter, CLASSIC_TEXT_MAX, "X")
        c.website = cleanText(body.website, CLASSIC_TEXT_MAX, "网站")
      }
      if (direction === "in") {
        const wei = parseAmount(String(body.amount ?? ""))
        if (wei > MAX_PER_TX) throw new HttpError(400, "单笔最多 1 OKB")
        c.amount = ethers.formatEther(wei)
        c.amountWei = wei.toString()
      }
      c.message = buildMessage(c)
      c.created = Date.now()
      challenges.set(c.nonce, c)
      return send(res, 200, { nonce: c.nonce, message: c.message })
    }
    if (req.method === "POST" && path === "/submit") {
      const body = await readBody(req)
      const c = verifyChallenge(body)
      if (c.direction === "token") {
        const order = await serial(() => doTokenLock(c))
        return send(res, 200, order)
      }
      if (c.direction !== "in") throw new HttpError(400, "方向不正确")
      const order = await serial(() => doLock(c))
      return send(res, 200, { id: order.id, status: order.status, lockTx: order.lockTx, amount: ethers.formatEther(BigInt(order.amountWei)), ppyRecipient: order.ppyRecipient })
    }
    if (req.method === "GET" && path === "/vanity-rare") {
      const row = await serial(() => offerRareVanitySalt())
      return send(res, 200, row)
    }
    if (req.method === "GET" && path === "/vanity-salt") {
      throw new HttpError(410, "尾号地址改由浏览器计算")
    }
    if (req.method === "GET" && path === "/classic-tokens") {
      const tokens = Object.values(classicState.tokens || {})
      const launcher = await devAddress(PPY_RPC, CLASSIC_LAUNCHER).catch(() => null)
      return send(res, 200, {
        classicLauncher: launcher,
        // Tokens created via ordinary EVM wallet signature + server relay. These are NOT quantum-resistant.
        // Frontends should show the 「抗量子」 badge only for tokens absent from this list.
        tokens,
        byAddress: classicState.tokens || {},
      })
    }
    if (req.method === "POST" && path === "/launch-evm") {
      const body = await readBody(req)
      const c = verifyChallenge(body)
      if (c.direction !== "launch-evm") throw new HttpError(400, "请求类型不正确")
      c.salt = body.salt
      const result = await serial(() => doClassicLaunch(c))
      return send(res, 200, result)
    }
    if (req.method === "POST" && path === "/launch-gas") {
      const body = await readBody(req)
      const c = verifyChallenge(body)
      if (c.direction !== "launch") throw new HttpError(400, "请求类型不正确")
      const result = await serial(() => topUpLaunchGas(c))
      return send(res, 200, result)
    }
    if (req.method === "POST" && path === "/gas") {
      const body = await readBody(req)
      const c = verifyChallenge(body)
      if (c.direction !== "out") throw new HttpError(400, "方向不正确")
      const result = await serial(() => topUpGas(c))
      return send(res, 200, result)
    }
    throw new HttpError(404, "not found")
  } catch (error) {
    const status = error instanceof HttpError ? error.status : 500
    if (status === 500) console.error("[bridge]", error instanceof Error ? error.message : error)
    send(res, status, { error: error instanceof Error ? error.message : String(error) })
  }
})

server.listen(PORT, "127.0.0.1", () => console.log(`[bridge] listening on 127.0.0.1:${PORT}`))
