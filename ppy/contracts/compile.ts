import fs from "node:fs"
import path from "node:path"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"

const require = createRequire(import.meta.url)
const solc = require("solc") as { compile: (input: string, callbacks: { import: (p: string) => { contents?: string; error?: string } }) => string }

const srcDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "src")

export type Artifact = { abi: ethersAbi; bytecode: string }
type ethersAbi = any[]

let cache: Record<string, Artifact> | null = null

export function artifacts(): Record<string, Artifact> {
  if (cache) return cache
  const sources: Record<string, { content: string }> = {}
  for (const file of fs.readdirSync(srcDir)) {
    if (!file.endsWith(".sol")) continue
    sources[file] = { content: fs.readFileSync(path.join(srcDir, file), "utf8") }
  }
  const input = {
    language: "Solidity",
    sources,
    settings: {
      optimizer: { enabled: true, runs: 200 },
      evmVersion: "shanghai",
      outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } },
    },
  }
  const output = JSON.parse(solc.compile(JSON.stringify(input), {
    import: (requested: string) => {
      const file = path.join(srcDir, path.basename(requested))
      if (!fs.existsSync(file)) return { error: "not found: " + requested }
      return { contents: fs.readFileSync(file, "utf8") }
    },
  }))
  const errors = (output.errors ?? []).filter((error: { severity: string }) => error.severity === "error")
  if (errors.length) {
    throw new Error(errors.map((error: { formattedMessage: string }) => error.formattedMessage).join("\n"))
  }
  const compiled: Record<string, Artifact> = {}
  for (const file of Object.values(output.contracts) as Array<Record<string, { abi: ethersAbi; evm: { bytecode: { object: string } } }>>) {
    for (const [name, art] of Object.entries(file)) {
      compiled[name] = { abi: art.abi, bytecode: "0x" + art.evm.bytecode.object }
    }
  }
  cache = compiled
  return compiled
}
