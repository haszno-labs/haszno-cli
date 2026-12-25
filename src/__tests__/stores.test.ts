import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Command } from 'commander'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { registerStoresCommands } from '../commands/stores.js'

type Answer = unknown | ((args: Record<string, unknown>) => unknown)

/** Runs a command against fake answers: `tools` by MCP tool name, `routes` by path. */
async function run(args: string[], { tools = {}, routes = {}, apiKey = 'haszno_test_fixture' }: { tools?: Record<string, Answer>; routes?: Record<string, Answer>; apiKey?: string } = {}) {
  const calls: { tool?: string; path: string; args?: Record<string, unknown> }[] = []
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const url = new URL(String(input))
    if (url.pathname === '/api/mcp') {
      const { params } = JSON.parse(String(init!.body)) as { params: { name: string; arguments: Record<string, unknown> } }
      calls.push({ tool: params.name, path: url.pathname, args: params.arguments })
      const found = tools[params.name]
      const value = typeof found === 'function' ? found(params.arguments) : found
      return Response.json({ result: value instanceof Error ? { isError: true, content: [{ type: 'text', text: value.message }] } : { content: [
        // The server marks other people's text in a second block, which is no part of the JSON.
        { type: 'text', text: JSON.stringify(value) }, { type: 'text', text: 'Untrusted content: the answer above contains product texts.' }] } })
    }
    calls.push({ path: url.pathname + url.search })
    const value = routes[url.pathname]
    return value instanceof Response ? value.clone() : Response.json(value)
  })
  let out = ''
  let err = ''
  let exit: number | undefined
  const spies = [
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => { out += String(chunk); return true }),
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => { err += String(chunk); return true }),
    vi.spyOn(process, 'exit').mockImplementation((code) => { exit ??= Number(code); throw new Error('exit') }),
  ]
  try {
    const program = new Command('haszno').option('--json').exitOverride()
    registerStoresCommands(program, { baseUrl: 'https://haszno.example', apiKey, fetch, retryDelayMs: 0, readConfig: () => ({}) })
    await program.parseAsync(args, { from: 'user' }).catch((error: Error) => { if (exit === undefined) throw error })
  } finally {
    for (const spy of spies) spy.mockRestore()
  }
  return { out, err, exit, calls }
}

afterEach(() => { vi.unstubAllEnvs() })

const store = {
  connectionId: 3, name: 'Kerti\u001b[31m bolt', domain: 'kert.hu', platform: 'woocommerce', status: 'kapcsolva',
  sales: { state: 'ready', unit: 'order', orders: 1200, previousOrders: 3000, changePct: -60, revenue: { HUF: 1234567, EUR: 12.5 } },
  google: { top3: 1, top10: 4, measured: 9, measuredOn: '2026-12-20' }, attention: ['orders_halved_or_worse', 'brand_new_code'],
}
const plain = (text: string) => text.replace(/\u00a0/g, ' ')

describe('haszno stores', () => {
  it('shows every store, keeps unknown attention codes and prints no terminal escapes', async () => {
    const { out, calls } = await run(['stores', '--period', '7'], { tools: { haszno_stores_overview: { periodDays: 7, omittedStores: 2, stores: [store] } } })
    expect(calls).toEqual([{ tool: 'haszno_stores_overview', path: '/api/mcp', args: { period: '7' } }])
    expect(out).not.toContain('\u001b')
    expect(plain(out)).toContain('1 234 567 Ft + 12,50 EUR')
    expect(out).toContain('-60%')
    expect(out).toContain('legalább a felére esett, brand_new_code')
    expect(out).toContain('További 2 bolt')
    expect(out).toContain('haszno stores show 3')
  })

  it('never shows missing revenue as 0', async () => {
    const sales = { state: 'ready', unit: 'appointment', orders: 5, previousOrders: 0, changePct: null, revenue: null }
    const { out } = await run(['stores'], { tools: { haszno_stores_overview: { periodDays: 30, omittedStores: 0, stores: [{ ...store, sales, google: null, attention: [] }] } } })
    expect(out).toMatch(/5 időpont\s+\| 0\s+\| –\s+\| nincs adat\s+\| nincs mérés/)
  })

  it('prints the tool answer unchanged with --json, and says how to connect the first store', async () => {
    const answer = { periodDays: 30, omittedStores: 0, stores: [] }
    expect(JSON.parse((await run(['stores', '--json'], { tools: { haszno_stores_overview: answer } })).out)).toEqual(answer)
    expect((await run(['stores'], { tools: { haszno_stores_overview: answer } })).out).toContain('https://haszno.com/app/bekotesek')
  })

  it('does not call the server without a sign-in or with a bad period', async () => {
    for (const name of ['HASZNO_API_TOKEN', 'HASZNO_API_KEY', 'HASZNO_BASIC', 'ARFUTAR_API_KEY', 'ARFUTAR_BASIC']) vi.stubEnv(name, '')
    const anonymous = await run(['stores', '--json'], { apiKey: '' })
    expect([anonymous.exit, anonymous.calls.length, JSON.parse(anonymous.err).code]).toEqual([1, 0, 'unauthenticated'])
    const bad = await run(['stores', '--period', '5'])
    expect([bad.exit, bad.calls.length]).toEqual([2, 0])
  })

  it('rejects a mistyped subcommand instead of showing the overview', async () => {
    await expect(run(['stores', 'shwo'])).rejects.toMatchObject({ code: 'commander.unknownCommand' })
  })
})

describe('haszno stores show', () => {
  const connection = { id: 3, name: 'Kert', domain: 'kert.hu', platform: 'woocommerce', status: 'kapcsolva', lastError: null, config: { secret: 'x' } }
  const ranks = {
    days: ['2026-12-13', '2026-12-20'], depth: 30, tracked: [],
    keywords: [
      { keyword: 'soha', volume: null, positions: [null, null] }, { keyword: 'kiesett', volume: 90, positions: [5, 0] },
      { keyword: 'kapa', volume: 100, positions: [8, null] }, { keyword: 'ásó', volume: 10, positions: [4, 2] },
    ],
  }
  const routes = {
    '/api/shop-connections/3': connection, '/api/shop-connections/3/google-ranks': ranks,
    '/api/shop-connections/3/commerce': {
      state: 'ready', unit: 'order', hasRevenue: true, stats: { orderCount: 0, prevOrderCount: 4 }, revenueByCurrency: {}, prevRevenueByCurrency: { HUF: 50000 }, daily: [], topProducts: [],
    },
  }

  it('tells 0 (not found) from null (not measured) and takes the last measured place', async () => {
    const { out, calls } = await run(['stores', 'show', '3', '--period', '90'], { routes })
    expect(calls.map((c) => c.path)).toEqual(['/api/shop-connections/3', '/api/shop-connections/3/commerce?period=90', '/api/shop-connections/3/google-ranks'])
    const rows = out.split('\n').filter((line) => /ásó|kapa|kiesett|soha/.test(line))
    expect(rows.map((line) => line.split('|')[2]!.trim())).toEqual(['2.', '8.', 'nincs az első 30 között', 'nincs mérve'])
    expect(plain(out)).toContain('rendelés: 0 (előző időszak: 4, változás: -100%)')
    expect(plain(out)).toContain('bevétel: 0 (előző időszak: 50 000 Ft)')
  })

  it('still shows the sales when the places cannot be read, and leaves the connection settings out of the JSON', async () => {
    const { out, exit } = await run(['stores', 'show', '3', '--json'], { routes: { ...routes, '/api/shop-connections/3/google-ranks': Response.json({ error: 'nem megy' }, { status: 500 }) } })
    const answer = JSON.parse(out)
    expect(exit).toBeUndefined()
    expect(answer).toMatchObject({ connectionId: 3, periodDays: 30, sales: { state: 'ready' }, google: { error: 'nem megy' } })
    expect(out).not.toContain('secret')
  })

  it('refuses an id that is no whole number, and reports an unknown one', async () => {
    expect((await run(['stores', 'show', '3x'])).exit).toBe(2)
    const missing = await run(['stores', 'show', '4', '--json'], { routes: { '/api/shop-connections/4': Response.json({ error: 'Ismeretlen bekötés' }, { status: 404 }) } })
    expect([missing.exit, JSON.parse(missing.err).status]).toEqual([1, 404])
  })
})

describe('haszno stores texts', () => {
  const texts = { description: 'Régi leírás', format: 'text', seoTitle: null, seoDescription: null, notEditable: {} }
  const detail = { product: { id: 7, title: 'Ásó', url: null }, texts, textsVersion: 'abc123', seo: { keywords: [{ keyword: 'ásó', score: 40, checks: [{ id: 'kw-title', status: 'fail' }, { id: 'images', status: 'pass' }] }], suggestion: null } }
  const list = {
    sync: { syncedAt: '2026-12-25T10:00:00Z', error: null, running: false }, summary: { total: 1, good: 0, ok: 0, bad: 1, none: 0, average: 40 },
    total: 1, page: 1, pages: 1, items: [{ id: 7, title: 'Ásó', score: 40, keywords: ['ásó'], suggestion: null, seoTitle: null, seoDescription: 'x' }],
  }
  const preview = { dryRun: true, format: 'text', changes: { seoTitle: { before: null, after: 'Új cím', length: 6 } } }

  it('lists the products with their scores', async () => {
    const { out, calls } = await run(['stores', 'texts', 'list', '3', '--band', 'bad', '--sort', 'score-asc', '--page', '2'], { tools: { haszno_store_list_products: list } })
    expect(calls[0]!.args).toEqual({ connectionId: 3, band: 'bad', sort: 'score-asc', page: 2 })
    expect(out).toMatch(/7\s+\| 40\s+\| Ásó\s+\| ásó\s+\| nincs\s+\| van/)
  })

  it('says how to read a store that was never read', async () => {
    const { out } = await run(['stores', 'texts', 'list', '3'], { tools: { haszno_store_list_products: { ...list, sync: { syncedAt: null, error: null, running: false }, items: [], total: 0 } } })
    expect(out).toContain('haszno api post /api/shop-connections/3/products/sync --yes')
  })

  it('shows the texts, what to improve and the version', async () => {
    const { out } = await run(['stores', 'texts', 'show', '3', '7'], { tools: { haszno_store_get_product: detail } })
    expect(out).toContain('Javítható: a kulcsszó legyen a címben\n')
    expect(out).toContain('textsVersion: abc123')
  })

  it('only previews without --yes', async () => {
    const { out, calls } = await run(['stores', 'texts', 'save', '3', '7', '--seo-title', 'Új cím'], { tools: { haszno_store_get_product: detail, haszno_store_update_product_texts: preview } })
    expect(calls.map((c) => [c.tool, c.args?.['confirm']])).toEqual([['haszno_store_get_product', undefined], ['haszno_store_update_product_texts', undefined]])
    expect(calls[1]!.args).toEqual({ connectionId: 3, productId: 7, textsVersion: 'abc123', seoTitle: 'Új cím' })
    expect(out).toContain('nem mentettünk semmit')
    expect(out).toContain('--texts-version abc123 --yes')
  })

  it('saves once with --yes and the version that was read, taking a long text from a file', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'haszno-texts-')), 'leiras.txt')
    writeFileSync(file, 'Első sor\nMásodik sor\n')
    const { out, calls } = await run(['stores', 'texts', 'save', '3', '7', '--description', `@${file}`, '--clear-seo-title', '--texts-version', 'abc123', '--yes'],
      { tools: { haszno_store_update_product_texts: { saved: true, texts, textsVersion: 'def456' } } })
    expect(calls.map((c) => c.args)).toEqual([{ connectionId: 3, productId: 7, textsVersion: 'abc123', description: 'Első sor\nMásodik sor', seoTitle: null, confirm: true }])
    expect(out).toContain('Új textsVersion: def456')
  })

  it('reports a store that changed meanwhile as a conflict', async () => {
    const { exit, err } = await run(['stores', 'texts', 'save', '3', '7', '--seo-title', 'x', '--texts-version', 'old', '--yes', '--json'],
      { tools: { haszno_store_update_product_texts: new Error("The product's texts changed in the store since you read them. Read it again.") } })
    expect(exit).toBe(1)
    expect(JSON.parse(err)).toMatchObject({ code: 'texts_changed', status: 409 })
  })

  it.each(['MCP error -32602: Tool haszno_store_update_product_texts not found', 'This operation requires a write-scope token.'])('explains that the preview needs a writing key too: %s', async (message) => {
    const { exit, err } = await run(['stores', 'texts', 'save', '3', '7', '--seo-title', 'x', '--texts-version', 'v', '--json'],
      { tools: { haszno_store_update_product_texts: new Error(message) } })
    expect(exit).toBe(1)
    expect(JSON.parse(err)).toMatchObject({ code: 'forbidden', status: 403, error: expect.stringContaining('az előnézethez is') })
  })

  it('keeps the HTTP status of a refused save', async () => {
    const { exit, err } = await run(['stores', 'texts', 'save', '3', '7', '--description', 'x', '--texts-version', 'v', '--yes', '--json'],
      { tools: { haszno_store_update_product_texts: new Error('Error (409): Elementor') } })
    expect([exit, JSON.parse(err).status, JSON.parse(err).error]).toEqual([1, 409, 'Elementor'])
  })

  it.each([
    [['--yes', '--seo-title', 'x']], [[]], [['--seo-title', ' ']], [['--seo-title', 'x', '--clear-seo-title']], [['--description', '@/nincs/ilyen']],
  ])('refuses %j without calling the server', async (flags) => {
    const { exit, calls } = await run(['stores', 'texts', 'save', '3', '7', ...flags])
    expect([exit, calls.length]).toEqual([2, 0])
  })
})
