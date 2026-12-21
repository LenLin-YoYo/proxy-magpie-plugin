# socks5-magpie-plugin

在 **magpie 的插件宿主（Bun 进程）里** 常驻一个 **SOCKS5 + HTTP 代理服务器**，不需要单独跑 systemd 服务。同一端口同时支持 `socks5://` 和 `http://`（含 `https://` 的 `CONNECT` 隧道）。

## 功能

| 特性 | 说明 |
| --- | --- |
| SOCKS5（RFC 1928） | 仅 `CONNECT`（TCP）；地址类型支持 IPv4 / 域名 / IPv6 |
| HTTP / HTTPS 代理 | 普通 `http://` 正向代理（绝对 URL 请求）、`CONNECT host:port` 隧道（HTTPS 及任意 TCP） |
| 同一端口混合 | 自动识别协议：首字节 `0x05` → SOCKS5，大写方法名 → HTTP |
| 认证 | 可选。SOCKS5 用 RFC 1929（用户名/密码），HTTP 用 `Proxy-Authorization: Basic` |
| 安全护栏 | 非回环监听（如 `0.0.0.0`）且未配置用户名密码时**拒绝启动** |
| 连接控制 | 并发上限（默认 200）、建连超时（10s）、可选空闲超时 |
| 不支持 | UDP ASSOCIATE、BIND、SOCKS4、代理本身走 TLS（即 `https://` 代理地址） |

## 安装

```bash
magpie plugin add github:LenLin-YoYo/socks5-magpie-plugin
```

## 配置

插件选项用 `magpie plugin options` 设置（JSON），改完断开再启用让插件宿主重新加载：

```bash
# 公网监听 + 账号密码（推荐部署方式）
magpie plugin options socks5-magpie-plugin \
  '{"listen":"0.0.0.0","port":1080,"username":"your-user","password":"your-pass"}'

# 让宿主机重新加载插件（或重启 magpie）
magpie plugin off socks5-magpie-plugin
magpie plugin on  socks5-magpie-plugin

# 确认
ss -tlnp | grep 1080
```

选项一览：

| 选项 | 默认值 | 说明 |
| --- | --- | --- |
| `listen` | `"127.0.0.1"` | 监听地址；`0.0.0.0` 表示公网可达 |
| `port` | `1080` | 监听端口（`0` 表示随机端口，测试用） |
| `username` | `""` | 用户名；与 `password` 一起启用认证 |
| `password` | `""` | 密码；未配置时只接受无认证客户端 |
| `maxConnections` | `200` | 最大并发隧道数 |
| `connectTimeoutMs` | `10000` | 连接目标超时（毫秒） |
| `idleTimeoutSec` | `0` | 空闲超时（秒），`0` 表示不启用 |
| `socks5` | `true` | 是否启用 SOCKS5 协议 |
| `http` | `true` | 是否启用 HTTP 代理协议 |

也可以用环境变量兜底（在对应选项未设置时生效）：
`SOCKS5_LISTEN`、`SOCKS5_PORT`、`SOCKS5_USER`、`SOCKS5_PASS`、`SOCKS5_MAX_CONNECTIONS`、`SOCKS5_CONNECT_TIMEOUT_MS`、`SOCKS5_IDLE_TIMEOUT_SEC`、`SOCKS5_SOCKS5`、`SOCKS5_HTTP`。

> 监听从 `127.0.0.1` 改成 `0.0.0.0` 前，务必先设置 `username`/`password`，否则插件会拒绝启动并在 magpie 日志里写明原因（防止公网裸奔）。

## 客户端用法

```bash
# SOCKS5（socks5h：域名由代理端解析）
curl -x socks5h://your-user:your-pass@<VPS_IP>:1080 https://example.com

# HTTP 代理 —— 访问 HTTPS 站点走 CONNECT 隧道
curl -x http://your-user:your-pass@<VPS_IP>:1080 https://example.com

# HTTP 代理 —— 访问 HTTP 站点走正向转发
curl -x http://your-user:your-pass@<VPS_IP>:1080 http://example.com
```

浏览器 / 系统网络设置 / SSH：
- 系统代理：SOCKS 主机 `<VPS_IP>` 端口 `1080`，或 HTTP/HTTPS 代理 `<VPS_IP>:1080`（均填用户名密码）。
- SSH：`ssh -o ProxyCommand='ncat --proxy "<VPS_IP>:1080" --proxy-type socks5 %h %p' user@host`
- macOS / Firefox 里 SOCKS5 默认就是代理端解析域名，无需额外设置。

## 运行机制

- magpie 启动插件宿主（Bun）时调用本插件入口函数，函数里立即 `net.createServer().listen(...)`，随后立刻返回（不阻塞加载）。
- 插件宿主被重启（添加/移除/更新/开关插件，或 magpie 重启）时，旧进程端口自动释放，新宿主重新加载并重新监听；`EADDRINUSE` 时 500ms 间隔重试最多 10 次。
- **不记录**连接目标、请求内容或流量日志，只在启动和出错时向 magpie 日志写少量信息（`plugin: [socks5-magpie-plugin] ...`）。
- 因为它是插件宿主里的常驻服务：宿主被 magpie 停掉 / 插件被关闭时，代理也就停了。

## 开发与测试

```bash
node --test tests/        # 单元 + 集成测试（本地回环，不需要外网）
node scripts/check.mjs    # 模拟 magpie 插件宿主加载，打印监听日志
```

## 目录

```
index.mjs              # 插件入口（导出 Socks5Plugin）
src/config.mjs         # 选项归一化 / 安全护栏
src/server.mjs         # 混合协议监听（0x05 → SOCKS5，A-Z → HTTP）
src/socks5.mjs         # SOCKS5 状态机（CONNECT + RFC 1929 认证）
src/http-proxy.mjs     # HTTP 代理（CONNECT + 正向转发 + Basic 认证）
src/tunnel.mjs         # TCP 连接 / 双向转发
src/util.mjs           # 解析与比较工具
tests/                 # node --test 测试
scripts/check.mjs      # 加载检查脚本
```

## License

MIT
