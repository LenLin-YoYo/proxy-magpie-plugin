import test from "node:test"
import assert from "node:assert/strict"
import { normalizeConfig, isLoopbackHost } from "../src/config.mjs"

test("defaults are safe (loopback, no auth, port 1080)", () => {
  const cfg = normalizeConfig({}, {})
  assert.equal(cfg.listen, "127.0.0.1")
  assert.equal(cfg.port, 1080)
  assert.equal(cfg.requireAuth, false)
  assert.equal(cfg.socks5, true)
  assert.equal(cfg.http, true)
})

test("non-loopback listen without credentials is refused", () => {
  assert.throws(() => normalizeConfig({ listen: "0.0.0.0" }, {}), /refusing to listen/)
  assert.throws(() => normalizeConfig({ listen: "::" }, {}), /refusing to listen/)
})

test("non-loopback listen with credentials is allowed", () => {
  const cfg = normalizeConfig({ listen: "0.0.0.0", username: "u", password: "p" }, {})
  assert.equal(cfg.listen, "0.0.0.0")
  assert.equal(cfg.requireAuth, true)
})

test("username alone still requires auth", () => {
  const cfg = normalizeConfig({ username: "u" }, {})
  assert.equal(cfg.requireAuth, true)
})

test("environment fallback when options are absent", () => {
  const cfg = normalizeConfig(
    {},
    {
      SOCKS5_LISTEN: "127.0.0.1",
      SOCKS5_PORT: "2080",
      SOCKS5_USER: "eu",
      SOCKS5_PASS: "ep",
      SOCKS5_HTTP: "0",
    }
  )
  assert.equal(cfg.port, 2080)
  assert.equal(cfg.username, "eu")
  assert.equal(cfg.requireAuth, true)
  assert.equal(cfg.http, false)
})

test("options take precedence over environment", () => {
  const cfg = normalizeConfig({ port: 3080 }, { SOCKS5_PORT: "2080" })
  assert.equal(cfg.port, 3080)
})

test("invalid numbers fall back to defaults", () => {
  const cfg = normalizeConfig({ port: "not-a-port", maxConnections: -1, connectTimeoutMs: 1 }, {})
  assert.equal(cfg.port, 1080)
  assert.equal(cfg.maxConnections, 200)
  assert.equal(cfg.connectTimeoutMs, 10000)
})

test("isLoopbackHost", () => {
  for (const h of ["127.0.0.1", "127.1.2.3", "localhost", "::1", "[::1]"]) {
    assert.equal(isLoopbackHost(h), true, h)
  }
  for (const h of ["0.0.0.0", "::", "10.0.0.1", "example.com"]) {
    assert.equal(isLoopbackHost(h), false, h)
  }
})
