import { ethers } from "ethers"
import { DEFAULT_MAX_FEE, DEFAULT_TIP } from "../chain/src/constants.ts"
import { MldsaWallet } from "../chain/src/keys.ts"

export async function sendPpy(
  rpc: string,
  wallet: MldsaWallet,
  tx: { to?: string | null; data?: string; value?: bigint },
): Promise<ethers.TransactionReceipt> {
  const provider = new ethers.JsonRpcProvider(rpc)
  const nonce = await provider.getTransactionCount(wallet.address)
  const gas = await provider.estimateGas({
    from: wallet.address,
    to: tx.to ?? undefined,
    data: tx.data ?? "0x",
    value: tx.value ?? 0n,
  })
  const raw = wallet.signTx({
    chainId: (await provider.getNetwork()).chainId,
    nonce: BigInt(nonce),
    maxPriorityFeePerGas: DEFAULT_TIP,
    maxFeePerGas: DEFAULT_MAX_FEE,
    gasLimit: gas + 100_000n,
    to: tx.to ?? null,
    value: tx.value ?? 0n,
    data: ethers.getBytes(tx.data ?? "0x"),
  })
  const hash = await provider.send("eth_sendRawTransaction", [raw])
  const receipt = await provider.waitForTransaction(hash)
  if (!receipt || receipt.status !== 1) throw new Error("PPY transaction failed")
  return receipt
}

export async function sendBsc(
  rpc: string,
  privateKey: string,
  tx: { to?: string | null; data?: string; value?: bigint },
): Promise<ethers.TransactionReceipt> {
  const provider = new ethers.JsonRpcProvider(rpc)
  const wallet = new ethers.Wallet(privateKey, provider)
  const sent = await wallet.sendTransaction({
    to: tx.to ?? undefined,
    data: tx.data ?? "0x",
    value: tx.value ?? 0n,
  })
  const receipt = await sent.wait()
  if (!receipt || receipt.status !== 1) throw new Error("BSC transaction failed")
  return receipt
}
