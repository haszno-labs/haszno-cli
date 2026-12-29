/**
 * One line, once in the life of an installation: that a star or a word is welcome.
 * Only for a person at a terminal, after the tenth successful command; it changes and sends nothing.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { CONFIG_PATH } from './config.js'
import type { NoticeOptions } from './update-notice.js'

export const RUNS_BEFORE_NOTICE = 10
const QUIET = ['completion', 'help', 'star', 'feedback']

export function starNotice(command: string | undefined, options: Omit<NoticeOptions, 'fetch'> = {}): void {
  try {
    const { argv = process.argv.slice(2), env = process.env, isTTY = Boolean(process.stderr.isTTY && process.stdout.isTTY),
      file = join(dirname(CONFIG_PATH), 'star-notice.json') } = options
    if (!isTTY || env['CI'] || env['HASZNO_NO_STAR_NOTICE'] !== undefined || !command || QUIET.includes(command.split('.')[0]!)) return
    if (argv.some((a) => a === '--json' || a === '--compact' || a === '--fields' || a.startsWith('--fields='))) return
    let runs = 0
    try {
      const saved = (JSON.parse(readFileSync(file, 'utf8')) as { runs?: unknown }).runs
      if (typeof saved === 'number') runs = saved
    } catch { /* first run, or an unreadable file */ }
    if (runs >= RUNS_BEFORE_NOTICE) return
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    // Saved before it is shown: without a writable file it would come back every time.
    writeFileSync(file, JSON.stringify({ runs: runs + 1 }), { mode: 0o600 })
    if (runs + 1 === RUNS_BEFORE_NOTICE) {
      process.stderr.write('Hasznos a Haszno? Egy GitHub-csillag sokat segít: haszno star. Hiba vagy ötlet: haszno feedback "<üzenet>". (Többször nem szólunk.)\n')
    }
  } catch {
    // a notice must never fail a command
  }
}
