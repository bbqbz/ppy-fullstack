import { Common, Hardfork } from "@ethereumjs/common"
import { Account, Address, type Address as EthAddress } from "@ethereumjs/util"
import { VM } from "@ethereumjs/vm"
import { ethers } from "ethers"
import { keccak_256 } from "@noble/hashes/sha3"
import { utf8ToBytes } from "@noble/hashes/utils"
import { bytesToHex, hexQty, hexToBytes, pad32 } from "./bytes.ts"
import { decodeMldsaTx, mldsaSigningHash } from "./codec.ts"
import {
  BASE_FEE,
  BLOCK_GAS_LIMIT,
  DEFAULT_MAX_FEE,
  DEFAULT_TIP,
  PREFUND,
  ZERO_HASH,
} from "./constants.ts"
import {
  BSC_DEV_KEYS,
  MldsaWallet,
  addressFromPublicKey,
  parseSecpRaw,
  secpAddress,
  signSecpTx,
  verifyMldsa,
} from "./keys.ts"
import { rlpEncode, type RlpItem } from "./rlp.ts"
import { dispatchRpc } from "./rpc.ts"

export type ChainMode = "mldsa" | "secp"

export type DevAccount = {
  name: string
  address: string
  seedHex?: string
  privateKey?: string
  wallet?: MldsaWallet
}

export type StoredTx = {
  hash: string
  raw: string
  from: string
  to: string | null
  nonce: number
  value: string
  data: string
  gasLimit: string
  gasPrice: string
  maxFeePerGas: string
  maxPriorityFeePerGas: string
  type: number
  blockNumber: number
  blockHash: string
  transactionIndex: number
  status: number
  gasUsed: string
  contractAddress: string | null
  logs: StoredLog[]
  effectiveGasPrice: string
}

export type StoredLog = {
  address: string
  topics: string[]
  data: string
  blockNumber: number
  blockHash: string
  transactionHash: string
  transactionIndex: number
  logIndex: number
  removed: false
}

export type StoredBlock = {
  number: number
  hash: string
  parentHash: string
  timestamp: number
  miner: string
  gasLimit: string
  gasUsed: string
  stateRoot: string
  transactions: string[]
  baseFeePerGas: string
}

type ApplyInput = {
  from: string
  nonce: bigint
  maxPriorityFeePerGas: bigint
  maxFeePerGas: bigint
  gasLimit: bigint
  to: string | null
  value: bigint
  data: Uint8Array
  hash: string
  raw: string
  type: number
}

const TRANSFER_TOPIC = ethers.id("Transfer(address,address,uint256)")

export class Chain {
  readonly mode: ChainMode
  readonly chainId: number
  readonly name: string
  readonly symbol: string
  readonly blockMs: number
  readonly devs: DevAccount[]
  readonly coinbase: string
  vm!: VM
  readonly blocks: StoredBlock[] = []
  readonly txOrder: string[] = []
  readonly txs = new Map<string, StoredTx>()
  readonly addressTxs = new Map<string, string[]>()
  readonly logs: StoredLog[] = []
  readonly tokens = new Map<string, { name: string; symbol: string; decimals: number }>()
  readonly holders = new Map<string, Map<string, bigint>>()
  private queue: Promise<unknown> = Promise.resolve()
  private timer: ReturnType<typeof setInterval> | null = null
  private lastSeal = 0
  private logIndex = 0
  private clock: number | null = null
  private creditedClaims = new Set<string>()
  private claimMintNonce = 0n

  private constructor(opts: { mode: ChainMode; chainId: number; blockMs: number; genesisTime?: number }) {
    this.mode = opts.mode
    this.chainId = opts.chainId
    this.blockMs = opts.blockMs
    this.clock = opts.genesisTime ?? null
    if (opts.mode === "mldsa") {
      this.name = "PPY"
      this.symbol = "PPY"
      const names = ["deployer", "alice", "bob", "relayer"]
      this.devs = names.map((name) => {
        const wallet = MldsaWallet.dev(name)
        return {
          name,
          address: wallet.address,
          seedHex: bytesToHex(wallet.seed),
          wallet,
        }
      })
    } else {
      this.name = "BSC Devnet"
      this.symbol = "BNB"
      for (const [name, envName] of [["deployer", "PPY_BSC_DEV_DEPLOYER_KEY"], ["alice", "PPY_BSC_DEV_ALICE_KEY"], ["relayer", "PPY_BSC_DEV_RELAYER_KEY"]]) {
        if (!BSC_DEV_KEYS[name]) throw new Error(`BSC 开发网账户 ${name} 的私钥未设置，请设置环境变量 ${envName}`)
      }
      this.devs = Object.entries(BSC_DEV_KEYS).map(([name, privateKey]) => ({
        name,
        address: secpAddress(privateKey),
        privateKey,
      }))
    }
    this.coinbase = this.devs[0].address
  }

  static async create(opts: { mode: ChainMode; chainId: number; blockMs?: number; genesisTime?: number }): Promise<Chain> {
    const chain = new Chain({ mode: opts.mode, chainId: opts.chainId, blockMs: opts.blockMs ?? 0, genesisTime: opts.genesisTime })
    const common = Common.custom({ chainId: opts.chainId }, { hardfork: Hardfork.Shanghai })
    chain.vm = await VM.create({ common })
    for (const dev of chain.devs) {
      await chain.vm.stateManager.putAccount(chain.ea(dev.address), new Account(0n, PREFUND))
    }
    await chain.seal([])
    if (chain.blockMs > 0) {
      chain.timer = setInterval(() => {
        void chain.enqueue(async () => {
          if (Date.now() - chain.lastSeal < chain.blockMs / 2) return
          await chain.seal([])
        })
      }, chain.blockMs)
    }
    return chain
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn)
    this.queue = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  rpc(method: string, params: unknown[] = []): Promise<unknown> {
    return this.enqueue(() => dispatchRpc(this, method, params))
  }

  ea(addr: string): EthAddress {
    return Address.fromString(ethers.getAddress(this.normalize(addr)))
  }

  normalize(addr: string): string {
    let value = addr.trim()
    if (value.startsWith("Q") || value.startsWith("q")) value = "0x" + value.slice(1)
    return ethers.getAddress(value).toLowerCase()
  }

  checksum(addr: string): string {
    return ethers.getAddress(this.normalize(addr))
  }

  async balanceOf(addr: string): Promise<bigint> {
    const account = await this.vm.stateManager.getAccount(this.ea(addr))
    return account?.balance ?? 0n
  }

  async nonceOf(addr: string): Promise<bigint> {
    const account = await this.vm.stateManager.getAccount(this.ea(addr))
    return account?.nonce ?? 0n
  }

  async codeOf(addr: string): Promise<Uint8Array> {
    return this.vm.stateManager.getContractCode(this.ea(addr))
  }

  async storageOf(addr: string, slot: string): Promise<Uint8Array> {
    const key = hexToBytes(slot.startsWith("0x") ? slot : "0x" + slot)
    const padded = new Uint8Array(32)
    padded.set(key.slice(-32), 32 - Math.min(32, key.length))
    return this.vm.stateManager.getContractStorage(this.ea(addr), padded)
  }

  devByAddress(addr: string): DevAccount | undefined {
    const key = this.normalize(addr)
    return this.devs.find((dev) => dev.address.toLowerCase() === key)
  }

  /** System mint for panpan points claims. Creates a sealed explorer-visible tx. Idempotent by claimId. */
  async creditNative(opts: { to: string; amountWei: bigint | string | number; claimId: string }): Promise<{ hash: string; already: boolean; balance: string }> {
    return this.creditNativeNow(opts)
  }

  async creditNativeNow(opts: { to: string; amountWei: bigint | string | number; claimId: string }): Promise<{ hash: string; already: boolean; balance: string }> {
    const claimId = String(opts.claimId || "").trim()
    if (!/^[A-Za-z0-9._:-]{8,128}$/.test(claimId)) throw new Error("invalid claimId")
    let amount: bigint
    try {
      amount = typeof opts.amountWei === "bigint" ? opts.amountWei : BigInt(String(opts.amountWei))
    } catch {
      throw new Error("invalid amountWei")
    }
    if (amount <= 0n) throw new Error("amount must be positive")
    const to = this.checksum(opts.to)
    const hash = bytesToHex(keccak_256(utf8ToBytes(`ppy-claim/v1/${claimId}`)))
    if (this.txs.has(hash) || this.creditedClaims.has(claimId)) {
      const bal = await this.balanceOf(to)
      return { hash, already: true, balance: bal.toString() }
    }
    const CLAIM_FROM = "0x000000000000000000000000000000000000c1a1"
    const sm = this.vm.stateManager
    const acct = (await sm.getAccount(this.ea(to))) ?? new Account()
    acct.balance += amount
    await sm.putAccount(this.ea(to), acct)
    const data = utf8ToBytes(`claim:${claimId}`)
    const nonce = this.claimMintNonce
    this.claimMintNonce += 1n
    const input: ApplyInput = {
      from: CLAIM_FROM,
      nonce,
      maxPriorityFeePerGas: DEFAULT_TIP,
      maxFeePerGas: DEFAULT_MAX_FEE,
      gasLimit: 21000n,
      to,
      value: amount,
      data,
      hash,
      raw: "0x",
      type: 0x00,
    }
    const stored = await this.record(input, {
      status: 1,
      gasUsed: 21000n,
      price: DEFAULT_MAX_FEE,
      created: null,
      evmLogs: [],
    })
    this.creditedClaims.add(claimId)
    const bal = await this.balanceOf(to)
    return { hash: stored.hash, already: false, balance: bal.toString() }
  }

  async replayClaimsFromFile(path: string): Promise<{ replayed: number; skipped: number }> {
    const fs = await import("node:fs")
    if (!fs.existsSync(path)) return { replayed: 0, skipped: 0 }
    let data: any
    try {
      data = JSON.parse(fs.readFileSync(path, "utf8"))
    } catch {
      return { replayed: 0, skipped: 0 }
    }
    const byId = data?.byId && typeof data.byId === "object" ? data.byId : {}
    let replayed = 0
    let skipped = 0
    for (const [claimId, row] of Object.entries(byId) as [string, any][]) {
      if (!row || typeof row !== "object") { skipped++; continue }
      const status = String(row.status || "")
      if (status !== "credited" && status !== "pending_credit") { skipped++; continue }
      const wallet = String(row.wallet || "")
      const amount = Number(row.amount || 0)
      if (!wallet || !Number.isFinite(amount) || amount <= 0) { skipped++; continue }
      try {
        const amountWei = BigInt(Math.floor(amount)) * 10n ** 18n
        const res = await this.creditNative({ to: wallet, amountWei, claimId })
        if (res.already) skipped++
        else replayed++
      } catch {
        skipped++
      }
    }
    return { replayed, skipped }
  }

  async applyRaw(raw: string): Promise<string> {
    return this.enqueue(() => this.applyRawNow(raw))
  }

  async mine(): Promise<StoredBlock> {
    return this.enqueue(() => this.seal([]))
  }

  setClock(unix: number | null): void {
    this.clock = unix != null && Number.isFinite(unix) ? Math.floor(unix) : null
  }

  private timestampFor(parent: number): number {
    return nextTimestamp(parent, this.clock)
  }

  /** A long pause must not leave old blocks days behind a tip that jumped to wall-clock now. */
  private catchUpClock(): void {
    const parent = this.blocks[this.blocks.length - 1]
    if (!parent) return
    const now = Math.floor(Date.now() / 1000)
    const step = Math.max(1, Math.ceil(this.blockMs / 1000) || 1)
    const gap = now - parent.timestamp
    if (gap <= CLOCK_GAP_LIMIT) return
    const delta = gap - step
    let previous = ZERO_HASH
    for (const block of this.blocks) {
      block.timestamp += delta
      block.parentHash = previous
      block.hash = hashBlock(block)
      previous = block.hash
      for (const txHash of block.transactions) {
        const tx = this.txs.get(txHash)
        if (!tx) continue
        tx.blockHash = block.hash
        for (const log of tx.logs) log.blockHash = block.hash
      }
    }
  }

  async applyRawNow(raw: string): Promise<string> {
    const input = this.mode === "mldsa" ? this.parseMldsa(raw) : this.parseSecp(raw)
    if (this.txs.has(input.hash)) throw new Error("known transaction")
    const nonce = await this.nonceOf(input.from)
    if (nonce !== input.nonce) throw new Error(`nonce mismatch: have ${nonce} want ${input.nonce}`)
    const price = effectivePrice(input.maxFeePerGas, input.maxPriorityFeePerGas)
    const create = input.to === null
    const fresh = !create && input.value > 0n && (await this.isEmpty(input.to!))
    const intrinsic = intrinsicGas(input.data, create, fresh)
    if (input.gasLimit < intrinsic) throw new Error(`intrinsic gas too low: need ${intrinsic}`)
    if (input.gasLimit > BLOCK_GAS_LIMIT) throw new Error("gas limit exceeds block gas limit")
    const upfront = input.value + input.gasLimit * price
    const balance = await this.balanceOf(input.from)
    if (balance < upfront) throw new Error("insufficient funds for value + gas")

    const sm = this.vm.stateManager
    await sm.checkpoint()
    try {
      const payer = (await sm.getAccount(this.ea(input.from))) ?? new Account()
      payer.balance -= input.gasLimit * price
      await sm.putAccount(this.ea(input.from), payer)
      const result = await this.vm.evm.runCall({
        caller: this.ea(input.from),
        origin: this.ea(input.from),
        to: input.to ? this.ea(input.to) : undefined,
        value: input.value,
        data: input.data,
        gasLimit: input.gasLimit - intrinsic,
        gasPrice: price,
        block: this.blockContext(),
      })
      const exec = result.execResult
      const failed = Boolean(exec.exceptionError)
      let gasUsed = intrinsic + (exec.executionGasUsed ?? 0n)
      if (gasUsed > input.gasLimit) gasUsed = input.gasLimit
      const refund = (input.gasLimit - gasUsed) * price
      const payerAfter = await sm.getAccount(this.ea(input.from))
      if (!payerAfter) throw new Error("sender disappeared")
      payerAfter.balance += refund
      await sm.putAccount(this.ea(input.from), payerAfter)
      const miner = (await sm.getAccount(this.ea(this.coinbase))) ?? new Account()
      miner.balance += gasUsed * price
      await sm.putAccount(this.ea(this.coinbase), miner)
      await sm.commit()

      const created = !failed && result.createdAddress ? result.createdAddress.toString() : null
      const stored = await this.record(input, {
        status: failed ? 0 : 1,
        gasUsed,
        price,
        created,
        evmLogs: failed ? [] : (exec.logs ?? []),
      })
      return stored.hash
    } catch (error) {
      await sm.revert()
      throw error
    }
  }

  private parseMldsa(raw: string): ApplyInput {
    const decoded = decodeMldsaTx(hexToBytes(raw))
    if (decoded.chainId !== BigInt(this.chainId)) {
      throw new Error(`chain id: have ${decoded.chainId} want ${this.chainId}`)
    }
    const hash = mldsaSigningHash(decoded)
    if (!verifyMldsa(hash, decoded.signature, decoded.publicKey)) throw new Error("invalid ML-DSA-87 signature")
    const from = addressFromPublicKey(decoded.publicKey)
    return {
      from,
      nonce: decoded.nonce,
      maxPriorityFeePerGas: decoded.maxPriorityFeePerGas,
      maxFeePerGas: decoded.maxFeePerGas,
      gasLimit: decoded.gasLimit,
      to: decoded.to ? this.checksum(decoded.to) : null,
      value: decoded.value,
      data: decoded.data,
      hash: decoded.hash,
      raw,
      type: 0x7a,
    }
  }

  private parseSecp(raw: string): ApplyInput {
    const tx = parseSecpRaw(raw, BigInt(this.chainId))
    return {
      from: tx.from,
      nonce: tx.nonce,
      maxPriorityFeePerGas: tx.maxPriorityFeePerGas,
      maxFeePerGas: tx.maxFeePerGas,
      gasLimit: tx.gasLimit,
      to: tx.to,
      value: tx.value,
      data: tx.data,
      hash: tx.hash,
      raw,
      type: tx.type,
    }
  }

  async sendFrom(from: string, fields: Partial<UnsignedFields> & { to?: string | null; data?: string; value?: bigint }): Promise<string> {
    const dev = this.devByAddress(from)
    if (!dev) throw new Error("account is not unlocked on this devnet")
    const nonce = fields.nonce ?? (await this.nonceOf(dev.address))
    const data = hexToBytes(fields.data ?? "0x")
    const to = fields.to === undefined ? null : fields.to
    const value = fields.value ?? 0n
    const gasLimit = fields.gasLimit ?? (await this.estimate(dev.address, to, value, data))
    const txFields = {
      chainId: BigInt(this.chainId),
      nonce,
      maxPriorityFeePerGas: fields.maxPriorityFeePerGas ?? DEFAULT_TIP,
      maxFeePerGas: fields.maxFeePerGas ?? DEFAULT_MAX_FEE,
      gasLimit,
      to,
      value,
      data,
    }
    const raw = dev.wallet ? dev.wallet.signTx(txFields) : await signSecpTx(dev.privateKey!, txFields)
    return this.applyRawNow(raw)
  }

  async estimate(from: string, to: string | null, value: bigint, data: Uint8Array): Promise<bigint> {
    const sim = await this.simulate(from, to, value, data, BLOCK_GAS_LIMIT)
    if (sim.error) throw new Error(sim.error)
    const buffered = (sim.gas * 12n) / 10n + 50_000n
    return buffered > BLOCK_GAS_LIMIT ? BLOCK_GAS_LIMIT : buffered
  }

  async simulate(
    from: string,
    to: string | null,
    value: bigint,
    data: Uint8Array,
    gasLimit: bigint,
  ): Promise<{ returnData: Uint8Array; gas: bigint; error?: string }> {
    const sm = this.vm.stateManager
    await sm.checkpoint()
    try {
      const create = to === null
      const fresh = !create && value > 0n && (await this.isEmpty(to!))
      const intrinsic = intrinsicGas(data, create, fresh)
      const limit = gasLimit > intrinsic ? gasLimit - intrinsic : 0n
      const result = await this.vm.evm.runCall({
        caller: this.ea(from),
        origin: this.ea(from),
        to: to ? this.ea(to) : undefined,
        value,
        data,
        gasLimit: limit,
        gasPrice: DEFAULT_MAX_FEE,
        block: this.blockContext(),
      })
      const exec = result.execResult
      const gas = intrinsic + (exec.executionGasUsed ?? 0n)
      if (exec.exceptionError) {
        return { returnData: exec.returnValue ?? new Uint8Array(), gas, error: exec.exceptionError.error }
      }
      return { returnData: exec.returnValue ?? new Uint8Array(), gas }
    } finally {
      await sm.revert()
    }
  }

  private async isEmpty(addr: string): Promise<boolean> {
    const account = await this.vm.stateManager.getAccount(this.ea(addr))
    if (!account) return true
    if (account.nonce !== 0n || account.balance !== 0n) return false
    const code = await this.vm.stateManager.getContractCode(this.ea(addr))
    return code.length === 0
  }

  private blockContext() {
    const number = BigInt(this.blocks.length)
    const coinbase = this.ea(this.coinbase)
    return {
      header: {
        number,
        cliqueSigner: () => coinbase,
        coinbase,
        timestamp: BigInt(this.timestampFor(this.blocks.at(-1)?.timestamp ?? 0)),
        difficulty: 0n,
        prevRandao: new Uint8Array(32),
        gasLimit: BLOCK_GAS_LIMIT,
        baseFeePerGas: BASE_FEE,
        getBlobGasPrice: () => undefined,
      },
    }
  }

  private async seal(txHashes: string[]): Promise<StoredBlock> {
    const number = this.blocks.length
    if (number > 0 && this.clock == null) this.catchUpClock()
    const parentHash = number === 0 ? ZERO_HASH : this.blocks[number - 1].hash
    const timestamp = this.timestampFor(number === 0 ? 0 : this.blocks[number - 1].timestamp)
    const stateRoot = bytesToHex(await this.vm.stateManager.getStateRoot())
    const gasUsed = txHashes.reduce((sum, hash) => sum + BigInt(this.txs.get(hash)!.gasUsed), 0n)
    const hash = hashBlock({ number, parentHash, stateRoot, timestamp, transactions: txHashes })
    const block: StoredBlock = {
      number,
      hash,
      parentHash,
      timestamp,
      miner: this.checksum(this.coinbase),
      gasLimit: hexQty(BLOCK_GAS_LIMIT),
      gasUsed: hexQty(gasUsed),
      stateRoot,
      transactions: txHashes,
      baseFeePerGas: hexQty(BASE_FEE),
    }
    for (const [index, txHash] of txHashes.entries()) {
      const tx = this.txs.get(txHash)!
      tx.blockNumber = number
      tx.blockHash = hash
      tx.transactionIndex = index
      for (const log of tx.logs) {
        log.blockNumber = number
        log.blockHash = hash
      }
    }
    this.blocks.push(block)
    this.lastSeal = Date.now()
    return block
  }

  private async record(
    input: ApplyInput,
    outcome: {
      status: number
      gasUsed: bigint
      price: bigint
      created: string | null
      evmLogs: Array<[Uint8Array, Uint8Array[], Uint8Array]> | unknown[]
    },
  ): Promise<StoredTx> {
    const logs: StoredLog[] = []
    for (const item of outcome.evmLogs) {
      const [addr, topics, data] = item as [Uint8Array, Uint8Array[], Uint8Array]
      const log: StoredLog = {
        address: ethers.getAddress(bytesToHex(addr)),
        topics: topics.map((topic) => bytesToHex(topic)),
        data: data.length === 0 ? "0x" : bytesToHex(data),
        blockNumber: 0,
        blockHash: ZERO_HASH,
        transactionHash: input.hash,
        transactionIndex: 0,
        logIndex: this.logIndex++,
        removed: false,
      }
      logs.push(log)
      this.logs.push(log)
      this.noteTransfer(log)
    }
    const tx: StoredTx = {
      hash: input.hash,
      raw: input.raw,
      from: this.checksum(input.from),
      to: input.to ? this.checksum(input.to) : null,
      nonce: Number(input.nonce),
      value: hexQty(input.value),
      data: input.data.length === 0 ? "0x" : bytesToHex(input.data),
      gasLimit: hexQty(input.gasLimit),
      gasPrice: hexQty(outcome.price),
      maxFeePerGas: hexQty(input.maxFeePerGas),
      maxPriorityFeePerGas: hexQty(input.maxPriorityFeePerGas),
      type: input.type,
      blockNumber: 0,
      blockHash: ZERO_HASH,
      transactionIndex: 0,
      status: outcome.status,
      gasUsed: hexQty(outcome.gasUsed),
      contractAddress: outcome.created ? ethers.getAddress(outcome.created) : null,
      logs,
      effectiveGasPrice: hexQty(outcome.price),
    }
    this.txs.set(tx.hash, tx)
    this.txOrder.push(tx.hash)
    this.pushAddressTx(tx.from, tx.hash)
    if (tx.to) this.pushAddressTx(tx.to, tx.hash)
    if (tx.contractAddress) this.pushAddressTx(tx.contractAddress, tx.hash)
    await this.seal([tx.hash])
    if (tx.contractAddress) await this.tryIndexToken(tx.contractAddress)
    for (const log of logs) {
      if (log.topics[0]?.toLowerCase() === TRANSFER_TOPIC.toLowerCase()) await this.tryIndexToken(log.address)
    }
    return tx
  }

  private pushAddressTx(addr: string, hash: string): void {
    const key = addr.toLowerCase()
    const list = this.addressTxs.get(key) ?? []
    list.push(hash)
    this.addressTxs.set(key, list)
  }

  private noteTransfer(log: StoredLog): void {
    if (log.topics[0]?.toLowerCase() !== TRANSFER_TOPIC.toLowerCase()) return
    if (log.topics.length < 3 || log.data === "0x") return
    const from = topicAddress(log.topics[1])
    const to = topicAddress(log.topics[2])
    let amount = 0n
    try {
      amount = BigInt(log.data)
    } catch {
      return
    }
    const token = log.address.toLowerCase()
    const book = this.holders.get(token) ?? new Map<string, bigint>()
    if (from !== ZERO_ADDR) book.set(from, (book.get(from) ?? 0n) - amount)
    if (to !== ZERO_ADDR) book.set(to, (book.get(to) ?? 0n) + amount)
    this.holders.set(token, book)
  }

  private async tryIndexToken(addr: string): Promise<void> {
    const key = addr.toLowerCase()
    if (this.tokens.has(key)) return
    try {
      const name = await this.readString(addr, "0x06fdde03")
      const symbol = await this.readString(addr, "0x95d89b41")
      const decimalsRaw = await this.simulate(this.coinbase, addr, 0n, hexToBytes("0x313ce567"), 100_000n)
      if (decimalsRaw.error) return
      const decimals = Number(BigInt(bytesToHex(decimalsRaw.returnData)))
      if (!name || !symbol || Number.isNaN(decimals)) return
      this.tokens.set(key, { name, symbol, decimals })
    } catch {
      // not an ERC-20
    }
  }

  private async readString(addr: string, selector: string): Promise<string> {
    const result = await this.simulate(this.coinbase, addr, 0n, hexToBytes(selector), 200_000n)
    if (result.error) throw new Error(result.error)
    const [value] = ethers.AbiCoder.defaultAbiCoder().decode(["string"], bytesToHex(result.returnData))
    return String(value)
  }

  latestBlock(): StoredBlock {
    return this.blocks[this.blocks.length - 1]
  }
}

const ZERO_ADDR = "0x" + "00".repeat(20)

type UnsignedFields = {
  nonce: bigint
  gasLimit: bigint
  maxFeePerGas: bigint
  maxPriorityFeePerGas: bigint
}

function effectivePrice(maxFee: bigint, tip: bigint): bigint {
  if (maxFee < BASE_FEE) throw new Error("max fee below base fee")
  if (tip > maxFee) throw new Error("tip exceeds max fee")
  const withTip = BASE_FEE + tip
  return withTip > maxFee ? maxFee : withTip
}

function intrinsicGas(data: Uint8Array, create: boolean, newAccount: boolean): bigint {
  let gas = create ? 53_000n : 21_000n
  if (!create && newAccount) gas += 25_000n
  for (const byte of data) gas += byte === 0 ? 4n : 16n
  if (create) gas += 2n * BigInt(Math.ceil(data.length / 32))
  return gas
}

const CLOCK_GAP_LIMIT = 60 * 60

function hashBlock(block: { number: number; parentHash: string; stateRoot: string; timestamp: number; transactions: string[] }): string {
  const header: RlpItem[] = [
    bigintToBytes(BigInt(block.number)),
    hexToBytes(block.parentHash),
    hexToBytes(block.stateRoot),
    bigintToBytes(BigInt(block.timestamp)),
    block.transactions.map((hash) => hexToBytes(hash)),
  ]
  return bytesToHex(keccak_256(rlpEncode(header)))
}

function nextTimestamp(parent: number, clock: number | null): number {
  if (clock != null) return Math.max(clock, parent + 1)
  return Math.max(Math.floor(Date.now() / 1000), parent + 1)
}

function topicAddress(topic: string): string {
  return ethers.getAddress("0x" + topic.slice(-40)).toLowerCase()
}

function bigintToBytes(n: bigint): Uint8Array {
  if (n === 0n) return new Uint8Array()
  let hex = n.toString(16)
  if (hex.length % 2) hex = "0" + hex
  return hexToBytes(hex)
}

export { pad32, hexQty }
