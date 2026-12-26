import fs from "node:fs"
import { PPY_DEV_KEYS } from "../../chain/src/keys.ts"
import { relayOnce } from "./relay.ts"

const file = process.argv.includes("--file")
  ? process.argv[process.argv.indexOf("--file") + 1]
  : "deployments/local.json"
const once = process.argv.includes("--once")
const deployment = JSON.parse(fs.readFileSync(file, "utf8")) as {
  bscRpc: string
  ppyRpc: string
  lock: string
  bbnb: string
}

const accounts = await fetch(deployment.bscRpc, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ppy_devAccounts", params: [] }),
}).then((response) => response.json()) as { result: { accounts: Array<{ name: string; privateKey: string | null }> } }
const bscKey = accounts.result.accounts.find((account) => account.name === "relayer")?.privateKey ?? ""
if (!bscKey) throw new Error("BSC relayer key missing")

const seen = new Set<string>()
const ppyKey = PPY_DEV_KEYS.relayer

async function tick() {
  const result = await relayOnce({
    bscRpc: deployment.bscRpc,
    ppyRpc: deployment.ppyRpc,
    lock: deployment.lock,
    bbnb: deployment.bbnb,
    bscKey,
    ppyKey,
    seen,
  })
  if (result.minted || result.released) {
    console.log(`[relayer] minted ${result.minted}, released ${result.released}`)
  }
}

if (once) {
  await tick()
} else {
  console.log("[relayer] watching BSC locks and PPY burns")
  for (;;) {
    try {
      await tick()
    } catch (error) {
      console.error("[relayer]", error instanceof Error ? error.message : error)
    }
    await new Promise((resolve) => setTimeout(resolve, 1000))
  }
}
