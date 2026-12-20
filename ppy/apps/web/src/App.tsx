import { useEffect, useState } from "react"
import { Bridge } from "./bridge"
import { Explorer } from "./explorer"
import { Launchpad } from "./launchpad"
import { devAccounts, loadDeployment, short, type Deployment } from "./net"

export type Wallet = { ppyAddress: string; ppySeed: string; bscAddress: string; bscKey: string }

function usePath() {
  const [path, setPath] = useState(location.pathname)
  useEffect(() => {
    const onPop = () => setPath(location.pathname)
    window.addEventListener("popstate", onPop)
    return () => window.removeEventListener("popstate", onPop)
  }, [])
  return path
}

export function useChainApp() {
  const [deployment, setDeployment] = useState<Deployment | null>(null)
  const [wallet, setWallet] = useState<Wallet | null>(null)
  const [error, setError] = useState("")
  useEffect(() => {
    loadDeployment().then(setDeployment).catch(() => setError("部署信息还没就绪"))
  }, [])
  async function connect() {
    if (!deployment) return
    const [ppy, bsc] = await Promise.all([devAccounts(deployment.ppyRpc), devAccounts(deployment.bscRpc)])
    const alicePpy = ppy.find((account) => account.name === "alice")
    const aliceBsc = bsc.find((account) => account.name === "alice")
    if (!alicePpy?.seedHex || !aliceBsc?.privateKey) throw new Error("dev account")
    setWallet({
      ppyAddress: alicePpy.address,
      ppySeed: alicePpy.seedHex,
      bscAddress: aliceBsc.address,
      bscKey: aliceBsc.privateKey,
    })
  }
  return { deployment, wallet, error, connect, disconnect: () => setWallet(null) }
}

export function App() {
  const path = usePath()
  if (path.startsWith("/explorer")) return <ExplorerPage path={path} />
  if (path.startsWith("/bridge")) return <BridgePage />
  if (path.startsWith("/launch")) return <LaunchPage path={path} />
  return <GoExplorer />
}

function GoExplorer() {
  useEffect(() => { location.replace("/explorer") }, [])
  return null
}

function ExplorerPage({ path }: { path: string }) {
  const app = useChainApp()
  if (!app.deployment) return <p className="ex-root" style={{ padding: 24 }}>{app.error || "…"}</p>
  return <Explorer lang="zh" deployment={app.deployment} route={path} go={(next) => { location.href = next }} />
}

function BridgePage() {
  const app = useChainApp()
  if (!app.deployment) return <p className="br-root" style={{ padding: 24 }}>{app.error || "…"}</p>
  return <Bridge lang="zh" deployment={app.deployment} wallet={app.wallet} connect={app.connect} disconnect={app.disconnect} address={app.wallet ? short(app.wallet.ppyAddress) : ""} />
}

function LaunchPage({ path }: { path: string }) {
  const app = useChainApp()
  const token = path.startsWith("/launch/") ? decodeURIComponent(path.slice("/launch/".length)) : undefined
  if (!app.deployment) return <p className="lp-root" style={{ padding: 24 }}>{app.error || "…"}</p>
  return <Launchpad lang="zh" deployment={app.deployment} wallet={app.wallet} token={token} connect={app.connect} disconnect={app.disconnect} address={app.wallet ? short(app.wallet.ppyAddress) : ""} />
}
