import { Command } from 'commander'
import { afterEach, expect, it, vi } from 'vitest'
import { buildPatch, registerOneletrajzCommands, type JobSeekerProfile } from '../commands/oneletrajz.js'

const profile: JobSeekerProfile = {
  fullName: 'Teszt Elek', email: 'teszt@example.com', phone: null, headline: '', about: '',
  skills: ['SQL'], desiredSectors: [], cvFileName: null, consentAt: '2026-12-18T00:00:00Z', autoApply: false,
  updatedAt: '2026-12-18T00:00:00Z',
}

function setup(responses: unknown[]) {
  const calls: Array<{ method: string; url: string; body: unknown }> = []
  const fetchFn = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ method: init.method ?? 'GET', url, body: init.body ? JSON.parse(String(init.body)) : undefined })
    return new Response(JSON.stringify(responses.shift()), { status: 200, headers: { 'content-type': 'application/json' } })
  })
  const program = new Command().option('--json').exitOverride()
  registerOneletrajzCommands(program, { fetch: fetchFn as unknown as typeof fetch, baseUrl: 'https://haszno.test', apiKey: 'haszno_test', retry: false, readConfig: () => ({}) } as never)
  const out = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
  vi.spyOn(process.stderr, 'write').mockReturnValue(true)
  const run = (...args: string[]) => program.parseAsync(['node', 'haszno', 'oneletrajz', ...args])
  return { calls, run, out }
}

afterEach(() => {
  vi.restoreAllMocks()
  process.exitCode = 0
})

it('builds a patch with only the given fields', () => {
  expect(buildPatch({ headline: 'Fejlesztő', skills: 'TS, SQL ,', sectors: 'it' }, null))
    .toEqual({ headline: 'Fejlesztő', skills: ['TS', 'SQL'], desiredSectors: ['it'] })
  expect(buildPatch({ phone: '' }, null)).toEqual({ phone: null })
  expect(buildPatch({ addSkills: 'Go,SQL' }, profile)).toEqual({ skills: ['SQL', 'Go'] })
})

it('set sends a PATCH and never consent unless asked', async () => {
  const { calls, run } = setup([{ profile: { ...profile, headline: 'Fejlesztő' } }])
  await run('set', '--headline', 'Fejlesztő')
  expect(calls).toHaveLength(1)
  expect(calls[0]?.method).toBe('PATCH')
  expect(calls[0]?.url).toContain('/api/shop/jobs/profile')
  expect(calls[0]?.body).toEqual({ headline: 'Fejlesztő' })
})

it('--add-skills reads the profile, then adds without case duplicates', async () => {
  const { calls, run } = setup([{ profile }, { profile }])
  await run('set', '--add-skills', 'sql,Go')
  expect(calls.map((c) => c.method)).toEqual(['GET', 'PATCH'])
  expect(calls[1]?.body).toEqual({ skills: ['SQL', 'Go'] })
})

it('set without fields fails without calling the API', async () => {
  const { calls, run } = setup([])
  await run('set')
  expect(calls).toHaveLength(0)
  expect(process.exitCode).toBe(1)
})

it('show --json prints the API answer', async () => {
  const { run, out } = setup([{ profile }])
  await run('show', '--json')
  expect(String(out.mock.calls[0]?.[0])).toContain('"fullName":"Teszt Elek"')
})
