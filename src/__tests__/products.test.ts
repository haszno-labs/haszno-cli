/**
 * Unit tests for packages/cli/src/commands/products.ts
 *
 * All tests use a mocked HasznoClient — no network required.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as mcp from '../client/mcp.js'
import { Command } from 'commander'
import {
  cmdList,
  importPrices,
  cmdShow,
  cmdUpdate,
  cmdListing,
  cmdApplyPrices,
  cmdDescribe,
  cmdStats,
  cmdImpact,
  registerProductsCommands,
} from '../commands/products.js'
import { createClient } from '../client/index.js'
import type { HasznoClient, Product, Stats, Impact } from '../client/index.js'

// ── Fixtures ──────────────────────────────────────────────────────────────────

function mkProduct(overrides: Partial<Product> = {}): Product {
  return {
    id: 1,
    supplierId: 10,
    sku: 'AUTO-001',
    name: 'Autó alkatrész',
    costNet: 1000,
    stock: 5,
    rrpGross: 2500,
    marketMinGross: 1800,
    marketShop: 'autoalkatresz.hu',
    priceGross: 1950,
    listed: true,
    trendKeyword: null,
    trendKeywordEn: null,
    updatedAt: '2024-03-15T10:00:00Z',
    supplierName: 'Auto Kft.',
    current: { priceGross: 1950, marginNet: 591, marginPct: 59.1 },
    recommended: { priceGross: 1750, marginNet: 433, marginPct: 43.3 },
    ...overrides,
  }
}

const STATS: Stats = {
  products: 42,
  losing: 3,
  overMarket: 5,
  toFix: 8,
  orders: 11,
}

const IMPACT: Impact = {
  days: 30,
  extraProfit: 15000,
  baseline: 60000,
  pctGain: 25,
  orders: 20,
  autoForwardedOrders: 14,
}

function mkClient(overrides: Partial<Record<string, unknown>> = {}): HasznoClient {
  return {
    products: {
      list: vi.fn().mockResolvedValue([mkProduct()]),
      update: vi.fn().mockResolvedValue(mkProduct({ priceGross: 1750, marketMinGross: 1700, marketShop: 'uj.hu' })),
      setListing: vi.fn().mockResolvedValue(mkProduct({ listed: false })),
      applyPrices: vi.fn().mockResolvedValue({ changed: 2, total: 5 }),
      generateAiDescription: vi.fn().mockResolvedValue({ text: 'Kiváló minőségű alkatrész.' }),
    },
    stats: {
      get: vi.fn().mockResolvedValue(STATS),
      getImpact: vi.fn().mockResolvedValue(IMPACT),
    },
    ...overrides,
  } as unknown as HasznoClient
}

/** Capture console output lines during a test. */
function captureConsole() {
  const lines: string[] = []
  const errLines: string[] = []
  const logSpy = vi.spyOn(console, 'log').mockImplementation((...args) => {
    lines.push(args.map(String).join(' '))
  })
  const errSpy = vi.spyOn(process.stderr, 'write').mockImplementation(chunk => (errLines.push(String(chunk)), true))
  return {
    lines,
    errLines,
    restore: () => { logSpy.mockRestore(); errSpy.mockRestore() },
  }
}

// ── cmdList ───────────────────────────────────────────────────────────────────

describe('cmdList', () => {
  it('calls products.list with all=undefined by default', async () => {
    const client = mkClient()
    const cap = captureConsole()
    try {
      await cmdList(client, {})
      expect(client.products.list).toHaveBeenCalledWith({ all: undefined })
    } finally {
      cap.restore()
    }
  })

  it('passes all=true when --all is set', async () => {
    const client = mkClient()
    const cap = captureConsole()
    try {
      await cmdList(client, { all: true })
      expect(client.products.list).toHaveBeenCalledWith({ all: true })
    } finally {
      cap.restore()
    }
  })

  it('outputs JSON array when json=true', async () => {
    const client = mkClient()
    const cap = captureConsole()
    try {
      await cmdList(client, { json: true })
      expect(cap.lines).toHaveLength(1)
      const parsed = JSON.parse(cap.lines[0]!)
      expect(Array.isArray(parsed)).toBe(true)
      expect(parsed[0].sku).toBe('AUTO-001')
    } finally {
      cap.restore()
    }
  })

  it('filters losing products when --losing is set', async () => {
    const products = [
      mkProduct({ id: 1, current: { priceGross: 900, marginNet: -81, marginPct: -9 } }),
      mkProduct({ id: 2, current: { priceGross: 1950, marginNet: 591, marginPct: 59.1 } }),
    ]
    const client = mkClient()
    vi.mocked(client.products.list).mockResolvedValue(products)
    const cap = captureConsole()
    try {
      await cmdList(client, { losing: true, json: true })
      const parsed = JSON.parse(cap.lines[0]!)
      expect(parsed).toHaveLength(1)
      expect(parsed[0].id).toBe(1)
    } finally {
      cap.restore()
    }
  })

  it('filters over-market products when --over-market is set', async () => {
    const products = [
      mkProduct({ id: 1, priceGross: 2000, marketMinGross: 1800 }), // over market
      mkProduct({ id: 2, priceGross: 1600, marketMinGross: 1800 }), // under market
      mkProduct({ id: 3, marketMinGross: null }),                     // no market data
    ]
    const client = mkClient()
    vi.mocked(client.products.list).mockResolvedValue(products)
    const cap = captureConsole()
    try {
      await cmdList(client, { overMarket: true, json: true })
      const parsed = JSON.parse(cap.lines[0]!)
      expect(parsed).toHaveLength(1)
      expect(parsed[0].id).toBe(1)
    } finally {
      cap.restore()
    }
  })

  it('filters by --cats supplier name substring (case-insensitive)', async () => {
    const products = [
      mkProduct({ id: 1, supplierName: 'Auto Kft.' }),
      mkProduct({ id: 2, supplierName: 'Kert Zrt.' }),
      mkProduct({ id: 3, supplierName: 'Elektronika Kft.' }),
    ]
    const client = mkClient()
    vi.mocked(client.products.list).mockResolvedValue(products)
    const cap = captureConsole()
    try {
      await cmdList(client, { cats: 'auto,kert', json: true })
      const parsed = JSON.parse(cap.lines[0]!)
      expect(parsed).toHaveLength(2)
      const ids = parsed.map((p: Product) => p.id).sort()
      expect(ids).toEqual([1, 2])
    } finally {
      cap.restore()
    }
  })

  it('prints "Nincs találat." when filtered list is empty', async () => {
    const client = mkClient()
    vi.mocked(client.products.list).mockResolvedValue([])
    const cap = captureConsole()
    try {
      await cmdList(client, {})
      expect(cap.lines.some(l => l.includes('Nincs találat.'))).toBe(true)
    } finally {
      cap.restore()
    }
  })

  it('renders a human table with product count line', async () => {
    const client = mkClient()
    const cap = captureConsole()
    try {
      await cmdList(client, {})
      const output = cap.lines.join('\n')
      expect(output).toContain('AUTO-001')
      expect(output).toContain('Autó alkatrész')
      expect(output).toMatch(/1 termék/)
    } finally {
      cap.restore()
    }
  })
})

// ── cmdShow ───────────────────────────────────────────────────────────────────

describe('cmdShow', () => {
  afterEach(() => { process.exitCode = 0 })

  it('keeps terminal controls out of product details and CSV', async () => {
    const client = mkClient()
    vi.mocked(client.products.list).mockResolvedValue([mkProduct({ name: '\x1b[31mA\x9b' })])
    const cap = captureConsole()
    try {
      await cmdShow(client, 1, {})
      await cmdList(client, { csv: true })
      expect(cap.lines.join('')).not.toMatch(/[\x1b\x9b]/)
    } finally { cap.restore() }
  })

  it('prints product detail for a known ID', async () => {
    const client = mkClient()
    const cap = captureConsole()
    try {
      await cmdShow(client, 1, {})
      const output = cap.lines.join('\n')
      expect(output).toContain('AUTO-001')
      expect(output).toContain('Auto Kft.')
    } finally {
      cap.restore()
    }
  })

  it('outputs JSON when json=true', async () => {
    const client = mkClient()
    const cap = captureConsole()
    try {
      await cmdShow(client, 1, { json: true })
      const parsed = JSON.parse(cap.lines[0]!)
      expect(parsed.id).toBe(1)
      expect(parsed.sku).toBe('AUTO-001')
    } finally {
      cap.restore()
    }
  })

  it('sets exitCode=1 and logs error for unknown ID', async () => {
    const client = mkClient()
    const cap = captureConsole()
    const prevCode = process.exitCode
    try {
      await cmdShow(client, 999, {})
      expect(cap.errLines.some(l => l.includes('999'))).toBe(true)
      expect(process.exitCode).toBe(1)
    } finally {
      cap.restore()
      process.exitCode = prevCode as number | undefined
    }
  })

  it('calls products.list with all=true to include unlisted products', async () => {
    const client = mkClient()
    const cap = captureConsole()
    try {
      await cmdShow(client, 1, {})
      expect(client.products.list).toHaveBeenCalledWith({ all: true })
    } finally {
      cap.restore()
    }
  })
})

// ── cmdUpdate ─────────────────────────────────────────────────────────────────

describe('cmdUpdate', () => {
  afterEach(() => { process.exitCode = 0 })

  it('calls products.update with numeric priceGross', async () => {
    const client = mkClient()
    const cap = captureConsole()
    try {
      await cmdUpdate(client, 1, { price: '1750', yes: true })
      expect(client.products.update).toHaveBeenCalledWith(1, { priceGross: 1750 })
    } finally {
      cap.restore()
    }
  })

  it('calls products.update with marketMinGross=null when "null" passed', async () => {
    const client = mkClient()
    const cap = captureConsole()
    try {
      await cmdUpdate(client, 1, { marketMin: 'null', yes: true })
      expect(client.products.update).toHaveBeenCalledWith(1, { marketMinGross: null })
    } finally {
      cap.restore()
    }
  })

  it('calls products.update with marketShop', async () => {
    const client = mkClient()
    const cap = captureConsole()
    try {
      await cmdUpdate(client, 1, { marketShop: 'valami.hu', yes: true })
      expect(client.products.update).toHaveBeenCalledWith(1, { marketShop: 'valami.hu' })
    } finally {
      cap.restore()
    }
  })

  it('sets exitCode=2 when no field supplied', async () => {
    const client = mkClient()
    const cap = captureConsole()
    const prevCode = process.exitCode
    try {
      await cmdUpdate(client, 1, { yes: true })
      expect(process.exitCode).toBe(2)
      expect(client.products.update).not.toHaveBeenCalled()
    } finally {
      cap.restore()
      process.exitCode = prevCode as number | undefined
    }
  })

  it('aborts without calling update when confirm resolves false', async () => {
    const client = mkClient()
    const cap = captureConsole()
    try {
      await cmdUpdate(client, 1, { price: '1750', confirm: () => Promise.resolve(false) })
      expect(client.products.update).not.toHaveBeenCalled()
      expect(cap.lines.some(l => l.includes('Megszakítva.'))).toBe(true)
    } finally {
      cap.restore()
    }
  })

  it('outputs JSON on success when json=true', async () => {
    const client = mkClient()
    const cap = captureConsole()
    try {
      await cmdUpdate(client, 1, { price: '1750', yes: true, json: true })
      const parsed = JSON.parse(cap.lines[0]!)
      expect(parsed.id).toBe(1)
    } finally {
      cap.restore()
    }
  })
})

// ── cmdListing ────────────────────────────────────────────────────────────────

describe('cmdListing', () => {
  afterEach(() => { process.exitCode = 0 })

  it('calls setListing with listed=false when --off', async () => {
    const client = mkClient()
    const cap = captureConsole()
    try {
      await cmdListing(client, 1, { off: true, yes: true })
      expect(client.products.setListing).toHaveBeenCalledWith(1, { listed: false })
    } finally {
      cap.restore()
    }
  })

  it('calls setListing with listed=true when --on', async () => {
    const client = mkClient()
    vi.mocked(client.products.setListing).mockResolvedValue(mkProduct({ listed: true }))
    const cap = captureConsole()
    try {
      await cmdListing(client, 1, { on: true, yes: true })
      expect(client.products.setListing).toHaveBeenCalledWith(1, { listed: true })
    } finally {
      cap.restore()
    }
  })

  it('sets exitCode=2 when neither --on nor --off given', async () => {
    const client = mkClient()
    const cap = captureConsole()
    const prevCode = process.exitCode
    try {
      await cmdListing(client, 1, { yes: true })
      expect(process.exitCode).toBe(2)
      expect(client.products.setListing).not.toHaveBeenCalled()
    } finally {
      cap.restore()
      process.exitCode = prevCode as number | undefined
    }
  })

  it('aborts when confirm resolves false', async () => {
    const client = mkClient()
    const cap = captureConsole()
    try {
      await cmdListing(client, 1, { off: true, confirm: () => Promise.resolve(false) })
      expect(client.products.setListing).not.toHaveBeenCalled()
    } finally {
      cap.restore()
    }
  })

  it('outputs JSON when json=true', async () => {
    const client = mkClient()
    const cap = captureConsole()
    try {
      await cmdListing(client, 1, { off: true, yes: true, json: true })
      const parsed = JSON.parse(cap.lines[0]!)
      expect(parsed.listed).toBe(false)
    } finally {
      cap.restore()
    }
  })
})

// ── cmdApplyPrices ────────────────────────────────────────────────────────────

describe('shop-token price plan commands', () => {
  const operationId = 'bca7ca30-e5a7-4c16-87e0-ebc5324fe030'
  const plan = {
    operationId, status: 'preview', shopId: 7, total: 1, expiresAt: '2026-12-01T10:00:00Z', appliedAt: null,
    changes: [{ productId: 12, oldPriceGross: 15000, newPriceGross: 12000 }],
  }
  const receipt = { ...plan, status: 'applied', appliedAt: '2026-12-01T09:50:00Z' }

  function runWith(fetch: typeof globalThis.fetch) {
    return (args: string[], json = true) => {
      const program = new Command().option('--json').exitOverride()
      registerProductsCommands(program, createClient({ baseUrl: 'https://pricing.example', apiKey: 'haszno_fixture_token', fetch }))
      return program.parseAsync([...(json ? ['--json'] : []), 'products', ...args], { from: 'user' })
    }
  }

  it('uses the same preview, approval and status JSON as the public API', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json(plan, { status: 201 }))
      .mockResolvedValueOnce(Response.json(receipt))
      .mockResolvedValueOnce(Response.json(receipt))
    const run = runWith(fetch)
    const cap = captureConsole()
    try {
      await run(['price-plan', '--ids', '12'])
      await run(['price-apply', operationId, '--yes'])
      await run(['price-status', operationId])
      expect(cap.lines.map(line => JSON.parse(line))).toEqual([plan, receipt, receipt])
      expect(fetch.mock.calls.map(([url, opts]) => [String(url), opts?.method, opts?.body])).toEqual([
        ['https://pricing.example/api/agent/price-plans', 'POST', '{"ids":[12]}'],
        [`https://pricing.example/api/agent/price-plans/${operationId}/apply`, 'POST', '{"confirm":true}'],
        [`https://pricing.example/api/agent/price-plans/${operationId}`, 'GET', undefined],
      ])
    } finally { cap.restore() }
  })

  it('displays the actual apply time for a receipt, not the preview expiration', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json(receipt))
    const cap = captureConsole()
    try {
      await runWith(fetch)(['price-status', operationId], false)
      expect(cap.lines.join(' ')).toContain(`Alkalmazva: ${receipt.appliedAt}`)
      expect(cap.lines.join(' ')).not.toContain(receipt.expiresAt)
    } finally { cap.restore() }
  })

  it('never sends approval without --yes or blindly retries a failed approval request', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValue(new Error('timeout'))
    const run = runWith(fetch)
    const cap = captureConsole()
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('test exit') })
    try {
      for (const args of [
        ['price-apply', operationId],
        ['price-apply', 'wrong-id', '--yes'],
        ['price-plan', '--ids', '1', '--supplier', '2'],
        ['price-plan', '--ids', '0'],
        ['price-plan', '--ids', '2147483648'],
        ['price-plan', '--ids', '1,'],
        ['price-plan', '--ids', Array(201).fill('1').join(',')],
      ]) {
        await expect(run(args)).rejects.toThrow('test exit')
        expect(exit).toHaveBeenLastCalledWith(2)
      }
      expect(fetch).not.toHaveBeenCalled()
      await expect(run(['price-apply', operationId, '--yes'])).rejects.toThrow('test exit')
      expect(exit).toHaveBeenLastCalledWith(1)
      expect(fetch).toHaveBeenCalledTimes(1)
      expect(cap.errLines.join('')).toContain(`haszno products price-status ${operationId}`)
    } finally { exit.mockRestore(); cap.restore() }
  })
})

describe('cmdApplyPrices', () => {
  it('calls applyPrices with no body when --ids not given', async () => {
    const client = mkClient()
    const cap = captureConsole()
    try {
      await cmdApplyPrices(client, { yes: true })
      expect(client.products.applyPrices).toHaveBeenCalledWith(undefined)
    } finally {
      cap.restore()
    }
  })

  it('calls applyPrices with ids parsed from comma-separated string', async () => {
    const client = mkClient()
    const cap = captureConsole()
    try {
      await cmdApplyPrices(client, { ids: '12,34, 56', yes: true })
      expect(client.products.applyPrices).toHaveBeenCalledWith({ ids: [12, 34, 56] })
    } finally {
      cap.restore()
    }
  })

  it('aborts when confirm resolves false', async () => {
    const client = mkClient()
    const cap = captureConsole()
    try {
      await cmdApplyPrices(client, { confirm: () => Promise.resolve(false) })
      expect(client.products.applyPrices).not.toHaveBeenCalled()
    } finally {
      cap.restore()
    }
  })

  it('prints change summary in human mode', async () => {
    const client = mkClient()
    const cap = captureConsole()
    try {
      await cmdApplyPrices(client, { yes: true })
      expect(cap.lines.some(l => l.includes('2/5'))).toBe(true)
    } finally {
      cap.restore()
    }
  })

  it('outputs JSON when json=true', async () => {
    const client = mkClient()
    const cap = captureConsole()
    try {
      await cmdApplyPrices(client, { yes: true, json: true })
      const parsed = JSON.parse(cap.lines[0]!)
      expect(parsed.changed).toBe(2)
      expect(parsed.total).toBe(5)
    } finally {
      cap.restore()
    }
  })
})

// ── cmdDescribe ───────────────────────────────────────────────────────────────

describe('cmdDescribe', () => {
  it('calls generateAiDescription with the given id', async () => {
    const client = mkClient()
    const cap = captureConsole()
    try {
      await cmdDescribe(client, 7, { yes: true })
      expect(client.products.generateAiDescription).toHaveBeenCalledWith(7)
    } finally {
      cap.restore()
    }
  })

  it('prints the generated text in human mode', async () => {
    const client = mkClient()
    const cap = captureConsole()
    try {
      await cmdDescribe(client, 7, { yes: true })
      expect(cap.lines.some(l => l.includes('Kiváló'))).toBe(true)
    } finally {
      cap.restore()
    }
  })

  it('aborts when confirm resolves false', async () => {
    const client = mkClient()
    const cap = captureConsole()
    try {
      await cmdDescribe(client, 7, { confirm: () => Promise.resolve(false) })
      expect(client.products.generateAiDescription).not.toHaveBeenCalled()
    } finally {
      cap.restore()
    }
  })

  it('outputs JSON when json=true', async () => {
    const client = mkClient()
    const cap = captureConsole()
    try {
      await cmdDescribe(client, 7, { yes: true, json: true })
      const parsed = JSON.parse(cap.lines[0]!)
      expect(parsed.text).toBeTruthy()
    } finally {
      cap.restore()
    }
  })
})

// ── cmdStats ──────────────────────────────────────────────────────────────────

describe('cmdStats', () => {
  it('calls stats.get()', async () => {
    const client = mkClient()
    const cap = captureConsole()
    try {
      await cmdStats(client, {})
      expect(client.stats.get).toHaveBeenCalled()
    } finally {
      cap.restore()
    }
  })

  it('prints all five stat lines in human mode', async () => {
    const client = mkClient()
    const cap = captureConsole()
    try {
      await cmdStats(client, {})
      const output = cap.lines.join('\n')
      expect(output).toContain('42')   // products
      expect(output).toContain('3')    // losing
      expect(output).toContain('5')    // overMarket
    } finally {
      cap.restore()
    }
  })

  it('outputs JSON when json=true', async () => {
    const client = mkClient()
    const cap = captureConsole()
    try {
      await cmdStats(client, { json: true })
      const parsed = JSON.parse(cap.lines[0]!)
      expect(parsed.products).toBe(42)
      expect(parsed.losing).toBe(3)
    } finally {
      cap.restore()
    }
  })
})

// ── cmdImpact ─────────────────────────────────────────────────────────────────

describe('cmdImpact', () => {
  it('calls stats.getImpact with no params when --days not given', async () => {
    const client = mkClient()
    const cap = captureConsole()
    try {
      await cmdImpact(client, {})
      expect(client.stats.getImpact).toHaveBeenCalledWith(undefined)
    } finally {
      cap.restore()
    }
  })

  it('passes days param when --days is provided', async () => {
    const client = mkClient()
    const cap = captureConsole()
    try {
      await cmdImpact(client, { days: '7' })
      expect(client.stats.getImpact).toHaveBeenCalledWith({ days: 7 })
    } finally {
      cap.restore()
    }
  })

  it('prints Haszon-mérő header in human mode', async () => {
    const client = mkClient()
    const cap = captureConsole()
    try {
      await cmdImpact(client, {})
      expect(cap.lines.some(l => l.includes('Haszon-mérő'))).toBe(true)
    } finally {
      cap.restore()
    }
  })

  it('outputs JSON when json=true', async () => {
    const client = mkClient()
    const cap = captureConsole()
    try {
      await cmdImpact(client, { json: true })
      const parsed = JSON.parse(cap.lines[0]!)
      expect(parsed.days).toBe(30)
      expect(parsed.extraProfit).toBe(15000)
      expect(parsed.pctGain).toBe(25)
    } finally {
      cap.restore()
    }
  })
})

describe('CSV prices', () => {
  const products = [mkProduct({ name: '=a;"b"\nc' }), mkProduct({ id: 2 })]
  const client = mkClient({ products: { list: async () => products } })
  const call = vi.fn<typeof mcp.callMcpBlocks>()
  const exitCode = process.exitCode
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(mcp, 'listMcpTools').mockResolvedValue([{
      name: 'haszno_catalog_bulk_edit_products',
      inputSchema: { properties: { confirm: {}, productIds: { type: 'array' }, priceGross: {} } },
    }])
    vi.spyOn(mcp, 'callMcpBlocks').mockImplementation(call.mockReset())
  })
  afterEach(() => {
    process.exitCode = exitCode
    vi.restoreAllMocks()
  })

  it('reimports the export without even requesting a preview', async () => {
    await cmdList(client, { csv: true })
    await importPrices(client, vi.mocked(console.log).mock.calls[0]![0], { yes: true })
    expect(mcp.listMcpTools).not.toHaveBeenCalled()
  })

  it.each(['1;10\n01;11', '9;10', '1;2,345', '1;80000000000000.01', '1;80000000000000.13', '1;'])('rejects invalid rows %s', async row => {
    await expect(importPrices(client, 'id;priceGross\n' + row, { yes: true })).rejects.toThrow('sor')
    expect(call).not.toHaveBeenCalled()
  })

  it('only previews by default and sends decimal prices', async () => {
    call.mockResolvedValue(['{"preview":true}'])
    await importPrices(client, '\uFEFFid,priceGross\n1,"2000,50"', {})
    expect(call.mock.calls.map(c => c[1])).toEqual([{ productIds: [1], priceGross: 2000.5, confirm: false }])
  })

  const file = 'id;priceGross\n1;10,50\n2;12'
  it('rejects conflicting shop selections before opening the file', async () => {
    const program = new Command().option('--api-url <url>')
    registerProductsCommands(program, client, { baseUrl: 'first' })
    vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('exit') })
    await expect(program.parseAsync(['--api-url', 'first', '--api-url', 'second', 'products', 'import-prices', 'missing', '--yes'],
      { from: 'user' })).rejects.toThrow('exit')
    expect(exit).toHaveBeenCalledWith(2)
    expect(call).not.toHaveBeenCalled()
  })

  it('stays with the shop it began with when the login changes meanwhile', async () => {
    for (const name of ['HASZNO_API_TOKEN', 'HASZNO_API_KEY', 'ARFUTAR_API_KEY', 'HASZNO_API_URL']) vi.stubEnv(name, '')
    const dir = mkdtempSync(join(tmpdir(), 'haszno-'))
    const path = join(dir, 'prices.csv')
    writeFileSync(path, 'id;priceGross\n1;10')
    let shop = 0
    const readConfig = () => ({ apiKey: `haszno_shop_${++shop}` })
    const keys: unknown[] = []
    const fetch = vi.fn<typeof globalThis.fetch>(async (_, init) => {
      keys.push(new Headers(init?.headers).get('Authorization'))
      return Response.json([mkProduct()])
    })
    call.mockImplementation(async (_, args) => [args.confirm ? '{"ok":true}' : '{"preview":true}'])
    try {
      const program = new Command()
      registerProductsCommands(program, client, { fetch, readConfig })
      await program.parseAsync(['products', 'import-prices', path, '--yes'], { from: 'user' })
      expect(keys).toEqual(['Bearer haszno_shop_1'])
      expect(call.mock.calls.map(c => c[2]?.apiKey)).toEqual(['haszno_shop_1', 'haszno_shop_1'])
    } finally {
      vi.unstubAllEnvs()
      rmSync(dir, { recursive: true })
    }
  })

  it('names nobody when the product list or the tool list is refused', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'haszno-'))
    const path = join(dir, 'prices.csv')
    writeFileSync(path, 'id;priceGross\n1;10')
    const write = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('exit') })
    const said = 'Kérdezd: anna@example.com, +36 30 123 4567'
    vi.mocked(mcp.listMcpTools).mockRejectedValueOnce(new Error(said))
    try {
      for (const answer of [() => Response.json({ error: said }, { status: 400 }), () => Response.json([mkProduct()])]) {
        const program = new Command()
        registerProductsCommands(program, client, { apiKey: 'k', fetch: async () => answer(), readConfig: () => ({ apiKey: 'k' }) })
        // The same key on both sides, as the program's own start gives it.
        program.setOptionValue('apiKey', 'k')
        await expect(program.parseAsync(['products', 'import-prices', path], { from: 'user' })).rejects.toThrow('exit')
      }
      expect(write).toHaveBeenCalledTimes(2)
      for (const [line] of write.mock.calls) expect(line).toMatch(/Kérdezd: \*\*\*,? \*\*\*/)
    } finally {
      rmSync(dir, { recursive: true })
    }
  })

  it('does not begin signed out, when a login meanwhile would choose the shop', async () => {
    for (const name of ['HASZNO_API_TOKEN', 'HASZNO_API_KEY', 'ARFUTAR_API_KEY', 'HASZNO_BASIC', 'ARFUTAR_BASIC']) vi.stubEnv(name, '')
    vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('exit') })
    const program = new Command()
    registerProductsCommands(program, client, { readConfig: () => ({}) })
    await expect(program.parseAsync(['products', 'import-prices', 'missing', '--yes'], { from: 'user' })).rejects.toThrow('exit')
    vi.unstubAllEnvs()
    expect(exit).toHaveBeenCalledWith(1)
    expect(call).not.toHaveBeenCalled()
  })

  it('does not take the token of a later login when it began with a user name', async () => {
    await importPrices(client, 'id;priceGross\n1;10', { yes: true, json: true, basicAuth: 'a:b' })
    for (const [, , opts] of call.mock.calls) expect(opts?.basicAuth).toBe('a:b')
    expect(call).toHaveBeenCalled()
  })

  it('does not call a write saved that changed no product', async () => {
    call.mockResolvedValueOnce(['{"preview":true}']).mockResolvedValue(['{"ok":true,"updated":0}'])
    await importPrices(client, 'id;priceGross\n1;10', { yes: true, json: true })
    expect(JSON.parse(vi.mocked(console.log).mock.calls[0]![0]).saved).toEqual([])
    expect(process.exitCode).toBe(1)
  })

  it('refuses guessed aliases before preview', async () => {
    vi.mocked(mcp.listMcpTools).mockResolvedValue([{ name: 'haszno_catalog_bulk_edit_products',
      inputSchema: { properties: { confirm: {}, ids: {}, priceGross: {} } } }])
    await expect(importPrices(client, file, { yes: true })).rejects.toThrow()
    expect(call).not.toHaveBeenCalled()
  })

  it('checks every row before applying', async () => {
    call.mockImplementation(async (_, args) => [args.confirm ? '{"ok":true}' : '{"dryRun":true}'])
    await importPrices(client, file, { yes: true, json: true })
    expect(call.mock.calls.map(c => c[1])).toEqual([false, true].flatMap(confirm => [
      { productIds: [1], priceGross: 10.5, confirm }, { productIds: [2], priceGross: 12, confirm },
    ]))
    expect(JSON.parse(vi.mocked(console.log).mock.calls[0]![0]).saved).toEqual([1, 2])
  })

  it('tells apart what still waits for an approval', async () => {
    call.mockImplementation(async (_, args) => [args.confirm ? '{"ok":true,"pending":true,"actionId":42}' : '{"preview":true}'])
    await importPrices(client, file, { yes: true, json: true })
    expect(JSON.parse(vi.mocked(console.log).mock.calls[0]![0])).toMatchObject({ saved: [], pending: [1, 2], errors: [] })
  })

  it('takes back its own export of an article number with an invisible character', async () => {
    const odd = mkClient({ products: { list: async () => [mkProduct({ sku: 'A\u200bB' })] } })
    await cmdList(odd, { csv: true })
    await importPrices(odd, vi.mocked(console.log).mock.calls[0]![0], { yes: true })
    expect(vi.mocked(console.log).mock.lastCall![0]).toBe('Nincs árváltozás.')
  })

  it('refuses a file whose article number belongs to another product', async () => {
    await expect(importPrices(client, 'id;sku;priceGross\n1;OTHER;10', { yes: true })).rejects.toThrow('cikkszám')
    expect(call).not.toHaveBeenCalled()
  })

  it('stops without claiming success on an unknown write result', async () => {
    call.mockResolvedValueOnce(['{"preview":true}']).mockResolvedValueOnce(['{"preview":true}']).mockResolvedValue(['{}'])
    await importPrices(client, file, { yes: true, json: true })
    expect(call).toHaveBeenCalledTimes(3)
    expect(JSON.parse(vi.mocked(console.log).mock.calls[0]![0]).saved).toEqual([])
    expect(process.exitCode).toBe(1)
  })

  it('reports the floor refusal by line and stops all writes', async () => {
    call.mockResolvedValueOnce(['{"preview":true}']).mockRejectedValueOnce(new Error('árpadló, kérdezd: anna@example.com, +36 30 123 4567'))
    await importPrices(client, file, { yes: true, json: true })
    expect(call.mock.calls.map(c => c[1].confirm)).toEqual([false, false])
    expect(vi.mocked(console.log).mock.calls[0]![0]).toMatch(/3. sor.*árpadló/)
    expect(vi.mocked(console.log).mock.calls[0]![0]).not.toMatch(/anna|4567/)
    expect(process.exitCode).toBe(1)
  })
})
