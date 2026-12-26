/**
 * CLI commands — what buyers send back and what they write (read-only).
 *
 *   haszno returns [--status s] [--limit n]                    return and withdrawal requests (tool haszno_list_returns)
 *   haszno reviews [--status s] [--max-rating n] [--limit n]   product reviews (tool haszno_list_reviews)
 *
 * Deciding stays on the web pages: a refund or a hidden review affects a buyer.
 */
import { Option, type Command } from 'commander'
import { failCli } from '../client/cli-error.js'
import type { HttpOptions } from '../client/http.js'
import { mcpJson } from '../client/mcp-json.js'
import { parseWhole } from '../client/numbers.js'
import { answer, clean, cut, table, wantsJson, whole } from '../client/text.js'

const RETURNS_PAGE = 'https://haszno.com/app/visszaruk'
const REVIEWS_PAGE = 'https://haszno.com/app/ertekelesek'

const RETURN_STATUS: Record<string, string> = {
  pending: 'döntésre vár', approved: 'elfogadva', rejected: 'elutasítva', label_sent: 'címke elküldve', returned: 'visszaérkezett', refunded: 'visszatérítve',
}
const REASON: Record<string, string> = {
  meggondolte_magat: 'meggondolta magát', hibas_termek: 'hibás termék', nem_egyezo_leiras: 'nem egyezik a leírással', serult: 'sérült', egyeb: 'egyéb',
}
const REVIEW_STATUS: Record<string, string> = { pending: 'döntésre vár', approved: 'látható', rejected: 'elrejtve' }

interface Return {
  id: number; orderId: number; reason: string; reasonDetail?: string | null; status: string; createdAt: string
  withdrawalDeadline?: string | null; refundAmount?: number | null; protectedPurchase?: unknown
}
interface ReturnPage { returns: Return[]; total?: number; next?: { arguments?: { offset?: number } } }
interface Returns { total: number | null; read: number; found: number; incomplete: boolean; returns: Return[] }
interface Reviews {
  found: number; read: number; averageRating: number | null; waiting?: number; more?: string; notChecked?: string
  reviews: { id: number; rating: number; text: string | null; reviewer: string | null; product: string | null; status: string; createdAt: string }[]
}

const PAGE = 100
const MAX_PAGES = 10
const day = (at: string | null | undefined) => clean(at).slice(0, 10) || '–'

function range(value: string, flag: string, max: number, json: boolean): number {
  const n = parseWhole(value)
  if (!(n >= 1 && n <= max)) failCli(`Érvénytelen ${flag} érték: "${value}". 1 és ${max} közötti egész szám kell.`, 2, { json })
  return n
}

/** The tool has no filter: with a status, pages are read until enough rows are found. */
async function loadReturns(status: string | undefined, limit: number, opts: HttpOptions): Promise<Returns> {
  const rows = new Map<number, Return>()
  const matching = () => [...rows.values()].filter((r) => !status || r.status === status)
  let total: number | null = null
  let offset: number | undefined = 0
  for (let page = 0; page < MAX_PAGES && offset !== undefined && matching().length <= limit; page++) {
    const got: ReturnPage = await mcpJson('haszno_list_returns', { limit: PAGE, ...(offset && { offset }) }, opts)
    for (const row of got.returns) rows.set(row.id, row)
    total = got.total ?? total
    offset = got.returns.length ? got.next?.arguments?.offset : undefined
  }
  const found = matching()
  return { total, read: rows.size, found: found.length, incomplete: found.length > limit || offset !== undefined, returns: found.slice(0, limit) }
}

function returnLines({ returns, total, read, incomplete }: Returns, status: string | undefined): string[] {
  if (!returns.length) {
    return [incomplete ? `A legutóbbi ${read} visszaküldés között nincs ilyen állapotú. A régebbiek: ${RETURNS_PAGE}` : status ? 'Nincs ilyen állapotú visszaküldés.' : 'Még nem kértek visszaküldést.']
  }
  return [
    ...table(['ID', 'Rendelés', 'Beérkezett', 'Állapot', 'Ok', 'Visszatérítés'], returns.map((r) => [
      String(r.id), `#${r.orderId}`, day(r.createdAt), RETURN_STATUS[r.status] ?? clean(r.status),
      cut([REASON[r.reason] ?? clean(r.reason), clean(r.reasonDetail)].filter(Boolean).join(': '), 60), r.refundAmount == null ? '–' : `${whole(r.refundAmount)} Ft`,
    ])), '',
    ...(incomplete ? [`Ez nem az összes${total === null ? '' : ` (a boltban ${total} van)`}: --limit ${PAGE}, vagy ${RETURNS_PAGE}`] : []),
    ...(returns.some((r) => r.protectedPurchase) ? ['Védett vásárlásnál az elutasításról és a visszatérítésről a Haszno dönt.'] : []),
    `Döntés a visszaküldésekről: ${RETURNS_PAGE}`,
  ]
}

function reviewLines(r: Reviews): string[] {
  if (!r.reviews.length) return [r.read ? 'Nincs a szűrésnek megfelelő értékelés.' : 'Nincs ilyen értékelés.', ...(r.notChecked ? [`Csak a legutóbbi ${r.read} értékelést néztük meg.`] : [])]
  return [
    `Átlag: ${r.averageRating === null ? '–' : r.averageRating.toLocaleString('hu-HU')} (${r.read} értékelésből)${r.waiting ? `; döntésre vár: ${r.waiting}` : ''}`, '',
    ...r.reviews.flatMap((v) => [
      `#${v.id}  ${v.rating}/5  ${cut(clean(v.product) || 'törölt termék', 60)}  (${day(v.createdAt)}, ${REVIEW_STATUS[v.status] ?? clean(v.status)})`,
      `    ${clean(v.reviewer) || 'Névtelen'}: ${cut(clean(v.text) || '(nincs szöveg)', 300)}`,
    ]), '',
    ...(r.found > r.reviews.length ? [`${r.found} találatból ${r.reviews.length} látszik. Több: --limit 100, vagy ${REVIEWS_PAGE}`] : []),
    ...(r.notChecked ? [`Csak a legutóbbi ${r.read} értékelést néztük meg.`] : []),
    `Megjelenítés vagy elrejtés: ${REVIEWS_PAGE}`,
  ]
}

export function registerReturnsCommands(program: Command, opts: HttpOptions): void {
  program.command('returns')
    .description('Visszaküldési és elállási kérések, a legújabb elöl. Dönteni a weboldalon lehet')
    .addOption(new Option('--status <állapot>', 'csak ez az állapot').choices(Object.keys(RETURN_STATUS)))
    .option('--limit <n>', `ennyi sor (legfeljebb ${PAGE})`, '20')
    .action(async (o: { status?: string; limit: string }, cmd: Command) => {
      const limit = range(o.limit, '--limit', PAGE, wantsJson(cmd))
      await answer(cmd, opts, () => loadReturns(o.status, limit, opts), (r) => returnLines(r, o.status))
    })

  program.command('reviews')
    .description('A vevőid termékértékelései, a legújabb elöl. A megjelenítésükről a weboldalon dönthetsz')
    .addOption(new Option('--status <állapot>', 'pending = döntésre vár, approved = látható, rejected = elrejtve').choices(Object.keys(REVIEW_STATUS)))
    .option('--max-rating <csillag>', 'legfeljebb ennyi csillag (1–5): a panaszokhoz 2')
    .option('--limit <n>', 'ennyi értékelés (legfeljebb 100)', '20')
    .action(async (o: { status?: string; maxRating?: string; limit: string }, cmd: Command) => {
      const json = wantsJson(cmd)
      const limit = range(o.limit, '--limit', 100, json)
      const maxRating = o.maxRating === undefined ? undefined : range(o.maxRating, '--max-rating', 5, json)
      await answer(cmd, opts, () => mcpJson<Reviews>('haszno_list_reviews', { status: o.status, maxRating, limit }, opts), reviewLines)
    })
}
