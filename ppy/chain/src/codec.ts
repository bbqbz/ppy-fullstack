import { keccak_256 } from "@noble/hashes/sha3"
import { bytesToHex, concatBytes, hexToBytes } from "./bytes.ts"
import {
  DESCRIPTOR,
  MLDSA87_PK_LEN,
  MLDSA87_SIG_LEN,
  SIGNING_PREFIX,
  TX_TYPE_MLDSA,
} from "./constants.ts"
import { asBigint, asBytes, asList, rlpEncode, rlpDecode, type RlpItem } from "./rlp.ts"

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

export type SignedMldsaTx = UnsignedTx & {
  publicKey: Uint8Array
  signature: Uint8Array
  raw: Uint8Array
  hash: string
}

function addressBytes(to: string | null): Uint8Array {
  if (!to) return new Uint8Array()
  const bytes = hexToBytes(to)
  if (bytes.length !== 20) throw new Error("address must be 20 bytes")
  return bytes
}

function hashFields(tx: UnsignedTx): RlpItem[] {
  return [
    bigintToBytes(tx.chainId),
    bigintToBytes(tx.nonce),
    bigintToBytes(tx.maxPriorityFeePerGas),
    bigintToBytes(tx.maxFeePerGas),
    bigintToBytes(tx.gasLimit),
    addressBytes(tx.to),
    bigintToBytes(tx.value),
    tx.data,
    [],
    DESCRIPTOR,
    new Uint8Array(),
  ]
}

function bigintToBytes(n: bigint): Uint8Array {
  if (n < 0n) throw new Error("negative")
  if (n === 0n) return new Uint8Array()
  let hex = n.toString(16)
  if (hex.length % 2) hex = "0" + hex
  return hexToBytes(hex)
}

/**
 * Signing hash for a dynamic-fee transaction:
 * keccak256(0x02 || rlp([chainId, nonce, tip, maxFee, gas, to, value, data, accessList, descriptor, extraParams]))
 *
 * The raw envelope is type 0xbb and is specific to this devnet.
 */
export function mldsaSigningHash(tx: UnsignedTx): Uint8Array {
  const encoded = rlpEncode(hashFields(tx))
  const prefixed = new Uint8Array(1 + encoded.length)
  prefixed[0] = SIGNING_PREFIX
  prefixed.set(encoded, 1)
  return keccak_256(prefixed)
}

export function encodeMldsaTx(tx: SignedMldsaTx | (UnsignedTx & { publicKey: Uint8Array; signature: Uint8Array })): Uint8Array {
  if (tx.publicKey.length !== MLDSA87_PK_LEN) throw new Error("public key length")
  if (tx.signature.length !== MLDSA87_SIG_LEN) throw new Error("signature length")
  const fields: RlpItem[] = [
    ...hashFields(tx),
    tx.publicKey,
    tx.signature,
  ]
  const body = rlpEncode(fields)
  const raw = new Uint8Array(1 + body.length)
  raw[0] = TX_TYPE_MLDSA
  raw.set(body, 1)
  return raw
}

export function txHash(raw: Uint8Array): string {
  return bytesToHex(keccak_256(raw))
}

export function decodeMldsaTx(raw: Uint8Array): SignedMldsaTx {
  if (raw.length === 0 || raw[0] !== TX_TYPE_MLDSA) throw new Error("not an ML-DSA transaction")
  const list = asList(rlpDecode(raw.slice(1)))
  if (list.length !== 13) throw new Error(`expected 13 tx fields, got ${list.length}`)
  const access = list[8]
  if (!Array.isArray(access) || access.length !== 0) throw new Error("access list is not supported")
  const descriptor = asBytes(list[9])
  if (descriptor.length !== 3 || descriptor[0] !== 1 || descriptor[1] !== 0 || descriptor[2] !== 0) {
    throw new Error("descriptor must be ML-DSA-87 [1,0,0]")
  }
  const extra = asBytes(list[10])
  if (extra.length !== 0) throw new Error("extraParams must be empty")
  const toBytes = asBytes(list[5])
  if (toBytes.length !== 0 && toBytes.length !== 20) throw new Error("bad to address")
  const publicKey = asBytes(list[11])
  const signature = asBytes(list[12])
  if (publicKey.length !== MLDSA87_PK_LEN) throw new Error("public key length")
  if (signature.length !== MLDSA87_SIG_LEN) throw new Error("signature length")
  const tx: SignedMldsaTx = {
    chainId: asBigint(list[0]),
    nonce: asBigint(list[1]),
    maxPriorityFeePerGas: asBigint(list[2]),
    maxFeePerGas: asBigint(list[3]),
    gasLimit: asBigint(list[4]),
    to: toBytes.length === 0 ? null : bytesToHex(toBytes),
    value: asBigint(list[6]),
    data: asBytes(list[7]),
    publicKey,
    signature,
    raw,
    hash: txHash(raw),
  }
  return tx
}

export function prefixedRaw(raw: Uint8Array): string {
  return bytesToHex(raw)
}

export function concat(...parts: Uint8Array[]): Uint8Array {
  return concatBytes(...parts)
}
