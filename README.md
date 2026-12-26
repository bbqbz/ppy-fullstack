# 盘盘羊 / PPY 全量代码包

盘盘羊官网（首页、小游戏、领空投、短视频、GitBook 风格技术文档）和 PPY 抗量子 EVM 公链（区块浏览器、跨链桥、迷因发射台）的全部前端、后端源码、线上构建产物和部署配置。按 2026-12-26 线上 https://ppy.pw/ 实际运行的文件和当前源码整理。

## 2026-12-26 本轮改动

- **运行状态：** 线上运行中的 PPY 节点仍使用 **ML-DSA-87** 账户交易签名（类型 `0xbb`），本轮没有重启节点。线上 `ppy_chain` 返回 `signature: ML-DSA-87`。
- **已准备、尚未启用：** 仓库中加入了按 X Layer 逻辑准备的 ML-DSA-65 / SLH-DSA-SHA2-128s 原生预编译（`ppy/chain/src/precompiles.ts`）和智能账户合约（`ppy/contracts/src/PqAccount.sol`）。仓库里的链节点源码（`ppy/chain/src/chain.ts`、`rpc.ts`）已按这套预备方案接线；它保存在磁盘上，**没有在运行中的节点启用**。
- **对外前端：** 区块浏览器、跨链桥、发射台已恢复为与当前节点匹配的 **ML-DSA-87** 签名。生产构建的静态资源路径为 `/ppy-assets/`。
- **展示名称：** 用户可见的 BNB 改为 OKB，bBNB 改为 bOKB，币安 / Binance 改为 OKX，BSC / 币安智能链的展示名改为 X Layer。连接钱包去掉了币安选项，保留 OKX 和 MetaMask。内部标识、合约名（`BnbLock`、`Bbnb`）和 RPC 路径（`/bsc-rpc`）未改。
- **文档与文案：** `official-site/docs/index.html`、`official-site/intro/index.html` 已更新为线上当前版本，写明预编译方案已准备、尚未启用。
- `ppy/deployments/` 与 `ppy/apps/web/public/deployments.json` 按原有规则不入库；线上前端的 deployments.json 保存在 `ppy/web-dist-production/deployments.json`。

## 目录结构

    official-site/            盘盘羊官网前端，纯静态，服务器位置 /var/www/panpan
      index.html              首页（小游戏、空投、产品胶囊导航）
      video/                  短视频页 /video/
      docs/                   GitBook 风格技术文档 /docs/
      intro/                  项目介绍 /intro/（线上已隐藏入口，文件保留）
      css/ js/ assets/        样式、脚本、图片、字体、logo
    official-backend/         官网后端（Python 3，无第三方依赖），服务器位置 /var/www/panpan/server
      battle-server.py        线上运行的服务：小游戏实时对战、积分、任务/空投、短视频上传与播放、领取到 PPY 链
      battle-server.js        早期 Node 版本，线上未使用
      nginx-battle.conf.snippet
    ppy/                      PPY 公链及相关产品源码
      chain/                  链节点源码：含按 X Layer 逻辑准备的 ML-DSA-65 / SLH-DSA 预编译（尚未在运行中的节点启用）；secp256k1 模式为 X Layer 开发网一侧（链 ID 97）。线上运行中的 PPY 节点仍是 ML-DSA-87
      contracts/src/          合约：Launchpad（CREATE2 / 尾号 7777 版本）、Bridge、TokenBridge、ERC20、Store、PqAccount（已准备的智能账户及工厂，尚未启用）
      contracts/compile.ts    合约编译
      apps/web/               区块浏览器 /explorer、跨链桥 /bridge、发射台 /launch 的前端源码（React + Vite）
      bridge-api/             跨链桥辅助服务（本机 8791，经 nginx 的 /ppy-bridge-api/ 暴露），以及 ERC20 跨链部署脚本和记录
      relayer/                跨链中继
      scripts/                本地一键启动、部署、发交易脚本
      test/                   测试
      tools/vanity777/        CREATE2 发射台工厂和实现合约的部署脚本、7777 靓号 salt 相关工具（运行时数据未包含）
      web-dist-production/    线上 /var/www/ppy-app 当前对外提供的前端构建（只含 index.html 实际引用的文件）
      .env.example            环境变量示例
    deploy/
      nginx/sites-available-default.conf   服务器 /etc/nginx/sites-available/default（含 ppy.pw 的全部路由）
      systemd/                ppy-chain、ppy-bsc、ppy-relayer、ppy-bridge-api、panpan-battle 五个服务文件
      examples/ppy-credit.env.example      /etc/ppy-credit.env 示例

## 版本说明

- 发射台合约 ppy/contracts/src/Launchpad.sol 是线上网站使用的 CREATE2 / 尾号 7777 版本（md5 2806056ebc98e7cddd607f212a638439），取自本地最新源码。服务器 /opt/ppy/contracts/src/Launchpad.sol（md5 a0c5133c126f7def645a964964d06b38）是旧版，没有放进本包。
- 前端源码 ppy/apps/web 取自本地最新源码。用它按下面的命令重新构建，产物与线上 /var/www/ppy-app 当前提供的 JS/CSS 内容一致（只有构建生成的文件哈希名不同）。
- 链节点、中继、bridge-api 的源码在本地与服务器 /opt/ppy 一致。
- 线上 logo 未改动，包内 pangu-logo.png 与线上一致（md5 e181d3eb943a2d413020bbaa5104c855）。

## 本地运行

### 官网

    cd official-site
    python3 -m http.server 8080

官网后端：

    cd official-backend
    DATA_DIR=./data PORT=8787 HOST=127.0.0.1 python3 battle-server.py

领取到 PPY 链需要环境变量 PPY_CREDIT_SECRET（与链节点一致）；不设置时其它功能仍可运行。短视频限制：单个文件最多 30MB，所有短视频合计最多 2G（VIDEO_MAX_BYTES、VIDEO_TOTAL_QUOTA_BYTES 可调）。

### PPY 公链、浏览器、跨链桥、发射台

需要 Node.js 22 以上。

    cd ppy
    npm install
    cp .env.example .env      # 填写 X Layer 开发网账户私钥
    set -a; . ./.env; set +a
    npm run up                # 启动两条开发网、部署合约、启动中继和前端

启动后前端在 http://127.0.0.1:5173 ，PPY RPC 在 http://127.0.0.1:8545 ，X Layer 开发网 RPC 在 http://127.0.0.1:8546 。

X Layer 开发网的三个开发账户私钥不写在代码里，通过环境变量提供：PPY_BSC_DEV_DEPLOYER_KEY、PPY_BSC_DEV_ALICE_KEY、PPY_BSC_DEV_RELAYER_KEY。

生产构建：

    cd ppy
    npx vite build --config apps/web/vite.config.ts --base /ppy-assets/
    # 产物在 apps/web/dist，部署到服务器 /var/www/ppy-app/

注意：apps/web/public/deployments.json 和线上 deployments.json 使用同源 RPC /ppy-rpc、/bsc-rpc。不要把服务器本地 deployments/local.json（127.0.0.1 地址）覆盖到线上前端。

跨链桥辅助服务：

    cd ppy
    BRIDGE_STATE=./.dev/bridge-state.json node bridge-api/bridge-api.mjs

测试：cd ppy && npm test。也可以 docker compose up。

## 服务器部署

1. 官网前端：把 official-site/ 内容放到 /var/www/panpan/。
2. 官网后端：把 official-backend/ 内容放到 /var/www/panpan/server/，数据目录 /var/lib/panpan-battle/（属主 www-data）。
3. PPY 源码：放到 /opt/ppy/，执行 npm install。
4. PPY 前端构建：放到 /var/www/ppy-app/（可直接用 ppy/web-dist-production/）。
5. systemd：把 deploy/systemd/*.service 放到 /etc/systemd/system/，然后 systemctl daemon-reload 并启用各服务。
6. 密钥文件：按 deploy/examples/ppy-credit.env.example 在服务器上创建 /etc/ppy-credit.env。
7. nginx：参考 deploy/nginx/sites-available-default.conf。主要路由：
   - /、/video/、/docs/、/intro/ 指向 /var/www/panpan
   - /battle/ 转发到官网后端 127.0.0.1:8787；/internal-videos/、/internal-posters/ 为内部视频目录
   - /explorer、/bridge、/launch 返回 /var/www/ppy-app/index.html；/ppy-assets/ 指向 /var/www/ppy-app/
   - /ppy-rpc 转发到 127.0.0.1:8545，/bsc-rpc 转发到 127.0.0.1:8546，/ppy-bridge-api/ 转发到 127.0.0.1:8791
   - ppy.pw 的 / 是官网首页，不要指向 PPY 应用的 index.html。

链节点目前把状态保存在内存中，进程重启后链上数据（包括已部署合约）会丢失，需要重新部署合约。

## 不包含的内容

- node_modules、日志、备份文件（*.bak*）、__pycache__
- 密码、私钥、助记词、服务器登录信息、.env、/etc/ppy-credit.env
- 运行时数据：积分、任务、领取记录、短视频列表、跨链状态、靓号 salt 记录
- 用户上传的短视频和封面
- 线上 /var/www/ppy-app/assets 里历次发布留下的旧构建文件
- TLS 证书和私钥
