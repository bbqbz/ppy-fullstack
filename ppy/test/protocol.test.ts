import assert from "node:assert/strict"
import { test } from "node:test"
import { ethers } from "ethers"
import { Chain } from "../chain/src/chain.ts"
import { BSC_CHAIN_ID, PPY_CHAIN_ID } from "../chain/src/constants.ts"
import { artifacts } from "../contracts/compile.ts"
import { relayOnce } from "../relayer/src/relay.ts"
import { startServer } from "../chain/src/server.ts"

const compiled = artifacts()

async function deploy(chain: Chain, from: string, name: string, args: unknown[] = [], value = 0n): Promise<string> {
  const art = compiled[name]
  const data = art.bytecode + new ethers.Interface(art.abi).encodeDeploy(args).slice(2)
  const hash = await chain.sendFrom(from, { to: null, data, value })
  const tx = chain.txs.get(hash)
  assert.ok(tx, "missing tx")
  assert.equal(tx.status, 1, `${name} deploy reverted`)
  assert.ok(tx.contractAddress)
  return tx.contractAddress
}

async function send(chain: Chain, from: string, to: string, abi: ethers.InterfaceAbi, method: string, args: unknown[], value = 0n) {
  const data = new ethers.Interface(abi).encodeFunctionData(method, args)
  const hash = await chain.sendFrom(from, { to, data, value })
  const tx = chain.txs.get(hash)
  assert.ok(tx)
  assert.equal(tx.status, 1, `${method} reverted`)
  return tx
}

async function read(chain: Chain, to: string, abi: ethers.InterfaceAbi, method: string, args: unknown[] = []) {
  const data = new ethers.Interface(abi).encodeFunctionData(method, args)
  const raw = await chain.rpc("eth_call", [{ to, data }]) as string
  return new ethers.Interface(abi).decodeFunctionResult(method, raw)
}

test("contract deploy, call, and logs round-trip", async () => {
  const chain = await Chain.create({ mode: "mldsa", chainId: PPY_CHAIN_ID, blockMs: 0 })
  const alice = chain.devs.find((dev) => dev.name === "alice")!
  const store = await deploy(chain, alice.address, "Store")
  await send(chain, alice.address, store, compiled.Store.abi, "set", [42n])
  const value = await read(chain, store, compiled.Store.abi, "value")
  assert.equal(value[0], 42n)
  const setTopic = ethers.id("Set(uint256)")
  const logs = await chain.rpc("eth_getLogs", [{ address: store, topics: [setTopic], fromBlock: "0x0", toBlock: "latest" }]) as Array<{ data: string }>
  assert.equal(logs.length, 1)
  assert.equal(BigInt(logs[0].data), 42n)
  chain.stop()
})

test("BSC BNB locks, mints bBNB, burns, and releases", async () => {
  const bsc = await Chain.create({ mode: "secp", chainId: BSC_CHAIN_ID, blockMs: 0 })
  const ppy = await Chain.create({ mode: "mldsa", chainId: PPY_CHAIN_ID, blockMs: 0 })
  const bscServer = await startServer(bsc, { port: 0 })
  const ppyServer = await startServer(ppy, { port: 0 })
  try {
    const bscRelayer = bsc.devs.find((dev) => dev.name === "relayer")!
    const ppyRelayer = ppy.devs.find((dev) => dev.name === "relayer")!
    const bscAlice = bsc.devs.find((dev) => dev.name === "alice")!
    const ppyAlice = ppy.devs.find((dev) => dev.name === "alice")!
    const lock = await deploy(bsc, bscRelayer.address, "BnbLock", [bscRelayer.address])
    const bbnb = await deploy(ppy, ppyRelayer.address, "Bbnb", [ppyRelayer.address])
    const amount = ethers.parseEther("1")
    const half = ethers.parseEther("0.4")
    await send(bsc, bscAlice.address, lock, compiled.BnbLock.abi, "lock", [ppyAlice.address], amount)
    const first = await relayOnce({
      bscRpc: bscServer.url,
      ppyRpc: ppyServer.url,
      lock,
      bbnb,
      bscKey: bscRelayer.privateKey!,
      ppyKey: ppyRelayer.privateKey!,
    })
    assert.equal(first.minted, 1)
    const balance = await read(ppy, bbnb, compiled.Bbnb.abi, "balanceOf", [ppyAlice.address])
    assert.equal(balance[0], amount)
    const again = await relayOnce({
      bscRpc: bscServer.url,
      ppyRpc: ppyServer.url,
      lock,
      bbnb,
      bscKey: bscRelayer.privateKey!,
      ppyKey: ppyRelayer.privateKey!,
    })
    assert.equal(again.minted, 0)
    const bscBefore = await bsc.balanceOf(bscAlice.address)
    await send(ppy, ppyAlice.address, bbnb, compiled.Bbnb.abi, "burn", [half, bscAlice.address])
    const released = await relayOnce({
      bscRpc: bscServer.url,
      ppyRpc: ppyServer.url,
      lock,
      bbnb,
      bscKey: bscRelayer.privateKey!,
      ppyKey: ppyRelayer.privateKey!,
    })
    assert.equal(released.released, 1)
    const left = await read(ppy, bbnb, compiled.Bbnb.abi, "balanceOf", [ppyAlice.address])
    assert.equal(left[0], amount - half)
    const bscAfter = await bsc.balanceOf(bscAlice.address)
    assert.equal(bscAfter - bscBefore, half)
  } finally {
    await bscServer.close()
    await ppyServer.close()
  }
})

test("launchpad creates a meme, trades the curve, and graduates into the pool", async () => {
  const chain = await Chain.create({ mode: "mldsa", chainId: PPY_CHAIN_ID, blockMs: 0 })
  const alice = chain.devs.find((dev) => dev.name === "alice")!
  const threshold = ethers.parseEther("10")
  const factory = await deploy(chain, alice.address, "LaunchFactory", [threshold])
  const created = await send(chain, alice.address, factory, compiled.LaunchFactory.abi, "createToken", [
    "量子狗",
    "ROAST",
    "本地开发网的测试狗",
    "",
    "https://t.me/qdog",
    "https://x.com/qdog",
    "https://ppy.local",
  ])
  const topic = ethers.id("Created(address,address,string,string)")
  const createdLog = created.logs.find((log) => log.topics[0] === topic)
  assert.ok(createdLog)
  const token = ethers.getAddress("0x" + createdLog.topics[1].slice(-40))
  const name = await read(chain, token, compiled.MemeToken.abi, "name")
  assert.equal(name[0], "量子狗")

  await send(chain, alice.address, factory, compiled.LaunchFactory.abi, "buy", [token], ethers.parseEther("1"))
  const bought = await read(chain, token, compiled.MemeToken.abi, "balanceOf", [alice.address])
  assert.ok(bought[0] > 0n)
  const halfTokens = bought[0] / 2n
  await send(chain, alice.address, factory, compiled.LaunchFactory.abi, "sell", [token, halfTokens])
  const afterSell = await read(chain, token, compiled.MemeToken.abi, "balanceOf", [alice.address])
  assert.ok(afterSell[0] < bought[0])

  await send(chain, alice.address, factory, compiled.LaunchFactory.abi, "buy", [token], ethers.parseEther("10"))
  const curve = await read(chain, factory, compiled.LaunchFactory.abi, "curves", [token])
  assert.equal(curve[3], true)
  const pair = String(curve[4])
  assert.notEqual(pair, ethers.ZeroAddress)
  await assert.rejects(send(chain, alice.address, factory, compiled.LaunchFactory.abi, "buy", [token], 1n))

  const before = BigInt(afterSell[0])
  await send(chain, alice.address, pair, compiled.MiniPair.abi, "buy", [], ethers.parseEther("0.2"))
  const afterAmm = await read(chain, token, compiled.MemeToken.abi, "balanceOf", [alice.address])
  const afterBal = BigInt(afterAmm[0])
  assert.ok(afterBal > before)
  const sellAmt = (afterBal - before) / 2n
  await send(chain, alice.address, token, compiled.MemeToken.abi, "approve", [pair, sellAmt])
  await send(chain, alice.address, pair, compiled.MiniPair.abi, "sell", [sellAmt])
  const holders = await chain.rpc("ppy_getToken", [token]) as { symbol: string; holders: Array<{ balance: string }> }
  assert.equal(holders.symbol, "ROAST")
  assert.ok(holders.holders.length >= 1)
  chain.stop()
})
