import { useEffect, useRef, useState } from "react"
import { CandlestickSeries, ColorType, CrosshairMode, HistogramSeries, createChart, type UTCTimestamp } from "lightweight-charts"
import { aggregateCandles, fillCandleGaps, formatTinyPrice, type TradePoint } from "../../../chain/src/candles.ts"

const INTERVALS = [
  { sec: 1, zh: "1秒", en: "1s" },
  { sec: 60, zh: "1分", en: "1m" },
  { sec: 300, zh: "5分", en: "5m" },
  { sec: 900, zh: "15分", en: "15m" },
  { sec: 3600, zh: "1时", en: "1h" },
  { sec: 14400, zh: "4时", en: "4h" },
  { sec: 86400, zh: "1日", en: "1D" },
]

export function Kline(props: { trades: TradePoint[]; supply: number; zh: boolean }) {
  const { trades, supply, zh } = props
  const host = useRef<HTMLDivElement>(null)
  const [interval, setIntervalSec] = useState(900)
  const [mode, setMode] = useState<"price" | "mcap">("price")
  const [legend, setLegend] = useState("")

  useEffect(() => {
    const el = host.current
    if (!el) return
    const scale = mode === "mcap" ? Math.max(supply, 0) : 1
    const raw = aggregateCandles(trades, interval)
    const candles = fillCandleGaps(raw, interval).map((candle) => ({
      time: candle.time as UTCTimestamp,
      open: candle.open * scale,
      high: candle.high * scale,
      low: candle.low * scale,
      close: candle.close * scale,
      volume: Number(candle.volume) / 1e18,
      up: candle.close >= candle.open,
    }))
    const chart = createChart(el, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: "#111214" },
        textColor: "#c8c8c8",
        fontFamily: "\"DejaVu Sans Mono\", \"Noto Sans\", ui-monospace, monospace",
      },
      grid: { vertLines: { color: "rgba(255,255,255,0.06)" }, horzLines: { color: "rgba(255,255,255,0.06)" } },
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: { borderColor: "rgba(255,255,255,0.09)", scaleMargins: { top: 0.08, bottom: 0.22 } },
      timeScale: { borderColor: "rgba(255,255,255,0.09)", timeVisible: true, secondsVisible: interval < 60 },
      localization: { priceFormatter: (value: number) => formatTinyPrice(value, 2) },
    })
    const series = chart.addSeries(CandlestickSeries, {
      upColor: "#ffe14a",
      downColor: "#ff5d73",
      borderUpColor: "#ffe14a",
      borderDownColor: "#ff5d73",
      wickUpColor: "#ffe14a",
      wickDownColor: "#ff5d73",
      priceFormat: { type: "custom", formatter: (value: number) => formatTinyPrice(value, 2), minMove: 1e-12 },
      lastValueVisible: true,
      priceLineVisible: true,
    })
    const volume = chart.addSeries(HistogramSeries, {
      priceScaleId: "volume",
      priceFormat: { type: "volume" },
      lastValueVisible: false,
      priceLineVisible: false,
    })
    chart.priceScale("volume").applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } })
    series.setData(candles.map(({ time, open, high, low, close }) => ({ time, open, high, low, close })))
    volume.setData(candles.map((candle) => ({
      time: candle.time,
      value: candle.volume,
      color: candle.up ? "rgba(255,225,74,0.45)" : "rgba(255,93,115,0.45)",
    })))
    chart.timeScale().fitContent()
    chart.subscribeCrosshairMove((param) => {
      const bar = param.seriesData.get(series) as { open?: number; high?: number; low?: number; close?: number } | undefined
      if (!bar || bar.open == null) {
        setLegend("")
        return
      }
      setLegend(`O ${formatTinyPrice(bar.open)}  H ${formatTinyPrice(bar.high ?? bar.open)}  L ${formatTinyPrice(bar.low ?? bar.open)}  C ${formatTinyPrice(bar.close ?? bar.open)}`)
    })
    return () => chart.remove()
  }, [trades, interval, mode, supply])

  return (
    <div className="kline">
      <div className="kline-bar">
        <div className="intervals">
          {INTERVALS.map((item) => (
            <button key={item.sec} className={interval === item.sec ? "on" : ""} onClick={() => setIntervalSec(item.sec)}>{zh ? item.zh : item.en}</button>
          ))}
        </div>
        <div className="intervals">
          <button className={mode === "price" ? "on" : ""} onClick={() => setMode("price")}>{zh ? "价格" : "Price"}</button>
          <button className={mode === "mcap" ? "on" : ""} onClick={() => setMode("mcap")}>{zh ? "市值" : "Mcap"}</button>
        </div>
      </div>
      <div className="kline-legend mono">{legend || (zh ? "移动光标查看开高低收" : "Hover for OHLC")}</div>
      <div className="kline-host" ref={host} />
      <p className="caption">{zh ? "K 线来自本链成交。空档沿用上一根收盘价。单位是 PPY。" : "Candles come from on-chain trades. Empty buckets keep the previous close. Unit is PPY."}</p>
    </div>
  )
}
