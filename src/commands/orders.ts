/**
 * CLI commands — orders.
 *
 * Domain: orders
 * Subcommands:
 *   haszno orders list [--status <s>]   list last 50 orders (optionally filtered by status)
 *   haszno orders show <id>             show one order with items and event log
 *   haszno orders ship <id>             mark an order as shipped (write, requires --yes)
 *   haszno orders demo                  create a demo order (demo mode only, requires --yes)
 *   haszno orders watch [--interval s]  print new orders as they arrive (read-only)
 *
 * Exit codes:
 *   0  success
 *   1  runtime error (API error, order not found, …)
 *   2  usage error (missing required argument, bad flag value, …)
 */
import { exitCli, failCli, redactSecrets } from '../client/cli-error.js'
import { HasznoApiError } from '../client/error.js'
import { stripVTControlCharacters } from 'node:util'
import { Command } from 'commander'
import type { HasznoClient, Order } from '../client/index.js'

// ---- helpers ----------------------------------------------------------------

function isJsonMode(cmd: Command): boolean {
  // --json is on the root program; walk up the parent chain.
  let p: Command | null = cmd
  while (p) {
    const opts = p.opts<{ json?: boolean }>()
    if (opts.json) return true
    p = p.parent
  }
  return false
}

function fmt(n: number): string {
  return `${(n / 100).toFixed(0)} Ft`
}

function statusEmoji(status: Order['status']): string {
  switch (status) {
    case 'received':
      return '📥'
    case 'forwarded':
      return '📤'
    case 'shipped':
      return '🚚'
    case 'error':
      return '❌'
    default:
      return '?'
  }
}

function printOrdersTable(orders: Order[]): void {
  if (orders.length === 0) {
    console.log('Nincs megjeleníthető rendelés.')
    return
  }
  const header = ['ID', 'Külső ID', 'Vevő', 'Állapot', 'Összeg', 'Dátum']
  const rows = orders.map((o) => [
    String(o.id),
    o.externalId,
    o.customerName,
    `${statusEmoji(o.status)} ${o.status}`,
    fmt(o.totalGross),
    new Date(o.createdAt).toLocaleString('hu-HU', { timeZone: 'Europe/Budapest' }),
  ])
  const all = [header, ...rows]
  const widths = header.map((_, ci) => Math.max(...all.map((r) => r[ci].length)))
  const sep = widths.map((w) => '-'.repeat(w)).join('-+-')
  const fmtRow = (r: string[]) => r.map((c, i) => c.padEnd(widths[i])).join(' | ')
  console.log(fmtRow(header))
  console.log(sep)
  for (const row of rows) console.log(fmtRow(row))
}

function printOrderDetail(o: Order): void {
  console.log(`\nRendelés #${o.id}`)
  console.log(`  Külső ID:      ${o.externalId}`)
  console.log(`  Vevő:          ${o.customerName}`)
  console.log(`  Cím:           ${o.address}`)
  console.log(`  Állapot:       ${statusEmoji(o.status)} ${o.status}`)
  if (o.supplierOrderId) console.log(`  Szállítói ID:  ${o.supplierOrderId}`)
  if (o.trackingNumber) console.log(`  Tracking:      ${o.trackingNumber}`)
  console.log(`  Összeg:        ${fmt(o.totalGross)}`)
  console.log(`  Létrehozva:    ${new Date(o.createdAt).toLocaleString('hu-HU', { timeZone: 'Europe/Budapest' })}`)

  if (o.items.length > 0) {
    console.log('\n  Tételek:')
    for (const item of o.items) {
      console.log(`    - ${item.name} (SKU: ${item.sku})  ${item.qty} db  × ${fmt(item.priceGross)}`)
    }
  }

  if (o.events.length > 0) {
    console.log('\n  Eseménynapló:')
    for (const ev of o.events) {
      const ts = new Date(ev.at).toLocaleString('hu-HU', { timeZone: 'Europe/Budapest' })
      console.log(`    [${ts}] ${ev.text}`)
    }
  }
  console.log()
}

/** Prompt-less interactive confirm used when --yes is absent. */
async function interactiveConfirm(question: string): Promise<boolean> {
  // In non-TTY environments (CI, piped input) default to false.
  if (!process.stdin.isTTY) return false
  const { createInterface } = await import('readline')
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  return new Promise((resolve) => {
    rl.question(`${question} [i/n] `, (answer) => {
      rl.close()
      resolve(answer.trim().toLowerCase() === 'i')
    })
  })
}

// ---- watch ------------------------------------------------------------------

const MIN_INTERVAL_S = 15
const MAX_BACKOFF_MS = 15 * 60_000

/** Sleeps, or returns at once when the watch is stopped. */
function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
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

/** Customer names and ids come from outside: no control characters reach the terminal. */
const safe = (value: string) => stripVTControlCharacters(String(value)).replace(/[\p{Cc}\p{Cf}]/gu, ' ')

/** 429, 5xx and network errors are worth another try; any other answer is not. */
const temporary = (error: unknown) => !(error instanceof HasznoApiError) || error.status === 429 || error.status >= 500

async function watchOrders(client: HasznoClient, intervalMs: number, json: boolean, sleep: typeof abortableSleep): Promise<void> {
  const stop = new AbortController()
  const onSignal = () => stop.abort()
  process.once('SIGINT', onSignal)
  process.once('SIGTERM', onSignal)
  const stopped = new Promise<undefined>((resolve) => stop.signal.addEventListener('abort', () => resolve(undefined)))

  let seen: Set<number> | undefined
  let failures = 0
  try {
    while (!stop.signal.aborted) {
      let delay = intervalMs
      try {
        const list = await Promise.race([client.orders.list(), stopped])
        if (!list) break
        failures = 0
        if (!seen) {
          // The orders that already exist are not news.
          seen = new Set(list.map((o) => o.id))
          process.stderr.write(`Figyelés ${intervalMs / 1000} másodpercenként (${seen.size} meglévő rendelés). Leállítás: Ctrl-C\n`)
        } else {
          // Only the newest orders are returned, so a list without a known one may have a gap before it.
          if (seen.size && list.length && !list.some((o) => seen!.has(o.id))) {
            process.stderr.write('Figyelem: sok új rendelés jött egyszerre, a régebbiek kimaradhattak. Teljes lista: az admin Rendelések oldala.\n')
          }
          for (const order of [...list].sort((a, b) => a.id - b.id)) {
            if (seen.has(order.id)) continue
            seen.add(order.id)
            process.stdout.write((json
              ? JSON.stringify(order)
              : `${statusEmoji(order.status)} #${order.id}  ${safe(order.externalId)}  ${safe(order.customerName)}  ${fmt(order.totalGross)}  ${new Date(order.createdAt).toLocaleString('hu-HU', { timeZone: 'Europe/Budapest' })}`) + '\n')
          }
        }
      } catch (error) {
        if (!temporary(error)) failCli(error, 1, { json })
        failures++
        const asked = error instanceof HasznoApiError ? (error.retryAfterMs ?? 0) : 0
        // Capped so that a very large Retry-After cannot overflow the timer.
        delay = Math.min(Math.max(asked, Math.min(intervalMs * 2 ** failures, MAX_BACKOFF_MS)), 24 * 3_600_000)
        const reason = redactSecrets(error instanceof Error ? error.message : String(error))
        process.stderr.write(`A lekérés nem sikerült (${reason}). Újra ${Math.round(delay / 1000)} másodperc múlva.\n`)
      }
      await sleep(delay, stop.signal)
    }
  } finally {
    process.removeListener('SIGINT', onSignal)
    process.removeListener('SIGTERM', onSignal)
  }
}

export interface OrdersOptions {
  /** A client that sends each request once, so that `watch` controls the back-off itself. */
  watchClient?: HasznoClient
  sleep?: typeof abortableSleep
}

// ---- registration -----------------------------------------------------------

type ValidStatus = Order['status']
const VALID_STATUSES: ValidStatus[] = ['received', 'forwarded', 'shipped', 'error']

export function registerOrdersCommands(
  program: Command,
  client: HasznoClient,
  { watchClient = client, sleep = abortableSleep }: OrdersOptions = {},
): void {
  const orders = program
    .command('orders')
    .description('Rendelések kezelése')

  // ── orders list ────────────────────────────────────────────────────────────
  orders
    .command('list')
    .description('Az utolsó 50 rendelés listázása')
    .option(
      '--status <állapot>',
      `Szűrés állapotra (${VALID_STATUSES.join(', ')})`,
    )
    .action(async (opts: { status?: string }, cmd: Command) => {
      if (opts.status && !VALID_STATUSES.includes(opts.status as ValidStatus)) {
        failCli(`Hiba: érvénytelen állapot "${opts.status}". Lehetséges értékek: ${VALID_STATUSES.join(', ')}`, 2)
      }
      let list: Order[]
      try {
        list = await client.orders.list()
      } catch (err) {
        failCli(err)
      }
      if (opts.status) {
        list = list.filter((o) => o.status === opts.status)
      }
      if (isJsonMode(cmd)) {
        process.stdout.write(JSON.stringify(list, null, 2) + '\n')
      } else {
        printOrdersTable(list)
      }
    })

  // ── orders watch ───────────────────────────────────────────────────────────
  orders
    .command('watch')
    .description('Új rendelések figyelése (csak olvas; --json: soronként egy rendelés)')
    .option('--interval <mp>', `Lekérdezés gyakorisága másodpercben (legalább ${MIN_INTERVAL_S})`, '60')
    .action(async (opts: { interval: string }, cmd: Command) => {
      const seconds = Number(opts.interval)
      if (!/^\d+$/.test(opts.interval) || seconds < MIN_INTERVAL_S || seconds > 86_400) {
        failCli(`Hiba: az --interval ${MIN_INTERVAL_S} és 86400 közötti egész szám.`, 2)
      }
      await watchOrders(watchClient, seconds * 1000, isJsonMode(cmd), sleep)
    })

  // ── orders show ────────────────────────────────────────────────────────────
  orders
    .command('show <id>')
    .description('Egy rendelés részletes adatai tételekkel és eseménynaplóval')
    .action(async (idStr: string, _opts: unknown, cmd: Command) => {
      const id = parseInt(idStr, 10)
      if (isNaN(id) || id <= 0) {
        failCli('Hiba: az <id> egész szám kell legyen.', 2)
      }
      let list: Order[]
      try {
        list = await client.orders.list()
      } catch (err) {
        failCli(err)
      }
      const order = list.find((o) => o.id === id)
      if (!order) {
        failCli(`Hiba: a #${id} rendelés nem található.`, 1)
      }
      if (isJsonMode(cmd)) {
        process.stdout.write(JSON.stringify(order, null, 2) + '\n')
      } else {
        printOrderDetail(order)
      }
    })

  // ── orders ship ────────────────────────────────────────────────────────────
  orders
    .command('ship <id>')
    .description('Rendelés megjelölése szállítottként (írás — szükséges: --yes)')
    .option('--yes', 'Megerősítés kihagyása')
    .action(async (idStr: string, opts: { yes?: boolean }, cmd: Command) => {
      const id = parseInt(idStr, 10)
      if (isNaN(id) || id <= 0) {
        failCli('Hiba: az <id> egész szám kell legyen.', 2)
      }
      if (!opts.yes) {
        const ok = await interactiveConfirm(`Biztosan szállítottként jelöled a #${id} rendelést?`)
        if (!ok) {
          console.log('Megszakítva.')
          exitCli(0)
        }
      }
      let updated: Order
      try {
        updated = await client.orders.ship(id)
      } catch (err) {
        failCli(err)
      }
      if (isJsonMode(cmd)) {
        process.stdout.write(JSON.stringify(updated, null, 2) + '\n')
      } else {
        console.log(`✓ #${id} rendelés állapota: ${updated.status}`)
      }
    })

  // ── orders demo ────────────────────────────────────────────────────────────
  orders
    .command('demo')
    .description('Demo rendelés létrehozása (csak demo módban — szükséges: --yes)')
    .option('--yes', 'Megerősítés kihagyása')
    .action(async (opts: { yes?: boolean }, cmd: Command) => {
      if (!opts.yes) {
        const ok = await interactiveConfirm('Demo rendelést hozol létre. Folytatod?')
        if (!ok) {
          console.log('Megszakítva.')
          exitCli(0)
        }
      }
      let result: { id: number }
      try {
        result = await client.orders.createDemo()
      } catch (err) {
        failCli(err)
      }
      if (isJsonMode(cmd)) {
        process.stdout.write(JSON.stringify(result, null, 2) + '\n')
      } else {
        console.log(`✓ Demo rendelés létrehozva: #${result.id}`)
      }
    })
}
