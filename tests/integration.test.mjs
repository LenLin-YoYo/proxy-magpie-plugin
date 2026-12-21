import test from "node:test"
import assert from "node:assert/strict"
import net from "node:net"
import http from "node:http"
import { normalizeConfig } from "../src/config.mjs"
import { createMixedServer } from "../src/server.mjs"

function makeConn(socket) {
  let buf = Buffer.alloc(0)
  let closed = false
  const waiters = []

  const notify = () => {
    for (let i = waiters.length - 1; i >= 0; i--) {
      if (waiters[i].check()) waiters.splice(i, 1)
    }
  }
  socket.on("data", (d) => {
    buf = Buffer.concat([buf, d])
    notify()
  })
  socket.on("close", () => {
    closed = true
    notify()
  })
  socket.on("error", () => {})

  return {
    socket,
    write: (b) => socket.write(b),
    destroy: () => socket.destroy(),
    readBytes(n) {
      return new Promise((resolve) => {
        const check = () => {
          if (buf.length >= n) {
            const out = buf.subarray(0, n)
            buf = buf.subarray(n)
            resolve(out)
            return true
          }
          return false
        }
        if (!check()) waiters.push({ check, resolve })
      })
    },
    readUntil(marker) {
      const needle = Buffer.from(marker)
      return new Promise((resolve) => {
        const check = () => {
          const i = buf.indexOf(needle)
          if (i >= 0) {
            const out = buf.subarray(0, i + needle.length)
            buf = buf.subarray(i + needle.length)
            resolve(out)
            return true
          }
          return false
        }
        if (!check()) waiters.push({ check, resolve })
      })
    },
    readAll() {
      return new Promise((resolve) => {
        const check = () => {
          if (closed) {
            const out = buf
            buf = Buffer.alloc(0)
            resolve(out)
            return true
          }
          return false
        }
        if (!check()) waiters.push({ check, resolve })
      })
    },
  }
}

async function connectTo(port) {
  const socket = net.createConnection({ host: "127.0.0.1", port })
  await new Promise((resolve, reject) => {
    socket.once("connect", resolve)
    socket.once("error", reject)
  })
  return makeConn(socket)
}

const portBytes = (p) => Buffer.from([(p >> 8) & 0xff, p & 0xff])

function socksConnectRequest(hostBuf, port) {
  return Buffer.concat([Buffer.from([0x05, 0x01, 0x00, 0x01]), hostBuf, portBytes(port)])
}

async function withProxy(options, fn) {
  const target = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/plain" })
    res.end(`target-ok:${req.method}:${req.url}:${req.headers["x-test"] || ""}`)
  })
  await new Promise((r) => target.listen(0, "127.0.0.1", r))
  const targetPort = target.address().port

  const cfg = normalizeConfig({ listen: "127.0.0.1", port: 0, ...options }, {})
  const { server, stats } = createMixedServer(cfg, () => {})
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  const proxyPort = server.address().port

  try {
    await fn({ proxyPort, targetPort, cfg, stats })
  } finally {
    server.close()
    target.close()
    target.closeAllConnections?.()
  }
}

test("SOCKS5 no-auth CONNECT tunnels TCP", async () => {
  await withProxy({}, async ({ proxyPort, targetPort, stats }) => {
    const c = await connectTo(proxyPort)
    try {
      c.write(Buffer.from([0x05, 0x01, 0x00]))
      assert.deepEqual(await c.readBytes(2), Buffer.from([0x05, 0x00]))

      c.write(socksConnectRequest(Buffer.from([127, 0, 0, 1]), targetPort))
      const rep = await c.readBytes(10)
      assert.equal(rep[0], 0x05)
      assert.equal(rep[1], 0x00)

      c.write("GET /socks HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n")
      const all = (await c.readAll()).toString()
      assert.match(all, /target-ok:GET:\/socks/)
      assert.equal(stats.total, 1)
      assert.equal(stats.byProtocol.socks5, 1)
      assert.ok(stats.bytesUp > 0)
      assert.ok(stats.bytesDown > 0)
    } finally {
      c.destroy()
    }
  })
})

test("SOCKS5 domain address type resolves through the proxy", async () => {
  await withProxy({}, async ({ proxyPort, targetPort }) => {
    const c = await connectTo(proxyPort)
    try {
      c.write(Buffer.from([0x05, 0x01, 0x00]))
      await c.readBytes(2)
      const host = Buffer.from("localhost")
      c.write(Buffer.concat([Buffer.from([0x05, 0x01, 0x00, 0x03, host.length]), host, portBytes(targetPort)]))
      const rep = await c.readBytes(10)
      assert.equal(rep[1], 0x00)
      c.write("GET /domain HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n")
      const all = (await c.readAll()).toString()
      assert.match(all, /target-ok:GET:\/domain/)
    } finally {
      c.destroy()
    }
  })
})

test("SOCKS5 auth: rejects no-auth offer, accepts username/password", async () => {
  await withProxy({ username: "u", password: "p" }, async ({ proxyPort, targetPort }) => {
    const bad = await connectTo(proxyPort)
    bad.write(Buffer.from([0x05, 0x01, 0x00]))
    assert.deepEqual(await bad.readBytes(2), Buffer.from([0x05, 0xff]))
    bad.destroy()

    const wrong = await connectTo(proxyPort)
    wrong.write(Buffer.from([0x05, 0x01, 0x02]))
    assert.deepEqual(await wrong.readBytes(2), Buffer.from([0x05, 0x02]))
    wrong.write(Buffer.concat([Buffer.from([0x01, 1, 0x75]), Buffer.from([1, 0x78])])) // u / x
    assert.deepEqual(await wrong.readBytes(2), Buffer.from([0x01, 0x01]))
    wrong.destroy()

    const c = await connectTo(proxyPort)
    try {
      c.write(Buffer.from([0x05, 0x01, 0x02]))
      assert.deepEqual(await c.readBytes(2), Buffer.from([0x05, 0x02]))
      c.write(Buffer.concat([Buffer.from([0x01, 1, 0x75]), Buffer.from([1, 0x70])])) // u / p
      assert.deepEqual(await c.readBytes(2), Buffer.from([0x01, 0x00]))

      c.write(socksConnectRequest(Buffer.from([127, 0, 0, 1]), targetPort))
      const rep = await c.readBytes(10)
      assert.equal(rep[1], 0x00)
      c.write("GET /auth HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n")
      const all = (await c.readAll()).toString()
      assert.match(all, /target-ok:GET:\/auth/)
    } finally {
      c.destroy()
    }
  })
})

test("SOCKS5 unsupported command returns 0x07", async () => {
  await withProxy({}, async ({ proxyPort, targetPort }) => {
    const c = await connectTo(proxyPort)
    try {
      c.write(Buffer.from([0x05, 0x01, 0x00]))
      await c.readBytes(2)
      c.write(Buffer.concat([Buffer.from([0x05, 0x02, 0x00, 0x01, 0, 0, 0, 0]), portBytes(targetPort)])) // BIND
      const rep = await c.readBytes(10)
      assert.equal(rep[1], 0x07)
    } finally {
      c.destroy()
    }
  })
})

test("HTTP CONNECT establishes an HTTPS-capable tunnel", async () => {
  await withProxy({}, async ({ proxyPort, targetPort, stats }) => {
    const c = await connectTo(proxyPort)
    try {
      c.write(
        `CONNECT 127.0.0.1:${targetPort} HTTP/1.1\r\nHost: 127.0.0.1:${targetPort}\r\n\r\n`
      )
      const head = (await c.readUntil("\r\n\r\n")).toString()
      assert.match(head, /^HTTP\/1\.1 200 /)
      c.write("GET /connect HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n")
      const all = (await c.readAll()).toString()
      assert.match(all, /target-ok:GET:\/connect/)
      assert.equal(stats.byProtocol.httpConnect, 1)
    } finally {
      c.destroy()
    }
  })
})

test("HTTP forward proxy rewrites absolute-form http:// requests", async () => {
  await withProxy({}, async ({ proxyPort, targetPort, stats }) => {
    const c = await connectTo(proxyPort)
    try {
      c.write(
        `GET http://127.0.0.1:${targetPort}/hello?x=1 HTTP/1.1\r\n` +
          `Host: 127.0.0.1:${targetPort}\r\n` +
          `X-Test: abc\r\n\r\n`
      )
      const all = (await c.readAll()).toString()
      assert.match(all, /^HTTP\/1\.1 200 /)
      assert.match(all, /target-ok:GET:\/hello\?x=1:abc/)
      assert.equal(stats.byProtocol.http, 1)
    } finally {
      c.destroy()
    }
  })
})

test("HTTP auth: 407 without Proxy-Authorization, 200 with correct Basic", async () => {
  await withProxy({ username: "u", password: "p" }, async ({ proxyPort, targetPort }) => {
    const noAuth = await connectTo(proxyPort)
    try {
      noAuth.write(`GET http://127.0.0.1:${targetPort}/x HTTP/1.1\r\nHost: h\r\n\r\n`)
      const all = (await noAuth.readAll()).toString()
      assert.match(all, /^HTTP\/1\.1 407 /)
      assert.match(all, /Proxy-Authenticate: Basic/i)
    } finally {
      noAuth.destroy()
    }

    const c = await connectTo(proxyPort)
    try {
      const token = Buffer.from("u:p").toString("base64")
      c.write(
        `GET http://127.0.0.1:${targetPort}/ok HTTP/1.1\r\n` +
          `Host: 127.0.0.1:${targetPort}\r\n` +
          `Proxy-Authorization: Basic ${token}\r\n\r\n`
      )
      const all = (await c.readAll()).toString()
      assert.match(all, /^HTTP\/1\.1 200 /)
      assert.match(all, /target-ok:GET:\/ok/)
    } finally {
      c.destroy()
    }
  })
})

test("HTTP CONNECT requires auth when configured", async () => {
  await withProxy({ username: "u", password: "p" }, async ({ proxyPort, targetPort }) => {
    const c = await connectTo(proxyPort)
    try {
      c.write(`CONNECT 127.0.0.1:${targetPort} HTTP/1.1\r\nHost: h\r\n\r\n`)
      const all = (await c.readAll()).toString()
      assert.match(all, /^HTTP\/1\.1 407 /)
    } finally {
      c.destroy()
    }
  })
})

test("mixed port serves SOCKS5 and HTTP side by side", async () => {
  await withProxy({}, async ({ proxyPort, targetPort, stats }) => {
    const s = await connectTo(proxyPort)
    const h = await connectTo(proxyPort)
    try {
      s.write(Buffer.from([0x05, 0x01, 0x00]))
      assert.deepEqual(await s.readBytes(2), Buffer.from([0x05, 0x00]))
      s.write(socksConnectRequest(Buffer.from([127, 0, 0, 1]), targetPort))
      assert.equal((await s.readBytes(10))[1], 0x00)
      s.write("GET /m-socks HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n")
      assert.match((await s.readAll()).toString(), /target-ok:GET:\/m-socks/)

      h.write(`GET http://127.0.0.1:${targetPort}/m-http HTTP/1.1\r\nHost: h\r\n\r\n`)
      assert.match((await h.readAll()).toString(), /target-ok:GET:\/m-http/)
      assert.equal(stats.total, 2)
    } finally {
      s.destroy()
      h.destroy()
    }
  })
})

test("connection refused maps to 0x05 on SOCKS5", async () => {
  await withProxy({}, async ({ proxyPort }) => {
    // grab an ephemeral port then close it so nothing listens there
    const probe = net.createServer()
    await new Promise((r) => probe.listen(0, "127.0.0.1", r))
    const deadPort = probe.address().port
    await new Promise((r) => probe.close(r))

    const c = await connectTo(proxyPort)
    try {
      c.write(Buffer.from([0x05, 0x01, 0x00]))
      await c.readBytes(2)
      c.write(socksConnectRequest(Buffer.from([127, 0, 0, 1]), deadPort))
      const rep = await c.readBytes(10)
      assert.equal(rep[1], 0x05)
    } finally {
      c.destroy()
    }
  })
})

test("active connections can be closed by destroying the client socket", async () => {
  await withProxy({}, async ({ proxyPort, targetPort, stats }) => {
    const c = await connectTo(proxyPort)
    try {
      c.write(Buffer.from([0x05, 0x01, 0x00]))
      await c.readBytes(2)
      c.write(socksConnectRequest(Buffer.from([127, 0, 0, 1]), targetPort))
      assert.equal((await c.readBytes(10))[1], 0x00)
      // keep the tunnel open without sending a request
      assert.equal(stats.active.size, 1)
      for (const conn of stats.active.values()) conn.client.destroy()
      await new Promise((r) => setTimeout(r, 100))
      assert.equal(stats.active.size, 0)
      assert.equal(stats.recent.length, 1)
    } finally {
      c.destroy()
    }
  })
})

test("protocol toggles: disabling socks5 rejects 0x05 clients, disabling http rejects HTTP", async () => {
  await withProxy({ socks5: false }, async ({ proxyPort }) => {
    const c = await connectTo(proxyPort)
    try {
      c.write(Buffer.from([0x05, 0x01, 0x00]))
      const all = await c.readAll()
      assert.equal(all.length, 0)
    } finally {
      c.destroy()
    }
  })
  await withProxy({ http: false }, async ({ proxyPort }) => {
    const c = await connectTo(proxyPort)
    try {
      c.write("GET http://example.com/ HTTP/1.1\r\nHost: example.com\r\n\r\n")
      const all = await c.readAll()
      assert.equal(all.length, 0)
    } finally {
      c.destroy()
    }
  })
})
