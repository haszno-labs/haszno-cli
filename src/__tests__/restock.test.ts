import { Command } from 'commander'
import { describe, expect, it, vi } from 'vitest'
import type { HasznoClient } from '../client/index.js'
import { registerOrdersCommands } from '../commands/orders.js'
import { registerRestockCommands } from '../commands/restock.js'

async function run(args: string[], routes: Record<string, unknown>) {
  const calls: { method: string; path: string; body?: unknown }[] = []
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const url = new URL(String(input))
    const method = init?.method ?? 'GET'
    calls.push({ method, path: url.pathname + url.search, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) })
    return Response.json(routes[`${method} ${url.pathname}`])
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
    registerOrdersCommands(program, {} as HasznoClient, { httpOpts })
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
    expect(calls.at(-1)).toEqual({ method: 'POST', path: '/api/restock/purchase-orders', body: { items: [{ id: 'p1', quantity: 12 }] } })
    expect(out).toContain('Létrejött 1 piszkozat')
  })

  it.each([['p2'], ['p1=0'], ['p1=1.5'], ['s3:a=b']])('refuses %s before anything is written', async (item) => {
    const { exit, calls } = await run(['restock', 'draft', item, '--yes'], { 'GET /api/restock': restock })
    expect([exit, calls.map((c) => c.method)]).toEqual([2, ['GET']])
  })
})

describe('haszno orders late', () => {
  const alert = {
    id: 1, orderId: 55, externalId: 'EXT-1', supplierName: 'Kert Kft.', forwardedAt: new Date(Date.now() - 30.5 * 3_600_000).toISOString(),
    deadlineHours: 24, resolved: false, reroutedSupplierId: null,
  }

  it('shows how late each order is', async () => {
    const { out, calls } = await run(['orders', 'late'], { 'GET /api/orders/dispatch-delay/alerts': [alert] })
    expect(calls[0]!.path).toBe('/api/orders/dispatch-delay/alerts')
    expect(out).toContain('6 órája késik')
    expect(out).toContain('haszno orders show 55')
  })

  it('has a clear empty state and a JSON answer', async () => {
    expect((await run(['orders', 'late'], { 'GET /api/orders/dispatch-delay/alerts': [] })).out).toContain('Nincs késő feladás')
    const { out, calls } = await run(['orders', 'late', '--all', '--json'], { 'GET /api/orders/dispatch-delay/alerts': [alert] })
    expect(calls[0]!.path).toBe('/api/orders/dispatch-delay/alerts?all=1')
    expect(JSON.parse(out)).toEqual([alert])
  })
})
