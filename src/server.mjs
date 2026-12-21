import net from "node:net"
import { createStats } from "./stats.mjs"
import { createSocks5Handler } from "./socks5.mjs"
import { createHttpProxyHandler } from "./http-proxy.mjs"

export function looksLikeHttp(chunk) {
  if (!chunk || !chunk.length) return false
  const b = chunk[0]
  // HTTP methods are uppercase ASCII letters (CONNECT, GET, POST, ...)
  return b >= 0x41 && b <= 0x5a
}

export function createMixedServer(cfg, log) {
  const stats = createStats()
  const socks5 = createSocks5Handler(cfg, stats, log)
  const http = createHttpProxyHandler(cfg, stats, log)

  const server = net.createServer({ allowHalfOpen: true }, (socket) => {
    stats.total += 1
    if (stats.active.size >= cfg.maxConnections) {
      stats.rejected += 1
      socket.destroy()
      return
    }
    const conn = stats.newConn()
    socket.on("error", () => {})
    socket.once("data", (chunk) => {
      if (cfg.socks5 && chunk[0] === 0x05) return socks5(socket, chunk, conn)
      if (cfg.http && looksLikeHttp(chunk)) return http(socket, chunk, conn)
      stats.rejected += 1
      stats.closeConn(conn)
      socket.destroy()
    })
    socket.once("close", () => {
      // make sure aborted handshakes never leak into the active registry
      if (stats.active.get(conn.id) === conn) stats.closeConn(conn)
    })
  })

  server.stats = stats
  return { server, stats }
}
