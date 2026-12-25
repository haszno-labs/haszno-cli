/**
 * CLI commands — Google ranking of the shop (read-only).
 *
 *   haszno google guide        — the guide an AI agent follows (GET /api/agent/google-guide)
 *   haszno google check <url>  — what Google can read on one public page (GET /api/agent/google-page-check)
 */
import { Option, type Command } from 'commander'
import { stripVTControlCharacters } from 'node:util'
import { failCli } from '../client/cli-error.js'
import { get, type HttpOptions } from '../client/http.js'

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

const SEVERITY: Record<string, string> = { high: 'SÚLYOS', medium: 'KÖZEPES', low: 'KISEBB' }

/** Page texts come from other people's sites: no control characters may reach the terminal. */
const clean = (value: unknown) => typeof value === 'string'
  ? stripVTControlCharacters(value).replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim()
  : ''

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
}
