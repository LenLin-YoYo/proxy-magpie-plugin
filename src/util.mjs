import { timingSafeEqual } from "node:crypto"

export function safeEqual(a, b) {
  const ab = Buffer.from(String(a ?? ""))
  const bb = Buffer.from(String(b ?? ""))
  if (ab.length !== bb.length) return false
  return timingSafeEqual(ab, bb)
}

export function ipv6ToString(buf) {
  const parts = []
  for (let i = 0; i < 16; i += 2) parts.push(buf.readUInt16BE(i).toString(16))
  return parts.join(":")
}

export function parseHostPort(text) {
  const s = String(text ?? "").trim()
  if (!s) return null
  if (s.startsWith("[")) {
    const end = s.indexOf("]")
    if (end < 0) return null
    const host = s.slice(1, end)
    const rest = s.slice(end + 1)
    if (!rest.startsWith(":")) return null
    const port = Number(rest.slice(1))
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null
    return { host, port }
  }
  const idx = s.lastIndexOf(":")
  if (idx <= 0) return null
  const host = s.slice(0, idx)
  const port = Number(s.slice(idx + 1))
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null
  return { host, port }
}

export function parseBasicAuth(headerValue) {
  if (typeof headerValue !== "string") return null
  const m = /^basic\s+(.+)$/i.exec(headerValue.trim())
  if (!m) return null
  let decoded
  try {
    decoded = Buffer.from(m[1], "base64").toString("utf8")
  } catch {
    return null
  }
  const i = decoded.indexOf(":")
  if (i < 0) return null
  return { username: decoded.slice(0, i), password: decoded.slice(i + 1) }
}

export function stripIpv6Brackets(host) {
  const h = String(host ?? "")
  return h.startsWith("[") && h.endsWith("]") ? h.slice(1, -1) : h
}
