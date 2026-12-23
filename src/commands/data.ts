/**
 * CLI commands — SEO and market data (Haszno Data API, GET /api/data/v1/*). Read-only.
 *
 *   haszno data keyword|results|related|trend|seasonality|history|first-place|ai-shops <keyword>
 *   haszno data domain|domain-keywords|backlinks|competitors|audit|company|ai-domain <domain>
 *   haszno data gap <domain> <competitor>
 *   haszno data prices|price-history|seen-prices <ean>
 *   haszno data shops-by-technology <technology>
 *   haszno data places <query>
 *
 * Exit codes: 0 OK, 1 runtime error (also when there is no measurement), 2 usage error.
 */
import type { Command } from 'commander'
import { failCli } from '../client/cli-error.js'
import { get, type HttpOptions } from '../client/http.js'

type Option = 'limit' | 'country' | 'days' | 'offset' | 'city' | 'category'
interface DataCommand { name: string; args: string[]; path: string; cost: number; about: string; options?: Option[]; maxDays?: number }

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
]

const OPTIONS: Record<Option, [string, string]> = {
  limit: ['--limit <n>', 'legfeljebb ennyi találat (1–100, alapérték: 20)'],
  country: ['--country <kód>', 'ország, pl. HU vagy SK (alapérték: HU)'],
  days: ['--days <n>', 'napok száma'],
  offset: ['--offset <n>', 'ennyi találat kihagyása lapozáshoz'],
  city: ['--city <név>', 'település'],
  category: ['--category <kulcs>', 'kategória kulcsa'],
}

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

/** Any Data API answer as text: single values as `name: value`, lists of objects as a table. */
export function formatData(data: unknown, indent = ''): string {
  if (Array.isArray(data)) {
    if (!data.length) return `${indent}(nincs adat)`
    if (!data.every(isRow)) return data.slice(0, MAX_ROWS).map((v) => `${indent}- ${cell(v)}`).join('\n')
    const rows = data.slice(0, MAX_ROWS) as Record<string, unknown>[]
    const keys = [...new Set(rows.flatMap(Object.keys))].slice(0, 8)
    const lines = [keys, ...rows.map((r) => keys.map((k) => cell(r[k])))]
      .map((line) => line.map((v) => (v.length > 48 ? v.slice(0, 47) + '…' : v)))
    const widths = keys.map((_, i) => Math.max(...lines.map((line) => line[i]!.length)))
    const table = lines.map((line) => indent + line.map((v, i) => v.padEnd(widths[i]!)).join('  ').trimEnd())
    if (data.length > MAX_ROWS) table.push(`${indent}… és még ${data.length - MAX_ROWS} sor (--json mindet kiírja)`)
    return table.join('\n')
  }
  if (!isRow(data)) return indent + cell(data)
  return Object.entries(data).map(([key, v]) => {
    const nested = (isRow(v) && Object.keys(v).length > 0) || (Array.isArray(v) && v.some(isRow))
    return nested ? `${indent}${clean(key)}:\n${formatData(v, indent + '  ')}` : `${indent}${clean(key)}: ${cell(v)}`
  }).join('\n')
}

interface DataAnswer { source?: string; cost?: number; data?: unknown }

function wholeNumber(value: string, name: string, min: number, max: number, json: boolean): string {
  if (!/^\d+$/.test(value) || Number(value) < min || Number(value) > max) {
    return failCli(`A --${name} ${min} és ${max} közötti egész szám legyen.`, 2, { json, code: 'invalid_option' })
  }
  return value
}

export function registerDataCommands(program: Command, httpOpts: HttpOptions): void {
  const group = program.command('data')
    .description('SEO- és piaci adatok: kulcsszavak, versenytársak, linkek, árak, AI-ajánlások (Data API-kreditet használ)')

  for (const def of COMMANDS) {
    const sub = group.command(def.name).description(`${def.about} (${def.cost} kredit)`)
    for (const arg of def.args) sub.argument(`<${arg}>`)
    for (const option of def.options ?? []) sub.option(...OPTIONS[option])
    // commander passes the arguments, then the options and the command
    sub.action(async (...received: unknown[]) => {
      const cmd = received.at(-1) as Command
      const json = cmd.optsWithGlobals<{ json?: boolean }>().json === true
      const options = received.at(-2) as Partial<Record<Option, string>>
      const query = new URLSearchParams()
      def.args.forEach((arg, i) => query.set(arg, String(received[i]).trim()))
      for (const [key, value] of Object.entries(options) as [Option, string][]) {
        if (key === 'limit') query.set(key, wholeNumber(value, key, 1, 100, json))
        else if (key === 'days') query.set(key, wholeNumber(value, key, 1, def.maxDays ?? 365, json))
        else if (key === 'offset') query.set(key, wholeNumber(value, key, 0, 999_999, json))
        else if (key === 'country' && !/^[A-Za-z]{2}$/.test(value)) {
          failCli('A --country kétbetűs országkód legyen, például HU.', 2, { json, code: 'invalid_option' })
        } else query.set(key, value)
      }
      try {
        const { source, cost, data } = await get<DataAnswer>(`/api/data/v1${def.path}?${query}`, httpOpts)
        if (json) process.stdout.write(JSON.stringify({ source, cost, data }, null, 2) + '\n')
        else process.stdout.write(`${formatData(data)}\n\nForrás: ${cell(source)} · ${cell(cost)} kredit\n`)
      } catch (error) {
        failCli(error, 1, { json })
      }
    })
  }
}
