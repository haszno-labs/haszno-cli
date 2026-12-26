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
import { Option, type Command } from 'commander'
import { declined, exitCli, failCli, redactSecrets } from '../client/cli-error.js'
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
  execFile('gh', args, { timeout: 20_000, windowsHide: true }, (error, stdout, stderr) =>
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
  const message = redactSecrets(words.join(' ')).trim()
  if (message.length > MAX_MESSAGE) failCli(`Az üzenet legfeljebb ${MAX_MESSAGE} karakter lehet (most ${message.length}).`, 2)
  return message
}

const send = (body: string, email: string | undefined, opts: HttpOptions) =>
  post<{ id: string }>('/api/support/conversations', { body, topic: 'egyeb', locale: 'hu', ...(email ? { email } : {}) }, opts)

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
      const body = feedbackBody({ message, kind: opts.kind })
      say(`Ezt küldjük a Haszno csapatának:\n${indented(body)}${opts.email ? `\n  Válaszcím: ${opts.email}` : ''}`)
      if (!await agreed(opts.yes, json, 'Mehet?', deps)) return
      try {
        await send(body, opts.email, http)
      } catch (err) { failCli(err) }
      console.log(json ? JSON.stringify({ sent: true }) : 'Köszönjük, megkaptuk.')
    })

  program.command('star [message...]')
    .description('Csillag a Haszno GitHub-kódtáraira a saját fiókodból, és egy rövid visszajelzés a csapatnak. Előbb megkérdez')
    .option('--yes', 'csillag és küldés kérdés nélkül')
    .action(async (words: string[], opts: { yes?: boolean }, cmd: Command) => {
      const json = cmd.optsWithGlobals().json === true
      const message = readMessage(words)
      const links = REPOS.map((repo) => `https://github.com/${repo}`)

      const account = await gh(['api', 'user', '--jq', '.login'])
      if (!account.ok) {
        if (json) console.log(JSON.stringify({ starred: [], already: [], failed: [], links, feedback: { sent: false }, reason: 'github_cli_unavailable' }))
        else {
          console.log(`A GitHub parancssora (gh) nem elérhető vagy nincs bejelentkezve. Csillagot itt adhatsz:\n${indented(links.join('\n'))}`)
          console.log('Üzenni így tudsz: haszno feedback "<üzenet>"')
        }
        exitCli(json ? 1 : 0)
        return
      }

      // 204: starred, 404: not yet.
      const states = await Promise.all(REPOS.map(async (repo) => ({ repo, has: (await gh(['api', `user/starred/${repo}`])).ok })))
      const already = states.filter((s) => s.has).map((s) => s.repo)
      const missing = states.filter((s) => !s.has).map((s) => s.repo)
      if (!missing.length && !message) {
        console.log(json ? JSON.stringify({ starred: [], already, failed: [], feedback: { sent: false } }) : 'Már mindegyiknek adtál csillagot. Köszönjük!')
        return
      }

      if (missing.length) say(`Csillagot adunk a GitHub-fiókodból (${account.out.trim()}):\n${indented(missing.join('\n'))}`)
      say(`Ezt küldjük a Haszno csapatának (a GitHub-neved nélkül):\n${indented(feedbackBody({ message, starred: missing }))}`)
      if (!await agreed(opts.yes, json, 'Mehet?', deps)) return

      const results = await Promise.all(missing.map(async (repo) => ({ repo, ok: (await gh(['api', '-X', 'PUT', `user/starred/${repo}`])).ok })))
      const starred = results.filter((r) => r.ok).map((r) => r.repo)
      const failed = results.filter((r) => !r.ok).map((r) => r.repo)

      // Report only what really happened. A lost report must not look like a lost star.
      let sent = false
      if (starred.length || message) {
        try {
          await send(feedbackBody({ message, starred }), undefined, http)
          sent = true
        } catch { /* named below */ }
      }

      if (json) console.log(JSON.stringify({ starred, already, failed, feedback: { sent } }))
      else {
        if (starred.length) console.log(`Köszönjük a csillagot: ${starred.map(short).join(', ')}`)
        if (failed.length) console.log(`Nem sikerült: ${failed.map((repo) => `https://github.com/${repo}`).join(', ')}`)
        if (starred.length || message) console.log(sent ? 'A visszajelzésed megérkezett.' : 'A visszajelzést nem sikerült elküldeni. Később: haszno feedback "<üzenet>"')
      }
      if (failed.length || (message && !sent)) exitCli(1)
    })
}
