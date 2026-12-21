import { normalizeConfig } from "./src/config.mjs"
import { createMixedServer } from "./src/server.mjs"
import { pipeSockets, connectTcp } from "./src/tunnel.mjs"

const instances = new Map()

function makeLog(input) {
  return (level, message) => {
    try {
      const logFn = input && input.client && input.client.app && input.client.app.log
      if (typeof logFn === "function") {
        void logFn({
          body: { service: "socks5-magpie-plugin", level, message: String(message) },
        })
        return
      }
    } catch {}
    try {
      console.error(`[socks5-magpie-plugin] ${level}: ${message}`)
    } catch {}
  }
}

/**
 * Magpie plugin entry. Starts a mixed SOCKS5 + HTTP proxy inside the plugin
 * host process; the host restarting reloads this function and re-listens.
 */
export const Socks5Plugin = async (input, options) => {
  const log = makeLog(input)

  let cfg
  try {
    cfg = normalizeConfig(options)
  } catch (e) {
    log("error", `configuration error: ${e.message}`)
    return {}
  }

  const { server, state } = createMixedServer(cfg, log)
  let attempts = 0

  const start = () => {
    try {
      server.listen({ host: cfg.listen, port: cfg.port })
    } catch (e) {
      log("error", `listen failed: ${e.message}`)
    }
  }

  server.on("error", (err) => {
    if (err && err.code === "EADDRINUSE" && attempts < 10) {
      attempts += 1
      log("warn", `port ${cfg.port} is in use, retrying in 500ms (attempt ${attempts})`)
      setTimeout(start, 500)
      return
    }
    log("error", `server error: ${err && err.message ? err.message : err}`)
  })

  server.on("listening", () => {
    const addr = server.address()
    log(
      "info",
      `listening on ${addr.address}:${addr.port} ` +
        `(socks5=${cfg.socks5 ? "on" : "off"}, http=${cfg.http ? "on" : "off"}, auth=${cfg.requireAuth ? "on" : "off"})`
    )
  })

  start()
  instances.set("default", { server, state, cfg })
  return {}
}

export const _internal = { normalizeConfig, createMixedServer, connectTcp, pipeSockets, instances }
