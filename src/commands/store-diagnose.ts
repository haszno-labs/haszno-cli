/**
 * haszno stores diagnose [id] [--period 7|30] — the evidence for a sales change of one connected store (tool haszno_store_diagnose).
 * A finding is a fact seen at the same time as the change. Nothing here says that it is the cause.
 */
import type { Command } from 'commander'
import type { HttpOptions } from '../client/http.js'
import { CodedError } from '../client/error.js'
import { McpToolError } from '../client/mcp.js'
import { mcpJson } from '../client/mcp-json.js'
import { answer, clean, cut, whole } from '../client/text.js'

/** The server reads the store and its home page live. */
const SLOW_MS = 120_000

type Evidence = Record<string, unknown>
interface Diagnosis {
  connectionId: number; name: string; domain: string | null; platform: string; periodDays: number; change: string
  sales: { state: string; orders?: number | null; previousOrders?: number | null; changePct?: number | null; ordersToday?: number | null }
  findings: { code: string; evidence: Evidence; mayMean?: string }[]
  checked: string[]
  notChecked: { source: string; why: string }[]
}

const CHANGE: Record<string, string> = {
  drop: 'egyértelmű visszaesés', growth: 'egyértelmű növekedés', no_clear_change: 'nincs egyértelmű változás',
  too_few_orders: 'túl kevés a rendelés ahhoz, hogy a változás jelentsen valamit', unknown: 'nem ismert, a forgalom nem olvasható',
}
const SOURCE: Record<string, string> = {
  connection: 'bekötés', sales: 'forgalom', day_of_change: 'a változás napja', year_earlier: 'az egy évvel korábbi időszak', products: 'legkelendőbb termékek',
  stock: 'készlet', google_places: 'Google-helyezések', home_page: 'főoldal',
}

const n = (value: unknown) => (typeof value === 'number' ? value.toLocaleString('hu-HU') : '–')
const list = (value: unknown): Evidence[] => (Array.isArray(value) ? value.filter((v) => v && typeof v === 'object') as Evidence[] : [])
const names = (evidence: Evidence, more: (p: Evidence) => string = () => '') =>
  list(evidence['products']).map((p) => `    - ${cut(clean(p['title']), 70)}${more(p)}`)
const place = (value: unknown) => (value === 0 ? 'nincs a mért helyek között' : `${n(value)}. hely`)
const searches = (evidence: Evidence) => list(evidence['searches']).map((s) => `    - ${cut(clean(s['keyword']), 60)}: ${place(s['before'])} → ${place(s['now'])}`)
const revenue = (value: unknown) => (value && typeof value === 'object'
  ? Object.entries(value).map(([currency, amount]) => `${whole(Number(amount))} ${currency === 'HUF' ? 'Ft' : clean(currency)}`).join(' + ') || '0' : 'nincs adat')

/** `may`: what it can mean, always as a possibility. */
const FINDING: Record<string, { text: (e: Evidence) => string; may?: string; rows?: (e: Evidence) => string[] }> = {
  not_connected: { text: () => 'A bolt nincs bekötve', may: 'a forgalma ezért ismeretlen, nem nulla' },
  connection_error: { text: () => 'Hiba volt a bekötésben', may: 'megváltozhatott a kulcs vagy a bolt címe; a hiba régi is lehet, teszteld a kapcsolatot' },
  order_sync_problem: { text: (e) => `A rendelések átvétele akadozik${e['late'] === true ? ' (rég nem futott le)' : ''}`, may: 'a Hasznóból hiányozhatnak rendelések; a fenti forgalmat ez nem csökkenti, mert az a boltból jön' },
  orders_with_unknown_products: { text: (e) => `${n(e['skippedUnknownSku'])} rendelés ismeretlen termék miatt nem került át a Hasznóba` },
  home_page_unreachable: { text: () => 'A bolt főoldala most nem válaszolt', may: 'az oldal leállt vagy nagyon lassú; nyisd meg böngészőben' },
  home_page_http_error: { text: (e) => `A bolt főoldala hibát ad (HTTP ${n(e['httpStatus'])})`, may: 'a látogatók is hibaoldalt látnak, vagy a bolt csak a gépi ellenőrzést utasítja el; nyisd meg böngészőben' },
  home_page_noindex: { text: () => 'A főoldal azt kéri a Google-től, hogy ne vegye fel a találatok közé (noindex)', may: 'elmaradhatnak a Google-ből érkező látogatók' },
  fewer_orders: { text: (e) => `Kevesebb rendelés: ${n(e['orders'])}, előtte ${n(e['previousOrders'])}`, rows: (e) => [`    Bevétel: ${revenue(e['revenue'])}, előtte ${revenue(e['previousRevenue'])}`] },
  more_orders: { text: (e) => `Több rendelés: ${n(e['orders'])}, előtte ${n(e['previousOrders'])}`, rows: (e) => [`    Bevétel: ${revenue(e['revenue'])}, előtte ${revenue(e['previousRevenue'])}`] },
  less_revenue: { text: (e) => `Kisebb bevétel: ${revenue(e['revenue'])}, előtte ${revenue(e['previousRevenue'])}`, may: 'kisebb kosarak, alacsonyabb árak vagy néhány hiányzó nagy rendelés' },
  no_orders_lately: { text: (e) => `${n(e['daysWithoutOrders'])} napja nincs rendelés (máskor naponta kb. ${n(e['usualOrdersPerDay'])})`, may: 'elromolhatott a pénztár, a fizetés vagy az oldal, vagy zárva volt a bolt; egy próbarendelésből kiderül' },
  level_changed_on: { text: (e) => `A változás becsült napja: ${clean(e['day'])} (napi ${n(e['perDayBefore'])} rendelés helyett ${n(e['perDayAfter'])})`, may: 'nézd meg, mi változott akkor: árak, hirdetés, szállítás, frissítés az oldalon' },
  fewer_than_a_year_ago: { text: (e) => `Egy éve ugyanekkor több rendelés volt: ${n((e['yearEarlier'] as Evidence | undefined)?.['orders'])}, most ${n(e['orders'])}` },
  not_below_last_year: { text: (e) => `Egy éve ugyanekkor sem volt egyértelműen több rendelés (${n((e['yearEarlier'] as Evidence | undefined)?.['orders'])}, most ${n(e['orders'])})`, may: 'a visszaesés lehet szezonális' },
  products_sell_less: {
    text: () => 'Ezekből a termékekből jóval kevesebb fogy', may: 'elfogytak, kikerültek a boltból, átnevezték őket, máshol olcsóbbak, vagy lejárt a szezonjuk',
    rows: (e) => names(e, (p) => `: ${typeof p['unitsNow'] === 'number' ? n(p['unitsNow']) : `legfeljebb ${n(p['atMost'])}`} db, máskor kb. ${n(p['usualUnits'])}`),
  },
  best_sellers_out_of_stock: { text: () => 'Nincs készleten ez a kelendő termék', may: 'a vevők most nem tudják megrendelni; hogy mikor fogyott el, nem ismert', rows: (e) => names(e) },
  products_not_found_in_store: { text: () => 'Ez a termék nem található a boltban', may: 'törölték, elrejtették vagy átnevezték', rows: (e) => names(e) },
  product_sync_error: { text: () => 'A termékek utolsó beolvasása nem sikerült', may: 'a Hasznóban látható készlet elavult lehet' },
  google_places_lost: { text: (e) => `${n(e['worse'])} keresésnél rosszabb a Google-helyezés (${clean(e['from'])} és ${clean(e['to'])} között)`, may: 'kevesebb látogató jöhet ezekből a keresésekből', rows: searches },
  google_places_won: { text: (e) => `${n(e['better'])} keresésnél jobb a Google-helyezés (${clean(e['from'])} és ${clean(e['to'])} között)`, rows: searches },
}

export function diagnosisLines(d: Diagnosis): string[] {
  const { sales: s } = d
  return [
    `#${d.connectionId}  ${clean(d.name)}${d.domain ? `  (${clean(d.domain)}, ${clean(d.platform)})` : ''}`,
    `Utolsó ${d.periodDays} teljes nap: ${CHANGE[d.change] ?? clean(d.change)}`,
    ...(s.state === 'ready' ? [`Rendelés: ${n(s.orders)}, előtte ${n(s.previousOrders)}${s.changePct == null ? '' : ` (${s.changePct > 0 ? '+' : ''}${s.changePct}%)`}${s.ordersToday == null ? '' : `; ma eddig ${n(s.ordersToday)}`}`] : []),
    '',
    ...(d.findings.length ? ['Amit találtunk (tények, nem bizonyított okok):', ...d.findings.flatMap(({ code, evidence, mayMean }) => {
      const known = Object.hasOwn(FINDING, code) ? FINDING[code] : undefined
      const may = known ? known.may : clean(mayMean)
      return [`  * ${known ? known.text(evidence) : clean(code)}`, ...(known?.rows?.(evidence) ?? []), ...(may ? [`    Lehetséges: ${may}.`] : [])]
    })] : ['Az ellenőrzött forrásokban nem találtunk semmi feltűnőt.']),
    '',
    `Megnéztük: ${d.checked.map((source) => SOURCE[source] ?? clean(source)).join(', ')}.`,
    ...(d.notChecked.length ? ['Nem ismert (ettől még lehet vele baj):', ...d.notChecked.map(({ source, why }) => `  - ${SOURCE[source] ?? clean(source)}: ${clean(why)}`)] : []),
    'Ezt innen nem látni: látogatószám és hirdetések, árváltozások, működik-e a pénztár és a fizetés.',
    `A bolt számai: haszno stores show ${d.connectionId}`,
  ]
}

/** The server says which store it means in English. */
function storeError(error: unknown): unknown {
  if (!(error instanceof McpToolError)) return error
  if (/^Several stores are connected/.test(error.message)) return new CodedError('Több boltod van bekötve: add meg, melyik érdekel.', 'store_required')
  if (/^No store with connection id/.test(error.message)) return new CodedError('Nincs ilyen azonosítójú bekötött boltod.', 'not_found')
  if (/^This account has no connected store/.test(error.message)) return new CodedError('Még nincs bekötött webshopod. Bekötés: https://haszno.com/app/bekotesek', 'not_found')
  return error
}

export function registerStoreDiagnose(stores: Command, opts: HttpOptions, check: { id: (value: string, cmd: Command) => number; period: (value: string, cmd: Command) => void }): void {
  stores.command('diagnose [id]')
    .description('Miért változott egy bolt forgalma? Összegyűjti a tényeket: rendelések, a változás napja, készlet, Google-helyezések, főoldal')
    .option('--period <nap>', 'időszak napokban (7, 30), az előző ugyanilyen időszakhoz mérve')
    .action(async (value: string | undefined, _o: object, cmd: Command) => {
      const { period } = cmd.optsWithGlobals<{ period: string }>()
      check.period(period, cmd)
      const connectionId = value === undefined ? undefined : check.id(value, cmd)
      await answer(cmd, opts, () => mcpJson<Diagnosis>('haszno_store_diagnose', { connectionId, period }, { timeoutMs: SLOW_MS, ...opts })
        .catch((error: unknown) => { throw storeError(error) }), diagnosisLines,
        (error) => (error instanceof CodedError && ['store_required', 'not_found'].includes(error.code) ? 'A boltjaid és azonosítójuk: haszno stores' : undefined))
    })
}
