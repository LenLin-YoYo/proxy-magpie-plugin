/**
 * In-memory counters + active connection registry for the proxy server.
 * Nothing here is written to disk logs; only aggregated state is published
 * to the plugin page (and only host:port metadata, never payloads).
 */
export function createStats() {
  const active = new Map()
  const recent = []
  const errors = []
  const byProtocol = { socks5: 0, http: 0, httpConnect: 0 }
  let nextId = 1

  const stats = {
    startedAt: Date.now(),
    total: 0,
    bytesUp: 0,
    bytesDown: 0,
    rejected: 0,
    byProtocol,
    errors,
    recent,
    active,
  }

  stats.newConn = () => ({
    id: nextId++,
    proto: null,
    host: "",
    port: 0,
    startedAt: Date.now(),
    bytesUp: 0,
    bytesDown: 0,
    client: null,
  })

  stats.openConn = (conn, proto, host, port, client) => {
    conn.proto = proto
    conn.host = host
    conn.port = port
    conn.client = client
    conn.openedAt = Date.now()
    active.set(conn.id, conn)
    if (proto === "socks5") byProtocol.socks5 += 1
    else if (proto === "httpConnect") byProtocol.httpConnect += 1
    else byProtocol.http += 1
  }

  stats.closeConn = (conn) => {
    if (!conn || conn.closed) return
    conn.closed = true
    if (active.get(conn.id) === conn) active.delete(conn.id)
    if (!conn.proto) return // handshake aborted before a tunnel was established
    recent.unshift({
      id: conn.id,
      proto: conn.proto,
      host: conn.host,
      port: conn.port,
      startedAt: conn.startedAt,
      endedAt: Date.now(),
      bytesUp: conn.bytesUp,
      bytesDown: conn.bytesDown,
    })
    if (recent.length > 20) recent.length = 20
  }

  stats.addError = (message) => {
    errors.push({ at: Date.now(), message: String(message ?? "").replace(/\s+/g, " ").slice(0, 200) })
    if (errors.length > 20) errors.splice(0, errors.length - 20)
  }

  stats.closeAllActive = () => {
    for (const conn of [...active.values()]) {
      try {
        conn.client?.destroy()
      } catch {}
    }
  }

  return stats
}

export function snapshotStats(stats, { showConnections = true, now = Date.now() } = {}) {
  if (!stats) return null
  const mapConn = (c) => ({
    id: c.id,
    proto: c.proto,
    host: c.host,
    port: c.port,
    startedAt: c.startedAt,
    bytesUp: c.bytesUp,
    bytesDown: c.bytesDown,
    ageSec: Math.max(0, Math.round((now - c.startedAt) / 1000)),
  })
  return {
    active: stats.active.size,
    total: stats.total,
    bytesUp: stats.bytesUp,
    bytesDown: stats.bytesDown,
    rejected: stats.rejected,
    byProtocol: { ...stats.byProtocol },
    errors: stats.errors.slice(-10),
    connections: showConnections ? [...stats.active.values()].map(mapConn) : [],
    recent: showConnections
      ? stats.recent.slice(0, 20).map((c) => ({ ...mapConn(c), endedAt: c.endedAt }))
      : [],
    startedAt: stats.startedAt,
  }
}
