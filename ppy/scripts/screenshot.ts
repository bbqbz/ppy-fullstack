import { chromium } from "playwright-core"
import fs from "node:fs"

const out = "/opt/cursor/artifacts"
fs.mkdirSync(out, { recursive: true })
const browser = await chromium.launch({
  executablePath: "/usr/bin/google-chrome",
  headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
})
const page = await browser.newPage({ viewport: { width: 1360, height: 900 } })
page.setDefaultTimeout(30000)

await page.goto("http://127.0.0.1:5173/explorer", { waitUntil: "networkidle" })
await page.waitForFunction(() => document.body.innerText.includes("区块高度") && document.body.innerText.includes("PPY"))
await page.waitForTimeout(800)
await page.screenshot({ path: `${out}/ppy-explorer.png`, fullPage: false })

await page.goto("http://127.0.0.1:5173/bridge", { waitUntil: "networkidle" })
await page.getByRole("button", { name: "连接钱包" }).click()
await page.waitForTimeout(600)
await page.screenshot({ path: `${out}/ppy-bridge.png`, fullPage: false })

await page.goto("http://127.0.0.1:5173/launch", { waitUntil: "networkidle" })
await page.getByText("烧烤币").waitFor()
await page.screenshot({ path: `${out}/ppy-launchpad.png`, fullPage: false })
await page.getByText("烧烤币").click()
await page.waitForFunction(() => document.body.innerText.includes("价格") || document.body.innerText.includes("市值"))
await page.waitForTimeout(1200)
await page.screenshot({ path: `${out}/ppy-token.png`, fullPage: false })

const shared = await page.locator("text=PPY 浏览器").count()
  + await page.locator("text=迷因发射台").count()
if (shared > 2) console.log("note: launch page title still says 迷因发射台, which is the page heading")

await browser.close()
console.log("screenshots written")
