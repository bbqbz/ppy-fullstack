import { useEffect, useMemo, useRef, useState } from "react"
import { ethers } from "ethers"
import type { Lang } from "./i18n"
import { Kline } from "./kline"
import { ether, factoryAbi, pairAbi, rpc, rpcBatch, sendPpy, short, tokenAbi, type Deployment } from "./net"
import { friendlyError } from "./errmsg"
import { importPqSeed, markPqSaved, pqFor, pqSaved as readPqSaved, type PqAccount } from "./pqaccount"
import { connectWithQr, disconnectRemoteWallet, hasInjectedWallet, restoreRemoteWallet, walletProvider } from "./qrconnect"
import "./launch.css"
import "./bridge.css"
import { obtainLaunchSalt } from "./vanity"
import { ProductNav } from "./products"

type Wallet = { ppyAddress: string; ppySeed: string }

// How a launchpad action is signed.
//  - dev: the left-rail development account (unchanged behaviour)
//  - pq: the browser post-quantum account belonging to the wallet connected at the top right
type Signer = { seed: string; address: string; pq: boolean }
type PqGate = {
  injected: string
  pq: PqAccount | null
  saved: boolean
  /** Returns the PQ signer, or null when the save prompt had to be shown first. */
  ensure: () => Promise<Signer | null>
  openSave: () => void
  openImport: () => void
}


const HIDDEN_TOKENS = new Set([
  "0x0c63bf6b9371914b6f1d33da35a4150f89d321c2",
  "0xa5305ac84877444ca2d0ae79091ca65f1b1d5866",
  "0xb39692ab3bfc094f3d4c5fc95f171dfb5206690f",
  "0x56ea5565b225dfd6fb82604defa21f3833956ca0",
  "0x1d98f5229c3d3b819b1367cdd1098e26c7821ddc",
  "0xcc5427268b0b6b77bec5b792c148398de5b7ff5c",
  "0x660730f3236dadfc60589ec36b1c0e295aeb5457",
  "0x31466c27d8031dd08d3b9853c8bb212d907f8d6d",
  "0xbff6b471b023d2cb43bc095c0c1f12817ca29de7",
  "0xb3794ead659075645e6388750cf2c4ac31d1aaaf",
  "0x85b74b8d3f04e09e7844b43404f4286aceff9b78",
  "0x8f7c9e61191919b68757b6f81c24df2333a1bb6a",
  "0x1e788b3c7a05b790390b395d7ab7cd5c024dd74a",
  "0x74228cf7be9ce7dcc895dc079d45d790bb244fb1",
  "0x4f710260e486036ecde7c0141a9fc11dda4def78",
  "0x6d48bc23c4971ff6c0edf85e1d265be51a31aefb",
  "0x02a49d2315d546453a185fca3ad53913bb3e2e78",
  "0x6ad5acdb7c48e4028d762ac389b1abee4759fe01",
  "0x23cbd58b05b6657690d4dbc7c0880aaa59d97777",
])

function isHiddenToken(address: string) {
  return HIDDEN_TOKENS.has(address.toLowerCase())
}

async function ppyBalance(rpcUrl: string, address: string) {
  return BigInt(await rpc(rpcUrl, "eth_getBalance", [address, "latest"]))
}

async function loadClassicTokens(): Promise<{ set: Set<string>; byAddress: Record<string, { evmWallet?: string }> }> {
  try {
    const res = await fetch("/ppy-bridge-api/classic-tokens")
    if (!res.ok) return { set: new Set(), byAddress: {} }
    const json = await res.json()
    const byAddress = (json.byAddress || {}) as Record<string, { evmWallet?: string }>
    return { set: new Set(Object.keys(byAddress).map((k) => k.toLowerCase())), byAddress }
  } catch {
    return { set: new Set(), byAddress: {} }
  }
}

async function api(path: string, body: unknown) {
  const res = await fetch("/ppy-bridge-api" + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(json.error || "请求失败 (" + res.status + ")")
  return json
}

// Ask the server for a small PPY gas subsidy for this wallet's post-quantum address.
// The wallet signs a message only; the post-quantum private key never leaves the browser.
// PPY needed up front for a transaction: (estimated gas + buffer) x max fee, plus the value sent.
// The chain charges the full gas limit x fee before execution and refunds the unused part afterwards.
const MAX_FEE_PER_GAS = 2_000_000_000n
const GAS_BUFFER = 120_000n

async function ppyNeeded(rpcUrl: string, from: string, tx: { to: string; data: string; value?: bigint }) {
  const est = BigInt(await rpc(rpcUrl, "eth_estimateGas", [{ from, to: tx.to, data: tx.data, value: ethers.toQuantity(tx.value ?? 0n) }]))
  return (tx.value ?? 0n) + (est + GAS_BUFFER) * MAX_FEE_PER_GAS
}

// Ask the server for a PPY gas subsidy for this wallet's post-quantum address when its balance
// cannot cover this particular transaction (a create with a picture can need more than 0.01 PPY).
// The wallet signs a message only; the post-quantum private key never leaves the browser.
async function ensurePqGas(deployment: Deployment, injected: string, pq: PqAccount, zh: boolean, needed: bigint) {
  const before = await ppyBalance(deployment.ppyRpc, pq.address)
  if (before >= needed) return
  const ethereum = injectedProvider()
  if (!ethereum) throw new Error(zh ? "没有检测到钱包" : "No wallet")
  const challenge = await api("/challenge", { wallet: injected, ppyRecipient: pq.address, direction: "launch" })
  let signature = ""
  try {
    signature = await ethereum.request({ method: "personal_sign", params: [ethers.hexlify(ethers.toUtf8Bytes(challenge.message)), injected] }) as string
  } catch (reason) {
    if ((reason as { code?: number }).code === 4001) throw new Error(zh ? "已取消签名，未领取 PPY 手续费" : "Signature cancelled")
    throw reason
  }
  await api("/launch-gas", { nonce: challenge.nonce, signature })
  for (let i = 0; i < 20; i++) {
    if (await ppyBalance(deployment.ppyRpc, pq.address) >= needed) return
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  const after = await ppyBalance(deployment.ppyRpc, pq.address)
  throw new Error(zh
    ? `余额不足：你的抗量子地址 ${short(pq.address)} 上的 PPY 不够支付这笔交易的手续费（当前 ${ether(after)} PPY，约需 ${ether(needed)} PPY）。`
    : "Not enough PPY for gas")
}
type Card = {
  address: string
  name: string
  symbol: string
  description: string
  image: string
  telegram: string
  twitter: string
  website: string
  createdAt: number
  realQuote: bigint
  tokenSold: bigint
  graduated: boolean
  pair: string
  progress: number
  volume: bigint
  /** true = created by a post-quantum wallet; show 「抗量子」. Ordinary EVM launches stay unmarked. */
  quantumResistant: boolean
  evmWallet?: string
}

export function Launchpad(props: { lang: Lang; deployment: Deployment; wallet: Wallet | null; token?: string; connect: () => Promise<void>; disconnect: () => void; address: string }) {
  const { lang, deployment, wallet, token, connect, disconnect, address } = props
  const zh = lang === "zh"
  const [cards, setCards] = useState<Card[]>([])
  const [tab, setTab] = useState<"new" | "hot" | "soon">(() => {
    const sort = new URLSearchParams(location.search).get("sort")
    return sort === "hot" || sort === "soon" ? sort : "new"
  })
  const [creating, setCreating] = useState(false)
  const [how, setHow] = useState(false)
  const [error, setError] = useState("")
  const injectedWallet = useInjectedPpyWallet(zh)
  const injected = injectedWallet.account
  const [pq, setPq] = useState<PqAccount | null>(null)
  const [pqSavedFlag, setPqSavedFlag] = useState(false)
  const [pqNew, setPqNew] = useState(false)
  const [saveOpen, setSaveOpen] = useState(false)
  const [saveChecked, setSaveChecked] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [importValue, setImportValue] = useState("")
  const [importError, setImportError] = useState("")
  const [importNote, setImportNote] = useState("")
  const [copied, setCopied] = useState("")

  useEffect(() => {
    if (!injected) { setPq(null); setPqSavedFlag(false); setSaveOpen(false); return }
    const next = pqFor(injected)
    setPq(next)
    setPqNew(next.created)
    setPqSavedFlag(readPqSaved(injected))
  }, [injected])

  async function ensurePq(): Promise<Signer | null> {
    if (!injected) return null
    const next = pq ?? pqFor(injected)
    if (!pq) setPq(next)
    if (!readPqSaved(injected)) {
      setSaveChecked(false)
      setSaveOpen(true)
      return null
    }
    return { seed: next.seed, address: next.address, pq: true }
  }

  const gate: PqGate = {
    injected,
    pq,
    saved: pqSavedFlag,
    ensure: ensurePq,
    openSave: () => { setSaveChecked(false); setSaveOpen(true) },
    openImport: () => { setImportOpen(true); setImportError("") },
  }

  async function copyText(text: string, which: string) {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(which)
      setTimeout(() => setCopied(""), 2000)
    } catch { setCopied("") }
  }

  function confirmSaved() {
    if (!injected || !saveChecked) return
    markPqSaved(injected)
    setPqSavedFlag(true)
    setSaveOpen(false)
  }

  function importPq() {
    if (!injected) return
    try {
      const restored = importPqSeed(injected, importValue)
      setPq(restored)
      setPqSavedFlag(true)
      setPqNew(false)
      setImportValue("")
      setImportError("")
      setImportOpen(false)
      setSaveOpen(false)
      setImportNote("已导入，恢复出的 PPY 抗量子地址地址：" + restored.address)
    } catch (reason) {
      setImportError(friendlyError(reason, zh))
    }
  }

  const [listState, setListState] = useState<"loading" | "ready" | "error">("loading")
  const [detailCard, setDetailCard] = useState<Card | null>(null)
  const [detailState, setDetailState] = useState<"loading" | "ready" | "missing">("loading")
  const loadSeq = useRef(0)

  // Read many launchpad tokens with a few batched RPC requests.
  // Phase 1 (no images) is returned quickly; images are fetched afterwards by the caller.
  async function readCards(addresses: string[], classic: { set: Set<string>; byAddress: Record<string, { evmWallet?: string }> }, volumeByToken: Map<string, bigint>, threshold: bigint, withImages: boolean): Promise<Card[]> {
    const factory = new ethers.Interface(factoryAbi)
    const tokenIface = new ethers.Interface(tokenAbi)
    if (addresses.length === 0) return []
    const fields = withImages
      ? ["name", "symbol", "description", "image", "telegram", "twitter", "website", "createdAt"]
      : ["name", "symbol", "description", "telegram", "twitter", "website", "createdAt"]
    const calls: Array<{ method: string; params?: unknown[] }> = []
    for (const address of addresses) {
      calls.push({ method: "eth_call", params: [{ to: deployment.factory, data: factory.encodeFunctionData("curves", [address]) }, "latest"] })
      for (const fn of fields) calls.push({ method: "eth_call", params: [{ to: address, data: tokenIface.encodeFunctionData(fn) }, "latest"] })
    }
    const results = await rpcBatch(deployment.ppyRpc, calls)
    const stride = fields.length + 1
    const out: Card[] = []
    addresses.forEach((address, index) => {
      const base = index * stride
      const curveRaw = results[base]
      if (!curveRaw || curveRaw === "0x") return
      const curve = factory.decodeFunctionResult("curves", curveRaw)
      const value = (fn: string) => {
        const at = fields.indexOf(fn)
        if (at < 0) return ""
        const raw = results[base + 1 + at]
        if (!raw || raw === "0x") return ""
        try { return tokenIface.decodeFunctionResult(fn, raw)[0] } catch { return "" }
      }
      const realQuote = BigInt(curve.realQuote)
      const classicMeta = classic.byAddress[address.toLowerCase()]
      out.push({
        address,
        name: String(value("name")),
        symbol: String(value("symbol")),
        description: String(value("description")),
        image: String(value("image")),
        telegram: String(value("telegram")),
        twitter: String(value("twitter")),
        website: String(value("website")),
        createdAt: Number(value("createdAt") || 0),
        realQuote,
        tokenSold: BigInt(curve.tokenSold),
        graduated: Boolean(curve.graduated),
        pair: String(curve.pair),
        progress: curve.graduated ? 100 : Number((realQuote * 10000n) / (threshold || 1n)) / 100,
        volume: volumeByToken.get(address) ?? 0n,
        quantumResistant: !classic.set.has(address.toLowerCase()),
        evmWallet: classicMeta?.evmWallet,
      })
    })
    return out
  }

  function volumesFrom(tradedLogs: Array<{ data: string; topics: string[] }>, factory: ethers.Interface) {
    const volumeByToken = new Map<string, bigint>()
    for (const log of tradedLogs || []) {
      try {
        const tokenAddress = ethers.getAddress("0x" + log.topics[1].slice(-40))
        const decoded = factory.decodeEventLog("Traded", log.data, log.topics)
        volumeByToken.set(tokenAddress, (volumeByToken.get(tokenAddress) ?? 0n) + BigInt(decoded.quoteAmount))
      } catch { /* ignore malformed log */ }
    }
    return volumeByToken
  }

  async function loadImages(addresses: string[], seq: number) {
    if (addresses.length === 0) return
    const tokenIface = new ethers.Interface(tokenAbi)
    try {
      const results = await rpcBatch(deployment.ppyRpc, addresses.map((address) => ({ method: "eth_call", params: [{ to: address, data: tokenIface.encodeFunctionData("image") }, "latest"] })))
      if (seq !== loadSeq.current) return
      const images = new Map<string, string>()
      addresses.forEach((address, i) => {
        const raw = results[i]
        if (!raw || raw === "0x") return
        try { images.set(address.toLowerCase(), String(tokenIface.decodeFunctionResult("image", raw)[0])) } catch { /* no image */ }
      })
      const merge = (card: Card) => images.has(card.address.toLowerCase()) ? { ...card, image: images.get(card.address.toLowerCase())! } : card
      setCards((prev) => prev.map(merge))
      setDetailCard((prev) => (prev ? merge(prev) : prev))
    } catch { /* images are optional; the list is already shown */ }
  }

  async function load() {
    const seq = ++loadSeq.current
    const factory = new ethers.Interface(factoryAbi)
    const tradedTopic = ethers.id("Traded(address,address,bool,uint256,uint256)")
    const [classic, head] = await Promise.all([
      loadClassicTokens(),
      rpcBatch(deployment.ppyRpc, [
        { method: "eth_call", params: [{ to: deployment.factory, data: factory.encodeFunctionData("tokenCount") }, "latest"] },
        { method: "eth_call", params: [{ to: deployment.factory, data: factory.encodeFunctionData("graduateAt") }, "latest"] },
        { method: "eth_getLogs", params: [{ address: deployment.factory, topics: [tradedTopic], fromBlock: "0x0", toBlock: "latest" }] },
      ]),
    ])
    const count = Number(BigInt(head[0] ?? "0x0"))
    const threshold = BigInt(head[1] ?? "0x0")
    const volumeByToken = volumesFrom(head[2] ?? [], factory)
    const addrResults = count > 0
      ? await rpcBatch(deployment.ppyRpc, Array.from({ length: count }, (_, i) => ({ method: "eth_call", params: [{ to: deployment.factory, data: factory.encodeFunctionData("allTokens", [i]) }, "latest"] })))
      : []
    const addresses = addrResults.filter((raw) => raw && raw !== "0x").map((raw) => ethers.getAddress("0x" + String(raw).slice(-40))).filter((address) => !isHiddenToken(address))
    const next = await readCards(addresses, classic, volumeByToken, threshold, false)
    if (seq !== loadSeq.current) return
    setCards(next.reverse())
    setListState("ready")
    void loadImages(addresses, seq)
  }

  // Detail page: read only this one token, without waiting for the whole list.
  async function loadDetail(target: string) {
    setDetailState("loading")
    if (!ethers.isAddress(target)) { setDetailCard(null); setDetailState("missing"); return }
    const address = ethers.getAddress(target)
    if (isHiddenToken(address)) { setDetailCard(null); setDetailState("missing"); return }
    const factory = new ethers.Interface(factoryAbi)
    const tradedTopic = ethers.id("Traded(address,address,bool,uint256,uint256)")
    try {
      const [classic, head] = await Promise.all([
        loadClassicTokens(),
        rpcBatch(deployment.ppyRpc, [
          { method: "eth_call", params: [{ to: deployment.factory, data: factory.encodeFunctionData("graduateAt") }, "latest"] },
          { method: "eth_getLogs", params: [{ address: deployment.factory, topics: [tradedTopic, ethers.zeroPadValue(address, 32)], fromBlock: "0x0", toBlock: "latest" }] },
        ]),
      ])
      const cards = await readCards([address], classic, volumesFrom(head[1] ?? [], factory), BigInt(head[0] ?? "0x0"), true)
      if (cards.length === 0 || cards[0].createdAt === 0 && !cards[0].name) { setDetailCard(null); setDetailState("missing"); return }
      setDetailCard(cards[0])
      setDetailState("ready")
    } catch (reason) {
      setError(zh ? "读取代币失败：" + friendlyError(reason, zh) : friendlyError(reason, zh))
      setDetailState("missing")
    }
  }

  useEffect(() => {
    load().catch((reason) => { setListState("error"); setError(zh ? "加载代币列表失败：" + friendlyError(reason, zh) : friendlyError(reason, zh)) })
  }, [deployment])

  useEffect(() => {
    if (!token) { setDetailCard(null); return }
    setDetailCard(null)
    loadDetail(token)
  }, [token, deployment])

  const shown = useMemo(() => {
    const copy = [...cards]
    if (tab === "hot") return copy.sort((a, b) => (a.volume > b.volume ? -1 : a.volume < b.volume ? 1 : 0))
    if (tab === "soon") return copy.filter((card) => !card.graduated).sort((a, b) => b.progress - a.progress)
    return copy
  }, [cards, tab])

  const current = (detailCard && detailCard.address.toLowerCase() === token?.toLowerCase() ? detailCard : null)
    ?? cards.find((card) => card.address.toLowerCase() === token?.toLowerCase())

  function pick(next: "new" | "hot" | "soon") {
    if (token) location.href = `/launch?sort=${next}`
    else setTab(next)
  }

  return (
    <div className="lp-root">
      <aside className="lp-rail" aria-label={zh ? "发射台" : "Launchpad"}>
        <a className="lp-mark" href="/launch" aria-label="盘盘羊 发射台"><img src={import.meta.env.BASE_URL + "pangu-logo.png?v=cyber5"} alt="盘盘羊" width={44} height={44} /></a>
        <button className={!token && tab === "new" ? "on" : ""} onClick={() => pick("new")} title={zh ? "最新" : "New"} aria-label={zh ? "最新" : "New"}>
          <HomeIcon />
        </button>
        <button className={!token && tab === "hot" ? "on" : ""} onClick={() => pick("hot")} title={zh ? "热门" : "Trending"} aria-label={zh ? "热门" : "Trending"}>
          <FlameIcon />
        </button>
        <button className={!token && tab === "soon" ? "on" : ""} onClick={() => pick("soon")} title={zh ? "即将毕业" : "Graduating"} aria-label={zh ? "即将毕业" : "Graduating"}>
          <FlagIcon />
        </button>
        <button className="lp-rail-wallet" onClick={() => (wallet ? disconnect() : connect().catch(() => undefined))} title={wallet ? address : (zh ? "连接钱包" : "Connect")}>
          {wallet ? address.slice(0, 4) : <WalletIcon />}
        </button>
      </aside>
      <div className="lp-topbar">
        <InjectedWalletButton wallet={injectedWallet} zh={zh} />
      </div>
      <div className="lp-main">
        <ProductNav current="launch" variant="lp" zh={zh} />
        <PqKeyCard gate={gate} zh={zh} connect={() => injectedWallet.connect()} />
        {!token && (
          <section className="lp-hero">
            <div className="lp-create-row">
              <span className="lp-chevs" aria-hidden="true">&gt;&gt;&gt;</span>
              <button className="lp-create" onClick={() => setCreating(true)}>{zh ? "創建代幣" : "Create token"}</button>
              <span className="lp-chevs" aria-hidden="true">&lt;&lt;&lt;</span>
            </div>
            <p className="lp-tagline">{zh ? "PPY 上的迷因代幣公平發射平台。" : "A fair meme launch on PPY."}</p>
            <button className="lp-how" onClick={() => setHow((open) => !open)}>{zh ? "它如何運作" : "How it works"}</button>
            {how && <p className="lp-how-body">{zh ? "创建代币后沿联合曲线用 PPY 买卖；进度到 100% 后自动毕业并把流动性注入交易池。点进详情可看 CA、K 线、成交与持有人。" : "Buy with PPY on a bonding curve. At the cap, the token graduates into a pool."}</p>}
          </section>
        )}
        {!token && (
          <>
            <div className="lp-stats">
              <div className="lp-stat"><span className="k">{zh ? "代币总数" : "Tokens"}</span><span className="v">{cards.length}</span></div>
              <div className="lp-stat"><span className="k">{zh ? "即将毕业" : "Almost graduated"}</span><span className="v">{cards.filter((c) => !c.graduated && c.progress >= 80).length}</span></div>
              <div className="lp-stat"><span className="k">{zh ? "已毕业" : "Graduated"}</span><span className="v">{cards.filter((c) => c.graduated).length}</span></div>
            </div>
            <div className="lp-filters" role="tablist">
              <button type="button" className={tab === "new" ? "on" : ""} onClick={() => pick("new")}>{zh ? "最新" : "New"}</button>
              <button type="button" className={tab === "hot" ? "on" : ""} onClick={() => pick("hot")}>{zh ? "热门" : "Trending"}</button>
              <button type="button" className={tab === "soon" ? "on" : ""} onClick={() => pick("soon")}>{zh ? "即将毕业" : "Graduating"}</button>
            </div>
            <div className="grid">
              {shown.map((card) => <TokenCard key={card.address} card={card} lang={lang} />)}
            </div>
            {shown.length === 0 && (listState === "loading"
              ? <p className="muted" data-testid="launch-loading">{zh ? "正在加载代币…" : "Loading tokens…"}</p>
              : listState === "ready" && <p className="muted">{zh ? "还没有代币" : "No tokens yet"}</p>)}
          </>
        )}
        {token && <a className="lp-back" href="/launch">{zh ? "返回" : "Back"}</a>}
        {token && current && <TokenDetail lang={lang} deployment={deployment} wallet={wallet} gate={gate} card={current} onDone={async () => { await Promise.all([load().catch(() => undefined), token ? loadDetail(token) : Promise.resolve()]) }} />}
        {token && !current && <p className="muted">{detailState === "missing" ? (zh ? "没有找到这个代币" : "Token not found") : (zh ? "正在读取代币…" : "Loading token…")}</p>}
        {error && <p className="error">{error}</p>}
        {creating && <CreateModal lang={lang} deployment={deployment} wallet={wallet} gate={gate} onClose={() => setCreating(false)} onDone={load} />}
      </div>
      {injected && pq && (saveOpen || importOpen) && (
        <div className="br-modal-mask lp-pq-mask" role="dialog" aria-modal="true">
          <div className="br-modal">
            {saveOpen && (
              <>
                <h2>{pqNew && !pqSavedFlag ? "已生成你的抗量子地址" : "你的抗量子地址私钥"}</h2>
                <p className="br-modal-warn">请立即保存下面的抗量子私钥！发币和买卖由这个抗量子地址在浏览器里签名。私钥只保存在当前浏览器里，换浏览器、换设备或清除浏览器数据后，没有这把私钥就无法使用这个抗量子地址里的资产。请复制后离线妥善保存，不要发给任何人。</p>
                <div className="br-modal-label">抗量子私钥（0x 加 96 位十六进制）</div>
                <div className="br-modal-key" data-testid="pq-key">{pq.seed}</div>
                <button type="button" className="br-pq-btn" onClick={() => copyText(pq.seed, "key")}>{copied === "key" ? "已复制私钥" : "复制私钥"}</button>
                <div className="br-modal-label">对应的 PPY 抗量子地址</div>
                <div className="br-modal-addr" data-testid="pq-addr">{pq.address}</div>
                <button type="button" className="br-pq-btn ghost" onClick={() => copyText(pq.address, "addr")}>{copied === "addr" ? "已复制地址" : "复制地址"}</button>
                {!pqSavedFlag && (
                  <label className="br-modal-check">
                    <input type="checkbox" checked={saveChecked} onChange={(event) => setSaveChecked(event.target.checked)} />
                    <span>我已复制并妥善保存抗量子私钥</span>
                  </label>
                )}
                <div className="br-modal-actions">
                  {pqSavedFlag
                    ? <button type="button" className="lp-pq-primary" onClick={() => setSaveOpen(false)}>关闭</button>
                    : <>
                        <button type="button" className="lp-pq-primary" disabled={!saveChecked} onClick={confirmSaved}>我已保存，继续</button>
                        <button type="button" className="br-pq-btn ghost" onClick={() => setSaveOpen(false)}>稍后保存</button>
                      </>}
                </div>
                <button type="button" className="br-pq-btn ghost" onClick={() => { setSaveOpen(false); setImportOpen(true) }}>导入已保存的抗量子私钥</button>
              </>
            )}
            {importOpen && !saveOpen && (
              <>
                <h2>导入已保存的抗量子私钥</h2>
                <div className="muted">粘贴之前保存的抗量子私钥（0x 加 96 位十六进制），即可恢复同一个抗量子地址。私钥只在本浏览器内处理。</div>
                <textarea className="br-import-input" value={importValue} onChange={(event) => setImportValue(event.target.value)} placeholder="0x…" spellCheck={false} autoComplete="off" rows={3} />
                {importError && <div className="br-pq-state warn">{importError}</div>}
                <div className="br-modal-actions">
                  <button type="button" className="lp-pq-primary" onClick={importPq}>导入并恢复</button>
                  <button type="button" className="br-pq-btn ghost" onClick={() => { setImportOpen(false); setImportValue(""); setImportError("") }}>取消</button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
      {importNote && !saveOpen && !importOpen && <div className="lp-pq-toast" onClick={() => setImportNote("")}>{importNote}</div>}
    </div>
  )
}

type InjectedProvider = {
  request: (args: { method: string; params?: unknown[] }) => Promise<unknown>
  on?: (event: string, handler: (...args: any[]) => void) => void
  removeListener?: (event: string, handler: (...args: any[]) => void) => void
}

const PPY_CHAIN_HEX = "0x4f0ec"
const PPY_CHAIN_PARAMS = {
  chainId: PPY_CHAIN_HEX,
  chainName: "PPY",
  nativeCurrency: { name: "PPY", symbol: "PPY", decimals: 18 },
  rpcUrls: ["https://ppy.pw/ppy-rpc"],
  blockExplorerUrls: ["https://ppy.pw/explorer"],
}

function injectedProvider(): InjectedProvider | undefined {
  // Browser extension first; otherwise a wallet connected by QR code (no extension installed).
  return walletProvider() as InjectedProvider | undefined
}

function useInjectedPpyWallet(zh: boolean) {
  const [account, setAccount] = useState("")
  const [chainId, setChainId] = useState("")
  const [note, setNote] = useState("")
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let alive = true
    let bound: InjectedProvider | undefined
    const onAccounts = (accounts: string[]) => { setAccount(accounts?.[0] || ""); setNote("") }
    const onChain = (id: string) => { setChainId(String(id).toLowerCase()); setNote("") }
    function bind(ethereum: InjectedProvider) {
      bound = ethereum
      ethereum.request({ method: "eth_accounts" }).then((accounts) => {
        const list = accounts as string[]
        if (alive && list?.[0]) setAccount(list[0])
      }).catch(() => undefined)
      ethereum.request({ method: "eth_chainId" }).then((id) => { if (alive) setChainId(String(id).toLowerCase()) }).catch(() => undefined)
      ethereum.on?.("accountsChanged", onAccounts)
      ethereum.on?.("chainChanged", onChain)
    }
    const ethereum = injectedProvider()
    if (ethereum) bind(ethereum)
    else restoreRemoteWallet().then((account) => {
      const restored = injectedProvider()
      if (alive && account && restored) bind(restored)
    }).catch(() => undefined)
    return () => {
      alive = false
      bound?.removeListener?.("accountsChanged", onAccounts)
      bound?.removeListener?.("chainChanged", onChain)
    }
  }, [])

  async function ensurePpy(ethereum: InjectedProvider) {
    try {
      await ethereum.request({ method: "wallet_switchEthereumChain", params: [{ chainId: PPY_CHAIN_HEX }] })
      setChainId(PPY_CHAIN_HEX)
      setNote("")
      return
    } catch (reason) {
      const code = (reason as { code?: number }).code
      if (code === 4001) {
        setNote(zh ? "已取消切换到 PPY 网络，请切换到 PPY 网络" : "Switch to PPY was cancelled")
        return
      }
    }
    // Wallet does not have the PPY network yet: ask to add it.
    setNote(zh ? "钱包中没有 PPY 网络，请在钱包中确认添加 PPY 网络" : "PPY network not found. Please approve adding it.")
    try {
      await ethereum.request({ method: "wallet_addEthereumChain", params: [PPY_CHAIN_PARAMS] })
      const id = String(await ethereum.request({ method: "eth_chainId" }).catch(() => "")).toLowerCase()
      if (id) setChainId(id)
      setNote(id === PPY_CHAIN_HEX || !id ? (zh ? "已添加 PPY 网络" : "PPY network added") : (zh ? "已请求添加 PPY 网络，请切换到 PPY 网络" : "Requested adding PPY"))
    } catch (reason) {
      const code = (reason as { code?: number }).code
      setNote(code === 4001
        ? (zh ? "钱包中没有 PPY 网络，已取消添加。请点击按钮重新添加 PPY 网络" : "Adding PPY was cancelled")
        : (zh ? "钱包中没有 PPY 网络，添加失败，请手动添加 PPY 网络" : "Could not add the PPY network"))
    }
  }

  async function connect() {
    let ethereum = injectedProvider()
    if (!ethereum && !hasInjectedWallet()) {
      // No extension: connect by scanning a QR code with a mobile wallet.
      setBusy(true)
      setNote("")
      try {
        await connectWithQr(zh)
        ethereum = injectedProvider()
      } catch (reason) {
        const code = (reason as { code?: number }).code
        if (code !== 4001) setNote(friendlyError(reason, zh))
        setBusy(false)
        return
      }
    }
    if (!ethereum) {
      setNote(zh ? "没有检测到钱包，请先安装 MetaMask 等浏览器钱包，并添加 PPY 网络" : "No wallet detected. Install MetaMask and add the PPY network.")
      setBusy(false)
      return
    }
    setBusy(true)
    setNote("")
    try {
      const accounts = await ethereum.request({ method: "eth_requestAccounts" }) as string[]
      const next = accounts?.[0] || ""
      if (!next) throw new Error(zh ? "钱包没有返回地址" : "Wallet returned no address")
      setAccount(next)
      await ensurePpy(ethereum)
    } catch (reason) {
      const code = (reason as { code?: number }).code
      setNote(code === 4001 ? (zh ? "已取消连接钱包" : "Connection cancelled") : friendlyError(reason, zh))
    } finally {
      setBusy(false)
    }
  }

  return { account, chainId, note, busy, connect, onPpy: chainId === PPY_CHAIN_HEX }
}

function walletNoteTitle(note: string, zh: boolean) {
  if (note.includes("没有检测到钱包") || note.includes("No wallet")) return zh ? "未检测到钱包" : "Wallet not found"
  if (note.includes("取消")) return zh ? "已取消操作" : "Cancelled"
  if (note.includes("已添加")) return zh ? "已添加 PPY 网络" : "PPY network added"
  if (note.includes("PPY 网络") || note.includes("PPY")) return zh ? "需要 PPY 网络" : "PPY network required"
  return zh ? "钱包提示" : "Wallet notice"
}

function InjectedWalletButton(props: { wallet: ReturnType<typeof useInjectedPpyWallet>; zh: boolean }) {
  const { wallet, zh } = props
  const [hiddenNote, setHiddenNote] = useState("")
  const label = wallet.account
    ? (wallet.onPpy ? short(wallet.account) : (zh ? `${short(wallet.account)} · 切到 PPY` : `${short(wallet.account)} · Switch to PPY`))
    : (zh ? "连接钱包" : "Connect wallet")
  const showNote = Boolean(wallet.note) && hiddenNote !== wallet.note
  const showNetwork = showNote && (wallet.note.includes("PPY") || wallet.note.includes("钱包"))
  return (
    <div className="lp-wallet-box">
      <button
        type="button"
        className="lp-connect"
        data-testid="launch-connect-wallet"
        data-connected={wallet.account ? "1" : "0"}
        data-chain={wallet.chainId}
        disabled={wallet.busy}
        title={wallet.account ? `${wallet.account}${wallet.onPpy ? " · PPY" : ""}` : (zh ? "连接钱包（默认 PPY 网络）" : "Connect wallet (PPY network)")}
        onClick={() => wallet.connect().catch(() => undefined)}
      >
        {wallet.busy ? "…" : label}
      </button>
      {showNote && (
        <div className="lp-wallet-note" role="status">
          <div className="lp-wallet-note-head">
            <b>{walletNoteTitle(wallet.note, zh)}</b>
            <button type="button" className="lp-wallet-note-close" onClick={() => setHiddenNote(wallet.note)} aria-label={zh ? "关闭提示" : "Dismiss"}>×</button>
          </div>
          <p>{wallet.note}</p>
          {showNetwork && (
            <dl className="lp-wallet-net">
              <div><dt>{zh ? "网络名称" : "Network"}</dt><dd>PPY</dd></div>
              <div><dt>RPC</dt><dd>https://ppy.pw/ppy-rpc</dd></div>
              <div><dt>{zh ? "链 ID" : "Chain ID"}</dt><dd>323820</dd></div>
              <div><dt>{zh ? "符号" : "Symbol"}</dt><dd>PPY</dd></div>
            </dl>
          )}
        </div>
      )}
    </div>
  )
}

function HomeIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 10.5 12 4l8 6.5V20a1 1 0 0 1-1 1h-5v-6H10v6H5a1 1 0 0 1-1-1z" fill="currentColor" /></svg>
}
function FlameIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2s1 4-1 6c-2 2-5 3-5 8a6 6 0 0 0 12 0c0-4-2-6-3-8 1 2 1 4 0 5-2-4-3-7-3-11z" fill="currentColor" /></svg>
}
function FlagIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 3h2v18H5zM8 4h11l-2.2 4L19 12H8z" fill="currentColor" /></svg>
}
function PqKeyCard(props: { gate: PqGate; zh: boolean; connect: () => Promise<void> }) {
  const { gate, zh } = props
  const [needWallet, setNeedWallet] = useState(false)
  const [pending, setPending] = useState<"" | "view" | "import">("")
  const connected = Boolean(gate.injected && gate.pq)
  useEffect(() => {
    if (!pending || !connected) return
    if (pending === "view") gate.openSave()
    else gate.openImport()
    setPending("")
    setNeedWallet(false)
  }, [pending, connected])
  function go(which: "view" | "import") {
    if (connected) {
      if (which === "view") gate.openSave()
      else gate.openImport()
      return
    }
    setPending(which)
    setNeedWallet(true)
    props.connect().catch(() => undefined)
  }
  const viewLabel = connected && !gate.saved ? (zh ? "保存抗量子私钥" : "Save PQ key") : (zh ? "查看抗量子私钥" : "View PQ key")
  return (
    <section className="lp-pq-card" data-testid="launch-pq-card" aria-label={zh ? "抗量子私钥" : "Post-quantum key"}>
      <div className="lp-pq-card-info">
        <div className="lp-pq-card-title">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2 4 5v6c0 5 3.4 9.4 8 11 4.6-1.6 8-6 8-11V5zm-1 6h2v5h-2zm0 6h2v2h-2z" fill="currentColor" /></svg>
          <b>{zh ? "抗量子地址私钥" : "Post-quantum key"}</b>
        </div>
        <p className="lp-pq-card-sub">
          {connected
            ? <>{zh ? "抗量子地址 " : "PQ smart account "}<a href={"/explorer/address/" + gate.pq!.address} target="_blank" rel="noreferrer">{short(gate.pq!.address)}</a> · {gate.saved ? (zh ? "已确认保存" : "saved") : (zh ? "尚未确认保存，请查看并保存" : "not saved yet")}</>
            : (zh ? "查看或导入你的抗量子私钥，需要先连接右上角钱包。" : "Connect the wallet at the top right to view or import your key.")}
        </p>
        {needWallet && !connected && <p className="lp-pq-card-hint" role="status">{zh ? "请先连接钱包，连接成功后会自动打开。" : "Connect your wallet first."}</p>}
      </div>
      <div className="lp-pq-card-actions">
        <button type="button" className="lp-pq-tile" data-testid="launch-pq-view" onClick={() => go("view")}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5c5 0 9 4.5 10 7-1 2.5-5 7-10 7S3 14.5 2 12c1-2.5 5-7 10-7zm0 3.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7z" fill="currentColor" /></svg>
          <span><b>{viewLabel}</b><small>{zh ? "查看并备份私钥" : "View and back up"}</small></span>
        </button>
        <button type="button" className="lp-pq-tile alt" data-testid="launch-pq-import" onClick={() => go("import")}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 3h2v8h3l-4 4-4-4h3zM5 17h14v3H5z" fill="currentColor" /></svg>
          <span><b>{zh ? "导入抗量子私钥" : "Import PQ key"}</b><small>{zh ? "恢复已保存的抗量子地址" : "Restore a saved address"}</small></span>
        </button>
      </div>
    </section>
  )
}

function WalletIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h12v2H5v10h14v2H5a2 2 0 0 1-2-2zm14 2h4v6h-4a2 2 0 0 1 0-4h1.2a.8.8 0 0 0 0-1.6H17z" fill="currentColor" /></svg>
}

function PqPanel(props: { gate: PqGate; deployment: Deployment; zh: boolean }) {
  const { gate, deployment, zh } = props
  const [bal, setBal] = useState<bigint | null>(null)
  const address = gate.pq?.address || ""
  useEffect(() => {
    if (!address) return
    let stop = false
    const pull = () => ppyBalance(deployment.ppyRpc, address).then((v) => { if (!stop) setBal(v) }).catch(() => undefined)
    pull()
    const timer = setInterval(pull, 5000)
    return () => { stop = true; clearInterval(timer) }
  }, [address, deployment])
  if (!gate.pq) return null
  return (
    <div className="lp-pq-panel" data-testid="launch-pq-panel">
      <div>{zh ? "使用右上角已连接钱包对应的 PPY 抗量子地址签名" : "Signing with your post-quantum address"}</div>
      <a href={"/explorer/address/" + address} target="_blank" rel="noreferrer" className="lp-pq-addr" data-testid="launch-pq-address">{address}</a>
      <div>{zh ? "余额 " : "Balance "}{bal === null ? "…" : ether(bal)} PPY · {gate.saved ? (zh ? "已确认保存抗量子私钥" : "key saved") : (zh ? "尚未确认保存抗量子私钥" : "key not saved")}</div>
      <div className="lp-pq-actions">
        <button type="button" onClick={gate.openSave}>{gate.saved ? (zh ? "查看抗量子私钥" : "View key") : (zh ? "保存抗量子私钥" : "Save key")}</button>
        <button type="button" onClick={gate.openImport}>{zh ? "导入已保存的抗量子私钥" : "Import key"}</button>
      </div>
    </div>
  )
}

function TokenCard(props: { card: Card; lang: Lang }) {
  const { card, lang } = props
  const zh = lang === "zh"
  const badge = card.graduated ? (zh ? "已毕业" : "Graduated") : card.progress >= 80 ? (zh ? "即将毕业" : "Soon") : card.progress < 15 ? (zh ? "新币" : "New") : ""
  const badgeClass = card.graduated ? "done" : card.progress >= 80 ? "soon" : card.progress < 15 ? "new" : ""
  const cover = card.image
    ? { backgroundImage: `url(${card.image})` }
    : { background: hue(card.symbol) }
  const [copied, setCopied] = useState(false)
  async function copyCa(event: { preventDefault: () => void; stopPropagation: () => void }) {
    event.preventDefault()
    event.stopPropagation()
    try {
      await navigator.clipboard.writeText(card.address)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch { /* ignore */ }
  }
  return (
    <a className="card token-card" href={`/launch/${card.address}`} data-quantum={card.quantumResistant ? "1" : "0"}>
      <div className="cover" style={card.image ? undefined : cover}>
        {card.image ? <img src={card.image} alt="" /> : card.symbol.slice(0, 1)}
        {card.quantumResistant && <span className="lp-pq-badge" data-testid="token-pq-badge">{zh ? "抗量子" : "PQ"}</span>}
      </div>
      <div className="token-copy">
        <b>{card.name} <span className="muted">{card.symbol}</span></b>
        <span className="muted token-desc">{card.description || (zh ? "暂无简介" : "No description")}</span>
        <div className="bar"><span style={{ width: `${Math.min(100, card.progress)}%` }} /></div>
        <div className="token-meta-row">
          {badge && <span className={`lp-chip ${badgeClass}`}>{badge}</span>}
          <span className="muted">{card.progress.toFixed(1)}% · {ether(card.realQuote)} PPY</span>
        </div>
        <div className="token-meta-row">
          <span className="token-ca" title={card.address}>
            CA {short(card.address)}
            <button type="button" onClick={copyCa}>{copied ? (zh ? "已复制" : "Copied") : (zh ? "复制" : "Copy")}</button>
          </span>
          {card.volume > 0n && <span className="muted">{zh ? "成交 " : "Vol "}{ether(card.volume)} PPY</span>}
        </div>
      </div>
    </a>
  )
}

function Avatar(props: { card: Card; large?: boolean }) {
  const cls = props.large ? "avatar-lg" : "avatar"
  if (props.card.image) return <img className={cls} src={props.card.image} alt="" />
  return <div className={cls} style={{ background: hue(props.card.symbol) }}>{props.card.symbol.slice(0, 1)}</div>
}

function hue(text: string): string {
  let n = 0
  for (const ch of text) n = (n * 33 + ch.charCodeAt(0)) % 360
  return `hsl(${n} 70% 45%)`
}

function TokenDetail(props: { lang: Lang; deployment: Deployment; wallet: Wallet | null; gate: PqGate; card: Card; onDone: () => Promise<void> }) {
  const { lang, deployment, wallet, gate, card, onDone } = props
  const zh = lang === "zh"
  const [side, setSide] = useState<"buy" | "sell">("buy")
  const [amount, setAmount] = useState("10000")
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState("")
  const [trades, setTrades] = useState<Array<{ price: number; quote: bigint; token: bigint; buy: boolean; time: number }>>([])
  const [holders, setHolders] = useState<Array<{ address: string; balance: string }>>([])
  const [supply, setSupply] = useState(0)
  const [copiedCa, setCopiedCa] = useState(false)
  const [panel, setPanel] = useState<"trades" | "holders">("trades")

  useEffect(() => {
    let stop = false
    const factory = new ethers.Interface(factoryAbi)
    const tokenIface = new ethers.Interface(tokenAbi)
    const topic = ethers.id("Traded(address,address,bool,uint256,uint256)")
    const tokenTopic = ethers.zeroPadValue(card.address, 32)
    async function pull() {
      const [holderBody, supplyRaw, logs] = await Promise.all([
        rpc(deployment.ppyRpc, "ppy_getToken", [card.address]),
        rpc(deployment.ppyRpc, "eth_call", [{ to: card.address, data: tokenIface.encodeFunctionData("totalSupply") }, "latest"]),
        rpc(deployment.ppyRpc, "eth_getLogs", [{ address: deployment.factory, topics: [topic, tokenTopic], fromBlock: "0x0", toBlock: "latest" }]) as Promise<any[]>,
      ])
      if (stop) return
      setHolders(holderBody.holders || [])
      setSupply(Number(BigInt(supplyRaw)) / 1e18)
      setTrades(logs.map((log) => {
        const decoded = factory.decodeEventLog("Traded", log.data, log.topics)
        const quote = BigInt(decoded.quoteAmount)
        const tokenAmt = BigInt(decoded.tokenAmount)
        const price = tokenAmt === 0n ? 0 : Number(quote) / Number(tokenAmt)
        return { price, quote, token: tokenAmt, buy: Boolean(decoded.isBuy), time: Number(log.timestamp ?? 0) }
      }))
    }
    pull().catch(() => undefined)
    const timer = setInterval(() => pull().catch(() => undefined), 4000)
    return () => { stop = true; clearInterval(timer) }
  }, [card.address, deployment])

  async function trade() {
    let signer: Signer | null = null
    if (gate.injected) {
      signer = await gate.ensure()
      if (!signer) return setNote(zh ? "请先保存抗量子私钥，然后再交易" : "Save the post-quantum key first")
    } else if (wallet) {
      signer = { seed: wallet.ppySeed, address: wallet.ppyAddress, pq: false }
    } else {
      return setNote(zh ? "请先连接钱包" : "Connect a wallet")
    }
    const seed = signer.seed
    setBusy(true)
    setNote("")
    try {
      if (signer.pq && side === "buy") {
        const bal = await ppyBalance(deployment.ppyRpc, signer.address)
        if (bal < ethers.parseEther(amount || "0")) throw new Error(zh ? "你的抗量子地址 " + short(signer.address) + " 的 PPY 不足（当前 " + ether(bal) + " PPY）。请先向这个地址转入 PPY 再买入。" : "Not enough PPY on your post-quantum address")
      }
      const factory = new ethers.Interface(factoryAbi)
      const target = card.graduated ? card.pair : deployment.factory
      if (signer.pq) {
        // Subsidy is based on what this trade needs (amount + fee for a buy, fee for a sell).
        const probe = side === "buy"
          ? (card.graduated ? { to: target, data: new ethers.Interface(pairAbi).encodeFunctionData("buy"), value: ethers.parseEther(amount || "0") }
            : { to: target, data: factory.encodeFunctionData("buy", [card.address]), value: ethers.parseEther(amount || "0") })
          : (card.graduated ? { to: card.address, data: new ethers.Interface(tokenAbi).encodeFunctionData("approve", [card.pair, ethers.parseEther(amount || "0")]) }
            : { to: deployment.factory, data: factory.encodeFunctionData("sell", [card.address, ethers.parseEther(amount || "0")]) })
        const needed = await ppyNeeded(deployment.ppyRpc, signer.address, probe).catch(() => ethers.parseEther("0.003"))
        await ensurePqGas(deployment, gate.injected, { address: signer.address, seed, created: false }, zh, needed)
      }
      if (side === "buy") {
        const data = card.graduated
          ? new ethers.Interface(pairAbi).encodeFunctionData("buy")
          : factory.encodeFunctionData("buy", [card.address])
        await sendPpy(deployment.ppyRpc, seed, { to: target, data, value: ethers.parseEther(amount) })
      } else {
        const units = ethers.parseEther(amount)
        if (card.graduated) {
          const approve = new ethers.Interface(tokenAbi).encodeFunctionData("approve", [card.pair, units])
          await sendPpy(deployment.ppyRpc, seed, { to: card.address, data: approve })
          const data = new ethers.Interface(pairAbi).encodeFunctionData("sell", [units])
          await sendPpy(deployment.ppyRpc, seed, { to: card.pair, data })
        } else {
          const data = factory.encodeFunctionData("sell", [card.address, units])
          await sendPpy(deployment.ppyRpc, seed, { to: deployment.factory, data })
        }
      }
      setNote(zh ? "成交" : "Filled")
      await onDone()
    } catch (reason) {
      setNote(friendlyError(reason, zh))
    } finally {
      setBusy(false)
    }
  }

  async function copyCa() {
    try {
      await navigator.clipboard.writeText(card.address)
      setCopiedCa(true)
      setTimeout(() => setCopiedCa(false), 1600)
    } catch { /* ignore */ }
  }
  const statusLabel = card.graduated ? (zh ? "已毕业" : "Graduated") : card.progress >= 80 ? (zh ? "即将毕业" : "Soon") : (zh ? "联合曲线" : "Bonding")
  const statusClass = card.graduated ? "done" : card.progress >= 80 ? "soon" : "new"
  const quick = ["10000", "50000", "100000", "500000"]

  return (
    <div className="detail">
      <section className="panel">
        <div className="lp-detail-head">
          <Avatar card={card} large />
          <div style={{ minWidth: 0, flex: 1 }}>
            <h2 className="lp-detail-title">
              <span>{card.name}</span>
              <span className="muted">({card.symbol})</span>
              {card.quantumResistant && <span className="lp-pq-badge inline" data-testid="token-pq-badge">{zh ? "抗量子" : "PQ"}</span>}
              <span className={`lp-chip ${statusClass}`}>{statusLabel}</span>
            </h2>
            <p className="lp-detail-desc">{card.description || (zh ? "暂无简介" : "No description")}</p>
            {!card.quantumResistant && card.evmWallet && (
              <p className="muted" data-testid="token-evm-initiator">{zh ? "由普通钱包发起：" : "Launched by EVM wallet: "}{short(card.evmWallet)}</p>
            )}
          </div>
        </div>

        <div className="lp-ca-bar" data-testid="token-ca">
          <span className="label">CA</span>
          <span className="addr">{card.address}</span>
          <div className="lp-ca-actions">
            <button type="button" onClick={copyCa}>{copiedCa ? (zh ? "已复制" : "Copied") : (zh ? "复制合约地址" : "Copy CA")}</button>
            <a href={`/explorer/address/${card.address}`} target="_blank" rel="noreferrer">{zh ? "浏览器" : "Explorer"}</a>
          </div>
        </div>

        {(card.telegram || card.twitter || card.website) && (
          <div className="lp-socials">
            {card.website && <a href={card.website} target="_blank" rel="noreferrer">{zh ? "网站" : "Website"}</a>}
            {card.twitter && <a href={card.twitter} target="_blank" rel="noreferrer">X</a>}
            {card.telegram && <a href={card.telegram} target="_blank" rel="noreferrer">Telegram</a>}
          </div>
        )}

        <div className="lp-metrics">
          <div className="lp-metric"><span className="k">{zh ? "毕业进度" : "Progress"}</span><span className="v">{card.progress.toFixed(2)}%</span></div>
          <div className="lp-metric"><span className="k">{zh ? "已募集" : "Raised"}</span><span className="v">{ether(card.realQuote)} PPY</span></div>
          <div className="lp-metric"><span className="k">{zh ? "成交量" : "Volume"}</span><span className="v">{ether(card.volume)} PPY</span></div>
          <div className="lp-metric"><span className="k">{zh ? "持有人" : "Holders"}</span><span className="v">{holders.length}</span></div>
        </div>

        <div className="lp-progress-block">
          <div className="row">
            <span>{card.graduated ? (zh ? "已毕业到交易池" : "Graduated to pool") : (zh ? "联合曲线募资进度" : "Bonding curve progress")}</span>
            <span>{card.progress.toFixed(2)}%</span>
          </div>
          <div className="bar"><span style={{ width: `${Math.min(100, card.progress)}%` }} /></div>
        </div>

        <Kline trades={trades.map((trade) => ({ time: trade.time, price: trade.price, volume: trade.quote }))} supply={supply} zh={zh} />

        <div className="lp-section-tabs">
          <button type="button" className={panel === "trades" ? "on" : ""} onClick={() => setPanel("trades")}>{zh ? "成交记录" : "Trades"} ({trades.length})</button>
          <button type="button" className={panel === "holders" ? "on" : ""} onClick={() => setPanel("holders")}>{zh ? "持有人" : "Holders"} ({holders.length})</button>
        </div>
        <div className="lp-section-body">
          {panel === "trades" && (
            trades.length === 0
              ? <p className="muted">{zh ? "暂无成交" : "No trades yet"}</p>
              : trades.slice().reverse().map((trade, index) => (
                <div className="spread" key={index}>
                  <span className={trade.buy ? "buy" : "sell"}>{trade.buy ? (zh ? "买入" : "Buy") : (zh ? "卖出" : "Sell")}</span>
                  <span>{ether(trade.quote)} PPY</span>
                  <span>{ether(trade.token)} {card.symbol}</span>
                </div>
              ))
          )}
          {panel === "holders" && (
            holders.length === 0
              ? <p className="muted">{zh ? "暂无持有人数据" : "No holders yet"}</p>
              : holders.map((holder) => (
                <div className="spread holders" key={holder.address}>
                  <a href={`/explorer/address/${holder.address}`}>{short(holder.address)}</a>
                  <span>{ether(BigInt(holder.balance))} {card.symbol}</span>
                </div>
              ))
          )}
        </div>
      </section>

      <aside className="card side">
        <div className="tabs">
          <button className={side === "buy" ? "on" : ""} onClick={() => setSide("buy")}>{zh ? "买入" : "Buy"}</button>
          <button className={side === "sell" ? "on" : ""} onClick={() => setSide("sell")}>{zh ? "卖出" : "Sell"}</button>
        </div>
        <label className="field">{side === "buy" ? "PPY" : card.symbol}
          <input value={amount} onChange={(event) => setAmount(event.target.value)} inputMode="decimal" />
        </label>
        <div className="lp-quick">
          {quick.map((q) => (
            <button key={q} type="button" onClick={() => setAmount(q)}>{q}</button>
          ))}
        </div>
        {gate.injected && gate.pq && <PqPanel gate={gate} deployment={deployment} zh={zh} />}
        <button className="lp-trade-btn" disabled={busy} onClick={trade}>{busy ? "…" : (zh ? "确认交易" : "Trade")}</button>
        {note && <p className={note.includes("成交") || note === "Filled" ? "muted" : "error"} style={{ marginTop: 10 }}>{note}</p>}
        <p className="muted" style={{ marginTop: 12, fontSize: 12, lineHeight: 1.45 }}>
          {card.graduated
            ? (zh ? "该币已毕业，买卖走交易池。" : "Graduated: trades go through the pool.")
            : (zh ? "沿联合曲线买卖；进度到 100% 后自动毕业到交易池。" : "Trade on the bonding curve until graduation.")}
        </p>
      </aside>
    </div>
  )
}
function CreateModal(props: { lang: Lang; deployment: Deployment; wallet: Wallet | null; gate: PqGate; onClose: () => void; onDone: () => Promise<void> }) {
  const { lang, deployment, wallet, gate, onClose, onDone } = props
  const zh = lang === "zh"
  const [form, setForm] = useState({ name: "", symbol: "", description: "", image: "", telegram: "", twitter: "", website: "" })
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [waitingSave, setWaitingSave] = useState(false)
  // pq = post-quantum browser key signs on PPY; evm = ordinary wallet signs a message, server relays create (unmarked)
  const [mode, setMode] = useState<"pq" | "evm">(gate.injected ? "pq" : "pq")
  const set = (key: keyof typeof form) => (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm({ ...form, [key]: event.target.value })

  async function onFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    if (!file) return
    const data = await resizeImage(file)
    setForm((current) => ({ ...current, image: data }))
  }

  // After the user confirms saving the PQ key, continue the pending PQ launch automatically.
  useEffect(() => {
    if (waitingSave && mode === "pq" && gate.injected && gate.saved) {
      setWaitingSave(false)
      launch().catch(() => undefined)
    }
  }, [waitingSave, gate.saved, gate.injected, mode])

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    await launch()
  }

  async function launchEvm() {
    if (!gate.injected) throw new Error(zh ? "请先连接普通钱包" : "Connect a wallet")
    const ethereum = injectedProvider()
    if (!ethereum) throw new Error(zh ? "没有检测到钱包" : "No wallet")
    setError(zh ? "请在钱包中确认签名（不会转移资产，服务器将代为创建代币）…" : "Sign in your wallet…")
    const challenge = await api("/challenge", {
      wallet: gate.injected,
      direction: "launch-evm",
      name: form.name,
      symbol: form.symbol,
      description: form.description,
      image: form.image,
      telegram: form.telegram,
      twitter: form.twitter,
      website: form.website,
    })
    let signature = ""
    try {
      signature = await ethereum.request({ method: "personal_sign", params: [ethers.hexlify(ethers.toUtf8Bytes(challenge.message)), gate.injected] }) as string
    } catch (reason) {
      if ((reason as { code?: number }).code === 4001) throw new Error(zh ? "已取消签名，未创建代币" : "Signature cancelled")
      throw reason
    }
    setError(zh ? "正在由浏览器计算尾号 7777 的合约地址…" : "Computing vanity address in your browser…")
    const vanity = await obtainLaunchSalt(deployment)
    setError(zh ? "正在由服务器在 PPY 上创建代币…" : "Creating token on PPY…")
    const result = await api("/launch-evm", { nonce: challenge.nonce, signature, salt: vanity.salt })
    await onDone()
    onClose()
    if (result.token) location.href = `/launch/${result.token}`
  }

  async function launchPq() {
    let signer: Signer | null = null
    if (gate.injected) {
      signer = await gate.ensure()
      if (!signer) {
        setWaitingSave(true)
        setError(zh ? "请先保存抗量子私钥，确认保存后会继续发射" : "Save the post-quantum key first")
        return
      }
    } else if (wallet) {
      signer = { seed: wallet.ppySeed, address: wallet.ppyAddress, pq: false }
    } else {
      setError(zh ? "请先连接钱包" : "Connect a wallet")
      return
    }
    setError(zh ? "正在由浏览器计算尾号 7777 的合约地址…" : "Computing vanity address in your browser…")
    const vanity = await obtainLaunchSalt(deployment)
    const data = new ethers.Interface(factoryAbi).encodeFunctionData("createToken", [
      form.name, form.symbol, form.description, form.image, form.telegram, form.twitter, form.website, vanity.salt,
    ])
    if (signer.pq) {
      setError(zh ? "正在准备 PPY 手续费，如钱包弹出签名请确认（签名不会转移资产）…" : "Preparing gas…")
      const needed = await ppyNeeded(deployment.ppyRpc, signer.address, { to: deployment.factory, data })
      await ensurePqGas(deployment, gate.injected, { address: signer.address, seed: signer.seed, created: false }, zh, needed)
      setError("")
    }
    const receipt = await sendPpy(deployment.ppyRpc, signer.seed, { to: deployment.factory, data })
    const topic = ethers.id("Created(address,address,string,string)")
    const log = receipt.logs.find((item) => item.topics[0] === topic)
    await onDone()
    onClose()
    if (log) location.href = `/launch/${ethers.getAddress("0x" + log.topics[1].slice(-40))}`
  }

  async function launch() {
    setBusy(true)
    setError("")
    try {
      if (mode === "evm") await launchEvm()
      else await launchPq()
    } catch (reason) {
      setError(friendlyError(reason, zh))
    } finally {
      setBusy(false)
    }
  }

  const canEvm = Boolean(gate.injected)
  const canPq = Boolean(gate.injected || wallet)

  return (
    <div className="modal">
      <form onSubmit={submit}>
        <h2>{zh ? "创建代币" : "Create a token"}</h2>
        <div className="lp-mode" data-testid="launch-mode">
          <div className="lp-mode-title">{zh ? "选择发币方式" : "How to launch"}</div>
          <label className={"lp-mode-option" + (mode === "pq" ? " on" : "")}>
            <input type="radio" name="launch-mode" checked={mode === "pq"} disabled={!canPq} onChange={() => setMode("pq")} />
            <span>
              <b>{zh ? "抗量子钱包发币" : "Post-quantum wallet"}</b>
              <span className="muted">{zh ? "用已保存的抗量子私钥在 PPY 上签名。发出的币会显示「抗量子」。" : "Sign with your PQ key. Token is marked PQ."}</span>
            </span>
          </label>
          <label className={"lp-mode-option" + (mode === "evm" ? " on" : "")}>
            <input type="radio" name="launch-mode" checked={mode === "evm"} disabled={!canEvm} onChange={() => setMode("evm")} />
            <span>
              <b>{zh ? "普通钱包发币" : "Ordinary EVM wallet"}</b>
              <span className="muted">{zh ? "用右上角已连接的普通钱包签名确认，由服务器代发到 PPY。发出的币不显示抗量子标记。" : "Sign with the connected wallet; server relays. No PQ badge."}</span>
            </span>
          </label>
        </div>
        {mode === "pq" && gate.injected && gate.pq && <PqPanel gate={gate} deployment={deployment} zh={zh} />}
        {mode === "evm" && gate.injected && (
          <div className="lp-pq-panel" data-testid="launch-evm-panel">
            <div>{zh ? "将使用普通钱包签名确认发币（不上传私钥）" : "Ordinary wallet will sign a confirmation message"}</div>
            <div className="lp-pq-addr">{gate.injected}</div>
          </div>
        )}
        <label className="field">{zh ? "名称" : "Name"}<input required value={form.name} onChange={set("name")} /></label>
        <label className="field">{zh ? "符号" : "Symbol"}<input required value={form.symbol} onChange={set("symbol")} /></label>
        <label className="field">{zh ? "简介" : "Description"}<textarea value={form.description} onChange={set("description")} /></label>
        <label className="field">{zh ? "图片" : "Image"}<input type="file" accept="image/*" onChange={onFile} /></label>
        <label className="field">Telegram<input value={form.telegram} onChange={set("telegram")} /></label>
        <label className="field">X<input value={form.twitter} onChange={set("twitter")} /></label>
        <label className="field">{zh ? "网站" : "Website"}<input value={form.website} onChange={set("website")} /></label>
        {error && <p className="error">{error}</p>}
        <div style={{ display: "flex", gap: 8 }}>
          <button className="orange" type="submit" disabled={busy || (mode === "evm" ? !canEvm : !canPq)}>{busy ? "…" : (zh ? "发射" : "Launch")}</button>
          <button className="ghost" type="button" onClick={onClose}>{zh ? "取消" : "Cancel"}</button>
        </div>
      </form>
    </div>
  )
}

function resizeImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(reader.error)
    reader.onload = () => {
      const image = new Image()
      image.onload = () => {
        const canvas = document.createElement("canvas")
        canvas.width = 96
        canvas.height = 96
        const ctx = canvas.getContext("2d")!
        ctx.drawImage(image, 0, 0, 96, 96)
        resolve(canvas.toDataURL("image/jpeg", 0.7))
      }
      image.src = String(reader.result)
    }
    reader.readAsDataURL(file)
  })
}
