/**
 * CLI commands — what waits for the merchant (read-only).
 *
 *   haszno today      — the most urgent to-dos of every connected store and of Haszno itself (tool haszno_today)
 *   haszno approvals  — what waits for the owner's yes or no, each with its link (tool haszno_list_approvals)
 *
 * Deciding stays on the web page: an approval belongs to the signed-in owner, not to a key.
 * A source that could not be read is unknown, never „nothing waits”.
 */
import type { Command } from 'commander'
import type { HttpOptions } from '../client/http.js'
import { mcpJson } from '../client/mcp-json.js'
import { answer, clean, cut, whole } from '../client/text.js'
import { localDateTime } from '../client/time.js'

const SITE = 'https://haszno.com'
/** The server reads every store live. */
const SLOW_MS = 120_000

interface TodoStore { connectionId: number; name: string; orders?: number; previousOrders?: number; daysWithoutOrders?: number; revenueChangePct?: unknown }
interface Today {
  calm: boolean
  todos: { code: string; count: number | string; reason: string; stores?: TodoStore[]; next?: { tool?: string; page?: string } }[]
  more: string[]
  notChecked: { source: string; why: string; stores?: { name: string }[] }[]
}

/** `run`: the command that goes on; it may use the first store named in the to-do. */
const TODO: Record<string, { title: string; text: string; run?: (store?: TodoStore) => string }> = {
  orders_waiting_for_approval: { title: 'Jóváhagyásra váró rendelés', text: 'Amíg nem döntesz, nem mennek tovább a beszállítóhoz.' },
  agent_calls_waiting: { title: 'AI-ügynök kérése vár rád', text: 'Nagy hatású műveletek: egyik sem fut le, amíg jóvá nem hagyod.', run: () => 'haszno approvals' },
  agent_steps_waiting: { title: 'AI-ügynök termékjavaslata vár rád', text: 'A döntésedig nem változik semmi.', run: () => 'haszno approvals' },
  late_dispatches: { title: 'Késő feladás', text: 'A beszállító nem adta fel időben ezeket a rendeléseket.', run: () => 'haszno orders late' },
  returns_waiting: { title: 'Elbírálásra váró visszaküldés', text: 'Ezekről a visszaküldési kérésekről még senki nem döntött.', run: () => 'haszno returns --status pending' },
  products_running_out: { title: 'Hamarosan elfogyó termék', text: 'Előbb fogynak el, mint ahogy az új szállítmány megérkezne.', run: () => 'haszno restock --list soon' },
  price_proposals_waiting: { title: 'Döntésre váró árjavaslat', text: 'A döntésedig a régi ár marad.', run: () => 'haszno proposals list' },
  store_connection_error: { title: 'Bolt, amelynek hibás a bekötése', text: 'Az árak, a készlet és a rendelések elavultak lehetnek. A hiba régi is lehet: teszteld a kapcsolatot.', run: () => 'haszno connections list' },
  orders_stopped: { title: 'Bolt, ahol elakadtak a rendelések', text: 'A megszokottnál régebb óta nem jött rendelés. Egy próbarendelésből kiderül, működik-e a pénztár.', run: diagnose },
  order_sync_error: { title: 'Bolt, ahol hibás a rendelések átvétele', text: 'Hiányozhatnak rendelések a Hasznóból.', run: () => 'haszno connections list' },
  sales_dropped: { title: 'Bolt, ahol visszaesett a rendelések száma', text: 'Jóval kevesebb rendelés jött, mint az előző 7 napban. Lehet szezon, hiba vagy hiányzó adat is.', run: diagnose },
  revenue_dropped: { title: 'Bolt, ahol visszaesett a bevétel', text: 'Jóval kisebb a bevétel, mint az előző 7 napban, pedig a rendelések száma nem esett ennyire.', run: diagnose },
  store_setup_unfinished: { title: 'Félbehagyott boltbekötés', text: 'Elkezdted a bekötést, de még nincs kész.' },
  haszno_orders_dropped: { title: 'Visszaesett a rendelések száma a Hasznóban, az utolsó 7 napban', text: 'Az elakadt rendelésátvétel is így látszik.', run: () => 'haszno orders list' },
}
function diagnose(store?: TodoStore) { return `haszno stores diagnose${store ? ` ${store.connectionId}` : ''}` }

const SOURCE: Record<string, string> = {
  'orders waiting for approval': 'jóváhagyásra váró rendelések', 'requests of agents': 'AI-ügynökök kérései', 'late dispatches': 'késő feladások', returns: 'visszaküldések',
  'products running out': 'fogyó termékek', 'price proposals': 'árjavaslatok', 'orders in Haszno': 'rendelések a Hasznóban', 'connected stores': 'bekötött boltok',
  'sales of stores': 'boltok forgalma', 'further stores': 'további boltok',
}

const storeLine = (s: TodoStore) => `   - ${clean(s.name)} (#${s.connectionId})${s.orders != null ? `: ${s.orders} rendelés, előtte ${s.previousOrders ?? '–'}` : ''}${
  s.daysWithoutOrders != null ? `: ${s.daysWithoutOrders} napja nincs rendelés` : ''}`

/** The age stands only in the server's sentence. */
function oldest(reason: string): string {
  const days = /The oldest is (\d+) days? old/.exec(reason)?.[1]
  return days ? ` A legrégebbi ${days} napos.` : ''
}

export function todayLines({ calm, todos, more, notChecked }: Today): string[] {
  const lines = todos.flatMap(({ code, count, reason, stores, next }, i) => {
    const known = Object.hasOwn(TODO, code) ? TODO[code] : undefined
    const goOn = [known?.run?.(stores?.[0]), next?.page?.startsWith('/') ? `${SITE}${clean(next.page)}` : undefined].filter(Boolean)
    return [
      `${i + 1}. ${known?.title ?? clean(code)}: ${clean(count)}`, `   ${known ? known.text + oldest(reason) : clean(reason)}`,
      ...(stores ?? []).map(storeLine), ...(goOn.length ? [`   → ${goOn.join('  vagy  ')}`] : []), '',
    ]
  })
  if (more.length) lines.push(`Ezek is várnak még: ${more.map((code) => (Object.hasOwn(TODO, code) ? TODO[code]!.title.toLowerCase() : clean(code))).join(', ')}.`, '')
  if (calm) lines.push('Ma nincs teendőd: minden forrást megnéztünk, és semmi nem vár.')
  else if (!todos.length) lines.push('A beolvasott forrásokban nincs teendő, de nem mindent sikerült megnézni.')
  if (notChecked.length) {
    lines.push('Ezt nem sikerült megnézni, itt lehet még teendő:', ...notChecked.map((n) =>
      `  - ${SOURCE[n.source] ?? clean(n.source)}${n.stores?.length ? ` (${n.stores.map((s) => clean(s.name)).join(', ')})` : ''}: ${clean(n.why)}`))
  }
  lines.push('A bekötött boltok saját fogyó termékei: https://haszno.com/app/utanrendeles')
  return lines
}

interface Waiting<T> { total: number; items: T[] }
interface Approvals {
  shop: { id: number; name: string } | null; page: string; total: number
  apiCalls: Waiting<{ id: number; approvalUrl: string; method: string; path: string; site: string | null; query: unknown; body: unknown; risk?: string | null; expiresAt: string | null }>
  actions: Waiting<{ id: number; type: string; product: string | null; reason: string | null; oldPriceGross: number | null; newPriceGross: number | null }>
  priceProposals: Waiting<{ id: number; product: string | null; oldPriceGross: number | null; proposedPriceGross: number | null; reason: string | null; source: string | null }>
  orders: { total: number } | null
}

const price = (from: number | null, to: number | null) => (to == null ? '' : `  ${from == null ? '' : `${whole(from)} Ft → `}${whole(to)} Ft`)
const why = (reason: string | null) => (clean(reason) ? [`      ${cut(clean(reason), 200)}`] : [])

function approvalLines(a: Approvals): string[] {
  const shop = clean(a.shop?.name) || 'ez a bolt'
  if (!a.total) return [`Semmi nem vár jóváhagyásra (${shop}). Egy másik webshopcsoportodnak saját listája van.`]
  const part = <T>(title: string, { total, items }: Waiting<T>, lines: (item: T) => string[]) => (total
    ? ['', `${title}: ${total}`, ...items.flatMap(lines), ...(total > items.length ? [`  … és még ${total - items.length}`] : [])] : [])
  return [
    `Jóváhagyásra vár: ${a.total} (${shop})`,
    ...part('AI-ügynökök kérései', a.apiCalls, (c) => [
      `  ${clean(c.method)} ${clean(c.path)}${c.method === 'DELETE' ? '  FIGYELEM: törlés' : ''}`,
      `      Oldal: ${clean(c.site) || 'nem állapítható meg biztosan'}${c.expiresAt ? `; lejár: ${localDateTime(new Date(c.expiresAt))}` : ''}`,
      ...(clean(c.risk) ? [`      ${cut(clean(c.risk), 200)}`] : []),
      ...[c.query, c.body].filter((v) => v != null).map((v) => `      ${cut(clean(typeof v === 'string' ? v : JSON.stringify(v)), 300)}`),
      `      ${clean(c.approvalUrl)}`,
    ]),
    ...part('AI-ügynökök termékjavaslatai', a.actions, (s) => [`  #${s.id}  ${clean(s.product) || clean(s.type)}${price(s.oldPriceGross, s.newPriceGross)}`, ...why(s.reason)]),
    ...part('Árjavaslatok', a.priceProposals, (p) => [`  #${p.id}  ${clean(p.product) || 'törölt termék'}${price(p.oldPriceGross, p.proposedPriceGross)}`, ...why(p.reason)]),
    '',
    a.orders ? `Jóváhagyásra váró rendelés: ${a.orders.total}${a.orders.total ? ` (${SITE}/app/rendelesek)` : ''}` : 'Jóváhagyásra váró rendelések: ezzel a kulccsal nem látszanak.',
    `Dönteni csak a weboldalon lehet, bejelentkezve: ${clean(a.page)}`,
  ]
}

export function registerTodayCommands(program: Command, opts: HttpOptions): void {
  program.command('today')
    .description('Mi a teendőd ma: a legfontosabb 5 dolog az összes bekötött boltodból és a Hasznóból')
    .action((_o: object, cmd: Command) => answer(cmd, opts, () => mcpJson<Today>('haszno_today', {}, { timeoutMs: SLOW_MS, ...opts }), todayLines))

  program.command('approvals')
    .description('Mi vár a jóváhagyásodra: AI-ügynökök kérései, árjavaslatok, rendelések, linkkel. Dönteni a weboldalon lehet')
    .action((_o: object, cmd: Command) => answer(cmd, opts, () => mcpJson<Approvals>('haszno_list_approvals', {}, opts), approvalLines))
}
