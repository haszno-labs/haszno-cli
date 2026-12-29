import type { Command } from 'commander'
import { existsSync, readdirSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { createInterface } from 'node:readline'
import { type HasznoClient, type HttpOptions, isShopToken } from '../client/index.js'
import { profilesDir, readConfigObject, resolveConnection } from '../client/config.js'
import { join } from 'node:path'
import { terminalJson } from '../client/text.js'
import { DAILY_LIMIT_CODES, HasznoApiError, NetworkError } from '../client/error.js'
import { mcpJson } from '../client/mcp-json.js'
import { sanitize, truncate } from '../tui/screen.js'
import { todayLines } from './today.js'

export function registerOperations(program: Command, client: HasznoClient, opts: HttpOptions, profile: string) {
  const shop = isShopToken(resolveConnection(opts).apiKey)
  const json = () => Boolean(program.opts().json)
  const line = (s: string) => console.log(truncate(sanitize(s), process.stdout.columns || 120))
  const profiles = program.command('profiles').alias('profile').description('Saved logins: use --profile NAME login to create one')
  function list() {
    const names = existsSync(profilesDir) ? readdirSync(profilesDir, { withFileTypes: true })
      .filter(d => d.isDirectory() && d.name !== 'default' && /^[a-z0-9][a-z0-9_-]{0,47}$/.test(d.name))
      .map(d => d.name).filter(name => {
        const config = readConfigObject(join(profilesDir, name, 'config.json'))
        return config.apiKey || config.basicAuth || config.adminToken
      }) : []
    const profiles = ['default', ...names]
    if (json()) console.log(JSON.stringify({ active: profile, profiles }))
    else for (const name of profiles) line((profile === name ? '* ' : '  ') + name)
  }
  profiles.action(list)
  profiles.command('list').action(list)

  async function status() {
      if (shop) {
        const data = await mcpJson<Parameters<typeof todayLines>[0]>('haszno_today', {}, { ...opts, timeoutMs: 120_000 })
        if (json()) console.log(terminalJson(data))
        else todayLines(data).forEach(line)
      } else {
        const data = await client.stats.get()
        if (json()) console.log(terminalJson(data))
        else for (const [name, value] of Object.entries(data)) line(name + ': ' + value)
      }
  }
  program.command('status').description('Shop priorities or account statistics (read only)').action(status)
  program.command('dashboard').description('Shop dashboard: refresh on Enter, q to quit').action(async () => {
    await status()
    if (json() || !process.stdin.isTTY || !process.stdout.isTTY) return
    const ui = createInterface({ input: process.stdin, output: process.stdout })
    ui.setPrompt('Enter: frissítés · q: kilépés > ')
    try {
      ui.prompt()
      for await (const input of ui) {
        if (input.trim().toLowerCase() === 'q') break
        if (!input.trim()) await status()
        ui.prompt()
      }
    } finally { ui.close() }
  })

  program.command('diagnose <area>').description('Check checkout readiness in the saved webshop draft, without a test payment')
    .option('--slug <slug>', 'Webshop slug')
    .action(async (area: string, { slug }) => {
      if (area !== 'checkout' || !shop) throw new Error('Use diagnose checkout with a shop token.')
      const health = await mcpJson<{ readiness?: unknown }>('haszno_webshop_health', { slug, outside: false }, opts)
      if (health?.readiness == null) throw new Error('Checkout readiness unavailable.')
      console.log(terminalJson({ readiness: health.readiness, livePaymentTested: false }, json() ? 0 : 2))
    })

  program.command('logs').description('Recent shop actions or account rule runs (read only)')
    .option('--follow', 'Poll every 30 seconds; Ctrl-C to stop')
    .action(async ({ follow }) => {
      let seen = new Set<string>()
      async function poll() {
        const rows = shop
          ? (await client.manager.listActions({ limit: 50 })).map(({ id, status, createdAt }) => ({ id, status, at: createdAt }))
          : (await client.rules.listRuns({ limit: 50 })).map(({ id, at, summary }) => ({ id, at, summary }))
        const next = new Set<string>()
        for (const row of rows.reverse()) {
          const key = terminalJson(row)
          if (!seen.has(key)) {
            if (json()) console.log(key)
            else line(row.at + ' #' + row.id + ' ' + ('status' in row ? row.status : row.summary))
          }
          next.add(key)
        }
        seen = next
      }
      do {
        let delay = 30_000
        try { await poll() } catch (error) {
          const temporary = error instanceof NetworkError || (error instanceof HasznoApiError &&
            (error.status >= 500 || (error.status === 429 && !DAILY_LIMIT_CODES.includes(error.code ?? ''))))
          if (!follow || !temporary) throw error
          if (error instanceof HasznoApiError) delay = Math.max(delay, error.retryAfterMs ?? 0)
          process.stderr.write('Temporary log retrieval failure; waiting before retry.\n')
        }
        while (follow && delay > 0) {
          const part = Math.min(delay, 2_147_483_647)
          await sleep(part)
          delay -= part
        }
      } while (follow)
    })
}
