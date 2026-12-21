import { safeEqual, ipv6ToString } from "./util.mjs"
import { connectTcp, pipeSockets } from "./tunnel.mjs"

export const SOCKS5_REPLY = {
  SUCCEEDED: 0x00,
  GENERAL_FAILURE: 0x01,
  NOT_ALLOWED: 0x02,
  NETWORK_UNREACHABLE: 0x03,
  HOST_UNREACHABLE: 0x04,
  CONNECTION_REFUSED: 0x05,
  TTL_EXPIRED: 0x06,
  COMMAND_NOT_SUPPORTED: 0x07,
  ADDRESS_TYPE_NOT_SUPPORTED: 0x08,
}

export function mapConnectError(err) {
  const code = err && err.code
  switch (code) {
    case "ECONNREFUSED":
      return SOCKS5_REPLY.CONNECTION_REFUSED
    case "ENETUNREACH":
      return SOCKS5_REPLY.NETWORK_UNREACHABLE
    case "EHOSTUNREACH":
      return SOCKS5_REPLY.HOST_UNREACHABLE
    case "ETIMEDOUT":
      return SOCKS5_REPLY.TTL_EXPIRED
    case "EACCES":
    case "EPERM":
      return SOCKS5_REPLY.NOT_ALLOWED
    default:
      return SOCKS5_REPLY.GENERAL_FAILURE
  }
}

function replyBuffer(rep) {
  // VER REP RSV ATYP(IPv4) BND.ADDR=0.0.0.0 BND.PORT=0
  return Buffer.from([0x05, rep, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00])
}

export function createSocks5Handler(cfg, stats, log) {
  return function handle(socket, initial, conn) {
    let buf = initial && initial.length ? Buffer.from(initial) : Buffer.alloc(0)
    let stage = "greeting"

    const onData = (chunk) => {
      if (chunk && chunk.length) buf = buf.length ? Buffer.concat([buf, chunk]) : chunk
      try {
        advance()
      } catch (e) {
        if (log) log("warn", `socks5 handler error: ${e.message}`)
        socket.destroy()
      }
    }

    const rejectMethods = () => {
      stage = "closed"
      socket.end(Buffer.from([0x05, 0xff]))
    }

    const fail = (rep) => {
      stage = "closed"
      if (stats && conn) stats.closeConn(conn)
      socket.end(replyBuffer(rep))
    }

    const parseRequest = () => {
      if (buf.length < 4) return null
      const cmd = buf[1]
      const atyp = buf[3]
      let host
      let addrStart
      if (atyp === 0x01) {
        if (buf.length < 4 + 4 + 2) return null
        host = `${buf[4]}.${buf[5]}.${buf[6]}.${buf[7]}`
        addrStart = 8
      } else if (atyp === 0x03) {
        if (buf.length < 5) return null
        const len = buf[4]
        if (len === 0) return { error: SOCKS5_REPLY.GENERAL_FAILURE }
        if (buf.length < 5 + len + 2) return null
        host = buf.subarray(5, 5 + len).toString("utf8")
        addrStart = 5 + len
      } else if (atyp === 0x04) {
        if (buf.length < 4 + 16 + 2) return null
        host = ipv6ToString(buf.subarray(4, 20))
        addrStart = 20
      } else {
        return { error: SOCKS5_REPLY.ADDRESS_TYPE_NOT_SUPPORTED }
      }
      const port = buf.readUInt16BE(addrStart)
      return { cmd, atyp, host, port, consumed: addrStart + 2 }
    }

    const advance = () => {
      while (true) {
        if (socket.destroyed || stage === "closed" || stage === "connecting") return

        if (stage === "greeting") {
          if (buf.length < 2) return
          if (buf[0] !== 0x05) {
            socket.destroy()
            return
          }
          const nmethods = buf[1]
          if (buf.length < 2 + nmethods) return
          const methods = buf.subarray(2, 2 + nmethods)
          buf = buf.subarray(2 + nmethods)
          if (cfg.requireAuth) {
            if (!methods.includes(0x02)) return rejectMethods()
            socket.write(Buffer.from([0x05, 0x02]))
            stage = "auth"
          } else {
            if (!methods.includes(0x00)) return rejectMethods()
            socket.write(Buffer.from([0x05, 0x00]))
            stage = "request"
          }
          continue
        }

        if (stage === "auth") {
          if (buf.length < 2) return
          if (buf[0] !== 0x01) {
            socket.destroy()
            return
          }
          const ulen = buf[1]
          if (buf.length < 2 + ulen + 1) return
          const plen = buf[2 + ulen]
          if (buf.length < 2 + ulen + 1 + plen) return
          const user = buf.subarray(2, 2 + ulen).toString("utf8")
          const pass = buf.subarray(3 + ulen, 3 + ulen + plen).toString("utf8")
          buf = buf.subarray(3 + ulen + plen)
          const ok = safeEqual(user, cfg.username) && safeEqual(pass, cfg.password)
          socket.write(Buffer.from([0x01, ok ? 0x00 : 0x01]))
          if (!ok) {
            stage = "closed"
            socket.end()
            return
          }
          stage = "request"
          continue
        }

        if (stage === "request") {
          if (buf.length < 4) return
          if (buf[0] !== 0x05) {
            socket.destroy()
            return
          }
          const parsed = parseRequest()
          if (!parsed) return
          if (parsed.error) return fail(parsed.error)
          const rest = buf.subarray(parsed.consumed)
          buf = Buffer.alloc(0)
          if (parsed.cmd !== 0x01) return fail(SOCKS5_REPLY.COMMAND_NOT_SUPPORTED)
          if (!parsed.port) return fail(SOCKS5_REPLY.GENERAL_FAILURE)

          socket.removeListener("data", onData)
          socket.pause()
          stage = "connecting"

          connectTcp(parsed.host, parsed.port, cfg.connectTimeoutMs).then(
            (upstream) => {
              if (socket.destroyed) {
                upstream.destroy()
                return
              }
              if (stats && conn) stats.openConn(conn, "socks5", parsed.host, parsed.port, socket)
              socket.write(replyBuffer(SOCKS5_REPLY.SUCCEEDED))
              if (rest.length) upstream.write(rest)
              socket.resume()
              pipeSockets(socket, upstream, cfg, stats, log, conn)
            },
            (err) => {
              if (log) log("debug", `socks5 connect failed: ${err.code || err.message}`)
              if (stats) stats.addError(`socks5 connect failed: ${err.code || err.message}`)
              fail(mapConnectError(err))
            }
          )
          return
        }

        return
      }
    }

    socket.on("data", onData)
    if (buf.length) advance()
  }
}
