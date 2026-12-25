import { InvalidArgumentError, type Command } from 'commander'
import { stripVTControlCharacters } from 'node:util'
import { CliExit, failCli } from '../client/cli-error.js'
import { HasznoApiError, NetworkError } from '../client/error.js'
import { searchCommands } from '../client/command-search.js'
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

const OFFLINE = ['--offline', 'Csak a CLI saját parancsai között keres, szerver nélkül'] as const

export function registerCapabilityCommands(program: Command, httpOpts: HttpOptions): void {
  const run = async (query: string, cmd: Command) => {
      // The parent command takes --limit even when it is written after `search`.
      const opts = cmd.optsWithGlobals<{ json?: boolean; limit?: number; offline?: boolean }>()
      const json = opts.json === true
      const q = query.trim()
      if (!q || q.length > 160) return failCli('A keresés 1–160 karakter lehet.', 2, { json })
      /** The CLI's own commands. False when none fits, so that the server's error is shown instead. */
      const offline = (why: string): boolean => {
        const found = searchCommands(program, q, { limit: opts.limit ?? 3 })
        if (!found.length) return false
        const fallback = `${why} Ezek a CLI saját parancsai; a jogosultságot és a kockázatot a parancs súgója mutatja.`
        if (json) {
          process.stdout.write(JSON.stringify({
            schemaVersion: 1, coverage: 'offline', hasMore: false, fallback,
            matches: found.map((f) => ({ id: f.path.replaceAll(' ', '.'), title: f.description, access: 'unknown', risk: 'unknown', mcp: null, cli: `haszno ${f.path}`, guidance: `haszno help ${f.path}` })),
          }, null, 2) + '\n')
        } else {
          process.stdout.write([fallback, ...found.map((f) => `haszno ${f.path}\n  ${f.description}`)].join('\n') + '\n')
        }
        return true
      }
      if (opts.offline) {
        if (!offline('Kapcsolat nélküli keresés.')) failCli('Nincs ilyen parancs a CLI-ben.', 1, { json, code: 'not_found', hint: 'Próbáld más szavakkal, vagy nézd meg a listát: haszno --help' })
        return
      }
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
          if (!result.matches.length && !result.fallback && !offline('A szerver nem talált hozzá képességet.')) {
            process.stdout.write('Nincs találat. Próbáld más szavakkal, vagy keress végpontot: haszno api ls <szó>\n')
          }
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
        if (error instanceof CliExit) throw error
        // No connection, no sign-in or an older server: the CLI's own commands can still be searched.
        if ((error instanceof NetworkError || (error instanceof HasznoApiError && [401, 404].includes(error.status)))
          && offline(`A szerver képességkeresője nem érhető el (${error instanceof HasznoApiError ? `HTTP ${error.status}` : 'nincs kapcsolat'}).`)) return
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
    .option(...OFFLINE)
    .action(async (question: string[], _options: object, cmd: Command) => {
      if (!question.length) cmd.help({ error: true })
      await run(question.join(' '), cmd)
    })
  capabilities.command('search <query>')
    .description('Javasolt MCP-eszköz, CLI-parancs, szükséges jogosultság és kockázat')
    .option(...LIMIT)
    .option(...OFFLINE)
    .action((query: string, _options: object, cmd: Command) => run(query, cmd))
}
