/**
 * CLI commands — „Mit rendelj ma?”: what runs out, how many to order, and the shop's own purchase orders.
 *
 *   haszno restock [--list <name>]           suggestions (GET /api/restock)
 *   haszno restock orders [--status <s>]     purchase orders (GET /api/restock/purchase-orders)
 *   haszno restock draft <id[=qty]...>       preview; creates drafts only with --yes (POST /api/restock/purchase-orders)
 *
 * The routes open only to a browser session when called directly, so they go through the hosted tool haszno_api_call.
 * It cuts long answers. The suggestions are then read list by list, a page at a time; a server without that paging, and
 * the purchase orders, give only the beginning: `incomplete` marks it.
 *
 * Nothing is ever sent to a supplier from here. Amounts are whole forints, net; null = the purchase price is missing.
 *
 * Exit codes: 0 success or preview, 1 server error, 2 bad input.
 */
import type { Command } from 'commander'
import { failCli } from '../client/cli-error.js'
import type { HttpOptions } from '../client/http.js'
import { apiCall } from '../client/mcp-json.js'
import { parseWhole } from '../client/numbers.js'
import { answer, clean, cut, printJson, printLines, requireLogin, table, wantsJson, whole } from '../client/text.js'

interface Row {
  id: string; name: string; sku: string | null; supplierId: number | null; supplierName: string; stock: number; incoming: number; inDraft: number
  daysLeft: number | null; suggestedQty: number | null; costNet: number | null; orderCostNet: number | null; verdict: string
}
interface Restock {
  stores: unknown[]; stockConnected: boolean; dropshipped: number
  summary: { products: number; toOrder: number; units: number; orderCostNet: number; missingCost: number; soon: number; dontReorder: number; lowData: number }
  soon: Row[]; reorder: Row[]; dontReorder: Row[]; lowData: Row[]
  incomplete?: true
}
/** One list a page at a time (?list, limit, offset): `items` stands for the four lists. */
interface RestockPage extends Omit<Restock, ListKey> { list: string; total: number; limit: number; offset: number; nextOffset: number | null; items: Row[] }
type ListKey = 'soon' | 'reorder' | 'dontReorder' | 'lowData'
/** `cutOrder`: the order that did not fit in the answer, without its items. */
interface Orders { orders: PurchaseOrder[]; incomplete?: true; cutOrder?: Partial<Omit<PurchaseOrder, 'items'>> }
interface PurchaseOrder {
  id: number; supplierName: string; status: string; createdAt: string; totalNet: number; missingCost: number
  items: { productName: string; sku: string | null; quantity: number; unitCostNet: number | null }[]
}

/** Option value → the list in the answer and its title. */
const LISTS = {
  reorder: ['reorder', 'Rendelj belőle'], soon: ['soon', 'Hamarosan elfogy'],
  dont: ['dontReorder', 'Nem éri meg újra megrendelni (az ár nem fedezi a beszerzést és a minimális hasznot)'],
  'low-data': ['lowData', 'Kevés az eladás a javaslathoz (90 nap alatt 3 darabnál kevesebb)'],
} as const
const STATUS: Record<string, string> = { draft: 'piszkozat', ordered: 'megrendelve', received: 'megérkezett', cancelled: 'törölve' }
/** As the server takes them. */
const ID = /^(?:p\d{1,10}|s\d{1,10}:.{1,200})$/
const UNSEEN: Row = {
  id: '', name: '(nem fért bele a listába)', sku: null, supplierId: null, supplierName: '', stock: 0, incoming: 0, inDraft: 0, daysLeft: null, suggestedQty: null,
  costNet: null, orderCostNet: null, verdict: 'ismeretlen',
}
const PAGE = 'https://haszno.com/app/utanrendeles'
const MAX_QUANTITY = 100_000

const amount = (n: number | null) => (n === null ? 'nincs beszerzési ár' : `${whole(n)} Ft`)
const supplier = (name: string) => clean(name) || '(nincs megadva)'

const rowsTable = (rows: Row[]) => table(['ID', 'Termék', 'Beszállító', 'Készlet', 'Úton', 'Piszkozatban', 'Kitart', 'Javasolt', 'Beszerzés (nettó)'], rows.map((r) => [
  clean(r.id), cut(clean(r.name), 45), cut(supplier(r.supplierName), 25), whole(r.stock), whole(r.incoming), whole(r.inDraft),
  r.daysLeft === null ? '–' : `${Math.floor(r.daysLeft)} nap`, r.suggestedQty === null ? '–' : `${whole(r.suggestedQty)} db`,
  r.suggestedQty === null ? '–' : amount(r.orderCostNet),
]))

/** Most rows haszno_api_call hands on at once. */
const ROWS_PER_CALL = 20
/** The server works out every suggestion again for each page. */
const MAX_CALLS = 50

/** What is needed of a long answer: at most so many rows of each list named, until `enough`. */
interface Need { rows: Partial<Record<ListKey, number>>; enough?: (seen: Row[]) => boolean }
const EVERYTHING: Need = { rows: { soon: Infinity, reorder: Infinity, dontReorder: Infinity, lowData: Infinity } }

/** undefined: this server does not know the paging and answers every list at once. */
async function loadPages(opts: HttpOptions, { rows: need, enough }: Need): Promise<Partial<Restock> | undefined> {
  const lists: Partial<Record<ListKey, Row[]>> = {}
  let rest: Partial<Restock> = {}
  let calls = 0
  let incomplete = false
  for (const [list, wanted] of Object.entries(need) as [ListKey, number][]) {
    // By ID: a sale between two pages may move a row, so it may come twice.
    const rows = new Map<string, Row>()
    lists[list] = []
    for (let offset = 0, total = 1; offset < Math.min(total, wanted);) {
      if (calls === MAX_CALLS) { incomplete = true; break }
      const { data } = await apiCall<RestockPage>('GET', '/api/restock', opts, { query: { list, limit: String(ROWS_PER_CALL), offset: String(offset) } })
      calls++
      const { items, list: _list, total: count, limit: _limit, offset: _offset, nextOffset: _next, ...page } = data
      if (!Array.isArray(items) || typeof count !== 'number') {
        if (calls === 1) return undefined
        incomplete = true
        break
      }
      rest = page
      total = count
      for (const row of items) rows.set(row.id, row)
      lists[list] = [...rows.values()]
      // A long answer may hold fewer rows than asked for, so the next page starts after what arrived.
      offset += items.length
      if (enough?.(Object.values(lists).flat())) return { ...rest, ...lists }
      if (!items.length) { incomplete ||= offset < total; break }
    }
  }
  return { ...rest, ...lists, ...(incomplete && { incomplete }) }
}

async function loadRestock(opts: HttpOptions, need = EVERYTHING): Promise<Restock> {
  const first = await apiCall<Restock>('GET', '/api/restock', opts)
  const pages = first.incomplete ? await loadPages(opts, need) : undefined
  const data = pages ? { ...first.data, ...pages } : first.data
  const incomplete = pages ? pages.incomplete : first.incomplete || undefined
  if (!data.summary) throw new Error('A Haszno MCP szerver nem adott értelmezhető utánrendelési listát.')
  const { soon = [], dontReorder = [], lowData = [] } = data
  // The lists come in this order, so a cut answer may end before "reorder": what is known to belong there is shown.
  const reorder = data.reorder ?? soon.filter((r) => r.verdict !== 'nem_eri_meg' && (r.suggestedQty ?? 0) > 0)
  return {
    ...data, summary: data.summary, stores: data.stores ?? [], stockConnected: data.stockConnected ?? false, dropshipped: data.dropshipped ?? 0,
    soon, reorder, dontReorder, lowData, ...(incomplete && { incomplete }),
  }
}

/** The server never gives an API key the sales of the connected stores (restock/routes.ts). */
const keyNote = (data: Restock) => ((data.stockConnected || data.incomplete) && !data.stores.length
  ? [`Itt csak a Hasznóban rögzített termékek és rendelések látszanak. A bekötött boltok eladásaival együtt: ${PAGE}`] : [])

function restockLines(data: Restock, list: keyof typeof LISTS | undefined, limit: number): string[] {
  const s = data.summary
  if (!s.products) {
    return ['Nincs saját, listázott terméked, amelyből készletet tartanál.',
      ...(data.dropshipped ? [`${data.dropshipped} terméked a beszállító készletéből megy ki, azokat nem neked kell utánrendelni.`] : []), ...keyNote(data)]
  }
  const names = list ? [list] : (['reorder', 'soon'] as const).filter((name) => data[LISTS[name][0]].length)
  const lines = [
    `${s.products} termék: ${s.toOrder} rendelendő (${s.units} db, ${whole(s.orderCostNet)} Ft nettó${s.missingCost ? `, ${s.missingCost} terméknél nincs beszerzési ár` : ''}), `
      + `${s.soon} hamarosan elfogy, ${s.dontReorder} nem éri meg, ${s.lowData} kevés adat`,
  ]
  for (const name of names) {
    const [key, title] = LISTS[name]
    const rows = data[key]
    const total = { reorder: s.toOrder, soon: s.soon, dontReorder: s.dontReorder, lowData: s.lowData }[key]
    lines.push('', `${title} (${total})`, ...(rows.length ? rowsTable(rows.slice(0, limit))
      : [data.incomplete && total ? 'Ez a lista nem fért bele a válaszba.' : 'Nincs ilyen termék.']))
    // Of a long list only the rows shown are read, unless the server cut it.
    const available = data.incomplete ? rows.length : total
    if (rows.length && available > limit) lines.push(`… és még ${available - limit} sor: --limit ${available}`)
  }
  if (data.incomplete) lines.push('', `HIÁNYOS LISTA: a szerver válasza ${s.products} termékhez túl hosszú, csak egy része érkezett meg. A teljes lista: ${PAGE}`)
  if (!names.length && !(data.incomplete && s.toOrder)) lines.push('', 'Most semmit sem kell utánrendelni.')
  const first = data.reorder[0]
  return [...lines, '', ...keyNote(data), ...(first ? [`Beszerzési piszkozat előnézete: haszno restock draft ${clean(first.id)}`] : [])]
}

function orderLines(orders: PurchaseOrder[]): string[] {
  return orders.flatMap((o) => [
    `#${o.id}  ${supplier(o.supplierName)}  ${STATUS[o.status] ?? clean(o.status)}  ${clean(o.createdAt).slice(0, 10)}  ${whole(o.totalNet)} Ft nettó${o.missingCost ? ` (${o.missingCost} tételnél nincs beszerzési ár)` : ''}`,
    ...o.items.map((i) => `    ${whole(i.quantity)} db  ${cut(clean(i.productName), 60)}${i.sku ? `  (${clean(i.sku)})` : ''}`),
  ])
}

const CUT_ORDER_KEYS = ['id', 'supplierName', 'status', 'createdAt'] as const
function ordersOf({ data: { orders = [] }, incomplete, cutItem }: Awaited<ReturnType<typeof apiCall<Orders>>>): Orders {
  const cutOrder = cutItem && Object.fromEntries(CUT_ORDER_KEYS.filter((key) => key in cutItem).map((key) => [key, cutItem[key]])) as Orders['cutOrder']
  return { orders, ...(incomplete && { incomplete }), ...(cutOrder?.id !== undefined && { cutOrder }) }
}

const cutOrderLines = (o: Orders['cutOrder']) => (o ? [
  [`#${o.id}`, ...(o.supplierName === undefined ? [] : [supplier(o.supplierName)]), ...(o.status ? [STATUS[o.status] ?? clean(o.status)] : []),
    ...(o.createdAt ? [clean(o.createdAt).slice(0, 10)] : [])].join('  '),
  `    Túl hosszú ahhoz, hogy itt megjelenjen. A tételei: ${PAGE}`,
] : [])

export function registerRestockCommands(program: Command, opts: HttpOptions): void {
  const run = <T>(cmd: Command, load: () => Promise<T>, lines: (value: T) => string[]) => answer(cmd, opts, load, lines)

  const restock = program.command('restock')
    .description('Mit rendelj ma: mi fogy ki a készletből, mennyit rendelj, és a beszerzéseid')
    .option('--list <lista>', `csak egy lista: ${Object.keys(LISTS).join(', ')}`)
    .option('--limit <n>', 'legfeljebb ennyi sor listánként (a --json minden sort ad; ha nem fért bele mind, "incomplete": true)', '20')
    .action(async (o: { list?: string; limit: string }, cmd: Command) => {
      const json = wantsJson(cmd)
      // With an action of its own, Commander would silently ignore a mistyped subcommand.
      if (cmd.args.length) (cmd as unknown as { unknownCommand(): never }).unknownCommand()
      if (o.list !== undefined && !Object.hasOwn(LISTS, o.list)) {
        failCli(`Érvénytelen --list érték: "${o.list}". Lehetséges értékek: ${Object.keys(LISTS).join(', ')}`, 2, { json })
      }
      const limit = parseWhole(o.limit)
      if (!(limit >= 1)) failCli(`Érvénytelen --limit érték: "${o.limit}".`, 2, { json })
      const need: Need | undefined = json ? undefined
        : { rows: o.list ? { [LISTS[o.list as keyof typeof LISTS][0]]: limit } : { reorder: limit, soon: limit } }
      await run(cmd, () => loadRestock(opts, need), (data) => restockLines(data, o.list as keyof typeof LISTS | undefined, limit))
    })

  restock.command('orders')
    .description('A beszerzéseid tételekkel, a legújabb elöl (legfeljebb 100)')
    .option('--status <állapot>', `szűrés: ${Object.keys(STATUS).join(', ')}`)
    .action(async (o: { status?: string }, cmd: Command) => {
      if (o.status !== undefined && !Object.hasOwn(STATUS, o.status)) {
        failCli(`Érvénytelen --status érték: "${o.status}". Lehetséges értékek: ${Object.keys(STATUS).join(', ')}`, 2, { json: wantsJson(cmd) })
      }
      await run(cmd, async () => {
        const { orders, cutOrder, ...rest } = ordersOf(await apiCall<Orders>('GET', '/api/restock/purchase-orders', opts))
        const wanted = (order: { status?: string }) => !o.status || order.status === o.status
        return { orders: orders.filter(wanted), ...rest, ...(cutOrder && wanted(cutOrder) && { cutOrder }) } as Orders
      }, ({ orders, incomplete, cutOrder }) => [...orderLines(orders), ...cutOrderLines(cutOrder), ...(orders.length || cutOrder ? []
        : incomplete ? ['A legújabb beszerzéseid között nincs ilyen.'] : [o.status ? 'Nincs ilyen állapotú beszerzésed.' : 'Még nincs beszerzésed.', 'Mit érdemes rendelni: haszno restock']),
      ...(incomplete ? ['', `HIÁNYOS LISTA: csak a legújabb beszerzések fértek bele a válaszba. Mind: ${PAGE}`] : [])])
    })

  restock.command('draft <termék...>')
    .description('Beszerzési piszkozat a megadott termékekből, beszállítónként egy. Alapból csak előnézet; létrehozás: --yes')
    .option('--yes', 'a piszkozat létrehozása (a beszállítónak nem megy ki semmi)')
    .addHelpText('after', '\nA termék a haszno restock azonosítója, mennyiséggel vagy anélkül: p12=40 p15 (mennyiség nélkül a javasolt darabszám).')
    .action(async (wanted: string[], o: { yes?: boolean }, cmd: Command) => {
      const json = wantsJson(cmd)
      requireLogin(opts, json)
      // A p… ID holds no "=", so it is known at once; only the server's own lists tell where a store's product key ends.
      const ids = wanted.map((text) => /^(p\d+)(?:=|$)/.exec(text)?.[1])
      const need = { ...EVERYTHING, enough: (seen: Row[]) => { const known = new Set(seen.map((r) => r.id)); return ids.every((id) => id && known.has(id)) } }
      const data = await loadRestock(opts, need).catch((error: unknown) => failCli(error, 1, { json }))
      const rows = new Map([data.reorder, data.soon, data.dontReorder, data.lowData].flat().map((r) => [r.id, r]))
      const lines = wanted.map((text) => {
        // The key of a store's product may hold a "=" itself.
        const at = rows.has(text) ? -1 : text.lastIndexOf('=')
        const id = at < 0 ? text : text.slice(0, at)
        // In a cut list the product may be missing: the server checks the id and refuses an unknown one.
        const row = rows.get(id) ?? (data.incomplete && ID.test(id) ? { ...UNSEEN, id } : undefined)
        if (!row) return failCli(`Nincs ilyen termék az utánrendelési listákon: "${text}". Az azonosítók: haszno restock --limit 200`, 2, { json })
        const quantity = at < 0 ? row.suggestedQty : parseWhole(text.slice(at + 1))
        if (!(quantity !== null && quantity >= 1 && quantity <= MAX_QUANTITY)) {
          return failCli(at < 0 ? `Ehhez a termékhez nincs javasolt mennyiség, add meg: ${text}=<darab>`
            : `Érvénytelen mennyiség: "${text}". 1 és ${MAX_QUANTITY} közötti egész számot adj meg.`, 2, { json })
        }
        return { row, quantity }
      })
      if (new Set(lines.map((l) => l.row.id)).size < lines.length) failCli('Egy termék csak egyszer szerepelhet.', 2, { json })

      if (o.yes) {
        return run(cmd, async () => {
          const body = { items: lines.map(({ row, quantity }) => ({ id: row.id, quantity })) }
          return { created: true, ...ordersOf(await apiCall<Orders>('POST', '/api/restock/purchase-orders', opts, { body })) }
        }, ({ orders, incomplete, cutOrder }) => [incomplete ? 'A piszkozat létrejött, de túl hosszú ahhoz, hogy itt teljesen megjelenjen. Ne hozd létre újra. A beszállítónak nem ment ki semmi.'
          : `Létrejött ${orders.length} piszkozat. A beszállítónak nem ment ki semmi.`, ...orderLines(orders), ...cutOrderLines(cutOrder), `Szerkesztés és megrendelés: ${PAGE}`])
      }
      const items = lines.map(({ row: r, quantity }) => ({
        id: r.id, name: r.name, sku: r.sku, supplierName: r.supplierName, quantity, costNet: r.costNet,
        orderCostNet: r.costNet === null ? null : r.costNet * quantity, inDraft: r.inDraft, incoming: r.incoming, worthIt: r.verdict !== 'nem_eri_meg',
      }))
      if (json) return printJson({ dryRun: true, items, ...(data.incomplete && { incomplete: true }) })
      const open = items.filter((i) => i.inDraft || i.incoming)
      const loss = items.filter((i) => !i.worthIt)
      printLines([
        'ELŐNÉZET, nem hoztunk létre semmit.', '',
        ...table(['ID', 'Termék', 'Beszállító', 'Mennyiség', 'Beszerzés (nettó)'], items.map((i) => [
          clean(i.id), cut(clean(i.name), 45), cut(supplier(i.supplierName), 25), `${whole(i.quantity)} db`, amount(i.orderCostNet),
        ])), '',
        ...(open.length ? [`Már van piszkozatban vagy úton: ${open.map((i) => clean(i.id)).join(', ')}. Nézd meg: haszno restock orders`] : []),
        ...(loss.length ? [`A szabályod szerint nem éri meg: ${loss.map((i) => clean(i.id)).join(', ')}`] : []),
        ...(data.incomplete ? ['A terméklista hiányosan érkezett meg: ahol nincs név vagy ár, ott az azonosítót a létrehozás ellenőrzi.'] : []),
        'Létrehozás: futtasd újra ugyanezt, és tedd hozzá: --yes',
      ])
    })
}
