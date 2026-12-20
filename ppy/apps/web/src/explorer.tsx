import { ProductNav } from "./products"
import { useEffect, useState } from "react"
import { ago, t, type Lang } from "./i18n"
import "./explorer.css"
import { ether, rpc, short, type Deployment } from "./net"

type Block = { number: number; hash: string; timestamp: number; miner: string; txCount: number; gasUsed: string }
type Tx = { hash: string; blockNumber: number; from: string; to: string | null; value: string; status: number; timestamp: number }

export function Explorer(props: { lang: Lang; deployment: Deployment; route: string; go: (hash: string) => void }) {
  const { lang, deployment, route, go } = props
  const [stats, setStats] = useState<any>(null)
  const [blocks, setBlocks] = useState<Block[]>([])
  const [txs, setTxs] = useState<Tx[]>([])
  const [query, setQuery] = useState("")
  const [detail, setDetail] = useState<any>(null)
  const parts = route.replace(/^\/explorer\/?/, "").split("/").filter(Boolean)
  const page = parts[0] || "home"
  const id = decodeURIComponent(parts[1] || "")

  async function refresh() {
    const [nextStats, nextBlocks, nextTxs] = await Promise.all([
      rpc(deployment.ppyRpc, "ppy_stats"),
      rpc(deployment.ppyRpc, "ppy_getLatestBlocks", [12]),
      rpc(deployment.ppyRpc, "ppy_getLatestTransactions", [12]),
    ])
    setStats(nextStats)
    setBlocks(nextBlocks)
    setTxs(nextTxs)
  }

  useEffect(() => {
    refresh().catch(console.error)
    const timer = setInterval(() => refresh().catch(console.error), 2000)
    return () => clearInterval(timer)
  }, [deployment.ppyRpc])

  useEffect(() => {
    setDetail(null)
    if (page === "block" && id) {
      rpc(deployment.ppyRpc, "eth_getBlockByNumber", ["0x" + Number(id).toString(16), true]).then(setDetail)
    } else if (page === "tx" && id) {
      Promise.all([
        rpc(deployment.ppyRpc, "eth_getTransactionByHash", [id]),
        rpc(deployment.ppyRpc, "eth_getTransactionReceipt", [id]),
      ]).then(async ([tx, receipt]) => {
        const block = tx?.blockNumber
          ? await rpc(deployment.ppyRpc, "eth_getBlockByNumber", [tx.blockNumber, false])
          : null
        setDetail({ tx, receipt, block })
      })
    } else if (page === "address" && id) {
      rpc(deployment.ppyRpc, "ppy_getAddress", [id, 20]).then(setDetail)
    } else if (page === "token" && id) {
      rpc(deployment.ppyRpc, "ppy_getToken", [id]).then(setDetail)
    } else if (page === "blocks") {
      rpc(deployment.ppyRpc, "ppy_getLatestBlocks", [40]).then(setDetail)
    } else if (page === "txs") {
      rpc(deployment.ppyRpc, "ppy_getLatestTransactions", [40]).then(setDetail)
    }
  }, [page, id, deployment.ppyRpc])

  async function onSearch(event: React.FormEvent) {
    event.preventDefault()
    const found = await rpc(deployment.ppyRpc, "ppy_search", [query.trim()])
    if (!found) return
    if (found.type === "block") go(`/explorer/block/${found.number}`)
    if (found.type === "tx") go(`/explorer/tx/${found.id}`)
    if (found.type === "address") go(`/explorer/address/${found.id}`)
  }

  return (
    <div className="ex-root">
      <header className="ex-head">
        <div className="ex-head-inner">
          <a className="ex-logo" href="/explorer">PPY <b>Scan</b></a>
          <nav>
            <a href="/explorer" aria-current={page === "home" ? "page" : undefined}>首页</a>
            <a href="/explorer/blocks">区块</a>
            <a href="/explorer/txs">交易</a>
          </nav>
        </div>
      </header>
      <ProductNav current="explorer" variant="ex" zh={lang === "zh"} />
      <div className="ex-main">
        <div>
          <p className="eyebrow">{t(lang, "scan")}</p>
          <form className="search" onSubmit={onSearch}>
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t(lang, "search")} />
            <button className="primary" type="submit">{lang === "zh" ? "搜索" : "Search"}</button>
          </form>
        </div>
        {stats && (
          <div className="stats">
            <div className="card stat"><span className="muted">{t(lang, "height")}</span><b>{stats.blockNumber}</b></div>
            <div className="card stat"><span className="muted">{t(lang, "txs")}</span><b>{stats.txCount}</b></div>
            <div className="card stat"><span className="muted">{t(lang, "addresses")}</span><b>{stats.addressCount}</b></div>
            <div className="card stat"><span className="muted">{t(lang, "gas")}</span><b>{Number(BigInt(stats.gasPrice) / 1_000_000_000n)} Gwei</b></div>
          </div>
        )}
        {page === "home" && (
          <div className="split">
            <section className="panel">
              <h2 className="section-title"><span>{t(lang, "latestBlocks")}</span><a href="/explorer/blocks">{t(lang, "blocks")}</a></h2>
              {blocks.map((block) => (
                <a className="row" key={block.hash} href={`/explorer/block/${block.number}`}>
                  <b>#{block.number}</b>
                  <span className="muted">{block.txCount} tx · {short(block.miner, 4, 4)}</span>
                  <span className="muted">{ago(lang, block.timestamp)}</span>
                </a>
              ))}
            </section>
            <section className="panel">
              <h2 className="section-title"><span>{t(lang, "latestTxs")}</span><a href="/explorer/txs">{t(lang, "allTx")}</a></h2>
              {txs.map((tx) => (
                <div className="txrow" key={tx.hash}>
                  <a href={`/explorer/tx/${tx.hash}`}>{short(tx.hash)}</a>
                  <a href={`/explorer/address/${tx.from}`}>{short(tx.from)}</a>
                  <a href={tx.to ? `/explorer/address/${tx.to}` : "/explorer/"}>{tx.to ? short(tx.to) : (lang === "zh" ? "创建合约" : "Create")}</a>
                  <span>{ether(BigInt(tx.value))}</span>
                  <span className="muted">{ago(lang, tx.timestamp)}</span>
                </div>
              ))}
              {txs.length === 0 && <p className="muted" style={{ padding: 16 }}>{t(lang, "empty")}</p>}
            </section>
          </div>
        )}
        {page === "blocks" && Array.isArray(detail) && (
          <Panel title={t(lang, "blocks")}>
            <table>
              <thead><tr><th>#</th><th>{t(lang, "time")}</th><th>{t(lang, "txs")}</th><th>{t(lang, "miner")}</th></tr></thead>
              <tbody>
                {detail.map((block: Block) => (
                  <tr key={block.hash}><td><a href={`/explorer/block/${block.number}`}>#{block.number}</a></td><td>{ago(lang, block.timestamp)}</td><td>{block.txCount}</td><td>{short(block.miner)}</td></tr>
                ))}
              </tbody>
            </table>
          </Panel>
        )}
        {page === "txs" && Array.isArray(detail) && (
          <Panel title={t(lang, "allTx")}>
            <table>
              <thead><tr><th>{t(lang, "tx")}</th><th>{t(lang, "from")}</th><th>{t(lang, "to")}</th><th>{t(lang, "value")}</th><th>{t(lang, "status")}</th></tr></thead>
              <tbody>
                {detail.map((tx: Tx) => (
                  <tr key={tx.hash}>
                    <td><a href={`/explorer/tx/${tx.hash}`}>{short(tx.hash)}</a></td>
                    <td><a href={`/explorer/address/${tx.from}`}>{short(tx.from)}</a></td>
                    <td>{tx.to ? <a href={`/explorer/address/${tx.to}`}>{short(tx.to)}</a> : "—"}</td>
                    <td>{ether(BigInt(tx.value))} PPY</td>
                    <td><span className={tx.status === 1 ? "pill" : "pill bad"}>{tx.status === 1 ? t(lang, "success") : t(lang, "fail")}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Panel>
        )}
        {page === "block" && detail && (
          <Panel title={`${t(lang, "block")} #${Number(detail.number)}`}>
            <div className="kv">
              <span className="muted">Hash</span><span>{detail.hash}</span>
              <span className="muted">{t(lang, "time")}</span><span>{new Date(Number(detail.timestamp) * 1000).toLocaleString()}</span>
              <span className="muted">{t(lang, "miner")}</span><a href={`/explorer/address/${detail.miner}`}>{detail.miner}</a>
              <span className="muted">Gas</span><span>{Number(detail.gasUsed)} / {Number(detail.gasLimit)}</span>
            </div>
            <table>
              <tbody>
                {(detail.transactions || []).map((tx: any) => (
                  <tr key={tx.hash}><td><a href={`/explorer/tx/${tx.hash}`}>{tx.hash}</a></td><td>{ether(BigInt(tx.value))} PPY</td></tr>
                ))}
              </tbody>
            </table>
          </Panel>
        )}
        {page === "tx" && detail?.tx && (
          <Panel title={t(lang, "tx")}>
            <div className="kv">
              <span className="muted">Hash</span><span>{detail.tx.hash}</span>
              <span className="muted">{t(lang, "status")}</span><span className={Number(detail.receipt?.status) === 1 ? "pill" : "pill bad"}>{Number(detail.receipt?.status) === 1 ? t(lang, "success") : t(lang, "fail")}</span>
              <span className="muted">{t(lang, "block")}</span><a href={`/explorer/block/${Number(detail.tx.blockNumber)}`}>#{Number(detail.tx.blockNumber)}</a>
              <span className="muted">{t(lang, "time")}</span><span>{detail.block ? `${ago(lang, Number(detail.block.timestamp))} · ${new Date(Number(detail.block.timestamp) * 1000).toLocaleString()}` : "—"}</span>
              <span className="muted">{t(lang, "from")}</span><a href={`/explorer/address/${detail.tx.from}`}>{detail.tx.from}</a>
              <span className="muted">{t(lang, "to")}</span>{detail.tx.to ? <a href={`/explorer/address/${detail.tx.to}`}>{detail.tx.to}</a> : <span>{lang === "zh" ? "创建合约" : "Contract create"} {detail.receipt?.contractAddress}</span>}
              <span className="muted">{t(lang, "value")}</span><span>{ether(BigInt(detail.tx.value))} PPY</span>
              <span className="muted">Gas</span><span>{Number(detail.receipt?.gasUsed ?? 0)}</span>
            </div>
          </Panel>
        )}
        {page === "address" && detail?.address && (
          <Panel title={t(lang, "address")}>
            <div className="kv">
              <span className="muted">{t(lang, "address")}</span><span>{detail.address}</span>
              <span className="muted">{t(lang, "balance")}</span><span>{ether(BigInt(detail.balance))} PPY</span>
              <span className="muted">{t(lang, "nonce")}</span><span>{detail.nonce}</span>
            </div>
            <h2>{t(lang, "holdings")}</h2>
            {detail.tokens?.length ? detail.tokens.map((token: any) => (
              <div className="row" key={token.token}><a href={`/explorer/token/${token.token}`}>{token.symbol || short(token.token)}</a><span>{ether(BigInt(token.balance))}</span><span /></div>
            )) : <p className="muted" style={{ padding: 16 }}>{t(lang, "empty")}</p>}
            <h2>{t(lang, "history")}</h2>
            {(detail.transactions || []).map((tx: Tx) => (
              <div className="txrow" key={tx.hash}><a href={`/explorer/tx/${tx.hash}`}>{short(tx.hash)}</a><span>{short(tx.from)}</span><span>{tx.to ? short(tx.to) : "—"}</span><span>{ether(BigInt(tx.value))}</span><span /></div>
            ))}
          </Panel>
        )}
        {page === "token" && detail?.address && (
          <Panel title={`${detail.symbol || t(lang, "token")} ${detail.name || ""}`}>
            <div className="kv">
              <span className="muted">{t(lang, "address")}</span><a href={`/explorer/address/${detail.address}`}>{detail.address}</a>
              <span className="muted">Supply</span><span>{detail.totalSupply ? ether(BigInt(detail.totalSupply)) : "0"}</span>
            </div>
            <h2>{t(lang, "holders")}</h2>
            <table>
              <tbody>
                {(detail.holders || []).map((holder: any) => (
                  <tr key={holder.address}><td><a href={`/explorer/address/${holder.address}`}>{holder.address}</a></td><td>{ether(BigInt(holder.balance))}</td></tr>
                ))}
              </tbody>
            </table>
          </Panel>
        )}
      </div>
    </div>
  )
}

function Panel(props: { title: string; children: React.ReactNode }) {
  return <section className="panel" style={{ marginTop: 12 }}><h2>{props.title}</h2>{props.children}</section>
}
