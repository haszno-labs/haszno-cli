/**
 * CLI commands — ads (Google Ads kampánykezelés a helyi gépről).
 *
 * Adapted from coreyhaines31/marketingskills (tools/clis/google-ads.js), MIT licensed.
 *
 * A Google hitelesítő adatok SOHA nem kerülnek a Haszno API-hoz és nem íródnak ki:
 *   - token: env GOOGLE_ADS_TOKEN, különben `gcloud auth application-default print-access-token`
 *   - config: ~/.config/haszno/google-ads.json (0600; XDG_CONFIG_HOME-ot tiszteli)
 *
 * Subcommands:
 *   haszno ads setup --customer <id> [--login-customer <id>] [--project <gcp>] [--no-check]
 *   haszno ads status
 *   haszno ads skills list | install [--dir] [--only a,b] [--force]
 *   haszno ads account
 *   haszno ads query "<GAQL>"
 *   haszno ads campaigns list | performance | pause <id> | enable <id> | create
 *   haszno ads budgets update <budgetId> --amount <n>
 *   haszno ads keywords performance | negative add <campaignId> --keywords "a,b"
 *   haszno ads report [--days 30]
 *
 * Exit codes: 0 ok · 1 futásidejű hiba · 2 hibás használat / validáció
 */
import { Command } from 'commander'
import { execFile } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import * as readline from 'node:readline'
import { exitCli, failCli, writeCliError } from '../client/cli-error.js'
import type { HasznoClient, Product } from '../client/index.js'

export const ADS_API_BASE = 'https://googleads.googleapis.com/v24'
export const GCLOUD_LOGIN_CMD =
  'gcloud auth application-default login --scopes=https://www.googleapis.com/auth/adwords,https://www.googleapis.com/auth/cloud-platform'

// ---------------------------------------------------------------------------
// Skills
// ---------------------------------------------------------------------------

export interface AdsSkill { name: string; repo: string; path: string }

/**
 * Reviewed upstream commits the skills are installed from. These files become trusted agent instructions next to
 * Google Ads write access, so a later upstream change must not reach users unreviewed: bump these SHAs (after
 * reading the diff) in a CLI release. `skills install --latest` opts in to the moving HEAD instead.
 */
export const PINNED_SKILL_COMMITS: Record<string, string> = {
  'coreyhaines31/marketingskills': '0e8a5183e8c9837db26a5645cdb536912c548ceb',
  'google/skills': '479529bf7ccdd2cab8e953c1f1faaf6c4bd96bb6',
}

export const ADS_SKILLS: AdsSkill[] = [
  ...['ads', 'ad-creative', 'conversion-tracking', 'attribution', 'analytics', 'cro', 'copywriting', 'ab-testing']
    .map((name) => ({ name, repo: 'coreyhaines31/marketingskills', path: `skills/${name}` })),
  ...['google-ads-api-quickstart', 'google-ads-api-mcp-setup', 'google-ads-api-account-diagnostics']
    .map((name) => ({ name, repo: 'google/skills', path: `skills/ads/${name}` })),
]

export type SkillResult = { name: string; status: 'installed' | 'skipped' | 'failed'; files?: number; error?: string }

function githubHeaders(): Record<string, string> {
  const h: Record<string, string> = { 'User-Agent': 'haszno-cli', Accept: 'application/vnd.github+json' }
  const t = process.env['GITHUB_TOKEN']
  if (t) h['Authorization'] = `Bearer ${t}`
  return h
}

/** A repo-relative path is safe only if it is relative and has no `.`/`..`/empty segments. */
export function isSafeRelPath(p: string): boolean {
  if (!p || p.startsWith('/') || p.includes('\\') || p.includes('\0') || /^[A-Za-z]:/.test(p)) return false
  return p.split('/').every((seg) => seg !== '' && seg !== '.' && seg !== '..')
}

export function defaultSkillsDir(): string {
  return path.join(os.homedir(), '.claude', 'skills')
}

export async function installSkills(opts: { dir: string; only?: string[]; force?: boolean; latest?: boolean }): Promise<SkillResult[]> {
  const selected = opts.only ? ADS_SKILLS.filter((s) => opts.only!.includes(s.name)) : ADS_SKILLS
  // One commit per repo — the pinned, reviewed SHA (or, with --latest, HEAD resolved once) — is used for the
  // listing and every download, so a push in between cannot produce a mixed skill. Recorded in .haszno-source.json.
  const trees = new Map<string, Promise<{ sha: string; tree: Array<{ path: string; type: string }> }>>()
  const loadTree = (repo: string) => {
    if (!trees.has(repo)) {
      trees.set(repo, (async () => {
        let sha = opts.latest ? '' : (PINNED_SKILL_COMMITS[repo] ?? '')
        if (opts.latest) {
          const c = await fetch(`https://api.github.com/repos/${repo}/commits/HEAD`, { headers: githubHeaders() })
          if (!c.ok) throw new Error(`GitHub commit-lekérdezési hiba (${repo}): HTTP ${c.status}`)
          sha = ((await c.json()) as { sha?: string }).sha ?? ''
        }
        if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`Érvénytelen commit SHA (${repo})`)
        const res = await fetch(`https://api.github.com/repos/${repo}/git/trees/${sha}?recursive=1`, { headers: githubHeaders() })
        if (!res.ok) throw new Error(`GitHub fájllista hiba (${repo}): HTTP ${res.status}`)
        const data = (await res.json()) as { tree?: Array<{ path: string; type: string }>; truncated?: boolean }
        if (data.truncated) throw new Error(`A GitHub fájllista csonkolt (${repo}) — próbáld GITHUB_TOKEN-nel vagy később.`)
        return { sha, tree: data.tree ?? [] }
      })())
    }
    return trees.get(repo)!
  }
  const root = path.resolve(opts.dir)
  const results: SkillResult[] = []
  for (const skill of selected) {
    const target = path.join(root, skill.name)
    if (fs.existsSync(target) && !opts.force) {
      results.push({ name: skill.name, status: 'skipped', error: 'már létezik (--force felülírja)' })
      continue
    }
    try {
      const { sha, tree } = await loadTree(skill.repo)
      const prefix = skill.path + '/'
      const blobs = tree.filter((e) => e.type === 'blob' && e.path.startsWith(prefix))
      if (blobs.length === 0) throw new Error(`nem található a ${skill.repo}/${skill.path} útvonal`)
      const files = blobs.map((b) => ({ src: b.path, rel: b.path.slice(prefix.length) }))
      for (const f of files) {
        if (!isSafeRelPath(f.rel) || !isSafeRelPath(f.src)) throw new Error(`veszélyes útvonal elutasítva: ${f.src}`)
        const abs = path.resolve(target, f.rel)
        if (abs !== target && !abs.startsWith(target + path.sep)) throw new Error(`veszélyes útvonal elutasítva: ${f.src}`)
      }
      // Download everything first, write afterwards: a failed download leaves no half-installed skill.
      const downloaded: Array<{ abs: string; data: Buffer }> = []
      for (const f of files) {
        const url = `https://raw.githubusercontent.com/${skill.repo}/${sha}/${f.src.split('/').map(encodeURIComponent).join('/')}`
        const res = await fetch(url, { headers: githubHeaders() })
        if (!res.ok) throw new Error(`letöltési hiba (${f.src}): HTTP ${res.status}`)
        downloaded.push({ abs: path.resolve(target, f.rel), data: Buffer.from(await res.arrayBuffer()) })
      }
      downloaded.push({ abs: path.join(target, '.haszno-source.json'), data: Buffer.from(JSON.stringify({ repo: skill.repo, path: skill.path, commit: sha }, null, 2) + '\n') })
      if (opts.force) fs.rmSync(target, { recursive: true, force: true })
      for (const d of downloaded) {
        fs.mkdirSync(path.dirname(d.abs), { recursive: true })
        fs.writeFileSync(d.abs, d.data)
      }
      results.push({ name: skill.name, status: 'installed', files: downloaded.length })
    } catch (err) {
      results.push({ name: skill.name, status: 'failed', error: err instanceof Error ? err.message : String(err) })
    }
  }
  return results
}

// ---------------------------------------------------------------------------
// Config & auth (local only)
// ---------------------------------------------------------------------------

export interface AdsConfig { customerId: string; loginCustomerId?: string; projectId?: string }

export function adsConfigPath(): string {
  const base = process.env['XDG_CONFIG_HOME'] || path.join(os.homedir(), '.config')
  return path.join(base, 'haszno', 'google-ads.json')
}

/** "123-456-7890" → "1234567890"; null when not 10 digits. */
export function normalizeCustomerId(raw: string | undefined): string | null {
  if (typeof raw !== 'string') return null
  const id = raw.trim().replace(/-/g, '')
  return /^\d{10}$/.test(id) ? id : null
}

function readConfig(): Partial<AdsConfig> {
  try {
    const parsed = JSON.parse(fs.readFileSync(adsConfigPath(), 'utf8')) as Partial<AdsConfig>
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function writeConfig(cfg: AdsConfig): void {
  const file = adsConfigPath()
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600 })
  fs.chmodSync(file, 0o600)
}

function gcloudToken(): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      execFile('gcloud', ['auth', 'application-default', 'print-access-token'], { timeout: 30000, shell: process.platform === 'win32' }, (err, stdout) => {
        const t = err ? '' : String(stdout ?? '').trim()
        resolve(t || null)
      })
    } catch {
      resolve(null)
    }
  })
}

export async function getAccessToken(): Promise<string | null> {
  const env = process.env['GOOGLE_ADS_TOKEN']?.trim()
  if (env) return env
  return gcloudToken()
}

const NO_TOKEN_MSG =
  `Nincs Google hozzáférési token. Jelentkezz be: ${GCLOUD_LOGIN_CMD}\n  (vagy állítsd be a GOOGLE_ADS_TOKEN környezeti változót)`

interface AdsCtx { customerId: string; loginCustomerId?: string; projectId?: string }

function resolveCtx(opts: { customer?: string }, json: boolean): AdsCtx {
  const cfg = readConfig()
  const rawCustomer = opts.customer ?? process.env['GOOGLE_ADS_CUSTOMER_ID'] ?? cfg.customerId
  if (!rawCustomer) {
    failCli('Nincs megadva ügyfélazonosító. Futtasd: haszno ads setup --customer 123-456-7890 (vagy --customer <id>).', 2, { json })
  }
  const customerId = normalizeCustomerId(rawCustomer)
  if (!customerId) failCli('Hibás ügyfélazonosító: 10 számjegy kell (kötőjellel is megadható).', 2, { json })
  const login = process.env['GOOGLE_ADS_LOGIN_CUSTOMER_ID'] ?? cfg.loginCustomerId
  const loginCustomerId = login ? normalizeCustomerId(login) ?? undefined : undefined
  const projectId = process.env['GOOGLE_CLOUD_PROJECT'] || cfg.projectId || undefined
  return { customerId, loginCustomerId, projectId }
}

function buildHeaders(ctx: AdsCtx, token: string): Record<string, string> {
  const h: Record<string, string> = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
  if (ctx.projectId) h['x-goog-user-project'] = ctx.projectId
  if (ctx.loginCustomerId) h['login-customer-id'] = ctx.loginCustomerId
  const dev = process.env['GOOGLE_ADS_DEVELOPER_TOKEN']
  if (dev) h['developer-token'] = dev
  return h
}

function maskHeaders(h: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = { ...h, Authorization: 'Bearer ***' }
  if (out['developer-token']) out['developer-token'] = '***'
  return out
}

function scrub(text: string, token?: string | null): string {
  let out = text
  for (const s of [token, process.env['GOOGLE_ADS_TOKEN'], process.env['GOOGLE_ADS_DEVELOPER_TOKEN']]) {
    if (s && s.length >= 4) out = out.split(s).join('***')
  }
  return out.replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/g, 'Bearer ***')
}

interface DryRunPreview { _dry_run: true; method: string; url: string; headers: Record<string, string>; body?: unknown }

async function adsSend(
  ctx: AdsCtx, method: 'GET' | 'POST', apiPath: string, body: unknown, json: boolean,
): Promise<unknown> {
  const token = await getAccessToken()
  if (!token) failCli(NO_TOKEN_MSG, 1, { json, code: 'no_token' })
  let res: Response
  let text: string
  try {
    res = await fetch(`${ADS_API_BASE}${apiPath}`, {
      method,
      headers: buildHeaders(ctx, token),
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(120000),
    })
    text = await res.text()
  } catch (err) {
    failCli(scrub(err instanceof Error ? err.message : String(err), token), 1, { json, code: 'network_error' })
  }
  let parsed: unknown
  try { parsed = text ? JSON.parse(text) : {} } catch { parsed = { body: text } }
  if (!res.ok) {
    const e = ((Array.isArray(parsed) ? parsed[0] : parsed) as { error?: { message?: string; details?: Array<{ errors?: Array<{ message?: string }> }> } })?.error
    const details = (e?.details ?? []).flatMap((d) => d.errors ?? []).map((x) => x.message).filter(Boolean)
    const msg = [e?.message ?? text.slice(0, 300), ...details].join(' — ')
    failCli(`Google Ads API hiba (HTTP ${res.status}): ${scrub(msg, token)}`, 1, { json, code: 'google_ads_error' })
  }
  return parsed
}

async function gaqlRows(ctx: AdsCtx, query: string, json: boolean): Promise<Array<Record<string, any>>> {
  const out = await adsSend(ctx, 'POST', `/customers/${ctx.customerId}/googleAds:searchStream`, { query }, json)
  const batches = Array.isArray(out) ? out : [out]
  return batches.flatMap((b) => ((b as { results?: Array<Record<string, any>> }).results ?? []))
}

async function customerCurrency(ctx: AdsCtx, json: boolean): Promise<string> {
  const rows = await gaqlRows(ctx, 'SELECT customer.currency_code FROM customer', json)
  return rows[0]?.customer?.currencyCode ?? ''
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function isJson(cmd: Command): boolean {
  return cmd.optsWithGlobals<{ json?: boolean }>().json === true
}

function confirm(question: string): Promise<boolean> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stderr })
    rl.question(`${question} [y/N] `, (answer) => {
      rl.close()
      const a = answer.trim().toLowerCase()
      resolve(a === 'y' || a === 'igen')
    })
  })
}

function printTable(headers: string[], rows: string[][]): void {
  const widths = headers.map((h, i) => Math.max([...h].length, ...rows.map((r) => [...(r[i] ?? '')].length)))
  const line = (cols: string[]) => cols.map((c, i) => c + ' '.repeat(Math.max(0, (widths[i] ?? 0) - [...c].length))).join('  ')
  console.log(line(headers))
  console.log(widths.map((w) => '-'.repeat(w)).join('  '))
  for (const r of rows) console.log(line(r))
}

/** Exact decimal → micros (BigInt, no float rounding). null when not a plain decimal with ≤6 places. */
export function toMicros(raw: unknown): string | null {
  const m = typeof raw === 'string' && raw.trim().match(/^(\d*)(?:\.(\d{0,6}))?$/)
  if (!m || !/\d/.test(m[1] + (m[2] ?? ''))) return null
  return String(BigInt(m[1] || '0') * 1000000n + BigInt((m[2] ?? '').padEnd(6, '0')))
}

const fromMicros = (v: unknown): number => Number(v ?? 0) / 1e6
const num = (v: unknown): number => Number(v ?? 0)

function money(n: number, currency: string): string {
  return `${n.toLocaleString('hu-HU', { maximumFractionDigits: 2 })}${currency ? ' ' + currency : ''}`
}

/** GAQL date predicate; mirrors the reference CLI. */
export function dateFilter(daysRaw: string | undefined, json: boolean): string {
  const raw = daysRaw ?? '30'
  const d = Number(raw)
  if (!/^\d+$/.test(raw) || !Number.isInteger(d) || d < 1 || d > 3650) failCli('Hiba: --days 1 és 3650 közötti egész szám legyen.', 2, { json })
  if ([7, 14, 30].includes(d)) return `segments.date DURING LAST_${d}_DAYS`
  const pad = (n: number) => String(n).padStart(2, '0')
  const fmt = (x: Date) => `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`
  const end = new Date()
  end.setDate(end.getDate() - 1)
  const start = new Date(end)
  start.setDate(start.getDate() - (d - 1))
  return `segments.date BETWEEN '${fmt(start)}' AND '${fmt(end)}'`
}

function requireId(value: string, label: string, json: boolean): string {
  if (!/^\d+$/.test(value)) failCli(`Hiba: ${label} csak számjegyekből állhat.`, 2, { json })
  return value
}

function collect(v: string, prev: string[] = []): string[] { return [...prev, v] }

function parseKeywordList(raw: string | undefined, json: boolean): string[] {
  if (!raw) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const k of raw.split(',').map((x) => x.trim()).filter(Boolean)) {
    if ([...k].length > 80) failCli(`Hiba: a kulcsszó túl hosszú (max 80 karakter): "${k}"`, 2, { json })
    if (/[!@%^()={};~`<>?\\|]/.test(k)) failCli(`Hiba: a kulcsszó tiltott karaktert tartalmaz: "${k}"`, 2, { json })
    if (!seen.has(k.toLowerCase())) { seen.add(k.toLowerCase()); out.push(k) }
  }
  return out
}

function parseMatch(raw: string | undefined, json: boolean): 'PHRASE' | 'EXACT' | 'BROAD' {
  const m = (raw ?? 'phrase').toLowerCase()
  if (m !== 'phrase' && m !== 'exact' && m !== 'broad') failCli('Hiba: --match értéke phrase, exact vagy broad lehet.', 2, { json })
  return m.toUpperCase() as 'PHRASE' | 'EXACT' | 'BROAD'
}

function addExample(cmd: Command, example: string): Command {
  return cmd.addHelpText('after', `\nPélda:\n  ${example}\n`)
}

interface WriteOpts { yes?: boolean; dryRun?: boolean }

/** Common write path: dry-run prints the masked request; otherwise needs --yes / interactive y/N. */
async function doWrite(o: {
  ctx: AdsCtx; json: boolean; opts: WriteOpts; question: string; apiPath: string; body: unknown; skipConfirm?: boolean
}): Promise<unknown | undefined> {
  const url = `${ADS_API_BASE}${o.apiPath}`
  if (o.opts.dryRun) {
    const preview: DryRunPreview = {
      _dry_run: true, method: 'POST', url, headers: maskHeaders(buildHeaders(o.ctx, '***')), body: o.body,
    }
    console.log(JSON.stringify(preview, null, o.json ? undefined : 2))
    return undefined
  }
  if (!o.skipConfirm) {
    // Agents / CI (no TTY) can never answer the prompt: fail with exit 2 instead of hanging or "succeeding".
    const interactive = !o.json && process.stdin.isTTY === true
    const ok = o.opts.yes ? true : interactive ? await confirm(o.question) : false
    if (!ok) {
      const msg = 'Megszakítva: írási művelethez --yes kapcsoló (vagy interaktív igen) szükséges.'
      if (o.json) writeCliError(msg, { json: true, code: 'confirmation_required' })
      else if (interactive) console.log(msg)
      else writeCliError(msg, { json: false, code: 'confirmation_required' })
      exitCli(interactive ? 0 : 2)
    }
  }
  return adsSend(o.ctx, 'POST', o.apiPath, o.body, o.json)
}

function emit(json: boolean, data: unknown, human: () => void): void {
  if (json) console.log(JSON.stringify(data))
  else human()
}

// ---------------------------------------------------------------------------
// Campaign creation (pure builders — exported for tests)
// ---------------------------------------------------------------------------

export interface CreatePlan {
  name: string
  dailyBudgetMicros: string
  enable: boolean
  locationId: string
  languageId: string
  finalUrl: string
  headlines: string[]
  descriptions: string[]
  keywords: string[]
  match: 'PHRASE' | 'EXACT' | 'BROAD'
  maxCpcMicros?: string
}

export function buildCreateBody(customerId: string, p: CreatePlan, validateOnly = false): Record<string, unknown> {
  const c = `customers/${customerId}`
  const budget = `${c}/campaignBudgets/-1`
  const campaign = `${c}/campaigns/-2`
  const adGroup = `${c}/adGroups/-3`
  const ops: unknown[] = [
    { campaignBudgetOperation: { create: {
      resourceName: budget, name: `${p.name} költségkeret`, amountMicros: p.dailyBudgetMicros,
      deliveryMethod: 'STANDARD', explicitlyShared: false,
    } } },
    { campaignOperation: { create: {
      resourceName: campaign, name: p.name, advertisingChannelType: 'SEARCH',
      status: p.enable ? 'ENABLED' : 'PAUSED', campaignBudget: budget,
      targetSpend: p.maxCpcMicros ? { cpcBidCeilingMicros: p.maxCpcMicros } : {},
      networkSettings: { targetGoogleSearch: true, targetSearchNetwork: false, targetContentNetwork: false, targetPartnerSearchNetwork: false },
      containsEuPoliticalAdvertising: 'DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING',
    } } },
    { campaignCriterionOperation: { create: { campaign, location: { geoTargetConstant: `geoTargetConstants/${p.locationId}` } } } },
    { campaignCriterionOperation: { create: { campaign, language: { languageConstant: `languageConstants/${p.languageId}` } } } },
    { adGroupOperation: { create: {
      resourceName: adGroup, name: `${p.name} hirdetéscsoport`, campaign, status: 'ENABLED', type: 'SEARCH_STANDARD',
    } } },
    { adGroupAdOperation: { create: {
      adGroup, status: 'ENABLED',
      ad: { finalUrls: [p.finalUrl], responsiveSearchAd: {
        headlines: p.headlines.map((text) => ({ text })),
        descriptions: p.descriptions.map((text) => ({ text })),
      } },
    } } },
    ...p.keywords.map((text) => ({ adGroupCriterionOperation: { create: {
      adGroup, status: 'ENABLED', keyword: { text, matchType: p.match },
    } } })),
  ]
  const body: Record<string, unknown> = { mutateOperations: ops }
  if (validateOnly) body['validateOnly'] = true
  return body
}

const chars = (s: string) => [...s].length

/** Trim text to ≤max chars at a word boundary, without dangling punctuation. */
export function trimTo(text: string, max: number): string {
  const s = text.replace(/\s+/g, ' ').trim()
  if (chars(s) <= max) return s
  let cut = [...s].slice(0, max).join('')
  const sp = cut.lastIndexOf(' ')
  if (sp >= Math.floor(max / 2)) cut = cut.slice(0, sp)
  return cut.replace(/[\s,\-–—:;/(&+.]+$/u, '')
}

const FILLER_HEADLINES = ['Gyors szállítás', 'Kedvező árak', 'Rendelj még ma', 'Készletről azonnal', 'Megbízható webshop']

export function deriveFromProducts(products: Product[], top: number, minMargin?: number) {
  const eligible = products
    .filter((p) => p.listed && p.stock > 0 && (minMargin === undefined || p.current.marginPct >= minMargin))
    .sort((a, b) => b.current.marginPct - a.current.marginPct)
    .slice(0, top)
  const keywords: string[] = []
  const headlines: string[] = []
  const addUnique = (list: string[], v: string) => {
    if (v && !list.some((x) => x.toLowerCase() === v.toLowerCase())) list.push(v)
  }
  for (const p of eligible) {
    const kw = trimTo(p.name.toLowerCase().replace(/[!@%^()={};~`<>?\\|,]/g, ' '), 80)
    if (kw.split(' ').length <= 10) addUnique(keywords, kw)
    addUnique(headlines, trimTo(p.name, 30))
  }
  for (const f of FILLER_HEADLINES) addUnique(headlines, f)
  const top1 = eligible[0]?.name ?? ''
  const descriptions = [
    'Kedvező árak, gyors szállítás, megbízható ügyfélszolgálat. Nézd meg kínálatunkat!',
    trimTo(`${top1}${eligible.length > 1 ? ` és még ${eligible.length - 1} termék` : ''} készletről — rendelj most!`, 90),
  ]
  return { products: eligible, keywords, headlines: headlines.slice(0, 15), descriptions }
}

// ---------------------------------------------------------------------------
// Command builders
// ---------------------------------------------------------------------------

function buildSetup(): Command {
  return addExample(new Command('setup')
    .description('Google Ads ügyfél beállítása és ellenőrzése (a --customer a csoport kapcsolója)')
    .option('--login-customer <id>', 'manager (MCC) ügyfélazonosító')
    .option('--project <gcpProject>', 'Google Cloud projekt (x-goog-user-project)')
    .option('--no-check', 'ne hívja meg a Google Ads API-t ellenőrzésre')
    .action(async (opts: { customer?: string; loginCustomer?: string; project?: string; check?: boolean }, cmd: Command) => {
      const o = cmd.optsWithGlobals<typeof opts & { json?: boolean }>()
      const json = o.json === true
      if (!o.customer) failCli('Hiba: --customer <id> megadása kötelező (10 számjegy).', 2, { json })
      const customerId = normalizeCustomerId(o.customer)
      if (!customerId) failCli('Hiba: az ügyfélazonosító 10 számjegy legyen (kötőjellel is jó).', 2, { json })
      let loginCustomerId: string | undefined
      if (o.loginCustomer) {
        loginCustomerId = normalizeCustomerId(o.loginCustomer) ?? undefined
        if (!loginCustomerId) failCli('Hiba: a --login-customer 10 számjegy legyen.', 2, { json })
      }
      const cfg: AdsConfig = { customerId, ...(loginCustomerId && { loginCustomerId }), ...(o.project && { projectId: o.project }) }
      writeConfig(cfg)

      let accessible: boolean | null = null
      if (o.check !== false) {
        const ctx: AdsCtx = { customerId, loginCustomerId, projectId: process.env['GOOGLE_CLOUD_PROJECT'] || o.project }
        // A GAQL read on the customer itself also works for client accounts reached through a manager (MCC),
        // which customers:listAccessibleCustomers does not list.
        // API / token errors are reported by failCli (exit 1) with Google's message; the config is already saved.
        if (!json) console.error(`Beállítás mentve: ${adsConfigPath()} — ellenőrzés…`)
        const rows = await gaqlRows(ctx, 'SELECT customer.id FROM customer LIMIT 1', json)
        accessible = rows.length > 0
      }
      emit(json, { configPath: adsConfigPath(), config: cfg, accessible }, () => {
        console.log(`Beállítás mentve: ${adsConfigPath()}`)
        console.log(`Ügyfél: ${customerId}${loginCustomerId ? `  (manager: ${loginCustomerId})` : ''}${o.project ? `  projekt: ${o.project}` : ''}`)
        if (accessible === true) console.log('Ellenőrzés: az ügyfél elérhető ✓')
        else if (accessible === false) console.log('Ellenőrzés: ez az ügyfél NEM szerepel az elérhető fiókok között — nézd meg a --login-customer / jogosultságokat.')
        else console.log('Ellenőrzés kihagyva (--no-check).')
      })
      if (accessible === false) exitCli(1)
    }), 'haszno ads setup --customer 123-456-7890 --project my-gcp-project')
}

function buildStatus(): Command {
  return addExample(new Command('status')
    .description('Beállítások, token-elérhetőség és telepített skillek')
    .option('--dir <path>', 'skill könyvtár (alapért.: ~/.claude/skills)')
    .action(async (opts: { dir?: string }, cmd: Command) => {
      const json = isJson(cmd)
      const cfg = readConfig()
      const token = await getAccessToken()
      const dir = path.resolve(opts.dir ?? defaultSkillsDir())
      const installed = ADS_SKILLS.filter((s) => fs.existsSync(path.join(dir, s.name))).map((s) => s.name)
      const data = {
        configPath: adsConfigPath(),
        customerId: process.env['GOOGLE_ADS_CUSTOMER_ID'] ?? cfg.customerId ?? null,
        loginCustomerId: process.env['GOOGLE_ADS_LOGIN_CUSTOMER_ID'] ?? cfg.loginCustomerId ?? null,
        projectId: process.env['GOOGLE_CLOUD_PROJECT'] || cfg.projectId || null,
        tokenAvailable: Boolean(token),
        skillsDir: dir,
        installedSkills: installed,
      }
      emit(json, data, () => {
        console.log(`Konfig:        ${data.configPath}`)
        console.log(`Ügyfél:        ${data.customerId ?? '— (futtasd: haszno ads setup --customer <id>)'}`)
        console.log(`Manager:       ${data.loginCustomerId ?? '—'}`)
        console.log(`GCP projekt:   ${data.projectId ?? '—'}`)
        console.log(`Token:         ${data.tokenAvailable ? 'elérhető' : 'NEM elérhető — ' + GCLOUD_LOGIN_CMD}`)
        console.log(`Skillek (${dir}): ${installed.length ? installed.join(', ') : 'nincs telepítve (haszno ads skills install)'}`)
      })
    }), 'haszno ads status --json')
}

function buildSkills(): Command {
  const skills = new Command('skills').description('Google Ads / marketing Claude skillek listázása és telepítése')
  skills.addCommand(addExample(new Command('list')
    .description('Elérhető skillek és telepítési állapotuk')
    .option('--dir <path>', 'skill könyvtár (alapért.: ~/.claude/skills)')
    .action((opts: { dir?: string }, cmd: Command) => {
      const json = isJson(cmd)
      const dir = path.resolve(opts.dir ?? defaultSkillsDir())
      const rows = ADS_SKILLS.map((s) => ({ ...s, installed: fs.existsSync(path.join(dir, s.name)) }))
      emit(json, { dir, skills: rows }, () => {
        printTable(['Skill', 'Forrás', 'Telepítve'], rows.map((r) => [r.name, `${r.repo}/${r.path}`, r.installed ? 'igen' : 'nem']))
      })
    }), 'haszno ads skills list'))
  skills.addCommand(addExample(new Command('install')
    .description('Skillek letöltése GitHubról a skill könyvtárba')
    .option('--dir <path>', 'cél könyvtár (alapért.: ~/.claude/skills)')
    .option('--only <a,b>', 'csak a felsorolt skillek')
    .option('--force', 'meglévő skill felülírása')
    .option('--latest', 'a rögzített, átnézett commit helyett a forrás aktuális HEAD-je (nem átnézett tartalom!)')
    .action(async (opts: { dir?: string; only?: string; force?: boolean; latest?: boolean }, cmd: Command) => {
      const json = isJson(cmd)
      let only: string[] | undefined
      if (opts.only) {
        only = opts.only.split(',').map((s) => s.trim()).filter(Boolean)
        const unknown = only.filter((n) => !ADS_SKILLS.some((s) => s.name === n))
        if (unknown.length || only.length === 0) failCli(`Hiba: ismeretlen skill: ${unknown.join(', ') || '(üres)'}. Lista: haszno ads skills list`, 2, { json })
      }
      const dir = path.resolve(opts.dir ?? defaultSkillsDir())
      if (opts.latest && !json) console.error('Figyelem: --latest — nem átnézett, aktuális HEAD tartalom kerül a Claude skillek közé.')
      const results = await installSkills({ dir, only, force: opts.force, latest: opts.latest === true })
      emit(json, { dir, results }, () => {
        for (const r of results) {
          const label = r.status === 'installed' ? `telepítve (${r.files} fájl)` : r.status === 'skipped' ? `kihagyva — ${r.error}` : `HIBA — ${r.error}`
          console.log(`${r.name}: ${label}`)
        }
      })
      if (results.some((r) => r.status === 'failed')) exitCli(1)
    }), 'haszno ads skills install --only ads,ad-creative --force'))
  return skills
}

function buildAccount(): Command {
  return addExample(new Command('account')
    .description('Google Ads fiók adatai')
    .action(async (_o: object, cmd: Command) => {
      const json = isJson(cmd)
      const ctx = resolveCtx(cmd.optsWithGlobals(), json)
      const rows = await gaqlRows(ctx, 'SELECT customer.id, customer.descriptive_name, customer.currency_code, customer.time_zone, customer.manager, customer.test_account FROM customer', json)
      const c = rows[0]?.customer ?? {}
      emit(json, c, () => {
        console.log(`Azonosító:  ${c.id}`)
        console.log(`Név:        ${c.descriptiveName ?? '—'}`)
        console.log(`Pénznem:    ${c.currencyCode ?? '—'}`)
        console.log(`Időzóna:    ${c.timeZone ?? '—'}`)
        console.log(`Manager:    ${c.manager ? 'igen' : 'nem'}   Teszt: ${c.testAccount ? 'igen' : 'nem'}`)
      })
    }), 'haszno ads account')
}

function buildQuery(): Command {
  return addExample(new Command('query')
    .description('Tetszőleges GAQL lekérdezés futtatása')
    .argument('<gaql>', 'GAQL lekérdezés')
    .action(async (gaql: string, _o: object, cmd: Command) => {
      const json = isJson(cmd)
      if (!gaql.trim()) failCli('Hiba: a GAQL lekérdezés nem lehet üres.', 2, { json })
      const ctx = resolveCtx(cmd.optsWithGlobals(), json)
      const rows = await gaqlRows(ctx, gaql, json)
      console.log(JSON.stringify(rows, null, json ? undefined : 2))
    }), `haszno ads query "SELECT campaign.id, campaign.name FROM campaign LIMIT 10"`)
}

interface PerfRow {
  id: string; name: string; status: string; impressions: number; clicks: number
  cost: number; conversions: number; conversionValue: number; roas: number | null; cpa: number | null; wasteful: boolean
}

async function fetchPerf(ctx: AdsCtx, days: string | undefined, json: boolean): Promise<PerfRow[]> {
  const where = dateFilter(days, json)
  const rows = await gaqlRows(ctx,
    `SELECT campaign.id, campaign.name, campaign.status, metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions, metrics.conversions_value FROM campaign WHERE ${where} AND campaign.status != 'REMOVED' ORDER BY metrics.cost_micros DESC`, json)
  return rows.map((r) => {
    const m = r.metrics ?? {}
    const cost = fromMicros(m.costMicros)
    const conversions = num(m.conversions)
    const conversionValue = num(m.conversionsValue)
    return {
      id: String(r.campaign?.id ?? ''), name: String(r.campaign?.name ?? ''), status: String(r.campaign?.status ?? ''),
      impressions: num(m.impressions), clicks: num(m.clicks), cost, conversions, conversionValue,
      roas: cost > 0 ? conversionValue / cost : null,
      cpa: conversions > 0 ? cost / conversions : null,
      wasteful: cost > 0 && conversions === 0,
    }
  })
}

function buildCampaigns(client: HasznoClient): Command {
  const campaigns = new Command('campaigns').description('Kampányok listázása, teljesítménye, indítása/leállítása és létrehozása')

  campaigns.addCommand(addExample(new Command('list')
    .description('Kampányok listája (költségkeret-azonosítóval)')
    .action(async (_o: object, cmd: Command) => {
      const json = isJson(cmd)
      const ctx = resolveCtx(cmd.optsWithGlobals(), json)
      const rows = await gaqlRows(ctx, "SELECT campaign.id, campaign.name, campaign.status, campaign.advertising_channel_type, campaign_budget.id, campaign_budget.amount_micros FROM campaign WHERE campaign.status != 'REMOVED' ORDER BY campaign.id", json)
      const cur = await customerCurrency(ctx, json)
      const data = rows.map((r) => ({
        id: String(r.campaign?.id), name: r.campaign?.name, status: r.campaign?.status, type: r.campaign?.advertisingChannelType,
        budgetId: String(r.campaignBudget?.id ?? ''), dailyBudget: fromMicros(r.campaignBudget?.amountMicros),
      }))
      emit(json, data, () => {
        if (!data.length) { console.log('Nincs kampány.'); return }
        printTable(['ID', 'Név', 'Státusz', 'Típus', 'Keret-ID', 'Napi keret'], data.map((d) => [d.id, d.name, d.status, d.type ?? '', d.budgetId, money(d.dailyBudget, cur)]))
      })
    }), 'haszno ads campaigns list'))

  campaigns.addCommand(addExample(new Command('performance')
    .description('Kampányok teljesítménye az utolsó N napban')
    .option('--days <n>', 'napok száma (1–3650)', '30')
    .action(async (opts: { days?: string }, cmd: Command) => {
      const json = isJson(cmd)
      const ctx = resolveCtx(cmd.optsWithGlobals(), json)
      const rows = await fetchPerf(ctx, opts.days, json)
      const cur = await customerCurrency(ctx, json)
      emit(json, { currency: cur, campaigns: rows }, () => {
        if (!rows.length) { console.log('Nincs adat.'); return }
        printTable(['ID', 'Név', 'Megjelenés', 'Kattintás', 'Költség', 'Konverzió'],
          rows.map((r) => [r.id, r.name, String(r.impressions), String(r.clicks), money(r.cost, cur), String(r.conversions)]))
      })
    }), 'haszno ads campaigns performance --days 14'))

  for (const [name, status, verb] of [['pause', 'PAUSED', 'leállítása'], ['enable', 'ENABLED', 'elindítása']] as const) {
    campaigns.addCommand(addExample(new Command(name)
      .description(`Kampány ${verb} (írás — szükséges --yes)`)
      .argument('<id>', 'kampányazonosító')
      .option('--yes', 'megerősítés nélkül fut le')
      .option('--dry-run', 'csak kiírja a kérést, nem küld semmit')
      .action(async (id: string, opts: WriteOpts, cmd: Command) => {
        const json = isJson(cmd)
        requireId(id, 'a kampányazonosító', json)
        const ctx = resolveCtx(cmd.optsWithGlobals(), json)
        const body = { operations: [{ update: { resourceName: `customers/${ctx.customerId}/campaigns/${id}`, status }, updateMask: 'status' }] }
        const out = await doWrite({ ctx, json, opts, question: `Kampány #${id} ${verb}?`, apiPath: `/customers/${ctx.customerId}/campaigns:mutate`, body })
        if (out === undefined) return
        emit(json, out, () => console.log(`Kampány #${id}: ${status === 'PAUSED' ? 'leállítva' : 'elindítva'}.`))
      }), `haszno ads campaigns ${name} 123456789 --yes`))
  }

  campaigns.addCommand(buildCreate(client))
  return campaigns
}

function buildCreate(client: HasznoClient): Command {
  return addExample(new Command('create')
    .description('Keresőhálózati kampány létrehozása egyetlen atomi kéréssel (alapból SZÜNETELVE)')
    .option('--name <name>', 'kampány neve')
    .option('--daily-budget <n>', 'napi keret a fiók pénznemében (pl. 5000 vagy 12.5)')
    .option('--final-url <url>', 'cél-URL (https)')
    .option('--headline <text>', 'címsor (ismételhető, 3–15, max 30 karakter)', collect)
    .option('--description <text>', 'leírás (ismételhető, 2–4, max 90 karakter)', collect)
    .option('--keywords <a,b,c>', 'kulcsszavak vesszővel elválasztva')
    .option('--match <type>', 'phrase | exact | broad', 'phrase')
    .option('--location <geoTargetId>', 'földrajzi cél azonosító (alapért.: 2348 = Magyarország)', '2348')
    .option('--language <id>', 'nyelv azonosító (alapért.: 1024 = magyar)', '1024')
    .option('--max-cpc <n>', 'maximális CPC a fiók pénznemében')
    .option('--enable', 'azonnal ENABLED státusszal indul (alapból PAUSED)')
    .option('--from-products', 'kulcsszavak/címsorok/leírások származtatása a bolt legjobb fedezetű készleten lévő termékeiből')
    .option('--top <n>', '--from-products: ennyi termékből (alapért.: 10)', '10')
    .option('--min-margin <pct>', '--from-products: minimális fedezet % ')
    .option('--validate-only', 'Google validateOnly: csak ellenőriztet, nem hoz létre')
    .option('--yes', 'megerősítés nélkül fut le')
    .option('--dry-run', 'csak kiírja a kérést, nem küld semmit')
    .action(async (opts: {
      name?: string; dailyBudget?: string; finalUrl?: string; headline?: string[]; description?: string[]; keywords?: string
      match?: string; location?: string; language?: string; maxCpc?: string; enable?: boolean; fromProducts?: boolean
      top?: string; minMargin?: string; validateOnly?: boolean; yes?: boolean; dryRun?: boolean
    }, cmd: Command) => {
      const json = isJson(cmd)
      const fail = (m: string): never => failCli(`Hiba: ${m}`, 2, { json })

      // ---- local validation, before any request ----
      const budgetMicros = opts.dailyBudget === undefined ? null : toMicros(opts.dailyBudget)
      if (opts.dailyBudget === undefined) fail('--daily-budget kötelező.')
      if (budgetMicros === null || BigInt(budgetMicros) <= 0n) fail('--daily-budget pozitív, tizedesponttal írt szám legyen (max 6 tizedes), pl. 5000 vagy 12.5.')
      let maxCpcMicros: string | undefined
      if (opts.maxCpc !== undefined) {
        const m = toMicros(opts.maxCpc)
        if (m === null || BigInt(m) <= 0n) fail('--max-cpc pozitív szám legyen.')
        maxCpcMicros = m!
      }
      if (!opts.finalUrl) fail('--final-url kötelező (https cím).')
      let url: URL | undefined
      try { url = new URL(opts.finalUrl!) } catch { fail('--final-url érvénytelen URL.') }
      if (url!.protocol !== 'https:') fail('--final-url csak https lehet.')
      if (!/^\d+$/.test(opts.location ?? '')) fail('--location számjegyekből álló geo-cél azonosító legyen.')
      if (!/^\d+$/.test(opts.language ?? '')) fail('--language számjegyekből álló nyelvazonosító legyen.')
      const match = parseMatch(opts.match, json)

      let keywords = parseKeywordList(opts.keywords, json)
      let headlines = opts.headline ?? []
      let descriptions = opts.description ?? []
      let derivedPlan: ReturnType<typeof deriveFromProducts> | undefined

      if (opts.fromProducts) {
        const top = Number(opts.top ?? '10')
        if (!/^\d+$/.test(opts.top ?? '10') || top < 1 || top > 50) fail('--top 1 és 50 közötti egész szám legyen.')
        let minMargin: number | undefined
        if (opts.minMargin !== undefined) {
          minMargin = Number(opts.minMargin)
          if (opts.minMargin.trim() === '' || !Number.isFinite(minMargin)) fail('--min-margin szám legyen (százalék).')
        }
        let products: Product[]
        try { products = await client.products.list() } catch (err: unknown) { failCli(err, 1, { json }) }
        derivedPlan = deriveFromProducts(products, top, minMargin)
        if (derivedPlan.products.length === 0) failCli('Hiba: nincs a feltételeknek megfelelő, készleten lévő listázott termék.', 1, { json })
        if (keywords.length === 0) keywords = derivedPlan.keywords
        if (headlines.length === 0) headlines = derivedPlan.headlines
        if (descriptions.length === 0) descriptions = derivedPlan.descriptions
      }

      if (headlines.length < 3 || headlines.length > 15) fail('3–15 darab --headline szükséges.')
      for (const h of headlines) if (chars(h) === 0 || chars(h) > 30) fail(`a címsor max 30 karakter lehet: "${h}" (${chars(h)})`)
      if (descriptions.length < 2 || descriptions.length > 4) fail('2–4 darab --description szükséges.')
      for (const d of descriptions) if (chars(d) === 0 || chars(d) > 90) fail(`a leírás max 90 karakter lehet: "${d}" (${chars(d)})`)
      if (keywords.length === 0) fail('--keywords kötelező (vesszővel elválasztva).')

      const plan: CreatePlan = {
        name: opts.name?.trim() || `Haszno kereső ${new Date().toISOString().slice(0, 19).replace('T', ' ')}`,
        dailyBudgetMicros: budgetMicros!, enable: opts.enable === true, locationId: opts.location!, languageId: opts.language!,
        finalUrl: opts.finalUrl!, headlines, descriptions, keywords, match, maxCpcMicros,
      }
      const ctx = resolveCtx(cmd.optsWithGlobals(), json)
      const body = buildCreateBody(ctx.customerId, plan, opts.validateOnly === true)

      if (derivedPlan && !json) {
        console.log(`Termékekből származtatott terv (${derivedPlan.products.length} termék):`)
        for (const p of derivedPlan.products) console.log(`  - ${p.name}  (fedezet ${p.current.marginPct.toFixed(1)}%, készlet ${p.stock})`)
        console.log(`Kulcsszavak (${keywords.length}): ${keywords.join(', ')}`)
        console.log(`Címsorok (${headlines.length}): ${headlines.join(' | ')}`)
        console.log(`Leírások: ${descriptions.join(' | ')}`)
        console.log(`Cél-URL: ${plan.finalUrl}  ·  napi keret: ${opts.dailyBudget}  ·  státusz: ${plan.enable ? 'ENABLED' : 'PAUSED'}\n`)
      }

      const out = await doWrite({
        ctx, json, opts,
        question: `Létrehozzam a "${plan.name}" kampányt (${plan.enable ? 'ENABLED' : 'PAUSED'}, napi keret ${opts.dailyBudget})?`,
        apiPath: `/customers/${ctx.customerId}/googleAds:mutate`, body, skipConfirm: opts.validateOnly === true,
      })
      if (out === undefined) return
      const responses = ((out as { mutateOperationResponses?: Array<{ campaignResult?: { resourceName?: string } }> }).mutateOperationResponses ?? [])
      const campaignRn = responses.map((r) => r.campaignResult?.resourceName).find(Boolean)
      const campaignId = campaignRn?.split('/').pop()
      emit(json, { validateOnly: opts.validateOnly === true, campaign: campaignRn ?? null, campaignId: campaignId ?? null, status: plan.enable ? 'ENABLED' : 'PAUSED', response: out }, () => {
        if (opts.validateOnly) { console.log('Validálás sikeres — a kampány nem jött létre (--validate-only).'); return }
        console.log(`Kampány létrehozva: ${campaignRn ?? '(ismeretlen erőforrásnév)'}`)
        if (!plan.enable) console.log(`A kampány SZÜNETELVE van, amíg el nem indítod: haszno ads campaigns enable ${campaignId ?? '<id>'} --yes`)
      })
    }), 'haszno ads campaigns create --daily-budget 5000 --final-url https://shop.hu --headline "Gyors szállítás" --headline "Kedvező árak" --headline "Rendelj még ma" --description "Kedvező árak, gyors szállítás." --description "Nézd meg kínálatunkat!" --keywords "kerékpár sisak,mtb sisak" --dry-run')
}

function buildBudgets(): Command {
  const budgets = new Command('budgets').description('Költségkeretek kezelése')
  budgets.addCommand(addExample(new Command('update')
    .description('Napi költségkeret módosítása (írás — szükséges --yes)')
    .argument('<budgetId>', 'költségkeret-azonosító (lásd: campaigns list)')
    .requiredOption('--amount <n>', 'új napi keret a fiók pénznemében, pl. 5000 vagy 12.5')
    .option('--yes', 'megerősítés nélkül fut le')
    .option('--dry-run', 'csak kiírja a kérést, nem küld semmit')
    .action(async (budgetId: string, opts: WriteOpts & { amount: string }, cmd: Command) => {
      const json = isJson(cmd)
      requireId(budgetId, 'a költségkeret-azonosító', json)
      const micros = toMicros(opts.amount)
      if (micros === null || BigInt(micros) <= 0n) failCli('Hiba: --amount pozitív, tizedesponttal írt szám legyen (max 6 tizedes).', 2, { json })
      const ctx = resolveCtx(cmd.optsWithGlobals(), json)
      const body = { operations: [{ update: { resourceName: `customers/${ctx.customerId}/campaignBudgets/${budgetId}`, amountMicros: micros }, updateMask: 'amount_micros' }] }
      const out = await doWrite({ ctx, json, opts, question: `A(z) ${budgetId} költségkeret napi összege legyen ${opts.amount}?`, apiPath: `/customers/${ctx.customerId}/campaignBudgets:mutate`, body })
      if (out === undefined) return
      emit(json, out, () => console.log(`Költségkeret ${budgetId}: napi ${opts.amount} beállítva.`))
    }), 'haszno ads budgets update 987654321 --amount 7500 --yes'))
  return budgets
}

function buildKeywords(): Command {
  const kw = new Command('keywords').description('Kulcsszó-teljesítmény és kizáró kulcsszavak')
  kw.addCommand(addExample(new Command('performance')
    .description('Kulcsszavak teljesítménye az utolsó N napban')
    .option('--days <n>', 'napok száma (1–3650)', '30')
    .option('--limit <n>', 'legfeljebb ennyi sor', '50')
    .action(async (opts: { days?: string; limit?: string }, cmd: Command) => {
      const json = isJson(cmd)
      const limit = Number(opts.limit ?? '50')
      if (!/^\d+$/.test(opts.limit ?? '50') || limit < 1 || limit > 10000) failCli('Hiba: --limit 1 és 10000 közötti egész szám legyen.', 2, { json })
      const where = dateFilter(opts.days, json)
      const ctx = resolveCtx(cmd.optsWithGlobals(), json)
      const rows = await gaqlRows(ctx, `SELECT campaign.name, ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type, metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions, metrics.average_cpc FROM keyword_view WHERE ${where} ORDER BY metrics.clicks DESC LIMIT ${limit}`, json)
      const cur = await customerCurrency(ctx, json)
      const data = rows.map((r) => ({
        campaign: r.campaign?.name, keyword: r.adGroupCriterion?.keyword?.text, match: r.adGroupCriterion?.keyword?.matchType,
        impressions: num(r.metrics?.impressions), clicks: num(r.metrics?.clicks), cost: fromMicros(r.metrics?.costMicros),
        conversions: num(r.metrics?.conversions), avgCpc: fromMicros(r.metrics?.averageCpc),
      }))
      emit(json, { currency: cur, keywords: data }, () => {
        if (!data.length) { console.log('Nincs adat.'); return }
        printTable(['Kulcsszó', 'Egyezés', 'Kampány', 'Kattintás', 'Költség', 'Konv.', 'Átl. CPC'],
          data.map((d) => [String(d.keyword ?? ''), String(d.match ?? ''), String(d.campaign ?? ''), String(d.clicks), money(d.cost, cur), String(d.conversions), money(d.avgCpc, cur)]))
      })
    }), 'haszno ads keywords performance --days 30'))

  const negative = new Command('negative').description('Kizáró kulcsszavak')
  negative.addCommand(addExample(new Command('add')
    .description('Kizáró kulcsszavak hozzáadása egy kampányhoz (írás — szükséges --yes)')
    .argument('<campaignId>', 'kampányazonosító')
    .requiredOption('--keywords <a,b,c>', 'kizáró kulcsszavak vesszővel elválasztva')
    .option('--match <type>', 'phrase | exact | broad', 'phrase')
    .option('--yes', 'megerősítés nélkül fut le')
    .option('--dry-run', 'csak kiírja a kérést, nem küld semmit')
    .action(async (campaignId: string, opts: WriteOpts & { keywords: string; match?: string }, cmd: Command) => {
      const json = isJson(cmd)
      requireId(campaignId, 'a kampányazonosító', json)
      const keywords = parseKeywordList(opts.keywords, json)
      if (keywords.length === 0) failCli('Hiba: legalább egy kizáró kulcsszó szükséges.', 2, { json })
      const match = parseMatch(opts.match, json)
      const ctx = resolveCtx(cmd.optsWithGlobals(), json)
      const campaign = `customers/${ctx.customerId}/campaigns/${campaignId}`
      const body = { operations: keywords.map((text) => ({ create: { campaign, negative: true, keyword: { text, matchType: match } } })) }
      const out = await doWrite({ ctx, json, opts, question: `${keywords.length} kizáró kulcsszó hozzáadása a(z) #${campaignId} kampányhoz?`, apiPath: `/customers/${ctx.customerId}/campaignCriteria:mutate`, body })
      if (out === undefined) return
      emit(json, out, () => console.log(`${keywords.length} kizáró kulcsszó hozzáadva a(z) #${campaignId} kampányhoz.`))
    }), 'haszno ads keywords negative add 123456789 --keywords "ingyen,használt" --yes'))
  kw.addCommand(negative)
  return kw
}

function buildReport(): Command {
  return addExample(new Command('report')
    .description('Kampányonkénti költség, kattintás, konverzió, ROAS, CPA — a pazarló kampányok jelölésével')
    .option('--days <n>', 'napok száma (1–3650)', '30')
    .action(async (opts: { days?: string }, cmd: Command) => {
      const json = isJson(cmd)
      const ctx = resolveCtx(cmd.optsWithGlobals(), json)
      const rows = await fetchPerf(ctx, opts.days, json)
      const cur = await customerCurrency(ctx, json)
      const totals = rows.reduce((t, r) => ({ cost: t.cost + r.cost, clicks: t.clicks + r.clicks, conversions: t.conversions + r.conversions, conversionValue: t.conversionValue + r.conversionValue }), { cost: 0, clicks: 0, conversions: 0, conversionValue: 0 })
      emit(json, { currency: cur, days: Number(opts.days ?? 30), totals, campaigns: rows }, () => {
        if (!rows.length) { console.log('Nincs adat.'); return }
        printTable(['Kampány', 'Költség', 'Kattintás', 'Konv.', 'Konv. érték', 'ROAS', 'CPA', ''],
          rows.map((r) => [r.name, money(r.cost, cur), String(r.clicks), String(r.conversions), money(r.conversionValue, cur),
            r.roas === null ? '—' : r.roas.toFixed(2), r.cpa === null ? '—' : money(r.cpa, cur), r.wasteful ? 'pazarló' : '']))
        const waste = rows.filter((r) => r.wasteful)
        console.log(`\nÖsszesen: ${money(totals.cost, cur)} költség, ${totals.clicks} kattintás, ${totals.conversions} konverzió.`)
        if (waste.length) console.log(`Pazarló kampányok (költség > 0, konverzió 0): ${waste.map((w) => w.name).join(', ')}`)
      })
    }), 'haszno ads report --days 30')
}

// ---------------------------------------------------------------------------
// Register
// ---------------------------------------------------------------------------

export function registerAdsCommands(program: Command, client: HasznoClient): void {
  const ads = new Command('ads')
    .description('Google Ads kampányok beállítása és kezelése a helyi gépről (a Google adatok nem hagyják el a gépet)')
    .option('--customer <id>', 'Google Ads ügyfélazonosító (felülírja a konfigot és a GOOGLE_ADS_CUSTOMER_ID-t)')
  addExample(ads, 'haszno ads setup --customer 123-456-7890 && haszno ads report --json')

  ads.addCommand(buildSetup())
  ads.addCommand(buildStatus())
  ads.addCommand(buildSkills())
  ads.addCommand(buildAccount())
  ads.addCommand(buildQuery())
  ads.addCommand(buildCampaigns(client))
  ads.addCommand(buildBudgets())
  ads.addCommand(buildKeywords())
  ads.addCommand(buildReport())

  program.addCommand(ads)
}
