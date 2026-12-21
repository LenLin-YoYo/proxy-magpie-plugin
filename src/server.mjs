import net from "node:net"
import { createSocks5Handler } from "./socks5.mjs"
import { createHttpProxyHandler } from "./http-proxy.mjs"

export function looksLikeHttp(chunk) {
  if (!chunk || !chunk.length) return false
  const b = chunk[0]
  // HTTP methods are uppercase ASCII letters (CONNECT, GET, POST, ...)
  return b >= 0x41 && b <= 0x5a
}

export function createMixedServer(cfg, log) {
  const state = {
    active: 0,
    total: 0,
    bytesUp: 0,
    bytesDown: 0,
    rejected: 0,
    startedAt: Date.now(),
  }
  const socks5 = createSocks5Handler(cfg, state, log)
  const http = createHttpProxyHandler(cfg, state, log)

  const server = net.createServer({ allowHalfOpen: true }, (socket) => {
    state.total += 1
    if (state.active >= cfg.maxConnections) {
      state.rejected += 1
      socket.destroy()
      return
    }
    socket.on("error", () => {})
    socket.once("data", (chunk) => {
      if (cfg.socks5 && chunk[0] === 0x05) return socks5(socket, chunk)
      if (cfg.http && looksLikeHttp(chunk)) return http(socket, chunk)
      state.rejected += 1
      socket.destroy()
    })
  })

  server.state = state
  return { server, state }
}
