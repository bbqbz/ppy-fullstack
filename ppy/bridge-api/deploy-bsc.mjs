import fs from "node:fs"
import { ethers } from "ethers"
const artifacts = () => JSON.parse(fs.readFileSync("/opt/ppy/bridge-api/erc20-artifacts.json", "utf8"))

const BSC = "http://127.0.0.1:8546"
async function rpc(url, method, params = []) {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })
  const body = await res.json()
  if (body.error) throw new Error(body.error.message)
  return body.result
}
const accounts = (await rpc(BSC, "ppy_devAccounts")).accounts
const deployer = accounts.find((a) => a.name === "deployer").address
const art = artifacts()

async function deploy(name, args) {
  const factory = new ethers.ContractFactory(art[name].abi, art[name].bytecode)
  const tx = await factory.getDeployTransaction(...args)
  const hash = await rpc(BSC, "eth_sendTransaction", [{ from: deployer, data: tx.data, gas: "0x500000" }])
  for (let i = 0; i < 60; i++) {
    const r = await rpc(BSC, "eth_getTransactionReceipt", [hash])
    if (r) { if (BigInt(r.status) !== 1n) throw new Error(name + " deploy failed"); return { address: ethers.getAddress(r.contractAddress), hash } }
    await new Promise((ok) => setTimeout(ok, 500))
  }
  throw new Error("timeout")
}
async function send(to, data) {
  const hash = await rpc(BSC, "eth_sendTransaction", [{ from: deployer, to, data }])
  for (let i = 0; i < 60; i++) {
    const r = await rpc(BSC, "eth_getTransactionReceipt", [hash])
    if (r) { if (BigInt(r.status) !== 1n) throw new Error("tx failed"); return hash }
    await new Promise((ok) => setTimeout(ok, 500))
  }
  throw new Error("timeout")
}

const out = "/opt/ppy/bridge-api/erc20-deploy.json"
if (fs.existsSync(out)) { console.log("already deployed", fs.readFileSync(out, "utf8")); process.exit(0) }
const lock = await deploy("TokenLock", [deployer])
const token = await deploy("TestERC20", ["测试跨链代币", "TBRG", 18, ethers.parseEther("1000000")])
const erc = new ethers.Interface(art.TestERC20.abi)
const approveTx = await send(token.address, erc.encodeFunctionData("approve", [lock.address, ethers.MaxUint256]))
const result = { tokenLock: lock.address, tokenLockTx: lock.hash, testToken: token.address, testTokenTx: token.hash, approveTx, name: "测试跨链代币", symbol: "TBRG", decimals: 18, deployer }
fs.writeFileSync(out, JSON.stringify(result, null, 2))
console.log(JSON.stringify(result, null, 2))
