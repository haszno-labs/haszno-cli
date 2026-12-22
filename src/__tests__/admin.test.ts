/**
 * Unit tests for src/commands/admin.ts and src/client/admin-config.ts
 *
 * Covers:
 *   - Admin key resolution order (flag > env > config file)
 *   - Missing key → error message + exit code 2
 *   - Token masking (never prints full token)
 *   - --yes guard on write operations
 *   - Each read endpoint: correct path/method
 *   - Each write endpoint: correct path/method + --yes guard
 *   - 401/403 surfacing with admin-token hint
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  resolveAdminConnection,
  saveAdminToken,
  removeAdminToken,
  maskAdminToken,
  isAdminToken,
  ADMIN_API_BASE,
  type AdminConnection,
} from '../client/admin-config.js'
import {
  adminFetch,
  requireAdminConn,
  cmdAdminLogin,
  cmdAdminLogout,
  cmdAdminWhoami,
  cmdAdminTokens,
  cmdAdminTokenRevoke,
  cmdAdminSummary,
  cmdAdminVisits,
  cmdAdminInsights,
  cmdAdminErrors,
  cmdAdminActivity,
  cmdAdminTeam,
  cmdAdminConversations,
  cmdAdminConversation,
  cmdAdminGet,
  cmdAdminJobs,
  cmdAdminJobRun,
  cmdAdminDeployStatus,
  cmdAdminDeploy,
  cmdAdminRequest,
} from '../commands/admin.js'

// ── Fixtures ──────────────────────────────────────────────────────────────────

const SAMPLE_TOKEN = 'haszno_adm_abcdefgh1234'
const SAMPLE_BASE = 'https://haszno.com'

function mkConn(token = SAMPLE_TOKEN, base = SAMPLE_BASE): AdminConnection {
  return { baseUrl: base, adminToken: token }
}

/** Build a mock fetch that returns `body` with `status`. */
function mkFetch(body: unknown, status = 200): typeof fetch {
  return vi.fn().mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    text: () => Promise.resolve(JSON.stringify(body)),
  }) as unknown as typeof fetch
}

/** Capture stdout writes during `fn()`. */
async function captureStdout(fn: () => Promise<void>): Promise<string> {
  const chunks: string[] = []
  const orig = process.stdout.write.bind(process.stdout)
  process.stdout.write = (chunk: unknown) => { chunks.push(String(chunk)); return true }
  try { await fn() } finally { process.stdout.write = orig }
  return chunks.join('')
}

/** Capture stderr writes during `fn()`. */
async function captureStderr(fn: () => Promise<void>): Promise<string> {
  const chunks: string[] = []
  const orig = process.stderr.write.bind(process.stderr)
  process.stderr.write = (chunk: unknown) => { chunks.push(String(chunk)); return true }
  try { await fn() } finally { process.stderr.write = orig }
  return chunks.join('')
}

/** Expect fn() to call process.exit (possibly with a specific code).
 *  Handles both synchronous throws (from requireAdminConn) and async rejects. */
async function expectExit(fn: () => Promise<void>, code?: number): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const exit = vi.spyOn(process, 'exit').mockImplementation((_c?: any) => { throw new Error('process.exit') })
  const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
  let threw = false
  try {
    await fn()
  } catch {
    threw = true
  }
  // Capture call data BEFORE restoring the spy
  const exitCalls = exit.mock.calls.slice()
  exit.mockRestore()
  stderr.mockRestore()
  expect(threw, 'expected fn() to throw/exit but it returned normally').toBe(true)
  expect(exitCalls.length, 'expected process.exit to be called').toBeGreaterThan(0)
  if (code !== undefined) expect(exitCalls[0]?.[0]).toBe(code)
}

it('validates admin login at the configured API host', async () => {
  const fetchMock = mkFetch({ error: 'invalid token' }, 401)
  await expectExit(() => cmdAdminLogin(SAMPLE_TOKEN, {
    _env: {}, _readConfig: () => ({ apiUrl: 'https://staging.example.test/' }), _fetch: fetchMock,
  }, true), 2)
  expect(fetchMock).toHaveBeenCalledWith(
    'https://staging.example.test/api/support/admin/whoami',
    expect.objectContaining({ method: 'GET' }),
  )
})

// ── resolveAdminConnection ────────────────────────────────────────────────────

it('preserves other fields when saving or removing an admin key and refuses to replace malformed config', () => {
  const dir = mkdtempSync(join(tmpdir(), 'haszno-admin-config-'))
  const path = join(dir, 'config.json')
  try {
    const shopConfig = { apiKey: 'fixture-shop-key', apiUrl: 'https://staging.example.test' }
    writeFileSync(path, JSON.stringify(shopConfig))
    saveAdminToken(SAMPLE_TOKEN, path)
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ ...shopConfig, adminToken: SAMPLE_TOKEN })
    if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600)
    expect(removeAdminToken(path)).toBe(true)
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(shopConfig)

    const malformed = '{"apiKey":"fixture-shop-key",'
    writeFileSync(path, malformed)
    expect(() => saveAdminToken(SAMPLE_TOKEN, path)).toThrow('a fájl nem módosult')
    expect(() => removeAdminToken(path)).toThrow('a fájl nem módosult')
    expect(readFileSync(path, 'utf8')).toBe(malformed)
  } finally {
    rmSync(dir, { recursive: true })
  }
})

describe('resolveAdminConnection', () => {
  it('returns null when no token available', () => {
    const result = resolveAdminConnection({ env: {}, readConfig: () => ({}) })
    expect(result).toBeNull()
  })

  it('flag takes precedence over env and config', () => {
    const result = resolveAdminConnection({
      adminToken: 'haszno_adm_flag',
      env: { HASZNO_ADMIN_TOKEN: 'haszno_adm_env' },
      readConfig: () => ({ adminToken: 'haszno_adm_config' }),
    })
    expect(result?.adminToken).toBe('haszno_adm_flag')
  })

  it('env takes precedence over config', () => {
    const result = resolveAdminConnection({
      env: { HASZNO_ADMIN_TOKEN: 'haszno_adm_env' },
      readConfig: () => ({ adminToken: 'haszno_adm_config' }),
    })
    expect(result?.adminToken).toBe('haszno_adm_env')
  })

  it('reads token from config file when no flag/env', () => {
    const result = resolveAdminConnection({
      env: {},
      readConfig: () => ({ adminToken: 'haszno_adm_config' }),
    })
    expect(result?.adminToken).toBe('haszno_adm_config')
  })

  it('uses HASZNO_API_URL from env for baseUrl', () => {
    const result = resolveAdminConnection({
      env: { HASZNO_ADMIN_TOKEN: 'haszno_adm_x', HASZNO_API_URL: 'https://staging.haszno.com' },
      readConfig: () => ({}),
    })
    expect(result?.baseUrl).toBe('https://staging.haszno.com')
  })

  it('defaults to https://haszno.com', () => {
    const result = resolveAdminConnection({
      adminToken: 'haszno_adm_x',
      env: {},
      readConfig: () => ({}),
    })
    expect(result?.baseUrl).toBe('https://haszno.com')
  })

  it('strips trailing slashes from baseUrl', () => {
    const result = resolveAdminConnection({
      adminToken: 'haszno_adm_x',
      env: { HASZNO_API_URL: 'https://haszno.com/' },
      readConfig: () => ({}),
    })
    expect(result?.baseUrl).toBe('https://haszno.com')
  })
})

// ── maskAdminToken ────────────────────────────────────────────────────────────

describe('maskAdminToken', () => {
  it('masks the full token body, keeps last 4 chars', () => {
    const masked = maskAdminToken('haszno_adm_verylongtoken1234')
    expect(masked).toContain('1234')
    expect(masked).not.toContain('verylongtoken')
    expect(masked).toMatch(/^haszno_adm_…/)
  })

  it('never reveals the full token', () => {
    const token = 'haszno_adm_supersecrettoken9999'
    const masked = maskAdminToken(token)
    expect(masked).not.toBe(token)
    expect(masked.length).toBeLessThan(token.length)
  })
})

// ── isAdminToken ──────────────────────────────────────────────────────────────

describe('isAdminToken', () => {
  it('returns true for haszno_adm_ prefix', () => {
    expect(isAdminToken('haszno_adm_abc')).toBe(true)
  })
  it('returns false for normal shop token', () => {
    expect(isAdminToken('haszno_live_abc')).toBe(false)
  })
  it('returns false for undefined', () => {
    expect(isAdminToken(undefined)).toBe(false)
  })
})

// ── requireAdminConn ──────────────────────────────────────────────────────────

describe('requireAdminConn', () => {
  it('exits with code 2 when no admin token', async () => {
    await expectExit(() => {
      const _ = requireAdminConn({ _env: {}, _readConfig: () => ({}) }, false)
      return Promise.resolve()
    }, 2)
  })

  it('returns connection when token present', () => {
    const conn = requireAdminConn({ adminToken: SAMPLE_TOKEN, _env: {}, _readConfig: () => ({}) })
    expect(conn.adminToken).toBe(SAMPLE_TOKEN)
  })
})

// ── adminFetch ────────────────────────────────────────────────────────────────

describe('adminFetch', () => {
  it('sends Authorization: Bearer header', async () => {
    const fetchMock = mkFetch({ ok: true })
    await adminFetch('GET', '/whoami', undefined, mkConn(), { _fetch: fetchMock })
    const call = (fetchMock as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit]
    const headers = call[1].headers as Record<string, string>
    expect(headers['Authorization']).toBe(`Bearer ${SAMPLE_TOKEN}`)
  })

  it('builds correct URL from baseUrl + ADMIN_API_BASE + path', async () => {
    const fetchMock = mkFetch({ ok: true })
    await adminFetch('GET', '/whoami', undefined, mkConn(), { _fetch: fetchMock })
    const call = (fetchMock as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit]
    expect(call[0]).toBe(`${SAMPLE_BASE}${ADMIN_API_BASE}/whoami`)
  })

  it('allows absolute /api/... paths', async () => {
    const fetchMock = mkFetch({ ok: true })
    await adminFetch('GET', '/api/admin/something', undefined, mkConn(), { _fetch: fetchMock })
    const call = (fetchMock as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit]
    expect(call[0]).toBe(`${SAMPLE_BASE}/api/admin/something`)
  })
})

// ── cmdAdminWhoami ────────────────────────────────────────────────────────────

describe('cmdAdminWhoami', () => {
  it('calls GET /whoami', async () => {
    const fetchMock = mkFetch({ email: 'admin@haszno.com', name: 'Admin', scope: 'full' })
    await captureStdout(() =>
      cmdAdminWhoami({ adminToken: SAMPLE_TOKEN, _env: {}, _readConfig: () => ({}), _fetch: fetchMock }, false),
    )
    const call = (fetchMock as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit]
    expect(call[0]).toContain('/whoami')
    expect(call[1].method).toBe('GET')
  })

  it('exits code 2 without admin token', async () => {
    await expectExit(() => cmdAdminWhoami({ _env: {}, _readConfig: () => ({}) }, false), 2)
  })
})

// ── cmdAdminTokens ────────────────────────────────────────────────────────────

describe('cmdAdminTokens', () => {
  it('calls GET /tokens', async () => {
    const fetchMock = mkFetch({ tokens: [] })
    await captureStdout(() =>
      cmdAdminTokens({ adminToken: SAMPLE_TOKEN, _env: {}, _readConfig: () => ({}), _fetch: fetchMock }, false),
    )
    const call = (fetchMock as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit]
    expect(call[0]).toContain('/tokens')
    expect(call[1].method).toBe('GET')
  })
})

// ── cmdAdminTokenRevoke ───────────────────────────────────────────────────────

describe('cmdAdminTokenRevoke', () => {
  it('calls DELETE /tokens/:id with --yes', async () => {
    const fetchMock = mkFetch({}, 204)
    await captureStdout(() =>
      cmdAdminTokenRevoke(
        'tok_abc123',
        { adminToken: SAMPLE_TOKEN, _env: {}, _readConfig: () => ({}), _fetch: fetchMock },
        false,
        true, // --yes
      ),
    )
    const call = (fetchMock as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit]
    expect(call[0]).toContain('/tokens/tok_abc123')
    expect(call[1].method).toBe('DELETE')
  })

  it('exits without --yes and non-TTY', async () => {
    const fetchMock = mkFetch({})
    await expectExit(() =>
      cmdAdminTokenRevoke(
        'tok_abc123',
        { adminToken: SAMPLE_TOKEN, _env: {}, _readConfig: () => ({}), _fetch: fetchMock },
        false,
        false, // no --yes
        () => false, // non-TTY
      ),
    )
  })

  it('exits code 2 without admin token', async () => {
    await expectExit(
      () => cmdAdminTokenRevoke('tok_abc', { _env: {}, _readConfig: () => ({}) }, false, true),
      2,
    )
  })
})

// ── cmdAdminSummary ───────────────────────────────────────────────────────────

describe('cmdAdminSummary', () => {
  it('calls GET /visits/summary', async () => {
    const fetchMock = mkFetch({ total: 100 })
    await captureStdout(() =>
      cmdAdminSummary({ adminToken: SAMPLE_TOKEN, _env: {}, _readConfig: () => ({}), _fetch: fetchMock }, false),
    )
    const call = (fetchMock as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit]
    expect(call[0]).toContain('/visits/summary')
  })

  it('appends ?days= when provided', async () => {
    const fetchMock = mkFetch({ total: 50 })
    await captureStdout(() =>
      cmdAdminSummary({ adminToken: SAMPLE_TOKEN, _env: {}, _readConfig: () => ({}), days: 7, _fetch: fetchMock }, false),
    )
    const call = (fetchMock as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit]
    expect(call[0]).toContain('days=7')
  })
})

// ── cmdAdminVisits ────────────────────────────────────────────────────────────

describe('cmdAdminVisits', () => {
  it('calls GET /visits', async () => {
    const fetchMock = mkFetch({ visits: [], nextBefore: undefined })
    await captureStdout(() =>
      cmdAdminVisits({ adminToken: SAMPLE_TOKEN, _env: {}, _readConfig: () => ({}), _fetch: fetchMock }, false),
    )
    const call = (fetchMock as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit]
    expect(call[0]).toContain('/visits')
    expect(call[0]).not.toContain('/visits/summary')
  })

  it('passes query params', async () => {
    const fetchMock = mkFetch({ visits: [] })
    await captureStdout(() =>
      cmdAdminVisits(
        { adminToken: SAMPLE_TOKEN, _env: {}, _readConfig: () => ({}), days: 3, who: 'human', limit: 10, _fetch: fetchMock },
        false,
      ),
    )
    const call = (fetchMock as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit]
    expect(call[0]).toContain('days=3')
    expect(call[0]).toContain('who=human')
    expect(call[0]).toContain('limit=10')
  })
})

// ── cmdAdminInsights ──────────────────────────────────────────────────────────

describe('cmdAdminInsights', () => {
  it('calls GET /insights', async () => {
    const fetchMock = mkFetch({ pages: [] })
    await captureStdout(() =>
      cmdAdminInsights({ adminToken: SAMPLE_TOKEN, _env: {}, _readConfig: () => ({}), _fetch: fetchMock }, false),
    )
    const call = (fetchMock as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit]
    expect(call[0]).toContain('/insights')
  })
})

// ── cmdAdminErrors ────────────────────────────────────────────────────────────

describe('cmdAdminErrors', () => {
  it('calls GET /errors', async () => {
    const fetchMock = mkFetch({ errors: [] })
    await captureStdout(() =>
      cmdAdminErrors({ adminToken: SAMPLE_TOKEN, _env: {}, _readConfig: () => ({}), _fetch: fetchMock }, false),
    )
    const call = (fetchMock as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit]
    expect(call[0]).toContain('/errors')
  })
})

// ── cmdAdminActivity ──────────────────────────────────────────────────────────

describe('cmdAdminActivity', () => {
  it('calls GET /activity', async () => {
    const fetchMock = mkFetch({ events: [] })
    await captureStdout(() =>
      cmdAdminActivity({ adminToken: SAMPLE_TOKEN, _env: {}, _readConfig: () => ({}), _fetch: fetchMock }, false),
    )
    const call = (fetchMock as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit]
    expect(call[0]).toContain('/activity')
  })
})

// ── cmdAdminTeam ──────────────────────────────────────────────────────────────

describe('cmdAdminTeam', () => {
  it('calls GET /team', async () => {
    const fetchMock = mkFetch({ members: [] })
    await captureStdout(() =>
      cmdAdminTeam({ adminToken: SAMPLE_TOKEN, _env: {}, _readConfig: () => ({}), _fetch: fetchMock }, false),
    )
    const call = (fetchMock as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit]
    expect(call[0]).toContain('/team')
  })
})

// ── cmdAdminConversations ─────────────────────────────────────────────────────

describe('cmdAdminConversations', () => {
  it('calls GET /conversations', async () => {
    const fetchMock = mkFetch({ conversations: [] })
    await captureStdout(() =>
      cmdAdminConversations({ adminToken: SAMPLE_TOKEN, _env: {}, _readConfig: () => ({}), _fetch: fetchMock }, false),
    )
    const call = (fetchMock as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit]
    expect(call[0]).toContain('/conversations')
  })

  it('appends status query param', async () => {
    const fetchMock = mkFetch({ conversations: [] })
    await captureStdout(() =>
      cmdAdminConversations(
        { adminToken: SAMPLE_TOKEN, _env: {}, _readConfig: () => ({}), status: 'open', _fetch: fetchMock },
        false,
      ),
    )
    const call = (fetchMock as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit]
    expect(call[0]).toContain('status=open')
  })
})

// ── cmdAdminConversation ──────────────────────────────────────────────────────

describe('cmdAdminConversation', () => {
  it('calls GET /conversations/:id', async () => {
    const fetchMock = mkFetch({ id: 'conv_1', messages: [] })
    await captureStdout(() =>
      cmdAdminConversation(
        'conv_1',
        { adminToken: SAMPLE_TOKEN, _env: {}, _readConfig: () => ({}), _fetch: fetchMock },
        false,
      ),
    )
    const call = (fetchMock as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit]
    expect(call[0]).toContain('/conversations/conv_1')
  })
})

// ── cmdAdminGet ───────────────────────────────────────────────────────────────

describe('cmdAdminGet', () => {
  it('calls GET on relative path under ADMIN_API_BASE', async () => {
    const fetchMock = mkFetch({ data: 'ok' })
    await captureStdout(() =>
      cmdAdminGet(
        '/visits/audience?days=7',
        { adminToken: SAMPLE_TOKEN, _env: {}, _readConfig: () => ({}), _fetch: fetchMock },
        false,
      ),
    )
    const call = (fetchMock as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit]
    expect(call[0]).toContain(ADMIN_API_BASE + '/visits/audience')
  })

  it('allows absolute /api/... paths', async () => {
    const fetchMock = mkFetch({ data: 'ok' })
    await captureStdout(() =>
      cmdAdminGet(
        '/api/support/admin/team',
        { adminToken: SAMPLE_TOKEN, _env: {}, _readConfig: () => ({}), _fetch: fetchMock },
        false,
      ),
    )
    const call = (fetchMock as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit]
    expect(call[0]).toContain('/api/support/admin/team')
    expect(call[0]).not.toContain(ADMIN_API_BASE + ADMIN_API_BASE)
  })
})

// ── cmdAdminJobs ──────────────────────────────────────────────────────────────

describe('cmdAdminJobs', () => {
  it('calls GET /jobs', async () => {
    const fetchMock = mkFetch({ jobs: [] })
    await captureStdout(() =>
      cmdAdminJobs({ adminToken: SAMPLE_TOKEN, _env: {}, _readConfig: () => ({}), _fetch: fetchMock }, false),
    )
    const call = (fetchMock as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit]
    expect(call[0]).toContain('/jobs')
    expect(call[1].method).toBe('GET')
  })
})

// ── cmdAdminJobRun ────────────────────────────────────────────────────────────

describe('cmdAdminJobRun', () => {
  it('calls POST /jobs/:slug/run with --yes', async () => {
    const fetchMock = mkFetch({ slug: 'my-job', ok: true, status: 'done' })
    await captureStdout(() =>
      cmdAdminJobRun(
        'my-job',
        { adminToken: SAMPLE_TOKEN, _env: {}, _readConfig: () => ({}), _fetch: fetchMock },
        false,
        true,
      ),
    )
    const call = (fetchMock as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit]
    expect(call[0]).toContain('/jobs/my-job/run')
    expect(call[1].method).toBe('POST')
  })

  it('exits without --yes on non-TTY', async () => {
    const fetchMock = mkFetch({})
    await expectExit(() =>
      cmdAdminJobRun(
        'my-job',
        { adminToken: SAMPLE_TOKEN, _env: {}, _readConfig: () => ({}), _fetch: fetchMock },
        false,
        false, // no --yes
        () => false, // non-TTY
      ),
    )
  })
})

// ── cmdAdminDeployStatus ──────────────────────────────────────────────────────

describe('cmdAdminDeployStatus', () => {
  it('calls GET /deploy/status', async () => {
    const fetchMock = mkFetch({ current: null, recent: [] })
    await captureStdout(() =>
      cmdAdminDeployStatus(
        { adminToken: SAMPLE_TOKEN, _env: {}, _readConfig: () => ({}), _fetch: fetchMock },
        false,
      ),
    )
    const call = (fetchMock as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit]
    expect(call[0]).toContain('/deploy/status')
    expect(call[1].method).toBe('GET')
  })
})

// ── cmdAdminDeploy ────────────────────────────────────────────────────────────

describe('cmdAdminDeploy', () => {
  it('accepts a queued release request returned as HTTP 202', async () => {
    const queued = { requestId: 'dep_1', status: 'pending' }
    const fetchMock = mkFetch(queued, 202)
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('unexpected CLI exit') })
    try {
      const output = await captureStdout(() =>
        cmdAdminDeploy(
          { adminToken: SAMPLE_TOKEN, _env: {}, _readConfig: () => ({}), ref: 'main', _fetch: fetchMock },
          true,
          true,
        ),
      )
      expect(JSON.parse(output)).toEqual(queued)
    } finally {
      exit.mockRestore()
    }
    const call = (fetchMock as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit]
    expect(call[0]).toContain('/deploy')
    expect(call[0]).not.toContain('/deploy/status')
    expect(call[1].method).toBe('POST')
    expect(JSON.parse(call[1].body as string)).toMatchObject({ ref: 'main' })
  })

  it('exits without --yes on non-TTY', async () => {
    const fetchMock = mkFetch({})
    await expectExit(() =>
      cmdAdminDeploy(
        { adminToken: SAMPLE_TOKEN, _env: {}, _readConfig: () => ({}), _fetch: fetchMock },
        false,
        false,
        () => false,
      ),
    )
  })
})

// ── cmdAdminRequest ───────────────────────────────────────────────────────────

describe('cmdAdminRequest', () => {
  it('calls GET without --yes requirement', async () => {
    const fetchMock = mkFetch({ data: 'ok' })
    await captureStdout(() =>
      cmdAdminRequest(
        'GET',
        '/api/support/admin/team',
        { adminToken: SAMPLE_TOKEN, _env: {}, _readConfig: () => ({}), _fetch: fetchMock },
        false,
        false, // no --yes: not required for GET
      ),
    )
    const call = (fetchMock as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit]
    expect(call[1].method).toBe('GET')
  })

  it('POST requires --yes on non-TTY', async () => {
    const fetchMock = mkFetch({})
    await expectExit(() =>
      cmdAdminRequest(
        'POST',
        '/api/support/admin/something',
        { adminToken: SAMPLE_TOKEN, _env: {}, _readConfig: () => ({}), _fetch: fetchMock },
        false,
        false, // no --yes
        () => false, // non-TTY
      ),
    )
  })

  it('POST proceeds with --yes', async () => {
    const fetchMock = mkFetch({ ok: true })
    await captureStdout(() =>
      cmdAdminRequest(
        'POST',
        '/api/support/admin/something',
        { adminToken: SAMPLE_TOKEN, _env: {}, _readConfig: () => ({}), data: '{"x":1}', _fetch: fetchMock },
        false,
        true, // --yes
      ),
    )
    const call = (fetchMock as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit]
    expect(call[1].method).toBe('POST')
    expect(JSON.parse(call[1].body as string)).toMatchObject({ x: 1 })
  })

  it('fails with invalid JSON in --data', async () => {
    const fetchMock = mkFetch({})
    await expectExit(() =>
      cmdAdminRequest(
        'POST',
        '/api/something',
        { adminToken: SAMPLE_TOKEN, _env: {}, _readConfig: () => ({}), data: 'NOT_JSON', _fetch: fetchMock },
        false,
        true,
      ),
    )
  })
})

// ── 401/403 surfaces with admin hint ─────────────────────────────────────────

describe('401/403 error surfacing', () => {
  it('exit code 2 on 401 from /whoami', async () => {
    const fetchMock = mkFetch({ error: 'token expired' }, 401)
    await expectExit(
      () => cmdAdminWhoami({ adminToken: SAMPLE_TOKEN, _env: {}, _readConfig: () => ({}), _fetch: fetchMock }, false),
      2,
    )
  })

  it('exit code 2 on 403 from /team', async () => {
    const fetchMock = mkFetch({ error: 'insufficient scope' }, 403)
    await expectExit(
      () => cmdAdminTeam({ adminToken: SAMPLE_TOKEN, _env: {}, _readConfig: () => ({}), _fetch: fetchMock }, false),
      2,
    )
  })

  it('error message mentions admin token check', async () => {
    const fetchMock = mkFetch({ error: 'unauthorized' }, 401)
    const exit = vi.spyOn(process, 'exit').mockImplementation((_c?: any) => { throw new Error('exit') })
    const stderrChunks: string[] = []
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => { stderrChunks.push(String(chunk)); return true })
    try {
      await expect(
        cmdAdminWhoami({ adminToken: SAMPLE_TOKEN, _env: {}, _readConfig: () => ({}), _fetch: fetchMock }, false),
      ).rejects.toThrow()
    } finally {
      exit.mockRestore()
      stderrSpy.mockRestore()
    }
    expect(stderrChunks.join('').toLowerCase()).toMatch(/admin tok/)
  })
})

// ── missing key message ───────────────────────────────────────────────────────

describe('missing admin key message', () => {
  it('error message mentions haszno admin login', async () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((_c?: any) => { throw new Error('exit') })
    const stderrChunks: string[] = []
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => { stderrChunks.push(String(chunk)); return true })
    try {
      await expect(
        cmdAdminWhoami({ _env: {}, _readConfig: () => ({}) }, false),
      ).rejects.toThrow()
    } finally {
      exit.mockRestore()
      stderrSpy.mockRestore()
    }
    expect(stderrChunks.join('')).toMatch(/haszno admin login|haszno_adm_/)
  })
})
