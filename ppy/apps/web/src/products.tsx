import "./products.css"

// 盘盘羊各产品之间的互相跳转。current 标记当前所在产品。
export type ProductId = "home" | "game" | "video" | "bridge" | "launch" | "explorer"

const PRODUCTS: Array<{ id: ProductId; href: string; zh: string; en: string; icon: string }> = [
  { id: "home", href: "/", zh: "首页", en: "Home", icon: "M4 10.5 12 4l8 6.5V20a1 1 0 0 1-1 1h-5v-6H10v6H5a1 1 0 0 1-1-1z" },
  { id: "game", href: "/#tasks", zh: "领空投", en: "Airdrop", icon: "M20 7h-2.2A3 3 0 0 0 12 4.5 3 3 0 0 0 6.2 7H4a1 1 0 0 0-1 1v3h8V7h2v4h8V8a1 1 0 0 0-1-1zM9 5.5A1.5 1.5 0 0 1 10.5 7H9a0 0 0 0 1 0-1.5zm6 0A1.5 1.5 0 0 1 15 7h-1.5A1.5 1.5 0 0 1 15 5.5zM3 12v8a1 1 0 0 0 1 1h7v-9zm10 0v9h7a1 1 0 0 0 1-1v-8z" },
  { id: "video", href: "/video/", zh: "短视频", en: "Videos", icon: "M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zm6 3.5v7l6-3.5z" },
  { id: "bridge", href: "/bridge", zh: "跨链桥", en: "Bridge", icon: "M3 16c3-6 6-6 9 0s6 6 9 0v3c-3 6-6 6-9 0s-6-6-9 0zm2-9h3v2h2l-3.5 3.5L3 9h2zm11 0h3V5l3.5 3.5L19 12V10h-3z" },
  { id: "launch", href: "/launch", zh: "发射台", en: "Launchpad", icon: "M12 2c3 2 4.5 5.5 4.5 9l2 3v2l-3.5-1.5h-6L5.5 16v-2l2-3C7.5 7.5 9 4 12 2zm0 6a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zM10 17h4c0 2.5-1 4.5-2 5.5-1-1-2-3-2-5.5z" },
  { id: "explorer", href: "/explorer", zh: "区块浏览器", en: "Explorer", icon: "M4 4h7v7H4zm9 0h7v7h-7zM4 13h7v7H4zm9 0h7v7h-7z" },
]

export function ProductNav(props: { current: ProductId; variant: "lp" | "br" | "ex"; zh?: boolean }) {
  const { current, variant, zh = true } = props
  return (
    <nav className={"ppy-products ppy-products-" + variant} aria-label={zh ? "盘盘羊产品" : "PPY products"} data-testid="ppy-products">
      <span className="ppy-products-label" aria-hidden="true">&gt;&gt;</span>
      <div className="ppy-products-list">
        {PRODUCTS.map((item) => {
          const on = item.id === current
          return (
            <a
              key={item.id}
              href={item.href}
              className={"ppy-product" + (on ? " on" : "")}
              aria-current={on ? "page" : undefined}
              data-product={item.id}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d={item.icon} fill="currentColor" /></svg>
              <span>{zh ? item.zh : item.en}</span>
            </a>
          )
        })}
      </div>
      <span className="ppy-products-label" aria-hidden="true">&lt;&lt;</span>
    </nav>
  )
}
