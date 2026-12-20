import assert from "node:assert/strict"
import { test } from "node:test"
import { RLP } from "@ethereumjs/rlp"
import { ethers } from "ethers"
import { bytesToHex, hexToBytes } from "../chain/src/bytes.ts"
import { Chain } from "../chain/src/chain.ts"
import { mldsaSigningHash } from "../chain/src/codec.ts"
import { MldsaWallet, verifyMldsa } from "../chain/src/keys.ts"
import { rlpEncode } from "../chain/src/rlp.ts"
import { startServer } from "../chain/src/server.ts"
import { PPY_CHAIN_ID } from "../chain/src/constants.ts"

test("rlp matches ethereumjs and ML-DSA addresses are stable", () => {
  const sample = [hexToBytes("0x01"), new Uint8Array(), [], hexToBytes("0x010000")]
  const ours = rlpEncode(sample)
  const theirs = RLP.encode(sample)
  assert.equal(bytesToHex(ours), bytesToHex(theirs))
  const alice = MldsaWallet.dev("alice")
  const again = MldsaWallet.dev("alice")
  assert.equal(alice.address, again.address)
  assert.equal(alice.publicKey.length, 2592)
  const message = new Uint8Array(32).fill(7)
  const sig = (alice as unknown as { secretKey: Uint8Array }).secretKey
  void sig
  const raw = alice.signTx({
    chainId: BigInt(PPY_CHAIN_ID),
    nonce: 0n,
    maxPriorityFeePerGas: 1n,
    maxFeePerGas: 2n,
    gasLimit: 21000n,
    to: again.address,
    value: 1n,
    data: new Uint8Array(),
  })
  assert.equal(raw.slice(0, 4), "0xbb")
  const hash = mldsaSigningHash({
    chainId: BigInt(PPY_CHAIN_ID),
    nonce: 0n,
    maxPriorityFeePerGas: 1n,
    maxFeePerGas: 2n,
    gasLimit: 21000n,
    to: again.address,
    value: 1n,
    data: new Uint8Array(),
  })
  assert.equal(hash.length, 32)
  const other = mldsaSigningHash({
    chainId: 1n,
    nonce: 0n,
    maxPriorityFeePerGas: 1n,
    maxFeePerGas: 2n,
    gasLimit: 21000n,
    to: again.address,
    value: 1n,
    data: new Uint8Array(),
  })
  assert.notEqual(bytesToHex(hash), bytesToHex(other))
  assert.equal(verifyMldsa(new Uint8Array(32), new Uint8Array(4627), alice.publicKey), false)
})

test("devnet produces blocks and accepts an ML-DSA transfer over JSON-RPC", async () => {
  const chain = await Chain.create({ mode: "mldsa", chainId: PPY_CHAIN_ID, blockMs: 0 })
  const server = await startServer(chain, { port: 0 })
  try {
    assert.equal(chain.latestBlock().number, 0)
    await chain.mine()
    assert.equal(chain.latestBlock().number, 1)
    const provider = new ethers.JsonRpcProvider(server.url)
    const network = await provider.getNetwork()
    assert.equal(Number(network.chainId), PPY_CHAIN_ID)
    const alice = chain.devs.find((dev) => dev.name === "alice")!
    const bob = chain.devs.find((dev) => dev.name === "bob")!
    const before = await provider.getBalance(alice.address)
    assert.ok(before > 0n)
    const value = ethers.parseEther("1")
    const hash = await chain.rpc("eth_sendTransaction", [{
      from: alice.address,
      to: bob.address,
      value: ethers.toQuantity(value),
    }]) as string
    const receipt = await provider.getTransactionReceipt(hash)
    assert.ok(receipt)
    assert.equal(receipt.status, 1)
    assert.equal(receipt.from, alice.address)
    assert.equal(receipt.to, bob.address)
    const bobBalance = await provider.getBalance(bob.address)
    assert.equal(bobBalance, before + value)
    const tx = await provider.getTransaction(hash)
    assert.equal(tx?.hash, hash)
    const block = await provider.getBlock(receipt.blockNumber)
    assert.ok(block)
    assert.equal(block?.transactions.includes(hash), true)
    await assert.rejects(chain.applyRaw("0x7a" + "00".repeat(8)))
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
