/**
 * Local devnet parameters for the PPY chain.
 * Chain id 323820 is this devnet only.
 */
export const PPY_CHAIN_ID = 323820
export const BSC_CHAIN_ID = 97
export const BASE_FEE = 1_000_000_000n
export const DEFAULT_TIP = 1_000_000_000n
export const DEFAULT_MAX_FEE = BASE_FEE + DEFAULT_TIP
export const BLOCK_GAS_LIMIT = 30_000_000n
export const PREFUND = 1_000_000n * 10n ** 18n
export const TX_TYPE_MLDSA = 0xbb
export const SIGNING_PREFIX = 0x02

/** ML-DSA-87 descriptor: type byte 1, two reserved zero bytes. */
export const DESCRIPTOR = Uint8Array.of(0x01, 0x00, 0x00)
/** FIPS 204 context bound into every PPY account signature. */
export const SIGNING_CONTEXT = Uint8Array.of(0x50, 0x50, 0x59) // "PPY"

export const MLDSA87_PK_LEN = 2592
export const MLDSA87_SIG_LEN = 4627

export const ZERO_HASH = "0x" + "00".repeat(32)
export const ZERO_ADDRESS = "0x" + "00".repeat(20)
