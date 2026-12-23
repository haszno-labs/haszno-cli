/**
 * `haszno init` — guided start: sign in, add the hosted MCP server to the local agents, install the skill.
 * Every change is shown first and confirmed one by one (or all at once with --yes).
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Command } from 'commander'
import { type AgentEnv, describePath, detectAgents, inspectEntry, mcpUrl, previewEntry, safeMcpUrl, writeEntry } from '../client/agents.js'
import { failCli, redactSecrets } from '../client/cli-error.js'
import { checkDoctor } from '../client/doctor.js'
import { CONFIG_PATH, readConfigFile, resolveConnection } from '../client/config.js'
import { type HttpOptions, isShopToken } from '../client/http.js'
import { askConfirm, browserSignIn, isUnattended, printJson, signIn } from './account.js'

/** The skill installer is run from a reviewed commit, not from a moving branch. */
const SKILL_REF = 'ab71a22efb16aea34ece271b23d59a799dbe14b0'
export const SKILL_COMMAND = `curl -fsSL https://raw.githubusercontent.com/haszno-labs/haszno-skill/${SKILL_REF}/install.sh | bash`

export interface InitOptions extends AgentEnv {
  configPath?: string
  httpOpts?: HttpOptions
  confirm?: (question: string) => Promise<boolean>
  isTTY?: () => boolean
  installSkill?: (json: boolean) => Promise<void>
  /** Whether the server accepts the configured token. */
  verifyToken?: (opts: HttpOptions) => Promise<boolean>
}

const tokenAccepted = async (opts: HttpOptions) => (await checkDoctor(opts)).auth.status === 'ok'

/** The fixed installer command; in --json mode its output goes to stderr. */
function runSkillInstaller(json: boolean): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('bash', ['-o', 'pipefail', '-c', SKILL_COMMAND], { stdio: json ? ['ignore', 2, 2] : 'inherit' })
    child.on('error', reject)
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`A skill telepítője hibával állt le (kód: ${code}).`))))
  })
}

type Status = 'added' | 'installed' | 'exists' | 'skipped' | 'unavailable' | 'failed'
interface Step { target: string; status: Status; path?: string; backup?: string; note?: string }

export function registerInitCommand(program: Command, options: InitOptions = {}): void {
  const {
    configPath = CONFIG_PATH, httpOpts = {}, home = homedir(), env = process.env,
    confirm = askConfirm, isTTY = () => Boolean(process.stdin.isTTY), installSkill = runSkillInstaller,
    verifyToken = tokenAccepted,
  } = options

  program
    .command('init')
    .description('Irányított indulás: bejelentkezés, hosztolt MCP szerver és skill az agentekhez')
    .option('--yes', 'Minden bemutatott változtatás jóváhagyása')
    .action(async (opts: { yes?: boolean }, cmd: Command) => {
      const json = cmd.optsWithGlobals().json === true
      // With --json stdout holds only the result.
      const say = (text: string) => void (json ? process.stderr : process.stdout).write(text + '\n')
      const connection = () => resolveConnection(httpOpts, env, httpOpts.readConfig ?? (() => readConfigFile(configPath)))

      // 1. Sign in (the flow of `haszno login`), unless a credential is already configured.
      let auth: 'existing' | 'signed_in' = 'existing'
      if (!connection().apiKey && !connection().basicAuth) {
        say('1. Bejelentkezés')
        // As in `haszno login`: without a given address the saved server, so a new key never ends up next to another one's.
        const apiUrl = (cmd.optsWithGlobals() as { apiUrl?: string }).apiUrl ?? (env['HASZNO_API_URL'] || undefined)
          ?? readConfigFile(configPath).apiUrl
        let name: string | null
        if (isUnattended()) name = (await signIn({ apiUrl, json }, { configPath, httpOpts })).user.name
        else {
          try {
            name = (await browserSignIn({ apiUrl }, { configPath, httpOpts })).shopName
          } catch (error) {
            return failCli(error, 1, { json })
          }
        }
        say(`Bejelentkezve: ${name}. Token elmentve: ${configPath}`)
        auth = 'signed_in'
      } else {
        say('1. Bejelentkezés: már van beállított hitelesítés.')
      }

      // 2. and 3. Plan every change before the first one is made.
      const conn = connection()
      const url = mcpUrl(conn.baseUrl)
      const agents = detectAgents({ home, env })
      // A revoked or mistyped token must not be copied into every agent's config.
      const accepted = isShopToken(conn.apiKey) && (auth === 'signed_in' ||
        await verifyToken({ ...httpOpts, baseUrl: conn.baseUrl, readConfig: httpOpts.readConfig ?? (() => readConfigFile(configPath)) }))
      const steps: Step[] = []
      const pending: Array<{ step: Step; preview: string; question: string; apply: () => Promise<void> }> = []

      for (const agent of agents) {
        const state = inspectEntry(agent, url, { home })
        const step: Step = { target: agent.id, status: 'skipped', path: agent.configPath }
        steps.push(step)
        if (state.status === 'unreadable') {
          Object.assign(step, { status: 'failed', note: state.reason })
        } else if (state.status !== 'missing') {
          Object.assign(step, { status: 'exists', note: state.status === 'wrong' ? `${state.reason} — javítás: haszno doctor --fix` : undefined })
        } else if (!isShopToken(conn.apiKey) || !safeMcpUrl(url)) {
          Object.assign(step, { status: 'unavailable', note: 'A hosztolt MCP-hez bolt-token (haszno_…) és https cím kell: haszno login' })
        } else if (!accepted) {
          Object.assign(step, { status: 'unavailable', note: 'A tokent most nem sikerült a szerverrel ellenőrizni, ezért nem írom be. Részletek: haszno doctor' })
        } else {
          const token = conn.apiKey
          pending.push({
            step,
            preview: `${agent.name} — ${describePath(agent.configPath)}\n${previewEntry(agent, url)}\n` +
              'A token a konfigurációs fájlba kerül; meglévő fájlról előbb biztonsági mentés készül.',
            question: `Hozzáadod a Haszno MCP szervert ehhez: ${agent.name}?`,
            apply: async () => {
              step.backup = writeEntry(agent, url, token)
              step.status = 'added'
            },
          })
        }
      }

      if (agents.some((a) => a.id === 'claude')) {
        const skillDir = join(env['CLAUDE_SKILL_DIR'] || join(home, '.claude', 'skills'), 'haszno')
        const step: Step = { target: 'skill', status: 'skipped', path: skillDir }
        steps.push(step)
        if (existsSync(skillDir)) step.status = 'exists'
        else {
          pending.push({
            step,
            preview: `Haszno skill — ${skillDir}\n$ ${SKILL_COMMAND}\n` +
              'A közös telepítő a CLI-t és a helyi MCP szervert is letölti a ~/.haszno mappába; meglévő haszno parancsot, ' +
              'MCP-bejegyzést és skillt nem ír felül. Ha a Claude Code-ban még nincs haszno bejegyzés, a helyi szervert regisztrálja.',
            question: 'Lefuttatod a skill telepítőjét?',
            apply: async () => {
              await installSkill(json)
              step.status = 'installed'
            },
          })
        }
      }

      say(agents.length ? `2. Talált agentek: ${agents.map((a) => a.name).join(', ')}` : '2. Nem találtam Claude Code-, Codex- vagy Cursor-telepítést.')
      for (const step of steps) {
        if (step.note || step.status === 'exists') say(`   ${step.target}: ${step.note ?? 'már be van állítva, nem módosítom.'}`)
      }

      if (pending.length && !opts.yes && !isTTY()) {
        say('Tervezett változtatások:\n\n' + pending.map((p) => p.preview).join('\n\n'))
        return failCli('Írási művelethez --yes szükséges nem interaktív módban.', 2, { json, code: 'confirmation_required' })
      }

      for (const change of pending) {
        say(`\n${change.preview}`)
        if (!opts.yes && !(await confirm(change.question))) {
          say('Kihagyva.')
          continue
        }
        try {
          await change.apply()
          say(change.step.backup ? `Kész. Biztonsági mentés: ${change.step.backup}` : 'Kész.')
        } catch (error) {
          change.step.status = 'failed'
          change.step.note = redactSecrets(error instanceof Error ? error.message : String(error))
          process.stderr.write(`Hiba: ${change.step.note}\n`)
        }
      }

      if (json) printJson({ auth, url, steps })
      else say('\nEllenőrzés: haszno doctor')
      if (steps.some((s) => s.status === 'failed')) process.exitCode = 1
    })
}
