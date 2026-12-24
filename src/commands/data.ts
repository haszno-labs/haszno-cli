/**
 * CLI commands — SEO and market data (Haszno Data API, /api/data/v1/*).
 * Everything only reads, except `data watch add|remove|settings`.
 *
 *   haszno data keyword|results|related|trend|seasonality|history|first-place|ai-shops <keyword>
 *   haszno data domain|domain-keywords|backlinks|competitors|audit|company|ai-domain <domain>
 *   haszno data gap <domain> <competitor>
 *   haszno data prices|price-history|seen-prices <ean>
 *   haszno data shops-by-technology <technology>
 *   haszno data places <query>
 *   haszno data find <q>
 *   haszno data offers <ean|url>
 *   haszno data offers-bulk <ean...|->
 *   haszno data price-gaps
 *   haszno data usage
 *   haszno data watch list|events|add|remove|settings
 *
 * Exit codes: 0 OK, 1 runtime error (also when there is no measurement), 2 usage error.
 */
import type { Command } from 'commander'
import { failCli } from '../client/cli-error.js'
import { del, get, post, put, type HttpOptions } from '../client/http.js'

type Option = 'limit' | 'country' | 'days' | 'offset' | 'city' | 'category' | 'sort' | 'group'
interface DataCommand {
  name: string; args: string[]; path: string; cost: number | string; about: string; options?: Option[]; maxDays?: number; maxLimit?: number
  /** The items hold lists of their own: print each as a block. */
  blocks?: boolean
  /** Each call may cost many credits: a lost answer is not asked for again by itself. */
  once?: boolean
  /** Query of a command whose arguments are not sent under their own names. */
  query?: (values: unknown[], json: boolean, stdin: () => Promise<string>) => Record<string, string> | Promise<Record<string, string>>
}

/** Barcodes given as arguments or text, separated by spaces, commas or new lines. */
function barcodes(values: string[], max: number, json: boolean): string[] {
  const list = values.flatMap((v) => v.split(/[\s,;]+/)).filter(Boolean)
  if (!list.length || list.length > max) {
    return failCli(`1–${max} vonalkódot adj meg (most: ${list.length}).`, 2, { json, code: 'invalid_input' })
  }
  return list
}

const COMMANDS: DataCommand[] = [
  { name: 'keyword', args: ['keyword'], path: '/keywords/metrics/live', cost: 1, about: 'Kulcsszó nehézsége és becsült havi keresése' },
  { name: 'results', args: ['keyword'], path: '/serp/haszno-index/live', cost: 1, about: 'Mely boltok jelennek meg a kulcsszóra', options: ['limit', 'country'] },
  { name: 'related', args: ['keyword'], path: '/keywords/related/live', cost: 1, about: 'Kapcsolódó kulcsszavak', options: ['limit', 'country'] },
  { name: 'trend', args: ['keyword'], path: '/keywords/trends/live', cost: 1, about: 'Heti Google Trends-érdeklődés (arány, nem darabszám)' },
  { name: 'seasonality', args: ['keyword'], path: '/keywords/seasonality/live', cost: 1, about: 'Mikor keresik: havi átlagok' },
  { name: 'history', args: ['keyword'], path: '/serp/haszno-index/history', cost: 2, about: 'A kulcsszó napi rangsorai', options: ['days', 'country'], maxDays: 400 },
  { name: 'first-place', args: ['keyword'], path: '/serp/first-place/live', cost: 3, about: 'Ki az első most, és ki lehet az a következő napokban', options: ['days', 'country'], maxDays: 30 },
  { name: 'ai-shops', args: ['keyword'], path: '/ai/shops/live', cost: 1, about: 'Mely boltokat ajánlják az AI-asszisztensek a kulcsszóra', options: ['limit', 'country'] },
  { name: 'domain', args: ['domain'], path: '/domain/overview/live', cost: 1, about: 'Domain áttekintése: látogatottsági csoport, linkek, technológiák' },
  { name: 'domain-keywords', args: ['domain'], path: '/keywords/haszno-index/for-domain', cost: 1, about: 'Mely kulcsszavakra jelenik meg a domain', options: ['limit', 'country'] },
  { name: 'backlinks', args: ['domain'], path: '/domain/backlinks/live', cost: 2, about: 'A domainre hivatkozó oldalak', options: ['limit'] },
  { name: 'competitors', args: ['domain'], path: '/labs/competitors/live', cost: 2, about: 'Versenytársak a közös kulcsszavak alapján', options: ['limit', 'country'] },
  { name: 'gap', args: ['domain', 'competitor'], path: '/labs/keyword-gap/live', cost: 2, about: 'Amire a versenytárs megjelenik, a domain nem', options: ['limit', 'country'] },
  { name: 'audit', args: ['domain'], path: '/on-page/audit/live', cost: 2, about: 'Az utolsó kész SEO-ellenőrzés (újat nem indít)', options: ['limit'] },
  { name: 'company', args: ['domain'], path: '/company/profile/live', cost: 5, about: 'Egy cég teljes nyilvános képe', options: ['country'] },
  { name: 'ai-domain', args: ['domain'], path: '/ai/shops/for-domain', cost: 1, about: 'Mely kulcsszavakra ajánlják a domaint az AI-asszisztensek', options: ['limit', 'country'] },
  { name: 'prices', args: ['ean'], path: '/merchant/prices/live', cost: 1, about: 'Jelenlegi piaci árak vonalkód alapján' },
  { name: 'price-history', args: ['ean'], path: '/merchant/price-history/live', cost: 1, about: 'Korábbi piaci árak vonalkód alapján', options: ['days'], maxDays: 365 },
  { name: 'seen-prices', args: ['ean'], path: '/merchant/observed-prices/live', cost: 1, about: 'A katalóguson kívüli termékek boltonként utoljára látott ára' },
  { name: 'shops-by-technology', args: ['technology'], path: '/domain/by-technology/search', cost: 2, about: 'Boltok platform vagy eszköz szerint, pl. WooCommerce', options: ['limit', 'offset', 'country'] },
  { name: 'places', args: ['q'], path: '/business/listings/search', cost: 2, about: 'Vállalkozások keresése név és település szerint', options: ['city', 'category', 'limit'] },
  { name: 'find', args: ['q'], path: '/merchant/products/search', cost: 1, about: 'Termék keresése név alapján: vonalkód, boltok, ársáv', options: ['limit'], maxLimit: 24 },
  {
    name: 'offers', args: ['ean|url'], path: '/merchant/offers/live', cost: 1, about: 'Minden bolt ajánlata, szállítási díj és megbízhatóság, vonalkód vagy termékoldal alapján',
    query: ([value]): Record<string, string> => {
      const text = String(value).trim()
      return /^https?:\/\//i.test(text) ? { url: text } : { ean: text }
    },
  },
  {
    name: 'offers-bulk', args: ['ean...'], path: '/merchant/offers/bulk', blocks: true, once: true, cost: 'megtalált termékenként 1', about: 'Ajánlatok 1–100 vonalkódra; „-” esetén a stdin-ről olvassa őket',
    query: async ([value], json, stdin) => {
      const given = value as string[]
      return { eans: barcodes(given.length === 1 && given[0] === '-' ? [await stdin()] : given, 100, json).join(',') }
    },
  },
  { name: 'price-gaps', args: [], path: '/merchant/price-gaps/live', cost: 1, about: 'A legnagyobb árkülönbségek a boltok között', options: ['sort', 'group', 'limit'], blocks: true },
  { name: 'usage', args: [], path: '/usage', cost: 0, about: 'Data API-kreditfelhasználás' },
]

const OPTIONS: Record<Option, [string, string]> = {
  limit: ['--limit <n>', 'legfeljebb ennyi találat (1–100, alapérték: 20)'],
  country: ['--country <kód>', 'ország, pl. HU vagy SK (alapérték: HU)'],
  days: ['--days <n>', 'napok száma'],
  offset: ['--offset <n>', 'ennyi találat kihagyása lapozáshoz'],
  city: ['--city <név>', 'település'],
  category: ['--category <kulcs>', 'kategória kulcsa'],
  sort: ['--sort <mód>', 'rendezés: amount (összeg) vagy percent (százalék)'],
  group: ['--group <csoport>', 'termékkör: products vagy tyres'],
}
const CHOICES: Partial<Record<Option, string[]>> = { sort: ['amount', 'percent'], group: ['products', 'tyres'] }

const MAX_ROWS = 100
/** Names and titles come from scraped pages: no control characters may reach the terminal. */
const clean = (v: string) => v.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, ' ')

function cell(v: unknown): string {
  if (v === null || v === undefined) return '–'
  if (typeof v === 'number') return v.toLocaleString('hu-HU', { maximumFractionDigits: 2 })
  if (typeof v === 'boolean') return v ? 'igen' : 'nem'
  if (typeof v === 'string') return clean(v)
  if (Array.isArray(v) && v.every((x) => typeof x !== 'object')) return clean(v.join(', '))
  return clean(JSON.stringify(v))
}

const isRow = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Any Data API answer as text: single values as `name: value`, lists of objects as a table, or with `blocks` one block each. */
export function formatData(data: unknown, indent = '', blocks = false): string {
  if (Array.isArray(data)) {
    if (!data.length) return `${indent}(nincs adat)`
    if (!data.every(isRow)) return data.slice(0, MAX_ROWS).map((v) => `${indent}- ${cell(v)}`).join('\n')
    const rows = data.slice(0, MAX_ROWS) as Record<string, unknown>[]
    if (blocks) return rows.map((row) => formatData(row, indent)).join('\n\n')
    // The address goes last and stays whole, so that it can be opened.
    const found = [...new Set(rows.flatMap(Object.keys))]
    const keys = [...found.filter((k) => k !== 'url').slice(0, 13), ...found.filter((k) => k === 'url')]
    const lines = [keys, ...rows.map((r) => keys.map((k) => cell(r[k])))]
      .map((line) => line.map((v, i) => (v.length > 48 && keys[i] !== 'url' ? v.slice(0, 47) + '…' : v)))
    const widths = keys.map((_, i) => Math.max(...lines.map((line) => line[i]!.length)))
    const table = lines.map((line) => indent + line.map((v, i) => v.padEnd(widths[i]!)).join('  ').trimEnd())
    if (data.length > MAX_ROWS) table.push(`${indent}… és még ${data.length - MAX_ROWS} sor (--json mindet kiírja)`)
    return table.join('\n')
  }
  if (!isRow(data)) return indent + cell(data)
  return Object.entries(data).map(([key, v]) => {
    const nested = (isRow(v) && Object.keys(v).length > 0) || (Array.isArray(v) && v.some(isRow))
    return nested ? `${indent}${clean(key)}:\n${formatData(v, indent + '  ', blocks)}` : `${indent}${clean(key)}: ${cell(v)}`
  }).join('\n')
}

interface DataAnswer { source?: string; cost?: number; data?: unknown }

function wholeNumber(value: string, name: string, min: number, max: number, json: boolean): string {
  if (!/^\d+$/.test(value) || Number(value) < min || Number(value) > max) {
    return failCli(`A --${name} ${min} és ${max} közötti egész szám legyen.`, 2, { json, code: 'invalid_option' })
  }
  return value
}

async function readStdin(): Promise<string> {
  let text = ''
  process.stdin.setEncoding('utf8')
  for await (const chunk of process.stdin) text += String(chunk)
  return text
}

const isJson = (cmd: Command) => cmd.optsWithGlobals<{ json?: boolean }>().json === true

/** Sends the request and prints the answer envelope; `pick` narrows the data shown. */
async function show(json: boolean, send: () => Promise<DataAnswer>, pick: (data: unknown) => unknown = (data) => data, blocks = false): Promise<void> {
  try {
    const { source, cost, data } = await send()
    if (json) process.stdout.write(JSON.stringify({ source, cost, data: pick(data) }, null, 2) + '\n')
    else process.stdout.write(`${formatData(pick(data), '', blocks)}\n\nForrás: ${cell(source)} · ${cell(cost)} kredit\n`)
  } catch (error) {
    failCli(error, 1, { json })
  }
}

const settingsOf = (data: unknown): unknown => (isRow(data) && isRow(data['settings']) ? data['settings'] : data)

/** `haszno data watch`: price watches. They cost no credits; writing needs a write key. */
function registerWatchCommands(data: Command, httpOpts: HttpOptions): void {
  const base = '/api/data/v1/price-watches'
  const watch = data.command('watch').description('Árfigyelés vonalkód alapján (nem használ kreditet; a módosításhoz write kulcs kell)')

  watch.command('list').description('A figyelt termékek és a beállítások')
    .action((_options: object, cmd: Command) => show(isJson(cmd), () => get<DataAnswer>(base, httpOpts)))

  watch.command('events').description('Az árfigyelés eseményei')
    .option(...OPTIONS.limit)
    .option(...OPTIONS.offset)
    .action((options: { limit?: string; offset?: string }, cmd: Command) => {
      const json = isJson(cmd)
      const query = new URLSearchParams()
      if (options.limit !== undefined) query.set('limit', wholeNumber(options.limit, 'limit', 1, 100, json))
      if (options.offset !== undefined) query.set('offset', wholeNumber(options.offset, 'offset', 0, 999_999, json))
      const suffix = query.size ? `?${query}` : ''
      return show(json, () => get<DataAnswer>(`${base}/events${suffix}`, httpOpts))
    })

  watch.command('add').description('Vonalkódok figyelése (egyszerre 1–500)')
    .argument('<ean...>')
    .action((values: string[], _options: object, cmd: Command) => {
      const json = isJson(cmd)
      const eans = barcodes(values, 500, json)
      return show(json, () => post<DataAnswer>(base, { eans }, httpOpts))
    })

  watch.command('remove').description('Egy vonalkód figyelésének megszüntetése')
    .argument('<ean>')
    .action((value: string, _options: object, cmd: Command) => {
      const json = isJson(cmd)
      const ean = value.trim()
      // Digits only: the value becomes part of the path.
      if (!/^\d+$/.test(ean)) failCli('A vonalkód csak számjegyekből állhat.', 2, { json, code: 'invalid_input' })
      return show(json, () => del<DataAnswer>(`${base}/${ean}`, httpOpts))
    })

  watch.command('settings').description('Értesítési beállítások; kapcsoló nélkül kiírja őket')
    .option('--email <on|off>', 'e-mail értesítés')
    .option('--postback <url|none>', 'https cím, amelyre az eseményeket küldjük; none: kikapcsolás')
    .action((options: { email?: string; postback?: string }, cmd: Command) => {
      const json = isJson(cmd)
      const { email, postback } = options
      if (email !== undefined && email !== 'on' && email !== 'off') {
        failCli('Az --email értéke on vagy off legyen.', 2, { json, code: 'invalid_option' })
      }
      if (postback !== undefined && postback !== 'none' && !/^https:\/\/\S+$/i.test(postback)) {
        failCli('A --postback https:// kezdetű cím vagy none legyen.', 2, { json, code: 'invalid_option' })
      }
      if (email === undefined && postback === undefined) {
        return show(json, () => get<DataAnswer>(base, httpOpts), settingsOf)
      }
      // A setting left out of the body keeps its value on the server.
      const body = {
        ...(email !== undefined && { email: email === 'on' }),
        ...(postback !== undefined && { postback_url: postback === 'none' ? null : postback }),
      }
      return show(json, () => put<DataAnswer>(`${base}/settings`, body, httpOpts))
    })
}

export function registerDataCommands(program: Command, httpOpts: HttpOptions, stdin: () => Promise<string> = readStdin): void {
  const group = program.command('data')
    .description('SEO- és piaci adatok: kulcsszavak, versenytársak, linkek, árak, AI-ajánlások (Data API-kreditet használ)')

  for (const def of COMMANDS) {
    const sub = group.command(def.name).description(`${def.about} (${def.cost} kredit)`)
    for (const arg of def.args) sub.argument(`<${arg}>`)
    for (const option of def.options ?? []) {
      const [flags, about] = OPTIONS[option]
      sub.option(flags, option === 'limit' && def.maxLimit ? `legfeljebb ennyi találat (1–${def.maxLimit})` : about)
    }
    // commander passes the arguments, then the options and the command
    sub.action(async (...received: unknown[]) => {
      const cmd = received.at(-1) as Command
      const json = isJson(cmd)
      const options = received.at(-2) as Partial<Record<Option, string>>
      const values = received.slice(0, def.args.length)
      const query = new URLSearchParams(def.query
        ? await def.query(values, json, stdin)
        : Object.fromEntries(def.args.map((arg, i) => [arg, String(values[i]).trim()])))
      for (const [key, value] of Object.entries(options) as [Option, string][]) {
        const choices = CHOICES[key]
        if (key === 'limit') query.set(key, wholeNumber(value, key, 1, def.maxLimit ?? 100, json))
        else if (key === 'days') query.set(key, wholeNumber(value, key, 1, def.maxDays ?? 365, json))
        else if (key === 'offset') query.set(key, wholeNumber(value, key, 0, 999_999, json))
        else if (key === 'country' && !/^[A-Za-z]{2}$/.test(value)) {
          failCli('A --country kétbetűs országkód legyen, például HU.', 2, { json, code: 'invalid_option' })
        } else if (choices && !choices.includes(value)) {
          failCli(`A --${key} értéke ${choices.join(' vagy ')} legyen.`, 2, { json, code: 'invalid_option' })
        } else query.set(key, value)
      }
      const suffix = query.size ? `?${query}` : ''
      const send = def.once ? { ...httpOpts, retry: false as const } : httpOpts
      await show(json, () => get<DataAnswer>(`/api/data/v1${def.path}${suffix}`, send), undefined, def.blocks)
    })
  }
  registerWatchCommands(group, httpOpts)
}
