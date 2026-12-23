import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import { Command } from 'commander'
import { registerSignupCommand } from '../commands/signup.js'

let dir: string
let configPath: string

beforeEach(() => {
  for (const key of ['HASZNO_API_TOKEN', 'HASZNO_API_KEY', 'HASZNO_BASIC', 'HASZNO_API_URL', 'HASZNO_SIGNUP_PASSWORD']) {
    vi.stubEnv(key, undefined)
  }
  dir = mkdtempSync(join(tmpdir(), 'haszno-signup-'))
  configPath = join(dir, 'config.json')
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

function build(fetchFn: typeof fetch) {
  const prog = new Command().name('haszno').option('--json', 'JSON output').exitOverride()
  registerSignupCommand(prog, { configPath, httpOpts: { fetch: fetchFn, baseUrl: 'https://test.haszno.local' } })
  return prog
}

function capture() {
  const out: string[] = []
  const err: string[] = []
  vi.spyOn(process.stdout, 'write').mockImplementation((s) => { out.push(String(s)); return true })
  vi.spyOn(process.stderr, 'write').mockImplementation((s) => { err.push(String(s)); return true })
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new Error(`process.exit ${code}`)
  }) as typeof process.exit)
  return { out: () => out.join(''), err: () => err.join('') }
}

const companyArgs = [
  'signup', '--company', '--email', 'info@example.hu', '--password', 'titkos-jelszo-1', '--name', 'Kis Pista',
  '--shop-name', 'Példa állásai', '--company-name', 'Példa Kft.', '--company-address', '1051 Budapest, Fő utca 1.',
  '--tax-number', '12345678-1-42',
]

const loginResponse = { token: 'haszno_live_abc123', scope: 'write', user: { email: 'info@example.hu', name: 'Kis Pista', shopName: 'Példa állásai' } }

describe('haszno signup', () => {
  it('registers a company account, then logs in and saves the token', async () => {
    const fetchFn = vi.fn()
      .mockResolvedValueOnce(json(200, { ok: true }))
      .mockResolvedValueOnce(json(200, loginResponse))
    const io = capture()
    await build(fetchFn as unknown as typeof fetch).parseAsync([...companyArgs, '--accept-terms'], { from: 'user' })

    expect(fetchFn).toHaveBeenCalledTimes(2)
    const [url, init] = fetchFn.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://test.haszno.local/api/auth/register')
    expect(init.method).toBe('POST')
    expect(JSON.parse(String(init.body))).toEqual({
      email: 'info@example.hu',
      password: 'titkos-jelszo-1',
      name: 'Kis Pista',
      shopName: 'Példa állásai',
      sellerType: 'kereskedo',
      aszfAccepted: true,
      adatkezelesAccepted: true,
      companyName: 'Példa Kft.',
      companyAddress: '1051 Budapest, Fő utca 1.',
      taxNumber: '12345678-1-42',
      taxAddress: '1051 Budapest, Fő utca 1.',
    })
    expect((fetchFn.mock.calls[1] as [string])[0]).toBe('https://test.haszno.local/api/v1/auth/cli-login')
    const saved = JSON.parse(readFileSync(configPath, 'utf8')) as Record<string, string>
    expect(saved['apiKey']).toBe('haszno_live_abc123')
    expect(io.out()).toContain('Cégfiók létrehozva: Példa Kft. (info@example.hu). Bejelentkezve, az API-token elmentve.')
    expect(io.out()).toContain('haszno jobs post --help')
    expect(io.out()).not.toContain('titkos-jelszo-1')
  })

  it('--json prints {ok,email,sellerType,loggedIn}; --no-login skips the login call', async () => {
    const fetchFn = vi.fn().mockResolvedValueOnce(json(200, { ok: true }))
    const io = capture()
    await build(fetchFn as unknown as typeof fetch).parseAsync(
      ['--json', 'signup', '--email', 'a@b.hu', '--password', 'x1y2z3w4', '--name', 'Pista', '--accept-terms', '--no-login'],
      { from: 'user' },
    )
    expect(fetchFn).toHaveBeenCalledTimes(1)
    expect(JSON.parse(io.out())).toEqual({ ok: true, email: 'a@b.hu', sellerType: 'maganszemely', loggedIn: false })
    const body = JSON.parse(String((fetchFn.mock.calls[0] as [string, RequestInit])[1].body)) as Record<string, unknown>
    expect(body['sellerType']).toBe('maganszemely')
    expect(body['shopName']).toBe('Pista')
    expect(body).not.toHaveProperty('companyName')
  })

  it('without --accept-terms exits 1 (or 2) with the terms links and sends no request', async () => {
    const fetchFn = vi.fn()
    const io = capture()
    await expect(build(fetchFn as unknown as typeof fetch).parseAsync(companyArgs, { from: 'user' }))
      .rejects.toThrow(/process\.exit [12]/)
    expect(fetchFn).not.toHaveBeenCalled()
    expect(io.err()).toContain('https://haszno.com/aszf')
    expect(io.err()).toContain('https://haszno.com/adatkezeles')
  })

  it('rejects a malformed tax number locally', async () => {
    const fetchFn = vi.fn()
    const io = capture()
    const args = companyArgs.map((a) => (a === '12345678-1-42' ? '1234567-1-42' : a))
    await expect(build(fetchFn as unknown as typeof fetch).parseAsync([...args, '--accept-terms'], { from: 'user' }))
      .rejects.toThrow(/process\.exit/)
    expect(fetchFn).not.toHaveBeenCalled()
    expect(io.err()).toContain('Érvénytelen adószám')
  })

  it('--dry-run prints the body with the password masked and sends nothing', async () => {
    const fetchFn = vi.fn()
    const io = capture()
    await build(fetchFn as unknown as typeof fetch).parseAsync([...companyArgs, '--accept-terms', '--dry-run'], { from: 'user' })
    expect(fetchFn).not.toHaveBeenCalled()
    const printed = JSON.parse(io.out()) as { body: Record<string, unknown> }
    expect(printed.body['password']).toBe('***')
    expect(printed.body['sellerType']).toBe('kereskedo')
    expect(io.out()).not.toContain('titkos-jelszo-1')
  })

  it('surfaces the 409 duplicate e-mail error and does not log in', async () => {
    const fetchFn = vi.fn().mockResolvedValueOnce(json(409, { error: 'Ezzel az e-mail-címmel már van fiók' }))
    const io = capture()
    await expect(build(fetchFn as unknown as typeof fetch).parseAsync([...companyArgs, '--accept-terms'], { from: 'user' }))
      .rejects.toThrow('process.exit 1')
    expect(fetchFn).toHaveBeenCalledTimes(1)
    expect(io.err()).toContain('Ezzel az e-mail-címmel már van fiók')
    expect(io.err()).toContain('409')
  })

  it('reads the password from HASZNO_SIGNUP_PASSWORD', async () => {
    vi.stubEnv('HASZNO_SIGNUP_PASSWORD', 'env-jelszo-99')
    const fetchFn = vi.fn().mockResolvedValueOnce(json(200, { ok: true }))
    capture()
    const args = ['signup', '--email', 'a@b.hu', '--name', 'Pista', '--accept-terms', '--no-login']
    await build(fetchFn as unknown as typeof fetch).parseAsync(args, { from: 'user' })
    const body = JSON.parse(String((fetchFn.mock.calls[0] as [string, RequestInit])[1].body)) as Record<string, unknown>
    expect(body['password']).toBe('env-jelszo-99')
  })
  it('rejects company fields without --company and sends no request', async () => {
    const fetchFn = vi.fn()
    capture()
    const args = companyArgs.filter((a) => a !== '--company')
    await expect(build(fetchFn as unknown as typeof fetch).parseAsync([...args, '--accept-terms'], { from: 'user' }))
      .rejects.toThrow('process.exit 2')
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it('register ok but login fails: --json prints only the error document and exits 1', async () => {
    const fetchFn = vi.fn()
      .mockResolvedValueOnce(json(200, { ok: true }))
      .mockResolvedValueOnce(json(429, { error: 'Túl sok próbálkozás' }))
    const io = capture()
    await expect(build(fetchFn as unknown as typeof fetch).parseAsync(['--json', ...companyArgs, '--accept-terms'], { from: 'user' }))
      .rejects.toThrow('process.exit 1')
    expect(fetchFn).toHaveBeenCalledTimes(2)
    expect(io.out()).not.toContain('"ok":true')
    expect(io.out() + io.err()).toContain('haszno login')
  })

  it('register ok but login fails: text mode says the account exists', async () => {
    const fetchFn = vi.fn()
      .mockResolvedValueOnce(json(200, { ok: true }))
      .mockResolvedValueOnce(json(500, { error: 'hiba' }))
    const io = capture()
    await expect(build(fetchFn as unknown as typeof fetch).parseAsync([...companyArgs, '--accept-terms'], { from: 'user' }))
      .rejects.toThrow('process.exit 1')
    expect(io.out()).toContain('Cégfiók létrehozva: Példa Kft.')
    expect(io.out() + io.err()).toContain('haszno login')
  })

  it('registers and saves the key on the server saved in the config, over https only, without following redirects', async () => {
    const prog = (fetchFn: unknown) => {
      const p = new Command().name('haszno').exitOverride()
      registerSignupCommand(p, { configPath, httpOpts: { fetch: fetchFn as typeof fetch } })
      return p
    }
    capture()
    writeFileSync(configPath, JSON.stringify({ apiUrl: 'https://own.example.com' }))
    const fetchFn = vi.fn()
      .mockResolvedValueOnce(json(200, { ok: true }))
      .mockResolvedValueOnce(json(200, loginResponse))
    await prog(fetchFn).parseAsync([...companyArgs, '--accept-terms'], { from: 'user' })
    expect(fetchFn.mock.calls[0]![0]).toBe('https://own.example.com/api/auth/register')
    expect(fetchFn.mock.calls[0]![1]).toMatchObject({ redirect: 'error' })
    expect(JSON.parse(readFileSync(configPath, 'utf8'))).toMatchObject({ apiUrl: 'https://own.example.com', apiKey: 'haszno_live_abc123' })

    const none = vi.fn()
    await expect(prog(none).parseAsync([...companyArgs, '--accept-terms', '--api-url', 'http://own.example.com'], { from: 'user' })).rejects.toThrow('process.exit')
    expect(none).not.toHaveBeenCalled()
  })
})
