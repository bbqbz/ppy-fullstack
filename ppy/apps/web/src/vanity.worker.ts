import { ethers } from "ethers"

// Runs the 7777 suffix search off the UI thread.
self.onmessage = (event: MessageEvent<{ factory: string; initHash: string }>) => {
  const { factory, initHash } = event.data
  const buf = ethers.getBytes(ethers.concat(["0xff", factory, new Uint8Array(32), initHash]))
  crypto.getRandomValues(buf.subarray(21, 53))
  let tries = 0
  for (;;) {
    buf[49] = (tries >>> 24) & 0xff
    buf[50] = (tries >>> 16) & 0xff
    buf[51] = (tries >>> 8) & 0xff
    buf[52] = tries & 0xff
    const hash = ethers.keccak256(buf)
    tries++
    if (hash.endsWith("7777")) {
      const salt = ethers.hexlify(buf.subarray(21, 53))
      const address = ethers.getAddress("0x" + hash.slice(26))
      ;(self as unknown as Worker).postMessage({ salt, address, tries })
      return
    }
    if (tries > 5_000_000) {
      ;(self as unknown as Worker).postMessage(null)
      return
    }
  }
}
