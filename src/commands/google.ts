/**
 * CLI commands — Google ranking of the shop (read-only).
 *
 *   haszno google guide        — the guide an AI agent follows (GET /api/agent/google-guide)
 *   haszno google check <url>  — what Google can read on one public page (GET /api/agent/google-page-check)
 *   haszno google topic <domain> — where any company's site stands in its own topic, and who leads it (tool haszno_site_topic)
 */
import { Option, type Command } from 'commander'
import { failCli } from '../client/cli-error.js'
import { CodedError, HasznoApiError, NetworkError } from '../client/error.js'
import { get, type HttpOptions } from '../client/http.js'
import { McpToolError } from '../client/mcp.js'
import { mcpJson } from '../client/mcp-json.js'
import { answer, clean, cut, table } from '../client/text.js'

interface PageCheck {
  finalUrl: string
  status: number
  title: string | null
  description: string | null
  canonical: { href: string | null; self: boolean | null }
  h1: string[]
  jsonLd: { types: string[]; products: Array<{ offerPrices: Array<{ price: string; currency: string | null }> }> }
  problems: Array<{ severity: string; message: string }>
}

interface Topic {
  domain: string; measured: boolean; partial?: boolean; report: string
  source?: string
  searches?: { query: string; place: number | null; checkedResults: number; leaders: string[] }[]
  topicShares?: { domain: string; sharePct: number; ownSite?: boolean }[]
  topic?: string; answers?: { assistant: string; namesTheSite: boolean; answer: string | null }[]
}

/** The server reads the site and measures its searches. */
const TOPIC_MS = 150_000

const MAY_HAVE_COUNTED = 'Ez a próba már számíthatott a napi keretbe. Várj pár percet, mielőtt megismétled: a kész mérést a szerver megőrzi, és az nem számít bele újra.'

async function siteTopic(domain: string, part: string, opts: HttpOptions): Promise<Topic> {
  try {
    return await mcpJson<Topic>('haszno_site_topic', { domain, part }, { timeoutMs: TOPIC_MS, ...opts })
  } catch (error) {
    // The server offers it only to a key that may write, although nothing changes on the site.
    if (error instanceof McpToolError && /Tool haszno_site_topic (?:not found|disabled)/.test(error.message)) {
      throw new HasznoApiError(403, 'Ehhez a méréshez írási (write) jogú kulcs kell. Ez a kulcs csak olvashat.', 'forbidden')
    }
    if (error instanceof HasznoApiError && error.status === 429 && /tomorrow|holnap/i.test(error.message)) {
      throw new HasznoApiError(429, 'A témamérések mai kerete elfogyott (a tiéd vagy a mindenkié közös). Próbáld újra holnap.', 'daily_limit')
    }
    if (error instanceof HasznoApiError && error.status >= 500) {
      throw new HasznoApiError(error.status, `${error.message} ${MAY_HAVE_COUNTED}`, error.code, error.requestId, error.docs)
    }
    throw error
  }
}

/** The answer was lost on the way; the measurement may have run. */
const topicHint = (error: unknown) => (error instanceof NetworkError || (error instanceof CodedError && error.code === 'invalid_response')
  ? `${MAY_HAVE_COUNTED} Ha a szerver egyáltalán nem érhető el: haszno account doctor` : undefined)

function topicLines(t: Topic): string[] {
  const report = `Teljes jelentés: ${clean(t.report)}`
  if (!t.measured) return [`${clean(t.domain)}: most nem sikerült megmérni. Ez nem jelenti azt, hogy nincs a találatok között.`, report]
  const partial = t.partial ? ['A mérés nem teljes: egy része nem sikerült.'] : []
  if (t.answers) {
    return [
      `${clean(t.domain)}: kit ajánlanak az AI-asszisztensek ebben a témában? (${clean(t.topic)})`, '',
      ...t.answers.flatMap((a) => [`${clean(a.assistant)}: ${a.namesTheSite ? 'megnevezi az oldalt' : 'nem nevezi meg az oldalt'}`, `    ${cut(clean(a.answer) || '–', 400)}`]), '', ...partial, report,
    ]
  }
  const google = t.source === 'Google'
  return [
    `${clean(t.domain)} a saját témájában, forrás: ${clean(t.source)}`,
    ...(google ? [] : ['Ezek a Haszno saját webshop-indexének helyei, nem Google-helyezések.']), '',
    ...table(['Keresés', 'Helyezés', 'Az élen'], (t.searches ?? []).map((s) => [
      cut(clean(s.query), 50), s.place === null ? `nincs az első ${s.checkedResults} között` : `${s.place}.`, s.leaders.slice(0, 3).map(clean).join(', ') || '–',
    ])), '',
    ...(t.topicShares?.length ? ['Kié a téma (becsült részesedés a kattintásokból)', ...t.topicShares.slice(0, 8).map((s) => `  ${s.sharePct}%  ${clean(s.domain)}${s.ownSite ? '  ← ez az oldal' : ''}`), ''] : []),
    ...partial, report,
  ]
}

const SEVERITY: Record<string, string> = { high: 'SÚLYOS', medium: 'KÖZEPES', low: 'KISEBB' }

export function registerGoogleCommands(program: Command, httpOpts: HttpOptions): void {
  const google = program.command('google').description('A boltod Google-helyezésének javítása: útmutató és oldalellenőrzés')

  google.command('guide')
    .description('Az útmutató, amelyet az AI-ügynök követ (angolul)')
    .action(async (_options: object, cmd: Command) => {
      const json = cmd.optsWithGlobals<{ json?: boolean }>().json === true
      try {
        const result = await get<{ guide: string }>('/api/agent/google-guide', httpOpts)
        process.stdout.write((json ? JSON.stringify(result, null, 2) : result.guide) + '\n')
      } catch (error) {
        failCli(error, 1, { json })
      }
    })

  google.command('check <url>')
    .description('Mit lát a Google egy oldalon: cím, eredeti cím (canonical), h1, termékadat, hibák (JavaScript előtt)')
    .addOption(new Option('--type <type>', 'Az oldal fajtája').choices(['product', 'category', 'home', 'other']))
    .action(async (url: string, _options: object, cmd: Command) => {
      const { json: asJson, type } = cmd.optsWithGlobals<{ json?: boolean; type?: string }>()
      const json = asJson === true
      // One try: every request fetches the page again and counts towards the shop's limit.
      const query = new URLSearchParams({ url: url.trim(), ...(type ? { pageType: type } : {}) })
      try {
        const r = await get<PageCheck>(`/api/agent/google-page-check?${query}`, { ...httpOpts, retry: false })
        if (json) {
          process.stdout.write(JSON.stringify(r, null, 2) + '\n')
          return
        }
        const prices = r.jsonLd.products.flatMap((p) => p.offerPrices).map((o) => `${clean(o.price)} ${clean(o.currency)}`.trim())
        const lines = [
          `${clean(r.finalUrl)} (HTTP ${r.status})`,
          `Cím:          ${clean(r.title) || '–'}`,
          `Leírás:       ${clean(r.description) || '–'}`,
          `Eredeti cím:  ${clean(r.canonical.href) || '–'}${r.canonical.self ? ' (önmagára mutat)' : ''}`,
          `Főcím (h1):   ${r.h1.map(clean).filter(Boolean).join(' | ') || '–'}`,
          `Adattípusok:  ${r.jsonLd.types.map(clean).join(', ') || '–'}${prices.length ? `; ár: ${prices.join(', ')}` : ''}`,
          '',
          ...(r.problems.length
            ? r.problems.map((p) => `${SEVERITY[p.severity] ?? clean(p.severity)}: ${clean(p.message)}`)
            : ['Nem találtam hibát.']),
          '',
          'Ez a JavaScript futása előtti oldal. A betöltött oldalt böngészőben is nézd meg.',
        ]
        process.stdout.write(lines.join('\n') + '\n')
      } catch (error) {
        failCli(error, 1, { json })
      }
    })

  google.command('topic <domain>')
    .description('Hol áll egy honlap a saját témájában, és kik vezetik? Bármilyen cég oldalára, nem csak webshopra. Akár két perc, napi keret van rá; írási (write) jogú kulcs kell hozzá')
    .addOption(new Option('--part <rész>', 'google = helyezések és vezetők, ai = kit ajánlanak az AI-asszisztensek').choices(['google', 'ai']).default('google'))
    .action(async (value: string, o: { part: string }, cmd: Command) => {
      const domain = value.trim().replace(/^https?:\/\//i, '').replace(/[/?#].*$/, '').toLowerCase()
      if (!/^[^\s.]+(?:\.[^\s.]+)+$/.test(domain)) failCli(`Érvénytelen domain: "${value}". Például: haszno google topic pelda.hu`, 2)
      await answer(cmd, httpOpts, () => siteTopic(domain, o.part, httpOpts), topicLines, topicHint)
    })
}
