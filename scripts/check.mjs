// 模拟 magpie 插件宿主加载本插件：调用默认导出函数，打印监听日志与页面状态。
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const tmp = mkdtempSync(join(tmpdir(), "proxy-magpie-check-"))
process.env.AG_CONFIG_DIR = tmp
writeFileSync(
  join(tmp, "plugins.json"),
  JSON.stringify({
    plugins: [{ spec: "github:LenLin-YoYo/proxy-magpie-plugin", options: { listen: "127.0.0.1", port: 0 } }],
  })
)

const logs = []
const input = {
  client: {
    app: {
      log: async ({ body }) => {
        logs.push(body)
      },
    },
  },
}

const { default: plugin } = await import("../index.mjs")
await plugin(input, { listen: "127.0.0.1", port: 0 })
await new Promise((r) => setTimeout(r, 500))

const stateFile = new URL("../page/state.js", import.meta.url)
let state = null
if (existsSync(stateFile)) {
  const m = /=\s*(\{.*\});?\s*$/s.exec(readFileSync(stateFile, "utf8").trim())
  if (m) state = JSON.parse(m[1])
}

const ok = Boolean(
  logs.find((l) => l.level === "info" && /listening on /.test(l.message)) && state && state.running
)
console.log(JSON.stringify({ ok, logs, state: state && { running: state.running, listening: state.listening, protocols: state.protocols } }, null, 2))

const rt = globalThis[Symbol.for("magpie.proxy-magpie-plugin.runtime")]
if (rt && typeof rt.dispose === "function") rt.dispose()
rmSync(tmp, { recursive: true, force: true })
process.exit(ok ? 0 : 1)
