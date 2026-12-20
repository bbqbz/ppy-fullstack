import assert from "node:assert/strict"
import { test } from "node:test"
import { aggregateCandles, fillCandleGaps, formatTinyPrice } from "../chain/src/candles.ts"

test("candle aggregation builds OHLC and volume from trades", () => {
  assert.deepEqual(aggregateCandles([], 60), [])
  assert.throws(() => aggregateCandles([], 0))

  const candles = aggregateCandles([
    { time: 125, price: 10, volume: 2n },
    { time: 70, price: 8, volume: 1n },
    { time: 90, price: 12, volume: 4n },
    { time: 180, price: 9, volume: 3n },
    { time: 190, price: 0, volume: 9n },
  ], 60)

  assert.equal(candles.length, 3)
  assert.deepEqual(candles[0], { time: 60, open: 8, high: 12, low: 8, close: 12, volume: 5n })
  assert.deepEqual(candles[1], { time: 120, open: 10, high: 10, low: 10, close: 10, volume: 2n })
  assert.deepEqual(candles[2], { time: 180, open: 9, high: 9, low: 9, close: 9, volume: 3n })
})

test("a single trade is a doji candle and later trades in the bucket set the close", () => {
  const [only] = aggregateCandles([{ time: 10, price: 3.5, volume: 5n }], 5)
  assert.equal(only.time, 10)
  assert.equal(only.open, 3.5)
  assert.equal(only.high, 3.5)
  assert.equal(only.low, 3.5)
  assert.equal(only.close, 3.5)

  const [bucket] = aggregateCandles([
    { time: 11, price: 4, volume: 1n },
    { time: 12, price: 2, volume: 1n },
    { time: 13, price: 3, volume: 1n },
  ], 5)
  assert.equal(bucket.open, 4)
  assert.equal(bucket.high, 4)
  assert.equal(bucket.low, 2)
  assert.equal(bucket.close, 3)
})

test("empty intervals become flat candles at the previous close", () => {
  const filled = fillCandleGaps([
    { time: 0, open: 2, high: 4, low: 2, close: 3, volume: 5n },
    { time: 180, open: 3, high: 6, low: 3, close: 5, volume: 1n },
  ], 60)
  assert.deepEqual(filled.map((candle) => candle.time), [0, 60, 120, 180])
  assert.equal(filled[1].open, 3)
  assert.equal(filled[1].high, 3)
  assert.equal(filled[1].low, 3)
  assert.equal(filled[1].close, 3)
  assert.equal(filled[1].volume, 0n)
  assert.equal(filled[2].close, 3)
  assert.equal(filled[3].close, 5)
  assert.equal(filled[3].volume, 1n)
  assert.deepEqual(fillCandleGaps([], 60), [])
})

test("tiny prices use a subscript zero count instead of scientific notation", () => {
  assert.equal(formatTinyPrice(0), "0")
  assert.equal(formatTinyPrice(Number.NaN), "0")
  assert.equal(formatTinyPrice(1.5), "1.5")
  assert.equal(formatTinyPrice(0.00443), "0.00443")
  assert.equal(formatTinyPrice(4.43e-8), "0.0₇443")
  assert.equal(formatTinyPrice(3.47e-8, 2), "0.0₇35")
  assert.equal(formatTinyPrice(-4.43e-8), "-0.0₇443")
})
