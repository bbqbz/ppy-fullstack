// Turn wallet / chain / network errors into short messages for the page.
// Raw English errors from ethers or the node (often containing the whole transaction hex) are never shown as-is.

function collect(reason: unknown): { text: string; codes: Array<string | number> } {
  const parts: string[] = []
  const codes: Array<string | number> = []
  const seen = new Set<unknown>()
  const walk = (value: unknown, depth: number) => {
    if (value == null || depth > 5) return
    if (typeof value === "string") { parts.push(value); return }
    if (typeof value === "number") return
    if (typeof value !== "object" || seen.has(value)) return
    seen.add(value)
    const obj = value as Record<string, unknown>
    for (const key of ["shortMessage", "message", "reason", "details"]) {
      if (typeof obj[key] === "string") parts.push(obj[key] as string)
    }
    if (typeof obj.code === "string" || typeof obj.code === "number") codes.push(obj.code as string | number)
    for (const key of ["info", "error", "data", "cause", "originalError"]) walk(obj[key], depth + 1)
  }
  walk(reason, 0)
  if (!parts.length) parts.push(String(reason))
  return { text: parts.join(" | "), codes }
}

const hasChinese = (text: string) => /[\u4e00-\u9fff]/.test(text)

export function friendlyError(reason: unknown, zh: boolean, context: "launch" | "bridge" = "launch"): string {
  const { text, codes } = collect(reason)
  const lower = text.toLowerCase()
  const rejected = codes.includes(4001) || codes.includes("ACTION_REJECTED") || /user rejected|user denied|rejected the request|request rejected|action_rejected/.test(lower)
  if (rejected) return zh ? "已在钱包中取消操作" : "The request was cancelled in the wallet"
  if (codes.includes("INSUFFICIENT_FUNDS") || /insufficient funds|insufficient balance|exceeds balance|insufficient funds for gas/.test(lower)) {
    return zh
      ? (context === "bridge"
        ? "余额不足：抗量子地址或付款地址的余额不够支付这笔交易的金额和手续费。"
        : "余额不足：你的抗量子地址上的 PPY 不够支付这笔交易的手续费。请稍后重试；如果手续费补贴次数已用完，请向该抗量子地址转入少量 PPY。")
      : "Insufficient balance to pay for this transaction and its fee."
  }
  // Messages written by our own pages or returned by our API: keep them when they match the language.
  const own = reason instanceof Error ? reason.message : ""
  if (own && hasChinese(own) && zh && !/insufficient|rejected/i.test(own)) return own
  if (/transaction failed|execution reverted|reverted|call_exception|out of gas|gas required exceeds/.test(lower) || codes.includes("CALL_EXCEPTION")) {
    return zh ? "交易失败：链上执行没有成功，请检查余额和输入后重试。" : "Transaction failed on chain."
  }
  if (/nonce/.test(lower) || codes.includes("NONCE_EXPIRED") || codes.includes("REPLACEMENT_UNDERPRICED")) {
    return zh ? "交易序号冲突，请稍后重试。" : "Transaction nonce conflict. Please retry."
  }
  if (/failed to fetch|network|timeout|timed out|econn|socket|http|rpc error|missing deployment|json|unexpected token|load failed|503|502|504/.test(lower)
    || codes.includes("NETWORK_ERROR") || codes.includes("TIMEOUT") || codes.includes("SERVER_ERROR")) {
    return zh ? "网络错误：连接节点或服务器失败，请检查网络后重试。" : "Network error. Please retry."
  }
  if (/intrinsic gas|gas limit|max fee|fee cap/.test(lower)) {
    return zh ? "交易参数错误，手续费设置不满足链上要求。" : "Transaction fee settings are invalid."
  }
  if (zh) return "操作失败，请稍后重试。"
  return own && !own.startsWith("0x") ? own.slice(0, 200) : "Something went wrong. Please retry."
}
