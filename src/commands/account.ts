/**
 * CLI commands — account domain.
 *
 * Top-level subcommands:
 *   haszno login                     bejelentkezés a böngészőben (--password: e-mail+jelszó) → token mentése
 *   haszno logout                    token törlése a konfigurációs fájlból
 *   haszno whoami                    aktuális felhasználó megjelenítése
 *   haszno configure                 API kulcs közvetlen mentése (régi flow, alias-szerű)
 *   haszno doctor [--fix]            ugyanaz, mint az account doctor
 *
 * account sub-group:
 *   haszno account ping              check API connectivity (exit 0 ok, 1 hiba)
 *   haszno account whoami            identity + settings summary
 *   haszno account stats             dashboard product & order counts
 *   haszno account impact            profit impact metrics
 *   haszno account suppliers         list own suppliers
 *   haszno account settings          show current pricing settings
 *   haszno account settings update   update pricing settings (write, --yes or confirm)
 *   haszno account version           show CLI version and API connectivity
 *
 * Config file format (~/.config/haszno/config.json):
 *   {
 *     "apiUrl": "https://haszno.com",   // optional, overrides default
 *     "apiKey": "haszno_live_..."       // shop token (written by `haszno login`)
 *   }
 * This file is shared with the MCP server (haszno-mcp) — running `haszno login`
 * once configures both the CLI and the MCP server.
 */

import { parseWhole } from '../client/numbers.js'
import { chmodSync, existsSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { createInterface } from 'node:readline'
import type { Command } from 'commander'
import { ShopTokenNotSupportedError, type HasznoClient } from '../client/index.js'
import { CONFIG_PATH, readConfigFile, readConfigObject, type HasznoConfig } from '../client/config.js'
import { get, isShopToken, type HttpOptions } from '../client/http.js'
import { cliLogin, type ShopLoginResult } from '../client/shop.js'
import { type BrowserLoginOptions, type IssuedKey, type KeyScope, requestKeyInBrowser } from '../client/browser-login.js'
import { HasznoApiError } from '../client/error.js'
import { checkDoctor, doctorPermissions } from '../client/doctor.js'
import { exitCli, failCli, redactSecrets, writeCliError } from '../client/cli-error.js'
import { type AgentEnv } from '../client/agents.js'
import { type Fix, planFixes } from '../client/doctor-fix.js'
import { resolveConnection, sameOrigin } from '../client/config.js'

export { CONFIG_PATH, LEGACY_CONFIG_PATH, readConfigFile, type HasznoConfig } from '../client/config.js'

// ── Config file ──────────────────────────────────────────────────────────────

export function writeConfigFile(config: HasznoConfig, configPath = CONFIG_PATH): void {
  const dir = dirname(configPath)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  // `mode` applies to a new file only: tighten an existing one before the credentials go into it.
  if (existsSync(configPath)) chmodSync(configPath, 0o600)
  writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 })
}

/**
 * Saved credentials belong to one server: when the saved address moves to another origin, they do not move with it.
 * Returns the names of the dropped credentials.
 */
function dropForeignCredentials(config: object, apiUrl: string | undefined): string[] {
  const saved = config as Record<string, unknown>
  if (!apiUrl || sameOrigin(apiUrl, saved['apiUrl'] as string | undefined)) return []
  const dropped = ['apiKey', 'basicAuth', 'adminToken'].filter((key) => saved[key])
  for (const key of ['apiKey', 'basicAuth', 'adminToken', 'adminApiUrl', 'userEmail', 'userName', 'shopName']) delete saved[key]
  return dropped
}

function reportDropped(dropped: string[]): void {
  if (!dropped.length) return
  process.stderr.write(`A cím másik szerverre mutat, ezért a régi szerverhez mentett hitelesítést töröltem: ${dropped.join(', ')}.\n`)
}

// ── Output helpers ───────────────────────────────────────────────────────────

function getJsonFlag(cmd: Command): boolean {
  try {
    return (cmd.optsWithGlobals() as { json?: boolean }).json === true
  } catch {
    return false
  }
}

export function printJson(data: unknown): void {
  process.stdout.write(JSON.stringify(data, null, 2) + '\n')
}

export function printKv(rows: Array<[string, string | number | boolean]>): void {
  const maxLen = Math.max(...rows.map(([k]) => k.length))
  for (const [k, v] of rows) {
    process.stdout.write(`  ${k.padEnd(maxLen)}  ${v}\n`)
  }
}

// ── Error handling ───────────────────────────────────────────────────────────

export function handleError(err: unknown): never {
  return failCli(err)
}

// ── Interactive helpers ──────────────────────────────────────────────────────

export async function askConfirm(message: string): Promise<boolean> {
  if (!process.stdin.isTTY) return false
  const rl = createInterface({ input: process.stdin, output: process.stderr })
  return new Promise<boolean>((resolve) => {
    rl.question(`${message} [y/N] `, (ans) => {
      rl.close()
      resolve(ans.toLowerCase() === 'y' || ans.toLowerCase() === 'igen')
    })
  })
}

async function askInput(message: string, output: NodeJS.WriteStream = process.stdout): Promise<string> {
  const rl = createInterface({ input: process.stdin, output })
  return new Promise<string>((resolve) => {
    rl.question(message, (ans) => {
      rl.close()
      resolve(ans.trim())
    })
  })
}

// ── Registration ─────────────────────────────────────────────────────────────

export interface RegisterAccountOptions {
  /** Override the config file path — useful in tests. */
  configPath?: string
  /** Override HTTP opts for the login call — useful in tests (inject mock fetch). */
  httpOpts?: HttpOptions
  /** Where `doctor --fix` looks for agents — overridden in tests. */
  agentEnv?: AgentEnv
  /** Latest published CLI version — overridden in tests. */
  latestVersion?: () => Promise<string | undefined>
  /** Browser opener and polling interval — overridden in tests. */
  browser?: Pick<BrowserLoginOptions, 'openUrl' | 'pollMs' | 'timeoutMs'>
}

// ── Password prompt (no echo) ─────────────────────────────────────────────────

export async function readPasswordNoEcho(prompt: string): Promise<string> {
  if (!process.stdin.isTTY) {
    // Non-TTY: read a plain line (e.g. piped input or automated test)
    const rl = createInterface({ input: process.stdin })
    return new Promise<string>((resolve) => {
      rl.once('line', (line) => { resolve(line.trim()); rl.close() })
      rl.once('close', () => resolve(''))
    })
  }
  // TTY: switch to raw mode so characters are not echoed
  process.stderr.write(prompt)
  process.stdin.setRawMode(true)
  process.stdin.resume()
  return new Promise<string>((resolve) => {
    const chars: string[] = []
    const onData = (buf: Buffer) => {
      // A pasted value arrives as one chunk, possibly with its Enter.
      for (const ch of buf.toString()) {
        if (ch === '\r' || ch === '\n') {
          process.stdin.setRawMode(false)
          process.stdin.pause()
          process.stdin.removeListener('data', onData)
          process.stderr.write('\n')
          resolve(chars.join(''))
          return
        } else if (ch === '\x03') {
          // Ctrl-C
          process.stdin.setRawMode(false)
          process.stdin.pause()
          process.exit(1)
        } else if (ch === '\x7f' || ch === '\x08') {
          // Backspace / DEL
          chars.pop()
        } else {
          chars.push(ch)
        }
      }
    }
    process.stdin.on('data', onData)
  })
}

/** `-` in place of a secret: stdin or a hidden prompt, so it stays out of the shell history and the process list. */
export async function readSecret(prompt: string): Promise<string> {
  const value = (await readPasswordNoEcho(prompt)).trim()
  if (!value) return failCli('Nem kaptam kulcsot a standard bemeneten.', 2, { code: 'credentials_required' })
  return value
}

/** Replaces `--api-key -` in argv with the secret, before anything reads the flag. */
export async function expandSecretFlag(argv: string[], read: typeof readSecret = readSecret): Promise<void> {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--api-key' && argv[i + 1] === '-') argv[i + 1] = await read('API kulcs: ')
    else if (argv[i] === '--api-key=-') argv[i] = `--api-key=${await read('API kulcs: ')}`
  }
}

/**
 * The password sign-in of `haszno login` (also used by `haszno init`): credentials from HASZNO_EMAIL /
 * HASZNO_PASSWORD or a prompt, then the token is saved. With `json` the prompts leave stdout alone.
 */
export async function signIn(
  { apiUrl, label = 'CLI', json = false }: { apiUrl?: string; label?: string; json?: boolean },
  { configPath = CONFIG_PATH, httpOpts = {} }: { configPath?: string; httpOpts?: HttpOptions } = {},
): Promise<ShopLoginResult> {
  let email = process.env['HASZNO_EMAIL'] ?? ''
  let password = process.env['HASZNO_PASSWORD'] ?? ''

  if (!email || !password) {
    if (!process.stdin.isTTY) {
      return failCli(
        'Interaktív mód TTY nélkül nem elérhető. ' +
        'Állítsd be a HASZNO_EMAIL és HASZNO_PASSWORD változókat.', 2, { code: 'credentials_required' },
      )
    }
    const output = json ? process.stderr : process.stdout
    output.write('Haszno bejelentkezés\n')
    if (!email) email = await askInput('E-mail cím: ', output)
    if (!password) password = await readPasswordNoEcho('Jelszó: ')
  }

  try {
    const result = await cliLogin({ email, password, label }, { ...httpOpts, baseUrl: apiUrl })
    saveLoginResult(result, apiUrl, configPath)
    return result
  } catch (err) {
    return handleError(err)
  }
}

/** Ask the owner for a key in the browser. The link goes to stderr, so stdout stays clean for scripts and agents. */
async function requestKey(
  { apiUrl, name, scope }: { apiUrl?: string; name: string; scope: KeyScope },
  { httpOpts = {}, browser = {} }: Pick<RegisterAccountOptions, 'httpOpts' | 'browser'> = {},
): Promise<IssuedKey> {
  if (name.length > 80) throw new Error('A kulcs neve legfeljebb 80 karakter lehet.')
  try {
    return await requestKeyInBrowser({
      ...browser, apiUrl, name, scope, httpOpts,
      onPrompt: ({ url, code }) => void process.stderr.write(
        `Hagyd jóvá a böngészőben (ha még nincs fiókod, ott ingyen regisztrálhatsz):\n\n  ${url}\n\n  Kód: ${code}\n\n` +
        'Várok a jóváhagyásra (legfeljebb 20 perc)…\n',
      ),
    })
  } catch (err) {
    // A server without this endpoint answers with a plain 401/403/404.
    if (err instanceof HasznoApiError && [401, 403, 404].includes(err.status) && !/^(pair_|demo_)/.test(err.code ?? '')) {
      throw new Error('Ez a szerver még nem tud böngészős bejelentkezést. Használd ezt: haszno login --password')
    }
    throw err
  }
}

/** Nobody can approve in a browser: credentials are in the environment, or this is a CI job. */
export const isUnattended = (): boolean =>
  Boolean(process.env['HASZNO_EMAIL'] || process.env['HASZNO_PASSWORD'] || (process.env['CI'] && !process.stdin.isTTY))

/** The browser sign-in of `haszno login` (also used by `haszno init`): the approved key is saved. */
export async function browserSignIn(
  { apiUrl, name = 'CLI', scope = 'write' }: { apiUrl?: string; name?: string; scope?: KeyScope },
  { configPath = CONFIG_PATH, httpOpts, browser }: Pick<RegisterAccountOptions, 'configPath' | 'httpOpts' | 'browser'> = {},
): Promise<IssuedKey> {
  const key = await requestKey({ apiUrl, name, scope }, { httpOpts, browser })
  const saved: HasznoConfig & Record<string, unknown> = { ...readConfigFile(configPath), ...readConfigObject(configPath) }
  // The account behind the new key may be another one: whoami must not show the old name.
  delete saved['userEmail']
  delete saved['userName']
  reportDropped(dropForeignCredentials(saved, apiUrl).filter((name) => name !== 'apiKey'))
  writeConfigFile({ ...saved, apiKey: key.token, ...(apiUrl ? { apiUrl } : {}), shopName: key.shopName } as HasznoConfig, configPath)
  return key
}

/** Persist a successful cli-login result (token + user info) — shared by `login` and `signup`. */
export function saveLoginResult(result: ShopLoginResult, apiUrl: string | undefined, configPath = CONFIG_PATH): void {
  const existing: HasznoConfig & Record<string, unknown> = {
    ...readConfigFile(configPath),
    ...readConfigObject(configPath),
  }
  reportDropped(dropForeignCredentials(existing, apiUrl).filter((name) => name !== 'apiKey'))
  existing.apiKey = result.token
  if (apiUrl) existing.apiUrl = apiUrl
  // Store user info for `whoami` without needing a server call
  existing['userEmail'] = result.user.email
  existing['userName'] = result.user.name
  existing['shopName'] = result.user.shopName
  writeConfigFile(existing, configPath)
}

export function registerAccountCommands(
  program: Command,
  client: HasznoClient,
  { configPath = CONFIG_PATH, httpOpts = {}, browser = {}, agentEnv = {}, latestVersion }: RegisterAccountOptions = {},
): void {
  const askInBrowser = (apiUrl: string | undefined, name: string, scope: KeyScope): Promise<IssuedKey> =>
    requestKey({ apiUrl, name, scope }, { httpOpts, browser })
  const serverUrl = (own: string | undefined, cmd: Command): string | undefined =>
    own ?? (cmd?.optsWithGlobals() as { apiUrl?: string } | undefined)?.apiUrl ?? (process.env['HASZNO_API_URL'] || undefined)

  // ── login (top-level, browser approval or email+password → token) ─────────────────────────────
  program
    .command('login')
    .description('Bejelentkezés a böngészőben; az API-token elmentése (~/.config/haszno/config.json)')
    .option('--api-url <url>', 'Haszno API alap URL-je (env: HASZNO_API_URL)')
    .option('--label <name>', 'Token neve (alapért.: "CLI")', 'CLI')
    .option('--password', 'Bejelentkezés e-mail-címmel és jelszóval, böngésző nélkül')
    .option('--read-only', 'Csak olvasási jogú tokent kér')
    .option('--show-token', 'Token megjelenítése mentés után')
    .action(
      async (
        opts: { apiUrl?: string; label?: string; showToken?: boolean; password?: boolean; readOnly?: boolean },
        cmd: Command,
      ) => {
        // A token ahhoz a szerverhez tartozik, ahol kiadták: a környezeti változóból jövő URL-t is elmentjük.
        // Without either, the saved server: a new key must not end up next to another server's address.
        const apiUrl = serverUrl(opts.apiUrl, cmd) ?? readConfigFile(configPath).apiUrl

        if (!opts.password && !isUnattended()) {
          try {
            const key = await browserSignIn(
              { apiUrl, name: opts.label, scope: opts.readOnly ? 'read' : 'write' }, { configPath, httpOpts, browser })
            if (getJsonFlag(cmd)) {
              printJson({ authenticated: true, shopName: key.shopName, scope: key.scope, expiresAt: key.expiresAt, configPath })
            } else {
              process.stdout.write(
                `Bejelentkezve: ${key.shopName} (${key.scope === 'write' ? 'módosíthat is' : 'csak olvasás'})\n` +
                `Token elmentve: ${configPath} (lejár: ${key.expiresAt.slice(0, 10)})\n`,
              )
              if (opts.showToken) process.stdout.write(`Token: ${key.token}\n`)
            }
          } catch (err) {
            handleError(err)
          }
          return
        }

        // The password route always gives a writing token: say so instead of handing out more than was asked for.
        if (opts.readOnly) failCli('A --read-only csak böngészős bejelentkezéssel működik (jelszóval és terminál nélkül nem). Olvasási tokent a Haszno API-kulcsok oldalán is készíthetsz.', 2, { json: getJsonFlag(cmd), code: 'invalid_option' })
        // A half-filled environment or a CI job without a terminal stops in signIn with exit code 2; it reports its own errors.
        const result = await signIn({ apiUrl, label: opts.label }, { configPath, httpOpts })

        process.stdout.write(
          `Bejelentkezve: ${result.user.name} <${result.user.email}>${result.user.shopName ? ` (${result.user.shopName})` : ''}\n` +
          `Token elmentve: ${configPath}\n`,
        )
        if (opts.showToken) process.stdout.write(`Token: ${result.token}\n`)
        process.stdout.write(
          '\nMegjegyzés: az MCP szerver (haszno-mcp) is ebből a fájlból olvas,\n' +
          'ezért elegendő egyszer futtatni a `haszno login` parancsot.\n',
        )
      },
    )

  // ── logout (top-level) ────────────────────────────────────────────────────
  program
    .command('logout')
    .description('API-token visszavonása és törlése a konfigurációs fájlból')
    .action(async (_opts: Record<string, unknown>, _cmd: Command) => {
      const existing: Record<string, unknown> = { ...readConfigObject(configPath) }
      const apiKey = existing['apiKey'] as string | undefined

      // Best-effort server-side revocation (Bearer token only; silently skip if no token or if call fails)
      if (apiKey && apiKey.startsWith('haszno_')) {
        const apiUrl = (existing['apiUrl'] as string | undefined) ?? 'https://haszno.com'
        try {
          const revokeOpts = { ...httpOpts, baseUrl: apiUrl, apiKey }
          const { post: httpPost } = await import('../client/http.js')
          await httpPost('/api/v1/auth/tokens/revoke-current', {}, revokeOpts)
          process.stdout.write('Token visszavonva a szerveren.\n')
        } catch {
          process.stderr.write('Figyelmeztetés: a szerver oldali token visszavonás nem sikerült (hálózati hiba vagy token már érvénytelen). A helyi token törlése folytatódik.\n')
        }
      }

      delete existing['apiKey']
      delete existing['userEmail']
      delete existing['userName']
      delete existing['shopName']
      writeConfigFile(existing as HasznoConfig, configPath)
      process.stdout.write(`Kijelentkezve. Token törölve: ${configPath}\n`)
    })

  // ── whoami (top-level) ────────────────────────────────────────────────────
  program
    .command('whoami')
    .description('Aktuális felhasználó és bejelentkezési állapot')
    .action(async (_opts: Record<string, unknown>, cmd: Command) => {
      const cfg = readConfigObject(configPath) as Record<string, unknown>
      const conn = resolveConnection(httpOpts, process.env, httpOpts.readConfig ?? (() => readConfigFile(configPath)))
      const { apiKey, baseUrl: apiUrl } = conn
      // The saved name belongs to the saved key. A key from the environment or a flag may be of another shop.
      const saved = apiKey === cfg['apiKey']
      let userEmail = saved ? cfg['userEmail'] as string | undefined : undefined
      let userName = saved ? cfg['userName'] as string | undefined : undefined
      let shopName = saved ? cfg['shopName'] as string | undefined : undefined
      if (isShopToken(apiKey) && !userEmail) {
        try {
          const me = await get<{ email?: string; name?: string; shopName?: string }>('/api/v1/auth/me', { ...httpOpts, baseUrl: apiUrl, apiKey })
          userEmail = me.email
          userName = me.name
          shopName = me.shopName
        } catch (err) {
          handleError(err)
        }
      }

      const data = { userEmail, userName, shopName, apiUrl, authenticated: !!apiKey }
      if (getJsonFlag(cmd)) {
        printJson(data)
      } else {
        if (!apiKey) {
          process.stdout.write('Nincs mentett token. Futtasd: haszno login\n')
          return
        }
        process.stdout.write(`Felhasználó: ${userName ?? '(ismeretlen)'}\n`)
        process.stdout.write(`E-mail:      ${userEmail ?? '(ismeretlen)'}\n`)
        if (shopName) process.stdout.write(`Bolt:        ${shopName}\n`)
        process.stdout.write(`API URL:     ${apiUrl}\n`)
        process.stdout.write(`Token:       ${apiKey.length > 24 ? apiKey.slice(0, 12) : ''}...\n`)
      }
    })

  // ── configure (key-based login, backward-compat) ──────────────────────────
  const configureAction = async (opts: { apiUrl?: string; apiKey?: string }, cmd?: Command) => {
    const globals = (cmd?.optsWithGlobals() ?? {}) as { apiUrl?: string; apiKey?: string }
    let apiUrl = opts.apiUrl ?? globals.apiUrl
    let apiKey = opts.apiKey ?? globals.apiKey

    if (!apiUrl && !apiKey) {
      if (!process.stdin.isTTY) {
        failCli(
          'Interaktív mód TTY nélkül nem elérhető. ' +
          'Adj meg --api-url és/vagy --api-key paramétert.', 2,
        )
        return
      }
      process.stdout.write('Haszno CLI konfiguráció\n')
      process.stdout.write(`Konfigurációs fájl: ${configPath}\n\n`)
      apiUrl = await askInput('API URL (Enter = alapértelmezett https://haszno.com): ')
      apiKey = (await readPasswordNoEcho('API kulcs: ')).trim()
    }

    const updated: HasznoConfig & Record<string, unknown> = { ...readConfigFile(configPath), ...readConfigObject(configPath) }
    const dropped = dropForeignCredentials(updated, apiUrl)
    reportDropped(apiKey ? dropped.filter((name) => name !== 'apiKey') : dropped)
    if (apiUrl) updated.apiUrl = apiUrl
    if (apiKey && apiKey !== updated.apiKey) {
      // The saved name belongs to the old key.
      for (const key of ['userEmail', 'userName', 'shopName']) delete updated[key]
      updated.apiKey = apiKey
    }

    writeConfigFile(updated, configPath)
    process.stdout.write(`Konfigurációs fájl elmentve: ${configPath}\n`)
    process.stdout.write(
      'Az HASZNO_API_URL / HASZNO_API_KEY környezeti változók és a\n' +
      '--api-url / --api-key jelzők prioritást élveznek a fájllal szemben.\n' +
      '\nMegjegyzés: az MCP szerver (haszno-mcp) is ebből a fájlból olvas,\n' +
      'ezért elegendő egyszer futtatni a `haszno configure` parancsot.\n',
    )
  }

  program
    .command('configure')
    .description('API kulcs közvetlen mentése (ajánlott: haszno configure --api-key -)')
    .option('--api-url <url>', 'Haszno API alap URL-je')
    .option('--api-key <key>', 'Haszno API kulcs; "-" = stdinről vagy rejtett kérdéssel (ajánlott)')
    .action(configureAction)

  // ── account sub-group ─────────────────────────────────────────────────────
  const account = program
    .command('account')
    .description('Fiók állapot, beállítások és egészség / account health & settings')

  // ping ─────────────────────────────────────────────────────────────────────
  account
    .command('ping')
    .description('API elérhetőség ellenőrzése (exit 0 = ok, 1 = hiba)')
    .action(async (_opts: Record<string, unknown>, cmd: Command) => {
      try {
        const result = await client.health.check()
        if (getJsonFlag(cmd)) {
          printJson(result)
        } else {
          process.stdout.write(result.ok ? 'API: OK elérhető\n' : 'API: nem válaszol\n')
        }
        if (!result.ok) exitCli(1)
      } catch (err) {
        handleError(err)
      }
    })

  // whoami ───────────────────────────────────────────────────────────────────
  account
    .command('whoami')
    .description('Azonosítás összefoglalója — bolt-tokennel /api/v1/auth/me-t hív, egyéb hitelesítésnél az API beállításait kéri le')
    .action(async (_opts: Record<string, unknown>, cmd: Command) => {
      // Detect credential mode so we route to the right endpoint
      const { resolveConnection } = await import('../client/config.js')
      const { isShopToken } = await import('../client/http.js')
      const conn = resolveConnection(httpOpts, process.env, httpOpts.readConfig)
      const isShop = isShopToken(conn.apiKey)

      try {
        if (isShop) {
          // Shop-token path: call /api/v1/auth/me (always available for Bearer)
          const { get: httpGet } = await import('../client/http.js')
          const me = await httpGet<{
            id: number; email: string; name: string; shopId: number;
            shopName: string; founderSince: string; role: string; tokenScope: string
          }>('/api/v1/auth/me', httpOpts)
          if (getJsonFlag(cmd)) {
            printJson(me)
          } else {
            process.stdout.write('Azonosítás (bolt-token):\n')
            printKv([
              ['Felhasználó:', me.name],
              ['E-mail:', me.email],
              ['Bolt:', me.shopName],
              ['Token hatókör:', me.tokenScope],
              ['Szerepkör:', me.role],
            ])
            process.stdout.write('\nElérhető parancscsoportok ebben a módban:\n')
            process.stdout.write('  haszno products   haszno orders   haszno proposals list/propose\n')
            process.stdout.write('  haszno shop       haszno account me / doctor\n')
            if (me.tokenScope === 'read') {
              process.stdout.write('\nFigyelmeztetés: csak olvasási token — haszno proposals propose és write műveletek 403-at adnak.\n')
            }
          }
        } else {
          // Legacy path: health + settings
          const [health, settings] = await Promise.all([
            client.health.check(),
            client.settings.get(),
          ])
          if (getJsonFlag(cmd)) {
            printJson({ health, settings })
          } else {
            process.stdout.write('Kapcsolat:\n')
            printKv([['API:', health.ok ? 'OK' : 'HIBA']])
            process.stdout.write('\nÁrazási beállítások:\n')
            printKv([
              ['Alákínálás (undercutPct):', `${settings.undercutPct}%`],
              ['Min. haszon (minMarginPct):', `${settings.minMarginPct}%`],
              ['ÁFA (vatPct):', `${settings.vatPct}%`],
              ['Automatizmus:', settings.automationPaused ? 'szünetel' : 'aktív'],
            ])
          }
        }
      } catch (err) {
        handleError(err)
      }
    })

  // stats ────────────────────────────────────────────────────────────────────
  account
    .command('stats')
    .description('Irányítópult összefoglaló / dashboard product & order counts')
    .action(async (_opts: Record<string, unknown>, cmd: Command) => {
      try {
        const stats = await client.stats.get()
        if (getJsonFlag(cmd)) {
          printJson(stats)
        } else {
          process.stdout.write('Irányítópult:\n')
          printKv([
            ['Termékek:', stats.products],
            ['Veszteséges:', stats.losing],
            ['Piaci max.:', stats.overMarket],
            ['Javítandó:', stats.toFix],
            ['Rendelések:', stats.orders],
          ])
        }
      } catch (err) {
        handleError(err)
      }
    })

  // impact ───────────────────────────────────────────────────────────────────
  account
    .command('impact')
    .description('Haszon-mero / profit impact metrics')
    .option('--days <n>', 'Visszatekintesi napok szama', '30')
    .action(async (opts: { days: string }, cmd: Command) => {
      const days = parseWhole(opts.days)
      if (isNaN(days) || days < 1) {
        failCli('Ervenytelen --days ertek; pozitiv egesz szamot adj meg.', 2)
        return
      }
      try {
        const impact = await client.stats.getImpact({ days })
        if (getJsonFlag(cmd)) {
          printJson(impact)
        } else {
          process.stdout.write(`Haszon-mérő (utolsó ${impact.days} nap):\n`)
          printKv([
            ['Extra profit:', `${impact.extraProfit.toLocaleString('hu-HU')} Ft`],
            ['Alap profit:', `${impact.baseline.toLocaleString('hu-HU')} Ft`],
            ['Növekedés:', `+${impact.pctGain.toFixed(1)}%`],
            ['Rendelések:', impact.orders],
            ['Auto-forwarded:', impact.autoForwardedOrders],
          ])
        }
      } catch (err) {
        handleError(err)
      }
    })

  // suppliers ────────────────────────────────────────────────────────────────
  account
    .command('suppliers')
    .description('Sajat beszallitok listaja / list your suppliers')
    .action(async (_opts: Record<string, unknown>, cmd: Command) => {
      try {
        const suppliers = await client.suppliers.list()
        if (getJsonFlag(cmd)) {
          printJson(suppliers)
        } else {
          if (suppliers.length === 0) {
            process.stdout.write('Nincs hozzaadott beszallito.\n')
            return
          }
          process.stdout.write(`Beszallitok (${suppliers.length}):\n`)
          for (const s of suppliers) {
            const mode = s.orderMode === 'email' ? 'e-mail' : 'szimulalt'
            const net = s.network ? ' [halozat]' : ''
            process.stdout.write(
              `  #${String(s.id).padStart(3)}  ${s.name.padEnd(32)}  ${mode}${net}\n`,
            )
          }
        }
      } catch (err) {
        handleError(err)
      }
    })

  // settings (view; also parent for update) ─────────────────────────────────
  const settingsCmd = account
    .command('settings')
    .description('Árazási beállítások megtekintése / show current pricing settings')
    .action(async (_opts: Record<string, unknown>, cmd: Command) => {
      try {
        const s = await client.settings.get()
        if (getJsonFlag(cmd)) {
          printJson(s)
        } else {
          process.stdout.write('Árazási beállítások:\n')
          printKv([
            ['Alákínálás (undercutPct):', `${s.undercutPct}%`],
            ['Min. haszon (minMarginPct):', `${s.minMarginPct}%`],
            ['ÁFA (vatPct):', `${s.vatPct}%`],
            ['Automatizmus:', s.automationPaused === undefined ? 'ismeretlen' : s.automationPaused ? 'szünetel' : 'aktív'],
          ])
        }
      } catch (err) {
        handleError(err)
      }
    })

  settingsCmd
    .command('update')
    .description('Árazási beállítások frissítése (írási művelet)')
    .option('--undercut-pct <n>', 'Alákínálás százaléka (pl. 2 = 2%-kal a piaci ár alá)')
    .option('--min-margin-pct <n>', 'Minimalis haszon % (pl. 10)')
    .option('--vat-pct <n>', 'ÁFA % (pl. 27)')
    .option('--yes', 'Megerosites keres nelkul / skip confirmation')
    .action(async (
      opts: { undercutPct?: string; minMarginPct?: string; vatPct?: string; yes?: boolean },
      cmd: Command,
    ) => {
      if (!opts.undercutPct && !opts.minMarginPct && !opts.vatPct) {
        failCli('Legalabb egy opciót adj meg: --undercut-pct, --min-margin-pct, --vat-pct', 2)
        return
      }

      const undercutPct =
        opts.undercutPct !== undefined ? parseFloat(opts.undercutPct) : undefined
      const minMarginPct =
        opts.minMarginPct !== undefined ? parseFloat(opts.minMarginPct) : undefined
      const vatPct =
        opts.vatPct !== undefined ? parseFloat(opts.vatPct) : undefined

      if (
        (undercutPct !== undefined && (isNaN(undercutPct) || undercutPct < 0)) ||
        (minMarginPct !== undefined && (isNaN(minMarginPct) || minMarginPct < 0)) ||
        (vatPct !== undefined && (isNaN(vatPct) || vatPct < 0))
      ) {
        failCli('Ervenytelen szam; az ertekeknek nem negativ szamoknak kell lenniuk.', 2)
        return
      }

      if (!opts.yes) {
        if (!process.stdin.isTTY) {
          failCli('Irasi muvelethez --yes szukseges nem-interaktiv modban.', 2, { code: 'confirmation_required' })
          return
        }
        const ok = await askConfirm('Biztosan frissíted az árazási beállításokat?')
        if (!ok) {
          process.stdout.write('Megszakitva.\n')
          exitCli(0)
          return
        }
      }

      try {
        const current = await client.settings.get()
        const body = {
          undercutPct: undercutPct ?? current.undercutPct,
          minMarginPct: minMarginPct ?? current.minMarginPct,
          vatPct: vatPct ?? current.vatPct,
        }
        const updated = await client.settings.update(body)
        if (getJsonFlag(cmd)) {
          printJson(updated)
        } else {
          process.stdout.write('Beállítások frissítve:\n')
          printKv([
            ['Alácínzás:', `${updated.undercutPct}%`],
            ['Min. haszon:', `${updated.minMarginPct}%`],
            ['ÁFA:', `${updated.vatPct}%`],
          ])
        }
      } catch (err) {
        handleError(err)
      }
    })

  // me ───────────────────────────────────────────────────────────────────────
  account
    .command('me')
    .description('Azonosítási adatok lekérése a szerverről (GET /api/v1/auth/me) — bolt-token és egyéb hitelesítési módokkal egyaránt működik')
    .action(async (_opts: Record<string, unknown>, cmd: Command) => {
      try {
        const { get: httpGet } = await import('../client/http.js')
        const me = await httpGet<{
          id: number; email: string; name: string; shopId: number;
          shopName: string; founderSince: string; role: string; tokenScope?: string
        }>('/api/v1/auth/me', httpOpts)
        if (getJsonFlag(cmd)) {
          printJson(me)
        } else {
          process.stdout.write('Azonosítás:\n')
          const rows: Array<[string, string | number | boolean]> = [
            ['Felhasználó:', me.name],
            ['E-mail:', me.email],
            ['Bolt:', me.shopName],
            ['ShopID:', me.shopId],
            ['Szerepkör:', me.role],
          ]
          if (me.tokenScope) rows.push(['Token hatókör:', me.tokenScope])
          printKv(rows)
        }
      } catch (err) {
        handleError(err)
      }
    })

  // doctor ──────────────────────────────────────────────────────────────────
  for (const [parent, name] of [[account, 'doctor'], [program, 'doctor'], [program, 'repair']] as const) parent
    .command(name)
    .description('API-kapcsolat, hitelesítés, token hatókör és MCP ellenőrzése')
    .option('--redact', 'Fiók- és boltazonosítók kihagyása a megosztható diagnózisból')
    .option('--deep', 'Az MCP-eszközlista ellenőrzése eszközök futtatása nélkül')
    .option('--all', 'Include hosted tool checks and a read-only local repair plan')
    .option('--strict', 'Kilépés 1-es kóddal, ha valamelyik kötelező ellenőrzés sikertelen')
    .option('--require <checks>', 'Vesszővel elválasztott kötelező ellenőrzések: api,auth,mcp,mcpTools (bekapcsolja a strict módot)')
    .option('--fix', 'A biztonságosan javítható hibák javítása (előbb megmutatja)')
    .option('--yes', 'A --fix javításainak jóváhagyása kérdés nélkül')
    .action(async (opts: { all?: boolean; redact?: boolean; deep?: boolean; strict?: boolean; require?: string; fix?: boolean; yes?: boolean }, cmd: Command) => {
      if (opts.all || name === 'repair') opts.deep = true
      const preview = name === 'repair' ? !opts.yes : !opts.fix
      const possible = ['api', 'auth', 'mcp', 'mcpTools'] as const
      type RequiredCheck = typeof possible[number]
      const required: RequiredCheck[] = opts.strict ? ['api', 'auth', 'mcp', ...(opts.deep ? ['mcpTools'] as const : [])] : []
      if (opts.require !== undefined) {
        required.length = 0
        for (const raw of opts.require.split(',')) {
          const check = possible.find(value => value === raw.trim())
          if (!check) failCli('A --require értékei: api,auth,mcp,mcpTools.', 2, { json: getJsonFlag(cmd) })
          if (!required.includes(check)) required.push(check)
        }
      }
      const { isShop, me: identity, ...checks } = await checkDoctor(httpOpts, {
        ...opts,
        deep: opts.deep || required.includes('mcpTools'),
      })
      const { credentialMode, api, auth, mcp, mcpTools } = checks
      const failed = required.filter(check => checks[check]?.status !== 'ok')
      const me = opts.redact ? { tokenScope: identity.tokenScope } : identity
      const permissions = doctorPermissions(isShop, auth)
      const nextSteps: { code: string; message: string; command?: string }[] = []
      if (api.status !== 'ok') nextSteps.push({
        code: 'check_api', message: 'Az API állapotpróbája sikertelen. Ellenőrizd a címet és az elérhetőséget.', command: 'haszno account ping',
      })
      if (auth.status === 'missing' || auth.status === 'unauthenticated') nextSteps.push({
        code: 'login', message: 'Nincs érvényes hitelesítés. Jelentkezz be újra.', command: 'haszno login',
      })
      else if (auth.status !== 'ok') nextSteps.push({
        code: 'check_auth', message: 'A fiók azonosítása nem sikerült.', command: 'haszno account me',
      })
      if (mcpTools?.status === 'unsupported_protocol') nextSteps.push({
        code: 'update_cli', message: 'Az MCP-szerver más protokollverziót használ. Ellenőrizd, van-e frissebb Haszno CLI.',
      })
      else if ([mcp, mcpTools].some(check => check && check.status !== 'ok' && check.status !== 'skipped')) nextSteps.push({
        code: 'check_mcp', message: 'Az MCP-próba nem sikerült. Nézd meg a külön MCP-státuszt.',
      })
      if (mcp.status === 'skipped' && auth.status === 'ok' && (failed.includes('mcp') || failed.includes('mcpTools'))) {
        nextSteps.push({ code: 'use_shop_token', message: 'Az MCP ellenőrzéséhez bolt-token szükséges.' })
      }

      // Legacy coarse-grained fields; permissions is the scope-aware replacement.
      const groups = isShop
        ? ['products (read)', 'orders (read)', 'proposals list/propose', 'shop (scope-gated)', 'account me/doctor', 'rules/import/connections list', 'catalogue search']
        : ['products', 'orders', 'proposals (all)', 'shop', 'account', 'rules', 'feeds', 'settings', 'catalogue']
      const blocked = isShop
        ? ['proposals approve/reject/rollback', 'rules (write)', 'feeds', 'settings (write)', 'import-list (write)', 'tokens list', 'billing']
        : []

      let fixes: Fix[] | undefined
      if (opts.fix || opts.all || name === 'repair') {
        let root: Command = cmd
        while (root.parent) root = root.parent
        fixes = await planFixes({
          ...agentEnv,
          configPath,
          connection: resolveConnection(httpOpts, process.env, httpOpts.readConfig ?? (() => readConfigFile(configPath))),
          authOk: auth.status === 'ok',
          version: root.version() ?? '',
          latestVersion,
        })
      }
      const json = getJsonFlag(cmd)
      const needsConfirmation = !preview && !opts.yes && !process.stdin.isTTY && Boolean(fixes?.some(fix => fix.apply))

      const data = {
        ...checks,
        me,
        availableCommandGroups: groups,
        blockedForShopToken: blocked,
        redacted: Boolean(opts.redact),
        diagnosis: { status: nextSteps.length ? 'action_required' : 'ok', nextSteps },
        permissions,
        ...(required.length > 0 && { strict: { required, failed } }),
      }

      if (!json) {
        process.stdout.write(`Hitelesítési mód: ${credentialMode}\n`)
        const status = (check: typeof api) => check.httpStatus ? `${check.status} (HTTP ${check.httpStatus})` : check.status
        process.stdout.write(`API kapcsolat:   ${status(api)}\n`)
        process.stdout.write(`Hitelesítés:     ${status(auth)}\n`)
        process.stdout.write(`MCP kézfogás:    ${status(mcp)}\n`)
        if (mcpTools) {
          const count = 'listedTools' in mcpTools ? ` – ${mcpTools.listedTools} eszköz az első oldalon${mcpTools.hasMore ? ', van további oldal' : ''}` : ''
          process.stdout.write(`MCP eszközlista: ${status(mcpTools)}${count}\n`)
        }
        if (me.name) process.stdout.write(`Felhasználó:     ${me.name}${me.shopName ? ` (${me.shopName})` : ''}\n`)
        if (me.tokenScope) process.stdout.write(`Token hatókör:   ${me.tokenScope}\n`)
        const labels: Record<string, string> = {
          public: 'Nyilvános',
          verified_scope: 'A token hatóköre engedi',
          requires_write_scope: 'Írási (write) token kell',
          shop_token_restricted: 'Bolt-token nem elég: más hitelesítés kell',
          identity_unverified: 'Nem ellenőrzött: nincs igazolt fiók',
          scope_unverified: 'Nem ellenőrzött ezzel a hitelesítéssel',
        }
        process.stdout.write('\nParancsjogosultságok (a hatókör alapján; nem futtattuk a parancsokat):\n')
        for (const [reason, label] of Object.entries(labels)) {
          const commands = permissions.filter(permission => permission.reason === reason).map(permission => permission.command)
          if (commands.length) process.stdout.write(`  ${label}: ${commands.join(', ')}\n`)
        }
        for (const { message, command } of nextSteps) {
          process.stdout.write(`\nTipp: ${message}${command ? ` → ${command}` : ''}\n`)
        }
        if (failed.length) process.stdout.write(`\nSikertelen kötelező ellenőrzések: ${failed.join(', ')}\n`)
      }

      // Each repair is shown, then confirmed. With --json the preview goes to stderr and stdout stays JSON.
      const applied: { id: string; status: string; description: string; command?: string }[] = []
      const out = json ? process.stderr : process.stdout
      if (fixes && !fixes.length) out.write('\nNincs javítandó.\n')
      for (const fix of fixes ?? []) {
        out.write(`\n${fix.description}\n${fix.detail ? `${fix.detail}\n` : ''}${fix.command ? `Futtasd: ${fix.command}\n` : ''}`)
        let status = 'manual'
        if (fix.apply && preview) status = 'preview'
        else if (fix.apply && needsConfirmation) status = 'needs_confirmation'
        else if (fix.apply && !opts.yes && !(await askConfirm('Javítsam?'))) status = 'skipped'
        else if (fix.apply) {
          try {
            const note = fix.apply()
            out.write(`Javítva.${note ? ` ${note}` : ''}\n`)
            status = 'fixed'
          } catch (error) {
            process.stderr.write(`Hiba: ${redactSecrets(error instanceof Error ? error.message : String(error))}\n`)
            status = 'failed'
          }
        }
        applied.push({ id: fix.id, status, description: fix.description, command: fix.command })
      }
      if (json) printJson(fixes ? { ...data, fixes: applied } : data)
      if (applied.some(fix => fix.status === 'failed')) process.exitCode = 1
      if (needsConfirmation) {
        writeCliError('Irasi muvelethez --yes szukseges nem-interaktiv modban.', { json, code: 'confirmation_required' })
        process.exitCode = 2
      }
      // Let piped stdout drain before the process exits.
      if (failed.length && !needsConfirmation) process.exitCode = 1
    })

  // version ──────────────────────────────────────────────────────────────────
  account
    .command('version')
    .description('CLI verzio es API kapcsolat ellenorzese / CLI version + connectivity check')
    .action(async (_opts: Record<string, unknown>, cmd: Command) => {
      let cliVersion = '0.1.0'
      try {
        let root: Command = cmd
        while (root.parent) root = root.parent
        cliVersion = root.version() ?? cliVersion
      } catch { /* keep default */ }

      let apiStatus = 'unreachable'
      try {
        const health = await client.health.check()
        apiStatus = health.ok ? 'ok' : 'error'
      } catch { /* ignore */ }

      const data = { version: cliVersion, api: apiStatus }
      if (getJsonFlag(cmd)) {
        printJson(data)
      } else {
        process.stdout.write(`haszno ${cliVersion}\n`)
        process.stdout.write(`API: ${apiStatus === 'ok' ? 'OK elérhető' : 'nem elérhető'}\n`)
      }
    })

  // ── tokens (top-level) ────────────────────────────────────────────────────
  // Note: GET /api/auth/tokens and DELETE /api/auth/tokens/:id require session
  // authentication (not Bearer token). These commands work only when called with
  // session credentials. POST /api/auth/tokens/revoke-current requires Bearer.
  const tokens = program
    .command('tokens')
    .description('API tokenek kezelése')

  tokens
    .command('list')
    .description('Aktív API tokenek listája (session-alapú hitelesítés szükséges)')
    .action(async (_opts: Record<string, unknown>, cmd: Command) => {
      try {
        if (isShopToken(resolveConnection(httpOpts, process.env, httpOpts.readConfig ?? (() => readConfigFile(configPath))).apiKey)) {
          throw new ShopTokenNotSupportedError('tokens list')
        }
        const { get: httpGet } = await import('../client/http.js')
        const items = await httpGet<Array<{ id: number; name: string; scope: string; createdAt: string; lastUsedAt: string | null; expiresAt: string | null }>>('/api/v1/auth/tokens', httpOpts)
        if (getJsonFlag(cmd)) {
          printJson(items)
        } else {
          if (!Array.isArray(items) || items.length === 0) {
            process.stdout.write('Nincs aktív token.\n')
            return
          }
          process.stdout.write('Aktív tokenek:\n')
          for (const t of items) {
            const expires = t.expiresAt ? t.expiresAt.slice(0, 10) : 'nem jár le'
            const lastUsed = t.lastUsedAt ? t.lastUsedAt.slice(0, 10) : 'soha'
            process.stdout.write(`  #${t.id}  ${t.name.padEnd(20)}  ${t.scope.padEnd(12)}  lejár: ${expires}  utoljára: ${lastUsed}\n`)
          }
        }
      } catch (err) {
        handleError(err)
      }
    })

  tokens
    .command('create')
    .description('Új API-kulcs kérése; a tulajdonos a böngészőben hagyja jóvá (AI-ügynök is indíthatja)')
    .requiredOption('--name <name>', 'A kulcs neve, pl. "Raktárprogram"')
    .option('--write', 'Módosíthat is (alapból csak olvas)')
    .option('--api-url <url>', 'Haszno API alap URL-je (env: HASZNO_API_URL)')
    .action(async (opts: { name: string; write?: boolean; apiUrl?: string }, cmd: Command) => {
      try {
        // A new key for another program belongs to the server this CLI is configured for.
        const apiUrl = serverUrl(opts.apiUrl, cmd) ?? readConfigFile(configPath).apiUrl
        const key = await askInBrowser(apiUrl, opts.name, opts.write ? 'write' : 'read')
        if (getJsonFlag(cmd)) printJson({ name: opts.name, ...key })
        else {
          process.stderr.write(`A kulcs elkészült (${key.shopName}, lejár: ${key.expiresAt.slice(0, 10)}). Csak most látható, mentsd el:\n`)
          process.stdout.write(`${key.token}\n`)
        }
      } catch (err) {
        handleError(err)
      }
    })

  tokens
    .command('revoke <id>')
    .description('API token visszavonása azonosító alapján (session-alapú hitelesítés szükséges)')
    .action(async (idStr: string, _opts: Record<string, unknown>, cmd: Command) => {
      const id = parseWhole(idStr)
      if (isNaN(id) || id <= 0) {
        failCli('Érvénytelen token azonosító.', 2)
        return
      }
      try {
        const { del: httpDel } = await import('../client/http.js')
        const result = await httpDel<{ ok: boolean }>(`/api/v1/auth/tokens/${id}`, httpOpts)
        if (getJsonFlag(cmd)) printJson(result)
        else process.stdout.write(`Token #${id} visszavonva.\n`)
      } catch (err) {
        handleError(err)
      }
    })
}
