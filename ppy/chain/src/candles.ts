export type TradePoint = {
  time: number
  price: number
  volume: bigint
}

export type Candle = {
  time: number
  open: number
  high: number
  low: number
  close: number
  volume: bigint
}

/** Group trades into OHLCV buckets. Empty intervals are omitted until fillCandleGaps. */
export function aggregateCandles(trades: TradePoint[], intervalSec: number): Candle[] {
  if (!Number.isFinite(intervalSec) || intervalSec <= 0) throw new Error("interval must be positive")
  const sorted = [...trades].sort((a, b) => a.time - b.time || 0)
  const buckets = new Map<number, Candle>()
  for (const trade of sorted) {
    if (!Number.isFinite(trade.time) || !Number.isFinite(trade.price) || trade.price <= 0) continue
    const time = Math.floor(trade.time / intervalSec) * intervalSec
    const volume = trade.volume < 0n ? 0n : trade.volume
    const existing = buckets.get(time)
    if (!existing) {
      buckets.set(time, {
        time,
        open: trade.price,
        high: trade.price,
        low: trade.price,
        close: trade.price,
        volume,
      })
      continue
    }
    existing.high = Math.max(existing.high, trade.price)
    existing.low = Math.min(existing.low, trade.price)
    existing.close = trade.price
    existing.volume += volume
  }
  return [...buckets.values()]
}

/** Insert flat candles so buckets are contiguous from the first trade to the last. */
export function fillCandleGaps(candles: Candle[], intervalSec: number): Candle[] {
  if (!Number.isFinite(intervalSec) || intervalSec <= 0) throw new Error("interval must be positive")
  if (candles.length === 0) return []
  const ordered = [...candles].sort((a, b) => a.time - b.time)
  const out: Candle[] = []
  for (const candle of ordered) {
    const prev = out[out.length - 1]
    if (prev) {
      for (let time = prev.time + intervalSec; time < candle.time; time += intervalSec) {
        out.push({
          time,
          open: prev.close,
          high: prev.close,
          low: prev.close,
          close: prev.close,
          volume: 0n,
        })
      }
    }
    out.push(candle)
  }
  return out
}

const SUB = "₀₁₂₃₄₅₆₇₈₉"

function subscript(value: number): string {
  return String(value).split("").map((digit) => SUB[Number(digit)] ?? digit).join("")
}

function trimZeros(text: string): string {
  return text.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "")
}

/** Readable price. Tiny values use a subscript zero count: 0.0₇443. */
export function formatTinyPrice(price: number, digits = 3): string {
  if (!Number.isFinite(price) || price === 0) return "0"
  const sign = price < 0 ? "-" : ""
  const abs = Math.abs(price)
  if (abs >= 1000) return sign + abs.toLocaleString("en-US", { maximumFractionDigits: 2 })
  if (abs >= 1) return sign + trimZeros(abs.toFixed(4))
  if (abs >= 0.0001) return sign + trimZeros(abs.toFixed(6))
  const exp = Math.floor(Math.log10(abs))
  const zeros = -exp - 1
  const width = Math.min(4, Math.max(1, digits))
  const shown = Math.round(abs * 10 ** zeros * 10 ** width).toString().replace(/0+$/, "").slice(0, width)
  return `${sign}0.0${subscript(zeros)}${shown || "0"}`
}
