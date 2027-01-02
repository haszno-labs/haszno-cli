/**
 * CLI commands — products (own shop products & pricing).
 *
 * Subcommands:
 *   haszno products list [--csv] [--all] [--losing] [--over-market] [--cats <nevek>]
 *   haszno products import-prices <file> [--yes]
 *   haszno products show <id>
 *   haszno products update <id> [--market-min <ft>] [--market-shop <nev>] [--price <ft>] [--yes]
 *   haszno products listing <id> --on|--off [--yes]
 *   haszno products apply-prices [--ids <ids>] [--yes]
 *   haszno products describe <id> [--yes]
 *   haszno products stats
 *   haszno products impact [--days <n>]
 *
 * Exit codes: 0 OK, 1 runtime error, 2 usage/validation error.
 */
import { readFile } from 'node:fs/promises'
import { resolveConnection } from '../client/config.js'
import { parseCsv, printCsv } from '../client/csv.js'
import type { HttpOptions } from '../client/http.js'
import { listMcpTools, type McpTool } from '../client/mcp.js'
import { mcpJson, writeError } from '../client/mcp-json.js'
import { clean, terminalJson, visible, visibleError } from '../client/text.js'
import { parseWhole, wholeFlag } from '../client/numbers.js'
import { declined, failCli, redactSecrets, writeCliError } from '../client/cli-error.js'
import readline from 'node:readline'
import type { Command } from 'commander'
import { createClient, type HasznoClient, type Product } from '../client/index.js'
import type { RecommendedPricePlan } from '../client/types.js'

// ── Formatting helpers ────────────────────────────────────────────────────────

function fmtFt(n: number): string {
  return n.toLocaleString('hu-HU') + ' Ft'
}

function fmtPct(n: number): string {
  return n.toFixed(1) + '%'
}

function fmtDate(iso: string): string {
  return iso.slice(0, 10)
}

function padEnd(s: string, n: number): string {
  return s.length >= n ? s.slice(0, n) : s + ' '.repeat(n - s.length)
}

function printTable(headers: string[], rows: string[][], widths: number[]): void {
  const headerLine = headers.map((h, i) => padEnd(h, widths[i] ?? 8)).join(' │ ')
  const divider = widths.map(w => '─'.repeat(w)).join('─┼─')
  console.log(headerLine)
  console.log(divider)
  for (const row of rows) {
    console.log(row.map((cell, i) => padEnd(cell, widths[i] ?? 8)).join(' │ '))
  }
}

/** Human-readable price status for a product. */
function statusLabel(p: Product): string {
  if (p.current.marginPct < 0) return 'VESZTESÉGES'
  if (p.marketMinGross !== null && p.priceGross > p.marketMinGross) return 'PIAC FELETT'
  if (!p.listed) return 'nincs listán'
  return 'OK'
}

// ── Interactive confirm ───────────────────────────────────────────────────────

/** Prompt the user on stderr; resolve true only on "y". */
export async function askConfirm(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) return false
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr })
  return new Promise<boolean>((resolve) => {
    rl.question(`${question} [y/N] `, (answer) => {
      rl.close()
      resolve(answer.trim().toLowerCase() === 'y')
    })
  })
}

// ── Handlers (exported for unit testing) ─────────────────────────────────────

export interface ListOpts {
  csv?: boolean
  /** Include all products, not just listed ones. */
  all?: boolean
  /** Filter to products with negative current margin. */
  losing?: boolean
  /** Filter to products priced above the market minimum. */
  overMarket?: boolean
  /**
   * Comma-separated supplier name fragments to match (case-insensitive).
   * Example: --cats "auto,kert" shows products from suppliers whose name
   * contains "auto" or "kert".
   */
  cats?: string
  json?: boolean
}

export async function cmdList(client: HasznoClient, opts: ListOpts): Promise<void> {
  if (opts.csv && opts.json) failCli('A --csv és a --json együtt nem használható.', 2)
  let rows = await client.products.list({ all: opts.all })

  if (opts.losing) rows = rows.filter(p => p.current.marginPct < 0)
  if (opts.overMarket) rows = rows.filter(p => p.marketMinGross !== null && p.priceGross > p.marketMinGross)
  if (opts.cats) {
    const cats = opts.cats.toLowerCase().split(',').map(c => c.trim()).filter(Boolean)
    rows = rows.filter(p => cats.some(c => p.supplierName.toLowerCase().includes(c)))
  }

  if (opts.csv) return printCsv(rows, ['id', 'sku', 'name', 'priceGross', 'costNet', 'marketMinGross', 'stock', 'listed'])
  if (opts.json) {
    console.log(terminalJson(rows, 2))
    return
  }

  if (rows.length === 0) {
    console.log('Nincs találat.')
    return
  }

  printTable(
    ['ID', 'SKU', 'Termék', 'Beszer.', 'Ár (Ft)', 'Piac min', 'Ajánlott', 'Marzs', 'Státusz'],
    rows.map(p => [
      String(p.id),
      clean(p.sku).slice(0, 18),
      clean(p.name).slice(0, 30),
      fmtFt(p.costNet),
      fmtFt(p.priceGross),
      p.marketMinGross !== null ? fmtFt(p.marketMinGross) : '–',
      fmtFt(p.recommended.priceGross),
      fmtPct(p.current.marginPct),
      statusLabel(p),
    ]),
    [5, 18, 30, 11, 11, 11, 11, 7, 12],
  )
  console.log(`\n${rows.length} termék`)
}

export interface ShowOpts {
  json?: boolean
}

export async function cmdShow(client: HasznoClient, id: number, opts: ShowOpts): Promise<void> {
  const products = await client.products.list({ all: true })
  const p = products.find(x => x.id === id)
  if (!p) {
    writeCliError(`Nem található termék: ${id}`, { code: 'not_found' })
    process.exitCode = 1
    return
  }

  if (opts.json) {
    console.log(terminalJson(p, 2))
    return
  }

  console.log(`ID:            ${p.id}`)
  console.log(`SKU:           ${clean(p.sku)}`)
  console.log(`Neve:          ${clean(p.name)}`)
  console.log(`Beszállító:    ${clean(p.supplierName)}`)
  console.log(`Beszerzési ár: ${fmtFt(p.costNet)} (nettó)`)
  console.log(`Eladási ár:    ${fmtFt(p.priceGross)} (bruttó)`)
  console.log(`Piaci min:     ${p.marketMinGross !== null ? fmtFt(p.marketMinGross) : '–'}${p.marketShop ? ` (${clean(p.marketShop)})` : ''}`)
  console.log(`Ajánlott ár:   ${fmtFt(p.recommended.priceGross)}`)
  console.log(`Marzs (aktu):  ${fmtPct(p.current.marginPct)} (${fmtFt(p.current.marginNet)} nettó)`)
  console.log(`Marzs (ajánl): ${fmtPct(p.recommended.marginPct)} (${fmtFt(p.recommended.marginNet)} nettó)`)
  console.log(`Készlet:       ${p.stock}`)
  console.log(`Listán:        ${p.listed ? 'igen' : 'nem'}`)
  console.log(`Frissítve:     ${fmtDate(p.updatedAt)}`)
}

export interface UpdateOpts {
  /** New market minimum gross price in HUF, or "null" to clear. */
  marketMin?: string
  /** Market source shop name, or "null" to clear. */
  marketShop?: string
  /** New own listing gross price in HUF. */
  price?: string
  yes?: boolean
  json?: boolean
  /** Injectable confirm function for testing. */
  confirm?: () => Promise<boolean>
}

export async function cmdUpdate(client: HasznoClient, id: number, opts: UpdateOpts): Promise<void> {
  const body: { marketMinGross?: number | null; marketShop?: string | null; priceGross?: number } = {}
  if (opts.marketMin !== undefined) body.marketMinGross = opts.marketMin === 'null' ? null : wholeFlag(opts.marketMin, '--market-min')
  if (opts.marketShop !== undefined) body.marketShop = opts.marketShop === 'null' ? null : opts.marketShop
  if (opts.price !== undefined) body.priceGross = wholeFlag(opts.price, '--price')

  if (Object.keys(body).length === 0) {
    writeCliError('Legalább egy mezőt meg kell adni: --market-min, --market-shop vagy --price', { code: 'invalid_input' })
    process.exitCode = 2
    return
  }

  if (!opts.yes) {
    const confirmFn = opts.confirm ?? (() => askConfirm(`Frissíti a termék #${id} adatait?`))
    const ok = await confirmFn()
    if (!ok) { declined(opts.json === true, opts.confirm !== undefined || process.stdin.isTTY === true); return }
  }

  const updated = await client.products.update(id, body)
  if (opts.json) {
    console.log(JSON.stringify(updated, null, 2))
  } else {
    console.log(`Termék #${updated.id} frissítve.`)
    if (body.priceGross !== undefined) console.log(`  Eladási ár:   ${fmtFt(updated.priceGross)}`)
    if (body.marketMinGross !== undefined) console.log(`  Piaci min:    ${updated.marketMinGross !== null ? fmtFt(updated.marketMinGross) : '–'}`)
    if (body.marketShop !== undefined) console.log(`  Piaci forrás: ${updated.marketShop ?? '–'}`)
  }
}

export interface ListingOpts {
  /** Set the product to listed. */
  on?: boolean
  /** Set the product to unlisted. */
  off?: boolean
  yes?: boolean
  json?: boolean
  /** Injectable confirm function for testing. */
  confirm?: () => Promise<boolean>
}

export async function cmdListing(client: HasznoClient, id: number, opts: ListingOpts): Promise<void> {
  if (!opts.on && !opts.off) {
    writeCliError('Add meg: --on (listáz) vagy --off (levesz a listáról)', { code: 'invalid_input' })
    process.exitCode = 2
    return
  }

  const listed = Boolean(opts.on)
  const action = listed ? 'listára tegyem' : 'levegyem a listáról'

  if (!opts.yes) {
    const confirmFn = opts.confirm ?? (() => askConfirm(`Termék #${id}: ${action}?`))
    const ok = await confirmFn()
    if (!ok) { declined(opts.json === true, opts.confirm !== undefined || process.stdin.isTTY === true); return }
  }

  const updated = await client.products.setListing(id, { listed })
  if (opts.json) {
    console.log(JSON.stringify(updated, null, 2))
  } else {
    console.log(`Termék #${updated.id}: ${updated.listed ? 'listán van ✓' : 'nincs listán ✗'}.`)
  }
}

export interface ApplyPricesOpts {
  /** Comma-separated product IDs to update; omit for all products. */
  ids?: string
  yes?: boolean
  json?: boolean
  /** Injectable confirm function for testing. */
  confirm?: () => Promise<boolean>
}

export async function cmdApplyPrices(client: HasznoClient, opts: ApplyPricesOpts): Promise<void> {
  const ids = opts.ids === undefined ? undefined : opts.ids.split(',').filter(x => x.trim()).map(parseWhole)
  // A dropped or empty id must never widen the change to every product.
  if (ids && (!ids.length || ids.some(id => !(id > 0)))) {
    failCli('Érvénytelen --ids: pozitív egész számokat adj meg, vesszővel elválasztva, például 12,34.', 2)
  }
  const scope = ids ? `${ids.length} db kiválasztott termék` : 'összes termék'

  if (!opts.yes) {
    const confirmFn = opts.confirm ?? (() => askConfirm(`Alkalmazza az ajánlott árakat (${scope})?`))
    const ok = await confirmFn()
    if (!ok) { declined(opts.json === true, opts.confirm !== undefined || process.stdin.isTTY === true); return }
  }

  const result = await client.products.applyPrices(ids ? { ids } : undefined)
  if (opts.json) {
    console.log(JSON.stringify(result, null, 2))
  } else {
    console.log(`Kész: ${result.changed}/${result.total} termék ára frissítve.`)
  }
}

export interface DescribeOpts {
  yes?: boolean
  json?: boolean
  /** Injectable confirm function for testing. */
  confirm?: () => Promise<boolean>
}

export async function cmdDescribe(client: HasznoClient, id: number, opts: DescribeOpts): Promise<void> {
  if (!opts.yes) {
    const confirmFn = opts.confirm ?? (() => askConfirm(`AI termékleírás generálása (termék #${id})?`))
    const ok = await confirmFn()
    if (!ok) { declined(opts.json === true, opts.confirm !== undefined || process.stdin.isTTY === true); return }
  }

  const result = await client.products.generateAiDescription(id)
  if (opts.json) {
    console.log(JSON.stringify(result, null, 2))
  } else {
    console.log(result.text)
  }
}

export interface StatsOpts {
  json?: boolean
}

export async function cmdStats(client: HasznoClient, opts: StatsOpts): Promise<void> {
  const stats = await client.stats.get()
  if (opts.json) {
    console.log(JSON.stringify(stats, null, 2))
    return
  }
  console.log('Termékek összesen:   ' + stats.products)
  console.log('Veszteséges:         ' + stats.losing)
  console.log('Piac felett árazott: ' + stats.overMarket)
  console.log('Javításra szorul:    ' + stats.toFix)
  console.log('Rendelések:          ' + stats.orders)
}

export interface ImpactOpts {
  /** Number of days to look back (passed to the API). */
  days?: string
  json?: boolean
}

export async function cmdImpact(client: HasznoClient, opts: ImpactOpts): Promise<void> {
  const days = opts.days !== undefined ? Number(opts.days) : undefined
  const impact = await client.stats.getImpact(days !== undefined ? { days } : undefined)

  if (opts.json) {
    console.log(JSON.stringify(impact, null, 2))
    return
  }

  console.log(`Haszon-mérő (${impact.days} nap)`)
  console.log('─'.repeat(40))
  console.log(`Alap profit:          ${fmtFt(impact.baseline)}`)
  console.log(`Extra profit:         ${fmtFt(impact.extraProfit)}`)
  console.log(`Profit növekedés:     +${fmtPct(impact.pctGain)}`)
  console.log(`Rendelések:           ${impact.orders}`)
  console.log(`Auto-továbbított:     ${impact.autoForwardedOrders}`)
}

// ── Commander registration ────────────────────────────────────────────────────

function handleError(err: unknown): never {
  return failCli(err)
}

export function pricePlanIds(raw?: string): number[] | undefined {
  if (raw === undefined) return undefined
  const ids = raw.split(',').map(value => value.trim())
  if (ids.length > 200 || ids.some(id => !/^[1-9]\d*$/.test(id) || Number(id) > 2_147_483_647)) {
    failCli('Adj meg legfeljebb 200 pozitív, vesszővel elválasztott azonosítót.', 2)
  }
  return ids.map(Number)
}

export function priceOperationId(id: string) {
  if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id)) failCli('Érvénytelen árazási műveletazonosító.', 2)
  return id
}

function printPricePlan(plan: RecommendedPricePlan, json?: boolean) {
  if (json) { console.log(JSON.stringify(plan, null, 2)); return }
  const status = { preview: 'előnézet (az árak nem változtak)', applied: 'alkalmazva', expired: 'lejárt' }
  console.log(`Bolt: ${plan.shopId} · Művelet: ${plan.operationId} · ${status[plan.status]}`)
  console.log(plan.status === 'applied'
    ? `${plan.changes.length}/${plan.total} ár módosítva · Alkalmazva: ${plan.appliedAt}`
    : `${plan.changes.length}/${plan.total} tervezett árváltozás · Az előnézet lejárata: ${plan.expiresAt}`)
  for (const change of plan.changes) {
    console.log(`  #${change.productId}: ${fmtFt(change.oldPriceGross)} → ${fmtFt(change.newPriceGross)}`)
  }
  if (plan.status === 'preview') console.log(`Jóváhagyás után: haszno products price-apply ${plan.operationId} --yes`)
}

export function registerProductsCommands(program: Command, client: HasznoClient, connection?: HttpOptions): void {
  const products = program
    .command('products')
    .description('Saját bolt termékei és árazás')

  // ── list ──────────────────────────────────────────────────────────────────
  products
    .command('list')
    .description('Termékek listája marginnal és árállapottal')
    .option('--csv', 'CSV-kimenet pontosvesszővel, árimporthoz is')
    .option('--all', 'Minden termék, ne csak a listázottak')
    .option('--losing', 'Csak veszteséges termékek (marzs < 0)')
    .option('--over-market', 'Csak a piaci minimum fölé árázott termékek')
    .option('--cats <nevek>', 'Szűrés beszállítónévre — vesszővel elválasztott részsztringek, pl. "auto,kert"')
    .action(async (opts: ListOpts) => {
      const root = program.opts<{ json?: boolean }>()
      await cmdList(client, { ...opts, json: root.json }).catch(handleError)
    })

  products.command('import-prices <file>')
    .description('Bruttó árak előnézete CSV-ből (id és priceGross oszlop)')
    .option('--yes', 'Az ellenőrzött árak mentése')
    .action(async (file: string, opts: { yes?: boolean }) => {
      const { apiUrl, apiKey, json } = program.opts()
      if (connection && (apiUrl !== connection.baseUrl || apiKey !== connection.apiKey))
        failCli('Eltérő kapcsolati adatok. Az --api-url és --api-key csak egyszer adható meg.', 2, { json })
      // Read once: a login to another shop while this runs must not move the writes there.
      const pinned = resolveConnection({ ...connection, apiKey, baseUrl: apiUrl }, process.env, connection?.readConfig)
      if (!pinned.apiKey && !pinned.basicAuth) failCli('Ehhez be kell jelentkezni.', 1, { json, code: 'unauthenticated', hint: 'Futtasd: haszno login' })
      await readFile(file, 'utf8').then(text =>
        importPrices(createClient({ ...connection, ...pinned }), text, { ...opts, json, ...pinned })).catch(error => handleError(visibleError(error)))
    })

  // ── show ──────────────────────────────────────────────────────────────────
  products
    .command('show <id>')
    .description('Termék részletes adatlapja')
    .action(async (id: string) => {
      const root = program.opts<{ json?: boolean }>()
      await cmdShow(client, Number(id), { json: root.json }).catch(handleError)
    })

  // ── update ────────────────────────────────────────────────────────────────
  products
    .command('update <id>')
    .description('Piaci ár / bolt neve / eladási ár frissítése [ÍRÁS]')
    .option('--market-min <ft>', 'Piaci minimum ár (Ft bruttó; "null" = törlés)')
    .option('--market-shop <nev>', 'Piaci forrás neve ("null" = törlés)')
    .option('--price <ft>', 'Saját eladási ár (Ft bruttó)')
    .option('--yes', 'Megerősítés kihagyása')
    .action(async (id: string, opts: { marketMin?: string; marketShop?: string; price?: string; yes?: boolean }) => {
      const root = program.opts<{ json?: boolean }>()
      await cmdUpdate(client, Number(id), { ...opts, json: root.json }).catch(handleError)
    })

  // ── listing ───────────────────────────────────────────────────────────────
  products
    .command('listing <id>')
    .description('Termék listázása vagy levétele [ÍRÁS]')
    .option('--on', 'Tegye listára')
    .option('--off', 'Vegye le a listáról')
    .option('--yes', 'Megerősítés kihagyása')
    .action(async (id: string, opts: { on?: boolean; off?: boolean; yes?: boolean }) => {
      const root = program.opts<{ json?: boolean }>()
      await cmdListing(client, Number(id), { ...opts, json: root.json }).catch(handleError)
    })

  // ── apply-prices ──────────────────────────────────────────────────────────
  products
    .command('apply-prices')
    .description('Ajánlott árak alkalmazása hagyományos kulccsal; bolt-tokenhez: price-plan [ÍRÁS]')
    .option('--ids <ids>', 'Csak ezekre a termék-ID-kra (vesszővel elválasztva), pl. "12,34,56"')
    .option('--yes', 'Megerősítés kihagyása')
    .action(async (opts: { ids?: string; yes?: boolean }) => {
      const root = program.opts<{ json?: boolean }>()
      await cmdApplyPrices(client, { ...opts, json: root.json }).catch(handleError)
    })

  products.command('price-plan')
    .description('Pontos árazási előnézet (az árakat nem módosítja)')
    .option('--ids <ids>', 'Termékazonosítók, vesszővel elválasztva')
    .option('--supplier <ids>', 'Listázott termékek szűrése beszállítóazonosítók szerint')
    .action(async (opts: { ids?: string; supplier?: string }) => {
      if (opts.ids !== undefined && opts.supplier !== undefined) failCli('A --ids és a --supplier nem használható együtt.', 2)
      const body = { ids: pricePlanIds(opts.ids), supplier: pricePlanIds(opts.supplier) }
      const plan = await client.products.previewPrices(body).catch(handleError)
      printPricePlan(plan, program.opts().json)
    })

  products.command('price-apply <operationId>')
    .description('Az előnézetben jóváhagyott árak egyszeri alkalmazása [ÍRÁS]')
    .option('--yes', 'A konkrét előnézet jóváhagyása')
    .action(async (operationId: string, opts: { yes?: boolean }) => {
      if (!opts.yes) failCli('Nézd át az előnézetet, majd a jóváhagyáshoz add meg a --yes kapcsolót.', 2)
      const id = priceOperationId(operationId)
      const plan = await client.products.applyPricePlan(id).catch(err => failCli(err, 1, {
        hint: `Ellenőrizd a művelet állapotát: haszno products price-status ${id}`,
      }))
      printPricePlan(plan, program.opts().json)
    })

  products.command('price-status <operationId>')
    .description('Árazási művelet eredménye, időtúllépés után is')
    .action(async (operationId: string) => {
      const plan = await client.products.pricePlanStatus(priceOperationId(operationId)).catch(handleError)
      printPricePlan(plan, program.opts().json)
    })

  // ── describe ──────────────────────────────────────────────────────────────
  products
    .command('describe <id>')
    .description('AI termékleírás generálása [ÍRÁS]')
    .option('--yes', 'Megerősítés kihagyása')
    .action(async (id: string, opts: { yes?: boolean }) => {
      const root = program.opts<{ json?: boolean }>()
      await cmdDescribe(client, Number(id), { ...opts, json: root.json }).catch(handleError)
    })

  // ── stats ─────────────────────────────────────────────────────────────────
  products
    .command('stats')
    .description('Termék dashboard összesítő')
    .action(async () => {
      const root = program.opts<{ json?: boolean }>()
      await cmdStats(client, { json: root.json }).catch(handleError)
    })

  // ── impact ────────────────────────────────────────────────────────────────
  products
    .command('impact')
    .description('Haszon-mérő: becsült extra profit az ajánlott árakból')
    .option('--days <n>', 'Visszatekintési ablak napokban (alapértelmezés: 30)')
    .action(async (opts: { days?: string }) => {
      const root = program.opts<{ json?: boolean }>()
      await cmdImpact(client, { ...opts, json: root.json }).catch(handleError)
    })
}

const bulk = 'haszno_catalog_bulk_edit_products'

// One product per request so even a refusal without an id identifies the CSV line.
function priceArgs(tool?: McpTool) {
  const fields = tool?.inputSchema?.properties
  const ids = fields?.productIds as { type?: string; minItems?: number; maxItems?: number } | undefined
  if (fields?.confirm && fields.priceGross && ids && (!ids.type || ids.type === 'array') &&
      (ids.minItems ?? 0) <= 1 && (ids.maxItems ?? Infinity) >= 1) {
    return (id: number, priceGross: number) => ({ productIds: [id], priceGross })
  }
  throw new Error('Az eszköz nem érhető el vagy nem támogatja az egyedi árakat. Ellenőrzés: haszno tool describe ' + bulk)
}

/** The export leaves out invisible characters, and a spreadsheet may change the spaces. */
const bare = (sku: string | undefined) => (sku ?? '').replace(/[\p{Cc}\p{Cf}\s]/gu, '')

export async function importPrices(client: HasznoClient, text: string,
  { yes, json, ...http }: { yes?: boolean; json?: boolean; apiKey?: string; basicAuth?: string; baseUrl?: string }) {
  const [header, ...rows] = parseCsv(text)
  const names = header?.cells.map(s => s.trim().toLowerCase()) ?? []
  const column = (key: string) => {
    const index = names.indexOf(key)
    if (index < 0 || names.lastIndexOf(key) !== index) throw new Error('Pontosan egy id és egy priceGross oszlop kell.')
    return index
  }
  const idAt = column('id'), priceAt = column('pricegross'), skuAt = names.indexOf('sku')
  const list = await client.products.list({ all: true })
  const prices = new Map(list.map(p => [p.id, p.priceGross]))
  const skus = new Map(list.map(p => [p.id, bare(p.sku)]))
  const seen = new Set<number>()
  const changes = []
  for (const { line, cells } of rows) {
    const id = parseWhole(cells[idAt] ?? '')
    const raw = cells[priceAt]?.trim() ?? ''
    const decimal = raw.replace(',', '.')
    const priceGross = Number(decimal)
    const [whole, cents = ''] = decimal.split('.')
    if (cells.length !== names.length || !/^\d+(?:\.\d{1,2})?$/.test(decimal) || priceGross > Number.MAX_SAFE_INTEGER / 100 ||
        // As it will be sent: a number too long for that would arrive as another price.
        JSON.stringify(priceGross) !== Number(whole) + (Number(cents) ? '.' + cents.replace(/0$/, '') : ''))
      throw new Error(`${line}. sor: hibás oszlopszám vagy ár.`)
    const before = prices.get(id)
    if (!Number.isSafeInteger(id) || id <= 0 || before === undefined) throw new Error(`${line}. sor: ismeretlen termékazonosító.`)
    // The file of another shop or server.
    if (skuAt >= 0 && bare(cells[skuAt]) !== skus.get(id)) throw new Error(`${line}. sor: a cikkszám nem a #${id} terméké. Ha a táblázatkezelő írta át, töröld a sku oszlopot.`)
    if (seen.has(id)) throw new Error(`${line}. sor: ismételt azonosító (#${id}).`)
    seen.add(id)
    if (priceGross !== before) changes.push({ line, id, before, priceGross })
  }

  const errors: string[] = []
  const saved: number[] = []
  const pending: number[] = []
  if (changes.length) {
    const args = priceArgs((await listMcpTools(http)).find(t => t.name === bulk))
    for (const confirm of yes ? [false, true] : [false]) {
      for (const { id, line, priceGross } of changes) {
        try {
          const result = await mcpJson<Record<string, unknown>>(bulk, { ...args(id, priceGross), confirm }, http, confirm ? undefined : 'preview')
          const preview = result.preview === true || result.dryRun === true
          const applied = result.ok === true || result.success === true || result.applied === true ||
            result.updated === 1 || result.changed === 1 || result.applied === 1
          const rejected = [result.errors, result.rejected, result.failed, result.skipped].some(
            value => Array.isArray(value) ? value.length > 0 : Boolean(value))
          if (rejected || result.error || result.ok === false || result.success === false ||
              (confirm && [result.applied, result.updated, result.changed].some(value => value === false || value === 0)) || result.unchanged || preview === confirm || (confirm && !applied)) {
            throw new Error('Ellenőrizd a szerver válaszát: ' + terminalJson(result))
          }
          if (confirm) (result.pending === true ? pending : saved).push(id)
          else if (!json) console.log(`${line}. sor (#${id}): ${prices.get(id)} → ${priceGross} Ft`)
        } catch (error) {
          const reason = confirm ? writeError(error) : error
          errors.push(`${line}. sor (#${id}): ${visible(redactSecrets(String(reason)))}`)
          if (confirm) break
        }
      }
      if (errors.length) break
    }
  }
  if (errors.length) process.exitCode = 1
  if (json) return console.log(terminalJson({ changes, saved, pending, errors }))
  for (const error of errors) console.error(error)
  if (!changes.length) console.log('Nincs árváltozás.')
  else if (yes) console.log(`Mentve: ${saved.length}/${changes.length}` + (pending.length ? `, jóváhagyásra vár: ${pending.length}` : ''))
  else if (!errors.length) console.log('Előnézet. Mentéshez add meg a --yes kapcsolót.')
}
