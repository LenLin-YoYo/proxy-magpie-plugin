import { Socks5Plugin } from "../index.mjs"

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

await Socks5Plugin(input, { listen: "127.0.0.1", port: 0 })
await new Promise((r) => setTimeout(r, 300))

const listening = logs.find((l) => l.level === "info" && /listening on /.test(l.message))
console.log(JSON.stringify({ ok: Boolean(listening), logs }, null, 2))
process.exit(listening ? 0 : 1)
