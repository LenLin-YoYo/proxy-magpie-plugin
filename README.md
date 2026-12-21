# proxy-magpie-plugin

在 **magpie 的插件宿主（Bun 进程）里** 常驻一个 **SOCKS5 + HTTP/HTTPS 代理服务器**，并带一个 **独立管理页面**（状态、配置、启停、自检、连接管理）。不需要单独跑 systemd 服务；同一端口同时支持 `socks5://`、`http://` 和 `https://`（`CONNECT` 隧道）。

## 功能

| 特性 | 说明 |
| --- | --- |
| SOCKS5（RFC 1928） | 仅 `CONNECT`（TCP）；地址类型支持 IPv4 / 域名 / IPv6 |
| HTTP / HTTPS 代理 | 普通 `http://` 正向代理（绝对 URL 请求）、`CONNECT host:port` 隧道（HTTPS 及任意 TCP） |
| 同一端口混合 | 自动识别协议：首字节 `0x05` → SOCKS5，大写方法名 → HTTP |
| 认证 | 可选。SOCKS5 用 RFC 1929（用户名/密码），HTTP 用 `Proxy-Authorization: Basic` |
| 安全护栏 | 非回环监听（如 `0.0.0.0`）且未配置用户名密码时**拒绝启动** |
| 连接控制 | 并发上限（默认 200）、建连超时（10s）、可选空闲超时 |
| 管理页面 | magpie 插件页：运行状态 / 热更新配置 / 启停 / 自检 / 重置统计 / 活跃连接与断开 / 最近错误 |
| 配置自动生效 | 页面或 `magpie plugin options` 改完约 1 秒内自动生效（magpie 在插件选项变化后自身也会重启插件宿主；本插件另有每秒 options 轮询兜底）。注意宿主重启会清空活跃连接与统计 |
| 不支持 | UDP ASSOCIATE、BIND、SOCKS4、代理本身走 TLS（即 `https://` 代理地址） |

## 安装

```bash
magpie plugin add github:LenLin-YoYo/proxy-magpie-plugin
```

安装后在 magpie 的插件页里打开「代理面板」即可管理；也可以用命令行：

```bash
# 公网监听 + 账号密码（推荐部署方式）
magpie plugin options proxy-magpie-plugin \
  '{"listen":"0.0.0.0","port":1080,"username":"your-user","password":"your-pass"}'

# 看一眼当前选项 / 确认监听
magpie plugin options proxy-magpie-plugin
ss -tlnp | grep 1080
```

> 选项写在 `plugins.json` 里：magpie 自身会在选项变化后重启插件宿主（代理自动按新配置重新监听，约 1 秒恢复；已有连接会断开、统计清零）；插件也有每秒轮询 `plugins.json` 的兜底，直接改文件同样能生效。只有改插件代码本身（更新版本）才需要手动重载宿主。

## 管理页面

页面文件在 `page/index.html`，由 magpie 的插件页机制加载：

- **运行状态**：监听地址、启用协议、是否开启认证、活跃/累计连接、上下行流量、运行时长、拒绝/失败计数。
- **配置**：启用开关、监听地址、端口、SOCKS5 / HTTP 协议开关、用户名密码（支持显示/隐藏、随机生成）、并发上限、连接超时、空闲超时、是否显示连接目标。
- **操作**：自检（经代理访问 `http://example.com/` 验证链路）、重置统计、一键停止/启动。
- **客户端连接信息**：根据当前配置生成 `curl` 等示例，可一键复制。
- **连接管理**：活跃连接列表（带「断开」按钮）；最近关闭记录（默认保留最近 20 条）；最近错误。
- 页面状态通过宿主写出的 `page/state.js` 轮询读取（沙盒 iframe 无 fetch）；操作通过 `magpie.options.set` 写入配置和命令（`options.cmd`），插件按命令 `id` 去重并持久化，宿主重启不会重复执行旧命令。

## 配置选项

| 选项 | 默认值 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 是否启用代理（`false` 时不监听，但插件仍运行） |
| `listen` | `"127.0.0.1"` | 监听地址；`0.0.0.0` 表示所有网卡（公网/内网可达） |
| `port` | `1080` | 监听端口（`0` 表示随机端口，测试用） |
| `username` | `""` | 用户名；与 `password` 一起启用认证 |
| `password` | `""` | 密码；未配置时只接受无认证客户端 |
| `socks5` | `true` | 是否启用 SOCKS5 协议 |
| `http` | `true` | 是否启用 HTTP / HTTPS 代理协议 |
| `showConnections` | `true` | 是否在面板显示/保留连接目标信息（仅内存，不落盘） |
| `maxConnections` | `200` | 最大并发隧道数 |
| `connectTimeoutMs` | `10000` | 连接目标超时（毫秒） |
| `idleTimeoutSec` | `0` | 空闲超时（秒），`0` 表示不启用 |
| `publicDomain` | `""` | 公网访问域名（仅展示用，例如 `s5.lin68.kdns.fr`），会显示在面板状态与客户端连接信息中 |

也可以用环境变量兜底（在对应选项未设置时生效）：
`SOCKS5_LISTEN`、`SOCKS5_PORT`、`SOCKS5_USER`、`SOCKS5_PASS`、`SOCKS5_MAX_CONNECTIONS`、`SOCKS5_CONNECT_TIMEOUT_MS`、`SOCKS5_IDLE_TIMEOUT_SEC`、`SOCKS5_SOCKS5`、`SOCKS5_HTTP`、`PROXY_ENABLED`、`PROXY_SHOW_CONNECTIONS`。

> 监听从 `127.0.0.1` 改成 `0.0.0.0` 前，务必先设置 `username`/`password`，否则插件会拒绝启动并把原因显示在面板/日志里（旧监听不会被不安全配置打断）。

## 客户端用法

```bash
# SOCKS5（socks5h：域名由代理端解析）
curl -x socks5h://your-user:your-pass@<VPS_IP>:1080 https://example.com

# HTTP 代理 —— 访问 HTTPS 站点走 CONNECT 隧道
curl -x http://your-user:your-pass@<VPS_IP>:1080 https://example.com

# HTTP 代理 —— 访问 HTTP 站点走正向转发
curl -x http://your-user:your-pass@<VPS_IP>:1080 http://example.com
```

浏览器 / 系统网络设置：
- 系统代理：SOCKS 主机 `<VPS_IP>` 端口 `1080`，或 HTTP/HTTPS 代理 `<VPS_IP>:1080`（均填用户名密码）。
- macOS / Firefox 里 SOCKS5 默认就是代理端解析域名，无需额外设置。

## 运行机制

- magpie 启动插件宿主（Bun）时调用本插件入口函数，函数里立即 `net.createServer().listen(...)`，随后立刻返回（不阻塞加载）。
- 插件每秒读一次 `plugins.json` 里的本插件 `options`：
  - 改 `listen`/`port`/`socks5`/`http`：关闭旧监听并重建；
  - 改认证/并发/超时：直接热更新；
  - 配置非法（如公网监听无密码）：保留旧监听，面板显示错误；
  - `options.cmd`：按 `id` 去重执行（`apply` / `reset` / `close` / `selftest`），结果写入面板状态。
- 插件宿主被重启时旧进程端口自动释放，新宿主重新加载并重新监听；`EADDRINUSE` 时 500ms 间隔重试最多 10 次。
- **不记录**连接目标的请求/流量日志，只在启动、出错和命令执行时向 magpie 日志写少量信息（`plugin: [proxy-magpie-plugin] ...`）。
- 因为它是插件宿主里的常驻服务：宿主被 magpie 停掉 / 插件被关闭时，代理也就停了。
- 运行状态快照只写到插件的 `page/state.js`（供面板读取），不含密码；连接明细只保留在内存里，且可用 `showConnections=false` 关闭。

## 开发与测试

```bash
node --test tests/        # 单元 + 集成 + 插件热更新测试（本地回环，不需要外网）
node scripts/check.mjs    # 模拟 magpie 插件宿主加载，打印监听日志与状态
```

## 目录

```
index.mjs              # 插件入口（默认导出 ProxyPlugin）+ 热更新/命令/状态发布
src/config.mjs         # 选项归一化 / 安全护栏 / 是否需要重建监听
src/server.mjs         # 混合协议监听（0x05 → SOCKS5，A-Z → HTTP）
src/socks5.mjs         # SOCKS5 状态机（CONNECT + RFC 1929 认证）
src/http-proxy.mjs     # HTTP 代理（CONNECT + 正向转发 + Basic 认证）
src/tunnel.mjs         # TCP 连接 / 双向转发 / 流量统计
src/stats.mjs          # 计数器与活跃连接注册表（面板数据源）
src/store.mjs          # 配置目录解析 / plugins.json 读取 / state.js 原子发布
src/selftest.mjs       # 自检（经本机代理访问 example.com）
page/                  # 管理页面（index.html / app.js / style.css / icon.svg）
tests/                 # node --test 测试
scripts/check.mjs      # 加载检查脚本
```

## License

MIT
