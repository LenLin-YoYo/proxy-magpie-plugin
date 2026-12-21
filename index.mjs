// proxy-magpie-plugin
//
// 在 magpie 插件宿主（Bun 进程）里常驻一个 HTTP/HTTPS + SOCKS5 代理，并附带一个
// magpie 插件页面（page/index.html）用于管理：
//
//   - 状态：宿主把快照原子写入 page/state.js（window.__PROXY_MAGPIE_PLUGIN_STATE__），
//     页面用 <script src="state.js?t=..."> 轮询读取（沙盒 iframe 不能 fetch）。
//   - 配置/命令：页面通过 magpie.options.set() 写 plugins.json 里的 options，
//     本插件每秒读一次 plugins.json 做热更新（改端口/认证/开关/协议无需重启宿主）。
//   - 命令（启动/停止/重置统计/断开连接/自检）写在 options.cmd = { id, action }，
//     按 id 去重并持久化到配置目录，避免宿主重启后重复执行。

import { dirname } from "node:path"
import { fileURLToPath } from "node:url"

import { normalizeConfig, needsListenerRestart } from "./src/config.mjs"
import { createMixedServer } from "./src/server.mjs"
import { snapshotStats } from "./src/stats.mjs"
import {
  resolveCfgDir,
  readPluginOptions,
  publishPageState,
  readLastCmdId,
  writeLastCmdId,
  readLastResult,
  writeLastResult,
} from "./src/store.mjs"
import { runSelfTest } from "./src/selftest.mjs"

const VERSION = "0.2.8"
const PLUGIN_DIR = dirname(fileURLToPath(import.meta.url))
const POLL_MS = 1000
const HEARTBEAT_MS = 5000
const RUNTIME_KEY = Symbol.for("magpie.proxy-magpie-plugin.runtime")

function makeLog(input) {
  return (level, message) => {
    try {
      const logFn = input && input.client && input.client.app && input.client.app.log
      if (typeof logFn === "function") {
        void logFn({
          body: { service: "proxy-magpie-plugin", level, message: String(message) },
        })
        return
      }
    } catch {}
    try {
      console.error(`[proxy-magpie-plugin] ${level}: ${message}`)
    } catch {}
  }
}

const nowIso = () => new Date().toISOString()

function resetStats(stats) {
  if (!stats) return
  stats.total = 0
  stats.bytesUp = 0
  stats.bytesDown = 0
  stats.rejected = 0
  stats.byProtocol.socks5 = 0
  stats.byProtocol.http = 0
  stats.byProtocol.httpConnect = 0
  stats.errors.length = 0
  stats.recent.length = 0
}

export default async function ProxyPlugin(input, options) {
  const log = makeLog(input)
  const cfgDir = resolveCfgDir()

  // 同一进程里如果被重复加载，先把旧实例收掉（释放端口和定时器）
  const prev = globalThis[RUNTIME_KEY]
  if (prev && typeof prev.dispose === "function") {
    try {
      prev.dispose()
    } catch {}
  }

  const rt = {
    cfgDir,
    log,
    cfg: null,
    stats: null,
    server: null,
    running: false,
    listening: null,
    error: null,
    enabled: true,
    showConnections: true,
    lastCfgJson: "",
    lastCmdId: readLastCmdId(cfgDir),
    lastCmdResult: readLastResult(cfgDir),
    lastStable: "",
    lastWrite: 0,
    pollTimer: null,
    retryTimer: null,
    disposed: false,
    busy: false,
    startedAt: Date.now(),
  }
  globalThis[RUNTIME_KEY] = rt

  const buildPayload = () => ({
    updatedAt: nowIso(),
    version: VERSION,
    running: rt.running,
    enabled: rt.enabled,
    listening: rt.listening,
    error: rt.error,
    protocols: rt.cfg ? { socks5: rt.cfg.socks5, http: rt.cfg.http } : null,
    auth: rt.cfg ? rt.cfg.requireAuth : false,
    publicDomain: rt.cfg ? rt.cfg.publicDomain : "",
    directDomain: rt.cfg ? rt.cfg.directDomain : "",
    publicPort: rt.cfg ? rt.cfg.publicPort : 0,
    stats: rt.stats ? snapshotStats(rt.stats, { showConnections: rt.showConnections }) : null,
    lastCmd: rt.lastCmdResult,
    uptimeSec: Math.max(0, Math.round((Date.now() - rt.startedAt) / 1000)),
  })

  function publish(force = false) {
    try {
      const payload = buildPayload()
      const stable = JSON.stringify({ ...payload, updatedAt: "", uptimeSec: 0 })
      const now = Date.now()
      if (!force && stable === rt.lastStable && now - rt.lastWrite < HEARTBEAT_MS) return
      if (publishPageState(PLUGIN_DIR, payload)) {
        rt.lastStable = stable
        rt.lastWrite = now
      }
    } catch {}
  }

  function stopListener({ quiet = false } = {}) {
    const server = rt.server
    const stats = rt.stats
    rt.server = null
    rt.stats = null
    rt.running = false
    rt.listening = null
    if (rt.retryTimer) {
      clearTimeout(rt.retryTimer)
      rt.retryTimer = null
    }
    if (stats) stats.closeAllActive()
    if (server) {
      try {
        server.close()
      } catch {}
    }
    if (!quiet) publish(true)
  }

  function startListener() {
    if (!rt.cfg || rt.disposed) return
    const cfg = rt.cfg
    const { server, stats } = createMixedServer(cfg, rt.log)
    rt.server = server
    rt.stats = stats
    rt.running = false
    rt.listening = null
    let attempts = 0

    const doListen = () => {
      if (rt.disposed || rt.server !== server) return
      try {
        server.listen({ host: cfg.listen, port: cfg.port })
      } catch (e) {
        onError(e)
      }
    }

    const onError = (err) => {
      if (rt.server !== server) return
      if (err && err.code === "EADDRINUSE" && attempts < 10) {
        attempts += 1
        rt.log("warn", `port ${cfg.port} is in use, retrying in 500ms (attempt ${attempts})`)
        rt.retryTimer = setTimeout(doListen, 500)
        return
      }
      rt.running = false
      rt.listening = null
      rt.error = `listen failed: ${(err && (err.code || err.message)) || err}`
      stats.addError(rt.error)
      rt.log("error", rt.error)
      publish(true)
    }

    server.on("error", onError)
    server.on("listening", () => {
      if (rt.server !== server) return
      const addr = server.address()
      rt.running = true
      rt.error = null
      rt.listening = { host: addr.address, port: addr.port }
      rt.log(
        "info",
        `listening on ${addr.address}:${addr.port} ` +
          `(socks5=${cfg.socks5 ? "on" : "off"}, http=${cfg.http ? "on" : "off"}, auth=${cfg.requireAuth ? "on" : "off"})`
      )
      publish(true)
    })

    doListen()
  }

  function applyConfig(rawOpts) {
    let cfg
    try {
      cfg = normalizeConfig(rawOpts || {})
    } catch (e) {
      rt.error = e.message
      rt.log("error", `configuration error: ${e.message}`)
      publish(true)
      return
    }

    rt.error = null
    const prevCfg = rt.cfg
    rt.enabled = cfg.enabled
    rt.showConnections = cfg.showConnections

    if (!cfg.enabled) {
      if (rt.server) stopListener({ quiet: true })
      rt.cfg = cfg
      publish(true)
      return
    }

    if (!rt.server) {
      rt.cfg = cfg
      startListener()
      return
    }

    if (needsListenerRestart(prevCfg, cfg)) {
      stopListener({ quiet: true })
      rt.cfg = cfg
      startListener()
      return
    }

    // 热更新：认证 / 并发上限 / 超时等，直接改 handlers 持有的同一个 cfg 对象
    Object.assign(rt.cfg, cfg)
    publish(true)
  }

  function waitForRunning(timeoutMs = 6000) {
    if (rt.running) return Promise.resolve(true)
    if (!rt.server) return Promise.resolve(false)
    return new Promise((resolve) => {
      const deadline = Date.now() + timeoutMs
      const timer = setInterval(() => {
        if (rt.running) {
          clearInterval(timer)
          resolve(true)
        } else if (rt.disposed || Date.now() > deadline) {
          clearInterval(timer)
          resolve(false)
        }
      }, 100)
      if (timer.unref) timer.unref()
    })
  }

  async function handleCmd(cmd) {
    if (!cmd || typeof cmd !== "object" || cmd.id === undefined || cmd.id === null) return
    if (rt.lastCmdId !== null && String(rt.lastCmdId) === String(cmd.id)) return
    rt.lastCmdId = cmd.id
    writeLastCmdId(rt.cfgDir, cmd.id)

    const action = String(cmd.action || "")
    let ok = true
    let message = ""
    try {
      if (action === "apply") {
        message = "已应用"
      } else if (action === "reset") {
        resetStats(rt.stats)
        message = "统计已重置"
      } else if (action === "close") {
        const cid = Number(cmd.connId)
        const conn = rt.stats && rt.stats.active.get(cid)
        if (conn) {
          try {
            conn.client?.destroy()
          } catch {}
          message = "已断开"
        } else {
          // 连接已自然结束，或 magpie 在写入选项后重启了插件宿主（旧连接随之关闭）
          message = "连接已结束"
        }
      } else if (action === "selftest") {
        // 宿主可能在处理 options 变更后刚重启，监听事件还没触发：先等它就绪
        const ready = await waitForRunning(6000)
        if (!ready || !rt.listening || !rt.cfg) {
          ok = false
          message = "代理未运行"
        } else {
          const r = await runSelfTest({
            listen: rt.cfg.listen,
            port: rt.listening.port,
            cfg: rt.cfg,
          })
          ok = r.ok
          message = r.ok ? `自检通过（HTTP ${r.status}，${r.ms}ms）` : `自检失败：${r.message}`
        }
      } else {
        ok = false
        message = `未知操作：${action}`
      }
    } catch (e) {
      ok = false
      message = String((e && e.message) || e)
    }

    rt.lastCmdResult = { id: cmd.id, action, ok, message, at: nowIso() }
    writeLastResult(rt.cfgDir, rt.lastCmdResult)
    rt.log("info", `command ${action}: ${ok ? "ok" : "failed"}${message ? ` (${message})` : ""}`)
    publish(true)
  }

  async function poll() {
    if (rt.disposed || rt.busy) return
    rt.busy = true
    try {
      const opts = readPluginOptions(rt.cfgDir)
      if (opts) {
        const { cmd, ...cfgOpts } = opts
        const json = JSON.stringify(cfgOpts)
        if (json !== rt.lastCfgJson) {
          rt.lastCfgJson = json
          applyConfig(cfgOpts)
        }
        if (cmd) await handleCmd(cmd)
      }
      publish(false)
    } catch (e) {
      rt.log("warn", `poll error: ${(e && e.message) || e}`)
    } finally {
      rt.busy = false
    }
  }

  rt.dispose = () => {
    rt.disposed = true
    if (rt.pollTimer) {
      clearInterval(rt.pollTimer)
      rt.pollTimer = null
    }
    stopListener({ quiet: true })
  }

  // 初始配置：优先用宿主传入的 options，其次读 plugins.json
  const initialRaw =
    options && typeof options === "object" && !Array.isArray(options)
      ? options
      : readPluginOptions(cfgDir) || {}
  const { cmd: initialCmd, ...initialCfg } = initialRaw
  rt.lastCfgJson = JSON.stringify(initialCfg)
  applyConfig(initialCfg)
  if (initialCmd) void handleCmd(initialCmd)

  rt.pollTimer = setInterval(() => {
    void poll()
  }, POLL_MS)
  if (rt.pollTimer.unref) rt.pollTimer.unref()

  publish(true)
  return {}
}

export const _internal = {
  VERSION,
  normalizeConfig,
  createMixedServer,
  snapshotStats,
  runSelfTest,
  resetStats,
}
