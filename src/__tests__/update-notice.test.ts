import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startUpdateNotice, type NoticeOptions } from '../client/update-notice.js'

let dir = ''
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'haszno-notice-')) })
afterEach(() => { vi.restoreAllMocks(); rmSync(dir, { recursive: true, force: true }) })

const registry = (version: string) => vi.fn<typeof globalThis.fetch>().mockImplementation(async () => Response.json({ version }))

async function notice(options: NoticeOptions, current = '0.18.0') {
  let stdout = '', stderr = ''
  const out = vi.spyOn(process.stdout, 'write').mockImplementation((s) => { stdout += String(s); return true })
  const err = vi.spyOn(process.stderr, 'write').mockImplementation((s) => { stderr += String(s); return true })
  await startUpdateNotice(current, { argv: ['orders', 'list'], env: {}, isTTY: true, path: '/lib/node_modules/@haszno/cli/dist/index.js', file: join(dir, 'state', 'notice.json'), ...options })()
  // Not restoreAllMocks: it would also forget the calls of the fetch mock.
  out.mockRestore()
  err.mockRestore()
  return { stdout, stderr }
}

describe('new version notice', () => {
  it('prints one stderr line across a 0.x minor, once a day', async () => {
    const fetch = registry('0.22.0')
    expect(await notice({ fetch })).toEqual({ stdout: '', stderr: 'Új verzió érhető el: 0.18.0 → 0.22.0. Frissítés: haszno update\n' })
    expect(await notice({ fetch })).toEqual({ stdout: '', stderr: '' })
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(fetch.mock.calls[0]![0]).toBe('https://registry.npmjs.org/@haszno/cli/latest')
    expect(fetch.mock.calls[0]![1]?.headers).toBeUndefined()
  })

  it('asks again after a day', async () => {
    const file = join(dir, 'notice.json')
    writeFileSync(file, JSON.stringify({ checkedAt: Date.now() - 25 * 60 * 60 * 1000 }))
    expect((await notice({ file, fetch: registry('1.0.0') })).stderr).toContain('1.0.0')
    expect(JSON.parse(readFileSync(file, 'utf8')).checkedAt).toBeGreaterThan(Date.now() - 60_000)
  })

  it.each(['0.18.0', '0.17.9', '0.19.0-beta.1', '0.19.0\u001b[2J'])('says nothing about %j', async (version) => {
    expect((await notice({ fetch: registry(version) })).stderr).toBe('')
  })

  it.each<[string, NoticeOptions]>([
    ['checkout', { path: '/repo/dist/index.js' }],
    ['manual update', { argv: ['--profile', 'default', 'update'] }],
    ['compact', { argv: ['--compact'] }],
    ['fields list', { argv: ['--fields', 'id'] }],
    ['--json', { argv: ['orders', 'list', '--json'] }],
    ['--fields', { argv: ['--fields=id', 'orders', 'list'] }],
    ['shell completion', { argv: ['completion', 'bash'] }],
    ['no terminal', { isTTY: false }],
    ['CI', { env: { CI: 'true' } }],
    ['opt-out', { env: { HASZNO_NO_UPDATE_NOTICE: '' } }],
  ])('sends no request with %s', async (_name, options) => {
    const fetch = registry('9.0.0')
    expect((await notice({ fetch, ...options })).stderr).toBe('')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('skips development versions and retries invalid responses', async () => {
    const fetch = registry('0.39.0')
    await notice({ fetch }, '0.35.1-dev')
    expect(fetch).not.toHaveBeenCalled()
    fetch.mockResolvedValueOnce(new Response('', { status: 503 })).mockResolvedValueOnce(Response.json({}))
    for (let i = 0; i < 2; i++) expect((await notice({ fetch })).stderr).toBe('')
    expect((await notice({ fetch }, '0.35.1')).stderr).toContain('0.39.0')
  })

  it('swallows network and file errors', async () => {
    const offline = vi.fn<typeof globalThis.fetch>().mockRejectedValue(new Error('offline'))
    expect(await notice({ fetch: offline })).toEqual({ stdout: '', stderr: '' })
    expect((await notice({ fetch: registry('0.39.0') })).stderr).toContain('haszno update')
    const file = join(dir, 'not-a-directory')
    writeFileSync(file, '')
    const fetch = registry('9.0.0')
    expect((await notice({ fetch, file: join(file, 'notice.json') })).stderr).toBe('')
    expect(fetch).not.toHaveBeenCalled()
  })
})
