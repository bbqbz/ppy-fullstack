import assert from "node:assert/strict"
import { describe, it, after } from "node:test"
import { ethers } from "ethers"
import { Chain } from "../chain/src/chain.ts"
import { artifacts } from "../contracts/compile.ts"
import {
  ML_DSA_PRECOMPILE_ADDRESS,
  SLH_DSA_PRECOMPILE_ADDRESS,
  PQ_SCHEME_ML_DSA65,
} from "../chain/src/constants.ts"
import { MlDsa65Wallet, SlhDsaWallet, PPY_DEV_KEYS, pqUserOpHash, signPqUserOp } from "../chain/src/keys.ts"
import { encodeMlDsaVerifyInput, encodeSlhDsaVerifyInput, estimateMlDsaGas } from "../chain/src/precompiles.ts"
import { bytesToHex, hexToBytes } from "../chain/src/bytes.ts"

describe("X Layer PQ precompiles + smart account", () => {
  let chain: Chain
  after(() => chain?.stop())

  it("boots PPY with precompiles and secp txs", async () => {
    chain = await Chain.create({ mode: "mldsa", chainId: 323820, blockMs: 0 })
    assert.equal(chain.devs[0].address, ethers.getAddress(ethers.computeAddress(PPY_DEV_KEYS.deployer)))
  })

  it("ML-DSA-65 precompile returns 1 for valid and 0 for invalid", async () => {
    const wallet = MlDsa65Wallet.dev("precompile-ml")
    const msg = new Uint8Array(32).fill(7)
    const sig = wallet.sign(msg)
    assert.equal(estimateMlDsaGas(32), 9006)

    const good = await chain.simulate(chain.devs[0].address, ML_DSA_PRECOMPILE_ADDRESS, 0n, encodeMlDsaVerifyInput(wallet.publicKey, sig, msg), 2_000_000n)
    assert.equal(good.returnData.length, 32)
    assert.equal(good.returnData[31], 1)

    const badSig = new Uint8Array(sig)
    badSig[0] ^= 0xff
    const bad = await chain.simulate(chain.devs[0].address, ML_DSA_PRECOMPILE_ADDRESS, 0n, encodeMlDsaVerifyInput(wallet.publicKey, badSig, msg), 2_000_000n)
    assert.equal(bad.returnData[31], 0)
  })

  it("SLH-DSA-SHA2-128s precompile returns 1 for valid and 0 for invalid", async () => {
    const wallet = SlhDsaWallet.dev("precompile-slh")
    const msg = new Uint8Array(32).fill(9)
    const sig = wallet.sign(msg)
    const good = await chain.simulate(chain.devs[0].address, SLH_DSA_PRECOMPILE_ADDRESS, 0n, encodeSlhDsaVerifyInput(wallet.publicKey, msg, sig), 2_000_000n)
    assert.equal(good.returnData[31], 1)

    const badSig = new Uint8Array(sig)
    badSig[10] ^= 0xff
    const bad = await chain.simulate(chain.devs[0].address, SLH_DSA_PRECOMPILE_ADDRESS, 0n, encodeSlhDsaVerifyInput(wallet.publicKey, msg, badSig), 2_000_000n)
    assert.equal(bad.returnData[31], 0)
  })

  it("PqAccount execute works with ML-DSA-65 via precompile", async () => {
    const compiled = artifacts()
    const deployer = chain.devs[0]
    const factoryHash = await chain.sendFrom(deployer.address, { data: compiled.PqAccountFactory.bytecode })
    const factoryAddr = chain.txs.get(factoryHash)!.contractAddress!
    const factoryIface = new ethers.Interface(compiled.PqAccountFactory.abi)

    const pq = MlDsa65Wallet.dev("smart-alice")
    const salt = ethers.id("ppy-pq-salt-v1")
    const getData = factoryIface.encodeFunctionData("getAddress", [PQ_SCHEME_ML_DSA65, bytesToHex(pq.publicKey), salt])
    const predictedSim = await chain.simulate(deployer.address, factoryAddr, 0n, hexToBytes(getData), 1_000_000n)
    const predicted = ethers.getAddress(factoryIface.decodeFunctionResult("getAddress", bytesToHex(predictedSim.returnData))[0] as string)

    await chain.sendFrom(deployer.address, {
      to: factoryAddr,
      data: factoryIface.encodeFunctionData("createAccount", [PQ_SCHEME_ML_DSA65, bytesToHex(pq.publicKey), salt]),
    })
    await chain.sendFrom(deployer.address, { to: predicted, value: ethers.parseEther("10") })

    const bob = chain.devs.find((d) => d.name === "bob")!.address
    const before = await chain.balanceOf(bob)
    const accountIface = new ethers.Interface(compiled.PqAccount.abi)
    const value = ethers.parseEther("1")
    const innerData = new Uint8Array()
    const hash = pqUserOpHash({ account: predicted, nonce: 0n, to: bob, value, data: innerData, chainId: chain.chainId })
    const signature = signPqUserOp(pq, hash)
    const execData = accountIface.encodeFunctionData("execute", [bob, value, "0x", bytesToHex(signature)])
    const relayer = chain.devs.find((d) => d.name === "relayer")!
    await chain.sendFrom(relayer.address, { to: predicted, data: execData })

    const after = await chain.balanceOf(bob)
    assert.equal(after - before, value)
  })
})
