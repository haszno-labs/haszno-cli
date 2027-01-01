/**
 * CLI commands — SEO and market data (Haszno Data API, /api/data/v1/*).
 * Everything only reads, except `data check` (starts a page check) and `data watch add|remove|settings`.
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
 *   haszno data shop-report <domain>
 *   haszno data usage
 *   haszno data watch list|events|add|remove|settings
 *   haszno data check <url>
 *   haszno data task <id>
 *
 * Exit codes: 0 OK, 1 runtime error (also when there is no measurement), 2 usage error.
 */
import { randomUUID } from 'node:crypto'
import type { Command } from 'commander'
import { failCli } from '../client/cli-error.js'
import { HasznoApiError } from '../client/error.js'
import { del, get, post, put, type HttpOptions } from '../client/http.js'
import { localDateTime } from '../client/time.js'
import { registerShopReport } from './data-shop-report.js'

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

const IDENTIFIER = /Id$|(^|_)([Ii]ds?|[Ee]ans?|gtin|years?|days?)$/
const COORDINATE = /^(lat|lng|lon|latitude|longitude)$/i
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/

function number(v: number, key: string): string {
  if (IDENTIFIER.test(key)) return String(v)
  // hu-HU leaves four-digit numbers ungrouped by default; the ES2022 types do not know 'always'.
  return v.toLocaleString('hu-HU', { maximumFractionDigits: COORDINATE.test(key) ? 5 : 2, useGrouping: 'always' as unknown as boolean })
}

function cell(v: unknown, key = ''): string {
  if (v === null || v === undefined) return '–'
  if (typeof v === 'number') return number(v, key)
  if (typeof v === 'boolean') return v ? 'igen' : 'nem'
  if (typeof v === 'string') {
    const time = ISO_TIMESTAMP.test(v) ? new Date(v) : undefined
    return time && !Number.isNaN(time.getTime()) ? localDateTime(time) : clean(v)
  }
  if (Array.isArray(v) && v.every((x) => typeof x !== 'object')) {
    // A comma is the decimal mark of numbers, so they are separated by semicolons.
    return v.map((x) => cell(x, key)).join(v.some((x) => typeof x === 'number') ? '; ' : ', ')
  }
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
    const lines = [keys, ...rows.map((r) => keys.map((k) => cell(r[k], k)))]
      .map((line) => line.map((v, i) => (v.length > 48 && keys[i] !== 'url' ? v.slice(0, 47) + '…' : v)))
    const widths = keys.map((_, i) => Math.max(...lines.map((line) => line[i]!.length)))
    const table = lines.map((line) => indent + line.map((v, i) => v.padEnd(widths[i]!)).join('  ').trimEnd())
    if (data.length > MAX_ROWS) table.push(`${indent}… és még ${data.length - MAX_ROWS} sor (--json mindet kiírja)`)
    return table.join('\n')
  }
  if (!isRow(data)) return indent + cell(data)
  return Object.entries(data).map(([key, v]) => {
    const nested = (isRow(v) && Object.keys(v).length > 0) || (Array.isArray(v) && v.some(isRow))
    return nested ? `${indent}${clean(key)}:\n${formatData(v, indent + '  ', blocks)}` : `${indent}${clean(key)}: ${cell(v, key)}`
  }).join('\n')
}

const CSV_LISTS = ['items', 'offers', 'results', 'history', 'listings', 'monthly']
const isTable = (v: unknown): v is Record<string, unknown>[] => Array.isArray(v) && v.every(isRow)

/** One CSV field (RFC 4180). The text comes from scraped pages: it must not run as a spreadsheet formula. */
function csvField(v: unknown): string {
  if (v === null || v === undefined) return ''
  let text = typeof v === 'object' ? JSON.stringify(v) : String(v)
  text = text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '')
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`
  // The semicolon too: Hungarian spreadsheets split at it, and the rest could start a formula.
  return /[",;\t\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

const csvLines = (lines: unknown[][]) => lines.map((line) => line.map(csvField).join(',') + '\r\n').join('')

/** The main list of an answer as CSV; an answer without a list as key,value lines. */
export function formatCsv(data: unknown): string {
  let list: unknown[] | undefined = Array.isArray(data) ? data : undefined
  if (isRow(data)) {
    const named = CSV_LISTS.map((key) => data[key]).find(isTable)
    const others = Object.values(data).filter((v): v is Record<string, unknown>[] => isTable(v) && v.length > 0)
    list = named ?? (others.length === 1 ? others[0] : undefined)
  }
  if (!list) {
    return isRow(data) ? csvLines([['key', 'value'], ...Object.entries(data)]) : csvLines([['value'], [data]])
  }
  if (!list.length) return ''
  if (!isTable(list)) return csvLines([['value'], ...list.map((v) => [v])])
  const keys = [...new Set(list.flatMap(Object.keys))]
  return csvLines([keys, ...list.map((row) => keys.map((key) => row[key]))])
}

interface DataAnswer { source?: string; cost?: number; data?: unknown }
interface TaskInfo { id: string; status: string; [key: string]: unknown }
interface TaskAnswer extends DataAnswer { task?: TaskInfo; code?: string; message?: string }
type Output = { json: boolean; csv: boolean }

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

const outputOf = (cmd: Command): Output => ({ json: isJson(cmd), csv: cmd.optsWithGlobals<{ csv?: boolean }>().csv === true })
const sourceLine = (source: unknown, cost: unknown) => `Forrás: ${cell(source)} · ${cell(cost)} kredit\n`

/** Sends the request and prints the answer envelope; `pick` narrows the data shown. */
async function show(out: Output, send: () => Promise<DataAnswer>, pick: (data: unknown) => unknown = (data) => data, blocks = false): Promise<void> {
  try {
    const { source, cost, data } = await send()
    if (out.json) process.stdout.write(JSON.stringify({ source, cost, data: pick(data) }, null, 2) + '\n')
    else if (out.csv) {
      process.stdout.write(formatCsv(pick(data)))
      process.stderr.write(sourceLine(source, cost))
    } else process.stdout.write(`${formatData(pick(data), '', blocks)}\n\n${sourceLine(source, cost)}`)
  } catch (error) {
    failCli(error, 1, { json: out.json })
  }
}

const settingsOf = (data: unknown): unknown => (isRow(data) && isRow(data['settings']) ? data['settings'] : data)

/** `haszno data watch`: price watches. They cost no credits; writing needs a write key. */
function registerWatchCommands(data: Command, httpOpts: HttpOptions): void {
  const base = '/api/data/v1/price-watches'
  const watch = data.command('watch').description('Árfigyelés vonalkód alapján (nem használ kreditet; a módosításhoz write kulcs kell)')

  watch.command('list').description('A figyelt termékek és a beállítások')
    .action((_options: object, cmd: Command) => show(outputOf(cmd), () => get<DataAnswer>(base, httpOpts)))

  watch.command('events').description('Az árfigyelés eseményei')
    .option(...OPTIONS.limit)
    .option(...OPTIONS.offset)
    .action((options: { limit?: string; offset?: string }, cmd: Command) => {
      const json = isJson(cmd)
      const query = new URLSearchParams()
      if (options.limit !== undefined) query.set('limit', wholeNumber(options.limit, 'limit', 1, 100, json))
      if (options.offset !== undefined) query.set('offset', wholeNumber(options.offset, 'offset', 0, 999_999, json))
      const suffix = query.size ? `?${query}` : ''
      return show(outputOf(cmd), () => get<DataAnswer>(`${base}/events${suffix}`, httpOpts))
    })

  watch.command('add').description('Vonalkódok figyelése (egyszerre 1–500)')
    .argument('<ean...>')
    .action((values: string[], _options: object, cmd: Command) => {
      const json = isJson(cmd)
      const eans = barcodes(values, 500, json)
      return show(outputOf(cmd), () => post<DataAnswer>(base, { eans }, httpOpts))
    })

  watch.command('remove').description('Egy vonalkód figyelésének megszüntetése')
    .argument('<ean>')
    .action((value: string, _options: object, cmd: Command) => {
      const json = isJson(cmd)
      const ean = value.trim()
      // Digits only: the value becomes part of the path.
      if (!/^\d+$/.test(ean)) failCli('A vonalkód csak számjegyekből állhat.', 2, { json, code: 'invalid_input' })
      return show(outputOf(cmd), () => del<DataAnswer>(`${base}/${ean}`, httpOpts))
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
        return show(outputOf(cmd), () => get<DataAnswer>(base, httpOpts), settingsOf)
      }
      // A setting left out of the body keeps its value on the server.
      const body = {
        ...(email !== undefined && { email: email === 'on' }),
        ...(postback !== undefined && { postback_url: postback === 'none' ? null : postback }),
      }
      return show(outputOf(cmd), () => put<DataAnswer>(`${base}/settings`, body, httpOpts))
    })
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const running = (status: string) => status === 'queued' || status === 'running'
const laterLine = (id: string) => `haszno data task ${id}`

/** Prints a task answer; a failed task is an error. `cost` is what starting it took. */
function showTask(out: Output, answer: TaskAnswer, cost: unknown = answer.cost): void {
  const { source, task, data } = answer
  if (!task) return failCli('A szerver nem adott feladatot a válaszban.', 1, { json: out.json })
  if (task.status === 'failed') {
    return failCli(answer.message ?? 'A feladat végrehajtása sikertelen.', 1, {
      json: out.json, code: answer.code ?? 'task_failed', hint: 'A sikertelen feladat kreditje visszajár.',
    })
  }
  if (out.json) process.stdout.write(JSON.stringify({ source, cost, task, data }, null, 2) + '\n')
  else if (out.csv) {
    process.stdout.write(formatCsv(data ?? task))
    process.stderr.write(sourceLine(source, cost))
  } else process.stdout.write(`${formatData(data == null ? { task } : { task, data })}\n\n${sourceLine(source, cost)}`)
  // Starting a check never brings the result, not even of a cached one.
  if (running(task.status) || data == null) process.stderr.write(`Később így olvasható ki: ${laterLine(task.id)}\n`)
}

/** `haszno data check` and `data task`: page checks run as tasks on the server. */
function registerTaskCommands(data: Command, httpOpts: HttpOptions): void {
  const read = (id: string, opts: HttpOptions) => get<TaskAnswer>(`/api/data/v1/tasks/${encodeURIComponent(id)}`, opts)

  data.command('task').description('Egy feladat (pl. oldalellenőrzés) állapota és eredménye (0 kredit)')
    .argument('<id>')
    .action(async (value: string, _options: object, cmd: Command) => {
      const out = outputOf(cmd)
      const id = value.trim()
      // The value becomes part of the path.
      if (!/^[A-Za-z0-9-]+$/.test(id)) failCli('Érvénytelen feladatazonosító.', 2, { json: out.json, code: 'invalid_input' })
      let answer: TaskAnswer
      try {
        answer = await read(id, httpOpts)
      } catch (error) {
        return failCli(error, 1, { json: out.json })
      }
      showTask(out, answer)
    })

  data.command('check').description('Friss oldalellenőrzést indít egy URL-re és megvárja (1 kredit, write kulcs kell)')
    .argument('<url>')
    .option('--timeout <mp>', 'legfeljebb ennyi másodpercig vár (1–3600)', '120')
    .option('--no-wait', 'csak elindítja, nem várja meg')
    .action(async (url: string, options: { timeout: string; wait: boolean }, cmd: Command) => {
      const out = outputOf(cmd)
      const seconds = Number(wholeNumber(options.timeout, 'timeout', 1, 3600, out.json))
      let started: TaskAnswer
      try {
        // The key makes a repeat safe: a lost answer is not charged twice.
        started = await post<TaskAnswer>('/api/data/v1/on-page/page/task_post', { url: url.trim() }, { ...httpOpts, idempotencyKey: randomUUID() })
      } catch (error) {
        return failCli(error, 1, { json: out.json })
      }
      const task = started.task
      if (!options.wait || !task) return showTask(out, started)

      // At once: the check is paid for, and an interrupted wait must not lose its id.
      const later = laterLine(task.id)
      process.stderr.write(out.json ? JSON.stringify({ task_id: task.id, read: later }) + '\n' : `Elindult. Ha megszakad, így olvasható ki: ${later}\n`)
      const deadline = Date.now() + seconds * 1000
      let status = task.status
      // A cached task is done at once.
      let pause = running(status) ? 2000 : 0
      for (;;) {
        const left = deadline - Date.now()
        if (left <= 0) break
        await sleep(Math.min(pause, left))
        pause = Math.min(pause * 2 || 2000, 10_000)
        let answer: TaskAnswer
        try {
          const timeoutMs = Math.max(1000, Math.min(30_000, deadline - Date.now()))
          answer = await read(task.id, { ...httpOpts, retry: false, timeoutMs })
        } catch (error) {
          // The task is paid for: a passing failure must not lose it.
          if (!(error instanceof HasznoApiError) || error.status === 429 || error.status >= 500) continue
          return failCli(error, 1, { json: out.json })
        }
        status = answer.task?.status ?? status
        if (!running(status)) return showTask(out, answer, started.cost)
      }
      failCli(`A feladat ${seconds} mp alatt nem készült el (állapot: ${status}). Azonosító: ${task.id}`, 1, {
        json: out.json, code: 'task_timeout', hint: `Később így olvasható ki: ${later}`,
      })
    })
}

export function registerDataCommands(program: Command, httpOpts: HttpOptions, stdin: () => Promise<string> = readStdin): void {
  const group = program.command('data')
    .description('SEO- és piaci adatok: kulcsszavak, versenytársak, linkek, árak, AI-ajánlások (Data API-kreditet használ)')
    .option('--csv', 'a válasz fő listája CSV-ben a stdout-ra (a forrás és a költség a stderr-re)')
  // Refused before the request: it would cost credits.
  group.hook('preAction', (_group, action) => {
    const { csv, json, fields } = action.optsWithGlobals<{ csv?: boolean; json?: boolean; fields?: string }>()
    if (csv && (json || fields !== undefined)) {
      failCli('A --csv nem használható együtt a --json vagy a --fields kapcsolóval.', 2, { json: json === true, code: 'invalid_option' })
    }
  })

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
      await show(outputOf(cmd), () => get<DataAnswer>(`/api/data/v1${def.path}${suffix}`, send), undefined, def.blocks)
    })
  }
  registerShopReport(group, httpOpts, (data) => formatData(data))
  registerWatchCommands(group, httpOpts)
  registerTaskCommands(group, httpOpts)
}
