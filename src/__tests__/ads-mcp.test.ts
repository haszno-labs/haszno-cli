/**
 * Tests for src/commands/ads-mcp.ts — SDK in-memory transport, mocked fetch, mocked gcloud, mocked Haszno client.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import type { HasznoClient } from '../client/index.js'

vi.mock('node:child_process', () => ({
  execFile: vi.fn((_cmd: string, _args: string[], _opts: unknown, cb: (e: Error | null, out: string) => void) => cb(null, '')),
}))

import { createAdsMcpServer, READ_TOOLS, WRITE_TOOLS } from '../commands/ads-mcp.js'

const SECRET = 'ya29.MCP-SECRET-TOKEN'
const savedEnv = { ...process.env }

let tmp: string
let fetchMock: ReturnType<typeof vi.fn>
let budgetMicros = '1000000000'
let budgetShared = false
let budgetIsTotal = false
let adsClient: Record<'listConversions' | 'pushSpend' | 'recordUploaded' | 'listAdjustments' | 'recordAdjusted', ReturnType<typeof vi.fn>>
let client: Client

const WRITE_URL = /:(mutate|uploadClickConversions|uploadConversionAdjustments)$|campaigns:mutate|campaignBudgets:mutate|campaignCriteria:mutate/

function respond(query: string): unknown {
  if (/campaign_budget\.explicitly_shared/.test(query)) return [{ results: [{ campaignBudget: { id: '55', ...(!budgetIsTotal && { amountMicros: budgetMicros }), explicitlyShared: budgetShared } }] }]
  if (/FROM campaign WHERE campaign_budget\.id/.test(query)) return [{ results: [{ campaign: { id: '7', name: 'A' } }, { campaign: { id: '8', name: 'B' } }] }]
  if (/campaign_budget\.id FROM campaign WHERE campaign\.id/.test(query)) return [{ results: [{ campaign: { id: '7' }, campaignBudget: { id: '55' } }] }]
  if (/FROM campaign_criterion/.test(query)) return [{ results: [] }]
  if (/FROM shopping_performance_view/.test(query)) return [{ results: [{ segments: { productItemId: 'sku1' }, metrics: { costMicros: '5000000', clicks: '3', impressions: '10' } }] }]
  if (/FROM conversion_action/.test(query)) return [{ results: [{ conversionAction: { id: '1' } }] }]
  if (/currency_code FROM customer$/.test(query)) return [{ results: [{ customer: { currencyCode: 'HUF' } }] }]
  if (/FROM customer$/.test(query)) return [{ results: [{ customer: { id: '1234567890', descriptiveName: 'Shop', currencyCode: 'HUF' } }] }]
  if (/FROM campaign_budget/.test(query)) return [{ results: [] }]
  if (/FROM campaign /.test(query)) return [{ results: [{ campaign: { id: '7', name: 'A', status: 'ENABLED', advertisingChannelType: 'SEARCH' }, campaignBudget: { id: '55', amountMicros: budgetMicros }, metrics: { costMicros: '2000000', conversions: 0, clicks: 4, impressions: 40 } }] }]
  return [{ results: [{ x: 1 }] }]
}

beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'haszno-ads-mcp-'))
  process.env['XDG_CONFIG_HOME'] = tmp
  process.env['GOOGLE_ADS_TOKEN'] = SECRET
  process.env['GOOGLE_ADS_CUSTOMER_ID'] = '123-456-7890'
  delete process.env['GOOGLE_ADS_LOGIN_CUSTOMER_ID']
  process.env['HASZNO_ADS_MAX_DAILY_BUDGET'] = '100000'
  budgetIsTotal = false
  budgetMicros = '1000000000'
  budgetShared = false
  fetchMock = vi.fn(async (_url: string, init?: { body?: string }) => {
    const query = init?.body ? (JSON.parse(init.body) as { query?: string }).query : undefined
    return new Response(JSON.stringify(query !== undefined ? respond(query) : {}), { status: 200 })
  })
  vi.stubGlobal('fetch', fetchMock)
  adsClient = {
    listConversions: vi.fn(() => Promise.resolve({ conversions: [{ orderId: 1, gclid: 'g1', conversionDateTime: '2026-12-01T10:00:00Z', valueHuf: 1000 }], skipped: { noProfit: 0, cancelled: 0 } })),
    pushSpend: vi.fn(() => Promise.resolve({ inserted: 1, updated: 0, unknownSkus: [] })),
    recordUploaded: vi.fn((items: unknown[]) => Promise.resolve({ recorded: items.length, unknownOrderIds: [] })),
    listAdjustments: vi.fn(() => Promise.resolve({ adjustments: [{ orderId: 1, type: 'RETRACTION', gclid: 'g1', conversionDateTime: '2026-12-01T10:00:00Z' }] })),
    recordAdjusted: vi.fn((items: unknown[]) => Promise.resolve({ recorded: items.length, unknownOrderIds: [] })),
  }
  const hasznoClient = { products: { list: vi.fn(() => Promise.resolve([{ id: 1, sku: 'SKU1', listed: true, stock: 1, supplierName: 'S', name: 'P', priceGross: 100, current: { marginPct: 30 } }])) }, ads: adsClient } as unknown as HasznoClient
  const server = createAdsMcpServer(hasznoClient, '0.14.0')
  const [a, b] = InMemoryTransport.createLinkedPair()
  client = new Client({ name: 'test', version: '1' })
  await Promise.all([server.connect(a), client.connect(b)])
})

afterEach(async () => {
  await client.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  for (const k of Object.keys(process.env)) if (!(k in savedEnv)) delete process.env[k]
  Object.assign(process.env, savedEnv)
  fs.rmSync(tmp, { recursive: true, force: true })
})

async function call(name: string, args: Record<string, unknown> = {}) {
  const res = await client.callTool({ name, arguments: args })
  const text = (res.content as Array<{ type: string; text: string }>)[0]!.text
  return { isError: res.isError === true, data: JSON.parse(text) as any, text }
}

const writeCalls = () => fetchMock.mock.calls.filter(([url]) => WRITE_URL.test(String(url)))
const haszno = () => [adsClient.pushSpend, adsClient.recordUploaded, adsClient.recordAdjusted].flatMap((f) => f.mock.calls)

describe('tool list', () => {
  it('lists exactly the contract tools with the right annotations', async () => {
    const { tools } = await client.listTools()
    expect(tools.map((t) => t.name).sort()).toEqual([...READ_TOOLS, ...WRITE_TOOLS].sort())
    expect(READ_TOOLS).toEqual(['ads_status', 'ads_account', 'ads_report', 'ads_campaigns_list', 'ads_campaigns_performance', 'ads_keywords_performance', 'ads_query', 'ads_context_preview'])
    expect(WRITE_TOOLS).toEqual(['ads_campaign_pause', 'ads_campaign_enable', 'ads_budget_update', 'ads_negative_keywords_add', 'ads_sync_spend', 'ads_conversions_upload', 'ads_conversions_adjust'])
    for (const t of tools) {
      if ((READ_TOOLS as readonly string[]).includes(t.name)) expect(t.annotations).toEqual({ readOnlyHint: true })
      else expect(t.annotations).toEqual({ readOnlyHint: false, destructiveHint: true })
    }
    for (const n of ['campaigns_create', 'skills_install', 'setup', 'context_write']) expect(tools.some((t) => t.name.includes(n))).toBe(false)
  })
})

describe('read tools', () => {
  it('ads_query rejects non-SELECT without calling Google', async () => {
    for (const q of ['mutate stuff', 'DELETE FROM campaign', '  ', 'UPDATE campaign']) {
      const r = await call('ads_query', { gaql: q })
      expect(r.isError).toBe(true)
      expect(r.data.error).toBe('invalid_input')
    }
    expect(fetchMock).not.toHaveBeenCalled()
    const ok = await call('ads_query', { gaql: '  select campaign.id FROM campaign' })
    expect(ok.isError).toBe(false)
    expect(ok.data.rows).toBeInstanceOf(Array)
  })

  it('ads_query caps rows at 1000', async () => {
    fetchMock.mockImplementationOnce(async () => new Response(JSON.stringify([{ results: Array.from({ length: 1200 }, (_, i) => ({ i })) }]), { status: 200 }))
    const r = await call('ads_query', { gaql: 'SELECT x FROM y' })
    expect(r.data.rows).toHaveLength(1000)
    expect(r.data.truncated).toBe(true)
    expect(r.data.returned).toBe(1000)
    const sent = JSON.parse(String((fetchMock.mock.calls.at(-1)![1] as RequestInit).body)).query as string
    expect(sent).toBe('SELECT x FROM y LIMIT 1001')
  })

  it('ads_query puts LIMIT before PARAMETERS', async () => {
    await call('ads_query', { gaql: 'SELECT x FROM y PARAMETERS include_drafts=true' })
    const sent = JSON.parse(String((fetchMock.mock.calls.at(-1)![1] as RequestInit).body)).query as string
    expect(sent).toBe('SELECT x FROM y LIMIT 1001 PARAMETERS include_drafts=true')
  })

  it('ads_query keeps an explicit LIMIT', async () => {
    await call('ads_query', { gaql: 'SELECT x FROM y LIMIT 5' })
    const sent = JSON.parse(String((fetchMock.mock.calls.at(-1)![1] as RequestInit).body)).query as string
    expect(sent).toBe('SELECT x FROM y LIMIT 5')
  })

  it('a negative keyword with a comma is rejected, not split', async () => {
    const r = await call('ads_negative_keywords_add', { campaignId: '7', keywords: ['olcsó, használt'] })
    expect(r.isError).toBe(true)
    expect(r.data.error).toBe('invalid_input')
  })

  it('ads_report returns campaigns, wasteful flag and conversionTracking', async () => {
    const r = await call('ads_report', { days: 14 })
    expect(r.isError).toBe(false)
    expect(r.data.currency).toBe('HUF')
    expect(r.data.campaigns[0].wasteful).toBe(true)
    expect(r.data.conversionTracking.present).toBe(true)
  })

  it('ads_context_preview returns the text and writes no file', async () => {
    const cwd = fs.mkdtempSync(path.join(tmp, 'cwd-'))
    const spy = vi.spyOn(process, 'cwd').mockReturnValue(cwd)
    const r = await call('ads_context_preview')
    spy.mockRestore()
    expect(r.data.content).toContain('# Product Marketing Context')
    expect(fs.existsSync(path.join(cwd, '.agents'))).toBe(false)
  })

  it('ads_status never returns the token', async () => {
    const r = await call('ads_status')
    expect(r.data.tokenAvailable).toBe(true)
    expect(r.text).not.toContain(SECRET)
  })
})

describe('write tools — execute=false sends nothing', () => {
  const cases: Array<[string, Record<string, unknown>]> = [
    ['ads_campaign_pause', { campaignId: '7' }],
    ['ads_campaign_enable', { campaignId: '7' }],
    ['ads_budget_update', { budgetId: '55', amount: 1500 }],
    ['ads_negative_keywords_add', { campaignId: '7', keywords: ['free', 'used'] }],
    ['ads_sync_spend', { days: 7 }],
    ['ads_conversions_upload', { action: '99', since: '2026-12-01', until: '2026-12-05' }],
    ['ads_conversions_adjust', { action: '99', since: '2026-12-01', until: '2026-12-05' }],
  ]
  for (const [name, args] of cases) {
    it(`${name} returns the plan`, async () => {
      const r = await call(name, args)
      expect(r.isError).toBe(false)
      expect(r.data.dryRun).toBe(true)
      expect(r.data.plan).toBeTruthy()
      expect(r.data.request).toBeTruthy()
      expect(writeCalls()).toHaveLength(0)
      expect(haszno()).toHaveLength(0)
      expect(r.text).not.toContain(SECRET)
    })
  }

  it('budget_update plan shows old → new', async () => {
    const r = await call('ads_budget_update', { budgetId: '55', amount: '1500' })
    expect(r.data.plan).toMatchObject({ old: 1000, new: 1500 })
  })
})

describe('write tools — execute=true performs the write', () => {
  it('pause / enable hit campaigns:mutate', async () => {
    expect((await call('ads_campaign_pause', { campaignId: '7', execute: true })).isError).toBe(false)
    expect((await call('ads_campaign_enable', { campaignId: '7', execute: true })).isError).toBe(false)
    const bodies = writeCalls().map(([, init]) => JSON.parse((init as { body: string }).body))
    expect(bodies.map((b) => b.operations[0].update.status)).toEqual(['PAUSED', 'ENABLED'])
  })

  it('budget_update sends the new micros', async () => {
    const r = await call('ads_budget_update', { budgetId: '55', amount: 1500, execute: true })
    expect(r.isError).toBe(false)
    const [url, init] = writeCalls()[0]!
    expect(String(url)).toMatch(/campaignBudgets:mutate$/)
    expect(JSON.parse((init as { body: string }).body).operations[0].update.amountMicros).toBe('1500000000')
  })

  it('negative keywords go to campaignCriteria:mutate', async () => {
    const r = await call('ads_negative_keywords_add', { campaignId: '7', keywords: ['free'], match: 'exact', execute: true })
    expect(r.isError).toBe(false)
    expect(r.data.added).toBe(1)
    expect(String(writeCalls()[0]![0])).toMatch(/campaignCriteria:mutate$/)
  })

  it('sync_spend pushes to Haszno', async () => {
    const r = await call('ads_sync_spend', { days: 7, execute: true })
    expect(r.isError).toBe(false)
    expect(adsClient.pushSpend).toHaveBeenCalledTimes(1)
    expect(adsClient.pushSpend.mock.calls[0]![0][0]).toMatchObject({ sku: 'SKU1', spendHuf: 5 })
  })

  it('conversions upload + adjust call Google and record the ledger', async () => {
    const up = await call('ads_conversions_upload', { action: '99', since: '2026-12-01', until: '2026-12-05', execute: true })
    expect(up.isError).toBe(false)
    expect(up.data.uploaded).toBe(1)
    expect(adsClient.recordUploaded).toHaveBeenCalledTimes(1)
    const adj = await call('ads_conversions_adjust', { action: '99', since: '2026-12-01', until: '2026-12-05', execute: true })
    expect(adj.isError).toBe(false)
    expect(adj.data.adjusted).toBe(1)
    expect(adsClient.recordAdjusted).toHaveBeenCalledTimes(1)
    expect(writeCalls().map(([u]) => String(u))).toEqual([
      expect.stringMatching(/:uploadClickConversions$/), expect.stringMatching(/:uploadConversionAdjustments$/),
    ])
  })

  it('validateOnly upload does not touch the ledger', async () => {
    const r = await call('ads_conversions_upload', { action: '99', since: '2026-12-01', until: '2026-12-05', execute: true, validateOnly: true })
    expect(r.isError).toBe(false)
    expect(adsClient.recordUploaded).not.toHaveBeenCalled()
    expect(JSON.parse((writeCalls()[0]![1] as { body: string }).body).validateOnly).toBe(true)
  })
})

describe('budget guard over MCP (no force)', () => {
  it('refuses a >3x budget update, dry-run and execute alike', async () => {
    for (const execute of [false, true]) {
      const r = await call('ads_budget_update', { budgetId: '55', amount: 5000, execute })
      expect(r.isError).toBe(true)
      expect(r.data.error).toBe('budget_guard')
      expect(r.data.message).not.toMatch(/--force-budget\s*$/)
    }
    expect(writeCalls()).toHaveLength(0)
  })

  it('refuses enabling a campaign on a shared budget', async () => {
    budgetShared = true
    const r = await call('ads_campaign_enable', { campaignId: '7', execute: true })
    expect(r.isError).toBe(true)
    expect(r.data.error).toBe('budget_guard')
    expect(r.data.violations[0].code).toBe('shared')
    expect(writeCalls()).toHaveLength(0)
  })

  it('without a cap refuses every increase, but allows a decrease', async () => {
    delete process.env['HASZNO_ADS_MAX_DAILY_BUDGET']
    for (const execute of [false, true]) for (const amount of [1500, 5000]) {
      expect((await call('ads_budget_update', { budgetId: '55', amount, execute })).data.error).toBe('budget_cap_missing')
    }
    expect(writeCalls()).toHaveLength(0)
    expect((await call('ads_budget_update', { budgetId: '55', amount: 800, execute: true })).isError).toBe(false)
  })

  it('refuses a total budget, which has no daily amount to check', async () => {
    budgetIsTotal = true
    const on = await call('ads_campaign_enable', { campaignId: '7', execute: true })
    expect(on.data.error).toBe('budget_guard')
    expect(on.data.violations[0].code).toBe('not_daily')
    expect((await call('ads_budget_update', { budgetId: '55', amount: 100, execute: true })).data.error).toBe('budget_not_daily')
    budgetIsTotal = false
    budgetMicros = '0'
    expect((await call('ads_budget_update', { budgetId: '55', amount: 100, execute: true })).data.error).toBe('budget_not_daily')
    expect(writeCalls()).toHaveLength(0)
  })

  it('refuses above the monthly-cap-derived daily limit', async () => {
    process.env['HASZNO_ADS_MAX_DAILY_BUDGET'] = '1200'
    const r = await call('ads_budget_update', { budgetId: '55', amount: 1500, execute: true })
    expect(r.data.error).toBe('budget_guard')
    expect(writeCalls()).toHaveLength(0)
  })
})

describe('errors and stdout', () => {
  it('no token → isError no_token', async () => {
    delete process.env['GOOGLE_ADS_TOKEN']
    for (const [name, args] of [['ads_account', {}], ['ads_campaign_pause', { campaignId: '7', execute: true }]] as const) {
      const r = await call(name, args)
      expect(r.isError).toBe(true)
      expect(r.data.error).toBe('no_token')
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('Google API errors are google_ads_error and scrubbed', async () => {
    fetchMock.mockImplementationOnce(async () => new Response(JSON.stringify({ error: { message: `bad ${SECRET}` } }), { status: 403 }))
    const r = await call('ads_account')
    expect(r.isError).toBe(true)
    expect(r.data.error).toBe('google_ads_error')
    expect(r.text).not.toContain(SECRET)
  })

  it('invalid ids are invalid_input, never an exit', async () => {
    const r = await call('ads_campaign_pause', { campaignId: 'abc; DROP' })
    expect(r.isError).toBe(true)
    expect(r.data.error).toBe('invalid_input')
  })

  it('writes nothing to stdout or stderr-exit during tool calls', async () => {
    const stdout = vi.spyOn(process.stdout, 'write')
    const log = vi.spyOn(console, 'log')
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => { throw new Error('exit called') }) as never)
    await call('ads_report')
    await call('ads_campaign_enable', { campaignId: '7' })
    await call('ads_budget_update', { budgetId: '55', amount: 9000, execute: true })
    await call('ads_conversions_upload', { action: '99', since: '2026-12-01', until: '2026-12-05' })
    await call('ads_query', { gaql: 'drop' })
    expect(stdout).not.toHaveBeenCalled()
    expect(log).not.toHaveBeenCalled()
    expect(exit).not.toHaveBeenCalled()
  })
})
