import { Command } from 'commander'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { formatData, registerDataCommands } from '../commands/data.js'

async function run(args: string[], response: () => Response) {
  const program = new Command().option('--json').exitOverride()
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => response())
  let stdout = '', stderr = ''
  vi.spyOn(process.stdout, 'write').mockImplementation((s) => { stdout += String(s); return true })
  vi.spyOn(process.stderr, 'write').mockImplementation((s) => { stderr += String(s); return true })
  let exit = 0
  vi.spyOn(process, 'exit').mockImplementation((code) => { exit = Number(code); throw new Error('exit') })
  registerDataCommands(program, { apiKey: 'haszno_test_fixture', baseUrl: 'https://fixture.example', fetch })
  await program.parseAsync(['node', 'haszno', 'data', ...args]).catch((e: Error) => { if (e.message !== 'exit') throw e })
  return { fetch, stdout, stderr, exit }
}
const answer = (data: unknown) => () => Response.json({ status: 'ok', source: 'Forrás', cost: 1, data })

afterEach(() => { vi.restoreAllMocks(); process.exitCode = 0 })

describe('haszno data', () => {
  it.each([
    [['keyword', 'téli gumi'], '/keywords/metrics/live?keyword=t%C3%A9li+gumi'],
    [['gap', 'bolt.hu', 'masik.hu', '--limit', '5'], '/labs/keyword-gap/live?domain=bolt.hu&competitor=masik.hu&limit=5'],
    [['ai-shops', 'gumi', '--country', 'SK'], '/ai/shops/live?keyword=gumi&country=SK'],
    [['places', 'pék', '--city', 'Pécs'], '/business/listings/search?q=p%C3%A9k&city=P%C3%A9cs'],
  ])('%j calls its route with the token', async (args, path) => {
    const { fetch, stdout } = await run([...args, '--json'], answer({ a: 1 }))
    expect(fetch.mock.calls[0]![0]).toBe(`https://fixture.example/api/data/v1${path}`)
    expect(new Headers(fetch.mock.calls[0]![1]?.headers).get('authorization')).toBe('Bearer haszno_test_fixture')
    expect(JSON.parse(stdout)).toEqual({ source: 'Forrás', cost: 1, data: { a: 1 } })
  })

  it('refuses a bad option without a request', async () => {
    for (const args of [['results', 'gumi', '--limit', '500'], ['first-place', 'gumi', '--days', '31'], ['ai-shops', 'gumi', '--country', 'Hungary']]) {
      const { fetch, exit } = await run(args, answer({}))
      expect([exit, fetch.mock.calls.length], args.join(' ')).toEqual([2, 0])
      vi.restoreAllMocks()
    }
  })

  it('shows the message of a missing measurement', async () => {
    const { exit, stderr, stdout } = await run(['domain', 'bolt.hu'], () =>
      Response.json({ code: 'domain_not_found', message: 'Ehhez a domainhez nincs mérési adat.', data: null }, { status: 404 }))
    expect(exit).toBe(1)
    expect(stderr).toContain('nincs mérési adat')
    expect(stdout).toBe('')
  })

  it('prints lists as tables, missing values as a dash and no terminal codes', () => {
    const text = formatData({ keyword: 'gumi', volume: null, items: [{ domain: 'a.hu\u001b[31m', position: 1 }, { domain: 'b.hu', position: null }], none: [] })
    expect(text).toContain('volume: –')
    expect(text).toMatch(/domain\s+position/)
    expect(text).not.toContain('\u001b')
  })
})
