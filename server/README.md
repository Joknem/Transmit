# 手机云端快传

下文和 `transmit.service` 使用示例地址 `192.0.2.1`。部署或更新时请替换为服务器公网 IPv4 地址，并将 `user` 替换为服务器上的服务账户。

桌面端与手机都主动连接公网 HTTPS 服务。手机凭据仅能向绑定电脑投递并查看自己的近期回执。服务器能读取文件内容。桌面端核验 SHA-256 并保存接收历史后才确认领取。未领取文件从上传完成起最多保留 24 小时，未完成上传从创建起保留 24 小时。领取后清理文件，回执再保留 24 小时。

## 添加另一台电脑

在有 SSH 权限的终端执行下面的命令，每台电脑使用独立的一次性邀请码。请直接粘贴到新电脑的「互传 → 手机快传 → 云端 · 支持流量 → 绑定这台电脑」，勿转发或提交到仓库。邀请码有效期为 24 小时。

```bash
ssh user@192.0.2.1 "cd ~/transmit-server && runtime/bin/node invite.mjs 192.0.2.1"
```

绑定后点「生成绑定二维码」。手机用常用浏览器扫码，在电脑核对确认码并允许绑定。同一个浏览器可绑定多台电脑。每次打开云端首页后可选择接收电脑。手机凭据保存在浏览器本地，电脑凭据通过 Electron safeStorage 加密后保存在应用数据目录内的 cloud.json。请勿将该文件复制给其他设备。

## 部署与更新

- 当前部署在独立 Ubuntu 主机，Node.js 24、SQLite 和 systemd 用户服务运行于普通账户。仅 Nginx 和证书维护需要管理员权限。公网防火墙需放行 TCP 80 和 443，保留 80 供续期验证。应用只监听 127.0.0.1 的 17891 端口。
- 将本目录的 mjs 文件、package.json、package-lock.json 和 transmit.service 放到服务器的 ~/transmit-server。将 Node.js 24 解压到该目录的 runtime，确保 runtime/bin/node 可执行。执行 `export PATH="$PWD/runtime/bin:$PATH"` 和 `npm ci --omit=dev`。保留 data 目录并限制为服务账户可读写。
- 在 desktop 执行 `npm run build:mobile`。发布时先将 dist/mobile/assets 的内容复制至 ~/transmit-server/site/assets，再替换 site/index.html。不要把 data 或其他配置放到 site。
- 新主机请先修改 transmit.service 内的 TRANSMIT_ORIGIN。仅在确认同意 Let's Encrypt 订户协议并使用全新 Ubuntu 主机时运行 `sudo bash setup-https.sh 公网IPv4 服务用户名`。脚本安装 Nginx、申请短期 IP 证书、开启自动续期，并为该用户启用开机常驻。已有 Nginx 的服务器需单独整合。
- 在服务器的 ~/transmit-server 执行下列命令。后续若仅更新手机网页，无需重启服务。

```bash
mkdir -p ~/.config/systemd/user
cp transmit.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now transmit.service
systemctl --user restart transmit.service
systemctl --user is-active transmit.service
systemctl list-timers transmit-cert.timer
curl -fsS https://192.0.2.1/api/health
```

在本地 server 目录运行 `npm ci` 和 `npm test` 可执行临时数据库测试，不连接线上实例。
