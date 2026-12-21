import net from "node:net"

export function connectTcp(host, port, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false
    let socket
    try {
      socket = net.createConnection({ host, port })
    } catch (e) {
      reject(e)
      return
    }

    const finish = (err) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (err) {
        try {
          socket.destroy()
        } catch {}
        reject(err)
      } else {
        resolve(socket)
      }
    }

    const timer = setTimeout(() => {
      const err = new Error(`connect timeout to ${host}:${port}`)
      err.code = "ETIMEDOUT"
      finish(err)
    }, Math.max(1, timeoutMs))
    if (timer.unref) timer.unref()

    socket.once("connect", () => finish())
    socket.once("error", (err) => finish(err))
    socket.once("close", () => {
      if (!settled) {
        const err = new Error(`connection closed before connect to ${host}:${port}`)
        err.code = "ECONNREFUSED"
        finish(err)
      }
    })
  })
}

/**
 * Wire two connected sockets together (bidirectional), with optional idle
 * timeout and byte counters. `state.active` is decremented once on teardown.
 */
export function pipeSockets(client, upstream, cfg, state, log) {
  let done = false
  let idleTimer = null

  const finish = () => {
    if (done) return
    done = true
    if (idleTimer) {
      clearTimeout(idleTimer)
      idleTimer = null
    }
    if (state && typeof state.active === "number") state.active = Math.max(0, state.active - 1)
    try {
      client.destroy()
    } catch {}
    try {
      upstream.destroy()
    } catch {}
  }

  const bump = () => {
    if (!cfg.idleTimeoutSec) return
    if (idleTimer) clearTimeout(idleTimer)
    idleTimer = setTimeout(() => {
      if (log) log("debug", `idle timeout after ${cfg.idleTimeoutSec}s`)
      finish()
    }, cfg.idleTimeoutSec * 1000)
    if (idleTimer.unref) idleTimer.unref()
  }

  client.on("error", finish)
  upstream.on("error", finish)
  client.on("close", finish)
  upstream.on("close", finish)

  if (cfg.idleTimeoutSec > 0) {
    client.on("data", bump)
    upstream.on("data", bump)
    bump()
  }
  if (state) {
    client.on("data", (d) => {
      state.bytesUp += d.length
    })
    upstream.on("data", (d) => {
      state.bytesDown += d.length
    })
  }

  client.pipe(upstream)
  upstream.pipe(client)
  return finish
}
