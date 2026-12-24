import { InvalidArgumentError, type Command } from 'commander'
import { stripVTControlCharacters } from 'node:util'
import { failCli } from '../client/cli-error.js'
import { HasznoApiError } from '../client/error.js'
import { get, type HttpOptions } from '../client/http.js'

interface SearchResult {
  schemaVersion: number
  coverage: string
  matches: Array<{
    id: string
    title: string
    access: 'allowed' | 'blocked'
    risk: string
    mcp: string | null
    cli: string | null
    guidance: string
  }>
  hasMore: boolean
  fallback: string | null
}

function terminalText(value: unknown): string {
  return typeof value === 'string'
    ? stripVTControlCharacters(value).replace(/[\p{Cc}\p{Cf}]/gu, '')
    : ''
}

const LIMIT = ['--limit <n>', 'Találatok száma (1–5, alapértelmezett: 3)', (value: string): number => {
  if (!/^[1-5]$/.test(value)) throw new InvalidArgumentError('A limit 1 és 5 közötti egész szám.')
  return Number(value)
}] as const

export function registerCapabilityCommands(program: Command, httpOpts: HttpOptions): void {
  const run = async (query: string, cmd: Command) => {
      // The parent command takes --limit even when it is written after `search`.
      const opts = cmd.optsWithGlobals<{ json?: boolean; limit?: number }>()
      const json = opts.json === true
      const q = query.trim()
      if (!q || q.length > 160) return failCli('A keresés 1–160 karakter lehet.', 2, { json })
      const params = new URLSearchParams({ q })
      if (opts.limit !== undefined) params.set('limit', String(opts.limit))
      try {
        const result = await get<SearchResult>(`/api/agent/capabilities?${params}`, httpOpts)
        if (result?.schemaVersion !== 1 || !Array.isArray(result.matches)) {
          return failCli('A szerver nem adott támogatott képességjegyzéket.', 1, { json, code: 'capabilities_unavailable' })
        }
        if (json) {
          process.stdout.write(JSON.stringify(result, null, 2) + '\n')
        } else {
          if (result.fallback) process.stdout.write(terminalText(result.fallback) + '\n')
          for (const match of result.matches) {
            if (!match || typeof match !== 'object') continue
            const access = match.access === 'blocked' ? 'tiltott — írási (write) token szükséges'
              : match.access !== 'allowed' ? 'ismeretlen hozzáférés'
                : match.risk === 'confirm' ? 'jóváhagyás szükséges'
                  : match.risk === 'read' ? 'olvasható' : 'ellenőrizd a kockázatot a futtatás előtt'
            process.stdout.write(`${terminalText(match.title) || terminalText(match.id) || 'Névtelen képesség'} — ${access}\n`)
            if (match.mcp) process.stdout.write(`  MCP: ${terminalText(match.mcp)}\n`)
            if (match.cli) process.stdout.write(`  CLI: ${terminalText(match.cli)}\n`)
            if (match.guidance) process.stdout.write(`  ${terminalText(match.guidance)}\n`)
          }
        }
      } catch (error) {
        if (error instanceof HasznoApiError && error.status === 404) {
          return failCli('A szerver még nem kínál képességkeresőt. Tartalék: haszno api ls <query>.', 1,
            { json, code: 'capabilities_unavailable' })
        }
        return failCli(error, 1, { json })
      }
  }

  const capabilities = program.command('capabilities').description('Haszno képességek keresése feladat alapján')
    .argument('[question...]', 'a feladat saját szavakkal')
    .option(...LIMIT)
    .action(async (question: string[], _options: object, cmd: Command) => {
      if (!question.length) cmd.help({ error: true })
      await run(question.join(' '), cmd)
    })
  capabilities.command('search <query>')
    .description('Javasolt MCP-eszköz, CLI-parancs, szükséges jogosultság és kockázat')
    .option(...LIMIT)
    .action((query: string, _options: object, cmd: Command) => run(query, cmd))
}
