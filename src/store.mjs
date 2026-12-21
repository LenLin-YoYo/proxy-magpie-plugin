// 文件系统辅助：定位 magpie 配置目录、读本插件在 plugins.json 里的 options、
// 把运行状态原子写入 page/state.js（插件页面在沙盒 iframe 里，只能靠 <script src> 读它），
// 以及持久化「已处理的命令 id」避免宿主重启后重复执行旧命令。

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"

export const PLUGIN_DIR_NAME = "proxy-magpie-plugin"
export const PACKAGE_NAME = "proxy-magpie-plugin"
export const PAGE_STATE_KEY = "__PROXY_MAGPIE_PLUGIN_STATE__"

export function isOurSpec(spec) {
  const s = String(spec ?? "").toLowerCase()
  return s.includes(PLUGIN_DIR_NAME) || s.includes(PACKAGE_NAME)
}

export function resolveCfgDir(env = process.env) {
  const explicit = typeof env.AG_CONFIG_DIR === "string" ? env.AG_CONFIG_DIR.trim() : ""
  if (explicit) return explicit
  const mg = typeof env.MAGPIE_CONFIG_DIR === "string" ? env.MAGPIE_CONFIG_DIR.trim() : ""
  if (mg) return mg
  const xdg = typeof env.XDG_CONFIG_HOME === "string" ? env.XDG_CONFIG_HOME.trim() : ""
  if (xdg) return join(xdg, "magpie")
  return join(homedir(), ".config", "magpie")
}

function ensureDir(dir) {
  try {
    mkdirSync(dir, { recursive: true })
  } catch {}
}

function writeAtomic(file, text) {
  ensureDir(dirname(file))
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`
  writeFileSync(tmp, text, "utf8")
  renameSync(tmp, file)
}

// 读 plugins.json 里本插件条目的 options（页面通过 magpie.options.set 写进去的
// 「命令」也在这里）。文件不存在/解析失败时返回 null。
export function readPluginOptions(cfgDir) {
  try {
    const raw = JSON.parse(readFileSync(join(String(cfgDir), "plugins.json"), "utf8"))
    if (!raw || !Array.isArray(raw.plugins)) return null
    const mine = raw.plugins.find((x) => x && isOurSpec(x.spec))
    if (!mine) return null
    return mine.options && typeof mine.options === "object" && !Array.isArray(mine.options)
      ? mine.options
      : null
  } catch {
    return null
  }
}

// 把状态写成 page/state.js（原子写）。内容未变时跳过。写失败返回 false，不抛。
export function publishPageState(pluginDir, payload) {
  try {
    const file = join(pluginDir, "page", "state.js")
    const text = `window.${PAGE_STATE_KEY} = ${JSON.stringify(payload)};\n`
    const prev = existsSync(file) ? readFileSync(file, "utf8") : ""
    if (prev === text) return true
    writeAtomic(file, text)
    return true
  } catch {
    return false
  }
}

export function stateDirFor(cfgDir) {
  return join(String(cfgDir || ""), PLUGIN_DIR_NAME)
}

export function readLastCmdId(cfgDir) {
  try {
    const raw = JSON.parse(readFileSync(join(stateDirFor(cfgDir), "last-cmd.json"), "utf8"))
    return raw && raw.id !== undefined ? raw.id : null
  } catch {
    return null
  }
}

export function writeLastCmdId(cfgDir, id) {
  try {
    writeAtomic(join(stateDirFor(cfgDir), "last-cmd.json"), JSON.stringify({ id, at: new Date().toISOString() }) + "\n")
  } catch {}
}

export function readLastResult(cfgDir) {
  try {
    const raw = JSON.parse(readFileSync(join(stateDirFor(cfgDir), "last-result.json"), "utf8"))
    return raw && typeof raw === "object" ? raw : null
  } catch {
    return null
  }
}

export function writeLastResult(cfgDir, result) {
  try {
    writeAtomic(join(stateDirFor(cfgDir), "last-result.json"), JSON.stringify(result) + "\n")
  } catch {}
}
