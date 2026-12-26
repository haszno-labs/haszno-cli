/**
 * CLI commands — the shop's connected webshops and their product texts.
 *
 *   haszno stores [--period 7|30|90|365]            every store in one table (tool haszno_stores_overview)
 *   haszno stores show <id>                         one store (GET /api/shop-connections/:id, …/commerce, …/google-ranks)
 *   haszno stores diagnose [id]                      why the sales changed (store-diagnose.ts)
 *   haszno stores texts list <storeId>              products with SEO scores
 *   haszno stores texts show <storeId> <productId>  the live texts and their textsVersion
 *   haszno stores texts save <storeId> <productId>  preview; saves into the live shop only with --yes
 *   haszno stores texts bulk …                      up to 50 products at once (store-texts-bulk.ts)
 *
 * The overview and the texts come from the hosted MCP tools: the attention codes, the cleaning of a text and the
 * conflict check stay in one place, and a code this version does not know is printed as it is.
 * Facts only: missing revenue is not 0, Google place 0 = not among the first results, null = not measured.
 *
 * Exit codes: 0 success or preview, 1 server or conflict error, 2 bad input.
 */
import { readFileSync } from 'node:fs'
import type { Command } from 'commander'
import { failCli } from '../client/cli-error.js'
import { HasznoApiError } from '../client/error.js'
import { get, type HttpOptions } from '../client/http.js'
import { McpToolError } from '../client/mcp.js'
import { mcpJson, NEEDS_WRITE_KEY } from '../client/mcp-json.js'
import { parseWhole } from '../client/numbers.js'
import { answer, clean, cut, table, wantsJson, whole } from '../client/text.js'
import { shellQuote } from '../client/did-you-mean.js'
import { registerStoreDiagnose } from './store-diagnose.js'
import { registerBulkTexts } from './store-texts-bulk.js'

type Money = Record<string, number> | null
interface Place { keyword: string; volume: number | null; position?: number }
interface Overview {
  periodDays: number
  omittedStores: number
  stores: {
    connectionId: number; name: string; domain: string | null; platform: string; status: string
    sales: { state: string; unit?: string; orders?: number | null; previousOrders?: number | null; changePct?: number | null; revenue?: Money; generatedAt?: string }
    google: { top3: number; top10: number; measured: number; measuredOn: string | null } | null
    googleState?: string
    attention: string[]
  }[]
}
interface Connection { id: number; name: string; domain: string | null; platform: string; status: string; lastError: string | null }
interface Commerce {
  state: string; unit?: string; hasRevenue?: boolean; generatedAt?: string; refreshFailed?: boolean
  stats?: { orderCount?: number; prevOrderCount?: number }
  revenueByCurrency?: Money; prevRevenueByCurrency?: Money
  daily?: { day: string; orders: number }[]
  topProducts?: { title: string; sku: string | null; quantity: number }[]
}
interface Ranks { days: string[]; depth: number; keywords: { keyword: string; volume: number | null; positions: (number | null)[] }[]; tracked?: string[] }
interface TextList {
  sync: { syncedAt: string | null; error: string | null; running: boolean }
  summary: { total: number; good: number; ok: number; bad: number; none: number; average: number | null }
  total: number; page: number; pages: number
  items: { id: number; title: string; score: number | null; keywords: string[]; suggestion: string | null; seoTitle: string | null; seoDescription: string | null }[]
}
interface Texts { description: string; format: string; seoTitle: string | null; seoDescription: string | null; notEditable?: { description?: string; seo?: string }; previous?: { savedAt: string } | null }
interface TextDetail {
  product: { id: number; title: string; url: string | null }
  texts: Texts
  textsVersion: string
  seo: { keywords: { keyword: string; score: number; checks: { id: string; status: string }[] }[]; suggestion: string | null }
}
interface Preview { undoable?: boolean; format: string; changes: Record<string, { before: string | null; after: string | null; length: number }> }

const PERIODS = ['7', '30', '90', '365']
const BANDS = ['all', 'good', 'ok', 'bad', 'none']
const SORTS = ['name', 'score-asc', 'score-desc']

const ATTENTION: Record<string, string> = {
  not_connected: 'nincs bekötve',
  connection_error: 'hiba a bekötésben',
  sales_not_available: 'a forgalma most nem olvasható',
  sales_outdated: 'csak régebbi forgalmi adata van',
  orders_stopped: 'szokatlanul rég nem jött rendelés',
  no_orders: 'nem volt rendelés',
  orders_halved_or_worse: 'legalább a felére esett',
  orders_down: 'kevesebb a rendelés',
  revenue_down: 'kisebb a bevétel',
  order_sync_error: 'hibás a rendelések átvétele',
}
const STATE: Record<string, string> = {
  'not-connected': 'nincs bekötve', unsupported: 'ennél a platformnál nem mérhető', unavailable: 'most nem elérhető', 'too-many': 'túl sok rendelés, válassz rövidebb időszakot',
}
const FIELD: Record<string, string> = { description: 'Leírás', seoTitle: 'SEO-cím', seoDescription: 'Meta leírás' }
/** The checks of api/src/seo/product-score.ts, as something to do. */
const CHECK: Record<string, string> = {
  'kw-title': 'a kulcsszó legyen a címben', 'kw-title-start': 'a kulcsszó a cím elején legyen', 'kw-description': 'a kulcsszó legyen a meta leírás elején',
  'kw-url': 'a kulcsszó legyen a termék címében (URL)', 'kw-intro': 'a kulcsszó legyen a leírás elején', 'kw-content': 'a kulcsszó legyen a leírásban',
  'kw-density': 'a kulcsszó gyakorisága a leírásban', 'kw-unique': 'más termék is ezt a kulcsszót használja', 'content-length': 'a leírás hossza',
  'title-length': 'a SEO-cím hossza', 'description-length': 'a meta leírás hossza', paragraphs: 'a bekezdések hossza', images: 'a képek száma',
}
const NOT_EDITABLE: Record<string, string> = {
  page_builder: 'A leírást az Elementor jeleníti meg, ott lehet átírni.',
  no_seo_plugin: 'A boltban nincs támogatott SEO-bővítmény (Yoast SEO, Rank Math vagy SEOPress), ezért a SEO-szövegek nem menthetők.',
  no_write_scope: 'A Shopify-kulcs nem írhat termékeket: adj neki write_products jogot a Shopify-ban.',
}

/** null = the site tells no amounts, which is not 0; an empty object = nothing was sold. */
const inCurrency = (amount: number, currency: string) => (currency === 'HUF' ? `${whole(amount)} Ft`
  : `${amount.toLocaleString('hu-HU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${clean(currency)}`)
const money = (value: Money | undefined) => {
  if (!value) return 'nincs adat'
  const parts = Object.entries(value).map(([currency, amount]) => inCurrency(amount, currency))
  return parts.join(' + ') || '0'
}
const count = (n: number | null | undefined) => (n == null ? '–' : whole(n))
const change = (pct: number | null | undefined) => (pct == null ? '–' : `${pct > 0 ? '+' : ''}${pct}%`)
const UNIT: Record<string, string> = { order: 'rendelés', booking: 'foglalás', appointment: 'időpont' }
const unitName = (unit = 'order') => UNIT[unit] ?? clean(unit)

function idOf(value: string, name: string, json: boolean): number {
  const id = parseWhole(value)
  if (!(id > 0 && id <= 2_147_483_647)) failCli(`Érvénytelen ${name}: "${value}". Az azonosítót így kapod meg: haszno stores`, 2, { json })
  return id
}

function choice(value: string | undefined, flag: string, allowed: string[], json: boolean): void {
  if (value !== undefined && !allowed.includes(value)) failCli(`Érvénytelen ${flag} érték: "${value}". Lehetséges értékek: ${allowed.join(', ')}`, 2, { json })
}

const textsNeedWriteKey = () => new HasznoApiError(
  403, 'A termékszövegek átírásához írási (write) jogú kulcs kell, az előnézethez is. Ez a kulcs csak olvashat.', 'forbidden',
)

function toolError(error: unknown): unknown {
  if (error instanceof HasznoApiError && error.message === NEEDS_WRITE_KEY) return textsNeedWriteKey()
  if (!(error instanceof McpToolError)) return error
  if (/changed in the store since/.test(error.message)) {
    return new HasznoApiError(409, 'A termék szövegei megváltoztak a boltban, mióta beolvastad őket. Nem mentettünk semmit.', 'texts_changed')
  }
  // The server offers the writing tool only to a key that may write, the preview included.
  if (/^(?:MCP error -32602: )?Tool haszno_store_update_product_texts (?:not found|disabled)/.test(error.message)) {
    return textsNeedWriteKey()
  }
  return error
}

async function tool<T>(name: string, args: Record<string, unknown>, opts: HttpOptions): Promise<T> {
  try {
    return await mcpJson<T>(name, args, opts)
  } catch (error) {
    throw toolError(error)
  }
}

/** A text given inline, as @file, or as - (standard input). */
export function textArg(value: string): string {
  const source = value === '-' ? 0 : value.startsWith('@') ? value.slice(1) : null
  if (source === null) return value
  try {
    // The line break that editors put at the end of a file is no part of the text.
    return readFileSync(source, 'utf8').replace(/\r?\n$/, '')
  } catch {
    return failCli(`Nem olvasható: ${source === 0 ? 'szabványos bemenet' : source}`, 2)
  }
}

const quote = (text: string | null | undefined, max: number) => {
  // The line breaks stay visible; nothing else of the shop's text can steer the terminal.
  const lines = (text ?? '').split(/\r?\n/).map(clean).join('\n').trim()
  return lines ? cut(lines, max) : '(üres)'
}

const lengthNote = (field: string, length: number) =>
  field === 'seoTitle' && length > 60 ? `${length} karakter, a Google 60 körül levágja`
    : field === 'seoDescription' && length > 0 && (length < 120 || length > 160) ? `${length} karakter, 120–160 a jó`
      : `${length} karakter`

function overviewLines({ stores, periodDays, omittedStores }: Overview): string[] {
  if (!stores.length) return ['Még nincs bekötött webshopod.', 'Bekötés: https://haszno.com/app/bekotesek']
  const lines = [
    `Bekötött boltok, utolsó ${periodDays} nap (az előző ${periodDays} naphoz képest)`, '',
    ...table(['ID', 'Bolt', 'Rendelés', 'Előző', 'Változás', 'Bevétel', 'Google (top 3 / top 10)', 'Figyelmet kér'], stores.map((s) => [
      String(s.connectionId), cut(clean(s.name) || clean(s.domain), 32),
      s.sales.state === 'ready' ? `${count(s.sales.orders)}${s.sales.unit && s.sales.unit !== 'order' ? ` ${unitName(s.sales.unit)}` : ''}` : '–',
      s.sales.state === 'ready' ? count(s.sales.previousOrders) : '–', change(s.sales.changePct),
      s.sales.state === 'ready' ? money(s.sales.revenue) : '–',
      s.google ? `${s.google.top3} / ${s.google.top10} (${s.google.measured} mérve)` : s.googleState === 'not_available' ? 'nem olvasható' : 'nincs mérés',
      s.attention.map((code) => ATTENTION[code] ?? clean(code)).join(', ') || '–',
    ])), '',
  ]
  // An old read is no answer about this period: its figures stay out of the table.
  for (const s of stores) if (s.sales.state === 'stale') lines.push(`${clean(s.name)}: a bolt most nem olvasható, az utolsó adat ${clean(s.sales.generatedAt).slice(0, 10) || 'régebbi'}. Próbáld újra egy perc múlva.`)
  if (omittedStores) lines.push(`További ${omittedStores} bolt nem fért ide: haszno connections list`)
  if (stores.some((s) => s.attention.length)) lines.push('A visszaesés oka lehet szezon, hiba vagy hiányzó adat: előbb nézd meg a tényeket: haszno stores diagnose <id>')
  lines.push(`Egy bolt részletei: haszno stores show ${(stores.find((s) => s.attention.length) ?? stores[0]!).connectionId}`)
  return lines
}

function salesLines(sales: Commerce | { error: string }, period: string): string[] {
  if ('error' in sales) return [`Forgalom: nem olvasható (${clean(sales.error)})`]
  if (sales.state !== 'ready') return [`Forgalom: ${STATE[sales.state] ?? clean(sales.state)}`]
  const orders = sales.stats?.orderCount
  const before = sales.stats?.prevOrderCount
  const pct = orders != null && before ? Math.round(((orders - before) / before) * 100) : null
  const last = sales.daily?.filter((d) => d.orders > 0).at(-1)?.day
  return [
    `Forgalom, utolsó ${period} nap`,
    `  ${unitName(sales.unit)}: ${count(orders)} (előző időszak: ${count(before)}, változás: ${change(pct)})`,
    // A site without prices (appointments) has no revenue figure: that is not 0.
    sales.hasRevenue === false ? '  bevétel: nincs adat (az oldal nem ad árat)' : `  bevétel: ${money(sales.revenueByCurrency)} (előző időszak: ${money(sales.prevRevenueByCurrency)})`,
    ...(last ? [`  utolsó nap vagy hónap, amelyen volt: ${clean(last)}`] : []),
    ...(sales.topProducts?.length ? ['', 'Legkelendőbb termékek', ...sales.topProducts.slice(0, 5).map((p) => `  ${whole(p.quantity)} db  ${cut(clean(p.title), 70)}`)] : []),
    ...(sales.refreshFailed ? ['', `Régebbi adat (${clean(sales.generatedAt)}): a bolt most nem válaszolt.`] : []),
  ]
}

function rankLines(ranks: Ranks | { error: string }): string[] {
  if ('error' in ranks) return [`Google-helyezések: nem olvashatók (${clean(ranks.error)})`]
  const rows = ranks.keywords.map((k): Place => ({ keyword: k.keyword, volume: k.volume, position: k.positions.filter((p) => p !== null).at(-1) ?? undefined }))
  if (!rows.length) return [ranks.tracked?.length ? 'Google-helyezések: az első heti mérés még hátravan.' : 'Google-helyezések: ez a bolt még nem követ keresést. Beállítás: https://haszno.com/app/bekotesek']
  // Best place first, then not found, then not measured.
  const order = (p: number | undefined) => (p === undefined ? 1e6 : p === 0 ? 1e5 : p)
  return [
    `Google-helyezések (utolsó mérés: ${clean(ranks.days.at(-1))})`,
    ...table(['Keresés', 'Havi keresés', 'Helyezés'], rows.sort((a, b) => order(a.position) - order(b.position)).map((r) => [
      cut(clean(r.keyword), 50), count(r.volume), r.position === undefined ? 'nincs mérve' : r.position === 0 ? `nincs az első ${ranks.depth} között` : `${r.position}.`,
    ])).map((line) => `  ${line}`),
  ]
}

function listLines(list: TextList, storeId: number, filtered: boolean): string[] {
  const sync = `haszno api post /api/shop-connections/${storeId}/products/sync --yes`
  if (!list.sync.syncedAt) {
    return list.sync.running ? ['A termékek beolvasása még tart. Próbáld újra egy perc múlva.']
      : [`A Haszno még nem olvasta be ennek a boltnak a termékeit.${list.sync.error ? ` Hiba: ${clean(list.sync.error)}` : ''}`,
        `Beolvasás (a bolt nem változik, utána óránként frissül): ${sync}`]
  }
  const { summary: s } = list
  if (!list.items.length) {
    return [filtered ? 'Nincs a szűrésnek megfelelő termék.' : 'Ebben a boltban nincs közzétett termék.', ...(filtered ? [`Minden termék: haszno stores texts list ${storeId}`] : [])]
  }
  return [
    `${s.total} termék, átlagpontszám: ${s.average ?? '–'} (jó: ${s.good}, közepes: ${s.ok}, gyenge: ${s.bad}, nincs kulcsszó: ${s.none})`, '',
    ...table(['ID', 'Pont', 'Termék', 'Kulcsszó', 'SEO-cím', 'Meta leírás'], list.items.map((p) => [
      String(p.id), p.score === null ? '–' : String(p.score), cut(clean(p.title), 45),
      cut(clean(p.keywords[0]) || (p.suggestion ? `(javaslat: ${clean(p.suggestion)})` : '–'), 40), p.seoTitle ? 'van' : 'nincs', p.seoDescription ? 'van' : 'nincs',
    ])), '',
    `${list.page}/${list.pages}. oldal, ${list.total} találat${list.page < list.pages ? ` (tovább: --page ${list.page + 1})` : ''}`,
    ...(list.sync.error ? [`Az utolsó beolvasás nem sikerült: ${clean(list.sync.error)}`] : []),
    `Egy termék szövegei: haszno stores texts show ${storeId} ${list.items[0]!.id}`,
  ]
}

function detailLines({ product, texts, textsVersion, seo }: TextDetail, storeId: number): string[] {
  const blocked = Object.values(texts.notEditable ?? {}).map((why) => NOT_EDITABLE[why] ?? clean(why))
  return [
    `#${product.id}  ${clean(product.title)}`, ...(product.url ? [clean(product.url)] : []), '',
    `SEO-cím (${texts.seoTitle?.length ?? 0} karakter): ${quote(texts.seoTitle, 300)}`,
    `Meta leírás (${texts.seoDescription?.length ?? 0} karakter): ${quote(texts.seoDescription, 600)}`,
    `Leírás (${texts.format === 'html' ? 'HTML' : 'egyszerű szöveg'}, ${texts.description.length} karakter; a teljes szöveg: --json):`,
    quote(texts.description, 1500), '',
    ...(seo.keywords.length ? seo.keywords.flatMap((k) => {
      const missing = k.checks.filter((c) => c.status !== 'pass').map((c) => CHECK[c.id] ?? clean(c.id))
      return [`Kulcsszó: ${clean(k.keyword)}, pontszám: ${k.score}`, ...(missing.length ? [`  Javítható: ${missing.join('; ')}`] : [])]
    })
      : [`Nincs kulcsszó, ezért nincs pontszám.${seo.suggestion ? ` Javaslat: ${clean(seo.suggestion)}` : ''}`]),
    ...blocked,
    `textsVersion: ${clean(textsVersion)}`,
    `Átírás előnézettel: haszno stores texts save ${storeId} ${product.id} --texts-version ${clean(textsVersion)} --seo-title "…"`,
  ]
}

interface SaveOptions { description?: string; seoTitle?: string; seoDescription?: string; clearSeoTitle?: boolean; clearSeoDescription?: boolean; textsVersion?: string; yes?: boolean }

export function registerStoresCommands(program: Command, opts: HttpOptions): void {
  const run = <T>(cmd: Command, load: () => Promise<T>, lines: (value: T) => string[]) => answer(cmd, opts, load, lines,
    (error) => (error instanceof HasznoApiError && error.code === 'texts_changed' ? 'Olvasd be újra: haszno stores texts show <storeId> <productId>' : undefined))

  const stores = program.command('stores')
    .description('Az összes bekötött webshopod egyben: forgalom, változás, Google-helyezések, mi kér figyelmet')
    .option('--period <nap>', `időszak napokban (${PERIODS.join(', ')}), az előző ugyanilyen időszakhoz mérve`, '30')
    .action(async (o: { period: string }, cmd: Command) => {
      // With an action of its own, Commander would silently ignore a mistyped subcommand.
      if (cmd.args.length) (cmd as unknown as { unknownCommand(): never }).unknownCommand()
      choice(o.period, '--period', PERIODS, wantsJson(cmd))
      await run(cmd, () => tool<Overview>('haszno_stores_overview', { period: o.period }, opts), overviewLines)
    })

  stores.command('show <id>')
    .description('Egy bolt: rendelések, bevétel, legkelendőbb termékek és minden mért Google-helyezés')
    .option('--period <nap>', `időszak napokban (${PERIODS.join(', ')})`)
    .action(async (value: string, _o: object, cmd: Command) => {
      const json = wantsJson(cmd)
      const { period } = cmd.optsWithGlobals<{ period: string }>()
      const id = idOf(value, 'boltazonosító', json)
      choice(period, '--period', PERIODS, json)
      const root = `/api/shop-connections/${id}`
      // Sales or places that cannot be read must not hide the rest.
      const part = <T>(path: string) => get<T>(`${root}/${path}`, opts).catch((error: unknown) => ({ error: error instanceof Error ? error.message : String(error) }))
      await run(cmd, async () => {
        // First alone: an unknown id or a refused key ends the command.
        const { name, domain, platform, status, lastError } = await get<Connection>(root, opts)
        const [sales, google] = await Promise.all([part<Commerce>(`commerce?period=${period}`), part<Ranks>('google-ranks')])
        return { connectionId: id, name, domain, platform, status, lastError, periodDays: Number(period), sales, google }
      }, (s) => [
        `#${s.connectionId}  ${clean(s.name)}${s.domain ? `  (${clean(s.domain)}, ${clean(s.platform)})` : ''}`,
        ...(s.status !== 'kapcsolva' ? [`Állapot: ${clean(s.status)}. Fejezd be a bekötést: https://haszno.com/app/bekotesek`] : []),
        ...(s.lastError ? [`Hiba a bekötésben: ${clean(s.lastError)}`] : []),
        '', ...salesLines(s.sales, period), '', ...rankLines(s.google), '',
        `Termékszövegek és SEO-pontszámok: haszno stores texts list ${id}`,
      ])
    })

  registerStoreDiagnose(stores, opts, {
    id: (value, cmd) => idOf(value, 'boltazonosító', wantsJson(cmd)),
    period: (value, cmd) => choice(value, '--period', ['7', '30'], wantsJson(cmd)),
  })

  const texts = stores.command('texts').description('Egy bekötött Medusa-, WooCommerce- vagy Shopify-bolt termékszövegei: SEO-pontszám, olvasás, átírás')

  texts.command('list <storeId>')
    .description('A bolt termékei SEO-pontszámmal, oldalanként 25')
    .option('--q <szöveg>', 'keresés a termék nevében és cikkszámában')
    .option('--band <sáv>', `pontszám: ${BANDS.join(', ')} (none = nincs kulcsszó)`)
    .option('--sort <sorrend>', `sorrend: ${SORTS.join(', ')}`)
    .option('--page <n>', 'oldalszám')
    .action(async (value: string, o: { q?: string; band?: string; sort?: string; page?: string }, cmd: Command) => {
      const json = wantsJson(cmd)
      const connectionId = idOf(value, 'boltazonosító', json)
      choice(o.band, '--band', BANDS, json)
      choice(o.sort, '--sort', SORTS, json)
      const page = o.page === undefined ? undefined : parseWhole(o.page)
      if (page !== undefined && !(page >= 1 && page <= 100_000)) failCli(`Érvénytelen --page érték: "${o.page}".`, 2, { json })
      await run(cmd, () => tool<TextList>('haszno_store_list_products', { connectionId, q: o.q, band: o.band, sort: o.sort, page }, opts),
        (list) => listLines(list, connectionId, Boolean(o.q) || (o.band !== undefined && o.band !== 'all')))
    })

  texts.command('show <storeId> <productId>')
    .description('Egy termék élő szövegei a boltból, SEO-pontszám és a mentéshez kellő textsVersion')
    .action(async (store: string, product: string, _o: object, cmd: Command) => {
      const json = wantsJson(cmd)
      const connectionId = idOf(store, 'boltazonosító', json)
      const productId = idOf(product, 'termékazonosító', json)
      await run(cmd, () => tool<TextDetail>('haszno_store_get_product', { connectionId, productId }, opts), (detail) => detailLines(detail, connectionId))
    })

  texts.command('save <storeId> <productId>')
    .description('Átírt szövegek mentése az élő boltba. Alapból csak előnézet; mentés: --yes és --texts-version. Az előnézethez is írási (write) jogú kulcs kell')
    .option('--description <szöveg>', 'új leírás: szöveg, @fájl vagy - (szabványos bemenet)')
    .option('--seo-title <szöveg>', 'új SEO-cím (legfeljebb 60 karakter a jó)')
    .option('--seo-description <szöveg>', 'új meta leírás (120–160 karakter a jó)')
    .option('--clear-seo-title', 'a SEO-cím törlése: a bolt a saját alapértékét használja')
    .option('--clear-seo-description', 'a meta leírás törlése')
    .option('--texts-version <verzió>', 'a beolvasott szövegek verziója (textsVersion); eltérésnél nem ment')
    .option('--yes', 'mentés az élő boltba; a tulajdonos jóváhagyása után')
    .action(async (store: string, product: string, o: SaveOptions, cmd: Command) => {
      const json = wantsJson(cmd)
      const connectionId = idOf(store, 'boltazonosító', json)
      const productId = idOf(product, 'termékazonosító', json)
      if ((o.seoTitle !== undefined && o.clearSeoTitle) || (o.seoDescription !== undefined && o.clearSeoDescription)) {
        failCli('Egy szöveget egyszerre nem lehet átírni és törölni.', 2, { json })
      }
      const wanted = {
        ...(o.description !== undefined && { description: textArg(o.description) }),
        ...(o.clearSeoTitle ? { seoTitle: null } : o.seoTitle !== undefined && { seoTitle: o.seoTitle }),
        ...(o.clearSeoDescription ? { seoDescription: null } : o.seoDescription !== undefined && { seoDescription: o.seoDescription }),
      }
      if (!Object.keys(wanted).length) failCli('Nincs mit menteni: add meg a --description, --seo-title vagy --seo-description kapcsolót.', 2, { json })
      if (Object.values(wanted).some((text) => text !== null && !text.trim())) {
        failCli('Az új szöveg üres. SEO-szöveg törlése: --clear-seo-title vagy --clear-seo-description.', 2, { json })
      }
      if (o.yes && !o.textsVersion) {
        failCli('A mentéshez add meg a --texts-version kapcsolót is: így nem írsz felül közben megváltozott szöveget. Az előnézet (--yes nélkül) kiírja.', 2, { json })
      }
      const save = <T>(textsVersion: string, confirm?: true) =>
        tool<T>('haszno_store_update_product_texts', { connectionId, productId, textsVersion, ...wanted, ...(confirm && { confirm }) }, opts)
      if (o.yes) {
        return run(cmd, () => save<{ saved: true; textsVersion: string }>(o.textsVersion!, true), (saved) => [
          `Mentve, a boltban már ez látszik (${Object.keys(wanted).map((field) => FIELD[field]).join(', ')}).`,
          `Új textsVersion: ${clean(saved.textsVersion)}`,
          `Az előző szövegek: haszno stores texts show ${connectionId} ${productId} --json  (texts.previous)`,
        ])
      }
      await run(cmd, async () => {
        const textsVersion = o.textsVersion ?? (await tool<TextDetail>('haszno_store_get_product', { connectionId, productId }, opts)).textsVersion
        return { ...await save<Preview>(textsVersion), textsVersion }
      }, (preview) => [
        'ELŐNÉZET, nem mentettünk semmit.', '',
        ...Object.entries(preview.changes).flatMap(([field, { before, after, length }]) => [
          `${FIELD[field] ?? clean(field)} (${lengthNote(field, length)})`, '  Most:', quote(before, 1500), '  Új:', quote(after, 5000), '',
        ]),
        ...(preview.undoable === false ? ['Figyelem: a mostani leírás később nem állítható vissza a Hasznóból. Mentsd el előtte.'] : []),
        // Standard input is spent by now, so the command cannot simply be repeated.
        ...(o.description === '-' ? [`Mentés: futtasd újra ugyanezt a szöveggel, és tedd hozzá: --texts-version ${shellQuote(preview.textsVersion)} --yes`]
          : [`Mentés: futtasd újra ugyanezt, és tedd hozzá: ${o.textsVersion ? '' : `--texts-version ${shellQuote(preview.textsVersion)} `}--yes`]),
      ])
    })

  registerBulkTexts(texts, opts, { tool, idOf })
}
