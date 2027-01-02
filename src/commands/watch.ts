import { spawn } from 'node:child_process'
import type { Command } from 'commander'
import { failCli } from '../client/cli-error.js'
import { HasznoApiError, NetworkError, invalidResponse } from '../client/error.js'
import type { HttpOptions } from '../client/http.js'
import { mcpJson } from '../client/mcp-json.js'
import { clean, notOffered, requireLogin, terminalJson, visible, visibleError, wantsJson } from '../client/text.js'

type Item = Record<string, unknown>
// What to read, what tells two items apart, and what has to change before an item is new again.
const sources = {
  stock: { tool: 'haszno_list_restock', args: { list: 'reorder', limit: 100 }, text: 'Utánrendelendő termékek változásai',
    key: (r: Item) => [r.connectionId, r.id], value: (r: Item) => [r.stock, r.suggestedQty] },
  prices: { tool: 'haszno_market_price_watch', args: { action: 'events', limit: 100 }, text: 'A figyelt termékek árváltozásai más boltokban',
    key: (r: Item) => [r.id], value: () => [] },
  uptime: { tool: 'haszno_shop_uptime', args: {}, text: 'Boltkiesés, lassulás és helyreállás',
    key: (r: Item) => [r.connectionId], value: (r: Item) => [r.state] },
  messages: { tool: 'haszno_incoming_messages', args: { limit: 100 }, text: 'Új beérkező üzenetek',
    key: (r: Item) => [r.source, r.id], value: (r: Item) => [r.at] },
}
type Kind = keyof typeof sources

function items(answer: Item): Item[] {
  const data = (answer?.data ?? answer) as Item
  const list = data?.items ?? data?.stores
  if (!Array.isArray(list)) throw invalidResponse()
  return list
}

async function run(command: string, line: string, signal: AbortSignal) {
  const child = spawn(command, { shell: true, signal, stdio: ['pipe', 'ignore', 'inherit'] })
  const failed = () => process.stderr.write('A helyi parancs futtatása sikertelen.\n')
  child.stdin.on('error', () => { if (!signal.aborted) failed() })
  const code = await new Promise<number | null>((resolve) => {
    child.once('error', () => resolve(null))
    child.once('close', resolve)
    child.stdin.end(line)
  })
  if (code !== 0 && !signal.aborted) failed()
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    if (signal.aborted) return resolve()
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done)
  })
}

async function poll(kind: Kind, opts: HttpOptions, interval: number, json: boolean, command?: string, showContact = false) {
  const controller = new AbortController()
  const { signal } = controller
  const stop = () => controller.abort()
  const http: HttpOptions = {
    ...opts, retry: false,
    fetch: (url, init) => (opts.fetch ?? fetch)(url, {
      ...init, signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal,
    }),
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  const source = sources[kind]
  const seen = new Map<string, string>()
  let initial = true
  let failures = 0
  try {
    while (!signal.aborted) {
      let delay = interval
      try {
        const data = await mcpJson<Item>(source.tool, source.args, http, 'read')
        const rows = items(data)
        // Only what has to be ordered is listed: what left the list is news again when it comes back.
        // A full list may have pushed a product out, so nothing is forgotten then.
        if (kind === 'stock' && rows.length < sources.stock.args.limit) {
          const listed = new Set(rows.map(row => JSON.stringify(source.key(row))))
          for (const key of seen.keys()) if (!listed.has(key)) seen.delete(key)
        }
        for (const row of rows) {
          if (signal.aborted) return
          const key = JSON.stringify(source.key(row)), value = JSON.stringify(source.value(row))
          if (seen.get(key) === value) continue
          seen.set(key, value)
          if (initial) continue
          const line = terminalJson(kind === 'messages' ? visible(row, showContact, false) : row) + '\n'
          process.stdout.write(json ? line : source.text + '  ' + clean(line) + '\n')
          if (command) await run(command, line, signal)
        }
        initial = false
        failures = 0
      } catch (error) {
        if (signal.aborted) return
        const api = error instanceof HasznoApiError ? error : undefined
        if (!(error instanceof NetworkError) && !(api && (api.status === 429 || api.status >= 500))) {
          failCli(visibleError(notOffered(error), showContact), 1, { json })
        }
        delay = Math.min(86_400_000, Math.max(api?.retryAfterMs ?? 0, interval * 2 ** Math.min(++failures, 5)))
        process.stderr.write(`Sikertelen lekérés. Újra ${Math.ceil(delay / 1000)} másodperc múlva.\n`)
      }
      await sleep(delay, signal)
    }
  } finally {
    process.off('SIGINT', stop)
    process.off('SIGTERM', stop)
  }
}

export function registerWatchCommands(watchGroup: Command, opts: HttpOptions = {}): void {
  for (const kind of Object.keys(sources) as Kind[]) {
    const command = watchGroup.command(kind).description(sources[kind].text)
      .option('--interval <mp>', 'Lekérdezés gyakorisága másodpercben (legalább 15)', '60')
    if (kind === 'messages') command.option('--show-contact', 'Elérhetőségek megjelenítése az üzenetekben')
    command
      .option('--exec <command>', 'Helyi parancs új elemenként, JSON a szabványos bemeneten')
      .option('--yes', 'A helyi parancs futtatásának engedélyezése')
      .action(async (o: { interval: string; exec?: string; showContact?: boolean; yes?: boolean }, cmd: Command) => {
        const json = wantsJson(cmd)
        const seconds = Number(o.interval)
        if (!/^\d+$/.test(o.interval) || seconds < 15 || seconds > 86400) {
          failCli('Az --interval 15 és 86400 közötti egész szám legyen.', 2, { json })
        }
        if (o.exec && !o.yes) {
          process.stderr.write(`Új elemenként ezt futtatná: ${clean(o.exec)}. Futtatás: --yes\n`)
          return
        }
        await poll(kind, requireLogin(opts, json), seconds * 1000, json, o.exec, o.showContact)
      })
  }
}
