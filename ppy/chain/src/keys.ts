import { ml_dsa65, ml_dsa87 } from "@noble/post-quantum/ml-dsa"
import { slh_dsa_sha2_128s } from "@noble/post-quantum/slh-dsa"
import { sha256 } from "@noble/hashes/sha2"
import { shake256 } from "@noble/hashes/sha3"
import { utf8ToBytes } from "@noble/hashes/utils"
import { ethers } from "ethers"
import { bytesToHex, concatBytes, hexToBytes } from "./bytes.ts"
import {
  ML_DSA65_PK_LEN,
  ML_DSA65_SEED_LEN,
  ML_DSA65_SIG_LEN,
  PQ_SCHEME_ML_DSA65,
  PQ_SCHEME_SLH_DSA,
  SLH_DSA_PK_LEN,
  SLH_DSA_SEED_LEN,
  SLH_DSA_SIG_LEN,
  DESCRIPTOR,
  MLDSA87_PK_LEN,
  MLDSA87_SIG_LEN,
  SIGNING_CONTEXT,
} from "./constants.ts"
import { encodeMldsaTx, mldsaSigningHash, prefixedRaw } from "./codec.ts"

/**
 * PPY account cryptography (X Layer model):
 * - Outer transactions: secp256k1 (type-2 EIP-1559)
 * - Post-quantum auth: ML-DSA-65 or SLH-DSA-SHA2-128s signatures verified
 *   by native precompiles inside a smart-account contract (empty FIPS context)
 */

const EMPTY_CTX = new Uint8Array()

export const BSC_DEV_KEYS: Record<string, string> = {
  deployer: "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  alice: "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
  relayer: "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
}

/** Deterministic secp keys for the PPY chain (distinct from the BSC Hardhat set). */
export const PPY_DEV_KEYS: Record<string, string> = {
  deployer: "0xa1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1",
  alice: "0xa2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2",
  bob: "0xa3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3",
  relayer: "0xa4a4a4a4a4a4a4a4a4a4a4a4a4a4a4a4a4a4a4a4a4a4a4a4a4a4a4a4a4a4a4a4",
}

export function secpAddress(privateKey: string): string {
  return ethers.getAddress(ethers.computeAddress(privateKey))
}

export type UnsignedTx = {
  chainId: bigint
  nonce: bigint
  maxPriorityFeePerGas: bigint
  maxFeePerGas: bigint
  gasLimit: bigint
  to: string | null
  value: bigint
  data: Uint8Array
}

export async function signSecpTx(privateKey: string, tx: UnsignedTx): Promise<string> {
  const wallet = new ethers.Wallet(privateKey)
  return wallet.signTransaction({
    type: 2,
    chainId: tx.chainId,
    nonce: Number(tx.nonce),
    maxFeePerGas: tx.maxFeePerGas,
    maxPriorityFeePerGas: tx.maxPriorityFeePerGas,
    gasLimit: tx.gasLimit,
    to: tx.to ?? undefined,
    value: tx.value,
    data: bytesToHex(tx.data),
  })
}

export function parseSecpRaw(raw: string, expectedChainId: bigint): UnsignedTx & { from: string; hash: string; type: number } {
  const tx = ethers.Transaction.from(raw)
  if (tx.chainId !== expectedChainId) {
    throw new Error(`chain id: have ${tx.chainId} want ${expectedChainId}`)
  }
  if (!tx.from || !tx.signature) throw new Error("unsigned secp256k1 transaction")
  const maxFee = tx.maxFeePerGas ?? tx.gasPrice ?? 0n
  const tip = tx.maxPriorityFeePerGas ?? 0n
  return {
    chainId: tx.chainId,
    nonce: BigInt(tx.nonce),
    maxPriorityFeePerGas: tip,
    maxFeePerGas: maxFee,
    gasLimit: tx.gasLimit,
    to: tx.to ? ethers.getAddress(tx.to) : null,
    value: tx.value,
    data: hexToBytes(tx.data),
    from: ethers.getAddress(tx.from),
    hash: tx.hash!,
    type: tx.type ?? 2,
  }
}

export function devSeed(name: string, bytes = 32): Uint8Array {
  return shake256(utf8ToBytes(`ppy-devnet/v2/${name}`), { dkLen: bytes })
}

export type PqScheme = typeof PQ_SCHEME_ML_DSA65 | typeof PQ_SCHEME_SLH_DSA

export class MlDsa65Wallet {
  readonly seed: Uint8Array
  readonly publicKey: Uint8Array
  readonly secretKey: Uint8Array
  readonly scheme: typeof PQ_SCHEME_ML_DSA65 = PQ_SCHEME_ML_DSA65

  private constructor(seed: Uint8Array, publicKey: Uint8Array, secretKey: Uint8Array) {
    this.seed = seed
    this.publicKey = publicKey
    this.secretKey = secretKey
  }

  static fromSeed(seed: Uint8Array): MlDsa65Wallet {
    if (seed.length !== ML_DSA65_SEED_LEN) throw new Error("ML-DSA-65 seed must be 32 bytes")
    const keys = ml_dsa65.keygen(seed)
    return new MlDsa65Wallet(seed, keys.publicKey, keys.secretKey)
  }

  static dev(name: string): MlDsa65Wallet {
    return MlDsa65Wallet.fromSeed(devSeed(name, 32))
  }

  /** Pure FIPS 204 Sign, empty context, deterministic (rnd = 0). */
  sign(message: Uint8Array): Uint8Array {
    return ml_dsa65.sign(this.secretKey, message, EMPTY_CTX, new Uint8Array(32))
  }

  verify(message: Uint8Array, signature: Uint8Array): boolean {
    if (signature.length !== ML_DSA65_SIG_LEN || this.publicKey.length !== ML_DSA65_PK_LEN) return false
    try {
      return ml_dsa65.verify(this.publicKey, message, signature, EMPTY_CTX)
    } catch {
      return false
    }
  }
}

export class SlhDsaWallet {
  readonly seed: Uint8Array
  readonly publicKey: Uint8Array
  readonly secretKey: Uint8Array
  readonly scheme: typeof PQ_SCHEME_SLH_DSA = PQ_SCHEME_SLH_DSA

  private constructor(seed: Uint8Array, publicKey: Uint8Array, secretKey: Uint8Array) {
    this.seed = seed
    this.publicKey = publicKey
    this.secretKey = secretKey
  }

  static fromSeed(seed: Uint8Array): SlhDsaWallet {
    if (seed.length !== SLH_DSA_SEED_LEN) throw new Error("SLH-DSA seed must be 48 bytes")
    const keys = slh_dsa_sha2_128s.keygen(seed)
    return new SlhDsaWallet(seed, keys.publicKey, keys.secretKey)
  }

  static dev(name: string): SlhDsaWallet {
    return SlhDsaWallet.fromSeed(devSeed(name, 48))
  }

  /** Pure FIPS 205 slh-sign, empty context. Message must be 32 bytes. */
  sign(message: Uint8Array): Uint8Array {
    if (message.length !== 32) throw new Error("SLH-DSA message must be 32 bytes")
    return slh_dsa_sha2_128s.sign(this.secretKey, message)
  }

  verify(message: Uint8Array, signature: Uint8Array): boolean {
    if (message.length !== 32 || signature.length !== SLH_DSA_SIG_LEN || this.publicKey.length !== SLH_DSA_PK_LEN) return false
    try {
      return slh_dsa_sha2_128s.verify(this.publicKey, message, signature)
    } catch {
      return false
    }
  }
}

export type PqWallet = MlDsa65Wallet | SlhDsaWallet

/** Hash used by PqAccount.execute — must match the Solidity abi.encode packing. */
export function pqUserOpHash(opts: {
  account: string
  nonce: bigint
  to: string
  value: bigint
  data: Uint8Array
  chainId: number | bigint
}): Uint8Array {
  const coder = ethers.AbiCoder.defaultAbiCoder()
  const encoded = coder.encode(
    ["address", "uint256", "address", "uint256", "bytes32", "uint256"],
    [
      opts.account,
      opts.nonce,
      opts.to,
      opts.value,
      ethers.keccak256(opts.data),
      opts.chainId,
    ],
  )
  return hexToBytes(ethers.keccak256(encoded))
}

export function signPqUserOp(wallet: PqWallet, hash: Uint8Array): Uint8Array {
  return wallet.sign(hash)
}

/** Legacy helper kept so old imports that only need a SHAKE digest still compile during migration. */
export function shakeAddress(material: Uint8Array): string {
  const digest = shake256(material, { dkLen: 20 })
  return ethers.getAddress(bytesToHex(digest))
}


/** Live-node account wallet (ML-DSA-87). Kept for the currently running chain. */
const signMl87 = ml_dsa87.sign as (
  sk: Uint8Array,
  msg: Uint8Array,
  ctx?: Uint8Array,
) => Uint8Array

const verifyMl87 = ml_dsa87.verify as (
  pk: Uint8Array,
  msg: Uint8Array,
  sig: Uint8Array,
  ctx?: Uint8Array,
) => boolean

export function addressFromPublicKey(publicKey: Uint8Array): string {
  if (publicKey.length !== MLDSA87_PK_LEN) throw new Error("public key length")
  const digest = shake256(concatBytes(DESCRIPTOR, publicKey), { dkLen: 20 })
  return ethers.getAddress(bytesToHex(digest))
}

export function verifyMldsa(message: Uint8Array, signature: Uint8Array, publicKey: Uint8Array): boolean {
  if (publicKey.length !== MLDSA87_PK_LEN || signature.length !== MLDSA87_SIG_LEN) return false
  return verifyMl87(publicKey, message, signature, SIGNING_CONTEXT)
}

export class MldsaWallet {
  readonly seed: Uint8Array
  readonly publicKey: Uint8Array
  readonly secretKey: Uint8Array
  readonly address: string

  private constructor(seed: Uint8Array, publicKey: Uint8Array, secretKey: Uint8Array) {
    this.seed = seed
    this.publicKey = publicKey
    this.secretKey = secretKey
    this.address = addressFromPublicKey(publicKey)
  }

  static fromSeed(seed: Uint8Array): MldsaWallet {
    if (seed.length !== 48) throw new Error("wallet seed must be 48 bytes")
    const keySeed = sha256(seed)
    const keys = ml_dsa87.keygen(keySeed)
    return new MldsaWallet(seed, keys.publicKey, keys.secretKey)
  }

  static dev(name: string): MldsaWallet {
    return MldsaWallet.fromSeed(shake256(utf8ToBytes(`ppy-devnet/v1/${name}`), { dkLen: 48 }))
  }

  signTx(tx: UnsignedTx): string {
    const hash = mldsaSigningHash(tx)
    const signature = signMl87(this.secretKey, hash, SIGNING_CONTEXT)
    const raw = encodeMldsaTx({ ...tx, publicKey: this.publicKey, signature })
    return prefixedRaw(raw)
  }
}

