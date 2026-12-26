import { ProductNav } from "./products"
import { useEffect, useState } from "react"
import { ethers } from "ethers"
import type { Lang } from "./i18n"
import { importPqSeed, markPqSaved, pqFor, pqSaved as readPqSaved } from "./pqaccount"
import { friendlyError } from "./errmsg"
import { bbnbAbi, ether, lockAbi, rpc, sendPpy, sendBsc, type Deployment } from "./net"
import { connectWithQr, disconnectRemoteWallet, hasInjectedWallet, isRemoteWallet, restoreRemoteWallet, walletProvider } from "./qrconnect"
import "./bridge.css"

type Wallet = { ppyAddress: string; ppySeed: string; bscAddress: string; bscKey: string }
type PqAccount = { address: string; seed: string }


const API = "/ppy-bridge-api"

export function Bridge(props: { lang: Lang; deployment: Deployment; wallet: Wallet | null; connect: () => Promise<void>; disconnect: () => void; address: string }) {
  const { lang, deployment, wallet, connect, disconnect, address } = props
  const zh = lang === "zh"
  const [flip, setFlip] = useState(false)
  const [amount, setAmount] = useState("0.1")
  const [busy, setBusy] = useState(false)
  const [step, setStep] = useState(0)
  const [message, setMessage] = useState("")
  const [error, setError] = useState("")
  const [balances, setBalances] = useState({ bnb: 0n, bbnb: 0n })
  const [injected, setInjected] = useState("")
  // Restore a QR connection (browser without extension) after reload.
  useEffect(() => {
    if (hasInjectedWallet()) return
    restoreRemoteWallet().then((account) => { if (account) setInjected(account) }).catch(() => undefined)
  }, [])
  const [walletNote, setWalletNote] = useState("")
  const [pq, setPq] = useState<PqAccount | null>(null)
  const [pqBalances, setPqBalances] = useState({ bbnb: 0n, ppy: 0n })
  const [links, setLinks] = useState<{ ppy?: string; lockTx?: string; mintTx?: string; burnTx?: string; mapped?: string }>({})
  const [asset, setAsset] = useState<"bnb" | "erc20">("bnb")
  const [ca, setCa] = useState("")
  const [tokenInfo, setTokenInfo] = useState<TokenInfo | null>(null)
  const [tokenLoading, setTokenLoading] = useState(false)
  const [tokenError, setTokenError] = useState("")
  const [mappedBal, setMappedBal] = useState<bigint | null>(null)
  const erc20 = asset === "erc20"
  const [limits, setLimits] = useState<{ remaining: string; maxPerTx: string; maxPerWallet: string } | null>(null)
  const [pqSaved, setPqSaved] = useState(false)
  const [pqNew, setPqNew] = useState(false)
  const [saveOpen, setSaveOpen] = useState(false)
  const [checked, setChecked] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [importValue, setImportValue] = useState("")
  const [importError, setImportError] = useState("")
  const [importNote, setImportNote] = useState("")
  const [copied, setCopied] = useState("")
  const fromBsc = !flip

  function provider() {
    // Browser extension first; otherwise a wallet connected by QR code (no extension installed).
    return walletProvider() as EthereumProvider | undefined
  }

  function applyPq(account: string) {
    const next = pqFor(account)
    const saved = readPqSaved(account)
    setPq({ address: next.address, seed: next.seed })
    setPqNew(next.created)
    setPqSaved(saved)
    setChecked(false)
    setImportNote("")
    setImportError("")
    setImportValue("")
    setImportOpen(false)
    // Not yet confirmed saved: show the private key and ask the user to save it before bridging.
    setSaveOpen(!saved)
  }

  async function copyText(text: string, which: string) {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(which)
      setTimeout(() => setCopied(""), 2000)
    } catch {
      setCopied("")
    }
  }

  function confirmSaved() {
    if (!injected || !pq || !checked) return
    markPqSaved(injected)
    setPqSaved(true)
    setSaveOpen(false)
    setError("")
  }

  function importPq() {
    if (!injected) return
    let restored: { address: string; seed: string }
    try {
      restored = importPqSeed(injected, importValue)
    } catch (reason) {
      setImportError(friendlyError(reason, zh, "bridge"))
      setImportNote("")
      return
    }
    setPq({ address: restored.address, seed: restored.seed })
    setPqSaved(true)
    setPqNew(false)
    setImportError("")
    setImportValue("")
    setImportOpen(false)
    setSaveOpen(false)
    setImportNote((zh ? "已导入，恢复出的 PPY 抗量子地址：" : "Imported. Restored address: ") + restored.address)
    setError("")
  }

  async function connectInjected() {
    let ethereum = provider()
    if (!ethereum && !hasInjectedWallet()) {
      // No extension: connect by scanning a QR code with a mobile wallet.
      setError("")
      try {
        await connectWithQr(zh)
        ethereum = provider()
      } catch (reason) {
        if ((reason as { code?: number }).code !== 4001) setError(friendlyError(reason, zh, "bridge"))
        return
      }
    }
    if (!ethereum) {
      setError(zh ? "没有检测到加密钱包，请先安装 MetaMask 等浏览器钱包。" : "No crypto wallet detected. Install MetaMask or another browser wallet.")
      return
    }
    setError("")
    setWalletNote("")
    try {
      const accounts = await ethereum.request({ method: "eth_requestAccounts" }) as string[]
      const account = accounts?.[0] || ""
      if (!account) throw new Error(zh ? "钱包没有返回地址" : "Wallet returned no address")
      setInjected(account)
      applyPq(account)
      disconnect()
    } catch (reason) {
      setError(friendlyError(reason, zh, "bridge"))
    }
  }

  async function addPpyNetwork() {
    const ethereum = provider()
    if (!ethereum) {
      setError(zh ? "没有检测到加密钱包，请先安装 MetaMask 等浏览器钱包。" : "No crypto wallet detected.")
      return
    }
    if (!injected) {
      setError(zh ? "请先连接加密钱包" : "Connect a crypto wallet first")
      return
    }
    const params = {
      chainId: "0x4f0ec",
      chainName: "PPY",
      nativeCurrency: { name: "PPY", symbol: "PPY", decimals: 18 },
      rpcUrls: ["https://ppy.pw/ppy-rpc"],
      blockExplorerUrls: ["https://ppy.pw/explorer"],
    }
    setError("")
    setWalletNote("")
    try {
      await ethereum.request({ method: "wallet_addEthereumChain", params: [params] })
      setWalletNote(zh ? "已请求添加 PPY 网络" : "Requested adding the PPY network")
    } catch (reason) {
      const code = (reason as { code?: number }).code
      if (code === 4001) {
        setError(zh ? "已取消添加 PPY 网络" : "Adding the PPY network was cancelled")
        return
      }
      try {
        await ethereum.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0x4f0ec" }] })
        setWalletNote(zh ? "已切换到 PPY 网络" : "Switched to the PPY network")
      } catch (switchReason) {
        setError(friendlyError(switchReason, zh, "bridge"))
      }
    }
  }

  function disconnectInjected() {
    if (isRemoteWallet()) disconnectRemoteWallet().catch(() => undefined)
    setInjected("")
    setPq(null)
    setSaveOpen(false)
    setImportOpen(false)
    setImportNote("")
    setPqSaved(false)
    setWalletNote("")
    setLinks({})
    disconnect()
  }

  async function loadBalances() {
    if (!wallet) return
    const bnb = BigInt(await rpc(deployment.bscRpc, "eth_getBalance", [wallet.bscAddress, "latest"]))
    const data = new ethers.Interface(bbnbAbi).encodeFunctionData("balanceOf", [wallet.ppyAddress])
    const raw = await rpc(deployment.ppyRpc, "eth_call", [{ to: deployment.bbnb, data }, "latest"])
    setBalances({ bnb, bbnb: BigInt(raw) })
  }

  async function loadPq() {
    if (!pq) return
    const data = new ethers.Interface(bbnbAbi).encodeFunctionData("balanceOf", [pq.address])
    const raw = await rpc(deployment.ppyRpc, "eth_call", [{ to: deployment.bbnb, data }, "latest"])
    const ppy = BigInt(await rpc(deployment.ppyRpc, "eth_getBalance", [pq.address, "latest"]))
    setPqBalances({ bbnb: BigInt(raw), ppy })
  }

  async function loadLimits() {
    if (!injected) return
    try {
      const res = await fetch(`${API}/limits?wallet=${encodeURIComponent(injected)}`)
      if (res.ok) setLimits(await res.json())
    } catch { /* ignore */ }
  }

  useEffect(() => { loadBalances().catch(() => undefined) }, [wallet, deployment])
  useEffect(() => {
    loadPq().catch(() => undefined)
    loadLimits().catch(() => undefined)
    const timer = setInterval(() => loadPq().catch(() => undefined), 6000)
    return () => clearInterval(timer)
  }, [pq, injected, deployment])

  async function api(path: string, body?: unknown) {
    const res = await fetch(API + path, body === undefined ? undefined : {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(json.error || `请求失败 (${res.status})`)
    return json
  }

  async function lookupToken(value: string) {
    const text = value.trim()
    setTokenInfo(null)
    setTokenError("")
    setMappedBal(null)
    if (!text) return
    if (!/^0x[0-9a-fA-F]{40}$/.test(text)) {
      setTokenError(zh ? "合约地址格式不正确，应为 0x 开头的 40 位十六进制地址" : "Invalid contract address")
      return
    }
    setTokenLoading(true)
    try {
      const res = await fetch(API + "/token?ca=" + encodeURIComponent(text))
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error || "查询失败")
      setTokenInfo(json)
      if (!json.found) setTokenError(json.note || (zh ? "不是可用的代币合约" : "Not a token contract"))
    } catch (reason) {
      setTokenError(friendlyError(reason, zh, "bridge"))
    } finally {
      setTokenLoading(false)
    }
  }

  async function loadMappedBal(mapped: string | null | undefined) {
    if (!mapped || !pq) { setMappedBal(null); return }
    const data = new ethers.Interface(["function balanceOf(address) view returns (uint256)"]).encodeFunctionData("balanceOf", [pq.address])
    const raw = await rpc(deployment.ppyRpc, "eth_call", [{ to: mapped, data }, "latest"])
    setMappedBal(BigInt(raw))
  }

  async function signedChallenge(direction: "in" | "out", value: string) {
    const ethereum = provider()
    if (!ethereum || !pq) throw new Error(zh ? "请先连接加密钱包" : "Connect a crypto wallet first")
    const challenge = await api("/challenge", { wallet: injected, ppyRecipient: pq.address, amount: value, direction })
    const signature = await ethereum.request({
      method: "personal_sign",
      params: [ethers.hexlify(ethers.toUtf8Bytes(challenge.message)), injected],
    }) as string
    return { nonce: challenge.nonce as string, signature }
  }

  async function tokenSwap() {
    if (!pq || !injected) return
    if (!pqSaved) { setSaveOpen(true); setChecked(false); return }
    setBusy(true)
    setError("")
    setMessage("")
    setLinks({})
    setStep(1)
    try {
      if (!tokenInfo || !tokenInfo.found) throw new Error(zh ? "请先输入 CA 并读取代币信息" : "Look up the token first")
      if (!tokenInfo.bridgeable) throw new Error(tokenInfo.note || (zh ? "该代币目前不能跨链" : "Not bridgeable"))
      const units = ethers.parseUnits(amount || "0", tokenInfo.decimals)
      if (units <= 0n) throw new Error(zh ? "金额必须大于 0" : "Amount must be positive")
      const ethereum = provider()
      if (!ethereum) throw new Error(zh ? "请先连接加密钱包" : "Connect a crypto wallet first")
      const challenge = await api("/challenge", { wallet: injected, ppyRecipient: pq.address, amount, direction: "token", token: tokenInfo.ca })
      const signature = await ethereum.request({ method: "personal_sign", params: [ethers.hexlify(ethers.toUtf8Bytes(challenge.message)), injected] }) as string
      setStep(2)
      const order = await api("/submit", { nonce: challenge.nonce, signature })
      setStep(3)
      const mapped = order.mapped as string
      setLinks({ ppy: pq.address, lockTx: order.lockTx, mintTx: order.mintTx, mapped })
      setTokenInfo({ ...tokenInfo, mapped, mappedSymbol: order.mappedSymbol })
      const data = new ethers.Interface(["function balanceOf(address) view returns (uint256)"]).encodeFunctionData("balanceOf", [pq.address])
      const bal = BigInt(await rpc(deployment.ppyRpc, "eth_call", [{ to: mapped, data }, "latest"]))
      setMappedBal(bal)
      setMessage((zh ? "已到账 " : "Received ") + order.amount + " " + order.mappedSymbol + (zh ? "，抗量子地址当前持有 " + ethers.formatUnits(bal, tokenInfo.decimals) + " " + order.mappedSymbol : ""))
    } catch (reason) {
      const code = (reason as { code?: number }).code
      setError(code === 4001 ? (zh ? "已取消签名" : "Signature cancelled") : (friendlyError(reason, zh, "bridge")))
      setStep(0)
    } finally {
      setBusy(false)
    }
  }

  async function injectedSwap() {
    if (!pq) return
    if (erc20) { await tokenSwap(); return }
    if (!pqSaved) {
      setSaveOpen(true)
      setChecked(false)
      return
    }
    setBusy(true)
    setError("")
    setMessage("")
    setLinks({})
    setStep(1)
    try {
      const value = ethers.parseEther(amount)
      if (value <= 0n) throw new Error(zh ? "金额必须大于 0" : "Amount must be positive")
      if (fromBsc) {
        const before = pqBalances.bbnb
        const signed = await signedChallenge("in", amount)
        setStep(2)
        const order = await api("/submit", signed)
        setLinks({ ppy: pq.address, lockTx: order.lockTx })
        const done = await waitFor(async () => {
          const status = await api(`/status?id=${encodeURIComponent(order.id)}`)
          return status.status === "minted" ? status : null
        }, 120)
        await loadPq()
        const data = new ethers.Interface(bbnbAbi).encodeFunctionData("balanceOf", [pq.address])
        const after = BigInt(await rpc(deployment.ppyRpc, "eth_call", [{ to: deployment.bbnb, data }, "latest"]))
        setStep(3)
        setLinks({ ppy: pq.address, lockTx: order.lockTx, mintTx: done.mintTx })
        const received = after > before ? after - before : value
        setMessage(zh ? `已到账 ${ether(received)} bOKB，当前余额 ${ether(after)} bOKB` : `Received ${ether(received)} bOKB, balance ${ether(after)} bOKB`)
        await loadLimits()
      } else {
        if (pqBalances.bbnb < value) throw new Error(zh ? "抗量子地址上的 bOKB 不足" : "Not enough bOKB on the post-quantum address")
        // Make sure the PQ smart account has a little PPY for the burn fee.
        if (pqBalances.ppy < ethers.parseEther("0.003")) {
          setWalletNote(zh ? "正在为抗量子地址领取 PPY 手续费，请在钱包中签名" : "Claiming PPY for the post-quantum address, sign in your wallet")
          const signed = await signedChallenge("out", amount)
          await api("/gas", signed)
          setWalletNote("")
        }
        setStep(2)
        const receipt = await sendPpy(deployment.ppyRpc, pq.seed, {
          to: deployment.bbnb,
          data: new ethers.Interface(bbnbAbi).encodeFunctionData("burn", [value, injected]),
        })
        const burnTx = (receipt as { hash?: string }).hash || ""
        setLinks({ ppy: pq.address, burnTx })
        await waitFor(async () => {
          await loadPq()
          return null
        }, 3).catch(() => undefined)
        setStep(3)
        setMessage(zh
          ? `已在 PPY 上销毁 ${amount} bOKB，${amount} OKB（X Layer 开发网演示币）已释放到 X Layer 开发网地址 ${shortAddr(injected)}`
          : `Burned ${amount} bOKB on PPY; ${amount} demo OKB released to ${shortAddr(injected)} on the X Layer devnet`)
      }
      await loadPq()
    } catch (reason) {
      const code = (reason as { code?: number }).code
      setError(code === 4001 ? (zh ? "已取消签名" : "Signature cancelled") : (friendlyError(reason, zh, "bridge")))
      setStep(0)
    } finally {
      setBusy(false)
    }
  }

  async function swap() {
    if (erc20) {
      if (!injected) { setError(zh ? "请先连接加密钱包" : "Connect a crypto wallet first"); return }
      if (!pqSaved) { setSaveOpen(true); setChecked(false); return }
      await tokenSwap()
      return
    }
    if (injected) {
      if (!pqSaved) {
        setSaveOpen(true)
        setChecked(false)
        return
      }
      await injectedSwap()
      return
    }
    if (!wallet) {
      setError(zh ? "请先连接加密钱包" : "Connect a crypto wallet first")
      return
    }
    setBusy(true)
    setError("")
    setMessage("")
    setStep(1)
    try {
      const value = ethers.parseEther(amount)
      if (fromBsc) {
        const before = balances.bbnb
        const data = new ethers.Interface(lockAbi).encodeFunctionData("lock", [wallet.ppyAddress])
        await sendBsc(deployment.bscRpc, wallet.bscKey, { to: deployment.lock, data, value })
        setStep(2)
        const next = await waitFor(async () => {
          const call = new ethers.Interface(bbnbAbi).encodeFunctionData("balanceOf", [wallet.ppyAddress])
          const raw = await rpc(deployment.ppyRpc, "eth_call", [{ to: deployment.bbnb, data: call }, "latest"])
          return BigInt(raw) > before ? BigInt(raw) : null
        })
        setStep(3)
        setMessage(zh ? `已到账 ${ether(next)} bOKB` : `Received ${ether(next)} bOKB`)
      } else {
        const before = balances.bnb
        const data = new ethers.Interface(bbnbAbi).encodeFunctionData("burn", [value, wallet.bscAddress])
        await sendPpy(deployment.ppyRpc, wallet.ppySeed, { to: deployment.bbnb, data })
        setStep(2)
        const next = await waitFor(async () => {
          const raw = BigInt(await rpc(deployment.bscRpc, "eth_getBalance", [wallet.bscAddress, "latest"]))
          return raw > before ? raw : null
        })
        setStep(3)
        setMessage(zh ? `已到账 ${ether(next - before)} OKB` : `Received ${ether(next - before)} OKB`)
      }
      await loadBalances()
    } catch (reason) {
      setError(friendlyError(reason, zh, "bridge"))
      setStep(0)
    } finally {
      setBusy(false)
    }
  }

  const sendSymbol = fromBsc ? "OKB" : "bOKB"
  const recvSymbol = fromBsc ? "bOKB" : "OKB"
  const sendChain = fromBsc ? "X Layer" : "PPY"
  const recvChain = fromBsc ? "PPY" : "X Layer"
  const pqShown = injected && pq

  return (
    <div className="br-root">
      <header className="br-head">
        <a className="br-logo" href="/bridge" aria-label="盘盘羊 跨链桥">
          <img className="br-logo-img" src={import.meta.env.BASE_URL + "pangu-logo.png?v=cyber5"} alt="盘盘羊" width={52} height={52} />
        </a>
        <div className="br-wallet-actions">
          {injected
            ? <button className="br-login" onClick={disconnectInjected}>{shortAddr(injected)}</button>
            : <button className="br-login" onClick={() => connectInjected().catch(() => undefined)}>{zh ? "连接钱包" : "Connect"}</button>}
          {injected && <button className="br-addnet" onClick={() => addPpyNetwork().catch(() => undefined)}>{zh ? "添加 PPY 网络" : "Add PPY network"}</button>}
        </div>
      </header>
      <ProductNav current="bridge" variant="br" zh={zh} />
      <div className="br-page">
      <div className="br-hero">
        <h1>{zh ? "跨链兑换" : "Cross-chain swap"}</h1>
        <p className="muted">{zh ? "把 X Layer 上的 OKB 换成 PPY 上的 bOKB，或反向兑回。比例 1:1。" : "Move OKB from X Layer to bOKB on PPY, or back. Rate 1:1."}</p>
      </div>
      <div className="swap">
        <div className="swap-tabs"><span className="on">{zh ? "兑换" : "Swap"}</span></div>
        <div className="br-asset-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={!erc20} className={!erc20 ? "on" : ""} onClick={() => { setAsset("bnb"); setMessage(""); setError(""); setLinks({}); setStep(0) }}>OKB</button>
          <button type="button" role="tab" aria-selected={erc20} className={erc20 ? "on" : ""} onClick={() => { setAsset("erc20"); setFlip(false); setMessage(""); setError(""); setLinks({}); setStep(0) }}>{zh ? "ERC-20 代币（输入 CA）" : "ERC-20 (enter CA)"}</button>
        </div>
        {erc20 && (
          <div className="br-ca">
            <div className="br-pq-title">{zh ? "代币合约地址（CA），源链：X Layer 开发网" : "Token contract (CA)"}</div>
            <div className="br-ca-row">
              <input className="br-ca-input" data-testid="ca-input" value={ca} onChange={(event) => { setCa(event.target.value); setTokenInfo(null); setTokenError(""); setMappedBal(null) }} placeholder="0x…" spellCheck={false} autoComplete="off" />
              <button type="button" className="br-pq-btn" data-testid="ca-lookup" disabled={tokenLoading} onClick={() => lookupToken(ca)}>{tokenLoading ? "…" : (zh ? "读取代币信息" : "Look up")}</button>
            </div>
            {tokenError && <div className="br-pq-state warn" data-testid="ca-error">{tokenError}</div>}
            {tokenInfo && tokenInfo.found && (
              <div className="br-ca-info" data-testid="ca-info">
                <div><span>{zh ? "名称" : "Name"}</span><b>{tokenInfo.name}</b></div>
                <div><span>{zh ? "符号" : "Symbol"}</span><b>{tokenInfo.symbol}</b></div>
                <div><span>{zh ? "精度" : "Decimals"}</span><b>{tokenInfo.decimals}</b></div>
                <div><span>{zh ? "所在链" : "Chain"}</span><b>{tokenInfo.source === "bsc-devnet" ? (zh ? "X Layer 开发网" : "X Layer devnet") : (zh ? "X Layer 主网（只读）" : "X Layer mainnet (read only)")}</b></div>
                {tokenInfo.bridgeable
                  ? <div className="br-pq-state ok">{zh ? "可以跨到 PPY 抗量子地址" : "Bridgeable"}{tokenInfo.mapped ? (zh ? "，PPY 映射代币 " + (tokenInfo.mappedSymbol || "") + "：" : ", mapped: ") : ""}{tokenInfo.mapped && <a href={"/explorer/address/" + tokenInfo.mapped} target="_blank" rel="noreferrer">{tokenInfo.mapped}</a>}</div>
                  : <div className="br-pq-state warn">{tokenInfo.note}</div>}
                {tokenInfo.mapped && pq && mappedBal !== null && <div className="muted">{zh ? "你的抗量子地址持有 " : "Your PQ address holds "}{ethers.formatUnits(mappedBal, tokenInfo.decimals)} {tokenInfo.mappedSymbol}</div>}
                {tokenInfo.mapped && pq && mappedBal === null && <button type="button" className="br-pq-btn ghost" onClick={() => loadMappedBal(tokenInfo.mapped).catch(() => undefined)}>{zh ? "查询我的映射代币余额" : "Check balance"}</button>}
              </div>
            )}
          </div>
        )}
        <div className="box">
          <div className="top"><span>{zh ? "你发送" : "You send"}</span><span>{pqShown ? (fromBsc ? "" : `${ether(pqBalances.bbnb)} bOKB`) : wallet ? `${ether(fromBsc ? balances.bnb : balances.bbnb)} ${sendSymbol}` : ""}</span></div>
          <div className="amount">
            <input value={amount} onChange={(event) => setAmount(event.target.value)} />
            <div className="token-pill">{erc20 ? (tokenInfo && tokenInfo.found ? tokenInfo.symbol : "ERC-20") : sendSymbol}<div className="muted">{sendChain}</div></div>
          </div>
        </div>
        {!erc20 && <div className="flip"><button type="button" onClick={() => { setFlip(!flip); setStep(0); setMessage(""); setError(""); setLinks({}) }}>↕</button></div>}
        <div className="box">
          <div className="top"><span>{zh ? "你收到" : "You receive"}</span><span>{pqShown && fromBsc ? `${ether(pqBalances.bbnb)} bOKB` : recvChain}</span></div>
          <div className="amount">
            <input readOnly value={amount || "0"} />
            <div className="token-pill">{erc20 ? (tokenInfo && tokenInfo.found ? "b" + tokenInfo.symbol : "映射代币") : recvSymbol}<div className="muted">{recvChain}</div></div>
          </div>
        </div>
        <div className="meta"><span>{zh ? "预计到账" : "Estimated"}</span><b>{amount || "0"} {erc20 ? (tokenInfo && tokenInfo.found ? "b" + tokenInfo.symbol : "映射代币") : recvSymbol}</b></div>
        <div className="meta"><span>{zh ? "到账时间" : "ETA"}</span><span>{zh ? "约 10 秒" : "About 10s"}</span></div>
        {pqShown && (
          <div className="br-pq">
            <div className="br-pq-title">{zh ? "你的 PPY 抗量子接收地址" : "Your PPY post-quantum receiving address"}</div>
            <a className="br-pq-addr" href={`/explorer/address/${pq.address}`} target="_blank" rel="noreferrer">{pq.address}</a>
            <div className="muted">{zh ? `余额 ${ether(pqBalances.bbnb)} bOKB · ${ether(pqBalances.ppy)} PPY` : `Balance ${ether(pqBalances.bbnb)} bOKB · ${ether(pqBalances.ppy)} PPY`}{limits ? (zh ? ` · 本钱包剩余可跨入 ${limits.remaining} OKB` : ` · remaining ${limits.remaining} OKB`) : ""}</div>
            <div className="muted">{zh ? "此地址的抗量子私钥只保存在本浏览器。跨链时钱包只需签名一条消息，不需要切换网络，也不会扣你钱包里的币。" : "The post-quantum key stays in this browser. Bridging only asks your wallet to sign a message."}</div>
            <div className={pqSaved ? "br-pq-state ok" : "br-pq-state warn"}>{pqSaved
              ? (zh ? "✓ 已确认保存抗量子私钥" : "Saved")
              : (zh ? "⚠ 请先保存抗量子私钥，确认后才能跨链" : "Save the private key before bridging")}</div>
            <div className="br-pq-actions">
              <button type="button" className="br-pq-btn" onClick={() => { setChecked(false); setSaveOpen(true) }}>{pqSaved ? (zh ? "查看抗量子私钥" : "View private key") : (zh ? "保存抗量子私钥" : "Save private key")}</button>
              <button type="button" className="br-pq-btn ghost" onClick={() => { setImportOpen(!importOpen); setImportError("") }}>{zh ? "导入已保存的抗量子私钥" : "Import saved private key"}</button>
            </div>
            {importOpen && (
              <div className="br-import">
                <div className="br-pq-title">{zh ? "导入已保存的抗量子私钥" : "Import saved private key"}</div>
                <div className="muted">{zh ? "粘贴之前保存的抗量子私钥（0x 加 96 位十六进制），即可恢复同一个抗量子地址。私钥只在本浏览器内处理，不会发送到服务器。" : "Paste the saved key to restore the same address."}</div>
                <textarea className="br-import-input" value={importValue} onChange={(event) => setImportValue(event.target.value)} placeholder="0x…" spellCheck={false} autoComplete="off" rows={3} />
                {importError && <div className="br-pq-state warn">{importError}</div>}
                <div className="br-pq-actions">
                  <button type="button" className="br-pq-btn" onClick={importPq}>{zh ? "导入并恢复" : "Import"}</button>
                  <button type="button" className="br-pq-btn ghost" onClick={() => { setImportOpen(false); setImportValue(""); setImportError("") }}>{zh ? "取消" : "Cancel"}</button>
                </div>
              </div>
            )}
            {importNote && <div className="br-pq-state ok br-import-note">{importNote}</div>}
          </div>
        )}
        <button className="primary" disabled={busy} onClick={swap}>{busy ? (zh ? (fromBsc ? "跨链中，请在钱包中签名…" : "处理中…") : "Swapping…") : (injected && pq && !pqSaved ? (zh ? "先保存抗量子私钥，再跨链" : "Save private key first") : (zh ? "立即跨链" : "Swap now"))}</button>
        <div className="steps">
          <div className={step >= 1 ? "step on" : "step"} />
          <div className={step >= 2 ? "step on" : "step"} />
          <div className={step >= 3 ? "step on" : "step"} />
        </div>
        <p className="muted">{zh ? "源链确认 → 中继提交 → 目标链到账" : "Source confirm → Relayer → Destination"}</p>
        {message && <div className="okmsg">{message}</div>}
        {(links.ppy || links.burnTx) && (
          <div className="br-links">
            {links.ppy && <a href={`/explorer/address/${links.ppy}`} target="_blank" rel="noreferrer">{zh ? "在区块浏览器查看 PPY 地址" : "View PPY address in explorer"}</a>}
            {links.mintTx && <a href={`/explorer/tx/${links.mintTx}`} target="_blank" rel="noreferrer">{zh ? "查看到账交易" : "View mint tx"}</a>}
            {links.burnTx && <a href={`/explorer/tx/${links.burnTx}`} target="_blank" rel="noreferrer">{zh ? "查看销毁交易" : "View burn tx"}</a>}
            {links.mapped && <a href={"/explorer/address/" + links.mapped} target="_blank" rel="noreferrer" data-testid="mapped-link">{zh ? "查看 PPY 映射代币" : "View mapped token"}</a>}
          </div>
        )}
        {walletNote && <div className="okmsg">{walletNote}</div>}
        {error && <div className="error">{error}</div>}
        <p className="muted br-demo">{zh ? "说明：源链是本服务器上的 X Layer 开发网演示币，不是 X Layer 主网上的真实 OKB。单笔最多 1 OKB，每个钱包累计最多 5 OKB。" : "Note: the source chain is this server's X Layer devnet demo funds, not real OKB on X Layer mainnet. Max 1 OKB per tx, 5 OKB per wallet."}</p>
      </div>
      </div>
      {saveOpen && pqShown && (
        <div className="br-modal-mask" role="dialog" aria-modal="true" aria-labelledby="br-save-title">
          <div className="br-modal">
            <h2 id="br-save-title">{pqNew ? (zh ? "已生成你的抗量子钱包" : "Post-quantum wallet created") : (zh ? "你的抗量子钱包私钥" : "Your post-quantum private key")}</h2>
            <p className="br-modal-warn">{zh ? "请立即保存下面的抗量子私钥！私钥只保存在当前浏览器里，换浏览器、换设备或清除浏览器数据后，没有这把私钥就无法取回这个抗量子地址里的资产。请复制后离线妥善保存，不要发给任何人，也不要截图上传。" : "Save this private key now. Without it you cannot recover assets after switching browsers or clearing data."}</p>
            <div className="br-modal-label">{zh ? "抗量子私钥（0x 加 96 位十六进制）" : "Private key"}</div>
            <div className="br-modal-key" data-testid="pq-key">{pq.seed}</div>
            <button type="button" className="br-pq-btn" onClick={() => copyText(pq.seed, "key")}>{copied === "key" ? (zh ? "已复制私钥" : "Copied") : (zh ? "复制私钥" : "Copy key")}</button>
            <div className="br-modal-label">{zh ? "对应的 PPY 抗量子地址" : "PPY post-quantum address"}</div>
            <div className="br-modal-addr" data-testid="pq-addr">{pq.address}</div>
            <button type="button" className="br-pq-btn ghost" onClick={() => copyText(pq.address, "addr")}>{copied === "addr" ? (zh ? "已复制地址" : "Copied") : (zh ? "复制地址" : "Copy address")}</button>
            {!pqSaved && (
              <label className="br-modal-check">
                <input type="checkbox" checked={checked} onChange={(event) => setChecked(event.target.checked)} />
                <span>{zh ? "我已复制并妥善保存抗量子私钥" : "I have saved the private key"}</span>
              </label>
            )}
            <div className="br-modal-actions">
              {pqSaved
                ? <button type="button" className="primary" onClick={() => setSaveOpen(false)}>{zh ? "关闭" : "Close"}</button>
                : <>
                    <button type="button" className="primary" disabled={!checked} onClick={confirmSaved}>{zh ? "我已保存，继续跨链" : "Saved, continue"}</button>
                    <button type="button" className="br-pq-btn ghost" onClick={() => setSaveOpen(false)}>{zh ? "稍后保存" : "Later"}</button>
                  </>}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

type TokenInfo = { ca: string; found: boolean; source: "bsc-devnet" | "bsc-mainnet" | null; bridgeable: boolean; name?: string; symbol?: string; decimals: number; mapped?: string | null; mappedSymbol?: string | null; note?: string }

type EthereumProvider = {
  request: (args: { method: string; params?: unknown[] }) => Promise<unknown>
}

function shortAddr(value: string) {
  return value.length > 12 ? `${value.slice(0, 6)}…${value.slice(-4)}` : value
}

async function waitFor<T>(read: () => Promise<T | null>, tries = 40): Promise<T> {
  for (let i = 0; i < tries; i++) {
    const value = await read()
    if (value !== null) return value
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  throw new Error("timeout")
}
