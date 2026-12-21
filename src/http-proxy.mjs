import { safeEqual, parseHostPort, parseBasicAuth, stripIpv6Brackets } from "./util.mjs"
import { connectTcp, pipeSockets } from "./tunnel.mjs"

const REASONS = {
  400: "Bad Request",
  407: "Proxy Authentication Required",
  408: "Request Timeout",
  431: "Request Header Fields Too Large",
  502: "Bad Gateway",
  504: "Gateway Timeout",
}

export function createHttpProxyHandler(cfg, stats, log) {
  return function handle(socket, initial, conn) {
    let buf = initial && initial.length ? Buffer.from(initial) : Buffer.alloc(0)
    const MAX_HEADER_BYTES = 64 * 1024

    const sendError = (code, extraHeaders = "") => {
      const reason = REASONS[code] || "Error"
      const text = `${code} ${reason}`
      try {
        socket.end(
          `HTTP/1.1 ${text}\r\n` +
            `Content-Type: text/plain; charset=utf-8\r\n` +
            `Content-Length: ${Buffer.byteLength(text)}\r\n` +
            `Connection: close\r\n` +
            extraHeaders +
            `\r\n` +
            text
        )
      } catch {}
    }

    const onData = (chunk) => {
      if (chunk && chunk.length) buf = buf.length ? Buffer.concat([buf, chunk]) : chunk
      if (buf.length > MAX_HEADER_BYTES) {
        socket.removeListener("data", onData)
        if (stats && conn) stats.closeConn(conn)
        return sendError(431)
      }
      const idx = buf.indexOf("\r\n\r\n")
      if (idx === -1) return
      socket.removeListener("data", onData)
      socket.pause()
      const headText = buf.subarray(0, idx).toString("latin1")
      const rest = buf.subarray(idx + 4)
      try {
        handleRequest(headText, rest)
      } catch (e) {
        if (log) log("warn", `http handler error: ${e.message}`)
        if (stats && conn) stats.closeConn(conn)
        sendError(400)
      }
    }

    const handleRequest = (headText, rest) => {
      const lines = headText.split("\r\n")
      const first = lines[0] || ""
      const parts = first.split(" ")
      if (parts.length < 3) {
        if (stats && conn) stats.closeConn(conn)
        return sendError(400)
      }
      const [method, target, version] = parts
      if (!/^HTTP\/1\.[01]$/.test(version)) {
        if (stats && conn) stats.closeConn(conn)
        return sendError(400)
      }

      const headerLines = lines.slice(1)
      const headers = new Map()
      for (const line of headerLines) {
        const i = line.indexOf(":")
        if (i <= 0) continue
        const k = line.slice(0, i).trim().toLowerCase()
        if (!headers.has(k)) headers.set(k, line.slice(i + 1).trim())
      }

      if (cfg.requireAuth) {
        const auth = parseBasicAuth(headers.get("proxy-authorization"))
        const ok = auth && safeEqual(auth.username, cfg.username) && safeEqual(auth.password, cfg.password)
        if (!ok) {
          if (stats && conn) stats.closeConn(conn)
          return sendError(407, `Proxy-Authenticate: Basic realm="proxy-magpie-plugin"\r\n`)
        }
      }

      if (method.toUpperCase() === "CONNECT") {
        const hp = parseHostPort(target)
        if (!hp) {
          if (stats && conn) stats.closeConn(conn)
          return sendError(400)
        }
        connectTcp(hp.host, hp.port, cfg.connectTimeoutMs).then(
          (upstream) => {
            if (socket.destroyed) {
              upstream.destroy()
              return
            }
            if (stats && conn) stats.openConn(conn, "httpConnect", hp.host, hp.port, socket)
            socket.write("HTTP/1.1 200 Connection Established\r\nProxy-Agent: proxy-magpie-plugin\r\n\r\n")
            if (rest.length) upstream.write(rest)
            socket.resume()
            pipeSockets(socket, upstream, cfg, stats, log, conn)
          },
          (err) => {
            if (log) log("debug", `http CONNECT failed: ${err.code || err.message}`)
            if (stats) stats.addError(`http CONNECT failed: ${err.code || err.message}`)
            if (stats && conn) stats.closeConn(conn)
            sendError(err && err.code === "ETIMEDOUT" ? 504 : 502)
          }
        )
        return
      }

      let url
      try {
        url = new URL(target)
      } catch {
        if (stats && conn) stats.closeConn(conn)
        return sendError(400)
      }
      if (url.protocol !== "http:") {
        if (stats && conn) stats.closeConn(conn)
        return sendError(400)
      }
      const hostname = stripIpv6Brackets(url.hostname)
      const port = url.port ? Number(url.port) : 80
      if (!hostname || !Number.isInteger(port) || port < 1 || port > 65535) {
        if (stats && conn) stats.closeConn(conn)
        return sendError(400)
      }

      const out = [`${method} ${url.pathname}${url.search} ${version}`]
      let hasHost = false
      for (const line of headerLines) {
        const i = line.indexOf(":")
        if (i <= 0) continue
        const k = line.slice(0, i).trim().toLowerCase()
        if (k === "proxy-authorization" || k === "proxy-connection" || k === "connection") continue
        if (k === "host") hasHost = true
        out.push(line)
      }
      if (!hasHost) out.push(`Host: ${url.host}`)
      out.push("Connection: close")
      const headOut = out.join("\r\n") + "\r\n\r\n"

      connectTcp(hostname, port, cfg.connectTimeoutMs).then(
        (upstream) => {
          if (socket.destroyed) {
            upstream.destroy()
            return
          }
          if (stats && conn) stats.openConn(conn, "http", hostname, port, socket)
          upstream.write(headOut)
          if (rest.length) upstream.write(rest)
          socket.resume()
          pipeSockets(socket, upstream, cfg, stats, log, conn)
        },
        (err) => {
          if (log) log("debug", `http forward failed: ${err.code || err.message}`)
          if (stats) stats.addError(`http forward failed: ${err.code || err.message}`)
          if (stats && conn) stats.closeConn(conn)
          sendError(err && err.code === "ETIMEDOUT" ? 504 : 502)
        }
      )
    }

    socket.on("data", onData)
    if (buf.length) onData(Buffer.alloc(0))
  }
}
