import test from "node:test"
import assert from "node:assert/strict"
import net from "node:net"
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const tmp = mkdtempSync(join(tmpdir(), "proxy-plugin-test-"))
process.env.AG_CONFIG_DIR = tmp

function writePlugins(options) {
  writeFileSync(
    join(tmp, "plugins.json"),
    JSON.stringify({ plugins: [{ spec: "github:LenLin-YoYo/proxy-magpie-plugin", options }] })
  )
}

async function freePort() {
  const srv = net.createServer()
  await new Promise((r) => srv.listen(0, "127.0.0.1", r))
  const port = srv.address().port
  await new Promise((r) => srv.close(r))
  return port
}

function canConnect(port) {
  return new Promise((resolve) => {
    const s = net.createConnection({ host: "127.0.0.1", port })
    let done = false
    const finish = (ok) => {
      if (done) return
      done = true
      try {
        s.destroy()
      } catch {}
      resolve(ok)
    }
    s.once("connect", () => finish(true))
    s.once("error", () => finish(false))
    setTimeout(() => finish(false), 500)
  })
}

async function waitFor(fn, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs
  let last
  while (Date.now() < deadline) {
    try {
      last = await fn()
      if (last) return last
    } catch (e) {
      last = e
    }
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error(`waitFor timeout (last=${last})`)
}

function readState() {
  const file = new URL("../page/state.js", import.meta.url)
  if (!existsSync(file)) return null
  const text = readFileSync(file, "utf8")
  const m = /=\s*(\{.*\});?\s*$/s.exec(text.trim())
  if (!m) return null
  return JSON.parse(m[1])
}

test("plugin starts, hot-reloads options from plugins.json, and runs commands", async () => {
  const p1 = await freePort()
  const p2 = await freePort()
  writePlugins({ listen: "127.0.0.1", port: p1 })

  const mod = await import("../index.mjs")
  const plugin = mod.default

  await plugin({}, { listen: "127.0.0.1", port: p1 })

  try {
    await waitFor(async () => {
      const st = readState()
      return st && st.running && st.listening && st.listening.port === p1
    })
    assert.equal(await canConnect(p1), true)

    // page-style options update: new port + credentials -> listener restarts hot
    writePlugins({ listen: "127.0.0.1", port: p2, username: "u", password: "p" })
    await waitFor(async () => {
      const st = readState()
      return st && st.running && st.listening && st.listening.port === p2 && st.auth === true
    })
    assert.equal(await canConnect(p2), true)
    assert.equal(await canConnect(p1), false)

    // command dedupe + result published
    const cmd = { id: "test-cmd-1", action: "reset" }
    writePlugins({ listen: "127.0.0.1", port: p2, username: "u", password: "p", cmd })
    await waitFor(async () => {
      const st = readState()
      return st && st.lastCmd && st.lastCmd.id === cmd.id && st.lastCmd.ok === true
    })

    // unknown command is reported as failure
    const bad = { id: "test-cmd-2", action: "nope" }
    writePlugins({ listen: "127.0.0.1", port: p2, username: "u", password: "p", cmd: bad })
    await waitFor(async () => {
      const st = readState()
      return st && st.lastCmd && st.lastCmd.id === bad.id && st.lastCmd.ok === false
    })

    // unsafe config is rejected without killing the running listener
    writePlugins({ listen: "0.0.0.0", port: p2 })
    await waitFor(async () => {
      const st = readState()
      return st && st.error && /refusing to listen/.test(st.error) && st.running === true
    })
    assert.equal(await canConnect(p2), true)

    // disabling stops the listener
    writePlugins({ listen: "127.0.0.1", port: p2, username: "u", password: "p", enabled: false })
    await waitFor(async () => {
      const st = readState()
      return st && st.running === false && st.enabled === false
    })
    assert.equal(await canConnect(p2), false)
  } finally {
    const rt = globalThis[Symbol.for("magpie.proxy-magpie-plugin.runtime")]
    if (rt && typeof rt.dispose === "function") rt.dispose()
    rmSync(tmp, { recursive: true, force: true })
  }
})
