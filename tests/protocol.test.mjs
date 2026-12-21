import test from "node:test"
import assert from "node:assert/strict"
import { mapConnectError, SOCKS5_REPLY } from "../src/socks5.mjs"
import { ipv6ToString, parseHostPort, parseBasicAuth, safeEqual } from "../src/util.mjs"
import { looksLikeHttp } from "../src/server.mjs"
import { createStats, snapshotStats } from "../src/stats.mjs"

test("mapConnectError maps common failures to RFC 1928 reply codes", () => {
  assert.equal(mapConnectError({ code: "ECONNREFUSED" }), SOCKS5_REPLY.CONNECTION_REFUSED)
  assert.equal(mapConnectError({ code: "ENETUNREACH" }), SOCKS5_REPLY.NETWORK_UNREACHABLE)
  assert.equal(mapConnectError({ code: "EHOSTUNREACH" }), SOCKS5_REPLY.HOST_UNREACHABLE)
  assert.equal(mapConnectError({ code: "ETIMEDOUT" }), SOCKS5_REPLY.TTL_EXPIRED)
  assert.equal(mapConnectError({ code: "EACCES" }), SOCKS5_REPLY.NOT_ALLOWED)
  assert.equal(mapConnectError({ code: "EOFFLINE" }), SOCKS5_REPLY.GENERAL_FAILURE)
  assert.equal(mapConnectError(undefined), SOCKS5_REPLY.GENERAL_FAILURE)
})

test("parseHostPort handles host:port and [ipv6]:port", () => {
  assert.deepEqual(parseHostPort("example.com:443"), { host: "example.com", port: 443 })
  assert.deepEqual(parseHostPort("127.0.0.1:8080"), { host: "127.0.0.1", port: 8080 })
  assert.deepEqual(parseHostPort("[::1]:8443"), { host: "::1", port: 8443 })
  assert.equal(parseHostPort("example.com"), null)
  assert.equal(parseHostPort("example.com:0"), null)
  assert.equal(parseHostPort("example.com:99999"), null)
})

test("parseBasicAuth decodes RFC 7617 credentials", () => {
  const b64 = Buffer.from("user:pa:ss").toString("base64")
  assert.deepEqual(parseBasicAuth(`Basic ${b64}`), { username: "user", password: "pa:ss" })
  assert.equal(parseBasicAuth("Bearer abc"), null)
  assert.equal(parseBasicAuth("Basic !!!"), null)
})

test("ipv6ToString formats 16 bytes", () => {
  const buf = Buffer.alloc(16)
  buf[15] = 1
  buf.writeUInt16BE(0x2001, 0)
  buf.writeUInt16BE(0xdb8, 2)
  assert.equal(ipv6ToString(buf), "2001:db8:0:0:0:0:0:1")
})

test("looksLikeHttp detects uppercase HTTP methods only", () => {
  assert.equal(looksLikeHttp(Buffer.from("GET / HTTP/1.1")), true)
  assert.equal(looksLikeHttp(Buffer.from("CONNECT a:1 HTTP/1.1")), true)
  assert.equal(looksLikeHttp(Buffer.from([0x05, 0x01, 0x00])), false)
  assert.equal(looksLikeHttp(Buffer.from([0x16, 0x03, 0x01])), false)
})

test("safeEqual compares strings safely", () => {
  assert.equal(safeEqual("abc", "abc"), true)
  assert.equal(safeEqual("abc", "abd"), false)
  assert.equal(safeEqual("abc", "abcd"), false)
})

test("stats tracks active/recent connections and protocol counters", () => {
  const stats = createStats()
  const c1 = stats.newConn()
  stats.openConn(c1, "socks5", "example.com", 443, { destroy() {} })
  c1.bytesUp = 10
  c1.bytesDown = 20
  assert.equal(stats.active.size, 1)
  assert.equal(stats.byProtocol.socks5, 1)

  const snap = snapshotStats(stats)
  assert.equal(snap.active, 1)
  assert.equal(snap.connections.length, 1)
  assert.equal(snap.connections[0].host, "example.com")

  const hidden = snapshotStats(stats, { showConnections: false })
  assert.equal(hidden.connections.length, 0)
  assert.equal(hidden.active, 1)

  stats.closeConn(c1)
  assert.equal(stats.active.size, 0)
  assert.equal(stats.recent.length, 1)
  assert.equal(stats.recent[0].bytesDown, 20)
  const recentSnap = snapshotStats(stats).recent[0]
  assert.ok(recentSnap.endedAt >= recentSnap.startedAt)

  // handshake abort before a tunnel opens is not recorded in recent
  const c2 = stats.newConn()
  stats.closeConn(c2)
  assert.equal(stats.recent.length, 1)
})

test("stats accumulates errors with a cap", () => {
  const stats = createStats()
  for (let i = 0; i < 30; i++) stats.addError(`err-${i}`)
  assert.equal(stats.errors.length, 20)
  assert.equal(stats.errors[0].message, "err-10")
  const snap = snapshotStats(stats)
  assert.equal(snap.errors.length, 10)
})
