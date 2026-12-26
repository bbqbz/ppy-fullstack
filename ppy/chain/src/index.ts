import { Chain, type ChainMode } from "./chain.ts"
import { startServer } from "./server.ts"

const args = process.argv.slice(2)

function flag(name: string, fallback: string): string {
  const index = args.indexOf(`--${name}`)
  if (index === -1 || !args[index + 1]) return fallback
  return args[index + 1]
}

const mode = flag("mode", "mldsa") as ChainMode
if (mode !== "mldsa" && mode !== "secp") throw new Error("--mode must be mldsa or secp")
const chainId = Number(flag("chain-id", mode === "mldsa" ? "323820" : "97"))
const port = Number(flag("port", mode === "mldsa" ? "8545" : "8546"))
const host = flag("host", "127.0.0.1")
const blockMs = Number(flag("block-ms", "2000"))
const genesisFlag = flag("genesis-time", "")
const genesisTime = genesisFlag ? Number(genesisFlag) : undefined

const chain = await Chain.create({ mode, chainId, blockMs, genesisTime })
const claimsFile = process.env.PPY_CLAIMS_FILE || ""
if (claimsFile && mode === "mldsa") {
  const replay = await chain.replayClaimsFromFile(claimsFile)
  console.log(`claims replay from ${claimsFile}: replayed=${replay.replayed} skipped=${replay.skipped}`)
}
const server = await startServer(chain, { port, host })
console.log(`${chain.name}  http://${host}:${server.port}  chainId=${chain.chainId}  ${chain.symbol}`)
console.log(`signature=${chain.mode === "mldsa" ? "secp256k1 + ML-DSA-65/SLH-DSA precompiles" : "secp256k1"}  consensus=dev-seal`)
for (const dev of chain.devs) console.log(`  ${dev.name.padEnd(10)} ${dev.address}`)
console.log("开发账户密钥可通过 ppy_devAccounts 读取，仅限本地开发网。")

async function shutdown() {
  await server.close()
  process.exit(0)
}
process.on("SIGINT", () => void shutdown())
process.on("SIGTERM", () => void shutdown())
