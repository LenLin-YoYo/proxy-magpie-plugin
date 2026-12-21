import test from "node:test"
import assert from "node:assert/strict"
import { mapConnectError, SOCKS5_REPLY } from "../src/socks5.mjs"
import { ipv6ToString, parseHostPort, parseBasicAuth, safeEqual } from "../src/util.mjs"
import { looksLikeHttp } from "../src/server.mjs"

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
