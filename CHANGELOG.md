# Changelog

## 0.2.8 — 2026-12-21

- 面板移除「公网域名」展示与配置输入；状态卡「手机端直连入口」更名为「公网入口」，客户端连接信息同步使用「公网入口」。

## 0.2.7 — 2026-12-21

- 未配置 `publicDomain`（无 Cloudflare 隧道）但配置了 `directDomain` 时，客户端连接信息和 Telegram 卡片直接展示公网直连域名与端口，不再显示已失效的隧道命令。

## 0.2.6 — 2026-12-21

- 新增 `directDomain` / `publicPort` 选项：展示手机端 Telegram 的公网直连域名与端口，并单独成组显示在 Telegram 填写卡片中。
- 状态卡新增「手机端直连入口」。

## 0.2.5 — 2026-12-21

- 面板「操作」区新增「Telegram SOCKS5 填写」卡片，明确展示服务器、端口、用户名、密码及使用提示。
- 客户端连接信息文本同步加入 Telegram SOCKS5 配置块。

## 0.2.4 — 2026-12-21

- 新增 `publicDomain` 选项：在面板「运行状态」和「客户端连接信息」中展示绑定的公网域名及 Cloudflare 隧道接入命令。
- 修复状态卡标题「运行状态」与右侧「停止代理」按钮垂直不居中的问题。

## 0.2.0 — 2026-12-21

- Renamed project to `proxy-magpie-plugin` (repository: `LenLin-YoYo/proxy-magpie-plugin`).
- Added a built-in magpie plugin page (`page/index.html`) with:
  - status dashboard (listening address, protocols, auth, active/total connections, traffic, uptime, rejected/errors)
  - config editor (listen, port, protocols, credentials, limits, show-connections) with hot apply
  - start/stop toggle, self-test, reset stats, client info copy
  - active connections list with per-connection disconnect, recent closed connections, recent errors
- Options are hot-reloaded from `plugins.json` every second; changing port/listen/protocols restarts the listener, changing auth/limits updates in place. Unsafe config keeps the old listener running and shows the error in the page.
- Page commands via `options.cmd` (`apply`, `reset`, `close`, `selftest`) are deduplicated by `id` and persisted across host restarts.
- New options: `enabled`, `showConnections`.
- New stats registry (`src/stats.mjs`) with per-protocol counters, byte counters per connection, active connection registry and recent history (memory only, no payload logs).
- Self-test helper (`src/selftest.mjs`) probes `http://example.com/` through the local proxy (HTTP or SOCKS5, with or without auth).
- Default export is now `ProxyPlugin`.

## 0.1.0 — 2026-12-21

- Initial release.
- Mixed port proxy running inside the magpie plugin host:
  - SOCKS5 (RFC 1928) `CONNECT` with IPv4 / domain / IPv6 address types.
  - HTTP proxy: `CONNECT` tunnels (HTTPS / any TCP) and `http://` request forwarding.
  - Optional RFC 1929 username/password auth (SOCKS5) and Basic auth (HTTP).
  - Refuses to listen on a non-loopback address without credentials.
  - Connection limit, connect timeout, optional idle timeout.
- Plugin options via `magpie plugin options socks5-magpie-plugin '<json>'` and env fallbacks.
