# EwCloud · 局域网内容服务（服务端 + 客户端）

把「世界观 / 故事 / 人物」这套内容的**账号体系与存储**放到一台机器上，同一 Wi-Fi 下的手机、平板、电脑用浏览器就能读写。数据全部加密落盘，存放目录可以自选。

---

## 一、它由哪几部分组成

```
ew-cloud/
├── server.mjs              服务端（零依赖，只用 Node 内置模块）
├── public/
│   ├── index.html          Web 客户端（单文件，登录/作品/词块编辑/设置）
│   ├── client.html         同一套客户端的「随身版」：不引用任何外部文件，
│   │                       拷到任何设备、用 file:// 直接打开也能用，在设置里填服务端地址
│   ├── manifest.webmanifest  可「添加到主屏幕」当独立 App 用
│   └── icon.svg
├── start.sh                启动 / 停止 / 状态 / 改端口 / 重新生成随身版客户端
├── tools/make-client.mjs   由 index.html 生成 client.html（内联图标与 manifest）
├── test/all.sh             一次跑完三套测试
├── test/e2e.mjs            接口层自测（44 项）
├── test/ui-e2e.mjs         界面层自测（46 项）
├── test/ui-serveraddr.mjs  服务端地址切换自测（25 项）
├── secret.key              ★ 主密钥（自动生成，0600，务必备份/勿外传）
├── config.json             端口与存储目录
├── server.log              运行日志
└── migrations/             换存储目录时的加密副本
```

数据目录（默认 `/storage/emulated/0/Download/dsh/ew-cloud-data`）：

```
<数据目录>/
├── _system/accounts.enc    账号表（AES-256-GCM 加密，密码只存 scrypt 哈希）
├── _system/sessions.enc    会话表（加密；token 只存 sha256）
└── users/<uid>/works/<id>.enc   每个作品一个加密文件
```

## 二、启动与访问

```bash
cd ~/ew-cloud
./start.sh start        # 后台常驻启动
./start.sh status       # 看端口 + 局域网地址 + 已用空间
./start.sh url          # 只打印局域网地址
./start.sh stop         # 停止
./start.sh restart      # 重启
./start.sh log          # 跟踪日志
./start.sh port 9000    # 换端口并重启
./start.sh storage      # 当前存储目录
```

启动后终端会打印类似：

```
本机 http://127.0.0.1:8730/
局域网 http://192.168.0.101:8730/  (wlan0)
```

**在别的设备上**：连同一个 Wi-Fi → 浏览器打开那个 `192.168.x.x:8730` → 注册第一个账号（第一个注册的就是主账号 owner）。
**在本机上**：直接开这个地址。想当 App 用就「添加到主屏幕」，会以全屏独立窗口运行（PWA）。

> 手机上的浏览器如果提示「不安全」是正常的：局域网内是 HTTP，不是 HTTPS。密码在传输层没有额外保护，所以**不要把这个端口暴露到公网**；需要外网访问请自己套一层隧道（如 Tailscale / Cloudflare Tunnel）。

## 三、加密到底做了什么

| 项目 | 做法 |
|---|---|
| 密码 | scrypt（N=32768, r=8, p=1, 64 字节），每账号独立随机盐；库里**没有**任何可逆的密码 |
| 账号表 | 整个 `accounts.enc` 用 AES-256-GCM 加密，明文只在内存里存在 |
| 作品正文 | 每个作品一个 `.enc`，同样 AES-256-GCM（12 字节随机 IV + 16 字节认证标签） |
| 会话 | token 随机 32 字节，库里只存它的 sha256；改密码会踢掉其它设备的会话 |
| 主密钥 | `secret.key`（32 字节随机，权限 0600，与数据目录**分开存放**），所以换存储目录不会把旧数据锁死 |
| 传输 | 局域网 HTTP。**明文传输是已知短板**，只建议在可信 Wi-Fi 使用 |
| 其它 | 登录失败限流（同 IP+账号 10 分钟 8 次）；账号不存在也照样算一次哈希以防枚举；静态资源带 CSP；目录浏览被限制在 `/storage/emulated/0` 与应用目录内；静态文件防路径穿越 |

**务必备份 `secret.key`**：密钥丢了，数据目录里就只剩一堆解不开的密文。

## 四、客户端能做什么

- 注册 / 登录 / 改密码 / 退出（多设备同一账号）
- 三类作品：世界观、故事、人物；列表按类型筛选
- 每个作品下可增删改**板块（模块）**，板块下增删改**词块**（词块就是正文条目，和 edit-world 的 `modules` + `blocks[mod][*].text` 结构一致）
- 输入停顿 0.7 秒自动保存，带版本号；两台设备同时改同一作品会提示冲突而不是互相覆盖
- **服务端地址可自己填**：登录页顶部和设置里都有「服务端」一行，点开可填 IP/域名（可带端口），有「测试连接」按钮（读 `/api/health` 显示版本与端口），保存后自动清空旧会话要求重新登录。留空表示「跟随当前页面地址」。同一套客户端因此可以连任意一台跑着 ew-cloud 的手机
- 设置里：看加密算法/数据目录/占用空间、**更换存储位置**（可视化选目录，会把现有数据一起搬过去，原目录留一份加密副本）、导出全部作品为明文 JSON、查看局域网地址

## 四点五、客户端可以放在任何地方

客户端本身就是一个 HTML 文件，**不需要和服务器放在一起**。三种用法：

| 用法 | 怎么打开 | 服务端地址 |
|---|---|---|
| 服务端托管（最省事） | 浏览器打开 `http://服务端IP:8730/` | 自动＝当前地址 |
| 随身单文件 | 把 `public/client.html`（或 `/storage/emulated/0/Download/dsh/ewcloud-client.html`）拷到手机/电脑，直接双击或 `file://` 打开 | 必须在「服务端」里手填，例如 `192.168.0.101:8730` |
| 装成 App | 用上面任一地址打开后「添加到主屏幕」 | 同左 |

填地址时的规则：只写 IP/域名会按 `http://` 处理；带端口就按端口（`192.168.0.101:8730`）；只接受 `http(s)`。地址是存在浏览器 localStorage 的 `ewcloud.base` 里，换地址会清掉登录态（旧 token 不属于新服务器）。

跨源访问是**服务端放开的**：`/api/*` 与静态资源都回 `Access-Control-Allow-Origin: *`，`OPTIONS` 预检直接 204。因为鉴权走 `Authorization: Bearer` 而不是 Cookie，所以放开 `*` 不会让浏览器自动带上任何凭证。

## 五、接口一览（自己写客户端时用）

认证头：`Authorization: Bearer <token>`

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health` | 健康检查 |
| GET | `/api/net` | 局域网地址 |
| POST | `/api/auth/register` | `{username,password}` → `{token,user}` |
| POST | `/api/auth/login` | 同上 |
| GET | `/api/auth/me` | 当前用户 |
| POST | `/api/auth/logout` | 注销当前 token |
| POST | `/api/auth/password` | `{oldPassword,newPassword}` → 新 token |
| GET | `/api/works` | 作品列表（元信息） |
| POST | `/api/works` | `{type,title}`，type ∈ world/story/char |
| GET | `/api/works/:id` | 完整文档（含 state） |
| PUT | `/api/works/:id` | `{title,state,version}`，版本不符返回 409 |
| DELETE | `/api/works/:id` | 删除 |
| GET | `/api/settings` | 存储目录、端口、地址、用量 |
| POST | `/api/settings/storage` | `{path}` 迁移数据目录 |
| GET | `/api/fs/ls?path=` | 浏览目录（只限 /storage/emulated/0 与应用目录） |
| POST | `/api/fs/mkdir` | `{parent,name}` |
| GET | `/api/export` | 导出本人全部作品（明文 JSON） |

作品 `state` 结构（服务端不解释，原样存）：

```json
{ "name": "潮汐纪年",
  "modules": ["世界概览", "地理"],
  "blocks": { "世界概览": [{ "id": "a1", "text": "…" }],
              "地理":     [{ "id": "b1", "text": "…" }] } }
```

## 六、自测（三套，都不碰正式数据）

一条命令全跑：

```bash
cd ~/ew-cloud && ./test/all.sh
```

也可以分开跑：

```bash
cd ~/ew-cloud

# 1) 接口层：44 项
node test/e2e.mjs
```

在 `~/ew-cloud-test`（端口 8799）与 `/storage/.../ew-cloud-test-data*` 上跑：注册/重复用户名/弱密码、登录失败与不存在的账号、建作品、版本号冲突、密文里查不到明文、目录越权与路径穿越、换存储目录后仍能解密、改密码踢掉旧会话、导出、删除。

```bash
# 2) 界面层：46 项（用 jsdom 真跑 public/index.html 的 DOM 逻辑）
npm i --prefix ~/ew-ui-test jsdom     # 只需装一次
node test/ui-e2e.mjs

# 3) 服务端地址切换：25 项（起 A/B 两个实例，页面从 A 打开、在界面里切到 B）
node test/ui-serveraddr.mjs
```

在随机端口的临时实例上把界面点一遍：首屏/切注册/空值校验/两次密码不一致/注册进主界面/localStorage 存 token/自动弹新建/建作品/加词块/防抖自动保存/加板块/类型筛选/设置抽屉各项文本/目录浏览与上一级/改密码（旧 token 失效）/退出/新密码重登/打开作品回填/删除词块。

> 第三套会验证：地址格式校验、连不上时的报错、测试连接成功、保存后写入 `ewcloud.base`、注册的数据确实落在 B 而 A 的账号表为空、两个实例的作品互不可见。

> 本机 scrypt 一次约 300ms，改密码要算两次，所以登录类操作有约 0.6 秒的等待，属正常。

## 六点五、开机自启

这台设备没装 `Termux:Boot`，所以**服务不会随开机自动起来**，重启手机后需要手动 `./start.sh start`。
想要开机自启：安装 Termux:Boot（应用商店里的 Termux:Boot），然后在 `~/.termux/boot/` 放一个脚本：

```bash
mkdir -p ~/.termux/boot
cat > ~/.termux/boot/ew-cloud.sh <<'EOF'
#!/data/data/com.dsharnessmobile.shell/files/usr/bin/bash
sleep 8
exec ~/ew-cloud/start.sh start >> ~/ew-cloud/boot.log 2>&1
EOF
chmod +x ~/.termux/boot/ew-cloud.sh
```

## 六点六、备份与迁移

```bash
# 整个程序 + 配置 + 主密钥
cd ~ && zip -r /storage/emulated/0/Download/dsh/ew-cloud-backup.zip ew-cloud -x 'ew-cloud/server.log' 'ew-cloud/server.pid'
# 数据（加密的账号与作品）
cp -r /storage/emulated/0/Download/dsh/ew-cloud-data /storage/emulated/0/Download/dsh/ew-cloud-data.bak
```

换手机/重装：把这整个 `ew-cloud` 目录连同 `secret.key` 与数据目录一起搬过去，`./start.sh start` 即可，账号与作品都在。

## 七、关于「安卓 App」这件外壳

这台设备上是 **Termux 式环境 + Node 24**，没有 JDK / Android SDK（`java/javac/gradle/aapt2/d8` 全缺），所以**无法在这里编译出签名 APK**。因此现在交付的是功能等价的两部分：

1. **服务端**：Node 进程常驻（等同 App 的后台服务），能访问手机存储、能自选目录，用 `start.sh` 启停；
2. **客户端**：浏览器/PWA。添加到主屏幕后是全屏独立窗口，观感与 App 一致。

如果确实要一个**独立 APK 外壳**（WebView 套壳 + 前台服务托管 server），需要先在设备上装好 JDK 与 Android SDK（约几百 MB），或者在一台电脑上打包。这条路线可以做，把工具链补齐即可继续。
