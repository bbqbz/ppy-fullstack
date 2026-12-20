# 盘盘羊官网

纯静态单页，上传到 Nginx 或其他网站服务器即可，不需要构建。

## 文件结构

```
index.html                      页面
css/style.css                   样式
js/config.js                    合约地址（只改这里）
js/site.js                      页面脚本
assets/pangu-logo.png           页面使用的标志（页眉、首屏、页脚、图标来源）
assets/pangu-logo.jpg           标志原图
assets/favicon.ico              浏览器图标
assets/favicon-32.png           浏览器图标
assets/apple-touch-icon.png     添加到主屏幕时的图标
assets/pangu-ram-cliff.jpg      「关于盘羊」一节的配图，不是标志
assets/grain.png                背景颗粒
assets/fonts/                   页面用到的中文字体
```

标志是红色圆角方印。页面用的是去掉四角白边的 `pangu-logo.png`，压在深色背景上不会露出白块。

## 修改合约地址

打开 `js/config.js`，只改 `CONTRACT_ADDRESS` 这一处。

还没公布时保持空字符串：

```js
var CONTRACT_ADDRESS = "";
```

这时页面显示「CA：12月14日 晚上待定」，没有复制按钮。

公布之后写成真实地址，例如：

```js
var CONTRACT_ADDRESS = "这里换成真实合约地址";
```

页面会改成显示该地址，并出现「复制」按钮。复制时只复制地址本身。

待定说明在同文件的 `CA_PENDING_TEXT`。如果 `CONTRACT_ADDRESS` 仍填成这句说明，复制按钮不会出现。

## 社交链接

`index.html` 页脚有一段注释，里面留了 X 和 Telegram 的位置。有真实地址后，再去掉注释，把 `href` 换成真实链接。不要填假链接，页面上目前不会出现这些按钮。

## 本地预览

在本目录执行：

```bash
python3 -m http.server 8080
```

浏览器打开 http://127.0.0.1:8080

## 部署到自己的服务器

1. 把整个目录上传上去，例如 `/var/www/pangu`。`css`、`js`、`assets` 都要在，不要只传 `index.html`。
2. 页面用的是相对路径，放在域名根目录或子目录都可以。
3. Nginx 示例：

```nginx
server {
    listen 80;
    server_name example.com;
    root /var/www/pangu;
    index index.html;
    charset utf-8;

    location / {
        try_files $uri $uri/ /index.html;
    }

    location ~* \.(css|js|jpg|jpeg|png|ico|woff2)$ {
        expires 7d;
        add_header Cache-Control "public";
    }
}
```

把 `example.com` 和 `root` 换成自己的域名和目录。检查配置后重载 Nginx：

```bash
sudo nginx -t && sudo systemctl reload nginx
```

本页不请求外部字体或第三方脚本。若站点已有 HTTPS，沿用服务器上现有的证书配置即可。通过 HTTPS 打开时，复制按钮使用浏览器的复制接口；普通 HTTP 也会再试一次兼容复制。
