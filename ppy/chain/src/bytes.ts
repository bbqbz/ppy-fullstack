export function bytesToHex(bytes: Uint8Array): string {
  let hex = ""
  for (let i = 0; i < bytes.length; i++) hex += bytes[i].toString(16).padStart(2, "0")
  return "0x" + hex
}

export function hexToBytes(hex: string): Uint8Array {
  const h = hex.startsWith("0x") || hex.startsWith("0X") ? hex.slice(2) : hex
  if (h.length % 2 !== 0) throw new Error("odd-length hex")
  const out = new Uint8Array(h.length / 2)
  for (let i = 0; i < out.length; i++) {
    const byte = Number.parseInt(h.slice(i * 2, i * 2 + 2), 16)
    if (Number.isNaN(byte)) throw new Error("invalid hex")
    out[i] = byte
  }
  return out
}

export function bigintToBytes(n: bigint): Uint8Array {
  if (n < 0n) throw new Error("negative integer")
  if (n === 0n) return new Uint8Array()
  let hex = n.toString(16)
  if (hex.length % 2) hex = "0" + hex
  return hexToBytes(hex)
}

export function bytesToBigint(bytes: Uint8Array): bigint {
  if (bytes.length === 0) return 0n
  return BigInt(bytesToHex(bytes))
}

export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const len = parts.reduce((n, p) => n + p.length, 0)
  const out = new Uint8Array(len)
  let o = 0
  for (const p of parts) {
    out.set(p, o)
    o += p.length
  }
  return out
}

export function hexQty(n: bigint | number): string {
  const v = typeof n === "number" ? BigInt(n) : n
  if (v === 0n) return "0x0"
  return "0x" + v.toString(16)
}

export function parseQty(value: string | number | bigint): bigint {
  if (typeof value === "bigint") return value
  if (typeof value === "number") return BigInt(value)
  if (value === "0x" || value === "0x0") return 0n
  return BigInt(value)
}

export function pad32(bytes: Uint8Array): string {
  const body = bytesToHex(bytes).slice(2).padStart(64, "0")
  return "0x" + body.slice(-64)
}
