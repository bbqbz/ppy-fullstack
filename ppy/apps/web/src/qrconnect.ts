// QR wallet connection for browsers without a wallet extension.
//
// Flow: "连接钱包" with no extension opens a dialog where the user picks 币安 / OKX / MetaMask,
// then shows a QR code that the chosen wallet app can scan to connect.
//
//  - MetaMask: MetaMask SDK channel (https://metamask.app.link/connect?...), MetaMask's own server.
//  - OKX:      OKX Connect universal provider (https://web3.okx.com/ul/connect?topic=...), OKX's own relay.
//  - 币安:     Binance Web3 Wallet SDK (wc:<topic>@1?bridge=wss://nbstream...&key=...&scene=bid), Binance's own relay.
// None of the three needs a WalletConnect / Reown project id (the site has none).

import QRCode from "qrcode"

type Eip1193 = {
  request: (args: { method: string; params?: unknown[] }) => Promise<unknown>
  on?: (event: string, handler: (...args: any[]) => void) => void
  removeListener?: (event: string, handler: (...args: any[]) => void) => void
}

type WalletKind = "binance" | "okx" | "metamask"

const FLAG_KEY = "ppy_qr_wallet"
const PPY_CHAIN_ID = 323820
const PPY_RPC = "https://ppy.pw/ppy-rpc"

let remoteProvider: Eip1193 | null = null
let remoteKind: WalletKind | "" = ""
let mmSdk: any = null
let okxProvider: any = null
let binanceProvider: any = null

function injected(): Eip1193 | undefined {
  return (window as unknown as { ethereum?: Eip1193 }).ethereum
}

export function hasInjectedWallet() {
  return Boolean(injected())
}

/** The browser extension if present, otherwise the wallet connected by QR code. */
export function walletProvider(): Eip1193 | undefined {
  return injected() ?? remoteProvider ?? undefined
}

export function isRemoteWallet() {
  return !injected() && Boolean(remoteProvider)
}

function flag(kind: WalletKind | "") {
  try {
    if (kind) localStorage.setItem(FLAG_KEY, kind)
    else localStorage.removeItem(FLAG_KEY)
  } catch { /* ignore */ }
}

function flagged(): WalletKind | "" {
  try {
    const v = localStorage.getItem(FLAG_KEY) || ""
    return v === "binance" || v === "okx" || v === "metamask" ? v : ""
  } catch { return "" }
}

// ---------------- MetaMask ----------------

async function metamaskSdk() {
  if (mmSdk) return mmSdk
  const mod: any = await import("@metamask/sdk")
  const MetaMaskSDK = mod.MetaMaskSDK ?? mod.default
  const noop = () => ({ mount() {}, unmount() {} })
  mmSdk = new MetaMaskSDK({
    dappMetadata: { name: "盘盘羊 PPY", url: location.origin },
    checkInstallationImmediately: false,
    injectProvider: false,
    useDeeplink: false,
    openDeeplink: () => undefined,
    modals: { install: noop, otp: noop },
    enableAnalytics: false,
  })
  for (let i = 0; i < 50 && !mmSdk.getProvider?.(); i++) await new Promise((r) => setTimeout(r, 100))
  return mmSdk
}

// ---------------- OKX ----------------

function wrapOkx(up: any): Eip1193 {
  const listeners = new Map<string, Array<(...args: any[]) => void>>()
  const forward = (event: string, handler: (...args: any[]) => void) => {
    const list = listeners.get(event) ?? []
    list.push(handler)
    listeners.set(event, list)
  }
  up.on("session_delete", () => { for (const h of listeners.get("accountsChanged") ?? []) h([]) })
  return {
    request: async ({ method, params }) => {
      if (method === "eth_accounts" || method === "eth_requestAccounts") {
        return up.requestAccountsWithNamespace("eip155") ?? []
      }
      if (method === "eth_chainId") {
        const chain = String(up.requestDefaultChainWithNamespace?.("eip155") ?? "")
        const id = chain.includes(":") ? chain.split(":")[1] : chain
        return id ? "0x" + Number(id).toString(16) : "0x" + PPY_CHAIN_ID.toString(16)
      }
      return up.request({ method, params })
    },
    on: (event, handler) => { forward(event, handler) },
    removeListener: (event, handler) => {
      const list = listeners.get(event)
      if (list) listeners.set(event, list.filter((h) => h !== handler))
    },
  }
}

async function okx() {
  if (okxProvider) return okxProvider
  const mod: any = await import("@okxconnect/universal-provider")
  const OKXUniversalProvider = mod.OKXUniversalProvider ?? mod.default
  okxProvider = await OKXUniversalProvider.init({
    dappMetaData: { name: "盘盘羊 PPY", icon: location.origin + "/ppy-assets/pangu-logo.png" },
  })
  return okxProvider
}

function okxConnectParams() {
  return {
    namespaces: {
      eip155: {
        chains: ["eip155:" + PPY_CHAIN_ID],
        rpcMap: { [PPY_CHAIN_ID]: PPY_RPC },
        defaultChain: String(PPY_CHAIN_ID),
      },
    },
    // Mobile browsers would otherwise jump to the OKX app / download page; keep the QR on screen.
    sessionConfig: { openUniversalUrl: false },
  }
}

// ---------------- Binance ----------------

async function binance() {
  if (binanceProvider) return binanceProvider
  await import("./buffershim")
  const mod: any = await import("@binance/w3w-ethereum-provider")
  const BinanceProvider = mod.default ?? mod.BinanceW3WProvider
  binanceProvider = new BinanceProvider({
    chainId: PPY_CHAIN_ID,
    rpc: { [PPY_CHAIN_ID]: PPY_RPC },
    showQrCodeModal: false,
    lng: "zh",
  })
  return binanceProvider
}

// ---------------- restore / disconnect ----------------

/** Restore a previous QR connection after reload (no dialog). */
export async function restoreRemoteWallet(): Promise<string> {
  const kind = flagged()
  if (injected() || !kind) return ""
  try {
    let provider: Eip1193 | null = null
    let accounts: string[] = []
    if (kind === "metamask") {
      const sdk = await metamaskSdk()
      provider = sdk.getProvider() as Eip1193
      accounts = await provider.request({ method: "eth_accounts" }) as string[]
    } else if (kind === "okx") {
      const up = await okx()
      if (up.connected?.()) {
        provider = wrapOkx(up)
        accounts = up.requestAccountsWithNamespace("eip155") ?? []
      }
    } else if (kind === "binance") {
      const bp = await binance()
      if (bp.connected) {
        provider = bp as Eip1193
        accounts = (bp.accounts ?? []) as string[]
      }
    }
    if (provider && accounts?.[0]) {
      remoteProvider = provider
      remoteKind = kind
      return accounts[0]
    }
    flag("")
  } catch { /* ignore */ }
  return ""
}

export async function disconnectRemoteWallet() {
  const kind = remoteKind || flagged()
  remoteProvider = null
  remoteKind = ""
  flag("")
  try {
    if (kind === "metamask" && mmSdk) await mmSdk.terminate()
    if (kind === "okx" && okxProvider) await okxProvider.disconnect()
    if (kind === "binance" && binanceProvider) binanceProvider.disconnect()
  } catch { /* ignore */ }
}

function isMobile() {
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)
}

// ---------------- dialog ----------------

let dialogOpen = false

const WALLETS: Array<{ kind: WalletKind; zh: string; en: string; logo: string }> = [
  { kind: "binance", zh: "币安", en: "Binance", logo: "wallet-logos/binance.svg" },
  { kind: "okx", zh: "OKX", en: "OKX", logo: "wallet-logos/okx.png" },
  { kind: "metamask", zh: "MetaMask", en: "MetaMask", logo: "wallet-logos/metamask.svg" },
]

/**
 * Show the wallet-choice + QR dialog and wait until the mobile wallet connects.
 * Resolves with the connected accounts, or rejects with code 4001 if the user closes the dialog.
 */
export function connectWithQr(zh: boolean): Promise<string[]> {
  if (dialogOpen) return Promise.reject(Object.assign(new Error("busy"), { code: 4001 }))
  dialogOpen = true
  return new Promise<string[]>((resolve, reject) => {
    const t = (a: string, b: string) => (zh ? a : b)
    const overlay = document.createElement("div")
    overlay.className = "ppy-qr-overlay"
    overlay.setAttribute("data-testid", "qr-connect-dialog")
    overlay.innerHTML = `
      <div class="ppy-qr-card" role="dialog" aria-modal="true">
        <button type="button" class="ppy-qr-close" aria-label="${t("关闭", "Close")}">×</button>
        <div class="ppy-qr-choose" data-testid="qr-wallet-choose">
          <h3>${t("选择钱包扫码连接", "Choose a wallet to scan")}</h3>
          <p class="ppy-qr-lead">${t("未检测到浏览器钱包插件。请选择手机上使用的钱包，再用该钱包 App 扫描二维码连接。", "No browser wallet found. Choose the wallet on your phone, then scan the QR code with it.")}</p>
          <div class="ppy-qr-options">
            ${WALLETS.map((w) => `<button type="button" class="ppy-qr-option" data-wallet="${w.kind}" data-testid="qr-wallet-${w.kind}">
              <img class="ppy-qr-mark" src="${import.meta.env.BASE_URL}${w.logo}" alt="${w.en} logo" width="44" height="44">
              <span>${zh ? w.zh : w.en}</span>
            </button>`).join("")}
          </div>
        </div>
        <div class="ppy-qr-scan" data-testid="qr-wallet-scan" hidden>
          <button type="button" class="ppy-qr-back" data-testid="qr-wallet-back">‹ ${t("重新选择钱包", "Choose another wallet")}</button>
          <img class="ppy-qr-scan-logo" data-testid="qr-scan-logo" alt="" width="40" height="40" hidden>
          <h3 class="ppy-qr-scan-title"></h3>
          <p class="ppy-qr-lead ppy-qr-scan-lead"></p>
          <div class="ppy-qr-box"><div class="ppy-qr-loading">${t("正在生成二维码…", "Loading…")}</div></div>
          <p class="ppy-qr-status" role="status">${t("等待手机钱包扫码确认…", "Waiting for wallet…")}</p>
          <div class="ppy-qr-actions"></div>
        </div>
      </div>`
    document.body.appendChild(overlay)

    let settled = false
    let attempt = 0
    const choose = overlay.querySelector(".ppy-qr-choose") as HTMLElement
    const scan = overlay.querySelector(".ppy-qr-scan") as HTMLElement
    const status = overlay.querySelector(".ppy-qr-status") as HTMLElement
    const box = overlay.querySelector(".ppy-qr-box") as HTMLElement
    const actions = overlay.querySelector(".ppy-qr-actions") as HTMLElement

    const cleanup = () => {
      dialogOpen = false
      overlay.remove()
    }
    const stopPending = (kind: WalletKind | "") => {
      try {
        if (kind === "metamask" && mmSdk) mmSdk.terminate?.().catch?.(() => undefined)
        if (kind === "okx" && okxProvider) okxProvider.disconnect?.().catch?.(() => undefined)
        if (kind === "binance" && binanceProvider) binanceProvider.disconnect?.()
      } catch { /* ignore */ }
    }
    let current: WalletKind | "" = ""
    const cancel = () => {
      if (settled) return
      settled = true
      attempt++
      cleanup()
      stopPending(current)
      reject(Object.assign(new Error(t("已取消连接钱包", "Connection cancelled")), { code: 4001 }))
    }
    overlay.querySelector(".ppy-qr-close")!.addEventListener("click", cancel)
    overlay.addEventListener("click", (e) => { if (e.target === overlay) cancel() })
    overlay.querySelector(".ppy-qr-back")!.addEventListener("click", () => {
      attempt++
      stopPending(current)
      current = ""
      scan.hidden = true
      choose.hidden = false
    })

    const start = (kind: WalletKind) => {
      const mine = ++attempt
      current = kind
      choose.hidden = true
      scan.hidden = false
      const info = WALLETS.find((w) => w.kind === kind)!
      const appName = kind === "binance" ? t("币安 App（Web3 钱包）", "Binance App (Web3 Wallet)") : kind === "okx" ? t("OKX App（Web3 钱包）", "OKX App (Web3 Wallet)") : t("MetaMask App", "MetaMask app")
      const scanLogo = overlay.querySelector(".ppy-qr-scan-logo") as HTMLImageElement
      scanLogo.src = import.meta.env.BASE_URL + info.logo
      scanLogo.alt = `${info.en} logo`
      scanLogo.hidden = false
      ;(overlay.querySelector(".ppy-qr-scan-title") as HTMLElement).textContent = t(`用${info.zh}扫码连接`, `Scan with ${info.en}`)
      ;(overlay.querySelector(".ppy-qr-scan-lead") as HTMLElement).textContent = t(`请打开${appName}的扫一扫，扫描下方二维码，并在手机上确认连接。`, `Scan this QR code with ${appName} and approve on your phone.`)
      scan.setAttribute("data-wallet", kind)
      box.removeAttribute("data-uri")
      box.innerHTML = `<div class="ppy-qr-loading">${t("正在生成二维码…", "Loading…")}</div>`
      status.textContent = t("等待手机钱包扫码确认…", "Waiting for wallet…")
      actions.innerHTML = ""

      let uri = ""
      const alive = () => !settled && mine === attempt
      const showUri = async (link: string) => {
        if (!link || link === uri || !alive()) return
        uri = link
        try {
          const dataUrl = await QRCode.toDataURL(link, { width: 260, margin: 1, errorCorrectionLevel: "M" })
          if (!alive()) return
          box.innerHTML = ""
          const img = document.createElement("img")
          img.src = dataUrl
          img.alt = t("连接钱包二维码", "Wallet connection QR code")
          img.setAttribute("data-testid", "qr-connect-image")
          img.width = 260
          img.height = 260
          box.appendChild(img)
          box.setAttribute("data-uri", link)
        } catch {
          box.textContent = t("二维码生成失败", "Could not draw QR")
        }
        if (isMobile() && !actions.childElementCount) {
          const a = document.createElement("a")
          a.className = "ppy-qr-open"
          a.href = link
          a.target = "_blank"
          a.rel = "noreferrer"
          a.textContent = t(`在本机打开${info.zh}`, `Open ${info.en}`)
          actions.appendChild(a)
        }
      }

      const done = (provider: Eip1193, accounts: string[]) => {
        if (!alive()) return
        settled = true
        remoteProvider = provider
        remoteKind = kind
        flag(kind)
        cleanup()
        resolve(accounts)
      }
      const fail = (reason: unknown) => {
        if (!alive()) return
        const code = (reason as { code?: number })?.code
        status.textContent = code === 4001 ? t("手机上已取消连接，请重新扫码", "Cancelled on the phone") : t("连接失败，请返回重新选择或稍后重试", "Connection failed")
      }

      ;(async () => {
        try {
          if (kind === "metamask") {
            const sdk = await metamaskSdk()
            const provider: Eip1193 = sdk.getProvider()
            provider.on?.("display_uri", (link: string) => { showUri(String(link)) })
            const pending = provider.request({ method: "eth_requestAccounts" }) as Promise<string[]>
            const poll = window.setInterval(() => {
              try { showUri(sdk.getUniversalLink()) } catch { /* not ready */ }
              if (!alive() || uri) window.clearInterval(poll)
            }, 300)
            const accounts = await pending
            window.clearInterval(poll)
            if (!accounts?.[0]) throw new Error("no account")
            done(provider, accounts)
          } else if (kind === "okx") {
            const up = await okx()
            const onUri = (link: string) => { showUri(String(link)) }
            up.on("display_uri", onUri)
            try {
              await up.connect(okxConnectParams())
            } finally {
              up.off?.("display_uri", onUri)
            }
            const accounts: string[] = up.requestAccountsWithNamespace("eip155") ?? []
            if (!accounts?.[0]) throw new Error("no account")
            done(wrapOkx(up), accounts)
          } else {
            const bp = await binance()
            const onUri = (link: string) => { showUri(String(link)) }
            bp.on("uri_ready", onUri)
            let accounts: string[]
            try {
              accounts = await bp.request({ method: "eth_requestAccounts" }) as string[]
            } finally {
              bp.off?.("uri_ready", onUri)
            }
            if (!accounts?.[0]) throw new Error("no account")
            done(bp as Eip1193, accounts)
          }
        } catch (reason) {
          fail(reason)
        }
      })()
    }

    overlay.querySelectorAll<HTMLButtonElement>(".ppy-qr-option").forEach((btn) => {
      btn.addEventListener("click", () => start(btn.getAttribute("data-wallet") as WalletKind))
    })
  })
}
