import { spawn } from 'node:child_process'
import type { Command } from 'commander'
import { failCli } from '../client/cli-error.js'
import { HasznoApiError, NetworkError, invalidResponse } from '../client/error.js'
import type { HttpOptions } from '../client/http.js'
import { mcpJson } from '../client/mcp-json.js'
import { clean, notOffered, requireLogin, terminalJson, wantsJson } from '../client/text.js'

const sources = {
  stock: ['haszno_list_restock', 'Készletváltozások'],
  prices: ['haszno_list_watched_competitors', 'Figyelt versenytársak árváltozásai'],
  uptime: ['haszno_shop_uptime', 'Boltkiesés és helyreállás'],
  messages: ['haszno_incoming_messages', 'Új beérkező üzenetek'],
}
type Kind = keyof typeof sources
type Item = Record<string, unknown>

function items(kind: Kind, data: Item | Item[]): Item[] {
  if (Array.isArray(data)) return data
  for (const key of ['items', 'messages', 'competitors', 'shops', 'data', 'results', 'products', 'watched']) {
    if (Array.isArray(data[key])) return data[key]
  }
  if (kind === 'stock') {
    const lists = [data.reorder, data.soon, data.dontReorder, data.lowData].filter(Array.isArray)
    if (lists.length) return lists.flat()
  }
  if (kind === 'uptime') return Array.isArray(data.stores) ? data.stores : [data]
  throw invalidResponse()
}

// Compare the measurement, ignoring check timestamps and message read flags.
function reading(kind: Kind, row: Item): [string, string] {
  const id = row.id ?? row.productId ?? row.sku ?? row.url ?? row.name
  switch (kind) {
    case 'messages': return [String(row.messageId ?? row.id ?? JSON.stringify(row)), '']
    case 'stock': return [String(id), JSON.stringify([row.stock ?? row.quantity ?? row.currentStock, row.verdict, row.suggestedQty])]
    case 'prices': return [JSON.stringify([row.competitorId, id, row.productId, row.url]),
      JSON.stringify(row.price ?? row.currentPrice ?? row.lastPrice ?? row.priceHuf ?? row.prices ?? null)]
    case 'uptime': return [String(row.shopId ?? row.domain ?? id), String(row.up ?? row.isUp ?? row.online ?? row.isOnline ?? row.available ?? row.status ?? row.ok)]
  }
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

async function poll(kind: Kind, opts: HttpOptions, interval: number, json: boolean, command?: string) {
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
  const seen = new Map<string, string>()
  let initial = true
  let failures = 0
  try {
    while (!signal.aborted) {
      let delay = interval
      try {
        const data = await mcpJson<Item | Item[]>(sources[kind][0], {}, http, 'read')
        for (const row of items(kind, data)) {
          if (signal.aborted) return
          const [key, value] = reading(kind, row)
          if (seen.get(key) === value) continue
          seen.set(key, value)
          if (initial) continue
          const line = terminalJson(row) + '\n'
          process.stdout.write(json ? line : sources[kind][1] + '  ' + clean(line) + '\n')
          if (command) await run(command, line, signal)
        }
        initial = false
        failures = 0
      } catch (error) {
        if (signal.aborted) return
        const api = error instanceof HasznoApiError ? error : undefined
        if (!(error instanceof NetworkError) && !(api && (api.status === 429 || api.status >= 500))) {
          failCli(notOffered(error), 1, { json })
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
    watchGroup.command(kind).description(sources[kind][1])
      .option('--interval <mp>', 'Lekérdezés gyakorisága másodpercben (legalább 15)', '60')
      .option('--exec <command>', 'Helyi parancs új elemenként, JSON a szabványos bemeneten')
      .option('--yes', 'A helyi parancs futtatásának engedélyezése')
      .action(async (o: { interval: string; exec?: string; yes?: boolean }, cmd: Command) => {
        const json = wantsJson(cmd)
        const seconds = Number(o.interval)
        if (!/^\d+$/.test(o.interval) || seconds < 15 || seconds > 86400) {
          failCli('Az --interval 15 és 86400 közötti egész szám legyen.', 2, { json })
        }
        if (o.exec && !o.yes) {
          process.stderr.write(`Új elemenként ezt futtatná: ${clean(o.exec)}. Futtatás: --yes\n`)
          return
        }
        requireLogin(opts, json)
        await poll(kind, opts, seconds * 1000, json, o.exec)
      })
  }
}
