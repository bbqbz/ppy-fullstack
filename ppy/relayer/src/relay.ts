import { ethers } from "ethers"
import { artifacts } from "../../contracts/compile.ts"
import { DEFAULT_MAX_FEE, DEFAULT_TIP } from "../../chain/src/constants.ts"
import { signSecpTx } from "../../chain/src/keys.ts"
import { hexToBytes } from "../../chain/src/bytes.ts"

export type RelayConfig = {
  bscRpc: string
  ppyRpc: string
  lock: string
  bbnb: string
  bscKey: string
  ppyKey: string
  seen?: Set<string>
}

export async function relayOnce(cfg: RelayConfig): Promise<{ minted: number; released: number }> {
  const seen = cfg.seen ?? new Set<string>()
  const compiled = artifacts()
  const lock = new ethers.Interface(compiled.BnbLock.abi)
  const bbnb = new ethers.Interface(compiled.Bbnb.abi)
  const bsc = new ethers.JsonRpcProvider(cfg.bscRpc)
  const ppy = new ethers.JsonRpcProvider(cfg.ppyRpc)
  const bscWallet = new ethers.Wallet(cfg.bscKey, bsc)
  let minted = 0
  let released = 0

  const lockLogs = await bsc.getLogs({ address: cfg.lock, fromBlock: 0, toBlock: "latest" })
  for (const log of lockLogs) {
    const parsed = lock.parseLog(log)
    if (!parsed || parsed.name !== "Locked") continue
    const id = String(parsed.args.lockId)
    if (seen.has(id)) continue
    const mintedAlready = await ppy.call({ to: cfg.bbnb, data: bbnb.encodeFunctionData("minted", [id]) })
    if (BigInt(mintedAlready) === 1n) {
      seen.add(id)
      continue
    }
    const hash = await sendPpy(ppy, cfg.ppyKey, cfg.bbnb, bbnb.encodeFunctionData("mint", [
      parsed.args.ppyRecipient,
      parsed.args.amount,
      parsed.args.lockId,
    ]))
    const receipt = await ppy.waitForTransaction(hash)
    if (receipt?.status !== 1) throw new Error("bBNB mint failed")
    seen.add(id)
    minted++
  }

  const burnLogs = await ppy.getLogs({ address: cfg.bbnb, fromBlock: 0, toBlock: "latest" })
  for (const log of burnLogs) {
    const parsed = bbnb.parseLog(log)
    if (!parsed || parsed.name !== "Burned") continue
    const id = String(parsed.args.burnId)
    if (seen.has("burn:" + id)) continue
    const releasedAlready = await bsc.call({ to: cfg.lock, data: lock.encodeFunctionData("released", [id]) })
    if (BigInt(releasedAlready) === 1n) {
      seen.add("burn:" + id)
      continue
    }
    const tx = await bscWallet.sendTransaction({
      to: cfg.lock,
      data: lock.encodeFunctionData("release", [parsed.args.bscRecipient, parsed.args.amount, parsed.args.burnId]),
    })
    const receipt = await tx.wait()
    if (receipt?.status !== 1) throw new Error("BNB release failed")
    seen.add("burn:" + id)
    released++
  }
  return { minted, released }
}

async function sendPpy(provider: ethers.JsonRpcProvider, privateKey: string, to: string, data: string): Promise<string> {
  const wallet = new ethers.Wallet(privateKey)
  const nonce = await provider.getTransactionCount(wallet.address)
  const gas = await provider.estimateGas({ from: wallet.address, to, data })
  const raw = await signSecpTx(privateKey, {
    chainId: (await provider.getNetwork()).chainId,
    nonce: BigInt(nonce),
    maxPriorityFeePerGas: DEFAULT_TIP,
    maxFeePerGas: DEFAULT_MAX_FEE,
    gasLimit: gas + 50_000n,
    to,
    value: 0n,
    data: hexToBytes(data),
  })
  return provider.send("eth_sendRawTransaction", [raw])
}
