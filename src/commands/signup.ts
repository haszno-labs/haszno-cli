/**
 * CLI command — `haszno signup`: Haszno-fiók (magánszemély vagy cég) létrehozása a terminálból.
 *
 *   haszno signup --email a@b.hu --name "Kis Pista" --shop-name "Pista boltja" --accept-terms
 *   haszno signup --company --company-name "Példa Kft." --company-address "1051 Budapest, Fő u. 1."
 *                 --tax-number 12345678-1-42 --email ... --name ... --shop-name ... --accept-terms
 *
 * A sikeres regisztráció után ugyanazzal az e-mail+jelszóval bejelentkezik (mint a `haszno login`),
 * és elmenti az API-tokent, így a `haszno jobs post` azonnal használható. A jelszó soha nem íródik ki.
 */

import type { Command } from 'commander'
import { CONFIG_PATH, readConfigFile, resolveConnection } from '../client/config.js'
import { assertSecureUrl } from '../client/secure-url.js'
import { docsUrl, HasznoApiError, lostWriteError, uncertainWrite } from '../client/error.js'
import { type HttpOptions } from '../client/http.js'
import { cliLogin } from '../client/shop.js'
import { failCli } from '../client/cli-error.js'
import { printJson, readPasswordNoEcho, saveLoginResult } from './account.js'

const ASZF_URL = 'https://haszno.com/aszf'
const ADATKEZELES_URL = 'https://haszno.com/adatkezeles'
const TAX_NUMBER_RE = /^\d{8}-\d-\d{2}$/

export interface RegisterSignupOptions {
  /** Override the config file path — useful in tests. */
  configPath?: string
  /** HTTP opts (baseUrl, fetch override for tests). */
  httpOpts?: HttpOptions
}

interface SignupCliOptions {
  email?: string
  password?: string
  name?: string
  shopName?: string
  company?: boolean
  companyName?: string
  companyAddress?: string
  taxNumber?: string
  taxAddress?: string
  acceptTerms?: boolean
  login?: boolean // --no-login → false
  dryRun?: boolean
  apiUrl?: string
}

function invalid(message: string): never {
  return failCli(message, 2, { code: 'invalid_input' })
}

async function postRegister(body: Record<string, unknown>, opts: HttpOptions): Promise<void> {
  const conn = resolveConnection({ baseUrl: opts.baseUrl }, process.env)
  const fetchFn = opts.fetch ?? fetch
  const url = `${conn.baseUrl}/api/auth/register`
  assertSecureUrl(url)
  let response: Response
  try {
    response = await fetchFn(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000),
    })
  } catch (err) {
    throw lostWriteError(err)
  }
  if (response.ok) return
  let message = `HTTP ${response.status}`
  let docs: string | undefined
  try {
    const json = (await response.json()) as { error?: unknown; docs?: unknown }
    docs = docsUrl(json.docs)
    if (typeof json.error === 'string' && json.error) message = json.error
    else if (json.error !== undefined) message = JSON.stringify(json.error)
  } catch {
    /* ignore */
  }
  if (response.status >= 500) message = uncertainWrite(message)
  throw new HasznoApiError(response.status, message, undefined, undefined, docs)
}

export function registerSignupCommand(
  program: Command,
  { configPath = CONFIG_PATH, httpOpts = {} }: RegisterSignupOptions = {},
): void {
  program
    .command('signup')
    .description('Haszno-fiók létrehozása (magánszemély vagy cég), majd automatikus bejelentkezés')
    .option('--email <email>', 'E-mail-cím')
    .option('--password <password>', 'Jelszó (env: HASZNO_SIGNUP_PASSWORD; TTY-n rejtett bekérés)')
    .option('--name <name>', 'Név (1–80 karakter)')
    .option('--shop-name <name>', 'Bolt/hirdetői név (alapért.: cégnév, ennek hiányában a név)')
    .option('--company', 'Céges fiók (kereskedő) létrehozása')
    .option('--company-name <name>', 'Cégnév (--company esetén kötelező)')
    .option('--company-address <address>', 'Cím / székhely (--company esetén kötelező)')
    .option('--tax-number <taxNumber>', 'Adószám, formátum: 12345678-1-42 (--company esetén kötelező)')
    .option('--tax-address <address>', 'Adózási cím (alapért.: --company-address)')
    .option('--accept-terms', `Elfogadom az ÁSZF-et (${ASZF_URL}) és az adatkezelési tájékoztatót (${ADATKEZELES_URL})`)
    .option('--no-login', 'Ne jelentkezzen be automatikusan a regisztráció után')
    .option('--dry-run', 'Csak kiírja a küldendő JSON-t (jelszó nélkül), nem küld semmit')
    .option('--api-url <url>', 'Haszno API alap URL-je (env: HASZNO_API_URL)')
    .action(async (opts: SignupCliOptions, cmd: Command) => {
      const globals = (cmd?.optsWithGlobals() ?? {}) as { apiUrl?: string; json?: boolean }
      const json = globals.json === true
      // The saved server counts too: the new key is stored next to it, so it must come from there.
      const apiUrl = opts.apiUrl ?? globals.apiUrl ?? (process.env['HASZNO_API_URL'] || undefined)
        ?? httpOpts.baseUrl ?? readConfigFile(configPath).apiUrl

      // 1) A feltételeket az ügynök nem fogadhatja el csendben.
      if (!opts.acceptTerms) {
        failCli(
          'A regisztrációhoz el kell fogadni az ÁSZF-et és az adatkezelési tájékoztatót. ' +
          `Olvasd el: ${ASZF_URL} és ${ADATKEZELES_URL} — majd add meg a --accept-terms kapcsolót.`,
          2,
          { code: 'terms_required' },
        )
      }

      // 2) Helyi validáció — hiba esetén nem megy ki kérés.
      const email = opts.email?.trim() ?? ''
      const name = opts.name?.trim() ?? ''
      const company = opts.company === true
      const companyName = opts.companyName?.trim() ?? ''
      const companyAddress = opts.companyAddress?.trim() ?? ''
      const taxNumber = opts.taxNumber?.trim() ?? ''
      const taxAddress = opts.taxAddress?.trim() || companyAddress
      const shopName = opts.shopName?.trim() || (company ? companyName : '') || name

      if (!email) invalid('Hiányzik az e-mail-cím (--email).')
      if (!name) invalid('Hiányzik a név (--name).')
      if (name.length > 80) invalid('A név legfeljebb 80 karakter lehet.')
      if (!shopName) invalid('Hiányzik a bolt neve (--shop-name).')
      if (shopName.length > 120) invalid('A bolt neve legfeljebb 120 karakter lehet.')
      if (!company && (companyName || companyAddress || taxNumber || opts.taxAddress?.trim())) {
        invalid('A céges adatokhoz (--company-name, --company-address, --tax-number, --tax-address) add meg a --company kapcsolót is.')
      }
      if (company) {
        if (companyName.length < 2 || companyName.length > 120) invalid('Céges fiókhoz add meg a cégnevet (--company-name, 2–120 karakter).')
        if (companyAddress.length < 5) invalid('Céges fiókhoz add meg a cég címét (--company-address, legalább 5 karakter).')
        if (!taxNumber) invalid('Céges fiókhoz add meg az adószámot (--tax-number, pl. 12345678-1-42).')
        if (!TAX_NUMBER_RE.test(taxNumber)) invalid('Érvénytelen adószám. A formátum: 12345678-1-42 (8 számjegy, kötőjel, 1 számjegy, kötőjel, 2 számjegy).')
        if (taxAddress.length < 5) invalid('Az adózási cím legalább 5 karakter legyen (--tax-address).')
      }

      // 3) Jelszó: kapcsoló → env → rejtett bekérés TTY-n.
      let password = opts.password ?? process.env['HASZNO_SIGNUP_PASSWORD'] ?? ''
      if (!password && !opts.dryRun) {
        if (!process.stdin.isTTY) {
          failCli(
            'Hiányzik a jelszó. Add meg a --password kapcsolóval vagy a HASZNO_SIGNUP_PASSWORD környezeti változóval.',
            2,
            { code: 'credentials_required' },
          )
        }
        password = await readPasswordNoEcho('Jelszó: ')
      }
      if (!opts.dryRun && password.length === 0) invalid('A jelszó nem lehet üres.')

      const body: Record<string, unknown> = {
        email,
        password,
        name,
        shopName,
        sellerType: company ? 'kereskedo' : 'maganszemely',
        aszfAccepted: true,
        adatkezelesAccepted: true,
      }
      if (company) Object.assign(body, { companyName, companyAddress, taxNumber, taxAddress })

      if (opts.dryRun) {
        printJson({ dryRun: true, url: `${resolveConnection({ baseUrl: apiUrl }, process.env).baseUrl}/api/auth/register`, body: { ...body, password: '***' } })
        return
      }

      const sellerType = company ? 'kereskedo' : 'maganszemely'
      const label = company ? `Cégfiók létrehozva: ${companyName} (${email}).` : `Fiók létrehozva: ${name} (${email}).`
      const reqOpts: HttpOptions = { ...httpOpts, baseUrl: apiUrl }

      try {
        await postRegister(body, reqOpts)
      } catch (err) {
        failCli(err)
      }

      let loggedIn = false
      if (opts.login !== false) {
        try {
          const result = await cliLogin({ email, password, label: 'CLI' }, reqOpts)
          saveLoginResult(result, apiUrl, configPath)
          loggedIn = true
        } catch (err) {
          if (!json) process.stdout.write(`${label}\n`)
          // stderr, so --json stdout stays a single document; the error's own hint may replace ours (e.g. 429).
          process.stderr.write('A fiók létrejött, de a bejelentkezés nem sikerült. Futtasd: haszno login\n')
          failCli(err, 1, { hint: 'A fiók létrejött, de a bejelentkezés nem sikerült. Futtasd: haszno login' })
        }
      }

      if (json) {
        printJson({ ok: true, email, sellerType, loggedIn })
        return
      }
      process.stdout.write(
        `${label} ${loggedIn ? 'Bejelentkezve, az API-token elmentve.' : 'Bejelentkezés kihagyva (--no-login): futtasd a `haszno login` parancsot.'}\n` +
        'Következő lépés: haszno jobs post --help\n',
      )
    })
}
