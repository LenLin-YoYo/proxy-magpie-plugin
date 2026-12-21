# Changelog

## 0.1.0 — 2026-12-21

- Initial release.
- Mixed port proxy running inside the magpie plugin host:
  - SOCKS5 (RFC 1928) `CONNECT` with IPv4 / domain / IPv6 address types.
  - HTTP proxy: `CONNECT` tunnels (HTTPS / any TCP) and `http://` request forwarding.
  - Optional RFC 1929 username/password auth (SOCKS5) and Basic auth (HTTP).
  - Refuses to listen on a non-loopback address without credentials.
  - Connection limit, connect timeout, optional idle timeout.
- Plugin options via `magpie plugin options socks5-magpie-plugin '<json>'` and env fallbacks.
