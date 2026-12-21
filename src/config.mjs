export const DEFAULTS = Object.freeze({
  listen: "127.0.0.1",
  port: 1080,
  username: "",
  password: "",
  maxConnections: 200,
  connectTimeoutMs: 10000,
  idleTimeoutSec: 0,
  socks5: true,
  http: true,
  enabled: true,
  showConnections: true,
  publicDomain: "",
  directDomain: "",
  publicPort: 0,
})

export function isLoopbackHost(host) {
  if (!host) return false
  const h = String(host).trim().toLowerCase()
  return (
    h === "localhost" ||
    h === "::1" ||
    h === "[::1]" ||
    h === "127.0.0.1" ||
    h === "::ffff:127.0.0.1" ||
    /^127\./.test(h)
  )
}

function toInt(value, fallback, min, max) {
  if (value === undefined || value === null || value === "") return fallback
  const n = Number(value)
  if (!Number.isFinite(n) || Math.trunc(n) !== n) return fallback
  if (n < min || n > max) return fallback
  return n
}

function toBool(value, fallback) {
  if (value === undefined || value === null || value === "") return fallback
  if (typeof value === "boolean") return value
  const s = String(value).trim().toLowerCase()
  if (["1", "true", "yes", "on"].includes(s)) return true
  if (["0", "false", "no", "off"].includes(s)) return false
  return fallback
}

/**
 * Normalize plugin options + environment fallbacks into a runtime config.
 * Throws when the configuration is unsafe or unusable:
 *   - non-loopback listen address without username/password
 *   - both protocols disabled
 *   - RFC 1929 credentials longer than 255 bytes
 */
export function normalizeConfig(options, env = process.env) {
  const src = options && typeof options === "object" && !Array.isArray(options) ? options : {}
  const pick = (key, envKey) => (src[key] !== undefined ? src[key] : env[envKey])

  const listenRaw = pick("listen", "SOCKS5_LISTEN")
  const listen = String(listenRaw ?? DEFAULTS.listen).trim() || DEFAULTS.listen
  const port = toInt(pick("port", "SOCKS5_PORT"), DEFAULTS.port, 0, 65535)
  const username = String(pick("username", "SOCKS5_USER") ?? DEFAULTS.username)
  const password = String(pick("password", "SOCKS5_PASS") ?? DEFAULTS.password)
  const requireAuth = username !== "" || password !== ""

  if (!isLoopbackHost(listen) && !requireAuth) {
    throw new Error(
      `refusing to listen on non-loopback address ${listen} without username/password ` +
        `(set both "username" and "password", or listen on 127.0.0.1)`
    )
  }

  if (requireAuth) {
    if (Buffer.byteLength(username, "utf8") > 255 || Buffer.byteLength(password, "utf8") > 255) {
      throw new Error("username/password must be at most 255 bytes (RFC 1929 limit)")
    }
  }

  const publicDomain = String(pick("publicDomain", "PROXY_PUBLIC_DOMAIN") ?? DEFAULTS.publicDomain)
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/, "")

  const directDomain = String(pick("directDomain", "PROXY_DIRECT_DOMAIN") ?? DEFAULTS.directDomain)
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/, "")
  const publicPort = toInt(pick("publicPort", "PROXY_PUBLIC_PORT"), DEFAULTS.publicPort, 0, 65535)

  const socks5 = toBool(pick("socks5", "SOCKS5_SOCKS5"), DEFAULTS.socks5)
  const http = toBool(pick("http", "SOCKS5_HTTP"), DEFAULTS.http)
  if (!socks5 && !http) {
    throw new Error("at least one protocol must be enabled (socks5 or http)")
  }

  return {
    listen,
    port,
    username,
    password,
    requireAuth,
    maxConnections: toInt(pick("maxConnections", "SOCKS5_MAX_CONNECTIONS"), DEFAULTS.maxConnections, 1, 100000),
    connectTimeoutMs: toInt(pick("connectTimeoutMs", "SOCKS5_CONNECT_TIMEOUT_MS"), DEFAULTS.connectTimeoutMs, 100, 600000),
    idleTimeoutSec: toInt(pick("idleTimeoutSec", "SOCKS5_IDLE_TIMEOUT_SEC"), DEFAULTS.idleTimeoutSec, 0, 86400),
    socks5,
    http,
    enabled: toBool(pick("enabled", "PROXY_ENABLED"), DEFAULTS.enabled),
    showConnections: toBool(pick("showConnections", "PROXY_SHOW_CONNECTIONS"), DEFAULTS.showConnections),
    publicDomain,
    directDomain,
    publicPort,
  }
}

/** Fields that require tearing down the listener and creating a new one. */
export function needsListenerRestart(prev, next) {
  if (!prev || !next) return true
  return (
    prev.listen !== next.listen ||
    prev.port !== next.port ||
    prev.socks5 !== next.socks5 ||
    prev.http !== next.http
  )
}
