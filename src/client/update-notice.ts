/**
 * Tells the user that a newer CLI exists. The background updater stays within a 0.x minor,
 * so without this line an installation can stay behind for good.
 * Only notifies: one stderr line, at most once a day, and every error is swallowed.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { CONFIG_PATH } from './config.js'

const LATEST_URL = 'https://registry.npmjs.org/@haszno/cli/latest'
const DAY_MS = 24 * 60 * 60 * 1000
const TIMEOUT_MS = 1000
const stable = /^\d{1,9}\.\d{1,9}\.\d{1,9}$/

export interface NoticeOptions {
  argv?: string[]
  env?: NodeJS.ProcessEnv
  isTTY?: boolean
  /** state file: when the registry was last asked */
  file?: string
  fetch?: typeof fetch
}

function isNewer(latest: string, current: string): boolean {
  const installed = current.split('.').map(Number)
  const candidate = latest.split('.').map(Number)
  const first = candidate.findIndex((part, i) => part !== installed[i])
  return first !== -1 && candidate[first]! > installed[first]!
}

function readState(file: string): string {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return '{}'
  }
}

function checkedRecently(state: string): boolean {
  try {
    const { checkedAt } = JSON.parse(state) as { checkedAt?: unknown }
    return typeof checkedAt === 'number' && Math.abs(Date.now() - checkedAt) < DAY_MS
  } catch {
    return false
  }
}

/**
 * Call before the command runs, so the request overlaps with it; call the result afterwards to print.
 * A command that exits on its own leaves the state untouched and the next one asks again.
 */
export function startUpdateNotice(current: string, options: NoticeOptions = {}): () => Promise<void> {
  const nothing = async () => {}
  try {
    const {
      argv = process.argv.slice(2), env = process.env, isTTY = Boolean(process.stderr.isTTY),
      file = join(dirname(CONFIG_PATH), 'update-notice.json'), fetch: fetchFn = fetch,
    } = options
    // --fields implies --json.
    const json = argv.some((a) => a === '--json' || a === '--compact' || a === '--fields' || a.startsWith('--fields='))
    // `haszno completion` runs from shell start-up files.
    if (json || argv[0] === 'completion' || !isTTY || env['CI'] || env['HASZNO_NO_UPDATE_NOTICE'] !== undefined || !stable.test(current)) return nothing

    const state = readState(file)
    if (checkedRecently(state)) return nothing
    // Without a writable state file the limit cannot be kept: then do not ask at all.
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    writeFileSync(file, state, { mode: 0o600 })

    const latest: Promise<unknown> = fetchFn(LATEST_URL, { redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) })
      .then(async (response) => (response.ok ? ((await response.json()) as { version?: unknown }).version : undefined))
      .catch(() => undefined)

    return async () => {
      try {
        const version = await latest
        writeFileSync(file, JSON.stringify({ checkedAt: Date.now() }), { mode: 0o600 })
        if (typeof version === 'string' && stable.test(version) && isNewer(version, current)) {
          process.stderr.write(`Új verzió érhető el: ${current} → ${version}. Frissítés: npm i -g @haszno/cli@latest\n`)
        }
      } catch {
        // a notice must never fail a command
      }
    }
  } catch {
    return nothing
  }
}
