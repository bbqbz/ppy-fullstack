export type Lang = "zh" | "en"

const zh = {
  scan: "PPY 浏览器",
  bridge: "跨链桥",
  launch: "迷因发射台",
  connect: "连接钱包",
  connected: "已连接",
  disconnect: "断开",
  search: "搜索区块高度、交易哈希或地址",
  latestBlocks: "最新区块",
  latestTxs: "最新交易",
  height: "区块高度",
  txs: "交易数",
  addresses: "地址数",
  gas: "Gas 价格",
  block: "区块",
  tx: "交易",
  address: "地址",
  token: "代币",
  from: "发送方",
  to: "接收方",
  value: "金额",
  time: "时间",
  miner: "出块",
  status: "状态",
  success: "成功",
  fail: "失败",
  balance: "余额",
  nonce: "序号",
  holdings: "代币持仓",
  history: "交易记录",
  holders: "持有人",
  empty: "暂无数据",
  back: "返回",
  blocks: "区块列表",
  allTx: "交易列表",
  lang: "EN",
  devWarning: "本地开发网，页面里的账户密钥是公开的。",
}

const en: typeof zh = {
  scan: "PPY Scan",
  bridge: "Bridge",
  launch: "Meme launchpad",
  connect: "Connect wallet",
  connected: "Connected",
  disconnect: "Disconnect",
  search: "Search block, transaction hash, or address",
  latestBlocks: "Latest blocks",
  latestTxs: "Latest transactions",
  height: "Block height",
  txs: "Transactions",
  addresses: "Addresses",
  gas: "Gas price",
  block: "Block",
  tx: "Transaction",
  address: "Address",
  token: "Token",
  from: "From",
  to: "To",
  value: "Value",
  time: "Time",
  miner: "Miner",
  status: "Status",
  success: "Success",
  fail: "Failed",
  balance: "Balance",
  nonce: "Nonce",
  holdings: "Token holdings",
  history: "Transaction history",
  holders: "Holders",
  empty: "Nothing here yet",
  back: "Back",
  blocks: "Blocks",
  allTx: "Transactions",
  lang: "中文",
  devWarning: "Local devnet. The wallet keys shown here are public.",
}

export function t(lang: Lang, key: keyof typeof zh): string {
  return (lang === "zh" ? zh : en)[key]
}

export function ago(lang: Lang, unix: number): string {
  const seconds = Math.max(0, Math.floor(Date.now() / 1000) - unix)
  if (lang === "zh") {
    if (seconds < 60) return `${seconds} 秒前`
    if (seconds < 3600) return `${Math.floor(seconds / 60)} 分钟前`
    return `${Math.floor(seconds / 3600)} 小时前`
  }
  if (seconds < 60) return `${seconds}s ago`
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`
  return `${Math.floor(seconds / 3600)}h ago`
}
