import { Address } from "@ethereumjs/util"
import { EvmError, EVMErrorMessage } from "@ethereumjs/evm"
import type { ExecResult, PrecompileInput } from "@ethereumjs/evm"
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa"
import { slh_dsa_sha2_128s } from "@noble/post-quantum/slh-dsa"
import {
  ML_DSA_PRECOMPILE_ADDRESS,
  ML_DSA65_PK_LEN,
  ML_DSA65_SIG_LEN,
  ML_DSA_BASE_GAS,
  ML_DSA_GAS_PER_WORD,
  SLH_DSA_PRECOMPILE_ADDRESS,
  SLH_DSA_PK_LEN,
  SLH_DSA_MSG_LEN,
  SLH_DSA_SIG_LEN,
  SLH_DSA_INPUT_LEN,
  SLH_DSA_PRECOMPILE_GAS,
} from "./constants.ts"

/** Empty FIPS context — matches X Layer pure Verify. */
const EMPTY_CTX = new Uint8Array()

function oogResult(gasLimit: bigint): ExecResult {
  return {
    returnValue: new Uint8Array(0),
    executionGasUsed: gasLimit,
    exceptionError: new EvmError(EVMErrorMessage.OUT_OF_GAS),
  }
}

function resultWord(ok: boolean): Uint8Array {
  const out = new Uint8Array(32)
  if (ok) out[31] = 0x01
  return out
}

function mlDsaGas(msgLen: number): bigint {
  return BigInt(ML_DSA_BASE_GAS + ML_DSA_GAS_PER_WORD * Math.ceil(msgLen / 32))
}

/**
 * X Layer ML-DSA-65 verifier precompile.
 * Input: pk(1952) || sig(3309) || msg
 * Output: 32-byte word, last byte 0x01 valid / 0x00 invalid
 * Gas: 9000 + 6 * ceil(msgLen/32); never reverts (OOG only)
 */
export function precompileMlDsa65(opts: PrecompileInput): ExecResult {
  const data = opts.data
  const minLen = ML_DSA65_PK_LEN + ML_DSA65_SIG_LEN
  const msgLen = data.length >= minLen ? data.length - minLen : 0
  const gasUsed = mlDsaGas(Math.max(0, msgLen))
  if (opts.gasLimit < gasUsed) return oogResult(opts.gasLimit)

  if (data.length < minLen) {
    return { executionGasUsed: gasUsed, returnValue: resultWord(false) }
  }
  const pk = data.subarray(0, ML_DSA65_PK_LEN)
  const sig = data.subarray(ML_DSA65_PK_LEN, ML_DSA65_PK_LEN + ML_DSA65_SIG_LEN)
  const msg = data.subarray(ML_DSA65_PK_LEN + ML_DSA65_SIG_LEN)
  let ok = false
  try {
    ok = ml_dsa65.verify(pk, msg, sig, EMPTY_CTX)
  } catch {
    ok = false
  }
  return { executionGasUsed: gasUsed, returnValue: resultWord(ok) }
}

/**
 * X Layer SLH-DSA-SHA2-128s verifier precompile.
 * Input: pk(32) || msg(32) || sig(7856) = 7920 bytes
 * Output: 32-byte word, last byte 0x01 / 0x00
 * Gas: flat 30000; never reverts (OOG only)
 */
export function precompileSlhDsa(opts: PrecompileInput): ExecResult {
  const gasUsed = BigInt(SLH_DSA_PRECOMPILE_GAS)
  if (opts.gasLimit < gasUsed) return oogResult(opts.gasLimit)

  const data = opts.data
  if (data.length !== SLH_DSA_INPUT_LEN) {
    return { executionGasUsed: gasUsed, returnValue: resultWord(false) }
  }
  const pk = data.subarray(0, SLH_DSA_PK_LEN)
  const msg = data.subarray(SLH_DSA_PK_LEN, SLH_DSA_PK_LEN + SLH_DSA_MSG_LEN)
  const sig = data.subarray(SLH_DSA_PK_LEN + SLH_DSA_MSG_LEN)
  let ok = false
  try {
    ok = slh_dsa_sha2_128s.verify(pk, msg, sig)
  } catch {
    ok = false
  }
  return { executionGasUsed: gasUsed, returnValue: resultWord(ok) }
}

export function ppyCustomPrecompiles() {
  return [
    {
      address: Address.fromString(ML_DSA_PRECOMPILE_ADDRESS),
      function: precompileMlDsa65,
    },
    {
      address: Address.fromString(SLH_DSA_PRECOMPILE_ADDRESS),
      function: precompileSlhDsa,
    },
  ]
}

export function encodeMlDsaVerifyInput(pk: Uint8Array, sig: Uint8Array, msg: Uint8Array): Uint8Array {
  const out = new Uint8Array(pk.length + sig.length + msg.length)
  out.set(pk, 0)
  out.set(sig, pk.length)
  out.set(msg, pk.length + sig.length)
  return out
}

export function encodeSlhDsaVerifyInput(pk: Uint8Array, msg: Uint8Array, sig: Uint8Array): Uint8Array {
  if (pk.length !== SLH_DSA_PK_LEN || msg.length !== SLH_DSA_MSG_LEN || sig.length !== SLH_DSA_SIG_LEN) {
    throw new Error("SLH-DSA encode length")
  }
  const out = new Uint8Array(SLH_DSA_INPUT_LEN)
  out.set(pk, 0)
  out.set(msg, SLH_DSA_PK_LEN)
  out.set(sig, SLH_DSA_PK_LEN + SLH_DSA_MSG_LEN)
  return out
}

export function estimateMlDsaGas(msgLen: number): number {
  return ML_DSA_BASE_GAS + ML_DSA_GAS_PER_WORD * Math.ceil(msgLen / 32)
}
