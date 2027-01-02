/**
 * CLI commands — orders.
 *
 * Domain: orders
 * Subcommands:
 *   haszno orders list [--status <s>]   list last 50 orders (optionally filtered by status)
 *   haszno orders show <id>             show one order with items and event log
 *   haszno orders ship <id>             mark an order as shipped (write, requires --yes)
 *   haszno orders demo                  create a demo order (demo mode only, requires --yes)
 *   haszno orders late [--all]          orders the supplier has not dispatched in time (read-only)
 *   haszno orders watch [--interval s]  print new orders as they arrive (read-only)
 *
 * Exit codes:
 *   0  success
 *   1  runtime error (API error, order not found, …)
 *   2  usage error (missing required argument, bad flag value, …)
 */
import { declined, exitCli, failCli, redactSecrets } from '../client/cli-error.js'
import { HasznoApiError } from '../client/error.js'
import { stripVTControlCharacters } from 'node:util'
import { Command } from 'commander'
import { resolveConnection } from '../client/config.js'
import { type HttpOptions, isShopToken } from '../client/http.js'
import { callMcpBlocks, listMcpTools } from '../client/mcp.js'
import { inputsOf, printToolAnswer, takes, terminalText, toolArguments } from '../client/tool-args.js'
import { apiError, mcpJson, mcpJsonBlocks, writeError } from '../client/mcp-json.js'
import { parseWhole } from '../client/numbers.js'
import { clean, printJson, printLines, requireLogin, table, visible, visibleError } from '../client/text.js'
import { localDateTime } from '../client/time.js'
import { registerWatchCommands } from './watch.js'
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

/** Order amounts are whole forints. */
function fmt(n: number): string {
  return `${n.toLocaleString('hu-HU')} Ft`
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
    case 'pending_approval':
      return '⏳'
    case 'cancelled':
    case 'rejected':
      return '🚫'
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
    safe(o.externalId),
    safe(o.customerName),
    `${statusEmoji(o.status)} ${safe(o.status)}`,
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
  console.log(`  Külső ID:      ${safe(o.externalId)}`)
  console.log(`  Vevő:          ${safe(o.customerName)}`)
  if (o.address) console.log(`  Cím:           ${safe(o.address)}`)
  console.log(`  Állapot:       ${statusEmoji(o.status)} ${safe(o.status)}`)
  if (o.supplierOrderId) console.log(`  Szállítói ID:  ${safe(o.supplierOrderId)}`)
  if (o.trackingNumber) console.log(`  Tracking:      ${safe(o.trackingNumber)}`)
  console.log(`  Összeg:        ${fmt(o.totalGross)}`)
  console.log(`  Létrehozva:    ${new Date(o.createdAt).toLocaleString('hu-HU', { timeZone: 'Europe/Budapest' })}`)

  if (o.items.length > 0) {
    console.log('\n  Tételek:')
    for (const item of o.items) {
      console.log(`    - ${safe(item.name)} (SKU: ${safe(item.sku)})  ${item.qty} db  × ${fmt(item.priceGross)}`)
    }
  }

  // The agent API leaves the address and the event log out.
  if (o.events?.length) {
    console.log('\n  Eseménynapló:')
    for (const ev of o.events) {
      const ts = new Date(ev.at).toLocaleString('hu-HU', { timeZone: 'Europe/Budapest' })
      console.log(`    [${ts}] ${safe(ev.text)}`)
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

// ---- late -------------------------------------------------------------------

/** GET /api/orders/dispatch-delay/alerts. No customer data. */
interface DelayAlert {
  id: number; orderId: number; externalId: string; supplierName: string | null; forwardedAt: string; deadlineHours: number
  resolved: boolean; reroutedSupplierId: number | null
}

/** The rows are the first text block; a second one tells where the next page starts. */
async function loadAlerts(status: 'all' | 'open', opts: HttpOptions): Promise<DelayAlert[]> {
  const alerts = new Map<number, DelayAlert>()
  let page = {}
  for (let calls = 0; calls < 25; calls++) {
    const { data, info } = await mcpJsonBlocks<DelayAlert[], { next?: { arguments?: { offset?: number } } }>('haszno_list_dispatch_delay_alerts', { status, ...page }, opts)
    for (const alert of data) alerts.set(alert.id, alert)
    const offset = info?.next?.arguments?.offset
    if (!data.length || typeof offset !== 'number') break
    page = { offset }
  }
  return [...alerts.values()]
}

/** One order of any age (tool haszno_get_order), in the shape of the list. */
async function loadOrder(orderId: number, opts: HttpOptions): Promise<Order | undefined> {
  type Found = Omit<Order, 'items'> & { items: { productName: string; productSku: string; qty: number; priceGross: number }[] }
  try {
    const { order } = await mcpJson<{ order: Found }>('haszno_get_order', { orderId }, opts)
    return { ...order, items: order.items.map((i) => ({ orderId, name: i.productName, sku: i.productSku, qty: i.qty, priceGross: i.priceGross })) }
  } catch (error) {
    if (error instanceof HasznoApiError && error.status === 404) return undefined
    throw error
  }
}

function lateLines(alerts: DelayAlert[], all: boolean, now: number): string[] {
  if (!alerts.length) return [all ? 'Még nem volt késő feladás.' : 'Nincs késő feladás: minden továbbított rendelésnél rendben van a határidő.']
  return [
    ...table(['Rendelés', 'Külső ID', 'Beszállító', 'Továbbítva', 'Határidő', 'Állapot'], alerts.map((a) => {
      const late = Math.floor((now - Date.parse(a.forwardedAt)) / 3_600_000) - a.deadlineHours
      return [
        `#${a.orderId}`, clean(a.externalId), clean(a.supplierName) || '–', localDateTime(new Date(a.forwardedAt)), `${a.deadlineHours} óra`,
        a.resolved ? 'lezárva' : `${late > 48 ? `${Math.floor(late / 24)} napja` : `${Math.max(late, 0)} órája`} késik${a.reroutedSupplierId ? ', átirányítva másik beszállítóhoz' : ''}`,
      ]
    })), '',
    `Egy rendelés részletei: haszno orders show ${alerts[0]!.orderId}`,
    'Kérdezd meg a beszállítót, vagy zárd le a riasztást: https://haszno.com/app/rendelesek',
  ]
}

export interface OrdersOptions {
  /** Connection of the commands that call a route directly. */
  httpOpts?: HttpOptions
  /** A client that sends each request once, so that `watch` controls the back-off itself. */
  /** Made when the watch starts, with the login of that moment. */
  watchClient?: () => HasznoClient
  sleep?: typeof abortableSleep
}

// ---- registration -----------------------------------------------------------

type ValidStatus = Order['status']
const VALID_STATUSES: ValidStatus[] = ['received', 'pending_approval', 'forwarding', 'forwarded', 'shipped', 'completed', 'cancelled', 'rejected', 'error']
/** The list route has no paging: this many newest orders with a shop token, or with an API key. */
const NEWEST = [20, 50]

function printOrderBlocks([first = '', ...more]: string[], json: boolean, showContact = false) {
  const filter = (text: string) => {
    if (showContact) return text
    try { return JSON.stringify(visible(JSON.parse(text))) }
    catch { return String(visible(text)) }
  }
  printToolAnswer(filter(first), json)
  for (const info of more) process.stderr.write(terminalText(filter(info)) + '\n')
}

export function registerOrdersCommands(
  program: Command,
  client: HasznoClient,
  options: OrdersOptions = {},
): void {
  const { watchClient = () => client, sleep = abortableSleep, httpOpts = {} } = options
  const orders = program
    .command('orders')
    .description('Rendelések kezelése')

  // ── orders list ────────────────────────────────────────────────────────────
  orders
    .command('list')
    .description('A legutóbbi rendelések listázása (bolt-tokennel 20, API-kulccsal 50)')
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
      // A full page: an older order with this status may exist, which must not look like „none”.
      const maybeMore = NEWEST.includes(list.length)
      if (opts.status) {
        list = list.filter((o) => o.status === opts.status)
        if (maybeMore) process.stderr.write('Megjegyzés: csak a legutóbbi rendelések között szűrtünk. Mind: https://haszno.com/app/rendelesek\n')
      }
      if (isJsonMode(cmd)) {
        process.stdout.write(JSON.stringify(list, null, 2) + '\n')
      } else {
        printOrdersTable(list)
      }
    })

  orders.command('pending')
    .option('--show-contact', 'Elérhetőségek megjelenítése')
    .description('Jóváhagyásra váró rendelések listázása')
    .action(async (_, cmd: Command) => {
      const json = isJsonMode(cmd)
      requireLogin(httpOpts, json)
      try {
        const blocks = await callMcpBlocks('haszno_list_pending_orders', {}, httpOpts, 'read')
        printOrderBlocks(blocks, json, cmd.opts().showContact)
      } catch (error) {
        failCli(visibleError(apiError(error), cmd.opts().showContact), 1, { json })
      }
    })

  for (const [action, name, description] of [
    ['approve', 'haszno_approve_order', 'Rendelés jóváhagyása'],
    ['reject', 'haszno_reject_order', 'Rendelés elutasítása'],
    ['forward', 'haszno_forward_order', 'Rendelés továbbítása a beszállítónak'],
    ['cancel', 'haszno_cancel_order', 'Rendelés törlése'],
    ['note', 'haszno_set_order_note', 'Megjegyzés beállítása'],
    ['invoice', 'haszno_create_order_invoice', 'Számla kiállítása'],
  ]) {
    const command = orders.command(action).description(description).argument('<id>', 'Rendelés azonosítója')
      .option('--show-contact', 'Elérhetőségek megjelenítése')
      .option('--yes', 'Végrehajtás, enélkül csak előnézet')
    if (action === 'note') command.argument('<szöveg>', 'Megjegyzés')
    if (action === 'reject' || action === 'cancel') command.option('--reason <indok>', 'Indoklás')
    command.argument('[adat...]', `További név=érték párok (haszno tool describe ${name})`)
      .action(async () => {
        const json = isJsonMode(command)
        const { yes, reason } = command.opts<{ yes?: boolean; reason?: string }>()
        const [id, ...extra] = command.args
        const orderId = parseWhole(id)
        if (!Number.isSafeInteger(orderId) || orderId < 1) failCli('Pozitív egész rendelésazonosító kell.', 2, { json })
        const http = requireLogin(httpOpts, json)
        const tool = (await listMcpTools(http).catch(error => failCli(visibleError(error, command.opts().showContact), 1, { json }))).find(t => t.name === name)
        const hint = `Az eszköz adatai: haszno tool describe ${name}`
        if (!tool || !takes(tool, 'confirm') || !takes(tool, 'orderId')) {
          failCli('Az eszköz vagy a biztonságos előnézet nem érhető el.', 1, { json, hint })
        }
        const note = action === 'note' ? extra.shift() : undefined
        let args: Record<string, unknown>
        try {
          const fixed = { orderId, confirm: !!yes, ...(note !== undefined && { note }), ...(reason !== undefined && { reason }) }
          args = toolArguments(tool, JSON.stringify(fixed), extra)
          if (extra.some(pair => Object.hasOwn(fixed, pair.split('=', 1)[0]))) {
            throw new Error('Az adat nem írható felül. Megerősítés csak a --yes kapcsolóval.')
          }
          const missing = inputsOf(tool).filter(i => i.required && !Object.hasOwn(args, i.name))
          if (missing.length) throw new Error(`Hiányzó adat: ${missing.map(i => i.name).join(', ')}`)
        } catch (error) {
          return failCli(visibleError(error, command.opts().showContact), 2, { json, hint })
        }
        let blocks: string[]
        try {
          blocks = await callMcpBlocks(name, args, http, yes ? undefined : 'preview')
        } catch (error) {
          const cause = visibleError(apiError(error), command.opts().showContact)
          return failCli(yes ? writeError(cause) : cause, 1, { json,
            hint: yes ? `Újraküldés előtt ellenőrizd a rendelést: haszno orders show ${orderId}` : hint })
        }
        if (!yes && !json) printLines(['Előnézet. Végrehajtás a --yes kapcsolóval.'])
        printOrderBlocks(blocks, json, command.opts().showContact)
      })
  }

  // ── orders late ────────────────────────────────────────────────────────────
  orders
    .command('late')
    .description('Késő feladások: továbbított rendelések, amelyeket a beszállító nem adott fel határidőre')
    .option('--all', 'A lezárt riasztások is')
    .action(async (opts: { all?: boolean }, cmd: Command) => {
      const json = isJsonMode(cmd)
      requireLogin(httpOpts, json)
      let alerts: DelayAlert[]
      try {
        // The route itself opens only to a browser session; the hosted tool reads it with the key.
        alerts = await loadAlerts(opts.all ? 'all' : 'open', httpOpts)
      } catch (err) {
        return failCli(err, 1, { json })
      }
      if (json) printJson(alerts)
      else printLines(lateLines(alerts, opts.all === true, Date.now()))
    })

  // ── orders watch ───────────────────────────────────────────────────────────
  const watch = program.command('watch').description('Watch for changes')
  registerWatchCommands(watch, httpOpts)
  for (const [parent, name] of [[orders, 'watch'], [watch, 'orders']] as const) parent
    .command(name)
    .option('--follow', 'Follow new orders (default)')
    .description('Új rendelések figyelése (csak olvas; --json: soronként egy rendelés)')
    .option('--interval <mp>', `Lekérdezés gyakorisága másodpercben (legalább ${MIN_INTERVAL_S})`, '60')
    .action(async (opts: { interval: string }, cmd: Command) => {
      const seconds = Number(opts.interval)
      if (!/^\d+$/.test(opts.interval) || seconds < MIN_INTERVAL_S || seconds > 86_400) {
        failCli(`Hiba: az --interval ${MIN_INTERVAL_S} és 86400 közötti egész szám.`, 2)
      }
      await watchOrders(watchClient(), seconds * 1000, isJsonMode(cmd), sleep)
    })

  // ── orders show ────────────────────────────────────────────────────────────
  orders
    .command('show <id>')
    .description('Egy rendelés részletes adatai tételekkel és eseménynaplóval')
    .action(async (idStr: string, _opts: unknown, cmd: Command) => {
      const id = parseWhole(idStr)
      if (isNaN(id) || id <= 0) {
        failCli('Hiba: az <id> egész szám kell legyen.', 2)
      }
      let list: Order[]
      try {
        list = await client.orders.list()
      } catch (err) {
        failCli(err)
      }
      const token = options.httpOpts && isShopToken(resolveConnection(httpOpts, process.env, httpOpts.readConfig).apiKey)
      let order = list.find((o) => o.id === id)
      try {
        // The list ends after a few orders; a late one is often older.
        if (!order && token) order = await loadOrder(id, httpOpts)
      } catch (err) {
        failCli(err)
      }
      if (!order) {
        failCli(token ? `Hiba: nincs #${id} rendelés ebben a boltban.` : `Hiba: a #${id} rendelés nem található a legutóbbi ${list.length} rendelés között.`, 1, token ? { code: 'not_found', hint: 'A rendeléseid: haszno orders list' } : { code: 'not_found', hint: 'A régebbi rendeléseket itt találod: https://haszno.com/app/rendelesek' })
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
      const id = parseWhole(idStr)
      if (isNaN(id) || id <= 0) {
        failCli('Hiba: az <id> egész szám kell legyen.', 2)
      }
      if (!opts.yes) {
        const ok = await interactiveConfirm(`Biztosan szállítottként jelöled a #${id} rendelést?`)
        if (!ok) {
          declined(isJsonMode(cmd))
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
          declined(isJsonMode(cmd))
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
