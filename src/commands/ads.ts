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
 *   haszno ads budgets update <budgetId> --amount <n> [--force-budget]
 *   haszno ads keywords performance | negative add <campaignId> --keywords "a,b"
 *   haszno ads report [--days 30]
 *   haszno ads context [--out] [--vat-basis gross|net] [--monthly-budget <n>] [--force] [--dry-run]
 *   haszno ads sync-spend [--days 30] [--dry-run] [--yes]
 *   haszno ads conversions setup | upload | adjust --action <id> --since <date>
 *
 * Exit codes: 0 ok · 1 futásidejű hiba · 2 hibás használat / validáció
 */
import { Command } from 'commander'
import { execFile } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import * as readline from 'node:readline'
import { exitCli, failCli, failCli as failCliBase, writeCliError } from '../client/cli-error.js'
import { uncertainWrite } from '../client/error.js'
import type { HasznoClient, Product, AdConversion, AdAdjustment, AdAdjustedItem } from '../client/index.js'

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

export interface AdsConfig { customerId: string; loginCustomerId?: string; projectId?: string; monthlyBudget?: number }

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

export function readConfig(): Partial<AdsConfig> {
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

export interface AdsCtx { customerId: string; loginCustomerId?: string; projectId?: string }

export function resolveCtx(opts: { customer?: string }, json: boolean): AdsCtx {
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

export interface DryRunPreview { _dry_run: true; method: string; url: string; headers: Record<string, string>; body?: unknown; guard?: unknown }

/** Thrown instead of exiting when a caller (batch loops) wants to print a summary of what was already done. */
export class AdsCallError extends Error {
  constructor(message: string, readonly code: string) { super(message) }
}

export async function adsSend(
  ctx: AdsCtx, method: 'GET' | 'POST', apiPath: string, body: unknown, json: boolean, throws = false,
): Promise<unknown> {
  const failCli: (msg: unknown, exitCode: number, o: { json: boolean; code: string }) => never = (msg, exitCode, o) => {
    if (throws) throw new AdsCallError(String(msg), o.code)
    return failCliBase(msg, exitCode, o)
  }
  const token = await getAccessToken()
  if (!token) failCli(NO_TOKEN_MSG, 1, { json, code: 'no_token' })
  // Google Ads searches and idea generators are POSTs too; a validate-only call changes nothing.
  const write = method === 'POST' && !/:(search|searchStream|generate\w+)$/.test(apiPath) &&
    (body as { validateOnly?: boolean } | undefined)?.validateOnly !== true
  const outcome = (message: string) => (write ? uncertainWrite(message) : message)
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
    failCli(outcome(scrub(err instanceof Error ? err.message : String(err), token)), 1, { json, code: 'network_error' })
  }
  let parsed: unknown
  try { parsed = text ? JSON.parse(text) : {} } catch { parsed = { body: text } }
  if (!res.ok) {
    const e = ((Array.isArray(parsed) ? parsed[0] : parsed) as { error?: { message?: string; details?: Array<{ errors?: Array<{ message?: string }> }> } })?.error
    const details = (e?.details ?? []).flatMap((d) => d.errors ?? []).map((x) => x.message).filter(Boolean)
    const msg = [e?.message ?? text.slice(0, 300), ...details].join(' — ')
    const failure = `Google Ads API hiba (HTTP ${res.status}): ${scrub(msg, token)}`
    failCli(res.status >= 500 ? outcome(failure) : failure, 1, { json, code: 'google_ads_error' })
  }
  return parsed
}

export async function gaqlRows(ctx: AdsCtx, query: string, json: boolean): Promise<Array<Record<string, any>>> {
  const out = await adsSend(ctx, 'POST', `/customers/${ctx.customerId}/googleAds:searchStream`, { query }, json)
  const batches = Array.isArray(out) ? out : [out]
  return batches.flatMap((b) => ((b as { results?: Array<Record<string, any>> }).results ?? []))
}

export async function customerCurrency(ctx: AdsCtx, json: boolean): Promise<string> {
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

export const fromMicros = (v: unknown): number => Number(v ?? 0) / 1e6
export const num = (v: unknown): number => Number(v ?? 0)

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

export function requireId(value: string, label: string, json: boolean): string {
  if (!/^\d+$/.test(value)) failCli(`Hiba: ${label} csak számjegyekből állhat.`, 2, { json })
  return value
}

function collect(v: string, prev: string[] = []): string[] { return [...prev, v] }

export function parseKeywordList(raw: string | undefined, json: boolean): string[] {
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

export function parseMatch(raw: string | undefined, json: boolean): 'PHRASE' | 'EXACT' | 'BROAD' {
  const m = (raw ?? 'phrase').toLowerCase()
  if (m !== 'phrase' && m !== 'exact' && m !== 'broad') failCli('Hiba: --match értéke phrase, exact vagy broad lehet.', 2, { json })
  return m.toUpperCase() as 'PHRASE' | 'EXACT' | 'BROAD'
}

function addExample(cmd: Command, example: string): Command {
  return cmd.addHelpText('after', `\nPélda:\n  ${example}\n`)
}

interface WriteOpts { yes?: boolean; dryRun?: boolean }

/** Interactive y/N (or --yes). Agents / CI (no TTY) can never answer the prompt: exit 2 instead of hanging or "succeeding". */
async function confirmWrite(json: boolean, opts: WriteOpts, question: string): Promise<void> {
  const interactive = !json && process.stdin.isTTY === true
  const ok = opts.yes ? true : interactive ? await confirm(question) : false
  if (!ok) {
    const msg = 'Megszakítva: írási művelethez --yes kapcsoló (vagy interaktív igen) szükséges.'
    if (json) writeCliError(msg, { json: true, code: 'confirmation_required' })
    else if (interactive) console.log(msg)
    else writeCliError(msg, { json: false, code: 'confirmation_required' })
    exitCli(interactive ? 0 : 2)
  }
}

/** Common write path: dry-run prints the masked request; otherwise needs --yes / interactive y/N. */
export function buildDryRunPreview(ctx: AdsCtx, apiPath: string, body: unknown, guard?: unknown): DryRunPreview {
  return {
    _dry_run: true, method: 'POST', url: `${ADS_API_BASE}${apiPath}`, headers: maskHeaders(buildHeaders(ctx, '***')), body,
    ...(guard !== undefined && { guard }),
  }
}

async function doWrite(o: {
  ctx: AdsCtx; json: boolean; opts: WriteOpts; question: string; apiPath: string; body: unknown; skipConfirm?: boolean
  guard?: unknown; throws?: boolean
}): Promise<unknown | undefined> {
  if (o.opts.dryRun) {
    console.log(JSON.stringify(buildDryRunPreview(o.ctx, o.apiPath, o.body, o.guard), null, o.json ? undefined : 2))
    return undefined
  }
  if (!o.skipConfirm) await confirmWrite(o.json, o.opts, o.question)
  return adsSend(o.ctx, 'POST', o.apiPath, o.body, o.json, o.throws === true)
}

function emit(json: boolean, data: unknown, human: () => void): void {
  if (json) console.log(JSON.stringify(data))
  else human()
}

// ---------------------------------------------------------------------------
// Spend guard (budgets update / campaigns enable / campaigns create)
// ---------------------------------------------------------------------------

export const BUDGET_MULTIPLIER_LIMIT = 3
export const DAYS_PER_MONTH = 30.4

export interface MaxDaily { micros: bigint; source: 'env' | 'monthlyBudget' }
export interface BudgetGuardViolation { code: 'multiplier' | 'max_daily' | 'shared' | 'not_daily'; message: string }
export interface BudgetGuardResult {
  oldMicros: string | null
  newMicros: string
  old: number | null
  new: number
  multiplier: number | null
  maxDaily: number | null
  maxDailySource: 'env' | 'monthlyBudget' | null
  shared: boolean
  sharedCampaigns: string[]
  violations: BudgetGuardViolation[]
  forced: boolean
}

/** The configured monthly budget, only for the account it was set for (a cap is per account and currency). */
export function monthlyBudgetFor(customerId: string): number | undefined {
  const cfg = readConfig()
  return cfg.customerId === customerId ? cfg.monthlyBudget : undefined
}

/** Absolute daily cap: env HASZNO_ADS_MAX_DAILY_BUDGET, else config monthlyBudget / 30.4, else none. */
export function resolveMaxDaily(json: boolean, cfgMonthly?: number): MaxDaily | null {
  const env = process.env['HASZNO_ADS_MAX_DAILY_BUDGET']?.trim()
  if (env) {
    const m = toMicros(env)
    if (m === null || BigInt(m) <= 0n) failCli('Hiba: a HASZNO_ADS_MAX_DAILY_BUDGET pozitív szám legyen.', 2, { json })
    return { micros: BigInt(m), source: 'env' }
  }
  if (typeof cfgMonthly === 'number' && Number.isFinite(cfgMonthly) && cfgMonthly > 0) {
    return { micros: BigInt(Math.round((cfgMonthly / DAYS_PER_MONTH) * 1e6)), source: 'monthlyBudget' }
  }
  return null
}

export function evaluateBudgetGuard(i: {
  oldMicros?: string | null; newMicros: string; shared?: boolean; sharedCampaigns?: string[]; maxDaily?: MaxDaily | null; force?: boolean
}): BudgetGuardResult {
  const oldMicros = i.oldMicros ?? null
  const neu = BigInt(i.newMicros)
  const old = oldMicros === null ? null : BigInt(oldMicros)
  const multiplier = old !== null && old > 0n ? Number(neu) / Number(old) : null
  const violations: BudgetGuardViolation[] = []
  const fmt = (m: bigint | string) => (Number(m) / 1e6).toLocaleString('hu-HU', { maximumFractionDigits: 2 })
  if (old !== null && old > 0n && neu > old * BigInt(BUDGET_MULTIPLIER_LIMIT)) {
    violations.push({ code: 'multiplier', message: `a napi keret több mint ${BUDGET_MULTIPLIER_LIMIT}-szorosára nőne (${fmt(old)} → ${fmt(neu)}, ×${multiplier!.toFixed(2)})` })
  }
  if (i.maxDaily && neu > i.maxDaily.micros) {
    violations.push({ code: 'max_daily', message: `a napi keret (${fmt(neu)}) meghaladja a napi felső korlátot (${fmt(i.maxDaily.micros)}; forrás: ${i.maxDaily.source === 'env' ? 'HASZNO_ADS_MAX_DAILY_BUDGET' : 'havi keret / 30,4'})` })
  }
  const sharedCampaigns = i.sharedCampaigns ?? []
  if (i.shared) {
    violations.push({ code: 'shared', message: `megosztott költségkeret${sharedCampaigns.length ? `, több kampány használja: ${sharedCampaigns.join(', ')}` : ''}` })
  }
  return {
    oldMicros, newMicros: i.newMicros, old: old === null ? null : Number(old) / 1e6, new: Number(neu) / 1e6,
    multiplier, maxDaily: i.maxDaily ? Number(i.maxDaily.micros) / 1e6 : null, maxDailySource: i.maxDaily?.source ?? null,
    shared: i.shared === true, sharedCampaigns, violations, forced: false,
  }
}

/** "napi keret: régi → új (×szorzó)" */
export function guardLabel(g: BudgetGuardResult): string {
  const f = (n: number) => n.toLocaleString('hu-HU', { maximumFractionDigits: 2 })
  if (g.old === null) return `napi keret: ${f(g.new)}`
  const mult = g.multiplier === null ? '' : ` (×${g.multiplier.toLocaleString('hu-HU', { maximumFractionDigits: 2 })})`
  return `napi keret: ${f(g.old)} → ${f(g.new)}${mult}`
}

/** Refuses (exit 2, budget_guard) when a limit is exceeded, unless --force-budget. */
export function enforceBudgetGuard(json: boolean, g: BudgetGuardResult, force: boolean | undefined): BudgetGuardResult {
  if (g.violations.length === 0) return g
  if (!force) {
    failCli(`Költségkeret-védelem: ${g.violations.map((v) => v.message).join('; ')}. Szándékos módosításhoz add meg: --force-budget`, 2, { json, code: 'budget_guard', hint: 'Újrafuttatás: --force-budget' })
  }
  if (!json) process.stderr.write(`Figyelem (--force-budget): ${g.violations.map((v) => v.message).join('; ')}\n`)
  return { ...g, forced: true }
}

/** `daily` is false for a budget with a total amount for a period: Google then sends no daily amount to check. */
export interface BudgetInfo { budgetId: string; amountMicros: string; daily: boolean; shared: boolean; campaigns: string[] }

export async function readBudget(ctx: AdsCtx, budgetId: string, json: boolean): Promise<BudgetInfo> {
  const rows = await gaqlRows(ctx, `SELECT campaign_budget.id, campaign_budget.amount_micros, campaign_budget.explicitly_shared FROM campaign_budget WHERE campaign_budget.id = ${budgetId}`, json)
  const b = rows[0]?.campaignBudget
  if (!b) failCli(`Hiba: a(z) ${budgetId} költségkeret nem található.`, 1, { json, code: 'budget_not_found' })
  const shared = b.explicitlyShared === true
  let campaigns: string[] = []
  if (shared) {
    const cr = await gaqlRows(ctx, `SELECT campaign.id, campaign.name FROM campaign WHERE campaign_budget.id = ${budgetId} AND campaign.status != 'REMOVED'`, json)
    campaigns = cr.map((r) => `${r.campaign?.name ?? ''} (#${r.campaign?.id ?? '?'})`)
  }
  return { budgetId, amountMicros: String(b.amountMicros ?? '0'), daily: Number(b.amountMicros ?? 0) > 0, shared, campaigns }
}

/** A total budget has no daily amount to change, and the guard could not compare it. */
export function requireDailyBudget(b: BudgetInfo, json: boolean): void {
  if (!b.daily) failCli(`Hiba: a(z) ${b.budgetId} nem napi, hanem teljes időszakra szóló költségkeret. Ezt a Google Ads felületén módosítsd.`, 1, { json, code: 'budget_not_daily' })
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
    .option('--monthly-budget <n>', 'havi hirdetési keret a fiók pénznemében (a napi keret felső korlátja: keret/30,4)')
    .option('--no-check', 'ne hívja meg a Google Ads API-t ellenőrzésre')
    .action(async (opts: { customer?: string; loginCustomer?: string; project?: string; monthlyBudget?: string; check?: boolean }, cmd: Command) => {
      const o = cmd.optsWithGlobals<typeof opts & { json?: boolean }>()
      const json = o.json === true
      if (!o.customer) failCli('Hiba: --customer <id> megadása kötelező (10 számjegy).', 2, { json })
      const customerId = normalizeCustomerId(o.customer)
      if (!customerId) failCli('Hiba: az ügyfélazonosító 10 számjegy legyen (kötőjellel is jó).', 2, { json })
      // Saved settings belong to one account: a new setup keeps what is not given again, switching --customer drops them.
      // An empty value (--login-customer "") clears a setting.
      const saved = readConfig()
      const prevCfg: Partial<AdsConfig> = saved.customerId === customerId ? saved : {}
      let loginCustomerId = o.loginCustomer === undefined ? prevCfg.loginCustomerId : undefined
      if (o.loginCustomer) {
        loginCustomerId = normalizeCustomerId(o.loginCustomer) ?? undefined
        if (!loginCustomerId) failCli('Hiba: a --login-customer 10 számjegy legyen.', 2, { json })
      }
      const projectId = o.project === undefined ? prevCfg.projectId : o.project || undefined
      let monthlyBudget = prevCfg.monthlyBudget
      if (o.monthlyBudget !== undefined) {
        monthlyBudget = Number(o.monthlyBudget)
        if (o.monthlyBudget.trim() === '' || !Number.isFinite(monthlyBudget) || monthlyBudget <= 0) failCli('Hiba: --monthly-budget pozitív szám legyen.', 2, { json })
      }
      const cfg: AdsConfig = { customerId, ...(loginCustomerId && { loginCustomerId }), ...(projectId && { projectId }), ...(typeof monthlyBudget === 'number' && monthlyBudget > 0 && { monthlyBudget }) }
      writeConfig(cfg)

      let accessible: boolean | null = null
      if (o.check !== false) {
        const ctx: AdsCtx = { customerId, loginCustomerId, projectId: process.env['GOOGLE_CLOUD_PROJECT'] || projectId }
        // A GAQL read on the customer itself also works for client accounts reached through a manager (MCC),
        // which customers:listAccessibleCustomers does not list.
        // API / token errors are reported by failCli (exit 1) with Google's message; the config is already saved.
        if (!json) console.error(`Beállítás mentve: ${adsConfigPath()} — ellenőrzés…`)
        const rows = await gaqlRows(ctx, 'SELECT customer.id FROM customer LIMIT 1', json)
        accessible = rows.length > 0
      }
      emit(json, { configPath: adsConfigPath(), config: cfg, accessible }, () => {
        console.log(`Beállítás mentve: ${adsConfigPath()}`)
        console.log(`Ügyfél: ${customerId}${loginCustomerId ? `  (manager: ${loginCustomerId})` : ''}${projectId ? `  projekt: ${projectId}` : ''}`)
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

export interface PerfRow {
  id: string; name: string; status: string; impressions: number; clicks: number
  cost: number; conversions: number; conversionValue: number; roas: number | null; cpa: number | null; wasteful: boolean
}

export async function fetchPerf(ctx: AdsCtx, days: string | undefined, json: boolean): Promise<PerfRow[]> {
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

/** Spend guard evaluation for starting a campaign (reads its budget); the caller decides whether to enforce it. */
export async function campaignEnableGuard(ctx: AdsCtx, id: string, json: boolean): Promise<BudgetGuardResult> {
  const rows = await gaqlRows(ctx, `SELECT campaign.id, campaign.name, campaign_budget.id FROM campaign WHERE campaign.id = ${id}`, json)
  const budgetId = rows[0]?.campaignBudget?.id
  if (!rows[0]) failCli(`Hiba: a(z) #${id} kampány nem található.`, 1, { json, code: 'campaign_not_found' })
  if (budgetId === undefined) failCli(`Hiba: a(z) #${id} kampány költségkerete nem olvasható.`, 1, { json, code: 'budget_not_found' })
  const b = await readBudget(ctx, String(budgetId), json)
  const guard = evaluateBudgetGuard({
    oldMicros: b.amountMicros, newMicros: b.amountMicros, shared: b.shared, sharedCampaigns: b.campaigns,
    maxDaily: resolveMaxDaily(json, monthlyBudgetFor(ctx.customerId)),
  })
  if (!b.daily) guard.violations.push({ code: 'not_daily', message: 'teljes időszakra szóló költségkeret, ezért a napi felső korlát nem ellenőrizhető' })
  return guard
}

/** Campaign list rows in the shape of `campaigns list --json`. */
export function shapeCampaignList(rows: Array<Record<string, any>>) {
  return rows.map((r) => ({
    id: String(r.campaign?.id), name: r.campaign?.name, status: r.campaign?.status, type: r.campaign?.advertisingChannelType,
    budgetId: String(r.campaignBudget?.id ?? ''), dailyBudget: fromMicros(r.campaignBudget?.amountMicros),
  }))
}

export const CAMPAIGN_LIST_GAQL = "SELECT campaign.id, campaign.name, campaign.status, campaign.advertising_channel_type, campaign_budget.id, campaign_budget.amount_micros FROM campaign WHERE campaign.status != 'REMOVED' ORDER BY campaign.id"

export function keywordPerformanceGaql(where: string, limit: number): string {
  return `SELECT campaign.name, ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type, metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions, metrics.average_cpc FROM keyword_view WHERE ${where} ORDER BY metrics.clicks DESC LIMIT ${limit}`
}

export function shapeKeywords(rows: Array<Record<string, any>>) {
  return rows.map((r) => ({
    campaign: r.campaign?.name, keyword: r.adGroupCriterion?.keyword?.text, match: r.adGroupCriterion?.keyword?.matchType,
    impressions: num(r.metrics?.impressions), clicks: num(r.metrics?.clicks), cost: fromMicros(r.metrics?.costMicros),
    conversions: num(r.metrics?.conversions), avgCpc: fromMicros(r.metrics?.averageCpc),
  }))
}

export function reportTotals(rows: PerfRow[]) {
  return rows.reduce((t, r) => ({ cost: t.cost + r.cost, clicks: t.clicks + r.clicks, conversions: t.conversions + r.conversions, conversionValue: t.conversionValue + r.conversionValue }), { cost: 0, clicks: 0, conversions: 0, conversionValue: 0 })
}

function buildCampaigns(client: HasznoClient): Command {
  const campaigns = new Command('campaigns').description('Kampányok listázása, teljesítménye, indítása/leállítása és létrehozása')

  campaigns.addCommand(addExample(new Command('list')
    .description('Kampányok listája (költségkeret-azonosítóval)')
    .action(async (_o: object, cmd: Command) => {
      const json = isJson(cmd)
      const ctx = resolveCtx(cmd.optsWithGlobals(), json)
      const rows = await gaqlRows(ctx, CAMPAIGN_LIST_GAQL, json)
      const cur = await customerCurrency(ctx, json)
      const data = shapeCampaignList(rows)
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
    const sub = new Command(name)
      .description(`Kampány ${verb} (írás — szükséges --yes)`)
      .argument('<id>', 'kampányazonosító')
      .option('--yes', 'megerősítés nélkül fut le')
      .option('--dry-run', 'csak kiírja a kérést, nem küld semmit')
      .action(async (id: string, opts: WriteOpts & { forceBudget?: boolean }, cmd: Command) => {
        const json = isJson(cmd)
        requireId(id, 'a kampányazonosító', json)
        const ctx = resolveCtx(cmd.optsWithGlobals(), json)
        let guard: BudgetGuardResult | undefined
        if (status === 'ENABLED') {
          // Starting a campaign spends its budget: read it first and apply the spend guard.
          guard = enforceBudgetGuard(json, await campaignEnableGuard(ctx, id, json), opts.forceBudget)
        }
        const body = { operations: [{ update: { resourceName: `customers/${ctx.customerId}/campaigns/${id}`, status }, updateMask: 'status' }] }
        const out = await doWrite({
          ctx, json, opts, guard,
          question: `Kampány #${id} ${verb}?${guard ? ` (${guardLabel(guard)})` : ''}`,
          apiPath: `/customers/${ctx.customerId}/campaigns:mutate`, body,
        })
        if (out === undefined) return
        emit(json, guard ? { ...(out as object), guard } : out, () => console.log(`Kampány #${id}: ${status === 'PAUSED' ? 'leállítva' : 'elindítva'}.${guard ? ` (${guardLabel(guard)})` : ''}`))
      })
    if (status === 'ENABLED') sub.option('--force-budget', 'költségkeret-védelem felülírása (napi felső korlát, megosztott keret)')
    campaigns.addCommand(addExample(sub, `haszno ads campaigns ${name} 123456789 --yes`))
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
    .option('--force-budget', 'költségkeret-védelem felülírása (napi felső korlát)')
    .option('--yes', 'megerősítés nélkül fut le')
    .option('--dry-run', 'csak kiírja a kérést, nem küld semmit')
    .action(async (opts: {
      name?: string; dailyBudget?: string; finalUrl?: string; headline?: string[]; description?: string[]; keywords?: string
      match?: string; location?: string; language?: string; maxCpc?: string; enable?: boolean; fromProducts?: boolean
      top?: string; minMargin?: string; validateOnly?: boolean; forceBudget?: boolean; yes?: boolean; dryRun?: boolean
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
      // A new campaign has no previous budget: only the absolute daily cap applies.
      const guard = enforceBudgetGuard(json, evaluateBudgetGuard({
        newMicros: plan.dailyBudgetMicros, maxDaily: resolveMaxDaily(json, monthlyBudgetFor(ctx.customerId)),
      }), opts.forceBudget)

      if (derivedPlan && !json) {
        console.log(`Termékekből származtatott terv (${derivedPlan.products.length} termék):`)
        for (const p of derivedPlan.products) console.log(`  - ${p.name}  (fedezet ${p.current.marginPct.toFixed(1)}%, készlet ${p.stock})`)
        console.log(`Kulcsszavak (${keywords.length}): ${keywords.join(', ')}`)
        console.log(`Címsorok (${headlines.length}): ${headlines.join(' | ')}`)
        console.log(`Leírások: ${descriptions.join(' | ')}`)
        console.log(`Cél-URL: ${plan.finalUrl}  ·  napi keret: ${opts.dailyBudget}  ·  státusz: ${plan.enable ? 'ENABLED' : 'PAUSED'}\n`)
      }

      const out = await doWrite({
        ctx, json, opts, guard,
        question: `Létrehozzam a "${plan.name}" kampányt (${plan.enable ? 'ENABLED' : 'PAUSED'}, ${guardLabel(guard)})?`,
        apiPath: `/customers/${ctx.customerId}/googleAds:mutate`, body, skipConfirm: opts.validateOnly === true,
      })
      if (out === undefined) return
      const responses = ((out as { mutateOperationResponses?: Array<{ campaignResult?: { resourceName?: string } }> }).mutateOperationResponses ?? [])
      const campaignRn = responses.map((r) => r.campaignResult?.resourceName).find(Boolean)
      const campaignId = campaignRn?.split('/').pop()
      emit(json, { validateOnly: opts.validateOnly === true, guard, campaign: campaignRn ?? null, campaignId: campaignId ?? null, status: plan.enable ? 'ENABLED' : 'PAUSED', response: out }, () => {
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
    .option('--force-budget', 'költségkeret-védelem felülírása (3× szabály, napi felső korlát, megosztott keret)')
    .option('--yes', 'megerősítés nélkül fut le')
    .option('--dry-run', 'csak kiírja a kérést, nem küld semmit')
    .action(async (budgetId: string, opts: WriteOpts & { amount: string; forceBudget?: boolean }, cmd: Command) => {
      const json = isJson(cmd)
      requireId(budgetId, 'a költségkeret-azonosító', json)
      const micros = toMicros(opts.amount)
      if (micros === null || BigInt(micros) <= 0n) failCli('Hiba: --amount pozitív, tizedesponttal írt szám legyen (max 6 tizedes).', 2, { json })
      const ctx = resolveCtx(cmd.optsWithGlobals(), json)
      const current = await readBudget(ctx, budgetId, json)
      requireDailyBudget(current, json)
      const guard = enforceBudgetGuard(json, evaluateBudgetGuard({
        oldMicros: current.amountMicros, newMicros: micros!, shared: current.shared, sharedCampaigns: current.campaigns,
        maxDaily: resolveMaxDaily(json, monthlyBudgetFor(ctx.customerId)),
      }), opts.forceBudget)
      const body = { operations: [{ update: { resourceName: `customers/${ctx.customerId}/campaignBudgets/${budgetId}`, amountMicros: micros }, updateMask: 'amount_micros' }] }
      const out = await doWrite({ ctx, json, opts, guard, question: `A(z) ${budgetId} költségkeret: ${guardLabel(guard)}?`, apiPath: `/customers/${ctx.customerId}/campaignBudgets:mutate`, body })
      if (out === undefined) return
      emit(json, { ...(out as object), guard }, () => console.log(`Költségkeret ${budgetId}: ${guardLabel(guard)} beállítva.`))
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
      const rows = await gaqlRows(ctx, keywordPerformanceGaql(where, limit), json)
      const cur = await customerCurrency(ctx, json)
      const data = shapeKeywords(rows)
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
      // Skip keywords the campaign already excludes (same text + match type): re-running is idempotent.
      const present = await gaqlRows(ctx, `SELECT campaign_criterion.keyword.text, campaign_criterion.keyword.match_type FROM campaign_criterion WHERE campaign.id = ${campaignId} AND campaign_criterion.negative = TRUE AND campaign_criterion.type = KEYWORD`, json)
      const have = new Set(present.map((r) => `${String(r.campaignCriterion?.keyword?.text ?? '').toLowerCase()}|${String(r.campaignCriterion?.keyword?.matchType ?? '')}`))
      const toAdd = keywords.filter((k) => !have.has(`${k.toLowerCase()}|${match}`))
      const preExisting = keywords.length - toAdd.length
      if (toAdd.length === 0) {
        emit(json, { added: 0, existing: preExisting, failed: 0, errors: [] }, () => console.log(`Mind a ${preExisting} kizáró kulcsszó már szerepel a(z) #${campaignId} kampányban — nincs teendő.`))
        return
      }
      const body = { operations: toAdd.map((text) => ({ create: { campaign, negative: true, keyword: { text, matchType: match } } })), partialFailure: true }
      const out = await doWrite({ ctx, json, opts, question: `${toAdd.length} kizáró kulcsszó hozzáadása a(z) #${campaignId} kampányhoz?`, apiPath: `/customers/${ctx.customerId}/campaignCriteria:mutate`, body })
      if (out === undefined) return
      const p = classifyPartialFailure(out, 'operations', toAdd.length)
      const existing = preExisting + p.existing
      emit(json, { added: p.added, existing, failed: p.failed, errors: p.messages, response: out }, () => {
        console.log(`Kizáró kulcsszavak a(z) #${campaignId} kampányhoz: hozzáadva ${p.added} · már szerepelt ${existing} · hiba ${p.failed}`)
        for (const m of p.messages) console.log(`  hiba: ${m}`)
      })
      if (p.failed > 0) exitCli(1)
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
      const totals = reportTotals(rows)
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
// Context (.agents/product-marketing.md), spend sync, offline conversions
// ---------------------------------------------------------------------------

export const DEFAULT_CONTEXT_PATH = '.agents/product-marketing.md'
export const VAT_FACTOR = 1.27
export const TARGET_ROAS_FACTOR = 1.3
const MISSING = 'HIÁNYZIK – kérdezd meg'

export type VatBasis = 'gross' | 'net'

export interface ContextStats {
  productCount: number
  inStockCount: number
  avgMarginPct: number | null
  medianMarginPct: number | null
  breakevenRoas: number | null
  targetRoas: number | null
  hardFloorRoas: number | null
  topSuppliers: Array<{ name: string; count: number }>
  topProducts: Array<{ name: string; marginPct: number; priceGross: number; stock: number }>
}

/** Pure math for the product-marketing context. breakeven ROAS = 1 / margin (× 1.27 on a gross, VAT-inclusive basis). */
export function computeContextStats(products: Product[], vatBasis: VatBasis): ContextStats {
  const listed = products.filter((p) => p.listed)
  const margins = listed.map((p) => p.current?.marginPct).filter((m): m is number => typeof m === 'number' && Number.isFinite(m))
  const avg = margins.length ? margins.reduce((a, b) => a + b, 0) / margins.length : null
  const sorted = [...margins].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  const median = sorted.length ? (sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2) : null
  const breakeven = avg !== null && avg > 0 ? (1 / (avg / 100)) * (vatBasis === 'gross' ? VAT_FACTOR : 1) : null
  const counts = new Map<string, number>()
  for (const p of listed) if (p.supplierName) counts.set(p.supplierName, (counts.get(p.supplierName) ?? 0) + 1)
  const inStock = listed.filter((p) => p.stock > 0)
  return {
    productCount: listed.length,
    inStockCount: inStock.length,
    avgMarginPct: avg,
    medianMarginPct: median,
    breakevenRoas: breakeven,
    targetRoas: breakeven === null ? null : breakeven * TARGET_ROAS_FACTOR,
    hardFloorRoas: breakeven,
    topSuppliers: [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 5).map(([name, count]) => ({ name, count })),
    topProducts: inStock
      .filter((p) => typeof p.current?.marginPct === 'number')
      .sort((a, b) => b.current.marginPct - a.current.marginPct)
      .slice(0, 10)
      .map((p) => ({ name: p.name, marginPct: p.current.marginPct, priceGross: p.priceGross, stock: p.stock })),
  }
}

const cell = (v: string) => v.replace(/\|/g, '/').replace(/\s+/g, ' ').trim()

export function renderProductMarketing(stats: ContextStats, o: { vatBasis: VatBasis; monthlyBudget?: number; date: string }): string {
  // A null ROAS with margin data present means the catalogue is not profitable, not that data is missing.
  const unprofitable = stats.avgMarginPct !== null && stats.avgMarginPct <= 0
  const x = (n: number | null) => (n === null ? (unprofitable ? 'NEM ÉRTELMEZHETŐ – az átlagos fedezet ≤ 0%, hirdetés előtt áraz újra' : 'HIÁNYZIK') : `${n.toFixed(2)}×`)
  const pct = (n: number | null) => (n === null ? 'HIÁNYZIK' : `${n.toFixed(1)}%`)
  const basisText = o.vatBasis === 'gross'
    ? `bruttó (ÁFA-s) alapon: a Google Ads konverziós érték ÁFA-val együtt értendő, ezért a 1 / fedezet érték ${VAT_FACTOR}-szeresével számolunk`
    : 'nettó alapon: 1 / fedezet (ÁFA nélküli konverziós érték esetén)'
  const L: string[] = []
  L.push('# Product Marketing Context', '')
  L.push('## Product Overview', '')
  L.push('- Bolt: HIÁNYZIK – kérdezd meg')
  L.push(`- Listázott termékek: ${stats.productCount > 0 ? `${stats.productCount} (ebből készleten: ${stats.inStockCount})` : 'HIÁNYZIK – nincs listázott termék'}`)
  L.push(`- Fő beszállítók (kategóriaadat nincs, a beszállító szerint): ${stats.topSuppliers.length ? stats.topSuppliers.map((t) => `${t.name} (${t.count})`).join(', ') : 'HIÁNYZIK'}`, '')
  L.push('## Target Audience', '', '- TODO – tulajdonos tölti ki', '')
  L.push('## Differentiation', '', '- TODO – tulajdonos tölti ki (mi tesz minket mássá, mint a versenytársak?)', '')
  L.push('## Goals', '', '- TODO – tulajdonos tölti ki (pl. havi profit, új vásárlók száma)', '')
  L.push('## Paid Ads (optional)', '')
  L.push(`- Átlagos bruttó fedezet: ${pct(stats.avgMarginPct)}`)
  L.push(`- Medián bruttó fedezet: ${pct(stats.medianMarginPct)}`)
  L.push(`- Fedezeti ROAS (breakeven = 1 / fedezet): ${x(stats.breakevenRoas)} — ${basisText}`)
  L.push(`- Cél-ROAS (target = breakeven × ${TARGET_ROAS_FACTOR}): ${x(stats.targetRoas)}`)
  L.push(`- Alsó határ (hard floor = breakeven): ${x(stats.hardFloorRoas)}`)
  L.push(`- Havi költségkeret: ${o.monthlyBudget === undefined ? MISSING : `${o.monthlyBudget.toLocaleString('hu-HU')} HUF`}`, '')
  L.push('### Conversions', '', '| Konverzió | Érték | Alap | Elsődleges |', '|---|---|---|---|', '| Haszno profit (offline upload) | rendelés haszna | profit_net | igen |', '')
  L.push(
    '> A fenti ROAS-értékek **bevétel** alapú konverzióértékre szólnak. Ha az elsődleges konverzió a Haszno profit',
    `> (offline feltöltés), az érték már a haszon: ott a nullszaldó ROAS = 1,0×, a cél ${String(TARGET_ROAS_FACTOR).replace('.', ',')}×, a kemény padló 1,0×.`,
    '',
  )
  L.push('### Top 10 legjobb fedezetű készleten lévő termék', '')
  if (stats.topProducts.length) {
    L.push('| Termék | Fedezet | Bruttó ár | Készlet |', '|---|---|---|---|')
    for (const p of stats.topProducts) L.push(`| ${cell(p.name)} | ${p.marginPct.toFixed(1)}% | ${p.priceGross} | ${p.stock} |`)
  } else L.push('HIÁNYZIK – nincs készleten lévő, listázott termék fedezettel')
  L.push('', '### Agent permissions', '')
  L.push('- Agent may: read, compare, flag, draft, recommend')
  L.push('- Agent may not (without approval): change budgets or bids, pause or launch, edit tracking, publish ads', '')
  L.push('## Learnings', '', '| Dátum | Tanulság | Forrás |', '|---|---|---|', '')
  L.push('## Changelog', '', `- v1 (${o.date}) — Haszno-adatokból generálva (haszno ads context)`, '')
  return L.join('\n')
}

export interface SpendRow { sku: string; platform: 'google'; periodFrom: string; periodTo: string; spendHuf: number; clicks: number; impressions: number }

/** Sum shopping_performance_view rows per product item id (ids sent as returned by Google). */
export function aggregateSpend(rows: Array<Record<string, any>>, periodFrom: string, periodTo: string): SpendRow[] {
  const acc = new Map<string, { micros: number; clicks: number; impressions: number }>()
  for (const r of rows) {
    const id = String(r.segments?.productItemId ?? '').trim()
    if (!id) continue
    const a = acc.get(id) ?? { micros: 0, clicks: 0, impressions: 0 }
    a.micros += num(r.metrics?.costMicros)
    a.clicks += num(r.metrics?.clicks)
    a.impressions += num(r.metrics?.impressions)
    acc.set(id, a)
  }
  return [...acc.entries()].map(([sku, a]) => ({
    sku, platform: 'google' as const, periodFrom, periodTo,
    spendHuf: Math.round(a.micros / 1e6), clicks: a.clicks, impressions: a.impressions,
  }))
}

const fmtDate = (d: Date): string => {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** Last N full days ending yesterday (same window as dateFilter). */
export function lastDaysRange(daysRaw: string | undefined, json: boolean, now = new Date()): { from: string; to: string } {
  const raw = daysRaw ?? '30'
  const d = Number(raw)
  if (!/^\d+$/.test(raw) || d < 1 || d > 3650) failCli('Hiba: --days 1 és 3650 közötti egész szám legyen.', 2, { json })
  const end = new Date(now)
  end.setDate(end.getDate() - 1)
  const start = new Date(end)
  start.setDate(start.getDate() - (d - 1))
  return { from: fmtDate(start), to: fmtDate(end) }
}

export const CONVERSION_BATCH_SIZE = 2000
export const SPEND_BATCH_SIZE = 5000

/** ISO UTC → "yyyy-mm-dd hh:mm:ss+00:00" (Google offline conversion format); null if unparsable. */
export function formatConversionDateTime(iso: string): string | null {
  const t = new Date(iso)
  if (Number.isNaN(t.getTime())) return null
  return t.toISOString().slice(0, 19).replace('T', ' ') + '+00:00'
}

export function buildClickConversions(
  customerId: string, actionId: string, items: AdConversion[],
): { conversions: Array<Record<string, unknown>>; skipped: { noClickId: number; badDate: number } } {
  const conversions: Array<Record<string, unknown>> = []
  const skipped = { noClickId: 0, badDate: 0 }
  for (const c of items) {
    const click = c.gclid ? { gclid: c.gclid } : c.gbraid ? { gbraid: c.gbraid } : c.wbraid ? { wbraid: c.wbraid } : null
    if (!click) { skipped.noClickId++; continue }
    const dt = formatConversionDateTime(c.conversionDateTime)
    if (!dt) { skipped.badDate++; continue }
    conversions.push({
      ...click,
      conversionAction: `customers/${customerId}/conversionActions/${actionId}`,
      conversionDateTime: dt,
      conversionValue: c.valueHuf,
      currencyCode: 'HUF',
      orderId: String(c.orderId),
    })
  }
  return { conversions, skipped }
}

export function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size))
  return out
}

const ALREADY_THERE_CODE = /ALREADY_EXIST|ORDER_ID_ALREADY_IN_USE|ALREADY_RETRACTED|ALREADY_RESTATED|DUPLICATE/
const ALREADY_THERE_MSG = /already (exist|been|retracted|restated)|duplicate/i

export interface PartialOutcome {
  /** Indexes Google reported as already there (empty when it did not say which) */
  dupIndex?: number[]
  /** Items Google took (new) */
  added: number
  /** Items that were already there (duplicate / already-exists) — not a failure */
  existing: number
  failed: number
  messages: string[]
  /** Indexes (into the sent batch) that are done — accepted or already there; null when Google did not say which failed. */
  okIndex: number[] | null
}

/**
 * Classify a partialFailure:true response per item. `field` is the request field the error indexes point at
 * (operations / conversions / conversionAdjustments). Duplicate / already-exists errors are "already there", not failures.
 */
export function classifyPartialFailure(resp: unknown, field: string, total: number): PartialOutcome {
  type E = { message?: string; errorCode?: Record<string, string>; location?: { fieldPathElements?: Array<{ fieldName?: string; index?: number }> } }
  const r = (resp ?? {}) as { partialFailureError?: { message?: string; details?: Array<{ errors?: E[] }> }; results?: unknown[] }
  const err = r.partialFailureError
  const all = Array.from({ length: total }, (_, i) => i)
  if (!err) return { added: total, existing: 0, failed: 0, messages: [], okIndex: all }
  const failSet = new Set<number>()
  const dupSet = new Set<number>()
  const messages: string[] = []
  let unindexedFail = false
  let unindexedDup = false
  for (const d of err.details ?? []) for (const e of d.errors ?? []) {
    const el = (e.location?.fieldPathElements ?? []).find((f) => f.fieldName === field)
    const isDup = Object.values(e.errorCode ?? {}).some((c) => ALREADY_THERE_CODE.test(String(c))) || ALREADY_THERE_MSG.test(e.message ?? '')
    const hasIdx = el !== undefined && typeof el.index === 'number'
    if (hasIdx) (isDup ? dupSet : failSet).add(el!.index!)
    else if (isDup) unindexedDup = true
    else unindexedFail = true
    if (!isDup && e.message) messages.push(e.message)
  }
  for (const i of failSet) dupSet.delete(i)
  if (!failSet.size && !dupSet.size && !unindexedDup && !unindexedFail) unindexedFail = true // an error with no details
  if (messages.length === 0 && unindexedFail && err.message) messages.push(err.message)
  const uniq = [...new Set(messages)].slice(0, 10)
  if (unindexedFail || unindexedDup) {
    const ok = (r.results ?? []).filter((x) => x && typeof x === 'object' && Object.keys(x as object).length > 0).length
    const failed = unindexedFail ? Math.min(total, Math.max(failSet.size, 1, total - ok - dupSet.size)) : failSet.size
    const existing = Math.min(total - failed, Math.max(dupSet.size, unindexedDup ? 1 : 0))
    return { added: total - failed - existing, existing, failed, messages: uniq, okIndex: null }
  }
  return {
    added: total - failSet.size - dupSet.size, existing: dupSet.size, failed: failSet.size, messages: uniq,
    okIndex: all.filter((i) => !failSet.has(i)),
    dupIndex: [...dupSet],
  }
}

/** Google's conversion adjustments (retraction / restatement) for the Haszno ledger rows. */
export function buildConversionAdjustments(
  customerId: string, actionId: string, items: AdAdjustment[], now = new Date(),
): { adjustments: Array<Record<string, unknown>>; kept: AdAdjustment[]; skipped: { badDate: number; badValue: number } } {
  const adjustments: Array<Record<string, unknown>> = []
  const kept: AdAdjustment[] = []
  const skipped = { badDate: 0, badValue: 0 } // badDate stays 0; kept for readers of the JSON output
  const adjustmentDateTime = formatConversionDateTime(now.toISOString())!
  for (const a of items) {
    const row: Record<string, unknown> = {
      conversionAction: `customers/${customerId}/conversionActions/${actionId}`,
      adjustmentType: a.type,
      adjustmentDateTime,
    }
    // Every conversion is uploaded with an orderId, so Google needs that orderId here. gclidDateTimePair is only for
    // conversions reported without one.
    row['orderId'] = String(a.orderId)
    if (a.type === 'RESTATEMENT') {
      if (typeof a.valueHuf !== 'number' || !Number.isFinite(a.valueHuf) || a.valueHuf <= 0) { skipped.badValue++; continue }
      row['restatementValue'] = { adjustedValue: a.valueHuf, currencyCode: 'HUF' }
    }
    adjustments.push(row)
    kept.push(a)
  }
  return { adjustments, kept, skipped }
}

/** Read uploadClickConversions response: how many of the batch went in, how many failed, and Google's messages. */
/** Google's answer for a conversion that an earlier run already uploaded: not a failure on a re-run. */
const ALREADY_UPLOADED_CODES = new Set(['CLICK_CONVERSION_ALREADY_EXISTS', 'ORDER_ID_ALREADY_IN_USE', 'DUPLICATE_CLICK_CONVERSION_IN_REQUEST', 'DUPLICATE_ORDER_ID'])

export function parsePartialFailure(resp: unknown, batchLen: number): { uploaded: number; failed: number; alreadyUploaded: number; messages: string[] } {
  const r = (resp ?? {}) as { partialFailureError?: { message?: string; details?: Array<{ errors?: Array<{ message?: string; errorCode?: Record<string, string>; location?: { fieldPathElements?: Array<{ fieldName?: string; index?: number }> } }> }> }; results?: unknown[] }
  const err = r.partialFailureError
  if (!err) return { uploaded: batchLen, failed: 0, alreadyUploaded: 0, messages: [] }
  const idx = new Set<number>()
  const dupIdx = new Set<number>()
  const messages: string[] = []
  for (const d of err.details ?? []) for (const e of d.errors ?? []) {
    const el = (e.location?.fieldPathElements ?? []).find((f) => f.fieldName === 'conversions')
    const isDup = Object.values(e.errorCode ?? {}).some((c) => ALREADY_UPLOADED_CODES.has(c))
    if (el && typeof el.index === 'number') (isDup ? dupIdx : idx).add(el.index)
    if (e.message && !isDup) messages.push(e.message)
  }
  for (const i of idx) dupIdx.delete(i)
  if (idx.size === 0 && dupIdx.size > 0 && messages.length === 0) {
    return { uploaded: batchLen - dupIdx.size, failed: 0, alreadyUploaded: dupIdx.size, messages: [] }
  }
  if (messages.length === 0 && err.message) messages.push(err.message)
  let failed = idx.size
  if (failed === 0) {
    const ok = (r.results ?? []).filter((x) => x && typeof x === 'object' && Object.keys(x as object).length > 0).length
    failed = Math.max(1, batchLen - ok)
  }
  failed = Math.min(failed, batchLen)
  const alreadyUploaded = Math.min(dupIdx.size, batchLen - failed)
  return { uploaded: batchLen - failed - alreadyUploaded, failed, alreadyUploaded, messages: [...new Set(messages)].slice(0, 10) }
}

const SKIP_LABEL: Record<string, string> = { noProfit: 'profit nélkül / veszteséges', cancelled: 'törölt', noClickId: 'kattintásazonosító nélkül', badDate: 'hibás dátum' }

function isRealDate(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false
  const d = new Date(v + 'T00:00:00Z')
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v
}

export function validateWindow(opts: { since: string; until?: string }, json: boolean): void {
  if (!isRealDate(opts.since)) failCli('Hiba: --since formátuma YYYY-MM-DD legyen.', 2, { json })
  if (opts.until !== undefined && !isRealDate(opts.until)) failCli('Hiba: --until formátuma YYYY-MM-DD legyen.', 2, { json })
  const untilDay = opts.until ?? new Date().toISOString().slice(0, 10)
  if (untilDay < opts.since) failCli('Hiba: --until nem lehet korábbi, mint --since.', 2, { json })
  if ((Date.parse(`${untilDay}T00:00:00Z`) - Date.parse(`${opts.since}T00:00:00Z`)) / 86_400_000 > 90) {
    failCli('Hiba: legfeljebb 90 napos időszak adható meg.', 2, { json })
  }
}

function printDryRun(method: string, urlPath: string, body: unknown, json: boolean): void {
  console.log(JSON.stringify({ _dry_run: true, method, url: urlPath, body }, null, json ? undefined : 2))
}

function buildContext(client: HasznoClient): Command {
  return addExample(new Command('context')
    .description('A bolt termékeiből .agents/product-marketing.md készítése a marketing skilleknek (fedezet, breakeven ROAS)')
    .option('--out <path>', `kimeneti fájl (alapért.: ${DEFAULT_CONTEXT_PATH})`)
    .option('--vat-basis <basis>', 'gross (bruttó, alapért.: ×1,27) | net', 'gross')
    .option('--monthly-budget <n>', 'havi hirdetési keret HUF-ban')
    .option('--force', 'meglévő fájl felülírása')
    .option('--dry-run', 'csak kiírja a tartalmat, nem ír fájlt')
    .action(async (opts: { out?: string; vatBasis?: string; monthlyBudget?: string; force?: boolean; dryRun?: boolean }, cmd: Command) => {
      const json = isJson(cmd)
      const basis = (opts.vatBasis ?? 'gross').toLowerCase()
      if (basis !== 'gross' && basis !== 'net') failCli('Hiba: --vat-basis értéke gross vagy net lehet.', 2, { json })
      let budget: number | undefined
      if (opts.monthlyBudget !== undefined) {
        budget = Number(opts.monthlyBudget)
        if (opts.monthlyBudget.trim() === '' || !Number.isFinite(budget) || budget <= 0) failCli('Hiba: --monthly-budget pozitív szám legyen.', 2, { json })
      }
      const target = path.resolve(opts.out ?? DEFAULT_CONTEXT_PATH)
      if (!opts.dryRun && fs.existsSync(target) && !opts.force) {
        failCli(`Hiba: ${target} már létezik — felülírás: --force (vagy nézd meg előbb: --dry-run).`, 2, { json, code: 'file_exists' })
      }
      let products: Product[]
      try { products = await client.products.list() } catch (err: unknown) { failCli(err, 1, { json }) }
      const stats = computeContextStats(products, basis as VatBasis)
      const content = renderProductMarketing(stats, { vatBasis: basis as VatBasis, monthlyBudget: budget, date: new Date().toISOString().slice(0, 10) })
      if (opts.dryRun) {
        if (json) console.log(JSON.stringify({ _dry_run: true, path: target, stats, content }))
        else console.log(content)
        return
      }
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, content)
      emit(json, { path: target, written: true, stats }, () => {
        console.log(`Kész: ${target}`)
        console.log(stats.breakevenRoas === null ? (stats.avgMarginPct !== null && stats.avgMarginPct <= 0 ? 'Fedezeti ROAS: nem értelmezhető — az átlagos fedezet ≤ 0%' : 'Fedezeti ROAS: HIÁNYZIK (nincs fedezetadat)') : `Fedezeti ROAS: ${stats.breakevenRoas.toFixed(2)}× (${basis}) · cél-ROAS: ${stats.targetRoas!.toFixed(2)}×`)
        if (budget === undefined) console.log('Havi keret nincs megadva — add meg: --monthly-budget <n>')
      })
    }), 'haszno ads context --monthly-budget 150000 --dry-run')
}

/** Per-SKU Google Shopping spend for a window (HUF accounts only), SKU spelled as in the shop. */
export async function loadSpendRows(ctx: AdsCtx, client: HasznoClient, from: string, to: string, json: boolean): Promise<SpendRow[]> {
  const cur = await customerCurrency(ctx, json)
  if (cur !== 'HUF') failCli(`Hiba: a Google Ads fiók pénzneme ${cur || 'ismeretlen'}, a költség-szinkronhoz HUF szükséges.`, 1, { json, code: 'currency_mismatch' })
  const gaql = await gaqlRows(ctx,
    `SELECT segments.product_item_id, metrics.cost_micros, metrics.clicks, metrics.impressions FROM shopping_performance_view WHERE segments.date BETWEEN '${from}' AND '${to}'`, json)
  // Google reports Shopping item ids in lowercase: map them back to the shop's own SKU spelling.
  let skuSpelling = new Map<string, string>()
  try {
    const products = await client.products.list()
    skuSpelling = new Map(products.filter((p) => typeof p.sku === 'string').map((p) => [String(p.sku).toLowerCase(), String(p.sku)]))
  } catch (err: unknown) { failCli(err, 1, { json }) }
  return aggregateSpend(gaql, from, to).map((r) => ({ ...r, sku: skuSpelling.get(r.sku.toLowerCase()) ?? r.sku }))
}

function buildSyncSpend(client: HasznoClient): Command {
  return addExample(new Command('sync-spend')
    .description('Google Shopping költség termékenként → Haszno (írás a Haszno API-ba — szükséges --yes)')
    .option('--days <n>', 'napok száma (1–3650)', '30')
    .option('--yes', 'megerősítés nélkül fut le')
    .option('--dry-run', 'csak kiírja a Haszno-nak küldendő kérést, nem küld semmit')
    .action(async (opts: WriteOpts & { days?: string }, cmd: Command) => {
      const json = isJson(cmd)
      const { from, to } = lastDaysRange(opts.days, json)
      const ctx = resolveCtx(cmd.optsWithGlobals(), json)
      const rows = await loadSpendRows(ctx, client, from, to, json)
      if (rows.length === 0) {
        emit(json, { periodFrom: from, periodTo: to, rows: 0, inserted: 0, updated: 0, unknownSkus: [] }, () => console.log(`Nincs Shopping költségadat (${from} – ${to}).`))
        return
      }
      const batches = chunk(rows, SPEND_BATCH_SIZE)
      if (opts.dryRun) {
        for (const b of batches) printDryRun('POST', '/api/ads/spend', { rows: b }, json)
        return
      }
      await confirmWrite(json, opts, `${rows.length} termék Google-költségének (${from} – ${to}) mentése a Haszno-ba?`)
      let inserted = 0
      let updated = 0
      const unknown = new Set<string>()
      for (const b of batches) {
        let res
        try { res = await client.ads.pushSpend(b) } catch (err: unknown) { failCli(err, 1, { json }) }
        inserted += res.inserted ?? 0
        updated += res.updated ?? 0
        for (const u of res.unknownSkus ?? []) unknown.add(u)
        if (batches.length > 1) process.stderr.write(`Köteg kész: eddig új ${inserted}, frissített ${updated}\n`)
      }
      const unknownSkus = [...unknown]
      emit(json, { periodFrom: from, periodTo: to, rows: rows.length, inserted, updated, unknownSkus }, () => {
        console.log(`Költség szinkronizálva (${from} – ${to}): ${rows.length} termék — új: ${inserted}, frissítve: ${updated}.`)
        if (unknownSkus.length) console.log(`Ismeretlen SKU-k (${unknownSkus.length}): ${unknownSkus.slice(0, 20).join(', ')}${unknownSkus.length > 20 ? ', …' : ''}`)
      })
    }), 'haszno ads sync-spend --days 30 --dry-run')
}

function buildConversions(client: HasznoClient): Command {
  const conv = new Command('conversions').description('Offline konverziók: Haszno profit feltöltése a Google Ads-be')

  conv.addCommand(addExample(new Command('setup')
    .description('„Haszno profit” konverziós művelet létrehozása (UPLOAD_CLICKS) vagy a meglévő azonosítójának kiírása')
    .option('--name <name>', 'a konverziós művelet neve', 'Haszno profit')
    .option('--yes', 'megerősítés nélkül fut le')
    .option('--dry-run', 'csak kiírja a kérést, nem küld semmit')
    .action(async (opts: WriteOpts & { name?: string }, cmd: Command) => {
      const json = isJson(cmd)
      const name = (opts.name ?? 'Haszno profit').trim()
      if (!name || chars(name) > 100 || /['"\\\n\r]/.test(name)) failCli('Hiba: --name 1–100 karakter, idézőjel és fordított törtvonal nélkül.', 2, { json })
      const ctx = resolveCtx(cmd.optsWithGlobals(), json)
      const found = await gaqlRows(ctx,
        `SELECT conversion_action.id, conversion_action.name, conversion_action.status, conversion_action.type FROM conversion_action WHERE conversion_action.name = '${name}' AND conversion_action.status != 'REMOVED'`, json)
      const existing = found[0]?.conversionAction
      if (existing?.id !== undefined) {
        const type = (existing as { type?: string }).type
        if (type && type !== 'UPLOAD_CLICKS') {
          failCli(`Hiba: a „${name}” nevű konverziós művelet típusa ${type}, nem offline (UPLOAD_CLICKS). Adj meg más --name-et.`, 1, { json, code: 'conversion_action_type' })
        }
        const id = String(existing.id)
        emit(json, { id, name, created: false }, () => console.log(`Már létezik: „${name}” — konverziós művelet azonosító: ${id}`))
        return
      }
      const body = { operations: [{ create: {
        name, type: 'UPLOAD_CLICKS', category: 'PURCHASE', status: 'ENABLED',
        valueSettings: { defaultCurrencyCode: 'HUF', alwaysUseDefaultValue: false },
      } }] }
      const out = await doWrite({ ctx, json, opts, question: `Létrehozzam a „${name}” konverziós műveletet?`, apiPath: `/customers/${ctx.customerId}/conversionActions:mutate`, body })
      if (out === undefined) return
      const rn = (out as { results?: Array<{ resourceName?: string }> }).results?.[0]?.resourceName
      const id = rn?.split('/').pop() ?? null
      emit(json, { id, name, created: true, resourceName: rn ?? null }, () => console.log(`Konverziós művelet létrehozva: „${name}” — azonosító: ${id ?? '(ismeretlen)'}`))
    }), 'haszno ads conversions setup --name "Haszno profit" --dry-run'))

  conv.addCommand(addExample(new Command('upload')
    .description('Haszno-rendelések profitjának feltöltése offline konverzióként (írás a Google-be — szükséges --yes)')
    .requiredOption('--action <conversionActionId>', 'konverziós művelet azonosító (lásd: conversions setup)')
    .requiredOption('--since <YYYY-MM-DD>', 'ettől a naptól (max. 90 napos tartomány)')
    .option('--until <YYYY-MM-DD>', 'eddig a napig')
    .option('--validate-only', 'Google validateOnly: csak ellenőriztet, nem tölt fel')
    .option('--yes', 'megerősítés nélkül fut le')
    .option('--dry-run', 'csak kiírja a kéréseket, nem küld a Google-nek')
    .action(async (opts: WriteOpts & { action: string; since: string; until?: string; validateOnly?: boolean }, cmd: Command) => {
      const json = isJson(cmd)
      requireId(opts.action, 'a konverziós művelet azonosítója', json)
      validateWindow(opts, json)
      const ctx = resolveCtx(cmd.optsWithGlobals(), json)
      let res
      try { res = await client.ads.listConversions({ since: opts.since, until: opts.until }) } catch (err: unknown) { failCli(err, 1, { json }) }
      const { conversions, skipped: localSkipped } = buildClickConversions(ctx.customerId, opts.action, res.conversions ?? [])
      const skipped: Record<string, number> = Object.assign({ noProfit: 0, cancelled: 0 }, res.skipped ?? {}, localSkipped)
      const skippedTotal = Object.values(skipped).reduce((a, b) => a + b, 0)
      if (conversions.length === 0) {
        emit(json, { uploaded: 0, failed: 0, skipped, validateOnly: opts.validateOnly === true }, () => console.log(`Nincs feltölthető konverzió (kihagyva: ${skippedTotal}).`))
        return
      }
      let uploaded = 0
      let failed = 0
      let alreadyUploaded = 0
      let recorded = 0
      let aborted: string | null = null
      const messages: string[] = []
      const ledgerErrors: string[] = []
      let first = true
      for (const batch of chunk(conversions, CONVERSION_BATCH_SIZE)) {
        const body: Record<string, unknown> = { conversions: batch, partialFailure: true }
        if (opts.validateOnly) body['validateOnly'] = true
        let out: unknown
        try {
          out = await doWrite({
            ctx, json, opts, throws: true,
            question: `${conversions.length} offline konverzió feltöltése a Google Ads-be (művelet: ${opts.action})?`,
            apiPath: `/customers/${ctx.customerId}:uploadClickConversions`, body,
            skipConfirm: opts.validateOnly === true || !first,
          })
        } catch (e) {
          if (!(e instanceof AdsCallError)) throw e
          // Nothing sent yet: a plain structured error, not an "aborted" summary.
          if (first) failCli(e.message, 1, { json, code: e.code })
          aborted = e.message
          break
        }
        first = false
        if (out === undefined) continue
        const p = parsePartialFailure(out, batch.length)
        uploaded += p.uploaded
        failed += p.failed
        alreadyUploaded += p.alreadyUploaded
        messages.push(...p.messages)
        if (!opts.validateOnly) {
          // Ledger: what Google accepted plus what it already had, so the next run skips them and `adjust` can follow them.
          const cl = classifyPartialFailure(out, 'conversions', batch.length)
          if (cl.okIndex === null) ledgerErrors.push('a Google nem jelölte meg a hibás elemeket — a köteg nem került a Haszno nyilvántartásába')
          else if (cl.okIndex.length > 0) {
            // Accepted + "already exists": the export leaves ledger rows out, so a duplicate here is one Google got
            // before the ledger knew (pre-0.13 or a failed ledger write). Recording it lets `adjust` retract it later.
            const items = cl.okIndex.map((i) => ({ orderId: Number(batch[i]!['orderId']), valueHuf: Number(batch[i]!['conversionValue']) }))
            try { recorded += (await client.ads.recordUploaded(items)).recorded ?? items.length } catch (err: unknown) {
              ledgerErrors.push(`Haszno nyilvántartás: ${err instanceof Error ? err.message : String(err)}`)
            }
          }
        }
        // Progress on stderr: if a later batch fails, what was already sent stays visible.
        if (conversions.length > CONVERSION_BATCH_SIZE) process.stderr.write(`Köteg kész: eddig feltöltve ${uploaded}, korábban már fent ${alreadyUploaded}, hiba ${failed}\n`)
      }
      if (opts.dryRun) return
      const validateOnly = opts.validateOnly === true
      const errors = [...new Set(messages)].slice(0, 20)
      emit(json, { validateOnly, uploaded, alreadyUploaded, failed, skipped, recorded, errors, ...(ledgerErrors.length && { ledgerErrors }), ...(aborted !== null && { aborted: true, abortReason: aborted }) }, () => {
        const parts = Object.entries(skipped).filter(([, n]) => n > 0).map(([k, n]) => `${SKIP_LABEL[k] ?? k}: ${n}`)
        console.log(`${validateOnly ? 'Validálva (nem töltődött fel)' : 'Feltöltve'}: ${uploaded} · korábban már feltöltve: ${alreadyUploaded} · részleges hiba: ${failed} · kihagyva: ${skippedTotal}` +
          (parts.length ? ` (${parts.join(', ')})` : ''))
        for (const m of [...new Set(messages)].slice(0, 10)) console.log(`  hiba: ${m}`)
        for (const m of ledgerErrors) console.log(`  figyelem: ${m}`)
        if (aborted !== null) console.log(`MEGSZAKADT — a további kötegek nem mentek el: ${aborted}`)
      })
      if (failed > 0 || aborted !== null || ledgerErrors.length > 0) exitCli(1)
    }), 'haszno ads conversions upload --action 123456789 --since 2026-12-01 --dry-run'))

  conv.addCommand(addExample(new Command('adjust')
    .description('Feltöltött konverziók visszavonása / értékének módosítása (storno, visszaküldés, változott profit) — írás a Google-be, szükséges --yes')
    .requiredOption('--action <conversionActionId>', 'konverziós művelet azonosító (lásd: conversions setup)')
    .requiredOption('--since <YYYY-MM-DD>', 'ettől a naptól feltöltött konverziók (max. 90 napos tartomány)')
    .option('--until <YYYY-MM-DD>', 'eddig a napig')
    .option('--validate-only', 'Google validateOnly: csak ellenőriztet, nem módosít')
    .option('--yes', 'megerősítés nélkül fut le')
    .option('--dry-run', 'csak kiírja a kéréseket, nem küld a Google-nek')
    .action(async (opts: WriteOpts & { action: string; since: string; until?: string; validateOnly?: boolean }, cmd: Command) => {
      const json = isJson(cmd)
      requireId(opts.action, 'a konverziós művelet azonosítója', json)
      validateWindow(opts, json)
      const ctx = resolveCtx(cmd.optsWithGlobals(), json)
      let res
      try { res = await client.ads.listAdjustments({ since: opts.since, until: opts.until }) } catch (err: unknown) { failCli(err, 1, { json }) }
      const { adjustments, kept, skipped } = buildConversionAdjustments(ctx.customerId, opts.action, res.adjustments ?? [])
      const validateOnly = opts.validateOnly === true
      const retractions = kept.filter((a) => a.type === 'RETRACTION').length
      const restatements = kept.length - retractions
      if (adjustments.length === 0) {
        const skippedTotal = Object.values(skipped as Record<string, number>).reduce((a, n) => a + n, 0)
        emit(json, { adjusted: 0, alreadyAdjusted: 0, failed: 0, retractions: 0, restatements: 0, skipped, validateOnly }, () => console.log(skippedTotal
          ? `Nincs küldhető módosítás — de ${skippedTotal} kimaradt (${Object.entries(skipped as Record<string, number>).filter(([, n]) => n > 0).map(([k, n]) => `${k}: ${n}`).join(', ')}); ezek nem jutottak el a Google-höz.`
          : 'Nincs módosítandó konverzió.'))
        // Dropped returns/cancellations mean Google keeps a wrong value: not a clean success.
        if (skippedTotal > 0) exitCli(1)
        return
      }
      let adjusted = 0
      let alreadyAdjusted = 0
      let failed = 0
      let recorded = 0
      let aborted: string | null = null
      const messages: string[] = []
      const ledgerErrors: string[] = []
      let first = true
      let offset = 0
      for (const batch of chunk(adjustments, CONVERSION_BATCH_SIZE)) {
        const batchItems = kept.slice(offset, offset + batch.length)
        offset += batch.length
        const body: Record<string, unknown> = { conversionAdjustments: batch, partialFailure: true }
        if (validateOnly) body['validateOnly'] = true
        let out: unknown
        try {
          out = await doWrite({
            ctx, json, opts, throws: true,
            question: `${adjustments.length} konverzió módosítása a Google Ads-ben (${retractions} visszavonás, ${restatements} értékmódosítás; művelet: ${opts.action})?`,
            apiPath: `/customers/${ctx.customerId}:uploadConversionAdjustments`, body,
            skipConfirm: validateOnly || !first,
          })
        } catch (e) {
          if (!(e instanceof AdsCallError)) throw e
          // Nothing sent yet: a plain structured error, not an "aborted" summary.
          if (first) failCli(e.message, 1, { json, code: e.code })
          aborted = e.message
          break
        }
        first = false
        if (out === undefined) continue
        const cl = classifyPartialFailure(out, 'conversionAdjustments', batch.length)
        adjusted += cl.added
        alreadyAdjusted += cl.existing
        failed += cl.failed
        messages.push(...cl.messages)
        if (!validateOnly) {
          if (cl.okIndex === null) ledgerErrors.push('a Google nem jelölte meg a hibás elemeket — a köteg nem került a Haszno nyilvántartásába')
          else if (cl.okIndex.length > 0) {
            const items: AdAdjustedItem[] = cl.okIndex.map((i) => {
              const a = batchItems[i]!
              return a.type === 'RESTATEMENT' ? { orderId: a.orderId, type: a.type, valueHuf: a.valueHuf } : { orderId: a.orderId, type: a.type }
            })
            try { recorded += (await client.ads.recordAdjusted(items)).recorded ?? items.length } catch (err: unknown) {
              ledgerErrors.push(`Haszno nyilvántartás: ${err instanceof Error ? err.message : String(err)}`)
            }
          }
        }
        if (adjustments.length > CONVERSION_BATCH_SIZE) process.stderr.write(`Köteg kész: eddig módosítva ${adjusted}, korábban már ${alreadyAdjusted}, hiba ${failed}\n`)
      }
      if (opts.dryRun) return
      const errors = [...new Set(messages)].slice(0, 20)
      emit(json, { validateOnly, adjusted, alreadyAdjusted, failed, retractions, restatements, skipped, recorded, errors, ...(ledgerErrors.length && { ledgerErrors }), ...(aborted !== null && { aborted: true, abortReason: aborted }) }, () => {
        console.log(`${validateOnly ? 'Validálva (nem módosult)' : 'Módosítva'}: ${adjusted} (visszavonás ${retractions}, értékmódosítás ${restatements}) · korábban már: ${alreadyAdjusted} · részleges hiba: ${failed}`)
        const skippedParts = Object.entries(skipped as Record<string, number>).filter(([, n]) => n > 0).map(([k, n]) => `${k}: ${n}`)
        if (skippedParts.length) console.log(`  kimaradt (nem jutott el a Google-höz): ${skippedParts.join(', ')}`)
        for (const m of errors.slice(0, 10)) console.log(`  hiba: ${m}`)
        for (const m of ledgerErrors) console.log(`  figyelem: ${m}`)
        if (aborted !== null) console.log(`MEGSZAKADT — a további kötegek nem mentek el: ${aborted}`)
      })
      if (failed > 0 || aborted !== null || ledgerErrors.length > 0 || Object.values(skipped as Record<string, number>).some((n) => n > 0)) exitCli(1)
    }), 'haszno ads conversions adjust --action 123456789 --since 2026-12-01 --dry-run'))
  return conv
}

// ---------------------------------------------------------------------------
// Register
// ---------------------------------------------------------------------------

export function registerAdsCommands(program: Command, client: HasznoClient, version = '0.0.0'): void {
  const ads = new Command('ads')
    .description('Google Ads kampányok beállítása és kezelése a helyi gépről (a Google adatok nem hagyják el a gépet)')
    .option('--customer <id>', 'Google Ads ügyfélazonosító (felülírja a konfigot és a GOOGLE_ADS_CUSTOMER_ID-t)')
  addExample(ads, 'haszno ads setup --customer 123-456-7890 && haszno ads report --json')
  ads.addHelpText('after', '\nHaszno-adatok és offline konverziók:\n  haszno ads context --monthly-budget 150000      (.agents/product-marketing.md)\n  haszno ads sync-spend --days 30 --yes           (Shopping költség → Haszno)\n  haszno ads conversions upload --action <id> --since 2026-12-01 --yes\n  haszno ads conversions adjust --action <id> --since 2026-12-01 --yes   (storno / változott profit)\n')

  ads.addCommand(buildSetup())
  ads.addCommand(buildStatus())
  ads.addCommand(buildSkills())
  ads.addCommand(buildAccount())
  ads.addCommand(buildQuery())
  ads.addCommand(buildCampaigns(client))
  ads.addCommand(buildBudgets())
  ads.addCommand(buildKeywords())
  ads.addCommand(buildReport())
  ads.addCommand(buildContext(client))
  ads.addCommand(buildSyncSpend(client))
  ads.addCommand(buildConversions(client))
  ads.addCommand(buildMcp(client, version))

  program.addCommand(ads)
}

function buildMcp(client: HasznoClient, version: string): Command {
  return new Command('mcp')
    .description('Helyi Google Ads MCP szerver (stdio) Claude-hoz — olvasó és (execute=true esetén) író eszközök')
    .addHelpText('after', '\nPélda:\n  claude mcp add haszno-ads -- haszno ads mcp\n\nAz írási eszközök alapból csak tervet adnak (dry-run); a költségkeret-védelem felülírása csak a CLI-ben lehetséges (--force-budget).\n')
    .action(async (_o: unknown, cmd: Command) => {
      // The MCP SDK is slow to load, so only this command loads it.
      const { runAdsMcp } = await import('./ads-mcp.js')
      await runAdsMcp(client, version, (cmd.optsWithGlobals() as { customer?: string }).customer)
    })
}
