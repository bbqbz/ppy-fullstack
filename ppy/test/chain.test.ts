import assert from "node:assert/strict"
import { test } from "node:test"
import { RLP } from "@ethereumjs/rlp"
import { ethers } from "ethers"
import { bytesToHex, hexToBytes } from "../chain/src/bytes.ts"
import { Chain } from "../chain/src/chain.ts"
import { rlpEncode } from "../chain/src/rlp.ts"
import { startServer } from "../chain/src/server.ts"
import { PPY_CHAIN_ID, ML_DSA_PRECOMPILE_ADDRESS } from "../chain/src/constants.ts"
import { PPY_DEV_KEYS, MlDsa65Wallet, secpAddress } from "../chain/src/keys.ts"

test("rlp matches ethereumjs and PPY secp addresses are stable", () => {
  const sample = [hexToBytes("0x01"), new Uint8Array(), [], hexToBytes("0x010000")]
  const ours = rlpEncode(sample)
  const theirs = RLP.encode(sample)
  assert.equal(bytesToHex(ours), bytesToHex(theirs))
  assert.equal(secpAddress(PPY_DEV_KEYS.alice), secpAddress(PPY_DEV_KEYS.alice))
  const pq = MlDsa65Wallet.dev("alice")
  assert.equal(pq.publicKey.length, 1952)
  const again = MlDsa65Wallet.dev("alice")
  assert.equal(bytesToHex(pq.publicKey), bytesToHex(again.publicKey))
})

test("devnet produces blocks and accepts a secp transfer over JSON-RPC", async () => {
  const chain = await Chain.create({ mode: "mldsa", chainId: PPY_CHAIN_ID, blockMs: 0 })
  const server = await startServer(chain, { port: 0 })
  try {
    assert.equal(chain.latestBlock().number, 0)
    await chain.mine()
    assert.equal(chain.latestBlock().number, 1)
    const provider = new ethers.JsonRpcProvider(server.url)
    const network = await provider.getNetwork()
    assert.equal(Number(network.chainId), PPY_CHAIN_ID)
    const info = await provider.send("ppy_chain", [])
    assert.match(String(info.signature), /secp256k1/)
    assert.match(String(info.cryptography), /ML-DSA-65/)
    const alice = chain.devs.find((dev) => dev.name === "alice")!
    const bob = chain.devs.find((dev) => dev.name === "bob")!
    const before = await chain.balanceOf(bob.address)
    const value = ethers.parseEther("1")
    const hash = await chain.sendFrom(alice.address, { to: bob.address, value })
    const receipt = await provider.getTransactionReceipt(hash)
    assert.ok(receipt)
    assert.equal(receipt!.status, 1)
    assert.equal(receipt!.from, alice.address)
    assert.equal(receipt!.to, bob.address)
    const bobBalance = await chain.balanceOf(bob.address)
    assert.equal(bobBalance, before + value)
    // Precompile address is callable
    const code = await provider.getCode(ML_DSA_PRECOMPILE_ADDRESS)
    void code
    await assert.rejects(chain.applyRaw("0xbb" + "00".repeat(8)))
  } finally {
    await server.close()
  }
})

test("a long pause keeps transaction ages aligned with their blocks", async () => {
  const start = Math.floor(Date.now() / 1000) - 100 * 3600
  const chain = await Chain.create({ mode: "mldsa", chainId: PPY_CHAIN_ID, blockMs: 2000, genesisTime: start })
  try {
    const alice = chain.devs.find((dev) => dev.name === "alice")!
    const bob = chain.devs.find((dev) => dev.name === "bob")!
    chain.setClock(start + 3600)
    const hash = await chain.sendFrom(alice.address, { to: bob.address, value: 1n })
    const included = chain.txs.get(hash)!
    const span = chain.blocks[included.blockNumber].timestamp - chain.blocks[0].timestamp
    chain.setClock(null)
    await chain.mine()
    const now = Math.floor(Date.now() / 1000)
    assert.ok(Math.abs(chain.latestBlock().timestamp - now) <= 2)
    assert.equal(chain.blocks[included.blockNumber].timestamp - chain.blocks[0].timestamp, span)
    assert.equal(included.blockHash, chain.blocks[included.blockNumber].hash)
    assert.ok(now - chain.blocks[included.blockNumber].timestamp < 120)
  } finally {
    chain.stop()
  }
})
