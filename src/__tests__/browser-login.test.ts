import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Command } from 'commander'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { requestKeyInBrowser } from '../client/browser-login.js'
import type { HasznoClient } from '../client/index.js'
import { readConfigFile, registerAccountCommands } from '../commands/account.js'

const KEY = { token: 'haszno_' + 'k'.repeat(43), scope: 'write', expiresAt: '2027-03-22T00:00:00.000Z', shopName: 'Tesztbolt' }
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })
const ASKED = { request: 'signed.request', path: '/app/asztali-app?cli=signed.request', code: 'AbCd EfGh' }
const asked = () => json(201, ASKED)
const pending = () => json(202, { pending: true })
let dir: string
let config: string
let out: string
let err: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'haszno-login-'))
  config = join(dir, 'config.json')
  out = ''
  err = ''
  for (const key of ['HASZNO_EMAIL', 'HASZNO_PASSWORD', 'HASZNO_API_URL', 'HASZNO_API_KEY', 'HASZNO_API_TOKEN', 'CI']) vi.stubEnv(key, undefined)
  vi.spyOn(process.stdout, 'write').mockImplementation((s) => { out += String(s); return true })
  vi.spyOn(process.stderr, 'write').mockImplementation((s) => { err += String(s); return true })
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => { throw new Error(`exit ${code}`) }) as never)
})
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); rmSync(dir, { recursive: true, force: true }) })

const openUrl = vi.fn()
async function cli(fetchMock: typeof fetch, ...args: string[]) {
  const program = new Command().option('--json').option('--api-url <url>').exitOverride()
  registerAccountCommands(program, {} as HasznoClient, { configPath: config, httpOpts: { fetch: fetchMock }, browser: { openUrl, pollMs: 0 } })
  await program.parseAsync(['node', 'haszno', ...args])
}

describe('browser sign-in', () => {
  it('shows the signed link, waits through hiccups and returns the key', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(asked()).mockResolvedValueOnce(pending()).mockRejectedValueOnce(new TypeError('offline'))
      .mockResolvedValueOnce(json(503, {})).mockResolvedValueOnce(json(200, KEY))
    const onPrompt = vi.fn()
    await expect(requestKeyInBrowser({ name: 'CLI', scope: 'write', httpOpts: { fetch: fetchMock }, onPrompt, openUrl, pollMs: 0 })).resolves.toEqual(KEY)
    const sent = fetchMock.mock.calls.map(([url, init]) => [url, JSON.parse(String(init!.body)) as { verifier: string }] as const)
    const { verifier } = sent[0]![1]
    expect(verifier).toMatch(/^[\w-]{43}$/)
    expect(sent[0]).toEqual(['https://haszno.com/api/auth/terminal-key/request', { verifier, name: 'CLI', scope: 'write' }])
    expect(sent[1]).toEqual(['https://haszno.com/api/auth/terminal-key/poll', { verifier, request: 'signed.request' }])
    expect(onPrompt).toHaveBeenCalledWith({ url: 'https://haszno.com/app/asztali-app?cli=signed.request', code: 'AbCd EfGh' })
  })

  it('stops at a refusal and gives up after the time limit', async () => {
    const base = { name: 'CLI', scope: 'read' as const, onPrompt: () => {}, openUrl, pollMs: 0 }
    await expect(requestKeyInBrowser({ ...base, httpOpts: { fetch: async () => json(422, { error: 'Legfeljebb 25 aktív', code: 'pair_token_limit' }) } })).rejects.toThrow('Legfeljebb 25 aktív')
    await expect(requestKeyInBrowser({ ...base, timeoutMs: 5, httpOpts: { fetch: async (url) => String(url).endsWith('/request') ? asked() : pending() } })).rejects.toThrow('Nem érkezett jóváhagyás')
  })

  it('login saves the key, drops the previous account name and never prints the key', async () => {
    writeFileSync(config, JSON.stringify({ apiKey: 'haszno_old', userEmail: 'regi@example.com', userName: 'Régi', other: 1 }))
    await cli(vi.fn<typeof fetch>().mockResolvedValueOnce(asked()).mockResolvedValueOnce(pending()).mockResolvedValueOnce(json(200, KEY)), 'login')
    expect(readConfigFile(config)).toMatchObject({ apiKey: KEY.token })
    const { readFileSync } = await import('node:fs')
    expect(JSON.parse(readFileSync(config, 'utf8'))).toEqual({ apiKey: KEY.token, other: 1, shopName: 'Tesztbolt' })
    expect(out).toContain('Bejelentkezve: Tesztbolt')
    expect(out + err).not.toContain(KEY.token)
    expect(err).toContain('/app/asztali-app?cli=')
  })

  it('login asks the saved server, not haszno.com, so key and address stay together', async () => {
    writeFileSync(config, JSON.stringify({ apiUrl: 'http://localhost:3000' }))
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(asked()).mockResolvedValueOnce(json(200, KEY))
    await cli(fetchMock, 'login')
    expect(fetchMock.mock.calls[0]![0]).toBe('http://localhost:3000/api/auth/terminal-key/request')
    expect(readConfigFile(config)).toMatchObject({ apiKey: KEY.token, apiUrl: 'http://localhost:3000' })
  })

  it.each([['CI', 'true'], ['HASZNO_EMAIL', 'a@example.com']])('login does not wait for an approval when %s is set and nobody is there', async (key, value) => {
    vi.stubEnv(key, value)
    const fetchMock = vi.fn<typeof fetch>()
    await expect(cli(fetchMock, 'login')).rejects.toThrow('exit 2')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('the password sign-in refuses --read-only instead of saving a writing token', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    await expect(cli(fetchMock, 'login', '--password', '--read-only')).rejects.toThrow('exit 2')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('tokens create prints only the new key on stdout and leaves the saved sign-in alone', async () => {
    writeFileSync(config, JSON.stringify({ apiKey: 'haszno_old' }))
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(asked()).mockResolvedValueOnce(pending()).mockResolvedValueOnce(json(200, { ...KEY, scope: 'read' }))
    await cli(fetchMock, 'tokens', 'create', '--name', 'Raktárprogram')
    expect(out).toBe(`${KEY.token}\n`)
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1]!.body))).toMatchObject({ name: 'Raktárprogram', scope: 'read' })
    expect(readConfigFile(config).apiKey).toBe('haszno_old')
  })

  it('points to the password sign-in when the server does not know this yet', async () => {
    await expect(cli(async () => json(404, { error: 'Not found' }), 'login')).rejects.toThrow('exit')
    expect(out + err).toContain('haszno login --password')
  })
})
