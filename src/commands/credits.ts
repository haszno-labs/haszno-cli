import type { Command } from 'commander'
import { failCli } from '../client/cli-error.js'
import { CodedError, HasznoApiError } from '../client/error.js'
import { get, post, type HttpOptions } from '../client/http.js'
import { mcpJson, writeError } from '../client/mcp-json.js'
import { answer, clean, table, wantsJson, whole } from '../client/text.js'

const route = '/api/agent/credit-limits'
const approvalPath = route + '/request'
const parts = [
  'all', 'blue', 'blue:chat', 'blue:voice', 'blue:code', 'blue:article', 'blue:post',
  'shop', 'shop:answer', 'shop:voice', 'studio', 'studio:picture', 'studio:video', 'studio:live',
  'mail', 'mail:buyers', 'mail:newsletter', 'mail:send', 'data', 'agents', 'paid',
]

interface Overview {
  parts: { id: string; group: string | null; name: string }[]
  limits: {
    part: string | null; userId: number | null; name: string | null; period: 'day' | 'month'
    credits: number; used: number; stop: boolean; resetsAt: string
  }[]
  use: { part: string; process: string | null; credits: number }[]
  people: { userId: number; name: string }[]
  canManage: boolean
  settings: { agentDailyCap: number | null; agentToday: number; dailyPaidCap: number | null; paidToday: number }
}

function fullness(used: number, cap: number) {
  return cap === 0 ? '—' : (100 * used / cap).toLocaleString('hu-HU', { maximumFractionDigits: 1 }) + '%'
}

/** The limits start again at midnight UTC: told in Hungarian time. */
const restart = (iso: string) => {
  const at = new Date(iso)
  return Number.isNaN(at.getTime()) ? '—' : at.toLocaleString('hu-HU', { timeZone: 'Europe/Budapest', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

function overview(data: Overview): string[] {
  const rows: string[][] = []
  function add(id: string | null, label: string) {
    const total = data.use.reduce((sum, u) => sum + (id === null || u.part === id || u.process === id ? u.credits : 0), 0)
    const base = [label, data.canManage ? whole(total) : '—']
    const limits = data.limits.filter((l) => l.part === id)
    if (!limits.length) rows.push([...base, '—', '—', '—', '—', '—'])
    limits.forEach((l, index) => {
      const who = l.userId === null ? 'mindenki' : (clean(l.name) || '#' + l.userId)
      rows.push([
        ...(index ? ['', ''] : base), who, l.period === 'day' ? 'napi' : 'havi',
        whole(l.used) + ' / ' + whole(l.credits) + (l.stop ? '' : ' (figyelés)'),
        fullness(l.used, l.credits), restart(l.resetsAt),
      ])
    })
  }
  add(null, 'all · Összesen')
  for (const group of data.parts.filter((p) => p.group === null)) {
    add(group.id, clean(group.id) + ' · ' + clean(group.name))
    for (const part of data.parts.filter((p) => p.group === group.id)) {
      add(part.id, '  ' + clean(part.id) + ' · ' + clean(part.name))
    }
  }
  const lines = table(['Folyamat', 'Havi fogyás', 'Kire', 'Időszak', 'Fogyás / korlát', 'Telítettség', 'Újraindul'], rows)
  if (!data.canManage) lines.push('Csak a saját korlátaid láthatók. A havi összesítés nem érhető el.')
  const daily = (used: number, cap: number | null) => whole(used) + ' / ' + (cap == null ? '—' : whole(cap) + ' kredit (' + fullness(used, cap) + ')')
  const s = data.settings
  if (s) lines.push('', 'Ügynökök és API-kulcsok napi korlátja (agents): ' + daily(s.agentToday, s.agentDailyCap),
    'Adat-API és levelek napi korlátja, vásárolt kreditből (paid): ' + daily(s.paidToday, s.dailyPaidCap))
  return lines
}

interface Options { per?: string; person?: string; watch?: boolean; stop?: boolean }
interface Saved { changed: boolean; limits?: { credits: number; period: 'day' | 'month' }[] }
interface Approval { pending: boolean; approvalUrl?: string | null; actionId?: number; status?: string }

async function queue(body: object, opts: HttpOptions): Promise<Approval> {
  const result = await mcpJson<Approval>('haszno_api_call', {
    method: 'POST', path: approvalPath, body, confirm: true,
  }, opts).catch((error: unknown) => { throw writeError(error) })
  if (result?.pending !== true && !(result?.pending === false && result.actionId)) {
    throw new CodedError('A szerver nem igazolta a jóváhagyási kérést. Ellenőrizd az állapotát.', 'invalid_response')
  }
  return result
}

async function save(body: object, opts: HttpOptions): Promise<Saved | Approval> {
  try {
    const result = await post<Saved>(route, body, opts)
    if (typeof result?.changed !== 'boolean') throw new CodedError('A szerver nem igazolta a mentést.', 'invalid_response')
    return result
  } catch (error) {
    if (!(error instanceof HasznoApiError && error.status === 409 && error.code === 'credit_limit_needs_owner')) throw error
    const request = error.approvalRequest as { method?: string; path?: string; body?: { action?: string } } | undefined
    if (request?.method !== 'POST' || request.path !== approvalPath || request.body?.action !== 'set') throw error
    return queue(request.body, opts)
  }
}

function resultLines(result: Saved | Approval): string[] {
  if ('changed' in result) {
    const now = result.limits?.[0]
    return [(result.changed ? 'A kreditkorlát mentve' : 'A kreditkorlát nem változott') + (now ? `: ${now.period === 'day' ? 'napi' : 'havi'} ${whole(now.credits)} kredit.` : '.')]
  }
  if (!result.pending) return ['Már született döntés. Állapot: haszno tool haszno_api_call_status actionId=' + clean(result.actionId)]
  return ['A kérés tulajdonosi jóváhagyásra vár.', clean(result.approvalUrl) || 'https://haszno.com/app/jovahagyas']
}

function serverError(error: unknown): never {
  if (error instanceof HasznoApiError && error.status === 404) {
    error.message = 'A szerver még nem ismeri a kreditkorlátokhez szükséges útvonalat.'
  }
  throw error
}

async function personId(person: string | undefined, opts: HttpOptions) {
  if (person === undefined) return null
  if (/^[1-9]\d*$/.test(person) && Number.isSafeInteger(Number(person))) return Number(person)
  const { people } = await get<Overview>(route, opts)
  const key = person.trim().toLowerCase()
  const matches = people.filter((p) => p.name.toLowerCase() === key)
  if (matches.length !== 1) throw new CodedError('Nincs egyértelmű találat. Add meg a személy azonosítóját (userId) a --person után: haszno credits limits --json, people.', 'invalid_person')
  return matches[0].userId
}

type Target = { setting: 'agentDailyCap' | 'dailyPaidCap' } | { part: string | null; userId: number | null; period: string }

/** The owner must not be asked to approve the removal of a limit that is not there. */
async function assertExists(target: Target, opts: HttpOptions) {
  const { limits, settings } = await get<Overview>(route, opts)
  if ('setting' in target) {
    if (settings[target.setting] !== null) return
  } else {
    const same = limits.filter((l) => l.part === target.part && l.userId === target.userId)
    if (same.some((l) => l.period === target.period)) return
    if (same.length) throw new CodedError(`Itt csak ${same[0].period === 'day' ? 'napi' : 'havi'} korlát van. Add meg: --per ${same[0].period}`, 'limit_not_found')
  }
  throw new CodedError('Nincs ilyen korlát. A meglévők: haszno credits limits', 'limit_not_found')
}

export function registerCreditsCommands(program: Command, opts: HttpOptions): void {
  const credits = program.command('credits').description('Kreditfogyás és kreditkorlátok')
  credits.command('limits').description('Havi fogyás, korlátok és újraindulás folyamatonként')
    .action(async (_o: object, cmd: Command) => {
      await answer(cmd, opts, () => get<Overview>(route, opts).catch(serverError), overview)
    })

  const limit = credits.command('limit').description('Kreditkorlát módosítása (billing.manage jogosultsággal)')
  function command(name: string, description: string) {
    return limit.command(name).description(description).allowExcessArguments(false)
      .argument('<part>', parts.join(', '))
      .option('--per <day|month>', 'alapból havi, agents és paid esetén csak napi')
      .option('--person <id|name>', 'csak a megadott személyre')
  }

  async function change(cmd: Command, part: string, amount: string | null, o: Options) {
    const invalid = (message: string) => failCli(message, 2, { json: wantsJson(cmd) })
    if (!parts.includes(part)) return invalid('Ismeretlen folyamat. Lehetőségek: ' + parts.join(', '))
    if (amount !== null && (!/^(?:\d+|\d{1,3}(?: \d{3})+|\d{1,3}(?:_\d{3})+)$/.test(amount) || Number(amount.replace(/[ _]/g, '')) > 1e9)) {
      return invalid('A korlát 0 és 1 000 000 000 közötti egész szám lehet, például 20000, 20 000 vagy 20_000.')
    }
    const setting = part === 'agents' ? 'agentDailyCap' as const : part === 'paid' ? 'dailyPaidCap' as const : undefined
    if (o.per !== undefined && o.per !== 'day' && o.per !== 'month') return invalid('A --per értéke day vagy month lehet.')
    if (setting && (o.per === 'month' || o.person !== undefined || o.watch || o.stop)) return invalid('Az agents és a paid csak napi korlát lehet, --person, --watch és --stop nélkül.')
    if (o.watch && o.stop) return invalid('A --watch és a --stop közül csak az egyik adható meg.')
    if (o.person !== undefined && !o.person.trim()) return invalid('A --person után adj meg azonosítót vagy nevet.')
    const submit = async () => {
      const target: Target = setting ? { setting } : {
        part: part === 'all' ? null : part, userId: await personId(o.person, opts), period: o.per ?? 'month',
      }
      if (amount === null) {
        await assertExists(target, opts)
        return queue({ action: 'remove', ...target }, opts)
      }
      return save({ ...target, credits: Number(amount.replace(/[ _]/g, '')), ...(!setting && (o.watch || o.stop) && { stop: !o.watch }) }, opts)
    }
    await answer(cmd, opts, () => submit().catch(serverError), resultLines)
  }

  command('set', 'Kreditkorlát beállítása. A szigorítás azonnali, az enyhítéshez tulajdonosi jóváhagyás kell.')
    .argument('<credits...>', 'egész szám, például 20 000')
    .option('--watch', 'csak figyelmeztessen, ne állítsa le a költést')
    .option('--stop', 'álljon le, ha betelt (új korlátnál ez az alap, a meglévő enélkül marad, amilyen)')
    .action((part: string, amount: string[], o: Options, cmd: Command) => change(cmd, part, amount.join(' ').replace(/[\u00a0\u202f]/g, ' '), o))
  command('remove', 'Kreditkorlát törlésének kérése a tulajdonostól')
    .action((part: string, o: Options, cmd: Command) => change(cmd, part, null, o))
  command('off', 'Költés leállítása nulla kredites korláttal')
    .action((part: string, o: Options, cmd: Command) => change(cmd, part, '0', { ...o, stop: part !== 'agents' && part !== 'paid' }))
}
