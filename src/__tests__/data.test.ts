import { Command } from 'commander'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { formatData, registerDataCommands } from '../commands/data.js'

async function run(args: string[], response: () => Response, stdin?: string) {
  const program = new Command().option('--json').exitOverride()
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => response())
  let stdout = '', stderr = ''
  vi.spyOn(process.stdout, 'write').mockImplementation((s) => { stdout += String(s); return true })
  vi.spyOn(process.stderr, 'write').mockImplementation((s) => { stderr += String(s); return true })
  let exit = 0
  vi.spyOn(process, 'exit').mockImplementation((code) => { exit = Number(code); throw new Error('exit') })
  registerDataCommands(program, { apiKey: 'haszno_test_fixture', baseUrl: 'https://fixture.example', fetch }, async () => stdin ?? '')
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

  it.each([
    [['find', 'téli gumi', '--limit', '24'], '/merchant/products/search?q=t%C3%A9li+gumi&limit=24'],
    [['offers', '5901234123457'], '/merchant/offers/live?ean=5901234123457'],
    [['offers', 'https://bolt.hu/p?id=1'], '/merchant/offers/live?url=https%3A%2F%2Fbolt.hu%2Fp%3Fid%3D1'],
    [['offers-bulk', '111', '222'], '/merchant/offers/bulk?eans=111%2C222'],
    [['price-gaps', '--sort', 'percent', '--group', 'tyres', '--limit', '100'], '/merchant/price-gaps/live?sort=percent&group=tyres&limit=100'],
    [['price-gaps'], '/merchant/price-gaps/live'],
    [['usage'], '/usage'],
    [['watch', 'list'], '/price-watches'],
    [['watch', 'events'], '/price-watches/events'],
    [['watch', 'events', '--limit', '5', '--offset', '10'], '/price-watches/events?limit=5&offset=10'],
  ])('%j reads its route', async (args, path) => {
    const { fetch, stdout } = await run([...args, '--json'], answer({ a: 1 }))
    expect(fetch.mock.calls).toHaveLength(1)
    expect(fetch.mock.calls[0]![0]).toBe(`https://fixture.example/api/data/v1${path}`)
    expect(fetch.mock.calls[0]![1]?.method).toBe('GET')
    expect(JSON.parse(stdout)).toEqual({ source: 'Forrás', cost: 1, data: { a: 1 } })
  })

  it('reads barcodes from stdin for offers-bulk -', async () => {
    const { fetch } = await run(['offers-bulk', '-'], answer([]), '111\n222, 333\n')
    expect(fetch.mock.calls[0]![0]).toBe('https://fixture.example/api/data/v1/merchant/offers/bulk?eans=111%2C222%2C333')
  })

  it.each([
    [['find', 'gumi', '--limit', '25']],
    [['offers-bulk', '-']],
    [['offers-bulk', ...Array.from({ length: 101 }, (_, i) => String(i))]],
    [['price-gaps', '--sort', 'name']],
    [['price-gaps', '--group', 'cars']],
    [['watch', 'add', ...Array.from({ length: 501 }, (_, i) => String(i))]],
    [['watch', 'remove', '..']],
    [['watch', 'settings', '--email', 'yes']],
    [['watch', 'settings', '--postback', 'http://bolt.hu/hook']],
  ])('refuses bad input without a request (case %#)', async (args) => {
    const { fetch, exit, stderr } = await run(args, answer({}))
    expect([exit, fetch.mock.calls.length]).toEqual([2, 0])
    expect(stderr).toContain('Hiba:')
  })

  it.each([
    [['watch', 'add', '111', '222'], 'POST', '/price-watches', { eans: ['111', '222'] }],
    [['watch', 'remove', '111'], 'DELETE', '/price-watches/111', undefined],
    [['watch', 'settings', '--email', 'off', '--postback', 'none'], 'PUT', '/price-watches/settings', { email: false, postback_url: null }],
  ])('%j writes without asking', async (args, method, path, body) => {
    const { fetch, exit } = await run(args, answer({ added: 2 }))
    expect(exit).toBe(0)
    expect(fetch.mock.calls).toHaveLength(1)
    const [url, init] = fetch.mock.calls[0]!
    expect([url, init?.method]).toEqual([`https://fixture.example/api/data/v1${path}`, method])
    expect(init?.body === undefined ? undefined : JSON.parse(String(init.body))).toEqual(body)
  })

  it('sends only the setting that was given: the server keeps the other', async () => {
    const { fetch } = await run(['watch', 'settings', '--email', 'off'], answer({}))
    expect(fetch.mock.calls).toHaveLength(1)
    expect(JSON.parse(String(fetch.mock.calls[0]![1]?.body))).toEqual({ email: false })
  })

  it('prints only the settings without an option', async () => {
    const { stdout } = await run(['watch', 'settings', '--json'], answer({ watches: [{ ean: '111' }], settings: { email: true, postback_url: null } }))
    expect(JSON.parse(stdout).data).toEqual({ email: true, postback_url: null })
  })

  const offer = { seller_host: 'bolt.hu', price_gross: 100, currency: 'HUF', url: `https://bolt.hu/${'a'.repeat(60)}`, seen_at: '2026-12-24', shipping_gross: 5, in_stock: true, stock_qty: 3, stock_at_least: true, low_stock: true, total_gross: 105, age_days: 0, outlier: true }

  it('shows every column of an offer, with the whole address last', async () => {
    const { stdout } = await run(['offers', '111'], answer({ offers: [offer] }))
    for (const key of Object.keys(offer)) expect(stdout).toContain(key)
    expect(stdout).toContain(`${offer.url}\n`)
  })

  it.each([
    [['offers-bulk', '111'], { items: [{ ean: '111', summary: { lowest: 100 }, offers: [offer] }, { ean: '222', offers: [] }] }],
    [['price-gaps'], { items: [{ ean: '111', cheapest: [{ seller_host: 'bolt.hu', price_gross: 100 }] }] }],
  ])('%j prints the shops of every product', async (args, data) => {
    const { stdout } = await run(args, answer(data))
    expect(stdout).toContain('ean: 111')
    expect(stdout).toMatch(/seller_host\s+price_gross/)
    expect(stdout).not.toContain('{"')
  })

  it('does not repeat a bulk call by itself: it may have been charged', async () => {
    const { fetch, exit } = await run(['offers-bulk', '111'], () => Response.json({}, { status: 502 }))
    expect([exit, fetch.mock.calls.length]).toEqual([1, 1])
  })

  it('shows the refusal of a read-only key', async () => {
    const { exit, stderr, stdout } = await run(['watch', 'add', '111'], () =>
      Response.json({ code: 'write_scope_required', message: 'Ehhez write kulcs kell.' }, { status: 403 }))
    expect(exit).toBe(1)
    expect(stderr).toContain('write_scope_required')
    expect(stdout).toBe('')
  })
})
