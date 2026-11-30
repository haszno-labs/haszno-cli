/**
 * CLI commands — `haszno admin …` (Haszno team administrator section).
 *
 * Uses a SEPARATE personal admin token (`haszno_adm_…`), never the normal user token.
 * Normal users without an admin token see the command group in help with a one-line note;
 * every command fails with a clear message (exit code 2) when no admin key is configured.
 *
 * Admin key resolution (highest first):
 *   1. --admin-token flag
 *   2. HASZNO_ADMIN_TOKEN environment variable
 *   3. adminToken in ~/.config/haszno/config.json (written by `haszno admin login`)
 *
 * Base path: /api/support/admin
 *
 * Subcommands:
 *   haszno admin login --token <haszno_adm_…>   validate + store admin token
 *   haszno admin logout                           remove admin token from config
 *   haszno admin whoami                           GET /whoami → identity + scope
 *   haszno admin tokens                           GET /tokens → list all tokens
 *   haszno admin token revoke <id>               DELETE /tokens/:id  (--yes required)
 *   haszno admin summary [--days N]              GET /visits/summary
 *   haszno admin visits [--days N] [--who …] [--min N] [--team] [--q …] [--limit N] [--before ISO] [--steps]
 *   haszno admin insights [--days N] [--section a.b]
 *   haszno admin errors [--days N] [--section a.b]
 *   haszno admin activity [--limit N]            GET /activity
 *   haszno admin team                             GET /team
 *   haszno admin conversations [--status …]      GET /conversations
 *   haszno admin conversation <id>               GET /conversations/:id
 *   haszno admin get <path>                       generic GET under /api/support/admin (or /api/…)
 *   haszno admin jobs                             GET /jobs
 *   haszno admin job run <slug>                  POST /jobs/:slug/run  (--yes required)
 *   haszno admin deploy status                   GET /deploy/status
 *   haszno admin deploy [--ref main]             POST /deploy  (--yes required)
 *   haszno admin deploy promote <id>             POST /deploy/promote  (--yes required)
 *   haszno admin deploy rollback <id>            POST /deploy/rollback  (--yes required)
 *   haszno admin request <METHOD> <path> [--data '<json>']
 *                                                 generic write (non-GET --yes required)
 */
import { Command } from 'commander'
import readline from 'node:readline'
import {
  resolveAdminConnection,
  saveAdminToken,
  removeAdminToken,
  maskAdminToken,
  ADMIN_API_BASE,
  type AdminConnection,
  type ResolveAdminOpts,
} from '../client/admin-config.js'
import { failCli } from '../client/cli-error.js'

// ── Types ─────────────────────────────────────────────────────────────────────

export interface AdminHttpOpts {
  _fetch?: typeof fetch
  _readConfig?: () => Record<string, unknown>
  _env?: NodeJS.ProcessEnv
}

interface AdminCallOpts extends AdminHttpOpts {
  adminToken?: string
  baseUrl?: string
}

// ── HTTP helpers ──────────────────────────────────────────────────────────────

function resolvePath(path: string): string {
  if (path.startsWith('/api/')) return path
  return ADMIN_API_BASE + (path.startsWith('/') ? path : '/' + path)
}

export async function adminFetch(
  method: string,
  path: string,
  body: unknown,
  conn: AdminConnection,
  opts: AdminHttpOpts = {},
): Promise<{ status: number; json: unknown; text: string }> {
  const fetchFn = opts._fetch ?? globalThis.fetch
  const url = conn.baseUrl + resolvePath(path)
  let res: Response
  try {
    res = await fetchFn(url, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: `Bearer ${conn.adminToken}`,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
  } catch (e) {
    throw new Error(`Nem sikerült elérni: ${conn.baseUrl} — ${e instanceof Error ? e.message : e}`)
  }
  const text = await res.text()
  let json: unknown = null
  try { if (text) json = JSON.parse(text) } catch { /* not JSON */ }
  return { status: res.status, json, text }
}

/** Require a resolved admin connection or fail with exit code 2. */
export function requireAdminConn(opts: AdminCallOpts, json = false): AdminConnection {
  // Bridge AdminCallOpts (_env/_readConfig) → ResolveAdminOpts (env/readConfig)
  const conn = resolveAdminConnection({
    adminToken: opts.adminToken,
    baseUrl: opts.baseUrl,
    env: opts._env,
    readConfig: opts._readConfig,
  })
  if (!conn) {
    const msg =
      'Haszno csapat admin-kulcs szükséges. Állítsd be: haszno admin login --token haszno_adm_…\n' +
      'Admin key required. Configure with: haszno admin login --token haszno_adm_…'
    failCli(msg, 2, { json, code: 'unauthenticated' })
  }
  return conn
}

/** Surface 401/403 properly and fail on non-OK responses. */
function assertOk(
  r: { status: number; json: unknown; text: string },
  method: string,
  path: string,
): void {
  if (r.status === 200 || r.status === 201 || r.status === 204) return
  const apiMsg = r.json && typeof r.json === 'object' && r.json !== null
    ? (r.json as Record<string, unknown>)['error'] ?? (r.json as Record<string, unknown>)['message']
    : undefined
  const detail = typeof apiMsg === 'string' ? apiMsg : r.text.slice(0, 300)
  const prefix = `${method} ${path} → ${r.status}`
  if (r.status === 401 || r.status === 403) {
    failCli(`${prefix}: ${detail}\nEllenőrizd az admin tokent: haszno admin whoami`, 2, { code: 'unauthenticated' })
  }
  failCli(`${prefix}: ${detail}`, 1)
}

// ── Output helpers ────────────────────────────────────────────────────────────

const cell = (v: unknown): string => {
  if (v == null) return '—'
  if (typeof v === 'object') return JSON.stringify(v)
  return String(v)
}

const clip = (s: string, n: number): string => (s.length > n ? s.slice(0, n - 1) + '…' : s)

function table(rows: Record<string, unknown>[], max: number): string {
  const shown = rows.slice(0, max)
  const cols = [...new Set(shown.flatMap((r) => Object.keys(r)))]
  const data = shown.map((r) => cols.map((c) => clip(cell(r[c]), 60)))
  const width = cols.map((c, i) => Math.max(c.length, ...data.map((d) => d[i]!.length)))
  const line = (cells: string[]) => cells.map((c, i) => c.padEnd(width[i]!)).join('  ').trimEnd()
  return [
    line(cols),
    line(width.map((w) => '-'.repeat(w))),
    ...data.map(line),
    ...(rows.length > max ? [`… +${rows.length - max} more rows`] : []),
  ].join('\n')
}

function render(value: unknown, depth = 0, title = '', rowLimit = 15): string {
  const pad = '  '.repeat(depth)
  const out: string[] = []
  if (Array.isArray(value)) {
    if (title) out.push(`${pad}${title} (${value.length})`)
    if (!value.length) out.push(`${pad}  (üres)`)
    else if (value.every((v) => v && typeof v === 'object' && !Array.isArray(v))) {
      out.push(
        table(value as Record<string, unknown>[], rowLimit)
          .split('\n')
          .map((l) => pad + '  ' + l)
          .join('\n'),
      )
    } else {
      out.push(`${pad}  ${value.slice(0, rowLimit * 2).map(cell).join(', ')}${value.length > rowLimit * 2 ? ` … +${value.length - rowLimit * 2}` : ''}`)
    }
  } else if (value && typeof value === 'object') {
    if (title) out.push(`${pad}${title}`)
    const d = title ? depth + 1 : depth
    const p = '  '.repeat(d)
    const rec = value as Record<string, unknown>
    const scalars = Object.entries(rec).filter(([, v]) => v === null || typeof v !== 'object')
    if (scalars.length) out.push(scalars.map(([k, v]) => `${p}${k}: ${cell(v)}`).join('\n'))
    for (const [k, v] of Object.entries(rec)) {
      if (v !== null && typeof v === 'object') out.push(render(v, d, k, rowLimit))
    }
  } else {
    out.push(`${pad}${title ? title + ': ' : ''}${cell(value)}`)
  }
  return out.join('\n')
}

function pickSection(value: unknown, path: string | undefined): unknown {
  if (!path) return value
  let v = value
  for (const key of path.split('.')) {
    if (v == null || typeof v !== 'object' || !(key in (v as Record<string, unknown>))) {
      const avail = v && typeof v === 'object' ? Object.keys(v as object).join(', ') : '(nem objektum)'
      failCli(`--section ${path}: nincs "${key}" kulcs; elérhető: ${avail}`, 1)
    }
    v = (v as Record<string, unknown>)[key]
  }
  return v
}

export function printResult(value: unknown, json: boolean, title = '', rowLimit = 15): void {
  if (json) {
    process.stdout.write(JSON.stringify(value, null, 2) + '\n')
  } else {
    process.stdout.write(render(value, 0, title, rowLimit) + '\n')
  }
}

function isJsonMode(cmd: Command): boolean {
  let p: Command | null = cmd
  while (p) {
    if ((p.opts<{ json?: boolean }>()).json) return true
    p = p.parent
  }
  return false
}

// ── Confirm helper ────────────────────────────────────────────────────────────

export async function askConfirm(question: string): Promise<boolean> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr })
  return new Promise<boolean>((resolve) => {
    rl.question(`${question} [y/N] `, (answer) => {
      rl.close()
      resolve(answer.trim().toLowerCase() === 'y')
    })
  })
}

export function isTTY(): boolean {
  return Boolean(process.stdin.isTTY)
}

/** Require --yes or interactive confirmation; throws/exits on refusal. */
async function requireYes(
  description: string,
  yes: boolean,
  json: boolean,
  _isTTY = isTTY,
  _ask = askConfirm,
): Promise<void> {
  if (yes) return
  if (!_isTTY()) {
    failCli(`Ez a művelet megerősítést igényel: ${description}\nHasználj --yes kapcsolót.`, 1, { json, code: 'confirmation_required' })
  }
  const ok = await _ask(`Megerősíted: ${description}?`)
  if (!ok) failCli('Megszakítva.', 1, { json, code: 'cancelled' })
}

// ── Exported command implementations (testable) ───────────────────────────────

export async function cmdAdminLogin(
  token: string,
  opts: AdminCallOpts,
  json: boolean,
): Promise<void> {
  const baseUrl = (opts.baseUrl ?? opts._env?.['HASZNO_API_URL'] ?? 'https://haszno.com').replace(/\/+$/, '')
  const conn: AdminConnection = { baseUrl, adminToken: token }
  const r = await adminFetch('GET', '/whoami', undefined, conn, opts)
  assertOk(r, 'GET', '/whoami')
  const data = r.json as Record<string, unknown>
  saveAdminToken(token)
  if (json) {
    printResult({ ok: true, ...data, token: maskAdminToken(token) }, true)
  } else {
    process.stdout.write(
      `Sikeres bejelentkezés: ${data['email'] ?? data['name'] ?? 'ismeretlen'}` +
      (data['scope'] ? ` (${data['scope']})` : '') +
      `\nToken elmentve: ${maskAdminToken(token)}\n`,
    )
  }
}

export async function cmdAdminLogout(
  _opts: AdminCallOpts,
  json: boolean,
): Promise<void> {
  const removed = removeAdminToken()
  if (json) {
    printResult({ ok: removed, message: removed ? 'Admin token törölve.' : 'Nem volt admin token.' }, true)
  } else {
    process.stdout.write(removed ? 'Admin token törölve.\n' : 'Nem volt bementett admin token.\n')
  }
}

export async function cmdAdminWhoami(opts: AdminCallOpts, json: boolean): Promise<void> {
  const conn = requireAdminConn(opts, json)
  const r = await adminFetch('GET', '/whoami', undefined, conn, opts)
  assertOk(r, 'GET', '/whoami')
  printResult(r.json, json, 'Admin azonosítás')
}

export async function cmdAdminTokens(opts: AdminCallOpts, json: boolean): Promise<void> {
  const conn = requireAdminConn(opts, json)
  const r = await adminFetch('GET', '/tokens', undefined, conn, opts)
  assertOk(r, 'GET', '/tokens')
  printResult(r.json, json, 'Admin tokenek')
}

export async function cmdAdminTokenRevoke(
  id: string,
  opts: AdminCallOpts,
  json: boolean,
  yes: boolean,
  _isTTY = isTTY,
  _ask = askConfirm,
): Promise<void> {
  const conn = requireAdminConn(opts, json)
  await requireYes(`token törlése: ${id}`, yes, json, _isTTY, _ask)
  const r = await adminFetch('DELETE', `/tokens/${encodeURIComponent(id)}`, undefined, conn, opts)
  assertOk(r, 'DELETE', `/tokens/${id}`)
  if (json) {
    printResult({ ok: true, id }, true)
  } else {
    process.stdout.write(`Token törölve: ${id}\n`)
  }
}

export async function cmdAdminSummary(
  opts: AdminCallOpts & { days?: number },
  json: boolean,
): Promise<void> {
  const conn = requireAdminConn(opts, json)
  const qs = opts.days != null ? `?days=${encodeURIComponent(opts.days)}` : ''
  const r = await adminFetch('GET', `/visits/summary${qs}`, undefined, conn, opts)
  assertOk(r, 'GET', '/visits/summary')
  printResult(r.json, json, 'Látogatások összesítő')
}

export async function cmdAdminVisits(
  opts: AdminCallOpts & {
    days?: number
    who?: string
    min?: number
    team?: boolean
    q?: string
    limit?: number
    before?: string
    steps?: boolean
  },
  json: boolean,
): Promise<void> {
  const conn = requireAdminConn(opts, json)
  const params = new URLSearchParams()
  if (opts.days != null) params.set('days', String(opts.days))
  if (opts.who) params.set('who', opts.who)
  if (opts.min != null) params.set('min', String(opts.min))
  if (opts.team) params.set('team', '1')
  if (opts.q) params.set('q', opts.q)
  if (opts.limit != null) params.set('limit', String(opts.limit))
  if (opts.before) params.set('before', opts.before)
  const qs = params.toString() ? `?${params}` : ''
  const r = await adminFetch('GET', `/visits${qs}`, undefined, conn, opts)
  assertOk(r, 'GET', '/visits')
  if (json) { printResult(r.json, true); return }
  const d = r.json as { visits: Record<string, unknown>[]; nextBefore?: string }
  const hm = (iso: string) =>
    new Date(iso).toLocaleString('hu-HU', {
      timeZone: 'Europe/Budapest', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    })
  const lines: string[] = [
    `${d.visits?.length ?? 0} látogatás${d.nextBefore ? ` (van korábbi is: --before ${d.nextBefore})` : ''}`,
  ]
  for (const v of d.visits ?? []) {
    const who = v['team']
      ? `csapat (${v['team']})`
      : v['user']
        ? `${(v['user'] as Record<string, unknown>)['name'] ?? (v['user'] as Record<string, unknown>)['email']}${(v['user'] as Record<string, unknown>)['shop'] ? ' @ ' + (v['user'] as Record<string, unknown>)['shop'] : ''}`
        : v['visitor']
          ? `látogató #${v['visitor']}`
          : 'ismeretlen'
    const place = [v['city'], v['country']].filter(Boolean).join(', ') || '—'
    const pct = v['humanPct'] == null ? 'n/a' : v['humanPct'] + '%'
    lines.push(
      `${hm(v['started'] as string)}–${hm(v['ended'] as string).slice(-5)}  ` +
      `${String(v['actor'] ? (v['actor'] as Record<string, unknown>)['kind'] : '?').padEnd(7)} ${String(pct).padStart(4)}  ` +
      `${String(v['pages']).padStart(3)} oldal ${String(v['clicks']).padStart(3)} katt ${String(v['errors']).padStart(2)} hiba  ` +
      `${clip(place, 26).padEnd(26)}  ${v['ip'] ?? '—'}  ${v['device'] ?? '—'}  ${who}${v['returning'] ? '  (visszatérő)' : ''}\n` +
      `    id=${v['id']}  ${v['actor'] ? (v['actor'] as Record<string, unknown>)['reason'] ?? '' : ''}`,
    )
    if (opts.steps && Array.isArray(v['steps'])) {
      for (const s of v['steps'] as Record<string, unknown>[]) {
        lines.push(
          `      ${hm(s['at'] as string).slice(-5)}  ${String(s['kind']).padEnd(6)} ${s['path']}` +
          `${s['name'] ? '  · ' + s['name'] : ''}${s['via'] ? '  [' + s['via'] + ']' : ''}` +
          `${s['detail'] ? '  — ' + clip(String(s['detail']), 100) : ''}`,
        )
      }
      if (v['moreSteps']) lines.push(`      … +${v['moreSteps']} további lépés`)
    }
  }
  process.stdout.write(lines.join('\n') + '\n')
}

export async function cmdAdminInsights(
  opts: AdminCallOpts & { days?: number; section?: string },
  json: boolean,
): Promise<void> {
  const conn = requireAdminConn(opts, json)
  const qs = opts.days != null ? `?days=${encodeURIComponent(opts.days)}` : ''
  const r = await adminFetch('GET', `/insights${qs}`, undefined, conn, opts)
  assertOk(r, 'GET', '/insights')
  printResult(pickSection(r.json, opts.section), json, opts.section ?? 'Statisztika')
}

export async function cmdAdminErrors(
  opts: AdminCallOpts & { days?: number; section?: string },
  json: boolean,
): Promise<void> {
  const conn = requireAdminConn(opts, json)
  const qs = opts.days != null ? `?days=${encodeURIComponent(opts.days)}` : ''
  const r = await adminFetch('GET', `/errors${qs}`, undefined, conn, opts)
  assertOk(r, 'GET', '/errors')
  printResult(pickSection(r.json, opts.section), json, opts.section ?? 'Hibák')
}

export async function cmdAdminActivity(
  opts: AdminCallOpts & { limit?: number },
  json: boolean,
): Promise<void> {
  const conn = requireAdminConn(opts, json)
  const qs = opts.limit != null ? `?limit=${encodeURIComponent(opts.limit)}` : ''
  const r = await adminFetch('GET', `/activity${qs}`, undefined, conn, opts)
  assertOk(r, 'GET', '/activity')
  printResult(r.json, json, 'Tevékenységnapló')
}

export async function cmdAdminTeam(opts: AdminCallOpts, json: boolean): Promise<void> {
  const conn = requireAdminConn(opts, json)
  const r = await adminFetch('GET', '/team', undefined, conn, opts)
  assertOk(r, 'GET', '/team')
  printResult(r.json, json, 'Admin-fiókok')
}

export async function cmdAdminConversations(
  opts: AdminCallOpts & { status?: string },
  json: boolean,
): Promise<void> {
  const conn = requireAdminConn(opts, json)
  const qs = opts.status ? `?status=${encodeURIComponent(opts.status)}` : ''
  const r = await adminFetch('GET', `/conversations${qs}`, undefined, conn, opts)
  assertOk(r, 'GET', '/conversations')
  printResult(r.json, json, 'Beszélgetések')
}

export async function cmdAdminConversation(
  id: string,
  opts: AdminCallOpts,
  json: boolean,
): Promise<void> {
  const conn = requireAdminConn(opts, json)
  const r = await adminFetch('GET', `/conversations/${encodeURIComponent(id)}`, undefined, conn, opts)
  assertOk(r, 'GET', `/conversations/${id}`)
  printResult(r.json, json, 'Beszélgetés')
}

export async function cmdAdminGet(
  path: string,
  opts: AdminCallOpts & { section?: string },
  json: boolean,
): Promise<void> {
  const conn = requireAdminConn(opts, json)
  const r = await adminFetch('GET', path, undefined, conn, opts)
  assertOk(r, 'GET', path)
  printResult(pickSection(r.json, opts.section), json, opts.section ?? path)
}

export async function cmdAdminJobs(opts: AdminCallOpts, json: boolean): Promise<void> {
  const conn = requireAdminConn(opts, json)
  const r = await adminFetch('GET', '/jobs', undefined, conn, opts)
  assertOk(r, 'GET', '/jobs')
  printResult(r.json, json, 'Feladatok')
}

export async function cmdAdminJobRun(
  slug: string,
  opts: AdminCallOpts,
  json: boolean,
  yes: boolean,
  _isTTY = isTTY,
  _ask = askConfirm,
): Promise<void> {
  const conn = requireAdminConn(opts, json)
  await requireYes(`feladat futtatása: ${slug}`, yes, json, _isTTY, _ask)
  const r = await adminFetch('POST', `/jobs/${encodeURIComponent(slug)}/run`, undefined, conn, opts)
  assertOk(r, 'POST', `/jobs/${slug}/run`)
  printResult(r.json, json, 'Feladat futtatva')
}

export async function cmdAdminDeployStatus(opts: AdminCallOpts, json: boolean): Promise<void> {
  const conn = requireAdminConn(opts, json)
  const r = await adminFetch('GET', '/deploy/status', undefined, conn, opts)
  assertOk(r, 'GET', '/deploy/status')
  printResult(r.json, json, 'Deploy állapot')
}

export async function cmdAdminDeploy(
  opts: AdminCallOpts & { ref?: string },
  json: boolean,
  yes: boolean,
  _isTTY = isTTY,
  _ask = askConfirm,
): Promise<void> {
  const conn = requireAdminConn(opts, json)
  const ref = opts.ref ?? 'main'
  await requireYes(`release kérése (ref: ${ref}) — a következő 5 percben a release-timer kiadja`, yes, json, _isTTY, _ask)
  const r = await adminFetch('POST', '/deploy', { ref }, conn, opts)
  assertOk(r, 'POST', '/deploy')
  printResult(r.json, json, 'Release-kérés rögzítve')
}

export async function cmdAdminDeployPromote(
  deploymentId: string,
  opts: AdminCallOpts,
  json: boolean,
  yes: boolean,
  _isTTY = isTTY,
  _ask = askConfirm,
): Promise<void> {
  const conn = requireAdminConn(opts, json)
  await requireYes(`deploy előléptetése: ${deploymentId}`, yes, json, _isTTY, _ask)
  const r = await adminFetch('POST', '/deploy/promote', { deploymentId }, conn, opts)
  assertOk(r, 'POST', '/deploy/promote')
  printResult(r.json, json, 'Deploy előléptetve')
}

export async function cmdAdminDeployRollback(
  deploymentId: string,
  opts: AdminCallOpts,
  json: boolean,
  yes: boolean,
  _isTTY = isTTY,
  _ask = askConfirm,
): Promise<void> {
  const conn = requireAdminConn(opts, json)
  await requireYes(`deploy visszaállítása: ${deploymentId}`, yes, json, _isTTY, _ask)
  const r = await adminFetch('POST', '/deploy/rollback', { deploymentId }, conn, opts)
  assertOk(r, 'POST', '/deploy/rollback')
  printResult(r.json, json, 'Deploy visszaállítva')
}

export async function cmdAdminRequest(
  method: string,
  path: string,
  opts: AdminCallOpts & { data?: string },
  json: boolean,
  yes: boolean,
  _isTTY = isTTY,
  _ask = askConfirm,
): Promise<void> {
  const conn = requireAdminConn(opts, json)
  const isWrite = method.toUpperCase() !== 'GET'
  if (isWrite) {
    await requireYes(`${method.toUpperCase()} ${path}`, yes, json, _isTTY, _ask)
  }
  let body: unknown
  if (opts.data) {
    try { body = JSON.parse(opts.data) } catch {
      failCli('Érvénytelen JSON-törzs (--data).', 2, { json, code: 'invalid_input' })
    }
  }
  const r = await adminFetch(method.toUpperCase(), path, body, conn, opts)
  assertOk(r, method.toUpperCase(), path)
  printResult(r.json, json)
}

// ── Commander registration ────────────────────────────────────────────────────

export function registerAdminCommands(
  program: Command,
  clientOpts: { baseUrl?: string; apiKey?: string },
): void {
  const admin = program
    .command('admin')
    .description(
      'Haszno csapat admin-parancsok (haszno_adm_… token szükséges)\n' +
      'Admin commands for the Haszno team — requires a Haszno team admin key.',
    )

  // ── auth ──────────────────────────────────────────────────────────────────

  admin
    .command('login')
    .description('Admin token validálása és mentése (haszno admin login --token haszno_adm_…)')
    .requiredOption('--token <token>', 'admin token (haszno_adm_…)')
    .option('--admin-token <token>', 'alias for --token')
    .action(async (opts: { token: string; adminToken?: string }, cmd: Command) => {
      const token = opts.token ?? opts.adminToken
      await cmdAdminLogin(token, { ...clientOpts }, isJsonMode(cmd))
    })

  admin
    .command('logout')
    .description('Admin token eltávolítása a konfigurációból')
    .action(async (_opts: Record<string, unknown>, cmd: Command) => {
      await cmdAdminLogout({ ...clientOpts }, isJsonMode(cmd))
    })

  // ── identity ──────────────────────────────────────────────────────────────

  admin
    .command('whoami')
    .description('Admin azonosítás: e-mail, név, hatókör, token lejárata')
    .option('--admin-token <token>', 'admin token (flag > env > config)')
    .action(async (opts: { adminToken?: string }, cmd: Command) => {
      await cmdAdminWhoami({ ...clientOpts, adminToken: opts.adminToken }, isJsonMode(cmd))
    })

  // ── tokens ────────────────────────────────────────────────────────────────

  admin
    .command('tokens')
    .description('Admin tokenek listázása')
    .option('--admin-token <token>', 'admin token')
    .action(async (opts: { adminToken?: string }, cmd: Command) => {
      await cmdAdminTokens({ ...clientOpts, adminToken: opts.adminToken }, isJsonMode(cmd))
    })

  const tokenCmd = admin
    .command('token')
    .description('Admin token műveletek')

  tokenCmd
    .command('revoke <id>')
    .description('Admin token visszavonása (--yes szükséges)')
    .option('--admin-token <token>', 'admin token')
    .option('--yes', 'megerősítés megkerülése')
    .action(async (id: string, opts: { adminToken?: string; yes?: boolean }, cmd: Command) => {
      await cmdAdminTokenRevoke(id, { ...clientOpts, adminToken: opts.adminToken }, isJsonMode(cmd), !!opts.yes)
    })

  // Note on creating tokens (console-only):
  tokenCmd
    .command('create')
    .description('Token létrehozás csak a konzolban lehetséges: sign in at admin.haszno.com or `pnpm admin token create` in the repo.')
    .action(() => {
      process.stdout.write(
        'Token létrehozás közvetlenül nem érhető el a CLI-ből.\n' +
        'Lehetőségek:\n' +
        '  1. Lépj be: https://admin.haszno.com → Tokenek → Új token\n' +
        '  2. Repóban: pnpm admin token create\n',
      )
    })

  // ── analytics / data ──────────────────────────────────────────────────────

  admin
    .command('summary')
    .description('Látogatások összesítő')
    .option('--days <N>', 'időszak (napokban)', (v) => parseInt(v, 10))
    .option('--admin-token <token>', 'admin token')
    .action(async (opts: { days?: number; adminToken?: string }, cmd: Command) => {
      await cmdAdminSummary({ ...clientOpts, adminToken: opts.adminToken, days: opts.days }, isJsonMode(cmd))
    })

  admin
    .command('visits')
    .description('Látogatások listája')
    .option('--days <N>', 'időszak (napokban)', (v) => parseInt(v, 10))
    .option('--who <csoport>', 'szűrés: user|visitor|agent|human|team|noteam|errors')
    .option('--min <N>', 'minimum emberszázalék', (v) => parseInt(v, 10))
    .option('--team', 'csak csapattagok')
    .option('--q <szöveg>', 'szöveges keresés')
    .option('--limit <N>', 'max sorok', (v) => parseInt(v, 10))
    .option('--before <ISO>', 'ennél régebbi találatok')
    .option('--steps', 'lépések megjelenítése')
    .option('--admin-token <token>', 'admin token')
    .action(async (opts: { days?: number; who?: string; min?: number; team?: boolean; q?: string; limit?: number; before?: string; steps?: boolean; adminToken?: string }, cmd: Command) => {
      await cmdAdminVisits({ ...clientOpts, adminToken: opts.adminToken, ...opts }, isJsonMode(cmd))
    })

  admin
    .command('insights')
    .description('Statisztika, oldalak, földrajz, utak, botok')
    .option('--days <N>', 'időszak (napokban)', (v) => parseInt(v, 10))
    .option('--section <a.b>', 'csak ez a szakasz')
    .option('--admin-token <token>', 'admin token')
    .action(async (opts: { days?: number; section?: string; adminToken?: string }, cmd: Command) => {
      await cmdAdminInsights({ ...clientOpts, adminToken: opts.adminToken, days: opts.days, section: opts.section }, isJsonMode(cmd))
    })

  admin
    .command('errors')
    .description('Rögzített hibák csoportosítva')
    .option('--days <N>', 'időszak (napokban)', (v) => parseInt(v, 10))
    .option('--section <a.b>', 'csak ez a szakasz')
    .option('--admin-token <token>', 'admin token')
    .action(async (opts: { days?: number; section?: string; adminToken?: string }, cmd: Command) => {
      await cmdAdminErrors({ ...clientOpts, adminToken: opts.adminToken, days: opts.days, section: opts.section }, isJsonMode(cmd))
    })

  admin
    .command('activity')
    .description('Tevékenységnapló (legutóbbi események)')
    .option('--limit <N>', 'max sorok', (v) => parseInt(v, 10))
    .option('--admin-token <token>', 'admin token')
    .action(async (opts: { limit?: number; adminToken?: string }, cmd: Command) => {
      await cmdAdminActivity({ ...clientOpts, adminToken: opts.adminToken, limit: opts.limit }, isJsonMode(cmd))
    })

  admin
    .command('team')
    .description('Admin-fiókok és státuszuk')
    .option('--admin-token <token>', 'admin token')
    .action(async (opts: { adminToken?: string }, cmd: Command) => {
      await cmdAdminTeam({ ...clientOpts, adminToken: opts.adminToken }, isJsonMode(cmd))
    })

  // ── conversations ─────────────────────────────────────────────────────────

  admin
    .command('conversations')
    .description('Támogatási levelező lista')
    .option('--status <állapot>', 'szűrés állapot alapján: open|closed|…')
    .option('--admin-token <token>', 'admin token')
    .action(async (opts: { status?: string; adminToken?: string }, cmd: Command) => {
      await cmdAdminConversations({ ...clientOpts, adminToken: opts.adminToken, status: opts.status }, isJsonMode(cmd))
    })

  admin
    .command('conversation <id>')
    .description('Egy beszélgetés és üzenetei')
    .option('--admin-token <token>', 'admin token')
    .action(async (id: string, opts: { adminToken?: string }, cmd: Command) => {
      await cmdAdminConversation(id, { ...clientOpts, adminToken: opts.adminToken }, isJsonMode(cmd))
    })

  // ── generic read ──────────────────────────────────────────────────────────

  admin
    .command('get <path>')
    .description('Generikus GET a /api/support/admin/* alatt (vagy /api/… teljes útvonal)')
    .option('--section <a.b>', 'csak ez a szakasz')
    .option('--admin-token <token>', 'admin token')
    .action(async (path: string, opts: { section?: string; adminToken?: string }, cmd: Command) => {
      await cmdAdminGet(path, { ...clientOpts, adminToken: opts.adminToken, section: opts.section }, isJsonMode(cmd))
    })

  // ── jobs ──────────────────────────────────────────────────────────────────

  admin
    .command('jobs')
    .description('Ütemezett feladatok listája')
    .option('--admin-token <token>', 'admin token')
    .action(async (opts: { adminToken?: string }, cmd: Command) => {
      await cmdAdminJobs({ ...clientOpts, adminToken: opts.adminToken }, isJsonMode(cmd))
    })

  const jobCmd = admin
    .command('job')
    .description('Feladatkezelés')

  jobCmd
    .command('run <slug>')
    .description('Ütemezett feladat futtatása (--yes szükséges)')
    .option('--yes', 'megerősítés megkerülése')
    .option('--admin-token <token>', 'admin token')
    .action(async (slug: string, opts: { yes?: boolean; adminToken?: string }, cmd: Command) => {
      await cmdAdminJobRun(slug, { ...clientOpts, adminToken: opts.adminToken }, isJsonMode(cmd), !!opts.yes)
    })

  // ── deploy ────────────────────────────────────────────────────────────────

  const deployCmd = admin
    .command('deploy')
    .description('Release kérése (a tulajdonos gépén futó release-timer adja ki; csak release-adminnak, --yes szükséges)')
    .option('--ref <branch>', 'csak main támogatott')
    .option('--yes', 'megerősítés megkerülése')
    .option('--admin-token <token>', 'admin token')
    .action(async (opts: { ref?: string; yes?: boolean; adminToken?: string }, cmd: Command) => {
      await cmdAdminDeploy({ ...clientOpts, adminToken: opts.adminToken, ref: opts.ref }, isJsonMode(cmd), !!opts.yes)
    })

  deployCmd
    .command('status')
    .description('Élő verzió, legutóbbi deployok és release-kérések')
    .option('--admin-token <token>', 'admin token')
    .action(async (opts: { adminToken?: string }, cmd: Command) => {
      await cmdAdminDeployStatus({ ...clientOpts, adminToken: opts.adminToken }, isJsonMode(cmd))
    })

  deployCmd
    .command('promote <deploymentId>')
    .description('Deploy előléptetése (--yes szükséges)')
    .option('--yes', 'megerősítés megkerülése')
    .option('--admin-token <token>', 'admin token')
    .action(async (id: string, opts: { yes?: boolean; adminToken?: string }, cmd: Command) => {
      await cmdAdminDeployPromote(id, { ...clientOpts, adminToken: opts.adminToken }, isJsonMode(cmd), !!opts.yes)
    })

  deployCmd
    .command('rollback <deploymentId>')
    .description('Deploy visszaállítása (--yes szükséges)')
    .option('--yes', 'megerősítés megkerülése')
    .option('--admin-token <token>', 'admin token')
    .action(async (id: string, opts: { yes?: boolean; adminToken?: string }, cmd: Command) => {
      await cmdAdminDeployRollback(id, { ...clientOpts, adminToken: opts.adminToken }, isJsonMode(cmd), !!opts.yes)
    })

  // ── generic write ─────────────────────────────────────────────────────────

  admin
    .command('request <METHOD> <path>')
    .description('Generikus admin API hívás (nem-GET esetén --yes szükséges)')
    .option('--data <json>', 'kérés törzse JSON-ként')
    .option('--yes', 'megerősítés megkerülése (write műveleteknél)')
    .option('--admin-token <token>', 'admin token')
    .action(async (method: string, path: string, opts: { data?: string; yes?: boolean; adminToken?: string }, cmd: Command) => {
      await cmdAdminRequest(method, path, { ...clientOpts, adminToken: opts.adminToken, data: opts.data }, isJsonMode(cmd), !!opts.yes)
    })
}
