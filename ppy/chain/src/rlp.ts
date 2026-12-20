import { bytesToBigint, concatBytes } from "./bytes.ts"

export type RlpItem = Uint8Array | RlpItem[]

function lenPrefix(offset: number, len: number): Uint8Array {
  if (len < 56) return Uint8Array.of(offset + len)
  const lenBytes = bigintToMin(BigInt(len))
  return concatBytes(Uint8Array.of(offset + 55 + lenBytes.length), lenBytes)
}

function bigintToMin(n: bigint): Uint8Array {
  let hex = n.toString(16)
  if (hex.length % 2) hex = "0" + hex
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  return out
}

function encodeBytes(bytes: Uint8Array): Uint8Array {
  if (bytes.length === 1 && bytes[0] < 0x80) return bytes
  return concatBytes(lenPrefix(0x80, bytes.length), bytes)
}

export function rlpEncode(item: RlpItem): Uint8Array {
  if (item instanceof Uint8Array) return encodeBytes(item)
  const payload = concatBytes(...item.map(rlpEncode))
  return concatBytes(lenPrefix(0xc0, payload.length), payload)
}

function readLen(bytes: Uint8Array, cursor: { n: number }, size: number): number {
  if (size <= 0 || size > 4) throw new Error("invalid rlp length")
  let n = 0
  for (let i = 0; i < size; i++) n = n * 256 + bytes[cursor.n++]
  if (n < 56) throw new Error("non-canonical rlp length")
  return n
}

function rlpDecodeAt(bytes: Uint8Array, cursor: { n: number }): RlpItem {
  if (cursor.n >= bytes.length) throw new Error("truncated rlp")
  const prefix = bytes[cursor.n++]
  if (prefix < 0x80) return Uint8Array.of(prefix)
  if (prefix < 0xb8) {
    const len = prefix - 0x80
    if (len === 1 && bytes[cursor.n] < 0x80) throw new Error("non-canonical rlp bytes")
    const out = bytes.slice(cursor.n, cursor.n + len)
    cursor.n += len
    return out
  }
  if (prefix < 0xc0) {
    const len = readLen(bytes, cursor, prefix - 0xb7)
    const out = bytes.slice(cursor.n, cursor.n + len)
    cursor.n += len
    return out
  }
  if (prefix < 0xf8) return decodeList(bytes, cursor, prefix - 0xc0)
  return decodeList(bytes, cursor, readLen(bytes, cursor, prefix - 0xf7))
}

function decodeList(bytes: Uint8Array, cursor: { n: number }, len: number): RlpItem[] {
  const end = cursor.n + len
  if (end > bytes.length) throw new Error("truncated rlp list")
  const items: RlpItem[] = []
  while (cursor.n < end) items.push(rlpDecodeAt(bytes, cursor))
  if (cursor.n !== end) throw new Error("rlp list overrun")
  return items
}

export function rlpDecode(bytes: Uint8Array): RlpItem {
  const cursor = { n: 0 }
  const item = rlpDecodeAt(bytes, cursor)
  if (cursor.n !== bytes.length) throw new Error("trailing rlp bytes")
  return item
}

export function asBytes(item: RlpItem): Uint8Array {
  if (item instanceof Uint8Array) return item
  throw new Error("expected rlp bytes")
}

export function asList(item: RlpItem): RlpItem[] {
  if (Array.isArray(item)) return item
  throw new Error("expected rlp list")
}

export function asBigint(item: RlpItem): bigint {
  return bytesToBigint(asBytes(item))
}
