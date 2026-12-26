/**
 * A word to the Haszno team, and a GitHub star.
 *
 *   haszno feedback <message...> [--kind hiba|otlet|dicseret] [--email <address>] [--yes]
 *   haszno star [message...] [--yes]
 *
 * Both show the exact text first and act only after a yes. A star is always the user's own decision: GitHub forbids
 * automated and rewarded stars, so nothing is offered for one and it is never given without asking.
 * The message opens a conversation in the team's support inbox (POST /api/support/conversations).
 */
import { execFile } from 'node:child_process'
import { stripVTControlCharacters } from 'node:util'
import { Option, type Command } from 'commander'
import { declined, exitCli, failCli, redactSecrets } from '../client/cli-error.js'
import { shellQuote } from '../client/did-you-mean.js'
import { HasznoApiError } from '../client/error.js'
import { resolveConnection } from '../client/config.js'
import { assertSecureUrl } from '../client/secure-url.js'
import { post, type HttpOptions } from '../client/http.js'
import { CLI_VERSION } from '../client/version.js'
import { askConfirm, isTTY } from './api.js'

export const REPOS = ['haszno-labs/haszno-cli', 'haszno-labs/haszno-mcp', 'haszno-labs/haszno-skill'] as const
const KINDS = { hiba: 'Hiba', otlet: 'Ötlet', dicseret: 'Dicséret' } as const
type Kind = keyof typeof KINDS
/** The server takes more; a report should stay short. */
export const MAX_MESSAGE = 1500

export interface FeedbackDeps extends HttpOptions {
  /** Runs GitHub's own CLI with the user's sign-in; injectable for tests. */
  gh?: (args: string[]) => Promise<{ ok: boolean; out: string }>
  confirm?: (question: string) => Promise<boolean>
}

const runGh: NonNullable<FeedbackDeps['gh']> = (args) => new Promise((resolve) => {
  // Another host in GH_HOST has other accounts and none of these repositories.
  execFile('gh', ['api', '--hostname', 'github.com', ...args], { timeout: 20_000, windowsHide: true }, (error, stdout, stderr) =>
    resolve({ ok: !error, out: `${stdout}${error ? stderr : ''}` }))
})

const short = (repo: string) => repo.split('/')[1]!
const say = (text: string) => { process.stderr.write(`${text}\n`) }

/** Everything that is sent, so that the preview and the message cannot differ. */
export function feedbackBody({ message, kind, starred = [] }: { message?: string; kind?: Kind; starred?: readonly string[] }): string {
  const title = kind ? KINDS[kind] : starred.length && !message ? 'GitHub-csillag' : 'Visszajelzés'
  return [
    `[${title} a haszno parancssorból]`,
    ...(message ? [message] : []),
    ...(starred.length ? [`GitHub-csillagot kapott: ${starred.map(short).join(', ')}`] : []),
    `haszno-cli ${CLI_VERSION}, node ${process.versions.node.split('.')[0]}, ${process.platform}`,
  ].join('\n')
}

function readMessage(words: string[]): string {
  // What the terminal would swallow must not be sent either: the preview has to show everything.
  const plain = stripVTControlCharacters(words.join(' ')).replace(/\r\n?/g, '\n').replace(/(?!\u200d)[^\P{C}\n]/gu, ' ')
  const message = redactSecrets(plain).trim()
  if (message.length > MAX_MESSAGE) failCli(`Az üzenet legfeljebb ${MAX_MESSAGE} karakter lehet (most ${message.length}).`, 2)
  return message
}

/** Failures from before there was a connection: the server cannot have seen anything. */
const NOT_REACHED = ['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH']

type Sent = { sent: true } | { sent: false | null; error: string; code: string }

/**
 * Sends without the key: the preview does not name the account, and a limited or demo key would be refused here.
 * `sent: null` when the message may have arrived; nobody can look that up afterwards.
 */
async function send(body: string, email: string | undefined, opts: HttpOptions): Promise<Sent> {
  try {
    assertSecureUrl(resolveConnection(opts, process.env, opts.readConfig).baseUrl)
  } catch (err) {
    return { sent: false, error: redactSecrets((err as Error).message), code: 'insecure_url' }
  }
  try {
    await post('/api/support/conversations', { body, topic: 'egyeb', locale: 'hu', ...(email ? { email } : {}) }, { ...opts, anonymous: true })
    return { sent: true }
  } catch (err) {
    if (err instanceof HasznoApiError && err.status < 500) return { sent: false, error: redactSecrets(err.message), code: err.code ?? 'refused' }
    // lostWriteError → fetch's "fetch failed" → the system error.
    const code = ((err as Error).cause as { cause?: { code?: string } } | undefined)?.cause?.code
    if (code && NOT_REACHED.includes(code)) return { sent: false, error: `A Haszno szervere nem érhető el (${code}). Később próbáld újra.`, code: 'network_error' }
    return { sent: null, error: UNCERTAIN, code: 'uncertain' }
  }
}
const UNCERTAIN = 'Nem tudjuk biztosan, hogy a visszajelzés megérkezett-e. Ne küldd el újra, mert lehet, hogy megvan.'

async function agreed(yes: boolean | undefined, json: boolean, question: string, deps: FeedbackDeps): Promise<boolean> {
  if (yes) return true
  if (!deps.confirm && !isTTY()) { declined(json, false); return false }
  if (await (deps.confirm ?? askConfirm)(question)) return true
  declined(json, true)
  return false
}

const indented = (text: string) => text.split('\n').map((line) => `  ${line}`).join('\n')

export function registerFeedbackCommands(program: Command, deps: FeedbackDeps = {}): void {
  const { gh = runGh, confirm: _confirm, ...http } = deps

  program.command('feedback <message...>')
    .description('Üzenj a Haszno csapatának: hiba, ötlet vagy dicséret. Küldés előtt megmutatja a szöveget')
    .addOption(new Option('--kind <fajta>', 'miről szól').choices(Object.keys(KINDS)))
    .option('--email <cím>', 'erre a címre kapsz választ; nélküle nem tudunk válaszolni')
    .option('--yes', 'küldés kérdés nélkül')
    .action(async (words: string[], opts: { kind?: Kind; email?: string; yes?: boolean }, cmd: Command) => {
      const json = cmd.optsWithGlobals().json === true
      const message = readMessage(words)
      if (!message) failCli('Írd meg az üzenetet, például: haszno feedback "Jó lenne egy havi összesítő"', 2)
      if (opts.email !== undefined && !/^[^\s@\p{C}]+@[^\s@\p{C}]+\.[^\s@\p{C}]+$/u.test(opts.email)) failCli('A --email után egy e-mail-címet adj meg.', 2)
      const body = feedbackBody({ message, kind: opts.kind })
      say(`Ezt küldjük a Haszno csapatának:\n${indented(body)}${opts.email ? `\n  Válaszcím: ${opts.email}` : ''}`)
      if (!await agreed(opts.yes, json, 'Mehet?', deps)) return
      const result = await send(body, opts.email, http)
      if (!result.sent) failCli(result.error, 1, { json, code: result.code })
      console.log(json ? JSON.stringify({ sent: true }) : 'Köszönjük, megkaptuk.')
    })

  program.command('star [message...]')
    .description('Csillag a Haszno GitHub-kódtáraira a saját fiókodból, és egy rövid visszajelzés a csapatnak. Előbb megkérdez')
    .option('--yes', 'csillag és küldés kérdés nélkül')
    .action(async (words: string[], opts: { yes?: boolean }, cmd: Command) => {
      const json = cmd.optsWithGlobals().json === true
      const message = readMessage(words)
      const links = REPOS.map((repo) => `https://github.com/${repo}`)

      const account = await gh(['user', '--jq', '.login'])
      if (!account.ok) {
        if (json) console.log(JSON.stringify({ starred: [], already: [], failed: [], links, feedback: { sent: false }, reason: 'github_cli_unavailable' }))
        else {
          console.log(`A GitHub parancssora (gh) nem elérhető vagy nincs bejelentkezve. Csillagot itt adhatsz:\n${indented(links.join('\n'))}`)
          console.log(message ? `Az üzeneted nem ment el. Így küldheted el: haszno feedback ${shellQuote(message)}` : 'Üzenni így tudsz: haszno feedback "<üzenet>"')
        }
        exitCli(json || message ? 1 : 0)
        return
      }

      // 204: starred, 404: not yet. Anything else is unknown, and an old star must not be reported as a new one.
      const states = await Promise.all(REPOS.map(async (repo) => ({ repo, ...await gh([`user/starred/${repo}`]) })))
      const already = states.filter((s) => s.ok).map((s) => s.repo)
      const missing = states.filter((s) => !s.ok && s.out.includes('HTTP 404')).map((s) => s.repo)
      const unknown = states.filter((s) => !s.ok && !s.out.includes('HTTP 404')).map((s) => s.repo)
      if (already.length === REPOS.length && !message) {
        console.log(json ? JSON.stringify({ starred: [], already, failed: [], feedback: { sent: false } }) : 'Már mindegyiknek adtál csillagot. Köszönjük!')
        return
      }

      if (missing.length) say(`Csillagot adunk a GitHub-fiókodból (${account.out.trim()}):\n${indented(missing.join('\n'))}`)
      if (unknown.length) say(`Ezt most nem tudjuk megnézni, ezért kimarad: ${unknown.join(', ')}`)
      if (missing.length || message) {
        say(`Ezt küldjük a Haszno csapatának (a GitHub-neved nélkül):\n${indented(feedbackBody({ message, starred: missing }))}`)
        if (!await agreed(opts.yes, json, 'Mehet?', deps)) return
      }

      const results = await Promise.all(missing.map(async (repo) => ({ repo, ok: (await gh(['-X', 'PUT', `user/starred/${repo}`])).ok })))
      const starred = results.filter((r) => r.ok).map((r) => r.repo)
      const failed = [...unknown, ...results.filter((r) => !r.ok).map((r) => r.repo)]

      // Report only what really happened. A lost report must not look like a lost star.
      let feedback: Sent | { sent: false; error?: undefined } = { sent: false }
      if (starred.length || message) {
        feedback = await send(feedbackBody({ message, starred }), undefined, http)
      }

      if (json) console.log(JSON.stringify({ starred, already, failed, feedback }))
      else {
        if (starred.length) console.log(`Köszönjük a csillagot: ${starred.map(short).join(', ')}`)
        if (failed.length) console.log(`Nem sikerült: ${failed.map((repo) => `https://github.com/${repo}`).join(', ')}`)
        if (starred.length || message) console.log(feedback.sent ? 'A visszajelzésed megérkezett.' : feedback.sent === null ? UNCERTAIN : `A visszajelzést nem sikerült elküldeni: ${feedback.error}`)
      }
      if (failed.length || (message && !feedback.sent)) exitCli(1)
    })
}
