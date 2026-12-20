# 盘盘羊小游戏 — 实时对战与积分服务

纯 Node.js，零 npm 依赖。默认监听 `127.0.0.1:8787`。

## 本地跑

```bash
node server/battle-server.js
```

静态站另开：

```bash
python3 -m http.server 8080 --bind 127.0.0.1
```

本地预览时前端直连 `http://127.0.0.1:8787`。

## 积分数据路径

默认数据目录：`/workspace/pangu/battle-data/`（可用环境变量 `DATA_DIR` 覆盖）。

- `points.json` — 按钱包地址累计积分
- `settled-rooms.json` — 已结算房间，防止重复加分

部署时建议：

```bash
sudo mkdir -p /var/lib/panpan-battle
sudo chown www-data:www-data /var/lib/panpan-battle
```

并在 systemd 里设 `Environment=DATA_DIR=/var/lib/panpan-battle`。

## 积分规则

- 先过关（清空全部牌）且绑定钱包：+10000
- 后过关且绑定钱包：+1000
- 未过关（失败/离开）：0
- 未绑定：不加分
- 同一房间只结算一次
- 积分未来可兑换盘盘羊 token 空投奖励（数量与时间另行公布）

只收集公开钱包地址，不要私钥、助记词或签名授权。

## 接口

- `POST /join` `{ room, playerId, wallet? }`
- `POST /bind` `{ room, playerId, wallet }`
- `POST /progress` …
- `GET /points?wallet=`
- `GET /stream?room=&playerId=`

## systemd / Nginx

见 `panpan-battle.service` 与 `nginx-battle.conf.snippet`。
