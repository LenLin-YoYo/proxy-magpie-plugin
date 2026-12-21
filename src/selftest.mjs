// 「自检」：从插件内部连自己的监听端口，经代理访问一个测试 URL，确认代理链路真的可用。
// 返回 { ok, status, ms, message }；不写任何请求内容日志。

import net from "node:net"

const PROBE_HOST = "example.com"
const PROBE_PORT = 80

function localProbeHost(listen) {
  const h = String(listen ?? "").trim()
  if (h === "0.0.0.0") return "127.0.0.1"
  if (h === "::" || h === "[::]") return "::1"
  if (h === "localhost") return "127.0.0.1"
  return h.replace(/^\[|\]$/g, "")
}

function statusFromResponse(text) {
  const m = /^HTTP\/1\.[01] (\d{3})/.exec(text)
  return m ? Number(m[1]) : 0
}

/**
 * @param {object} p
 * @param {string} p.listen  configured listen address
 * @param {number} p.port    actual listening port
 * @param {object} p.cfg     normalized config (for auth + enabled protocols)
 * @param {number} [p.timeoutMs]
 */
export function runSelfTest({ listen, port, cfg, timeoutMs = 8000 }) {
  return new Promise((resolve) => {
    const started = Date.now()
    const host = localProbeHost(listen)
    const socket = net.createConnection({ host, port })
    let buf = Buffer.alloc(0)
    let stage = "connecting"
    let done = false

    const finish = (ok, status, message) => {
      if (done) return
      done = true
      clearTimeout(timer)
      try {
        socket.destroy()
      } catch {}
      resolve({ ok, status: status || 0, ms: Date.now() - started, message: message || (ok ? `HTTP ${status}` : "failed") })
    }

    const timer = setTimeout(() => finish(false, 0, `timeout after ${timeoutMs}ms`), timeoutMs)
    if (timer.unref) timer.unref()

    const httpRequest = () => {
      const auth = cfg.requireAuth
        ? `Proxy-Authorization: Basic ${Buffer.from(`${cfg.username}:${cfg.password}`).toString("base64")}\r\n`
        : ""
      socket.write(
        `GET http://${PROBE_HOST}:${PROBE_PORT}/ HTTP/1.1\r\n` +
          `Host: ${PROBE_HOST}\r\n${auth}Connection: close\r\n\r\n`
      )
      stage = "wait-http"
    }

    const socksRequest = () => {
      if (cfg.requireAuth) {
        const u = Buffer.from(cfg.username, "utf8")
        const p = Buffer.from(cfg.password, "utf8")
        socket.write(Buffer.concat([Buffer.from([0x01, u.length]), u, Buffer.from([p.length]), p]))
        stage = "socks-auth"
      } else {
        const hostBuf = Buffer.from(PROBE_HOST, "utf8")
        socket.write(
          Buffer.concat([
            Buffer.from([0x05, 0x01, 0x00, 0x03, hostBuf.length]),
            hostBuf,
            Buffer.from([(PROBE_PORT >> 8) & 0xff, PROBE_PORT & 0xff]),
          ])
        )
        stage = "socks-reply"
      }
    }

    socket.on("error", (e) => finish(false, 0, e.code || e.message))

    socket.on("connect", () => {
      if (cfg.http) {
        httpRequest()
      } else {
        stage = "socks-greeting"
        socket.write(Buffer.from([0x05, 0x01, cfg.requireAuth ? 0x02 : 0x00]))
      }
    })

    socket.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk])

      if (stage === "wait-http") {
        const idx = buf.indexOf("\r\n")
        if (idx < 0) return
        const status = statusFromResponse(buf.subarray(0, idx).toString("latin1"))
        if (status >= 200 && status < 400) finish(true, status, `HTTP ${status}`)
        else finish(false, status, status ? `HTTP ${status}` : "bad response")
        return
      }

      if (stage === "socks-greeting") {
        if (buf.length < 2) return
        const method = buf[1]
        buf = buf.subarray(2)
        if (method === 0x02) return socksRequest()
        if (method === 0x00) {
          // no-auth accepted: send request
          const hostBuf = Buffer.from(PROBE_HOST, "utf8")
          socket.write(
            Buffer.concat([
              Buffer.from([0x05, 0x01, 0x00, 0x03, hostBuf.length]),
              hostBuf,
              Buffer.from([(PROBE_PORT >> 8) & 0xff, PROBE_PORT & 0xff]),
            ])
          )
          stage = "socks-reply"
          return
        }
        return finish(false, 0, `socks method rejected (0x${Number(method).toString(16)})`)
      }

      if (stage === "socks-auth") {
        if (buf.length < 2) return
        if (buf[1] !== 0x00) return finish(false, 0, "socks auth failed")
        buf = buf.subarray(2)
        const hostBuf = Buffer.from(PROBE_HOST, "utf8")
        socket.write(
          Buffer.concat([
            Buffer.from([0x05, 0x01, 0x00, 0x03, hostBuf.length]),
            hostBuf,
            Buffer.from([(PROBE_PORT >> 8) & 0xff, PROBE_PORT & 0xff]),
          ])
        )
        stage = "socks-reply"
        return
      }

      if (stage === "socks-reply") {
        if (buf.length < 10) return
        const rep = buf[1]
        if (rep !== 0x00) return finish(false, 0, `socks connect failed (0x${Number(rep).toString(16)})`)
        buf = Buffer.alloc(0)
        socket.write(`GET / HTTP/1.1\r\nHost: ${PROBE_HOST}\r\nConnection: close\r\n\r\n`)
        stage = "wait-http"
        return
      }
    })
  })
}
