// 插件页面（沙盒 iframe：没有 fetch / WebSocket，只能读自己的文件 + magpie bridge）。
//
// 状态：宿主把快照写到 page/state.js（window.__PROXY_MAGPIE_PLUGIN_STATE__ = {...}），
// 这里用 <script src="state.js?t=..."> 轮询读取。
// 配置/命令：通过 magpie.options.get/set 读写本插件在 plugins.json 里的 options，
// 宿主每秒轮询 plugins.json 做热更新；命令写在 options.cmd = { id, action }。

const $ = (id) => document.getElementById(id)
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c])

let currentState = null
let optsCache = null
let formDirty = false
let formLoaded = false
let pendingCmdId = null

const PROTO_LABEL = { socks5: "SOCKS5", http: "HTTP", httpConnect: "HTTPS CONNECT" }

function fmtBytes(n) {
  const v = Number(n) || 0
  if (v < 1024) return `${v} B`
  if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`
  if (v < 1024 * 1024 * 1024) return `${(v / 1024 / 1024).toFixed(1)} MB`
  return `${(v / 1024 / 1024 / 1024).toFixed(2)} GB`
}

function fmtDuration(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0))
  const d = Math.floor(s / 86400)
  const h = Math.floor((s % 86400) / 3600)
  const m = Math.floor((s % 3600) / 60)
  const r = s % 60
  if (d) return `${d}天 ${h}小时`
  if (h) return `${h}小时 ${m}分`
  if (m) return `${m}分 ${r}秒`
  return `${r}秒`
}

function fmtTime(v) {
  if (!v) return "—"
  const d = new Date(v)
  if (Number.isNaN(d.getTime())) return String(v)
  const p = (x) => String(x).padStart(2, "0")
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

function nextId() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

// ---- bridge 选项 ----

async function loadOptions(force = false) {
  if (!window.magpie || typeof window.magpie.options?.get !== "function") return
  if (formDirty && !force) return
  try {
    const opts = (await window.magpie.options.get()) || {}
    optsCache = opts
    if (!formLoaded || !formDirty) {
      fillForm(opts)
      formLoaded = true
      renderClientInfo()
    }
  } catch {}
}

function fillForm(o) {
  $("enabled").checked = o.enabled !== false
  $("listen").value = o.listen ?? "127.0.0.1"
  $("port").value = o.port ?? 1080
  $("publicDomain").value = o.publicDomain ?? ""
  $("directDomain").value = o.directDomain ?? ""
  $("publicPort").value = o.publicPort || ""
  $("socks5").checked = o.socks5 !== false
  $("http").checked = o.http !== false
  $("username").value = o.username ?? ""
  $("password").value = o.password ?? ""
  $("maxConnections").value = o.maxConnections ?? 200
  $("connectTimeoutMs").value = o.connectTimeoutMs ?? 10000
  $("idleTimeoutSec").value = o.idleTimeoutSec ?? 0
  $("showConnections").checked = o.showConnections !== false
  formDirty = false
}

function numVal(id, fallback) {
  const n = Number($(id).value)
  return Number.isFinite(n) ? n : fallback
}

function collectForm() {
  const base = optsCache || {}
  return {
    ...base,
    enabled: $("enabled").checked,
    listen: $("listen").value.trim() || "127.0.0.1",
    port: numVal("port", 1080),
    publicDomain: $("publicDomain").value.trim(),
    directDomain: $("directDomain").value.trim(),
    publicPort: numVal("publicPort", 0),
    socks5: $("socks5").checked,
    http: $("http").checked,
    username: $("username").value,
    password: $("password").value,
    maxConnections: numVal("maxConnections", 200),
    connectTimeoutMs: numVal("connectTimeoutMs", 10000),
    idleTimeoutSec: numVal("idleTimeoutSec", 0),
    showConnections: $("showConnections").checked,
  }
}

async function setOptions(next, note) {
  if (!window.magpie || typeof window.magpie.options?.set !== "function") {
    $("msg").textContent = "当前页面没有 magpie bridge，无法保存"
    return false
  }
  $("msg").textContent = note || "已保存，正在应用…"
  if (next && next.cmd && next.cmd.id) pendingCmdId = next.cmd.id
  try {
    await window.magpie.options.set(next)
    optsCache = next
    $("msg").textContent = note || "已保存，正在应用…"
    setTimeout(loadState, 1200)
    setTimeout(loadState, 3000)
    return true
  } catch (e) {
    $("msg").textContent = `保存失败：${e?.message ?? e}`
    return false
  }
}

async function sendCmd(extra, note) {
  const base = optsCache || (await window.magpie.options?.get?.()) || {}
  const next = { ...base, cmd: { id: nextId(), ...extra } }
  $("msg").textContent = note || "已发送…"
  return setOptions(next, note)
}

// ---- 渲染 ----

function renderClientInfo() {
  const el = $("clientInfo")
  if (!el) return
  const o = optsCache || {}
  const port = (currentState && currentState.listening && currentState.listening.port) || o.port || 1080
  const host = o.listen && o.listen !== "0.0.0.0" && o.listen !== "::" ? o.listen : "<服务器地址>"
  const domain = String((currentState && currentState.publicDomain) || o.publicDomain || "").trim()
  const directDomain = String((currentState && currentState.directDomain) || o.directDomain || "").trim()
  const publicPort = Number((currentState && currentState.publicPort) || o.publicPort || 0)
  const auth = o.username || o.password ? `${encodeURIComponent(o.username || "")}:${encodeURIComponent(o.password || "")}@` : ""
  const lines = []
  const stDomain = $("stDomain")
  if (stDomain) stDomain.textContent = domain || "—"
  const stDirectDomain = $("stDirectDomain")
  if (stDirectDomain) stDirectDomain.textContent = directDomain ? `${directDomain}:${publicPort || "?"}` : "—"

  let exampleHost = `${host}:${port}`
  if (domain) {
    lines.push(`公网域名:    ${domain}（Cloudflare 隧道）`)
    lines.push(`隧道命令:    cloudflared access tcp --hostname ${domain} --url 127.0.0.1:${port}`)
    lines.push("")
    lines.push(`SOCKS5:      127.0.0.1:${port}（先运行上面的隧道命令）`)
    lines.push(`HTTP/HTTPS:  http://127.0.0.1:${port}（先运行上面的隧道命令）`)
    exampleHost = `127.0.0.1:${port}`
  } else if (directDomain) {
    const dp = publicPort || port
    lines.push(`公网域名:    ${directDomain}（直连）`)
    lines.push("")
    lines.push(`SOCKS5:      ${directDomain}:${dp}`)
    lines.push(`HTTP/HTTPS:  http://${directDomain}:${dp}`)
    exampleHost = `${directDomain}:${dp}`
  } else {
    lines.push(`SOCKS5:      ${host}:${port}`)
    lines.push(`HTTP/HTTPS:  http://${host}:${port}`)
  }
  if (o.username || o.password) lines.push(`认证:        用户名 ${o.username || "(空)"} / 密码 ${o.password ? "(已设置)" : "(空)"}`)
  lines.push("")
  lines.push(`curl -x http://${auth}${exampleHost} https://example.com`)
  lines.push(`curl -x socks5h://${auth}${exampleHost} https://example.com`)

  const tgHost = domain ? "127.0.0.1" : (directDomain || host)
  const tgPort = String(domain ? port : (directDomain ? (publicPort || port) : port))
  const tgUser = o.username || "(无)"
  const tgPass = o.password || "(无)"
  if ($("tgHost")) {
    $("tgHost").textContent = tgHost
    $("tgPort").textContent = tgPort
    $("tgUser").textContent = tgUser
    $("tgPass").textContent = tgPass
    const desktopTitle = $("tgDesktopTitle")
    if (desktopTitle) desktopTitle.textContent = domain ? "电脑端（本地隧道）" : (directDomain ? "Telegram（公网直连）" : "Telegram")
    const mobileGroup = $("tgMobileGroup")
    if (mobileGroup) mobileGroup.style.display = domain && directDomain ? "" : "none"
    if (directDomain) {
      $("tgMobileHost").textContent = directDomain
      $("tgMobilePort").textContent = publicPort ? String(publicPort) : "(未配置端口)"
      $("tgMobileUser").textContent = tgUser
      $("tgMobilePass").textContent = tgPass
    }
    $("tgNote").textContent = domain
      ? `电脑端先运行上面的隧道命令，再在 Telegram → 设置 → 高级 → 连接类型 → 使用自定义代理 → 添加代理 → SOCKS5 中按上面四项填写。端口就是本机隧道端口；若本机 1080 被占用，把命令里的 --url 端口和这里一起改。` +
        (directDomain ? ` 手机端直接填「手机端（公网直连）」里的域名和端口即可。` : "")
      : directDomain
        ? `在 Telegram → 设置 → 高级 → 连接类型 → 使用自定义代理 → 添加代理 → SOCKS5 中按上面四项填写，电脑端和手机端通用。`
        : `在 Telegram → 设置 → 高级 → 连接类型 → 使用自定义代理 → 添加代理 → SOCKS5 中按上面四项填写。 手机端需要公网端口放行后才能直连。`
  }
  lines.push("")
  lines.push(domain ? "Telegram SOCKS5（电脑端本地隧道）:" : "Telegram SOCKS5（公网直连）:")
  lines.push(`  服务器: ${tgHost}`)
  lines.push(`  端口:   ${tgPort}`)
  lines.push(`  用户名: ${tgUser}`)
  lines.push(`  密码:   ${tgPass}`)
  if (domain && directDomain) {
    lines.push("Telegram SOCKS5（手机端公网直连）:")
    lines.push(`  服务器: ${directDomain}`)
    lines.push(`  端口:   ${publicPort || "(未配置)"}`)
    lines.push(`  用户名: ${tgUser}`)
    lines.push(`  密码:   ${tgPass}`)
  }
  el.textContent = lines.join("\n")
}

function renderConnTable(rows) {
  const el = $("connTable")
  if (!rows || !rows.length) {
    el.innerHTML = `<p class="muted small">没有活跃连接。</p>`
    return
  }
  el.innerHTML = `<table>
    <thead><tr><th>协议</th><th>目标</th><th>时长</th><th>↑ / ↓</th><th></th></tr></thead>
    <tbody>${rows
      .map(
        (c) => `<tr>
          <td>${esc(PROTO_LABEL[c.proto] || c.proto || "?")}</td>
          <td class="mono">${esc(c.host)}:${esc(c.port)}</td>
          <td>${esc(fmtDuration(c.ageSec))}</td>
          <td>${esc(fmtBytes(c.bytesUp))} / ${esc(fmtBytes(c.bytesDown))}</td>
          <td><button type="button" class="mini" data-close="${esc(c.id)}">断开</button></td>
        </tr>`
      )
      .join("")}</tbody></table>`
  for (const btn of el.querySelectorAll("button[data-close]")) {
    btn.addEventListener("click", () => {
      sendCmd({ action: "close", connId: Number(btn.dataset.close) }, "正在断开…")
    })
  }
}

function renderRecentTable(rows) {
  const el = $("recentTable")
  if (!rows || !rows.length) {
    el.innerHTML = `<p class="muted small">没有记录。</p>`
    return
  }
  el.innerHTML = `<table>
    <thead><tr><th>结束</th><th>协议</th><th>目标</th><th>时长</th><th>↑ / ↓</th></tr></thead>
    <tbody>${rows
      .map(
        (c) => `<tr>
          <td>${esc(fmtTime(c.endedAt))}</td>
          <td>${esc(PROTO_LABEL[c.proto] || c.proto || "?")}</td>
          <td class="mono">${esc(c.host)}:${esc(c.port)}</td>
          <td>${esc(fmtDuration(Math.max(0, (c.endedAt - c.startedAt) / 1000)))}</td>
          <td>${esc(fmtBytes(c.bytesUp))} / ${esc(fmtBytes(c.bytesDown))}</td>
        </tr>`
      )
      .join("")}</tbody></table>`
}

function renderErrors(list) {
  const el = $("errorList")
  if (!list || !list.length) {
    el.innerHTML = `<p class="muted small">没有错误。</p>`
    return
  }
  el.innerHTML = list
    .slice()
    .reverse()
    .map((e) => `<div class="small mono">${esc(fmtTime(e.at))} · ${esc(e.message)}</div>`)
    .join("")
}

function render(state) {
  if (!state) return
  currentState = state

  const badge = $("stateBadge")
  if (state.running) {
    badge.className = "badge green"
    badge.textContent = "运行中"
  } else if (state.enabled === false) {
    badge.className = "badge gray"
    badge.textContent = "已停用"
  } else {
    badge.className = "badge red"
    badge.textContent = "未运行"
  }

  $("subtitle").textContent = `v${state.version || "?"} · 状态更新于 ${fmtTime(state.updatedAt)}`

  const errBox = $("errorBox")
  if (state.error) {
    errBox.textContent = state.error
    errBox.classList.remove("hidden")
  } else {
    errBox.classList.add("hidden")
    errBox.textContent = ""
  }

  const st = state.stats
  $("stListen").textContent = state.listening ? `${state.listening.host}:${state.listening.port}` : "—"
  $("stProto").textContent = state.protocols
    ? [state.protocols.socks5 ? "SOCKS5" : "", state.protocols.http ? "HTTP/HTTPS" : ""].filter(Boolean).join(" · ") || "—"
    : "—"
  $("stAuth").textContent = state.auth ? "开启" : "关闭"
  $("stActive").textContent = st ? String(st.active) : "0"
  $("stTotal").textContent = st ? String(st.total) : "0"
  $("stTraffic").textContent = st ? `${fmtBytes(st.bytesUp)} / ${fmtBytes(st.bytesDown)}` : "—"
  $("stUptime").textContent = st ? fmtDuration((Date.now() - st.startedAt) / 1000) : fmtDuration(state.uptimeSec)
  $("stRejected").textContent = st ? `${st.rejected} / ${st.errors ? st.errors.length : 0}` : "0 / 0"
  $("heartbeat").textContent = st
    ? `连接明细：${(optsCache && optsCache.showConnections === false) ? "已关闭" : "显示中（仅内存）"} · 最近关闭 ${st.recent ? st.recent.length : 0} 条`
    : ""

  $("toggleBtn").textContent = state.enabled === false ? "启动代理" : "停止代理"

  const showConns = !optsCache || optsCache.showConnections !== false
  if (!showConns) {
    $("connTable").innerHTML = `<p class="muted small">已在配置中关闭连接目标显示。</p>`
    $("recentTable").innerHTML = `<p class="muted small">已在配置中关闭连接目标显示。</p>`
  } else {
    renderConnTable(st && st.connections)
    renderRecentTable(st && st.recent)
  }
  renderErrors(st && st.errors)

  if (state.lastCmd) {
    const c = state.lastCmd
    $("cmdResult").textContent = `${fmtTime(c.at)} · ${c.action} · ${c.ok ? "成功" : "失败"}${c.message ? "：" + c.message : ""}`
    if (pendingCmdId && String(c.id) === String(pendingCmdId)) {
      $("msg").textContent = c.ok ? "已完成" : `失败：${c.message || "未知错误"}`
      pendingCmdId = null
    }
  }

  renderClientInfo()
}

// ---- state.js 读取（沙盒内唯一能拿到宿主状态的方式） ----

let stateSeq = 0
function loadState() {
  const s = document.createElement("script")
  s.src = `state.js?t=${Date.now()}-${stateSeq++}`
  s.onload = () => {
    if (window.__PROXY_MAGPIE_PLUGIN_STATE__) render(window.__PROXY_MAGPIE_PLUGIN_STATE__)
    s.remove()
  }
  s.onerror = () => s.remove()
  document.head.appendChild(s)
}

// ---- 事件绑定 ----

function bind() {
  $("configForm").addEventListener("input", () => {
    formDirty = true
  })

  async function saveConfig() {
    const next = collectForm()
    if (!next.socks5 && !next.http) {
      $("msg").textContent = "至少启用一种协议（SOCKS5 或 HTTP/HTTPS）"
      return
    }
    next.cmd = { id: nextId(), action: "apply" }
    const ok = await setOptions(next, "已保存，正在应用…")
    if (ok) formDirty = false
  }

  // 注意：插件页跑在 sandbox iframe 里，原生 <form> 提交会被浏览器拦掉，
  // 所以用普通按钮 + click 监听，不依赖 submit 事件。
  $("saveBtn").addEventListener("click", () => {
    void saveConfig()
  })

  $("configForm").addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && ev.target && ev.target.tagName === "INPUT") {
      ev.preventDefault()
      void saveConfig()
    }
  })

  $("toggleBtn").addEventListener("click", async () => {
    const base = optsCache || (await window.magpie.options?.get?.()) || {}
    const enable = currentState ? currentState.enabled === false : base.enabled === false
    const next = { ...base, enabled: enable, cmd: { id: nextId(), action: "apply" } }
    await setOptions(next, enable ? "正在启动…" : "正在停止…")
    if (enable) {
      $("enabled").checked = true
    } else {
      $("enabled").checked = false
    }
  })

  $("selfTestBtn").addEventListener("click", () => {
    sendCmd({ action: "selftest" }, "正在自检…")
  })

  $("resetBtn").addEventListener("click", () => {
    sendCmd({ action: "reset" }, "已发送重置…")
  })

  $("showPass").addEventListener("click", () => {
    const input = $("password")
    const show = input.type === "password"
    input.type = show ? "text" : "password"
    $("showPass").textContent = show ? "隐藏" : "显示"
  })

  $("genPass").addEventListener("click", () => {
    const chars = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"
    let out = ""
    try {
      const arr = new Uint32Array(16)
      crypto.getRandomValues(arr)
      for (const n of arr) out += chars[n % chars.length]
    } catch {
      for (let i = 0; i < 16; i++) out += chars[Math.floor(Math.random() * chars.length)]
    }
    $("password").value = out
    formDirty = true
    $("msg").textContent = "已生成随机密码，记得点「保存并应用」"
  })

  $("copyBtn").addEventListener("click", async () => {
    const text = $("clientInfo").textContent
    try {
      if (window.magpie && typeof window.magpie.copy === "function") {
        await window.magpie.copy(text)
      } else {
        await navigator.clipboard.writeText(text)
      }
      $("msg").textContent = "已复制连接信息"
    } catch {
      try {
        const helper = $("copyHelper")
        helper.value = text
        helper.select()
        document.execCommand("copy")
        $("msg").textContent = "已复制连接信息"
      } catch {
        $("msg").textContent = "复制失败，请手动选中复制"
      }
    }
  })
}

// ---- 启动 ----

bind()
loadOptions(true)
loadState()
setInterval(loadState, 2000)
setInterval(() => loadOptions(false), 5000)

if (window.magpie && window.magpie.ready) {
  Promise.resolve(window.magpie.ready).catch(() => {})
}
