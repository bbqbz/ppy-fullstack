import { ethers } from "ethers"
import { bytesToHex, hexQty, hexToBytes, pad32, parseQty } from "./bytes.ts"
import { BLOCK_GAS_LIMIT, DEFAULT_MAX_FEE, ZERO_HASH } from "./constants.ts"
import type { Chain, StoredBlock, StoredLog, StoredTx } from "./chain.ts"

const DUMMY_R = "0x" + "11".repeat(32)
const DUMMY_S = "0x" + "22".repeat(32)
const ZERO_BLOOM = "0x" + "00".repeat(256)

export async function dispatchRpc(chain: Chain, method: string, params: unknown[]): Promise<unknown> {
  switch (method) {
    case "web3_clientVersion":
      return chain.mode === "mldsa"
        ? "ppy-devnet/0.2.0/secp256k1+pq-precompiles"
        : "bsc-devnet/0.1.0/secp256k1"
    case "net_version":
      return String(chain.chainId)
    case "eth_chainId":
      return hexQty(chain.chainId)
    case "eth_blockNumber":
      return hexQty(chain.latestBlock().number)
    case "eth_syncing":
      return false
    case "eth_mining":
      return true
    case "eth_coinbase":
      return chain.checksum(chain.coinbase)
    case "eth_accounts":
      return chain.devs.map((dev) => chain.checksum(dev.address))
    case "eth_gasPrice":
    case "eth_maxPriorityFeePerGas":
      return hexQty(method === "eth_gasPrice" ? DEFAULT_MAX_FEE : DEFAULT_MAX_FEE / 2n)
    case "eth_getBalance":
      return hexQty(await chain.balanceOf(String(params[0])))
    case "eth_getTransactionCount":
      return hexQty(await chain.nonceOf(String(params[0])))
    case "eth_getCode": {
      const code = await chain.codeOf(String(params[0]))
      return code.length === 0 ? "0x" : bytesToHex(code)
    }
    case "eth_getStorageAt":
      return pad32(await chain.storageOf(String(params[0]), String(params[1] ?? "0x0")))
    case "eth_call":
      return bytesToHex((await callLike(chain, params, false)).returnData)
    case "eth_estimateGas":
      return hexQty((await callLike(chain, params, true)).gas)
    case "eth_sendRawTransaction":
      return chain.applyRawNow(String(params[0]))
    case "eth_sendTransaction":
      return sendUnlocked(chain, params[0])
    case "eth_getBlockByNumber":
      return formatBlock(chain, findBlock(chain, params[0]), Boolean(params[1]))
    case "eth_getBlockByHash":
      return formatBlock(chain, chain.blocks.find((block) => block.hash === String(params[0]).toLowerCase() || block.hash === params[0]) ?? null, Boolean(params[1]))
    case "eth_getTransactionByHash":
      return formatTx(chain.txs.get(String(params[0]).toLowerCase()) ?? chain.txs.get(String(params[0])) ?? null)
    case "eth_getTransactionReceipt":
      return formatReceipt(chain, findTx(chain, String(params[0])))
    case "eth_getLogs":
      return filterLogs(chain, params[0])
    case "ppy_chain":
      return {
        name: chain.name,
        chainId: chain.chainId,
        symbol: chain.symbol,
        mode: chain.mode,
        signature: chain.mode === "mldsa" ? "secp256k1 (txs) + ML-DSA-65/SLH-DSA-SHA2-128s precompiles" : "secp256k1",
        consensus: "single-node dev seal",
        cryptography: chain.mode === "mldsa"
          ? "X Layer-style native PQ verifiers: ML-DSA-65 @0x...0100, SLH-DSA-SHA2-128s @0x...0101; smart-account auth"
          : "secp256k1",
      }
    case "ppy_devAccounts":
      return {
        warning: "本地开发网密钥是公开的，不能用于任何有价值的网络。",
        accounts: chain.devs.map((dev) => ({
          name: dev.name,
          address: dev.address,
          seedHex: dev.seedHex ?? null,
          privateKey: dev.privateKey ?? null,
        })),
      }
    case "ppy_stats":
      return {
        name: chain.name,
        chainId: chain.chainId,
        symbol: chain.symbol,
        blockNumber: chain.latestBlock().number,
        txCount: chain.txOrder.length,
        addressCount: chain.addressTxs.size + chain.devs.length,
        gasPrice: hexQty(DEFAULT_MAX_FEE),
        baseFeePerGas: hexQty(chain.latestBlock().baseFeePerGas ? BigInt(chain.latestBlock().baseFeePerGas) : 0n),
      }
    case "ppy_getLatestBlocks":
      return chain.blocks.slice(-Number(params[0] ?? 10)).reverse().map((block) => summarizeBlock(chain, block))
    case "ppy_getLatestTransactions":
      return chain.txOrder.slice(-Number(params[0] ?? 10)).reverse().map((hash) => summarizeTx(chain, chain.txs.get(hash)!))
    case "ppy_getAddress":
      return addressView(chain, String(params[0]), Number(params[1] ?? 20))
    case "ppy_getToken":
      return tokenView(chain, String(params[0]))
    case "ppy_search":
      return search(chain, String(params[0] ?? ""))
    case "ppy_setClock":
      chain.setClock(params[0] == null || params[0] === "" ? null : Number(params[0]))
      return true
    case "ppy_deployPqAccount": {
      const relayer = chain.devs.find((dev) => dev.name === "relayer")
      if (!relayer?.privateKey) throw rpcError(-32000, "relayer unavailable")
      const spec = (params[0] ?? {}) as { factory?: string; scheme?: number; publicKey?: string; salt?: string }
      const factory = chain.checksum(String(spec.factory || ""))
      const scheme = Number(spec.scheme ?? 1)
      const publicKey = String(spec.publicKey || "")
      const salt = String(spec.salt || "")
      if (!/^0x[0-9a-fA-F]+$/.test(publicKey) || !/^0x[0-9a-fA-F]{64}$/.test(salt)) throw rpcError(-32602, "bad pq account args")
      if (scheme !== 1 && scheme !== 2) throw rpcError(-32602, "bad scheme")
      const data = new ethers.Interface([
        "function createAccount(uint8 scheme, bytes publicKey, bytes32 salt) returns (address)",
      ]).encodeFunctionData("createAccount", [scheme, publicKey, salt])
      return chain.sendFrom(relayer.address, { to: factory, data })
    }
    case "ppy_submitPqUserOp": {
      const relayer = chain.devs.find((dev) => dev.name === "relayer")
      if (!relayer?.privateKey) throw rpcError(-32000, "relayer unavailable")
      const spec = (params[0] ?? {}) as { account?: string; to?: string; value?: string; data?: string; signature?: string }
      const account = chain.checksum(String(spec.account || ""))
      const to = chain.checksum(String(spec.to || "0x0000000000000000000000000000000000000000"))
      const value = BigInt(String(spec.value ?? "0"))
      const data = String(spec.data || "0x")
      const signature = String(spec.signature || "")
      if (!/^0x[0-9a-fA-F]*$/.test(data) || !/^0x[0-9a-fA-F]+$/.test(signature)) throw rpcError(-32602, "bad userOp")
      // Only forward an account.execute call — never arbitrary relayer calldata.
      const execData = new ethers.Interface([
        "function execute(address to, uint256 value, bytes data, bytes signature)",
      ]).encodeFunctionData("execute", [to, value, data, signature])
      return chain.sendFrom(relayer.address, { to: account, data: execData })
    }
    case "ppy_creditNative": {
      const expected = process.env.PPY_CREDIT_SECRET || ""
      if (!expected || expected.length < 24) throw rpcError(-32000, "credit disabled")
      const secret = String(params[0] ?? "")
      if (secret !== expected) throw rpcError(-32003, "unauthorized")
      const spec = (params[1] ?? {}) as { to?: string; amountWei?: string | number; claimId?: string; amount?: string | number }
      const to = String(spec.to || "")
      const claimId = String(spec.claimId || "")
      let amountWei: bigint
      if (spec.amountWei != null && String(spec.amountWei) !== "") {
        amountWei = BigInt(String(spec.amountWei))
      } else if (spec.amount != null && String(spec.amount) !== "") {
        // whole PPY units
        amountWei = BigInt(String(spec.amount)) * 10n ** 18n
      } else {
        throw rpcError(-32602, "missing amount")
      }
      return chain.creditNative({ to, amountWei, claimId })
    }
    default:
      throw rpcError(-32601, `method not found: ${method}`)
  }
}

function rpcError(code: number, message: string): Error & { code: number } {
  const error = new Error(message) as Error & { code: number }
  error.code = code
  return error
}

async function callLike(chain: Chain, params: unknown[], estimate: boolean): Promise<{ returnData: Uint8Array; gas: bigint }> {
  const tx = (params[0] ?? {}) as Record<string, string>
  const from = tx.from ? chain.checksum(tx.from) : chain.coinbase
  const to = tx.to ? chain.checksum(tx.to) : null
  const value = tx.value ? parseQty(tx.value) : 0n
  const data = hexToBytes(tx.data ?? tx.input ?? "0x")
  const gas = tx.gas ? parseQty(tx.gas) : BLOCK_GAS_LIMIT
  const sim = await chain.simulate(from, to, value, data, gas)
  if (sim.error) throw new Error(sim.error)
  if (!estimate && sim.returnData.length === 0) return { returnData: new Uint8Array(), gas: sim.gas }
  return sim
}

async function sendUnlocked(chain: Chain, raw: unknown): Promise<string> {
  const tx = (raw ?? {}) as Record<string, string>
  const from = tx.from ? chain.checksum(tx.from) : chain.coinbase
  return chain.sendFrom(from, {
    to: tx.to ? chain.checksum(tx.to) : null,
    value: tx.value ? parseQty(tx.value) : 0n,
    data: tx.data ?? tx.input ?? "0x",
    gasLimit: tx.gas ? parseQty(tx.gas) : undefined,
    nonce: tx.nonce ? parseQty(tx.nonce) : undefined,
    maxFeePerGas: tx.maxFeePerGas ? parseQty(tx.maxFeePerGas) : undefined,
    maxPriorityFeePerGas: tx.maxPriorityFeePerGas ? parseQty(tx.maxPriorityFeePerGas) : undefined,
  })
}

function findBlock(chain: Chain, tag: unknown): StoredBlock | null {
  if (tag === "latest" || tag === "pending" || tag == null) return chain.latestBlock()
  if (tag === "earliest") return chain.blocks[0] ?? null
  const number = Number(parseQty(String(tag)))
  return chain.blocks[number] ?? null
}

function findTx(chain: Chain, hash: string): StoredTx | null {
  return chain.txs.get(hash) ?? chain.txs.get(hash.toLowerCase()) ?? null
}

function formatBlock(chain: Chain, block: StoredBlock | null, full: boolean): Record<string, unknown> | null {
  if (!block) return null
  return {
    number: hexQty(block.number),
    hash: block.hash,
    parentHash: block.parentHash,
    nonce: "0x0000000000000000",
    sha3Uncles: ZERO_HASH,
    logsBloom: ZERO_BLOOM,
    transactionsRoot: ZERO_HASH,
    stateRoot: block.stateRoot.length === 66 ? block.stateRoot : ZERO_HASH,
    receiptsRoot: ZERO_HASH,
    miner: block.miner,
    difficulty: "0x0",
    totalDifficulty: "0x0",
    extraData: "0x",
    size: "0x1",
    gasLimit: block.gasLimit,
    gasUsed: block.gasUsed,
    timestamp: hexQty(block.timestamp),
    transactions: full ? block.transactions.map((hash) => formatTx(chain.txs.get(hash) ?? null)) : block.transactions,
    uncles: [],
    baseFeePerGas: block.baseFeePerGas,
    mixHash: ZERO_HASH,
  }
}

function formatTx(tx: StoredTx | null): Record<string, unknown> | null {
  if (!tx) return null
  return {
    hash: tx.hash,
    nonce: hexQty(tx.nonce),
    blockHash: tx.blockHash,
    blockNumber: hexQty(tx.blockNumber),
    transactionIndex: hexQty(tx.transactionIndex),
    from: tx.from,
    to: tx.to,
    value: tx.value,
    gas: tx.gasLimit,
    gasPrice: tx.gasPrice,
    maxFeePerGas: tx.maxFeePerGas,
    maxPriorityFeePerGas: tx.maxPriorityFeePerGas,
    input: tx.data,
    type: hexQty(tx.type),
    chainId: null,
    r: DUMMY_R,
    s: DUMMY_S,
    yParity: "0x0",
    v: "0x0",
    accessList: [],
  }
}

function formatReceipt(chain: Chain, tx: StoredTx | null): Record<string, unknown> | null {
  if (!tx) return null
  return {
    transactionHash: tx.hash,
    transactionIndex: hexQty(tx.transactionIndex),
    blockHash: tx.blockHash,
    blockNumber: hexQty(tx.blockNumber),
    from: tx.from,
    to: tx.to,
    cumulativeGasUsed: tx.gasUsed,
    gasUsed: tx.gasUsed,
    contractAddress: tx.contractAddress,
    logs: tx.logs.map((log) => formatLog(chain, log)),
    logsBloom: ZERO_BLOOM,
    status: hexQty(tx.status),
    effectiveGasPrice: tx.effectiveGasPrice,
    type: hexQty(tx.type),
  }
}

function formatLog(chain: Chain, log: StoredLog): Record<string, unknown> {
  return {
    address: log.address,
    topics: log.topics,
    data: log.data,
    blockNumber: hexQty(log.blockNumber),
    transactionHash: log.transactionHash,
    transactionIndex: hexQty(log.transactionIndex),
    blockHash: log.blockHash,
    logIndex: hexQty(log.logIndex),
    timestamp: hexQty(chain.blocks[log.blockNumber]?.timestamp ?? 0),
    removed: false,
  }
}

function filterLogs(chain: Chain, filter: unknown): Record<string, unknown>[] {
  const spec = (filter ?? {}) as {
    fromBlock?: string
    toBlock?: string
    address?: string | string[]
    topics?: Array<string | string[] | null>
  }
  const from = spec.fromBlock && spec.fromBlock !== "earliest" ? Number(parseQty(spec.fromBlock === "latest" ? hexQty(chain.latestBlock().number) : spec.fromBlock)) : 0
  const to = !spec.toBlock || spec.toBlock === "latest" ? chain.latestBlock().number : Number(parseQty(spec.toBlock))
  const addresses = spec.address
    ? (Array.isArray(spec.address) ? spec.address : [spec.address]).map((addr) => chain.normalize(addr))
    : null
  return chain.logs
    .filter((log) => log.blockNumber >= from && log.blockNumber <= to)
    .filter((log) => !addresses || addresses.includes(log.address.toLowerCase()))
    .filter((log) => matchTopics(log.topics, spec.topics))
    .slice(0, 5000)
    .map((log) => formatLog(chain, log))
}

function matchTopics(topics: string[], filter?: Array<string | string[] | null>): boolean {
  if (!filter) return true
  return filter.every((item, index) => {
    if (item == null) return true
    const actual = topics[index]?.toLowerCase()
    const options = (Array.isArray(item) ? item : [item]).map((topic) => topic.toLowerCase())
    return options.includes(actual)
  })
}

function summarizeBlock(chain: Chain, block: StoredBlock) {
  return {
    number: block.number,
    hash: block.hash,
    parentHash: block.parentHash,
    timestamp: block.timestamp,
    miner: block.miner,
    txCount: block.transactions.length,
    gasUsed: block.gasUsed,
    gasLimit: block.gasLimit,
    transactions: block.transactions,
  }
}

function summarizeTx(chain: Chain, tx: StoredTx) {
  return {
    hash: tx.hash,
    blockNumber: tx.blockNumber,
    from: tx.from,
    to: tx.to,
    value: tx.value,
    status: tx.status,
    gasUsed: tx.gasUsed,
    timestamp: chain.blocks[tx.blockNumber]?.timestamp ?? 0,
    contractAddress: tx.contractAddress,
  }
}

async function addressView(chain: Chain, addr: string, limit: number) {
  const key = chain.normalize(addr)
  const hashes = chain.addressTxs.get(key) ?? []
  const tokens = []
  for (const [token, book] of chain.holders) {
    const balance = book.get(key) ?? 0n
    if (balance <= 0n) continue
    const meta = chain.tokens.get(token)
    tokens.push({
      token: ethers.getAddress(token),
      symbol: meta?.symbol ?? "",
      name: meta?.name ?? "",
      decimals: meta?.decimals ?? 18,
      balance: balance.toString(),
    })
  }
  return {
    address: chain.checksum(addr),
    balance: hexQty(await chain.balanceOf(addr)),
    nonce: Number(await chain.nonceOf(addr)),
    txCount: hashes.length,
    tokens,
    transactions: hashes.slice(-limit).reverse().map((hash) => summarizeTx(chain, chain.txs.get(hash)!)),
  }
}

async function tokenView(chain: Chain, addr: string) {
  const key = chain.normalize(addr)
  const meta = chain.tokens.get(key) ?? null
  const book = chain.holders.get(key) ?? new Map()
  const holders = [...book.entries()]
    .filter(([, balance]) => balance > 0n)
    .sort((a, b) => (a[1] > b[1] ? -1 : 1))
    .slice(0, 50)
    .map(([holder, balance]) => ({ address: ethers.getAddress(holder), balance: balance.toString() }))
  let totalSupply = "0"
  try {
    const sim = await chain.simulate(chain.coinbase, chain.checksum(addr), 0n, hexToBytes("0x18160ddd"), 100_000n)
    if (!sim.error && sim.returnData.length > 0) totalSupply = BigInt(bytesToHex(sim.returnData)).toString()
  } catch {
    totalSupply = "0"
  }
  return {
    address: chain.checksum(addr),
    name: meta?.name ?? "",
    symbol: meta?.symbol ?? "",
    decimals: meta?.decimals ?? 18,
    totalSupply,
    holders,
  }
}

function search(chain: Chain, query: string) {
  const text = query.trim()
  if (!text) return null
  if (/^\d+$/.test(text)) {
    const block = chain.blocks[Number(text)]
    return block ? { type: "block", id: block.hash, number: block.number } : null
  }
  const hex = text.startsWith("Q") || text.startsWith("q") ? "0x" + text.slice(1) : text
  if (/^0x[0-9a-fA-F]{64}$/.test(hex)) {
    const tx = findTx(chain, hex.toLowerCase()) ?? findTx(chain, hex)
    if (tx) return { type: "tx", id: tx.hash }
    const block = chain.blocks.find((item) => item.hash.toLowerCase() === hex.toLowerCase())
    if (block) return { type: "block", id: block.hash, number: block.number }
    return null
  }
  if (/^0x[0-9a-fA-F]{40}$/.test(hex)) return { type: "address", id: chain.checksum(hex) }
  return null
}
