import { ethers } from "ethers"
import { MldsaWallet } from "../../../chain/src/keys.ts"

// Shared browser-only post-quantum account, keyed by the connected injected wallet.
// Same localStorage keys as the bridge, so bridge and launchpad use one account per wallet.
// Live node still verifies ML-DSA-87 account transactions.
export type PqAccount = { address: string; seed: string; created: boolean }

export const PQ_SEED_RE = /^0x[0-9a-fA-F]{96}$/

export function pqAccountKey(account: string) {
  return "ppy-pq-account:" + account.toLowerCase()
}

export function pqSavedKey(account: string) {
  return "ppy-pq-saved:" + account.toLowerCase()
}

export function pqFor(account: string): PqAccount {
  const key = pqAccountKey(account)
  let seed = ""
  try { seed = localStorage.getItem(key) || "" } catch { seed = "" }
  let created = false
  if (!PQ_SEED_RE.test(seed)) {
    seed = ethers.hexlify(ethers.randomBytes(48))
    created = true
    try { localStorage.setItem(key, seed) } catch { /* storage unavailable */ }
  }
  seed = seed.toLowerCase()
  return { address: MldsaWallet.fromSeed(ethers.getBytes(seed)).address, seed, created }
}

export function pqSaved(account: string) {
  try { return localStorage.getItem(pqSavedKey(account)) === "1" } catch { return false }
}

export function markPqSaved(account: string) {
  try { localStorage.setItem(pqSavedKey(account), "1") } catch { /* storage unavailable */ }
}

export function importPqSeed(account: string, input: string): PqAccount {
  let value = input.trim()
  if (/^[0-9a-fA-F]{96}$/.test(value)) value = "0x" + value
  if (!PQ_SEED_RE.test(value)) throw new Error("私钥格式不正确：应为 0x 开头加 96 位十六进制字符。")
  const seed = value.toLowerCase()
  const address = MldsaWallet.fromSeed(ethers.getBytes(seed)).address
  try { localStorage.setItem(pqAccountKey(account), seed) } catch { /* storage unavailable */ }
  markPqSaved(account)
  return { address, seed, created: false }
}
