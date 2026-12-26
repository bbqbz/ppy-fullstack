/**
 * Local devnet parameters for the PPY chain.
 * Chain id 323820 is this devnet only.
 *
 * Transaction signatures on PPY are secp256k1 (type-2). Post-quantum auth uses
 * X Layer-style native verifier precompiles (ML-DSA-65 / SLH-DSA-SHA2-128s)
 * called from smart accounts — not ML-DSA-87 account transactions.
 */
export const PPY_CHAIN_ID = 323820
export const BSC_CHAIN_ID = 97
export const BASE_FEE = 1_000_000_000n
export const DEFAULT_TIP = 1_000_000_000n
export const DEFAULT_MAX_FEE = BASE_FEE + DEFAULT_TIP
export const BLOCK_GAS_LIMIT = 30_000_000n
export const PREFUND = 1_000_000n * 10n ** 18n
export const SIGNING_PREFIX = 0x02

/** Legacy ML-DSA-87 typed-tx (still used by the currently running live node). */
export const TX_TYPE_MLDSA = 0xbb
/** ML-DSA-87 descriptor: type byte 1, two reserved zero bytes. */
export const DESCRIPTOR = Uint8Array.of(0x01, 0x00, 0x00)
/** FIPS 204 context bound into live-node account signatures. */
export const SIGNING_CONTEXT = Uint8Array.of(0x50, 0x50, 0x59) // "PPY"
export const MLDSA87_PK_LEN = 2592
export const MLDSA87_SIG_LEN = 4627

export const ZERO_HASH = "0x" + "00".repeat(32)
export const ZERO_ADDRESS = "0x" + "00".repeat(20)

// ----- X Layer post-quantum verifier precompiles (FIPS 204 / 205, empty context) -----

/** ML-DSA-65 (FIPS 204) verifier — same address as X Layer. */
export const ML_DSA_PRECOMPILE_ADDRESS = "0x786c617965720000000000000000000000000100"
export const ML_DSA65_PK_LEN = 1952
export const ML_DSA65_SK_LEN = 4032
export const ML_DSA65_SIG_LEN = 3309
export const ML_DSA65_SEED_LEN = 32
export const ML_DSA_MIN_INPUT_LEN = ML_DSA65_PK_LEN + ML_DSA65_SIG_LEN // 5261
export const ML_DSA_BASE_GAS = 9000
export const ML_DSA_GAS_PER_WORD = 6

/** SLH-DSA-SHA2-128s (FIPS 205) verifier — same address as X Layer. */
export const SLH_DSA_PRECOMPILE_ADDRESS = "0x786c617965720000000000000000000000000101"
export const SLH_DSA_PK_LEN = 32
export const SLH_DSA_SK_LEN = 64
export const SLH_DSA_MSG_LEN = 32
export const SLH_DSA_SEED_LEN = 48
export const SLH_DSA_SIG_LEN = 7856
export const SLH_DSA_INPUT_LEN = SLH_DSA_PK_LEN + SLH_DSA_MSG_LEN + SLH_DSA_SIG_LEN // 7920
export const SLH_DSA_PRECOMPILE_GAS = 30_000

/** Smart-account scheme tags stored on-chain. */
export const PQ_SCHEME_ML_DSA65 = 1
export const PQ_SCHEME_SLH_DSA = 2
