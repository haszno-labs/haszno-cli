/**
 * Tests for src/commands/ads.ts — mocked fetch, mocked gcloud (child_process), mocked Haszno client.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { Command } from 'commander'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import type { HasznoClient, Product } from '../client/index.js'

vi.mock('node:child_process', () => ({
  execFile: vi.fn((_cmd: string, _args: string[], _opts: unknown, cb: (e: Error | null, out: string) => void) => cb(null, 'gcloud-secret-token\n')),
}))

import { execFile } from 'node:child_process'
import { registerAdsCommands, ADS_SKILLS, PINNED_SKILL_COMMITS, isSafeRelPath, toMicros, trimTo, deriveFromProducts, adsConfigPath, computeContextStats, renderProductMarketing, aggregateSpend, buildClickConversions, formatConversionDateTime, parsePartialFailure, evaluateBudgetGuard, classifyPartialFailure, buildConversionAdjustments } from '../commands/ads.js'

const SECRET = 'ya29.SUPER-SECRET-TOKEN'

class ExitError extends Error { constructor(readonly code: number) { super(`exit ${code}`) } }

let tmp: string
let out: string[]
let err: string[]
let fetchMock: ReturnType<typeof vi.fn>
const savedEnv = { ...process.env }

function makeProduct(over: { id: number; name: string; margin: number; stock?: number; listed?: boolean }): Product {
  return {
    id: over.id, supplierId: 1, sku: 'S', name: over.name, costNet: 1, stock: over.stock ?? 5, rrpGross: null, marketMinGross: null,
    marketShop: null, priceGross: 100, listed: over.listed ?? true, trendKeyword: null, trendKeywordEn: null, updatedAt: '',
    supplierName: 'Sup',
    current: { priceGross: 100, marginNet: 10, marginPct: over.margin }, recommended: { priceGross: 100, marginNet: 10, marginPct: over.margin },
  }
}

const PRODUCTS: Product[] = [
  makeProduct({ id: 1, name: 'Kerékpáros sisak felnőtt MTB-hez extra szellőzéssel', margin: 40 }),
  makeProduct({ id: 2, name: 'Túrázó hátizsák 40L', margin: 30 }),
  makeProduct({ id: 3, name: 'Alacsony fedezetű cucc', margin: 5 }),
  makeProduct({ id: 4, name: 'Nincs készleten', margin: 90, stock: 0 }),
  makeProduct({ id: 5, name: 'Nincs listán', margin: 90, listed: false }),
]

let adsClient: Record<'listConversions' | 'pushSpend' | 'recordUploaded' | 'listAdjustments' | 'recordAdjusted', ReturnType<typeof vi.fn>>
let productsForRun: Product[] = PRODUCTS

function makeProgram(opts: { json?: boolean } = {}) {
  adsClient = {
    listConversions: vi.fn(() => Promise.resolve({ conversions: [], skipped: { noProfit: 0, cancelled: 0 } })),
    pushSpend: vi.fn(() => Promise.resolve({ inserted: 0, updated: 0, unknownSkus: [] })),
    recordUploaded: vi.fn((items: unknown[]) => Promise.resolve({ recorded: items.length, unknownOrderIds: [] })),
    listAdjustments: vi.fn(() => Promise.resolve({ adjustments: [] })),
    recordAdjusted: vi.fn((items: unknown[]) => Promise.resolve({ recorded: items.length, unknownOrderIds: [] })),
  }
  const client = { products: { list: vi.fn(() => Promise.resolve(productsForRun)) }, ads: adsClient } as unknown as HasznoClient
  const program = new Command().exitOverride().option('--json', 'json')
  if (opts.json) program.setOptionValue('json', true)
  registerAdsCommands(program, client)
  return { program, client }
}

async function run(args: string[], opts: { json?: boolean } = {}): Promise<{ code: number }> {
  const { program } = makeProgram(opts)
  try {
    await program.parseAsync(['node', 'haszno', 'ads', ...args])
    return { code: 0 }
  } catch (e) {
    if (e instanceof ExitError) return { code: e.code }
    throw e
  }
}

const GOOD_CREATE = [
  'campaigns', 'create', '--customer', '123-456-7890', '--daily-budget', '5000.5', '--final-url', 'https://shop.hu',
  '--headline', 'Gyors szállítás', '--headline', 'Kedvező árak', '--headline', 'Rendelj még ma',
  '--description', 'Kedvező árak, gyors szállítás.', '--description', 'Nézd meg kínálatunkat!',
  '--keywords', 'kerékpár sisak,mtb sisak',
]

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ads-test-'))
  process.env = { ...savedEnv, XDG_CONFIG_HOME: path.join(tmp, 'cfg'), GOOGLE_ADS_TOKEN: SECRET }
  delete process.env['GOOGLE_ADS_CUSTOMER_ID']
  delete process.env['GOOGLE_CLOUD_PROJECT']
  delete process.env['GOOGLE_ADS_LOGIN_CUSTOMER_ID']
  delete process.env['GOOGLE_ADS_DEVELOPER_TOKEN']
  productsForRun = PRODUCTS
  out = []
  err = []
  vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { out.push(a.map(String).join(' ')) })
  vi.spyOn(process.stderr, 'write').mockImplementation((c) => (err.push(String(c)), true))
  vi.spyOn(process, 'exit').mockImplementation(((c?: number) => { throw new ExitError(c ?? 0) }) as never)
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  process.env = { ...savedEnv }
  fs.rmSync(tmp, { recursive: true, force: true })
})

const everything = () => out.join('\n') + '\n' + err.join('\n')
const jsonResponse = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status })

/** Answers GAQL searchStream calls by substring of the query; other calls go to `other`. */
function mockGoogle(gaql: Array<[string, unknown[]]>, other: (url: string, body: any) => Response | undefined = () => undefined) {
  fetchMock.mockImplementation(async (url: string, init: { body?: string }) => {
    const body = init?.body ? JSON.parse(init.body) : {}
    if (typeof body.query === 'string') {
      const hit = gaql.find(([k]) => body.query.includes(k))
      return jsonResponse([{ results: hit ? hit[1] : [] }])
    }
    return other(String(url), body) ?? jsonResponse({})
  })
}
const budgetRows = (micros: string, shared = false) => [['FROM campaign_budget', [{ campaignBudget: { id: '9', amountMicros: micros, explicitlyShared: shared } }]]] as Array<[string, unknown[]]>
const mutateCalls = () => fetchMock.mock.calls.filter((c) => !String(JSON.parse((c[1] as { body?: string }).body ?? '{}').query ?? ''))

describe('helpers', () => {
  it('toMicros is exact', () => {
    expect(toMicros('5000.5')).toBe('5000500000')
    expect(toMicros('0.000001')).toBe('1')
    expect(toMicros('1,5')).toBeNull()
    expect(toMicros('$5')).toBeNull()
    expect(toMicros('')).toBeNull()
  })
  it('isSafeRelPath rejects traversal and absolute', () => {
    expect(isSafeRelPath('a/b.md')).toBe(true)
    for (const p of ['../x', 'a/../b', '/etc/passwd', 'a\\b', '', 'a//b', './a']) expect(isSafeRelPath(p)).toBe(false)
  })
  it('trimTo cuts at word boundary within limit', () => {
    const t = trimTo('Kerékpáros sisak felnőtt MTB-hez extra szellőzéssel', 30)
    expect([...t].length).toBeLessThanOrEqual(30)
    expect(t.endsWith(' ')).toBe(false)
  })
  it('ADS_SKILLS lists 11 skills from both repos', () => {
    expect(ADS_SKILLS).toHaveLength(11)
    expect(ADS_SKILLS.find((s) => s.name === 'google-ads-api-quickstart')?.path).toBe('skills/ads/google-ads-api-quickstart')
  })
})

describe('ads campaigns create', () => {
  it('--dry-run prints PAUSED campaign payload with micros and EU field; sends nothing; token masked', async () => {
    const r = await run([...GOOD_CREATE, '--dry-run'])
    expect(r.code).toBe(0)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(execFile).not.toHaveBeenCalled()
    const preview = JSON.parse(out.join('\n'))
    expect(preview._dry_run).toBe(true)
    expect(preview.url).toBe('https://googleads.googleapis.com/v24/customers/1234567890/googleAds:mutate')
    expect(preview.headers.Authorization).toBe('Bearer ***')
    const ops = preview.body.mutateOperations
    const budget = ops[0].campaignBudgetOperation.create
    expect(budget.amountMicros).toBe('5000500000')
    expect(budget.explicitlyShared).toBe(false)
    const campaign = ops[1].campaignOperation.create
    expect(campaign.status).toBe('PAUSED')
    expect(campaign.advertisingChannelType).toBe('SEARCH')
    expect(campaign.containsEuPoliticalAdvertising).toBe('DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING')
    expect(campaign.networkSettings.targetSearchNetwork).toBe(false)
    expect(campaign.resourceName).toBe('customers/1234567890/campaigns/-2')
    expect(ops[2].campaignCriterionOperation.create.location.geoTargetConstant).toBe('geoTargetConstants/2348')
    expect(ops[3].campaignCriterionOperation.create.language.languageConstant).toBe('languageConstants/1024')
    expect(ops[4].adGroupOperation.create.type).toBe('SEARCH_STANDARD')
    expect(ops[5].adGroupAdOperation.create.ad.responsiveSearchAd.headlines).toHaveLength(3)
    expect(ops[6].adGroupCriterionOperation.create.keyword).toEqual({ text: 'kerékpár sisak', matchType: 'PHRASE' })
    expect(everything()).not.toContain(SECRET)
  })

  it('--enable and --validate-only change status / add validateOnly', async () => {
    await run([...GOOD_CREATE, '--enable', '--validate-only', '--dry-run'])
    const preview = JSON.parse(out.join('\n'))
    expect(preview.body.validateOnly).toBe(true)
    expect(preview.body.mutateOperations[1].campaignOperation.create.status).toBe('ENABLED')
  })

  it('a write without --yes and without a TTY (agent/CI) exits 2 and sends nothing', async () => {
    const tty = process.stdin.isTTY
    Object.defineProperty(process.stdin, 'isTTY', { value: false, configurable: true })
    try {
      const r = await run(['campaigns', 'pause', '123', '--customer', '1234567890'])
      expect(r.code).toBe(2)
      expect(fetchMock).not.toHaveBeenCalled()
    } finally {
      Object.defineProperty(process.stdin, 'isTTY', { value: tty, configurable: true })
    }
  })

  it('rejects a headline over 30 chars with exit 2 before any request', async () => {
    const args = GOOD_CREATE.map((a) => (a === 'Kedvező árak' ? 'x'.repeat(31) : a))
    const r = await run(args)
    expect(r.code).toBe(2)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(err.join('')).toContain('30 karakter')
  })

  it('rejects a description over 90 chars with exit 2', async () => {
    const args = GOOD_CREATE.map((a) => (a === 'Nézd meg kínálatunkat!' ? 'y'.repeat(91) : a))
    expect((await run(args)).code).toBe(2)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects non-https final url and too few headlines with exit 2', async () => {
    expect((await run(GOOD_CREATE.map((a) => (a === 'https://shop.hu' ? 'http://shop.hu' : a)))).code).toBe(2)
    expect((await run(['campaigns', 'create', '--customer', '1234567890', '--daily-budget', '5', '--final-url', 'https://a.hu', '--keywords', 'a'])).code).toBe(2)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('write without --yes in --json mode fails and sends nothing', async () => {
    const r = await run(GOOD_CREATE, { json: true })
    expect(r.code).toBe(2)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(JSON.parse(err.join('').trim()).code).toBe('confirmation_required')
  })

  it('--yes posts once, prints created resource name and PAUSED reminder; token never printed', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ mutateOperationResponses: [{ campaignResult: { resourceName: 'customers/1234567890/campaigns/777' } }] }))
    const r = await run([...GOOD_CREATE, '--yes'])
    expect(r.code).toBe(0)
    expect(fetchMock).toHaveBeenCalledOnce()
    const [url, init] = fetchMock.mock.calls[0]!
    expect(String(url)).toContain('/googleAds:mutate')
    expect((init as RequestInit & { headers: Record<string, string> }).headers['Authorization']).toBe(`Bearer ${SECRET}`)
    expect(everything()).toContain('customers/1234567890/campaigns/777')
    expect(everything()).toContain('haszno ads campaigns enable 777 --yes')
    expect(everything()).not.toContain(SECRET)
  })

  it('API error message never leaks the token', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ error: { message: `bad token ${SECRET}` } }, 401))
    const r = await run([...GOOD_CREATE, '--yes'])
    expect(r.code).toBe(1)
    expect(everything()).not.toContain(SECRET)
    expect(err.join('')).toContain('HTTP 401')
  })

  it('--from-products derives plan from best-margin in-stock listed products; explicit flags win', async () => {
    const args = ['campaigns', 'create', '--customer', '1234567890', '--daily-budget', '3000', '--final-url', 'https://shop.hu',
      '--from-products', '--top', '2', '--min-margin', '10', '--dry-run']
    const { program, client } = makeProgram()
    await program.parseAsync(['node', 'haszno', 'ads', ...args])
    expect((client.products.list as ReturnType<typeof vi.fn>)).toHaveBeenCalledOnce()
    const jsonStart = out.findIndex((l) => l.startsWith('{'))
    const preview = JSON.parse(out.slice(jsonStart).join('\n'))
    const ops = preview.body.mutateOperations
    const kws = ops.filter((o: any) => o.adGroupCriterionOperation).map((o: any) => o.adGroupCriterionOperation.create.keyword.text)
    expect(kws).toHaveLength(2)
    expect(kws[0]).toContain('kerékpáros sisak')
    expect(kws.join(' ')).not.toContain('alacsony')
    expect(kws.join(' ')).not.toContain('készleten')
    const rsa = ops.find((o: any) => o.adGroupAdOperation).adGroupAdOperation.create.ad.responsiveSearchAd
    expect(rsa.headlines.length).toBeGreaterThanOrEqual(3)
    expect(rsa.headlines.length).toBeLessThanOrEqual(15)
    for (const h of rsa.headlines) expect([...h.text].length).toBeLessThanOrEqual(30)
    for (const d of rsa.descriptions) expect([...d.text].length).toBeLessThanOrEqual(90)
    expect(out.join('\n')).toContain('Termékekből származtatott terv')

    out.length = 0
    await run(['campaigns', 'create', '--customer', '1234567890', '--daily-budget', '3000', '--final-url', 'https://shop.hu',
      '--from-products', '--keywords', 'egyedi kulcsszó', '--dry-run'], { json: true })
    const p2 = JSON.parse(out.join('\n'))
    const kws2 = p2.body.mutateOperations.filter((o: any) => o.adGroupCriterionOperation).map((o: any) => o.adGroupCriterionOperation.create.keyword.text)
    expect(kws2).toEqual(['egyedi kulcsszó'])
  })

  it('deriveFromProducts honours min margin', () => {
    const d = deriveFromProducts(PRODUCTS, 10, 35)
    expect(d.products.map((p) => p.id)).toEqual([1])
  })
})

describe('other writes', () => {
  it('pause without --yes in --json mode fails', async () => {
    const r = await run(['campaigns', 'pause', '55', '--customer', '1234567890'], { json: true })
    expect(r.code).toBe(2)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('budgets update --dry-run shows exact micros and the old → new guard', async () => {
    mockGoogle(budgetRows('10000000'))
    const r = await run(['budgets', 'update', '9', '--amount', '12.5', '--customer', '1234567890', '--dry-run'])
    expect(r.code).toBe(0)
    const p = JSON.parse(out.join('\n'))
    expect(p.body.operations[0].update.amountMicros).toBe('12500000')
    expect(p.url).toContain('/campaignBudgets:mutate')
    expect(p.guard).toMatchObject({ old: 10, new: 12.5, multiplier: 1.25, violations: [] })
    expect(mutateCalls()).toHaveLength(0)
  })

  it('negative keywords build campaignCriteria payload with partialFailure and skip already-present ones', async () => {
    mockGoogle([['FROM campaign_criterion', [{ campaignCriterion: { keyword: { text: 'Használt', matchType: 'PHRASE' } } }]]])
    await run(['keywords', 'negative', 'add', '42', '--keywords', 'ingyen,használt', '--customer', '1234567890', '--dry-run'])
    const p = JSON.parse(out.join('\n'))
    expect(p.url).toContain('/campaignCriteria:mutate')
    expect(p.body.partialFailure).toBe(true)
    expect(p.body.operations).toHaveLength(1)
    expect(p.body.operations[0].create).toMatchObject({ negative: true, campaign: 'customers/1234567890/campaigns/42', keyword: { text: 'ingyen', matchType: 'PHRASE' } })
  })

  it('negative add: duplicates count as already there (exit 0), real errors fail (exit 1)', async () => {
    const dupErr = { message: 'exists', errorCode: { criterionError: 'CANNOT_ADD_ALREADY_EXISTS' }, location: { fieldPathElements: [{ fieldName: 'operations', index: 0 }] } }
    mockGoogle([], () => jsonResponse({ results: [{}, { resourceName: 'x' }], partialFailureError: { message: 'p', details: [{ errors: [dupErr] }] } }))
    expect((await run(['keywords', 'negative', 'add', '42', '--keywords', 'a,b', '--customer', '1234567890', '--yes'])).code).toBe(0)
    expect(out.join('\n')).toContain('hozzáadva 1 · már szerepelt 1 · hiba 0')
    const sent = JSON.parse((mutateCalls()[0]![1] as { body: string }).body)
    expect(sent.partialFailure).toBe(true)

    out.length = 0
    const bad = { message: 'invalid keyword', errorCode: { criterionError: 'KEYWORD_TEXT_INVALID' }, location: { fieldPathElements: [{ fieldName: 'operations', index: 1 }] } }
    mockGoogle([], () => jsonResponse({ results: [{ resourceName: 'x' }, {}], partialFailureError: { message: 'p', details: [{ errors: [bad] }] } }))
    expect((await run(['keywords', 'negative', 'add', '42', '--keywords', 'a,b', '--customer', '1234567890', '--yes'])).code).toBe(1)
    expect(out.join('\n')).toContain('hozzáadva 1 · már szerepelt 0 · hiba 1')
    expect(out.join('\n')).toContain('invalid keyword')
  })

  it('classifyPartialFailure separates added / existing / failed', () => {
    const e = (index: number, code: string, message = 'm') => ({ message, errorCode: { x: code }, location: { fieldPathElements: [{ fieldName: 'operations', index }] } })
    const c = classifyPartialFailure({ partialFailureError: { details: [{ errors: [e(0, 'RESOURCE_ALREADY_EXISTS'), e(2, 'BAD', 'oops')] }] } }, 'operations', 4)
    expect(c).toMatchObject({ added: 2, existing: 1, failed: 1, okIndex: [0, 1, 3], messages: ['oops'] })
  })
})

describe('spend guard', () => {
  const upd = (amount: string, extra: string[] = []) => ['budgets', 'update', '9', '--amount', amount, '--customer', '1234567890', ...extra]

  it('evaluateBudgetGuard: 3× rule, cap, shared', () => {
    expect(evaluateBudgetGuard({ oldMicros: '1000000', newMicros: '3000000' }).violations).toEqual([])
    expect(evaluateBudgetGuard({ oldMicros: '1000000', newMicros: '3000001' }).violations.map((v) => v.code)).toEqual(['multiplier'])
    expect(evaluateBudgetGuard({ newMicros: '5000000', maxDaily: { micros: 4000000n, source: 'env' } }).violations.map((v) => v.code)).toEqual(['max_daily'])
    expect(evaluateBudgetGuard({ oldMicros: '1', newMicros: '1', shared: true, sharedCampaigns: ['A (#1)'] }).violations[0]!.message).toContain('A (#1)')
  })

  it('refuses a >3× increase with exit 2 budget_guard in --json, sends no mutate; --force-budget lets it through', async () => {
    mockGoogle(budgetRows('1000000'))
    expect((await run(upd('4', ['--yes']), { json: true })).code).toBe(2)
    expect(err.join('')).toContain('"code":"budget_guard"')
    expect(mutateCalls()).toHaveLength(0)

    err.length = 0
    mockGoogle(budgetRows('1000000'), () => jsonResponse({ results: [] }))
    expect((await run(upd('4', ['--yes', '--force-budget']), { json: true })).code).toBe(0)
    expect(mutateCalls()).toHaveLength(1)
    const o = JSON.parse(out[out.length - 1]!)
    expect(o.guard).toMatchObject({ old: 1, new: 4, multiplier: 4, forced: true })
  })

  it('HASZNO_ADS_MAX_DAILY_BUDGET caps the daily budget', async () => {
    process.env['HASZNO_ADS_MAX_DAILY_BUDGET'] = '2000'
    mockGoogle(budgetRows('1000000000'))
    expect((await run(upd('2500', ['--yes']))).code).toBe(2)
    expect(err.join('')).toContain('Költségkeret-védelem')
    expect(mutateCalls()).toHaveLength(0)
    err.length = 0
    mockGoogle(budgetRows('1000000000'), () => jsonResponse({}))
    expect((await run(upd('2000', ['--yes']))).code).toBe(0)
  })

  it('config monthlyBudget / 30.4 is the cap when no env is set (setup --monthly-budget)', async () => {
    mockGoogle([['FROM customer', [{ customer: { id: '1' } }]]])
    expect((await run(['setup', '--customer', '123-456-7890', '--monthly-budget', '30400'])).code).toBe(0)
    expect(JSON.parse(fs.readFileSync(adsConfigPath(), 'utf8')).monthlyBudget).toBe(30400)
    mockGoogle(budgetRows('1000000000'))
    expect((await run(upd('1500', ['--yes']))).code).toBe(2)   // cap is 1000/day
    expect(err.join('')).toContain('havi keret / 30,4')
    // setup without the flag keeps the budget
    mockGoogle([['FROM customer', [{ customer: { id: '1' } }]]])
    await run(['setup', '--customer', '123-456-7890'])
    expect(JSON.parse(fs.readFileSync(adsConfigPath(), 'utf8')).monthlyBudget).toBe(30400)
  })

  it('a shared budget needs --force-budget and names the campaigns', async () => {
    mockGoogle([...budgetRows('1000000', true), ['FROM campaign WHERE campaign_budget', [{ campaign: { id: '7', name: 'Nyári' } }, { campaign: { id: '8', name: 'Téli' } }]]])
    expect((await run(upd('1.5', ['--yes']))).code).toBe(2)
    expect(err.join('')).toContain('Nyári (#7)')
    expect(err.join('')).toContain('Téli (#8)')
    expect(mutateCalls()).toHaveLength(0)
    mockGoogle([...budgetRows('1000000', true), ['FROM campaign WHERE campaign_budget', [{ campaign: { id: '7', name: 'Nyári' } }]]], () => jsonResponse({}))
    expect((await run(upd('1.5', ['--yes', '--force-budget']))).code).toBe(0)
  })

  it('campaigns enable reads the campaign budget, shows it in the dry-run, and applies the cap/shared rules', async () => {
    mockGoogle([['FROM campaign WHERE campaign.id', [{ campaign: { id: '55', name: 'K' }, campaignBudget: { id: '9' } }]], ...budgetRows('5000000')])
    expect((await run(['campaigns', 'enable', '55', '--customer', '1234567890', '--dry-run'])).code).toBe(0)
    expect(JSON.parse(out.join('\n')).guard).toMatchObject({ old: 5, new: 5, multiplier: 1, violations: [] })

    process.env['HASZNO_ADS_MAX_DAILY_BUDGET'] = '4'
    expect((await run(['campaigns', 'enable', '55', '--customer', '1234567890', '--yes'])).code).toBe(2)
    expect(mutateCalls()).toHaveLength(0)
    expect((await run(['campaigns', 'enable', '55', '--customer', '1234567890', '--yes', '--force-budget'])).code).toBe(0)
    expect(mutateCalls()).toHaveLength(1)
  })

  it('a total budget: enable needs --force-budget, update is refused', async () => {
    const total = [['FROM campaign_budget', [{ campaignBudget: { id: '9' } }]]] as Array<[string, unknown[]]>
    mockGoogle([['FROM campaign WHERE campaign.id', [{ campaign: { id: '55', name: 'K' }, campaignBudget: { id: '9' } }]], ...total], () => jsonResponse({}))
    expect((await run(['campaigns', 'enable', '55', '--customer', '1234567890', '--yes'])).code).toBe(2)
    expect((await run(upd('5', ['--yes', '--force-budget']))).code).toBe(1)
    expect(mutateCalls()).toHaveLength(0)
    expect((await run(['campaigns', 'enable', '55', '--customer', '1234567890', '--yes', '--force-budget'])).code).toBe(0)
  })

  it('an order ID that Google already has counts as uploaded', () => {
    const resp = { partialFailureError: { details: [{ errors: [{ message: 'in use', errorCode: { conversionUploadError: 'ORDER_ID_ALREADY_IN_USE' }, location: { fieldPathElements: [{ fieldName: 'conversions', index: 0 }] } }] }] } }
    expect(parsePartialFailure(resp, 2)).toMatchObject({ uploaded: 1, alreadyUploaded: 1, failed: 0 })
    expect(classifyPartialFailure(resp, 'conversions', 2)).toMatchObject({ existing: 1, failed: 0, okIndex: [0, 1] })
  })

  it('campaigns create is capped by the daily max (also PAUSED); --force-budget overrides; dry-run shows the budget', async () => {
    process.env['HASZNO_ADS_MAX_DAILY_BUDGET'] = '1000'
    expect((await run([...GOOD_CREATE, '--dry-run'])).code).toBe(2)   // 5000.5 > 1000
    expect(err.join('')).toContain('Költségkeret-védelem')
    expect(fetchMock).not.toHaveBeenCalled()
    out.length = 0
    expect((await run([...GOOD_CREATE, '--dry-run', '--force-budget'])).code).toBe(0)
    expect(JSON.parse(out.join('\n')).guard).toMatchObject({ old: null, new: 5000.5, forced: true })
  })
})

describe('setup / auth', () => {
  it('setup writes 0600 config without dashes and checks accessibility', async () => {
    fetchMock.mockResolvedValue(jsonResponse([{ results: [{ customer: { id: '1234567890' } }] }]))
    const r = await run(['setup', '--customer', '123-456-7890', '--project', 'my-proj'])
    expect(String(fetchMock.mock.calls[0]![0])).toContain('/customers/1234567890/googleAds:searchStream')
    expect(r.code).toBe(0)
    const file = adsConfigPath()
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ customerId: '1234567890', projectId: 'my-proj' })
    expect(fs.statSync(file).mode & 0o777).toBe(0o600)
    const headers = (fetchMock.mock.calls[0]![1] as { headers: Record<string, string> }).headers
    expect(headers['x-goog-user-project']).toBe('my-proj')
    expect(headers['developer-token']).toBeUndefined()
    expect(everything()).not.toContain(SECRET)
  })

  it('a new setup keeps the saved manager, project and budget of the same account only', async () => {
    const saved = () => JSON.parse(fs.readFileSync(adsConfigPath(), 'utf8'))
    await run(['setup', '--customer', '1234567890', '--login-customer', '1112223333', '--project', 'my-proj', '--no-check'])
    await run(['setup', '--customer', '1234567890', '--monthly-budget', '30400', '--no-check'])
    expect(saved()).toEqual({ customerId: '1234567890', loginCustomerId: '1112223333', projectId: 'my-proj', monthlyBudget: 30400 })
    await run(['setup', '--customer', '1234567890', '--login-customer', '', '--no-check'])
    expect(saved()).toEqual({ customerId: '1234567890', projectId: 'my-proj', monthlyBudget: 30400 })
    await run(['setup', '--customer', '9998887777', '--no-check'])
    expect(saved()).toEqual({ customerId: '9998887777' })
  })

  it('setup rejects bad customer id with exit 2 and --no-check skips the call', async () => {
    expect((await run(['setup', '--customer', '12345'])).code).toBe(2)
    expect((await run(['setup', '--customer', '1234567890', '--no-check'])).code).toBe(0)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('falls back to gcloud when GOOGLE_ADS_TOKEN is unset, and errors in Hungarian when neither works', async () => {
    delete process.env['GOOGLE_ADS_TOKEN']
    fetchMock.mockResolvedValue(jsonResponse([{ results: [{ customer: { id: '1', descriptiveName: 'Bolt', currencyCode: 'HUF' } }] }]))
    expect((await run(['account', '--customer', '1234567890'])).code).toBe(0)
    expect(execFile).toHaveBeenCalledWith('gcloud', ['auth', 'application-default', 'print-access-token'], expect.anything(), expect.any(Function))
    expect((fetchMock.mock.calls[0]![1] as { headers: Record<string, string> }).headers['Authorization']).toBe('Bearer gcloud-secret-token')
    expect(everything()).not.toContain('gcloud-secret-token')

    vi.mocked(execFile).mockImplementationOnce(((_c: string, _a: string[], _o: unknown, cb: (e: Error | null, out: string) => void) => cb(new Error('nope'), '')) as never)
    err.length = 0
    const r = await run(['account', '--customer', '1234567890'])
    expect(r.code).toBe(1)
    expect(err.join('')).toContain('gcloud auth application-default login --scopes=https://www.googleapis.com/auth/adwords,https://www.googleapis.com/auth/cloud-platform')
  })

  it('status reports token availability as boolean only', async () => {
    await run(['status', '--dir', path.join(tmp, 'skills')], { json: true })
    const s = JSON.parse(out.join(''))
    expect(s.tokenAvailable).toBe(true)
    expect(everything()).not.toContain(SECRET)
  })
})

describe('report', () => {
  it('computes ROAS/CPA and flags wasteful campaigns', async () => {
    fetchMock.mockImplementation(async (_u: string, init: { body: string }) => {
      const q = JSON.parse(init.body).query as string
      if (q.includes('currency_code')) return jsonResponse([{ results: [{ customer: { currencyCode: 'HUF' } }] }])
      return jsonResponse([{ results: [
        { campaign: { id: '1', name: 'Jó', status: 'ENABLED' }, metrics: { clicks: '10', impressions: '100', costMicros: '2000000', conversions: 2, conversionsValue: 10 } },
        { campaign: { id: '2', name: 'Rossz', status: 'ENABLED' }, metrics: { clicks: '5', impressions: '50', costMicros: '3000000', conversions: 0, conversionsValue: 0 } },
      ] }])
    })
    await run(['report', '--customer', '1234567890'], { json: true })
    const r = JSON.parse(out.join(''))
    expect(r.campaigns[0]).toMatchObject({ name: 'Jó', roas: 5, cpa: 1, wasteful: false })
    expect(r.campaigns[1]).toMatchObject({ name: 'Rossz', wasteful: true, roas: 0, cpa: null })
    expect(r.currency).toBe('HUF')
  })

  it('rejects invalid --days with exit 2', async () => {
    expect((await run(['report', '--customer', '1234567890', '--days', 'abc'])).code).toBe(2)
  })
})

describe('skills install', () => {
  const TREE = {
    tree: [
      { path: 'skills/ads/SKILL.md', type: 'blob' },
      { path: 'skills/ads/references/a.md', type: 'blob' },
      { path: 'skills/ad-creative/SKILL.md', type: 'blob' },
      { path: 'skills/ad-creative/../../evil.md', type: 'blob' },
      { path: 'skills/cro/SKILL.md', type: 'blob' },
    ],
  }
  const SHA = PINNED_SKILL_COMMITS['coreyhaines31/marketingskills']!
  const HEAD_SHA = 'b'.repeat(40)
  function mockGithub() {
    fetchMock.mockImplementation(async (u: string) => {
      if (u.includes('/commits/HEAD')) return jsonResponse({ sha: HEAD_SHA })
      if (u.includes(`/git/trees/${SHA}`) || u.includes(`/git/trees/${HEAD_SHA}`)) return jsonResponse(TREE)
      if (u.includes('api.github.com')) return jsonResponse({ message: 'unexpected' }, 404)
      return new Response(`content of ${u}`)
    })
  }

  it('installs files, rejects ".." paths, and skips existing skill dirs without --force', async () => {
    mockGithub()
    const dir = path.join(tmp, 'skills')
    fs.mkdirSync(path.join(dir, 'cro'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'cro', 'keep.txt'), 'mine')

    const r = await run(['skills', 'install', '--dir', dir, '--only', 'ads,ad-creative,cro'], { json: true })
    expect(r.code).toBe(1) // ad-creative failed
    const res = JSON.parse(out.join('')).results as Array<{ name: string; status: string }>
    expect(res.find((x) => x.name === 'ads')?.status).toBe('installed')
    expect(res.find((x) => x.name === 'ad-creative')?.status).toBe('failed')
    expect(res.find((x) => x.name === 'cro')?.status).toBe('skipped')
    expect(fs.existsSync(path.join(dir, 'ads', 'references', 'a.md'))).toBe(true)
    expect(fs.existsSync(path.join(dir, 'ad-creative'))).toBe(false)
    expect(fs.existsSync(path.join(tmp, 'evil.md'))).toBe(false)
    expect(fs.readFileSync(path.join(dir, 'cro', 'keep.txt'), 'utf8')).toBe('mine')
    // raw downloads were never requested for the skipped / rejected skills
    const urls = fetchMock.mock.calls.map((c) => String(c[0]))
    expect(urls.some((u) => u.includes('skills/cro/'))).toBe(false)
    expect(urls.some((u) => u.includes('evil'))).toBe(false)
    // every raw download is pinned to the one resolved commit, and the commit is recorded
    expect(urls.filter((u) => u.includes('raw.githubusercontent.com')).every((u) => u.includes(`/${SHA}/`))).toBe(true)
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'ads', '.haszno-source.json'), 'utf8')).commit).toBe(SHA)
  })

  it('--force overwrites an existing skill and sends GITHUB_TOKEN as bearer', async () => {
    mockGithub()
    process.env['GITHUB_TOKEN'] = 'gh-token'
    const dir = path.join(tmp, 'skills')
    fs.mkdirSync(path.join(dir, 'cro'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'cro', 'old.txt'), 'old')
    const r = await run(['skills', 'install', '--dir', dir, '--only', 'cro', '--force'])
    expect(r.code).toBe(0)
    expect(fs.existsSync(path.join(dir, 'cro', 'SKILL.md'))).toBe(true)
    expect(fs.existsSync(path.join(dir, 'cro', 'old.txt'))).toBe(false)
    expect((fetchMock.mock.calls[0]![1] as { headers: Record<string, string> }).headers['Authorization']).toBe('Bearer gh-token')
  })

  it('installs from the pinned commit by default; --latest resolves HEAD once', async () => {
    mockGithub()
    const dir = path.join(tmp, 'skills')
    expect((await run(['skills', 'install', '--dir', dir, '--only', 'cro'])).code).toBe(0)
    let urls = fetchMock.mock.calls.map((c) => String(c[0]))
    expect(urls.some((u) => u.includes('/commits/HEAD'))).toBe(false)
    fetchMock.mockClear()
    expect((await run(['skills', 'install', '--dir', dir, '--only', 'cro', '--force', '--latest'])).code).toBe(0)
    urls = fetchMock.mock.calls.map((c) => String(c[0]))
    expect(urls.filter((u) => u.includes('/commits/HEAD'))).toHaveLength(1)
    expect(urls.filter((u) => u.includes('raw.githubusercontent.com')).every((u) => u.includes(`/${HEAD_SHA}/`))).toBe(true)
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'cro', '.haszno-source.json'), 'utf8')).commit).toBe(HEAD_SHA)
  })

  it('unknown --only skill is a usage error (exit 2)', async () => {
    expect((await run(['skills', 'install', '--dir', tmp, '--only', 'nope'])).code).toBe(2)
  })

  it('skills list shows installed state', async () => {
    const dir = path.join(tmp, 'skills')
    fs.mkdirSync(path.join(dir, 'ads'), { recursive: true })
    await run(['skills', 'list', '--dir', dir], { json: true })
    const l = JSON.parse(out.join('')).skills as Array<{ name: string; installed: boolean }>
    expect(l.find((s) => s.name === 'ads')?.installed).toBe(true)
    expect(l.find((s) => s.name === 'cro')?.installed).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// ads context / sync-spend / conversions
// ---------------------------------------------------------------------------

const noTty = () => Object.defineProperty(process.stdin, 'isTTY', { value: false, configurable: true })

describe('ads context', () => {
  it('math: breakeven = 1/margin, ×1.27 gross, target ×1.3, floor = breakeven', () => {
    const ps = [makeProduct({ id: 1, name: 'A', margin: 40 }), makeProduct({ id: 2, name: 'B', margin: 20 })]
    const gross = computeContextStats(ps, 'gross')
    expect(gross.avgMarginPct).toBe(30)
    expect(gross.medianMarginPct).toBe(30)
    expect(gross.breakevenRoas).toBeCloseTo((1 / 0.3) * 1.27, 6)
    expect(gross.targetRoas).toBeCloseTo((1 / 0.3) * 1.27 * 1.3, 6)
    expect(gross.hardFloorRoas).toBe(gross.breakevenRoas)
    expect(computeContextStats(ps, 'net').breakevenRoas).toBeCloseTo(1 / 0.3, 6)
  })

  it('top 10 only in-stock listed, best margin first', () => {
    const s = computeContextStats(PRODUCTS, 'gross')
    expect(s.productCount).toBe(4)
    expect(s.topProducts.map((p) => p.name)[0]).toContain('Kerékpáros')
    expect(s.topProducts.some((p) => p.name === 'Nincs készleten' || p.name === 'Nincs listán')).toBe(false)
  })

  it('writes the file with the exact headings; refuses to overwrite without --force (exit 2)', async () => {
    const file = path.join(tmp, 'x', 'pm.md')
    expect((await run(['context', '--out', file, '--monthly-budget', '150000'])).code).toBe(0)
    const md = fs.readFileSync(file, 'utf8')
    for (const h of ['# Product Marketing Context', '## Product Overview', '## Target Audience', '## Differentiation', '## Goals', '## Paid Ads (optional)', '## Learnings', '## Changelog']) expect(md).toContain(h)
    expect(md).toContain('TODO – tulajdonos tölti ki')
    expect(md).toContain('Haszno profit (offline upload) | rendelés haszna | profit_net | igen')
    expect(md).toContain('Agent may: read, compare, flag, draft, recommend')
    expect(md).toContain('150')
    fs.writeFileSync(file, 'keep')
    expect((await run(['context', '--out', file])).code).toBe(2)
    expect(fs.readFileSync(file, 'utf8')).toBe('keep')
    expect((await run(['context', '--out', file, '--force'])).code).toBe(0)
    expect(fs.readFileSync(file, 'utf8')).toContain('# Product Marketing Context')
  })

  it('--dry-run prints to stdout and writes nothing', async () => {
    const file = path.join(tmp, 'dry.md')
    expect((await run(['context', '--out', file, '--dry-run'])).code).toBe(0)
    expect(fs.existsSync(file)).toBe(false)
    expect(out.join('\n')).toContain('## Paid Ads (optional)')
    expect(out.join('\n')).toContain('HIÁNYZIK – kérdezd meg') // no budget
  })

  it('no products → HIÁNYZIK, no invented numbers', () => {
    const md = renderProductMarketing(computeContextStats([], 'gross'), { vatBasis: 'gross', date: '2026-12-11' })
    expect(md).toContain('HIÁNYZIK')
    expect(md).not.toMatch(/\d+\.\d+×/)
    expect(md).toContain('v1 (2026-12-11) — Haszno-adatokból generálva (haszno ads context)')
  })

  it('rejects a bad --vat-basis with exit 2', async () => {
    expect((await run(['context', '--vat-basis', 'x', '--dry-run'])).code).toBe(2)
  })
})

describe('parsePartialFailure — re-run duplicates', () => {
  it('counts already-uploaded conversions apart from real failures', () => {
    const resp = { partialFailureError: { message: 'x', details: [{ errors: [
      { message: 'exists', errorCode: { conversionUploadError: 'CLICK_CONVERSION_ALREADY_EXISTS' }, location: { fieldPathElements: [{ fieldName: 'conversions', index: 0 }] } },
      { message: 'bad gclid', errorCode: { conversionUploadError: 'UNPARSEABLE_GCLID' }, location: { fieldPathElements: [{ fieldName: 'conversions', index: 2 }] } },
    ] }] } }
    expect(parsePartialFailure(resp, 3)).toEqual({ uploaded: 1, failed: 1, alreadyUploaded: 1, messages: ['bad gclid'] })
  })
  it('a re-run with only duplicates is not a failure', () => {
    const resp = { partialFailureError: { details: [{ errors: [
      { errorCode: { conversionUploadError: 'CLICK_CONVERSION_ALREADY_EXISTS' }, location: { fieldPathElements: [{ fieldName: 'conversions', index: 1 }] } },
    ] }] } }
    expect(parsePartialFailure(resp, 2)).toEqual({ uploaded: 1, failed: 0, alreadyUploaded: 1, messages: [] })
  })
})

describe('ads sync-spend', () => {
  const customerResp = (cur: string) => jsonResponse([{ results: [{ customer: { currencyCode: cur } }] }])
  const spendResp = () => jsonResponse([{ results: [
    { segments: { productItemId: 'abc-1' }, metrics: { costMicros: '1500000', clicks: '3', impressions: '100' } },
    { segments: { productItemId: 'abc-1' }, metrics: { costMicros: '2500400', clicks: '2', impressions: '50' } },
    { segments: { productItemId: 'xyz' }, metrics: { costMicros: '999999', clicks: '1', impressions: '9' } },
  ] }])

  it('aggregates per item id and rounds micros → HUF', () => {
    const rows = aggregateSpend([
      { segments: { productItemId: 'a' }, metrics: { costMicros: '1500000', clicks: '3', impressions: '10' } },
      { segments: { productItemId: 'a' }, metrics: { costMicros: '2500400', clicks: '2', impressions: '5' } },
      { segments: {}, metrics: { costMicros: '5' } },
    ], '2026-12-01', '2026-12-07')
    expect(rows).toEqual([{ sku: 'a', platform: 'google', periodFrom: '2026-12-01', periodTo: '2026-12-07', spendHuf: 4, clicks: 5, impressions: 15 }])
  })

  it('non-HUF account → exit 1, nothing sent to Haszno', async () => {
    fetchMock.mockResolvedValueOnce(customerResp('USD'))
    const r = await run(['sync-spend', '--customer', '1234567890', '--yes'])
    expect(r.code).toBe(1)
    expect(err.join('')).toContain('HUF')
    expect(adsClient.pushSpend).not.toHaveBeenCalled()
  })

  it('--dry-run reads Google but sends nothing to Haszno; GAQL targets shopping_performance_view', async () => {
    fetchMock.mockResolvedValueOnce(customerResp('HUF')).mockResolvedValueOnce(spendResp())
    const r = await run(['sync-spend', '--customer', '1234567890', '--days', '7', '--dry-run'])
    expect(r.code).toBe(0)
    expect(adsClient.pushSpend).not.toHaveBeenCalled()
    const q = JSON.parse(String((fetchMock.mock.calls[1]![1] as RequestInit).body)).query as string
    expect(q).toContain('FROM shopping_performance_view')
    expect(q).toContain('segments.product_item_id')
    expect(q).toContain('segments.date BETWEEN')
    const preview = JSON.parse(out.join('\n'))
    expect(preview.url).toBe('/api/ads/spend')
    expect(preview.body.rows).toHaveLength(2)
    expect(preview.body.rows[0]).toMatchObject({ sku: 'abc-1', platform: 'google', spendHuf: 4, clicks: 5, impressions: 150 })
    expect(everything()).not.toContain(SECRET)
  })

  it('maps Google\'s lowercased item ids back to the shop\'s SKU spelling', async () => {
    productsForRun = [{ sku: 'ABC-1', name: 'x' }] as never
    fetchMock.mockResolvedValueOnce(customerResp('HUF')).mockResolvedValueOnce(spendResp())
    const r = await run(['sync-spend', '--customer', '1234567890', '--dry-run'])
    expect(r.code).toBe(0)
    const preview = JSON.parse(out.join('\n'))
    expect(preview.body.rows.map((x: { sku: string }) => x.sku)).toEqual(['ABC-1', 'xyz'])
  })

  it('--json without --yes → exit 2, nothing pushed', async () => {
    noTty()
    fetchMock.mockResolvedValueOnce(customerResp('HUF')).mockResolvedValueOnce(spendResp())
    const r = await run(['sync-spend', '--customer', '1234567890'], { json: true })
    expect(r.code).toBe(2)
    expect(adsClient.pushSpend).not.toHaveBeenCalled()
  })

  it('--yes pushes rows and reports inserted / updated / unknownSkus', async () => {
    fetchMock.mockResolvedValueOnce(customerResp('HUF')).mockResolvedValueOnce(spendResp())
    const { program } = makeProgram()
    adsClient.pushSpend.mockResolvedValue({ inserted: 1, updated: 0, unknownSkus: ['xyz'] })
    await program.parseAsync(['node', 'haszno', 'ads', 'sync-spend', '--customer', '1234567890', '--yes'])
    expect(adsClient.pushSpend).toHaveBeenCalledOnce()
    expect(out.join('\n')).toContain('új: 1')
    expect(out.join('\n')).toContain('xyz')
  })
})

describe('ads conversions', () => {
  const click = (o: Partial<{ orderId: number; gclid: string | null; gbraid: string | null; wbraid: string | null; conversionDateTime: string; valueHuf: number }> = {}) => ({
    orderId: 1, externalId: 'WC-1', gclid: 'G1', gbraid: null, wbraid: null, conversionDateTime: '2026-12-10T14:03:00.000Z',
    valueHuf: 4250, valueBasis: 'profit_net', currency: 'HUF', ...o,
  })

  it('datetime format and click-id preference (gclid > gbraid > wbraid, exactly one)', () => {
    expect(formatConversionDateTime('2026-12-10T14:03:09.123Z')).toBe('2026-12-10 14:03:09+00:00')
    expect(formatConversionDateTime('nope')).toBeNull()
    const { conversions, skipped } = buildClickConversions('1234567890', '55', [
      click({ gclid: 'G', gbraid: 'B', wbraid: 'W' }), click({ orderId: 2, gclid: null, gbraid: 'B' }),
      click({ orderId: 3, gclid: null, wbraid: 'W' }), click({ orderId: 4, gclid: null }), click({ orderId: 5, conversionDateTime: 'bad' }),
    ])
    expect(conversions).toHaveLength(3)
    expect(conversions[0]).toEqual({ gclid: 'G', conversionAction: 'customers/1234567890/conversionActions/55', conversionDateTime: '2026-12-10 14:03:00+00:00', conversionValue: 4250, currencyCode: 'HUF', orderId: '1' })
    expect(conversions[1]).toMatchObject({ gbraid: 'B', orderId: '2' })
    expect(conversions[1]).not.toHaveProperty('gclid')
    expect(conversions[2]).toMatchObject({ wbraid: 'W' })
    expect(skipped).toEqual({ noClickId: 1, badDate: 1 })
  })

  it('parsePartialFailure counts failed indexes and messages', () => {
    expect(parsePartialFailure({}, 5)).toEqual({ uploaded: 5, failed: 0, alreadyUploaded: 0, messages: [] })
    const p = parsePartialFailure({ partialFailureError: { message: 'x', details: [{ errors: [
      { message: 'bad gclid', location: { fieldPathElements: [{ fieldName: 'conversions', index: 1 }] } },
      { message: 'bad gclid', location: { fieldPathElements: [{ fieldName: 'conversions', index: 3 }] } },
    ] }] } }, 5)
    expect(p).toEqual({ uploaded: 3, failed: 2, alreadyUploaded: 0, messages: ['bad gclid'] })
  })

  it('upload --dry-run: payload shape, batches of ≤2000, sends nothing to Google', async () => {
    const many = Array.from({ length: 2001 }, (_, i) => click({ orderId: i + 1, gclid: `G${i}` }))
    const { program } = makeProgram()
    adsClient.listConversions.mockResolvedValue({ conversions: many, skipped: { noProfit: 2, cancelled: 1 } })
    await program.parseAsync(['node', 'haszno', 'ads', 'conversions', 'upload', '--customer', '1234567890', '--action', '55', '--since', '2026-12-01', '--validate-only', '--dry-run'])
    expect(fetchMock).not.toHaveBeenCalled()
    expect(adsClient.listConversions).toHaveBeenCalledWith({ since: '2026-12-01', until: undefined })
    const previews = out
    // pretty-printed JSON: re-split by top-level objects
    const objs = out.map((o) => JSON.parse(o))
    expect(objs).toHaveLength(2)
    expect(objs[0].url).toContain('/customers/1234567890:uploadClickConversions')
    expect(objs[0].body.partialFailure).toBe(true)
    expect(objs[0].body.validateOnly).toBe(true)
    expect(objs[0].body.conversions).toHaveLength(2000)
    expect(objs[1].body.conversions).toHaveLength(1)
    expect(objs[0].body.conversions[0]).toEqual({ gclid: 'G0', conversionAction: 'customers/1234567890/conversionActions/55', conversionDateTime: '2026-12-10 14:03:00+00:00', conversionValue: 4250, currencyCode: 'HUF', orderId: '1' })
    expect(previews.length).toBeGreaterThan(0)
  })

  it('upload --json without --yes → exit 2, no Google call', async () => {
    noTty()
    const { program } = makeProgram({ json: true })
    adsClient.listConversions.mockResolvedValue({ conversions: [click()], skipped: { noProfit: 0, cancelled: 0 } })
    await expect(program.parseAsync(['node', 'haszno', 'ads', 'conversions', 'upload', '--customer', '1234567890', '--action', '55', '--since', '2026-12-01']))
      .rejects.toMatchObject({ code: 2 })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('upload --yes reports uploaded / partial failures / skipped', async () => {
    const { program } = makeProgram()
    adsClient.listConversions.mockResolvedValue({ conversions: [click(), click({ orderId: 2, gclid: 'G2' })], skipped: { noProfit: 2, cancelled: 1 } })
    fetchMock.mockResolvedValueOnce(jsonResponse({ partialFailureError: { message: 'p', details: [{ errors: [{ message: 'expired click', location: { fieldPathElements: [{ fieldName: 'conversions', index: 1 }] } }] }] }, results: [{}, {}] }))
    await expect(program.parseAsync(['node', 'haszno', 'ads', 'conversions', 'upload', '--customer', '1234567890', '--action', '55', '--since', '2026-12-01', '--yes']))
      .rejects.toMatchObject({ code: 1 })
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(String(fetchMock.mock.calls[0]![0])).toContain('customers/1234567890:uploadClickConversions')
    expect(out.join('\n')).toContain('Feltöltve: 1 · korábban már feltöltve: 0 · részleges hiba: 1 · kihagyva: 3')
    expect(out.join('\n')).toContain('expired click')
  })

  it('upload records accepted + already-existing conversions in the ledger (not failed, not dry-run/validate-only)', async () => {
    const { program } = makeProgram()
    adsClient.listConversions.mockResolvedValue({ conversions: [click({ orderId: 1 }), click({ orderId: 2, gclid: 'G2', valueHuf: 900 }), click({ orderId: 3, gclid: 'G3' })], skipped: { noProfit: 0, cancelled: 0 } })
    const err2 = (index: number, code: string) => ({ message: 'm' + index, errorCode: { c: code }, location: { fieldPathElements: [{ fieldName: 'conversions', index }] } })
    fetchMock.mockResolvedValueOnce(jsonResponse({ partialFailureError: { message: 'p', details: [{ errors: [err2(1, 'CLICK_CONVERSION_ALREADY_EXISTS'), err2(2, 'EXPIRED_EVENT')] }] }, results: [{}, {}, {}] }))
    await expect(program.parseAsync(['node', 'haszno', 'ads', 'conversions', 'upload', '--customer', '1234567890', '--action', '55', '--since', '2026-12-01', '--yes']))
      .rejects.toMatchObject({ code: 1 })
    expect(adsClient.recordUploaded).toHaveBeenCalledOnce()
    expect(adsClient.recordUploaded).toHaveBeenCalledWith([{ orderId: 1, valueHuf: 4250 }, { orderId: 2, valueHuf: 900 }])

    adsClient.recordUploaded.mockClear()
    fetchMock.mockResolvedValueOnce(jsonResponse({}))
    await program.parseAsync(['node', 'haszno', 'ads', 'conversions', 'upload', '--customer', '1234567890', '--action', '55', '--since', '2026-12-01', '--validate-only', '--yes'])
    await program.parseAsync(['node', 'haszno', 'ads', 'conversions', 'upload', '--customer', '1234567890', '--action', '55', '--since', '2026-12-01', '--dry-run'])
    expect(adsClient.recordUploaded).not.toHaveBeenCalled()
  })

  it('upload: a later batch failing still prints the summary of the finished batches (aborted:true, exit 1)', async () => {
    const many = Array.from({ length: 2001 }, (_, i) => click({ orderId: i + 1, gclid: `G${i}` }))
    const { program } = makeProgram({ json: true })
    adsClient.listConversions.mockResolvedValue({ conversions: many, skipped: { noProfit: 0, cancelled: 0 } })
    fetchMock.mockResolvedValueOnce(jsonResponse({}))
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: { message: 'quota exceeded' } }, 429))
    await expect(program.parseAsync(['node', 'haszno', 'ads', 'conversions', 'upload', '--customer', '1234567890', '--action', '55', '--since', '2026-12-01', '--yes']))
      .rejects.toMatchObject({ code: 1 })
    const summary = JSON.parse(out[out.length - 1]!)
    expect(summary).toMatchObject({ uploaded: 2000, failed: 0, aborted: true, recorded: 2000 })
    expect(summary.abortReason).toContain('quota exceeded')
    expect(adsClient.recordUploaded).toHaveBeenCalledOnce()
  })

  describe('adjust', () => {
    const adj = (o: Record<string, unknown> = {}) => ({ orderId: 1, gclid: 'G1', gbraid: null, wbraid: null, conversionDateTime: '2026-12-10T14:03:00.000Z', type: 'RESTATEMENT', valueHuf: 3900, previousValueHuf: 4250, currency: 'HUF', ...o })
    const adjArgs = ['conversions', 'adjust', '--customer', '1234567890', '--action', '55', '--since', '2026-12-01']

    it('payload shape: identified by orderId only, RETRACTION has no restatementValue, UTC datetime', () => {
      const now = new Date('2026-12-11T08:05:09.500Z')
      const { adjustments, kept } = buildConversionAdjustments('1234567890', '55', [
        adj(), adj({ orderId: 2, type: 'RETRACTION', valueHuf: undefined }), adj({ orderId: 3, gclid: null, gbraid: 'B' }),
        adj({ orderId: 4, type: 'RETRACTION', valueHuf: undefined, conversionDateTime: 'not a date' }),
      ] as never, now)
      expect(kept).toHaveLength(4) // the click date is not needed to adjust by orderId
      expect(adjustments[0]).toEqual({
        conversionAction: 'customers/1234567890/conversionActions/55', adjustmentType: 'RESTATEMENT', adjustmentDateTime: '2026-12-11 08:05:09+00:00',
        orderId: '1', restatementValue: { adjustedValue: 3900, currencyCode: 'HUF' },
      })
      expect(adjustments[1]).not.toHaveProperty('restatementValue')
      expect(adjustments[1]).toMatchObject({ adjustmentType: 'RETRACTION', orderId: '2' })
      for (const row of adjustments) expect(row).not.toHaveProperty('gclidDateTimePair')
      expect(adjustments[2]).toMatchObject({ orderId: '3' })
    })

    it('--dry-run: batches of ≤2000 to uploadConversionAdjustments, nothing sent', async () => {
      const { program } = makeProgram()
      adsClient.listAdjustments.mockResolvedValue({ adjustments: Array.from({ length: 2001 }, (_, i) => adj({ orderId: i + 1 })) })
      await program.parseAsync(['node', 'haszno', 'ads', ...adjArgs, '--dry-run'])
      expect(fetchMock).not.toHaveBeenCalled()
      expect(adsClient.listAdjustments).toHaveBeenCalledWith({ since: '2026-12-01', until: undefined })
      const objs = out.map((o) => JSON.parse(o))
      expect(objs).toHaveLength(2)
      expect(objs[0].url).toContain('/customers/1234567890:uploadConversionAdjustments')
      expect(objs[0].body.partialFailure).toBe(true)
      expect(objs[0].body.conversionAdjustments).toHaveLength(2000)
      expect(objs[1].body.conversionAdjustments).toHaveLength(1)
      expect(adsClient.recordAdjusted).not.toHaveBeenCalled()
    })

    it('--yes posts, then records only the accepted ones (RESTATEMENT with value, RETRACTION without)', async () => {
      const { program } = makeProgram()
      adsClient.listAdjustments.mockResolvedValue({ adjustments: [adj(), adj({ orderId: 2, type: 'RETRACTION', valueHuf: undefined }), adj({ orderId: 3 })] })
      fetchMock.mockResolvedValueOnce(jsonResponse({ partialFailureError: { message: 'p', details: [{ errors: [{ message: 'no such conversion', errorCode: { c: 'CONVERSION_NOT_FOUND' }, location: { fieldPathElements: [{ fieldName: 'conversionAdjustments', index: 2 }] } }] }] } }))
      await expect(program.parseAsync(['node', 'haszno', 'ads', ...adjArgs, '--yes'])).rejects.toMatchObject({ code: 1 })
      expect(String(fetchMock.mock.calls[0]![0])).toContain('uploadConversionAdjustments')
      expect(adsClient.recordAdjusted).toHaveBeenCalledWith([{ orderId: 1, type: 'RESTATEMENT', valueHuf: 3900 }, { orderId: 2, type: 'RETRACTION' }])
      expect(out.join('\n')).toContain('no such conversion')
    })

    it('without --yes in --json mode → exit 2, nothing sent', async () => {
      noTty()
      const { program } = makeProgram({ json: true })
      adsClient.listAdjustments.mockResolvedValue({ adjustments: [adj()] })
      await expect(program.parseAsync(['node', 'haszno', 'ads', ...adjArgs])).rejects.toMatchObject({ code: 2 })
      expect(fetchMock).not.toHaveBeenCalled()
    })
  })

  it('upload validates --action and --since (exit 2)', async () => {
    expect((await run(['conversions', 'upload', '--customer', '1234567890', '--action', 'x', '--since', '2026-12-01'])).code).toBe(2)
    expect((await run(['conversions', 'upload', '--customer', '1234567890', '--action', '5', '--since', '12/01'])).code).toBe(2)
    expect(adsClient.listConversions).not.toHaveBeenCalled()
  })

  it('setup --dry-run prints the UPLOAD_CLICKS create body; existing action returns its id without writing', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse([{ results: [] }]))
    expect((await run(['conversions', 'setup', '--customer', '1234567890', '--dry-run'])).code).toBe(0)
    const prev = JSON.parse(out.join('\n'))
    expect(prev.url).toContain('/customers/1234567890/conversionActions:mutate')
    expect(prev.body.operations[0].create).toEqual({ name: 'Haszno profit', type: 'UPLOAD_CLICKS', category: 'PURCHASE', status: 'ENABLED', valueSettings: { defaultCurrencyCode: 'HUF', alwaysUseDefaultValue: false } })
    out.length = 0
    fetchMock.mockReset()
    fetchMock.mockResolvedValueOnce(jsonResponse([{ results: [{ conversionAction: { id: '987', name: 'Haszno profit' } }] }]))
    expect((await run(['conversions', 'setup', '--customer', '1234567890', '--yes'])).code).toBe(0)
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(out.join('\n')).toContain('987')
  })

  it('setup creates with --yes and prints the new id', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse([{ results: [] }]))
      .mockResolvedValueOnce(jsonResponse({ results: [{ resourceName: 'customers/1234567890/conversionActions/4242' }] }))
    expect((await run(['conversions', 'setup', '--customer', '1234567890', '--yes'])).code).toBe(0)
    expect(out.join('\n')).toContain('4242')
  })
})
