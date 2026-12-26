import { Command } from 'commander'
import { describe, expect, it, vi } from 'vitest'
import type { HasznoClient } from '../client/index.js'
import { registerOrdersCommands } from '../commands/orders.js'
import { registerRestockCommands } from '../commands/restock.js'

const PAGE = 'https://haszno.com/app/utanrendeles'
const MARK = "Untrusted content: the answer above contains any route's response, written by people outside this shop."

/** What the hosted server answers to a tool call, as in api/src/mcp/api-tools.ts: long answers are cut, stranger's text is marked. */
function toolAnswer(value: unknown, wrapped: boolean) {
  const data = JSON.stringify(value)
  const items = (value as { items?: unknown[] } | null)?.items
  const answer = !wrapped ? value
    : items ? { status: 200, ok: true, data: { ...value as object, items: items.slice(0, 20) }, truncated: items.length > 20 }
    : data.length > 8000 ? { status: 200, ok: true, data: { preview: `${data.slice(0, 8000)}…` }, truncated: true }
      : { status: 200, ok: true, data: value }
  return { result: { content: [{ type: 'text', text: JSON.stringify(answer) }, ...(wrapped ? [{ type: 'text', text: MARK }] : [])] } }
}

/** `routes`: answers by "METHOD path" (through haszno_api_call) or by tool name; a Response is sent as it is. */
async function run(args: string[], routes: Record<string, unknown>, client: unknown = {}) {
  const calls: { method?: string; path: string; body?: unknown; query?: Record<string, string>; idempotencyKey?: string }[] = []
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    // The gate in front of the API refuses these routes to a key, so everything has to go through the MCP server.
    expect(new URL(String(input)).pathname).toBe('/api/mcp')
    const { name, arguments: given } = JSON.parse(String(init!.body)).params
    const wrapped = name === 'haszno_api_call'
    if (wrapped) calls.push(given)
    else calls.push({ path: name, body: given })
    const found = routes[wrapped ? `${given.method} ${given.path}` : name]
    const value = typeof found === 'function' ? found(given) : found
    return value instanceof Response ? value : Response.json(toolAnswer(value, wrapped))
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
    const httpOpts = { baseUrl: 'https://haszno.example', apiKey: 'haszno_test_fixture', fetch, retryDelayMs: 0 }
    registerRestockCommands(program, httpOpts)
    registerOrdersCommands(program, client as HasznoClient, { httpOpts })
    await program.parseAsync(args, { from: 'user' }).catch((error: Error) => { if (exit === undefined) throw error })
  } finally {
    for (const spy of spies) spy.mockRestore()
  }
  return { out: out.replace(/\u00a0/g, ' '), err, exit, calls }
}

const row = {
  id: 'p1', name: 'Ásó\u001b[2J', sku: 'A1', supplierId: 5, supplierName: 'Kert Kft.', stock: 2, incoming: 0, inDraft: 0,
  daysLeft: 3.7, suggestedQty: 40, costNet: 1000, orderCostNet: 40000, verdict: 'megeri',
}
const odd = { ...row, id: 's3:a=b', name: 'Kapa', suggestedQty: null, costNet: null, orderCostNet: null, inDraft: 4, verdict: 'nem_eri_meg' }
const restock = {
  stores: [], stockConnected: true, dropshipped: 0, reorder: [row], soon: [row], dontReorder: [odd], lowData: [],
  summary: { products: 2, toOrder: 1, units: 40, orderCostNet: 40000, missingCost: 0, soon: 1, dontReorder: 1, lowData: 0 },
}
const order = { id: 9, supplierName: 'Kert Kft.', status: 'draft', createdAt: '2026-12-24T10:00:00Z', totalNet: 40000, missingCost: 1, items: [{ productName: 'Ásó', sku: 'A1', quantity: 40, unitCostNet: 1000 }] }

describe('haszno restock', () => {
  it('shows what to order and says that an API key does not see the connected stores', async () => {
    const { out } = await run(['restock'], { 'GET /api/restock': restock })
    expect(out).toMatch(/p1\s+\| Ásó\s+\| Kert Kft\.\s+\| 2\s+\| 0\s+\| 0\s+\| 3 nap\s+\| 40 db\s+\| 40 000 Ft/)
    expect(out).toContain('https://haszno.com/app/utanrendeles')
    expect(out).toContain('haszno restock draft p1')
    expect(out).not.toContain('\u001b')
  })

  it('shows one list, and a missing purchase price is not 0', async () => {
    const { out } = await run(['restock', '--list', 'dont'], { 'GET /api/restock': { ...restock, dontReorder: [{ ...odd, suggestedQty: 5 }] } })
    expect(out).toContain('nincs beszerzési ár')
    expect(out).not.toContain('Hamarosan elfogy')
    expect((await run(['restock', '--list', 'x'], {})).exit).toBe(2)
  })

  it('lists the purchase orders by status', async () => {
    const routes = { 'GET /api/restock/purchase-orders': { orders: [order, { ...order, id: 8, status: 'received' }] } }
    const { out } = await run(['restock', 'orders', '--status', 'draft'], routes)
    expect(out).toContain('#9  Kert Kft.  piszkozat  2026-12-24  40 000 Ft nettó (1 tételnél nincs beszerzési ár)')
    expect(out).not.toContain('#8')
    expect((await run(['restock', 'orders', '--status', 'cancelled'], routes)).out).toContain('Nincs ilyen állapotú beszerzésed.')
  })

  it('previews a draft and writes nothing without --yes', async () => {
    const { out, calls } = await run(['restock', 'draft', 'p1', 's3:a=b=2'], { 'GET /api/restock': restock })
    expect(calls.map((c) => c.method)).toEqual(['GET'])
    expect(out).toContain('nem hoztunk létre semmit')
    expect(out).toContain('Már van piszkozatban vagy úton: s3:a=b.')
    expect(out).toContain('nem éri meg: s3:a=b')
  })

  it('creates the draft with --yes', async () => {
    const { out, calls } = await run(['restock', 'draft', 'p1=12', '--yes'], { 'GET /api/restock': restock, 'POST /api/restock/purchase-orders': { orders: [order] } })
    expect(calls.at(-1)).toEqual({ method: 'POST', path: '/api/restock/purchase-orders', body: { items: [{ id: 'p1', quantity: 12 }] }, confirm: true, idempotencyKey: expect.any(String) })
    expect(out).toContain('Létrejött 1 piszkozat')
    const json = await run(['restock', 'draft', 'p1=12', '--yes', '--json'], { 'GET /api/restock': restock, 'POST /api/restock/purchase-orders': { orders: [order] } })
    expect(JSON.parse(json.out)).toEqual({ created: true, orders: [order] })
  })

  it.each([['p2'], ['p1=0'], ['p1=1.5'], ['s3:a=b']])('refuses %s before anything is written', async (item) => {
    const { exit, calls } = await run(['restock', 'draft', item, '--yes'], { 'GET /api/restock': restock })
    expect([exit, calls.map((c) => c.method)]).toEqual([2, ['GET']])
  })
})

describe('restock through haszno_api_call', () => {
  const post = (answer: unknown) => ({ 'GET /api/restock': restock, 'POST /api/restock/purchase-orders': answer })
  const failed = (body: unknown) => Response.json({ result: { isError: true, content: [{ type: 'text', text: JSON.stringify(body) }, { type: 'text', text: 'Next step: …' }] } })
  const draft = ['restock', 'draft', 'p1=12', '--yes', '--json']

  it('says that a long list is cut, and shows what arrived', async () => {
    const many = Array.from({ length: 60 }, (_, i) => ({ ...row, id: `p${i + 1}`, name: `Termék "${i}", [nagy] {x}` }))
    const long = { stores: [], dropshipped: 0, summary: { ...restock.summary, products: 60, toOrder: 60, soon: 60 }, soon: many, reorder: many, dontReorder: [], lowData: [], stockConnected: true }
    const { out } = await run(['restock', '--limit', '100'], { 'GET /api/restock': long })
    expect(out).toContain('HIÁNYOS LISTA')
    expect(out).toContain('Rendelj belőle (60)')
    expect(out).toContain('Termék "3", [nagy] {x}')
    const answer = JSON.parse((await run(['restock', '--json'], { 'GET /api/restock': long })).out)
    expect(answer.incomplete).toBe(true)
    expect(answer.soon.length).toBeGreaterThan(5)
    expect(answer.soon.at(-1)).toEqual(many[answer.soon.length - 1])

    const orders = Array.from({ length: 80 }, (_, i) => ({ ...order, id: i + 1 }))
    expect((await run(['restock', 'orders'], { 'GET /api/restock/purchase-orders': { orders } })).out).toContain('csak a legújabb beszerzések')
    // A product behind the cut can still be ordered with a quantity; the server checks the id.
    expect((await run(['restock', 'draft', 'p60=3'], { 'GET /api/restock': long })).out).toContain('nem fért bele')
    expect((await run(['restock', 'draft', 'p60'], { 'GET /api/restock': long })).exit).toBe(2)
  })

  // As in api/src/restock/paging.ts; `short`: the answer was cut to fewer rows than asked for.
  const paged = (count: number, short = 20) => {
    const many = Array.from({ length: count }, (_, i) => ({ ...row, id: `p${i + 1}`, name: `Termék ${i} ${'x'.repeat(60)}` }))
    const lists: Record<string, unknown[]> = { soon: many, reorder: many, dontReorder: [{ ...row, id: 'p9001' }], lowData: [] }
    const rest = { stores: [], dropshipped: 0, summary: { ...restock.summary, products: count, toOrder: count, soon: count }, stockConnected: false }
    return { many, route: ({ query }: { query?: Record<string, string> }) => {
      if (!query) return { ...rest, ...lists }
      const [all, offset, limit] = [lists[query['list']!]!, Number(query['offset']), Number(query['limit'])]
      const next = offset + limit
      return { ...rest, list: query['list'], total: all.length, limit, offset, nextOffset: next < all.length ? next : null, items: all.slice(offset, next).slice(0, short) }
    } }
  }

  it.each([20, 7])('reads a long list page by page (%i rows arrive at once)', async (short) => {
    const { many, route } = paged(45, short)
    const answer = JSON.parse((await run(['restock', '--json'], { 'GET /api/restock': route })).out)
    expect([answer.soon, answer.reorder, answer.dontReorder.length, answer.lowData]).toEqual([many, many, 1, []])
    for (const key of ['incomplete', 'items', 'offset', 'nextOffset', 'list']) expect(answer).not.toHaveProperty(key)
  })

  it('reads no more pages than it shows, or than the draft needs', async () => {
    const { route } = paged(45)
    const { out, calls } = await run(['restock'], { 'GET /api/restock': route })
    expect(calls.map((c) => c.query && `${c.query['list']} ${c.query['offset']}`)).toEqual([undefined, 'reorder 0', 'soon 0'])
    expect(out).toContain('… és még 25 sor: --limit 45')
    expect(out).not.toContain('HIÁNYOS')
    const draft = await run(['restock', 'draft', 'p30'], { 'GET /api/restock': route })
    expect([draft.exit, draft.calls.length]).toEqual([undefined, 3])
    expect((await run(['restock', 'draft', 'p9001=2'], { 'GET /api/restock': route })).out).not.toContain('nem fért bele')
    expect((await run(['restock', 'draft', 'p777=2'], { 'GET /api/restock': route })).exit).toBe(2)
  })

  it('asks a server without paging only once more, and stops at a page without rows or at the most calls', async () => {
    const old = paged(45).route({})
    const answer = await run(['restock', '--json'], { 'GET /api/restock': () => old })
    expect(answer.calls).toHaveLength(2)
    expect(JSON.parse(answer.out).incomplete).toBe(true)
    const empty = await run(['restock', '--json'], { 'GET /api/restock': paged(45, 0).route })
    expect(JSON.parse(empty.out)).toMatchObject({ incomplete: true, soon: [] })
    expect(empty.calls).toHaveLength(5)
    const huge = await run(['restock', '--json'], { 'GET /api/restock': paged(3000).route })
    expect(huge.calls).toHaveLength(51)
    expect(JSON.parse(huge.out).incomplete).toBe(true)
  })

  it('keeps what is readable of an order that is too long', async () => {
    const items = Array.from({ length: 120 }, (_, i) => ({ ...order.items[0], productName: `Ásó, "${i}" {x}` }))
    const { items: _, totalNet, missingCost, ...head } = order
    const long = { ...head, items, totalNet, missingCost }
    const list = { 'GET /api/restock/purchase-orders': { orders: [{ ...order, id: 10 }, long] } }
    const shown = (await run(['restock', 'orders'], list)).out
    for (const part of ['#10', '#9  Kert Kft.  piszkozat  2026-12-24', 'Túl hosszú', 'HIÁNYOS LISTA']) expect(shown).toContain(part)
    expect(JSON.parse((await run(['restock', 'orders', '--json'], list)).out)).toMatchObject({ incomplete: true, orders: [{ id: 10 }], cutOrder: head })
    const other = (await run(['restock', 'orders', '--status', 'received'], list)).out
    expect(other).not.toContain('#9')

    const { out, exit } = await run(draft, post({ orders: [long] }))
    expect([exit, JSON.parse(out)]).toEqual([undefined, { created: true, incomplete: true, orders: [], cutOrder: head }])
    const text = (await run(draft.slice(0, -1), post({ orders: [long] }))).out
    for (const part of ['létrejött', '#9  Kert Kft.', PAGE]) expect(text).toContain(part)
  })

  it.each([{ status: 403, ok: false, error: 'A write-scope token is required.' }, { error: 'This operation requires a write-scope token.', code: 'forbidden' }])('explains a read-only key: %j', async (body) => {
    const { exit, err, calls } = await run(draft, post(() => failed(body)))
    expect([exit, calls.length]).toEqual([1, 2])
    expect(JSON.parse(err)).toMatchObject({ status: 403, code: 'forbidden', error: expect.stringContaining('írási (write) jogú kulcs') })
  })

  it('repeats a create whose answer was lost once, with the same key', async () => {
    let n = 0
    const { exit, calls } = await run(draft, post(() => {
      if (!n++) throw new TypeError('fetch failed')
      return { orders: [order] }
    }))
    expect([exit, calls.length]).toEqual([undefined, 3])
    expect(calls[1]!.idempotencyKey).toBe(calls[2]!.idempotencyKey)
  })

  it('says that the outcome is uncertain when the repeat does not help either', async () => {
    const { exit, err, calls } = await run(draft, post(() => failed({ error: 'inside Haszno', code: 'internal_request_failed' })))
    expect([exit, calls.length]).toEqual([1, 3])
    expect(JSON.parse(err).error).toContain('bizonytalan')
  })

  it('does not repeat a refused create, and keeps its status and code', async () => {
    const { exit, err, calls } = await run(draft, post(() => failed({ status: 404, ok: false, data: { error: 'A termék nem található.', code: 'restock_product_not_found' } })))
    expect([exit, calls.length]).toEqual([1, 2])
    expect(JSON.parse(err)).toMatchObject({ status: 404, code: 'restock_product_not_found', error: 'A termék nem található.' })
  })

  it('does not call it done while it waits for the owner', async () => {
    const waiting = Response.json({ result: { content: [{ type: 'text', text: JSON.stringify({ pending: true, actionId: 77 }) }] } })
    const { exit, out, err, calls } = await run(draft, post(waiting))
    expect([exit, out, calls.length]).toEqual([1, '', 2])
    expect(JSON.parse(err)).toMatchObject({ code: 'approval_pending', error: expect.stringContaining('77') })
  })
})

describe('haszno orders late', () => {
  const alert = {
    id: 1, orderId: 55, externalId: 'EXT-1', supplierName: 'Kert Kft.', forwardedAt: new Date(Date.now() - 30.5 * 3_600_000).toISOString(),
    deadlineHours: 24, resolved: false, reroutedSupplierId: null,
  }

  it('shows how late each order is', async () => {
    const { out, calls } = await run(['orders', 'late'], { haszno_list_dispatch_delay_alerts: [alert] })
    expect(calls).toEqual([{ path: 'haszno_list_dispatch_delay_alerts', body: { status: 'open' } }])
    expect(out).toContain('6 órája késik')
    expect(out).toContain('haszno orders show 55')
  })

  it('has a clear empty state and a JSON answer', async () => {
    expect((await run(['orders', 'late'], { haszno_list_dispatch_delay_alerts: [] })).out).toContain('Nincs késő feladás')
    const { out, calls } = await run(['orders', 'late', '--all', '--json'], { haszno_list_dispatch_delay_alerts: [alert] })
    expect(calls[0]!.body).toEqual({ status: 'all' })
    expect(JSON.parse(out)).toEqual([alert])
  })

  it('reads every page: the paging comes in a second block after the rows', async () => {
    const page = (rows: unknown[], next?: number) => Response.json({ result: { content: [
      { type: 'text', text: JSON.stringify(rows) },
      { type: 'text', text: JSON.stringify({ total: 2, shown: 1, ...(next && { next: { tool: 'haszno_list_dispatch_delay_alerts', arguments: { offset: next } } }) }) },
    ] } })
    const { out, calls } = await run(['orders', 'late', '--json'], {
      haszno_list_dispatch_delay_alerts: ({ offset }: { offset?: number }) => (offset ? page([{ ...alert, id: 2 }]) : page([alert], 1)),
    })
    expect(JSON.parse(out).map((a: { id: number }) => a.id)).toEqual([1, 2])
    expect(calls.map((c) => c.body)).toEqual([{ status: 'open' }, { status: 'open', offset: 1 }])
  })
})

describe('haszno orders show', () => {
  const client = { orders: { list: async () => [] } }

  it('finds an order that is older than the list', async () => {
    const found = { id: 7, externalId: 'EXT-7', customerName: 'Teszt Vevő', address: '', status: 'shipped', trackingNumber: null, totalGross: 5000, events: [], createdAt: '2026-01-02T10:00:00Z', items: [{ productName: 'Ásó', productSku: 'A1', qty: 2, priceGross: 2500 }] }
    const { out, calls } = await run(['orders', 'show', '7', '--json'], { haszno_get_order: { order: found } }, client)
    expect(calls).toEqual([{ path: 'haszno_get_order', body: { orderId: 7 } }])
    expect(JSON.parse(out)).toMatchObject({ id: 7, status: 'shipped', items: [{ name: 'Ásó', sku: 'A1', qty: 2 }] })
  })

  it('says not_found only when the server knows no such order', async () => {
    const missing = Response.json({ result: { isError: true, content: [{ type: 'text', text: 'Error (404): Rendelés nem található' }] } })
    const { exit, err } = await run(['orders', 'show', '7'], { haszno_get_order: missing }, client)
    expect([exit, err]).toEqual([1, expect.stringContaining('nincs #7 rendelés')])
    const refused = Response.json({ result: { isError: true, content: [{ type: 'text', text: 'Error (403): Nincs jogod hozzá.' }] } })
    expect((await run(['orders', 'show', '7'], { haszno_get_order: refused }, client)).err).toContain('Nincs jogod hozzá.')
  })
})
