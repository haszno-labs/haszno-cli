import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { Command } from 'commander'
import { createClient, type HasznoClient } from '../client/index.js'
import {
  registerAccountCommands,
  readConfigFile,
  writeConfigFile,
} from '../commands/account.js'

beforeEach(() => {
  for (const key of ['HASZNO_API_TOKEN', 'HASZNO_API_KEY', 'HASZNO_BASIC', 'ARFUTAR_API_KEY', 'ARFUTAR_BASIC']) {
    vi.stubEnv(key, undefined)
  }
})
afterEach(() => vi.unstubAllEnvs())

// ── Helpers ──────────────────────────────────────────────────────────────────

function makeClient(overrides: Partial<Record<string, unknown>> = {}): HasznoClient {
  const defaults = {
    health: {
      check: vi.fn().mockResolvedValue({ ok: true }),
    },
    settings: {
      get: vi.fn().mockResolvedValue({
        id: 1, undercutPct: 2, minMarginPct: 10, vatPct: 27, automationPaused: false,
      }),
      update: vi.fn().mockResolvedValue({
        id: 1, undercutPct: 3, minMarginPct: 10, vatPct: 27, automationPaused: false,
      }),
    },
    stats: {
      get: vi.fn().mockResolvedValue({
        products: 50, losing: 3, overMarket: 5, toFix: 8, orders: 2,
      }),
      getImpact: vi.fn().mockResolvedValue({
        days: 30, extraProfit: 15000, baseline: 50000,
        pctGain: 30, orders: 10, autoForwardedOrders: 7,
      }),
    },
    suppliers: {
      list: vi.fn().mockResolvedValue([
        {
          id: 1, name: 'Teszt Kft.', orderMode: 'email',
          email: 'test@example.com', network: false,
          category: null, country: null, description: null,
          shopUrl: null, createdAt: '2024-01-01',
        },
      ]),
    },
  }
  return { ...defaults, ...overrides } as unknown as HasznoClient
}

/** Build a fresh Commander program for each test; exitOverride prevents process.exit on help/version. */
function buildProgram(client: HasznoClient, configPath?: string) {
  const prog = new Command()
    .name('haszno')
    .version('0.1.0')
    .option('--json', 'JSON output')
    .exitOverride()
  registerAccountCommands(prog, client, { configPath, httpOpts: { readConfig: () => ({}) } })
  return prog
}

/** Capture process.stdout.write / process.stderr.write calls as plain strings. */
function captureOutput() {
  const out: string[] = []
  const err: string[] = []
  const spyOut = vi.spyOn(process.stdout, 'write').mockImplementation((s) => { out.push(String(s)); return true })
  const spyErr = vi.spyOn(process.stderr, 'write').mockImplementation((s) => { err.push(String(s)); return true })
  return {
    out,
    err,
    text() { return out.join('') },
    errText() { return err.join('') },
    restore() { spyOut.mockRestore(); spyErr.mockRestore() },
  }
}

/** Mock process.exit so tests don't terminate; throws instead. */
function mockExit() {
  return vi.spyOn(process, 'exit').mockImplementation((() => {
    throw new Error('process.exit called')
  }) as typeof process.exit)
}

describe('account doctor', () => {
  it('distinguishes an available health endpoint from missing authentication without leaking saved keys', async () => {
    const http = vi.fn().mockResolvedValue(Response.json({ ok: true }))
    const program = new Command().option('--json').exitOverride()
    registerAccountCommands(program, makeClient(), { httpOpts: {
      baseUrl: 'https://diagnostics.example', fetch: http,
      readConfig: () => ({ apiUrl: 'https://other.example', apiKey: 'haszno_other_fixture' }),
    } })
    const output = captureOutput()
    try {
      await program.parseAsync(['account', 'doctor', '--json'], { from: 'user' })
      expect(JSON.parse(output.text())).toMatchObject({
        apiOk: false,
        api: { status: 'ok', httpStatus: 200 },
        auth: { status: 'missing', scope: null },
        mcp: { status: 'skipped' },
        diagnosis: { status: 'action_required', nextSteps: [{ code: 'login', command: 'haszno login' }] },
        permissions: expect.arrayContaining([
          { command: 'shop search', status: 'allowed', reason: 'public' },
          { command: 'shop my', status: 'unknown', reason: 'identity_unverified' },
        ]),
      })
      expect(http).toHaveBeenCalledTimes(1)
      expect(http).toHaveBeenCalledWith('https://diagnostics.example/api/health', expect.objectContaining({ redirect: 'manual' }))
      expect(JSON.stringify(http.mock.calls)).not.toContain('haszno_other_fixture')
    } finally {
      output.restore()
    }
  })

  it('reports API reachability, the authenticated scope, and HTTP MCP authorization separately', async () => {
    const http = vi.fn()
      .mockResolvedValueOnce(Response.json({ ok: true }))
      .mockResolvedValueOnce(Response.json({ tokenScope: 'read', name: 'Smoke', apiKey: 'haszno_fixture_token' }))
      .mockResolvedValueOnce(Response.json({ error: 'haszno_fixture_token' }, { status: 403 }))
    const program = new Command().option('--json').exitOverride()
    registerAccountCommands(program, makeClient(), { httpOpts: {
      baseUrl: 'https://diagnostics.example', apiKey: 'haszno_fixture_token', fetch: http,
    } })
    const output = captureOutput()
    try {
      await program.parseAsync(['account', 'doctor', '--json'], { from: 'user' })
      expect(JSON.parse(output.text())).toMatchObject({
        apiOk: true, api: { status: 'ok' },
        auth: { status: 'ok', scope: 'read' },
        mcp: { status: 'forbidden', httpStatus: 403 },
        diagnosis: { status: 'action_required', nextSteps: [{ code: 'check_mcp' }] },
        permissions: expect.arrayContaining([
          { command: 'shop my', status: 'allowed', reason: 'verified_scope' },
          { command: 'shop edit', status: 'blocked', reason: 'requires_write_scope' },
          { command: 'proposals propose', status: 'blocked', reason: 'requires_write_scope' },
          { command: 'proposals approve', status: 'blocked', reason: 'shop_token_restricted' },
        ]),
      })
      expect(output.text()).not.toContain('haszno_fixture_token')
      expect(http.mock.calls.map(([url, init]) => [url, init?.redirect])).toEqual([
        ['https://diagnostics.example/api/health', 'manual'],
        ['https://diagnostics.example/api/v1/auth/me', 'manual'],
        ['https://diagnostics.example/api/mcp', 'manual'],
      ])
    } finally {
      output.restore()
    }
  })

  async function doctorWith(responses: Response[], flags: string[], expectedExit?: number, apiKey = 'haszno_fixture_token') {
    const http = vi.fn<typeof fetch>()
    for (const response of responses) http.mockResolvedValueOnce(response)
    const program = new Command().option('--json').exitOverride()
    registerAccountCommands(program, makeClient(), { httpOpts: {
      baseUrl: 'https://diagnostics.example', apiKey, fetch: http,
    } })
    const output = captureOutput()
    const previousExitCode = process.exitCode
    try {
      const exit = mockExit()
      try {
        const run = program.parseAsync(['account', 'doctor', ...flags], { from: 'user' })
        if (expectedExit !== 2) {
          await run
          expect(exit).not.toHaveBeenCalled()
          expect(process.exitCode).toBe(expectedExit ?? previousExitCode)
        } else {
          await expect(run).rejects.toThrow('process.exit called')
          expect(exit).toHaveBeenCalledWith(expectedExit)
        }
      } finally {
        exit.mockRestore()
      }
      return { text: output.text(), calls: http.mock.calls }
    } finally {
      process.exitCode = previousExitCode
      output.restore()
    }
  }

  const identity = { email: 'private@example.test', name: 'Private Name', shopName: 'Private Shop', shopId: 9384, tokenScope: 'write' }
  const handshake = (version = '2025-03-26', session?: string) => Response.json(
    { jsonrpc: '2.0', id: 1, result: { protocolVersion: version } },
    { headers: session ? { 'Mcp-Session-Id': session } : {} },
  )

  it('keeps diagnostic JSON on stdout and fails strict mode when auth and MCP are unavailable', async () => {
    const { text } = await doctorWith(
      [Response.json({ ok: true }), new Response(null, { status: 401 })], ['--json', '--strict'], 1,
    )
    expect(JSON.parse(text).strict).toEqual({ required: ['api', 'auth', 'mcp'], failed: ['auth', 'mcp'] })
  })

  it('only enforces the explicit required checks', async () => {
    const { text } = await doctorWith(
      [Response.json({ ok: true }), new Response(null, { status: 401 })], ['--json', '--strict', '--require', 'api'],
    )
    expect(JSON.parse(text).strict).toEqual({ required: ['api'], failed: [] })
  })

  it('explains why strict MCP verification fails for an authenticated legacy key', async () => {
    const { text } = await doctorWith(
      [Response.json({ ok: true }), Response.json(identity)], ['--json', '--require', 'mcp'], 1, 'legacy-fixture-key',
    )
    expect(JSON.parse(text)).toMatchObject({
      mcp: { status: 'skipped' }, strict: { failed: ['mcp'] },
      diagnosis: { status: 'action_required', nextSteps: [{ code: 'use_shop_token' }] },
    })
  })

  it('fails strict deep mode if the tool list cannot be checked', async () => {
    const { text } = await doctorWith(
      [Response.json({ ok: true }), Response.json(identity), handshake('2099-01-01')], ['--json', '--strict', '--deep'], 1,
    )
    expect(JSON.parse(text).strict.failed).toEqual(['mcpTools'])
  })

  it('enables strict mode and the deep probe with --require mcpTools alone', async () => {
    const { text } = await doctorWith(
      [Response.json({ ok: true }), Response.json(identity), handshake('2099-01-01')], ['--json', '--require', 'mcpTools'], 1,
    )
    expect(JSON.parse(text).strict).toEqual({ required: ['mcpTools'], failed: ['mcpTools'] })
  })

  it('rejects unknown required checks without making network calls', async () => {
    const { calls } = await doctorWith([], ['--strict', '--require', 'api,typo'], 2)
    expect(calls).toHaveLength(0)
  })

  it('redacts identity and checks the first tools page without calling a tool', async () => {
    const listing = { jsonrpc: '2.0', id: 2, result: { tools: [{ name: 'private-tool-name' }], nextCursor: 'private_cursor' } }
    const { text, calls } = await doctorWith([
      Response.json({ ok: true }), Response.json(identity), handshake('2025-03-26', 'private_session'), new Response(null, { status: 202 }),
      new Response(`event: message\ndata: ${JSON.stringify(listing)}\n\n`, { headers: { 'Content-Type': 'text/event-stream' } }),
      new Response(null, { status: 204 }),
    ], ['--json', '--redact', '--deep'])
    const result = JSON.parse(text)
    expect(result).toMatchObject({
      apiOk: true, redacted: true, auth: { status: 'ok', scope: 'write' },
      mcp: { status: 'ok' }, mcpTools: { status: 'ok', listedTools: 1, hasMore: true },
      diagnosis: { status: 'ok', nextSteps: [] },
      permissions: expect.arrayContaining([
        { command: 'shop edit', status: 'allowed', reason: 'verified_scope' },
        { command: 'proposals approve', status: 'blocked', reason: 'shop_token_restricted' },
      ]),
    })
    expect(result.me).toEqual({ tokenScope: 'write' })
    for (const value of ['private_session', 'private_cursor', 'private-tool-name', 'haszno_fixture_token', ...Object.values(identity).slice(0, 4)]) {
      expect(text).not.toContain(String(value))
    }
    const mcpCalls = calls.filter(([url]) => String(url).endsWith('/api/mcp'))
    expect(mcpCalls.map(([, init]) => init?.method === 'POST' ? JSON.parse(String(init.body)).method : init?.method))
      .toEqual(['initialize', 'notifications/initialized', 'tools/list', 'DELETE'])
    for (const [, init] of mcpCalls.slice(1)) {
      expect(new Headers(init?.headers).get('mcp-session-id')).toBe('private_session')
      expect(new Headers(init?.headers).get('mcp-protocol-version')).toBe('2025-03-26')
    }
  })

  it('prints concise diagnostics with redaction and does not list tools by default', async () => {
    const { text, calls } = await doctorWith([Response.json({ ok: true }), Response.json(identity), handshake()], ['--redact'])
    expect(text).toContain('MCP kézfogás:    ok')
    expect(text).toContain('shop edit')
    expect(text).not.toMatch(/Private|scope-gated|MCP eszközlista/)
    expect(calls).toHaveLength(3)
  })

  it('distinguishes failed tools discovery from a working handshake and does not trust tool errors', async () => {
    const { text } = await doctorWith([
      Response.json({ ok: true }), Response.json(identity), handshake(), new Response(null, { status: 202 }),
      Response.json({ jsonrpc: '2.0', id: 2, error: { message: 'private server text' } }),
    ], ['--json', '--deep'])
    expect(JSON.parse(text)).toMatchObject({
      mcp: { status: 'ok' }, mcpTools: { status: 'invalid_response' },
      diagnosis: { status: 'action_required', nextSteps: [{ code: 'check_mcp' }] },
    })
    expect(text).not.toContain('private server text')
  })

  it('does not run deep MCP requests with expired authentication or an unsupported protocol', async () => {
    const expired = await doctorWith([Response.json({ ok: true }), new Response(null, { status: 401 })], ['--json', '--deep'])
    expect(JSON.parse(expired.text)).toMatchObject({
      api: { status: 'ok' }, auth: { status: 'unauthenticated' }, mcpTools: { status: 'skipped' },
      diagnosis: { nextSteps: [{ code: 'login', command: 'haszno login' }] },
    })
    expect(expired.calls).toHaveLength(2)
    const unsupported = await doctorWith([Response.json({ ok: true }), Response.json(identity), handshake('2099-01-01')], ['--json', '--deep'])
    expect(JSON.parse(unsupported.text)).toMatchObject({
      mcpTools: { status: 'unsupported_protocol' }, diagnosis: { nextSteps: [{ code: 'update_cli' }] },
    })
    expect(unsupported.calls).toHaveLength(3)
  })

  it('offers separate health and authentication tips and treats unrecognized scopes as unknown', async () => {
    const failed = await doctorWith([new Response(null, { status: 503 }), new Response(null, { status: 403 })], ['--json'])
    expect(JSON.parse(failed.text).diagnosis.nextSteps).toMatchObject([
      { code: 'check_api', command: 'haszno account ping' }, { code: 'check_auth', command: 'haszno account me' },
    ])
    const scoped = await doctorWith([Response.json({ ok: true }), Response.json({ ...identity, tokenScope: 'future' }), handshake()], ['--json'])
    expect(JSON.parse(scoped.text)).toMatchObject({
      auth: { status: 'ok', scope: null },
      permissions: expect.arrayContaining([{ command: 'shop edit', status: 'unknown', reason: 'scope_unverified' }]),
    })
  })
})

// ── Config file tests ─────────────────────────────────────────────────────────

describe('readConfigFile', () => {
  it('returns empty object when file does not exist', () => {
    expect(readConfigFile('/nonexistent/path/config.json')).toEqual({})
  })

  it('returns parsed config when file exists', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'haszno-test-'))
    const cfgPath = join(tmp, 'config.json')
    try {
      writeConfigFile({ apiUrl: 'https://test.example', apiKey: 'secret' }, cfgPath)
      const result = readConfigFile(cfgPath)
      expect(result.apiUrl).toBe('https://test.example')
      expect(result.apiKey).toBe('secret')
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('returns empty object on malformed JSON', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'haszno-test-'))
    const cfgPath = join(tmp, 'config.json')
    try {
      writeFileSync(cfgPath, 'not valid json', 'utf-8')
      expect(readConfigFile(cfgPath)).toEqual({})
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })
})

describe('writeConfigFile', () => {
  it('creates directories and writes JSON', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'haszno-test-'))
    const cfgPath = join(tmp, 'sub', 'config.json')
    try {
      writeConfigFile({ apiUrl: 'https://demo.example' }, cfgPath)
      const back = readConfigFile(cfgPath)
      expect(back.apiUrl).toBe('https://demo.example')
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })
})

// ── configure command ─────────────────────────────────────────────────────────

describe('configure command', () => {
  it('forgets the saved name when the key changes, and keeps it when it does not', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'haszno-configure-'))
    const file = join(dir, 'config.json')
    try {
      writeFileSync(file, JSON.stringify({ apiKey: 'haszno_a', userEmail: 'a@t.com', userName: 'A', shopName: 'Bolt A' }))
      const prog = () => { const p = new Command().option('--json').exitOverride(); registerAccountCommands(p, makeClient(), { configPath: file }); return p }
      const output = captureOutput()
      try {
        await prog().parseAsync(['configure', '--api-key', 'haszno_a'], { from: 'user' })
        expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ userEmail: 'a@t.com' })
        await prog().parseAsync(['configure', '--api-key', 'haszno_b'], { from: 'user' })
        expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ apiKey: 'haszno_b' })
      } finally { output.restore() }
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it('saves --api-url and --api-key to config file', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'haszno-test-'))
    const cfgPath = join(tmp, 'config.json')
    const cap = captureOutput()
    try {
      const prog = buildProgram(makeClient(), cfgPath)
      await prog.parseAsync(
        ['configure', '--api-url', 'https://my.shop', '--api-key', 'k123'],
        { from: 'user' },
      )
      const cfg = readConfigFile(cfgPath)
      expect(cfg.apiUrl).toBe('https://my.shop')
      expect(cfg.apiKey).toBe('k123')
      expect(cap.text()).toContain('elmentve')
    } finally {
      cap.restore()
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('exits 2 when no flags and stdin is not a TTY', async () => {
    const cap = captureOutput()
    const exitSpy = mockExit()
    try {
      const prog = buildProgram(makeClient())
      await expect(
        prog.parseAsync(['configure'], { from: 'user' }),
      ).rejects.toThrow('process.exit called')
      expect(exitSpy).toHaveBeenCalledWith(2)
    } finally {
      cap.restore()
      exitSpy.mockRestore()
    }
  })
})

// ── account ping ─────────────────────────────────────────────────────────────

describe('account ping', () => {
  it.each([
    ['unrelated JSON', () => Response.json({ status: 'ok' })],
    ['non-boolean status', () => Response.json({ ok: 'false' })],
    ['null JSON', () => Response.json(null)],
    ['non-JSON response', () => new Response('<html>PROXY-FIXTURE</html>')],
  ] as const)('rejects a successful HTTP response with %s and points to the API URL', async (_label, response) => {
    const fetch = vi.fn().mockImplementation(async () => response())
    const client = createClient({ baseUrl: 'https://proxy.example', fetch, readConfig: () => ({}) })
    const cap = captureOutput()
    const exitSpy = mockExit()
    try {
      await expect(buildProgram(client).parseAsync(['account', 'ping'], { from: 'user' }))
        .rejects.toThrow('process.exit called')
      expect(exitSpy).toHaveBeenCalledWith(1)
      expect(fetch).toHaveBeenCalledWith('https://proxy.example/api/health', expect.anything())
      expect(cap.text()).toBe('')
      expect(cap.errText()).toContain('--api-url')
      expect(cap.errText()).not.toContain('PROXY-FIXTURE')
    } finally {
      cap.restore()
      exitSpy.mockRestore()
    }
  })

  it('calls health.check() and prints ok message', async () => {
    const client = makeClient()
    const cap = captureOutput()
    try {
      await buildProgram(client).parseAsync(['account', 'ping'], { from: 'user' })
      expect(client.health.check).toHaveBeenCalledOnce()
      expect(cap.text()).toContain('elérhető')
    } finally {
      cap.restore()
    }
  })

  it('outputs JSON with --json flag', async () => {
    const client = makeClient()
    const cap = captureOutput()
    try {
      await buildProgram(client).parseAsync(['--json', 'account', 'ping'], { from: 'user' })
      const parsed = JSON.parse(cap.text()) as { ok: boolean }
      expect(parsed.ok).toBe(true)
    } finally {
      cap.restore()
    }
  })

  it('exits 1 when health.check returns ok=false', async () => {
    const client = makeClient({
      health: { check: vi.fn().mockResolvedValue({ ok: false }) },
    })
    const cap = captureOutput()
    const exitSpy = mockExit()
    try {
      await expect(
        buildProgram(client).parseAsync(['account', 'ping'], { from: 'user' }),
      ).rejects.toThrow('process.exit called')
      expect(exitSpy).toHaveBeenCalledWith(1)
    } finally {
      cap.restore()
      exitSpy.mockRestore()
    }
  })
})

// ── account stats ─────────────────────────────────────────────────────────────

describe('account stats', () => {
  it('calls stats.get() and prints table', async () => {
    const client = makeClient()
    const cap = captureOutput()
    try {
      await buildProgram(client).parseAsync(['account', 'stats'], { from: 'user' })
      expect(client.stats.get).toHaveBeenCalledOnce()
      expect(cap.text()).toContain('Termékek')
      expect(cap.text()).toContain('50')
    } finally {
      cap.restore()
    }
  })

  it('outputs JSON with --json', async () => {
    const client = makeClient()
    const cap = captureOutput()
    try {
      await buildProgram(client).parseAsync(['--json', 'account', 'stats'], { from: 'user' })
      const parsed = JSON.parse(cap.text()) as { products: number }
      expect(parsed.products).toBe(50)
    } finally {
      cap.restore()
    }
  })
})

// ── account impact ────────────────────────────────────────────────────────────

describe('account impact', () => {
  it('calls stats.getImpact() with default 30 days', async () => {
    const client = makeClient()
    const cap = captureOutput()
    try {
      await buildProgram(client).parseAsync(['account', 'impact'], { from: 'user' })
      expect(client.stats.getImpact).toHaveBeenCalledWith({ days: 30 })
      expect(cap.text()).toContain('Haszon-mérő')
    } finally {
      cap.restore()
    }
  })

  it('passes custom --days value', async () => {
    const client = makeClient()
    const cap = captureOutput()
    try {
      await buildProgram(client).parseAsync(
        ['account', 'impact', '--days', '7'],
        { from: 'user' },
      )
      expect(client.stats.getImpact).toHaveBeenCalledWith({ days: 7 })
    } finally {
      cap.restore()
    }
  })

  it('exits 2 on invalid --days value', async () => {
    const client = makeClient()
    const cap = captureOutput()
    const exitSpy = mockExit()
    try {
      await expect(
        buildProgram(client).parseAsync(['account', 'impact', '--days', 'abc'], { from: 'user' }),
      ).rejects.toThrow('process.exit called')
      expect(exitSpy).toHaveBeenCalledWith(2)
    } finally {
      cap.restore()
      exitSpy.mockRestore()
    }
  })
})

// ── account suppliers ─────────────────────────────────────────────────────────

describe('account suppliers', () => {
  it('calls suppliers.list() and prints rows', async () => {
    const client = makeClient()
    const cap = captureOutput()
    try {
      await buildProgram(client).parseAsync(['account', 'suppliers'], { from: 'user' })
      expect(client.suppliers.list).toHaveBeenCalledOnce()
      expect(cap.text()).toContain('Teszt Kft.')
    } finally {
      cap.restore()
    }
  })

  it('prints empty message when no suppliers', async () => {
    const client = makeClient({
      suppliers: { list: vi.fn().mockResolvedValue([]) },
    })
    const cap = captureOutput()
    try {
      await buildProgram(client).parseAsync(['account', 'suppliers'], { from: 'user' })
      expect(cap.text()).toContain('Nincs')
    } finally {
      cap.restore()
    }
  })
})

// ── account whoami ────────────────────────────────────────────────────────────

describe('account whoami', () => {
  it('calls health.check() and settings.get() and prints both', async () => {
    const client = makeClient()
    const cap = captureOutput()
    try {
      await buildProgram(client).parseAsync(['account', 'whoami'], { from: 'user' })
      expect(client.health.check).toHaveBeenCalledOnce()
      expect(client.settings.get).toHaveBeenCalledOnce()
      expect(cap.text()).toContain('Kapcsolat')
      expect(cap.text()).toContain('undercutPct')
    } finally {
      cap.restore()
    }
  })

  it('outputs JSON with --json', async () => {
    const client = makeClient()
    const cap = captureOutput()
    try {
      await buildProgram(client).parseAsync(['--json', 'account', 'whoami'], { from: 'user' })
      const parsed = JSON.parse(cap.text()) as { health: { ok: boolean }; settings: { undercutPct: number } }
      expect(parsed.health.ok).toBe(true)
      expect(parsed.settings.undercutPct).toBe(2)
    } finally {
      cap.restore()
    }
  })
})

// ── account settings ──────────────────────────────────────────────────────────

describe('account settings', () => {
  it('calls settings.get() and prints current settings', async () => {
    const client = makeClient()
    const cap = captureOutput()
    try {
      await buildProgram(client).parseAsync(['account', 'settings'], { from: 'user' })
      expect(client.settings.get).toHaveBeenCalledOnce()
      expect(cap.text()).toContain('undercutPct')
      expect(cap.text()).toContain('2%')
    } finally {
      cap.restore()
    }
  })
})

// ── account settings update ───────────────────────────────────────────────────

describe('account settings update', () => {
  it('calls settings.update() with merged values when --yes', async () => {
    const client = makeClient()
    const cap = captureOutput()
    try {
      await buildProgram(client).parseAsync(
        ['account', 'settings', 'update', '--undercut-pct', '3', '--yes'],
        { from: 'user' },
      )
      expect(client.settings.get).toHaveBeenCalledOnce()
      expect(client.settings.update).toHaveBeenCalledWith(
        expect.objectContaining({ undercutPct: 3 }),
      )
      expect(cap.text()).toContain('frissítve')
    } finally {
      cap.restore()
    }
  })

  it('exits 2 when no option flags provided', async () => {
    const client = makeClient()
    const cap = captureOutput()
    const exitSpy = mockExit()
    try {
      await expect(
        buildProgram(client).parseAsync(
          ['account', 'settings', 'update', '--yes'],
          { from: 'user' },
        ),
      ).rejects.toThrow('process.exit called')
      expect(exitSpy).toHaveBeenCalledWith(2)
    } finally {
      cap.restore()
      exitSpy.mockRestore()
    }
  })

  it('exits 2 when --yes omitted and stdin is not a TTY', async () => {
    const client = makeClient()
    const cap = captureOutput()
    const exitSpy = mockExit()
    try {
      await expect(
        buildProgram(client).parseAsync(
          ['account', 'settings', 'update', '--undercut-pct', '5'],
          { from: 'user' },
        ),
      ).rejects.toThrow('process.exit called')
      expect(exitSpy).toHaveBeenCalledWith(2)
      expect(cap.errText()).toContain('--yes')
    } finally {
      cap.restore()
      exitSpy.mockRestore()
    }
  })

  it('outputs JSON on success with --json', async () => {
    const client = makeClient()
    const cap = captureOutput()
    try {
      await buildProgram(client).parseAsync(
        ['--json', 'account', 'settings', 'update', '--undercut-pct', '3', '--yes'],
        { from: 'user' },
      )
      const parsed = JSON.parse(cap.text()) as { undercutPct: number }
      expect(parsed.undercutPct).toBe(3)
    } finally {
      cap.restore()
    }
  })
})

// ── account version ───────────────────────────────────────────────────────────

describe('account version', () => {
  it('calls health.check() and prints version + API status', async () => {
    const client = makeClient()
    const cap = captureOutput()
    try {
      await buildProgram(client).parseAsync(['account', 'version'], { from: 'user' })
      expect(client.health.check).toHaveBeenCalledOnce()
      expect(cap.text()).toContain('0.1.0')
      expect(cap.text()).toContain('elérhető')
    } finally {
      cap.restore()
    }
  })

  it('outputs JSON with --json', async () => {
    const client = makeClient()
    const cap = captureOutput()
    try {
      await buildProgram(client).parseAsync(['--json', 'account', 'version'], { from: 'user' })
      const parsed = JSON.parse(cap.text()) as { version: string; api: string }
      expect(parsed.version).toBe('0.1.0')
      expect(parsed.api).toBe('ok')
    } finally {
      cap.restore()
    }
  })

  it('reports unreachable when health.check() throws', async () => {
    const client = makeClient({
      health: { check: vi.fn().mockRejectedValue(new Error('network error')) },
    })
    const cap = captureOutput()
    try {
      await buildProgram(client).parseAsync(['account', 'version'], { from: 'user' })
      expect(cap.text()).toContain('nem elérhető')
    } finally {
      cap.restore()
    }
  })
})
