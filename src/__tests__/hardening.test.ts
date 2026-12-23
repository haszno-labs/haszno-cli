import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Command } from 'commander'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import manifest from '../../package.json' with { type: 'json' }
import { resolveAdminConnection, saveAdminToken } from '../client/admin-config.js'
import { get, post } from '../client/http.js'
import { createClient, type HasznoClient } from '../client/index.js'
import { cliLogin } from '../client/shop.js'
import { expandSecretFlag, registerAccountCommands } from '../commands/account.js'
import { adminFetch } from '../commands/admin.js'
import { SKILL_COMMAND } from '../commands/init.js'
import { downloadCloudflared } from '../commands/preview.js'

let dir: string
let config: string
let err: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'haszno-hardening-'))
  config = join(dir, 'config.json')
  err = ''
  for (const key of ['HASZNO_API_URL', 'HASZNO_API_KEY', 'HASZNO_API_TOKEN', 'HASZNO_BASIC', 'ARFUTAR_API_URL', 'ARFUTAR_API_KEY', 'ARFUTAR_BASIC']) {
    vi.stubEnv(key, undefined)
  }
  vi.spyOn(process.stdout, 'write').mockReturnValue(true)
  vi.spyOn(process.stderr, 'write').mockImplementation((s) => { err += String(s); return true })
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

const readJson = () => JSON.parse(readFileSync(config, 'utf8')) as Record<string, unknown>
const SAVED = { apiUrl: 'https://haszno.com', apiKey: 'haszno_old', basicAuth: 'demo:x', adminToken: 'haszno_adm_x', other: 1 }

async function configure(...args: string[]) {
  const program = new Command().option('--json').exitOverride()
  registerAccountCommands(program, {} as HasznoClient, { configPath: config })
  await program.parseAsync(['configure', ...args], { from: 'user' })
}

describe('configure', () => {
  it('drops the saved credentials when the server changes without a new key', async () => {
    writeFileSync(config, JSON.stringify(SAVED))
    await configure('--api-url', 'https://other.example')
    expect(readJson()).toEqual({ apiUrl: 'https://other.example', other: 1 })
    expect(err).toContain('apiKey, basicAuth, adminToken')
  })

  it('keeps only the new key when the server changes', async () => {
    writeFileSync(config, JSON.stringify(SAVED))
    await configure('--api-url', 'https://other.example', '--api-key', 'haszno_new')
    expect(readJson()).toEqual({ apiUrl: 'https://other.example', apiKey: 'haszno_new', other: 1 })
  })

  it('keeps the credentials for the same origin and tightens an existing file', async () => {
    writeFileSync(config, JSON.stringify(SAVED))
    chmodSync(config, 0o644)
    await configure('--api-url', 'https://haszno.com/')
    expect(readJson()).toMatchObject({ apiKey: 'haszno_old', basicAuth: 'demo:x', adminToken: 'haszno_adm_x' })
    if (process.platform !== 'win32') expect(statSync(config).mode & 0o777).toBe(0o600)
  })
})

describe('saved admin token', () => {
  const readConfig = () => ({ adminToken: 'haszno_adm_saved' })

  it('is not sent to a server named by the environment or a flag', () => {
    expect(resolveAdminConnection({ env: { HASZNO_API_URL: 'https://other.example' }, readConfig })).toBeNull()
    expect(resolveAdminConnection({ baseUrl: 'https://other.example', env: {}, readConfig })).toBeNull()
  })

  it('goes to the server it was saved for', () => {
    saveAdminToken('haszno_adm_saved', config, 'https://staging.example')
    expect(resolveAdminConnection({ env: { HASZNO_API_URL: 'https://staging.example' }, readConfig: readJson })?.adminToken)
      .toBe('haszno_adm_saved')
    // Without a flag or a variable the token is used on its own server; another named server never gets it.
    expect(resolveAdminConnection({ env: {}, readConfig: readJson })).toEqual({ baseUrl: 'https://staging.example', adminToken: 'haszno_adm_saved' })
    expect(resolveAdminConnection({ env: { HASZNO_API_URL: 'https://haszno.com' }, readConfig: readJson })).toBeNull()
  })
})

describe('transport', () => {
  const opts = { apiKey: 'haszno_test', readConfig: () => ({}) }

  it('refuses plain http to another machine before anything is sent', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
    const http = { ...opts, baseUrl: 'http://haszno.example', fetch }
    await expect(get('/x', http)).rejects.toThrow('https')
    await expect(cliLogin({ email: 'a@example.com', password: 'x' }, http)).rejects.toThrow('https')
    await expect(adminFetch('GET', '/whoami', undefined, { baseUrl: 'http://haszno.example', adminToken: 'haszno_adm_x' }, { _fetch: fetch }))
      .rejects.toThrow('https')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('allows loopback, never follows redirects and sends the package version', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response('{}'))
    await get('/x', { ...opts, baseUrl: 'http://127.0.0.1:3000', fetch })
    expect(fetch.mock.calls[0]![1]).toMatchObject({
      redirect: 'error', headers: { 'User-Agent': `haszno-cli/${manifest.version}` },
    })
  })

  it.each([['GET', get], ['POST', (path: string, o: Parameters<typeof get>[1]) => post(path, {}, o)]] as const)(
    'times out a %s whose body never arrives', async (_method, send) => {
      const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => new Response(new ReadableStream({
        start(controller) {
          init!.signal!.addEventListener('abort', () => controller.error(init!.signal!.reason))
        },
      })))
      await expect(send('/x', { ...opts, baseUrl: 'https://haszno.example', fetch, timeoutMs: 20 }))
        .rejects.toMatchObject({ name: 'TimeoutError' })
    })

  it('encodes text put into a path', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response('{}'))
    const client = createClient({ baseUrl: 'https://haszno.example', apiKey: 'legacy', fetch, readConfig: () => ({}) })
    await client.blog.get('a/b?c')
    expect(fetch.mock.calls[0]![0]).toBe('https://haszno.example/api/blog/a%2Fb%3Fc')
  })
})

it('reads "--api-key -" through the secret prompt', async () => {
  const read = vi.fn(async () => 'haszno_secret')
  const argv = ['node', 'haszno', '--api-key', '-', 'configure', '--api-key=-']
  await expandSecretFlag(argv, read)
  expect(argv).toEqual(['node', 'haszno', '--api-key', 'haszno_secret', 'configure', '--api-key=haszno_secret'])
})

it('does not install a cloudflared download with the wrong checksum', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('not the release file')))
  const target = join(dir, 'bin', 'cloudflared')
  await expect(downloadCloudflared('cloudflared-linux-amd64', target, join(dir, 'bin'))).rejects.toThrow('ellenőrzőösszege')
  expect(existsSync(target)).toBe(false)
})

it('runs the skill installer from a fixed commit or tag, not a branch', () => {
  expect(SKILL_COMMAND).toMatch(/haszno-skill\/([0-9a-f]{40}|v\d+\.\d+\.\d+)\/install\.sh/)
})
