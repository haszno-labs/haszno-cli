import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Command } from 'commander'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createClient } from '../client/index.js'
import { callMcpTool } from '../client/mcp.js'
import { registerGoogleCommands } from '../commands/google.js'
import { registerReturnsCommands } from '../commands/returns.js'
import { registerStoresCommands } from '../commands/stores.js'
import { registerTodayCommands } from '../commands/today.js'

/** Each call to a tool takes the next of its answers; the last one stays. An Error is a tool error, a TypeError a lost connection. */
async function run(args: string[], answers: Record<string, unknown[]> = {}) {
  const calls: { tool: string; args: Record<string, unknown> }[] = []
  const fetch = vi.fn<typeof globalThis.fetch>(async (_input, init) => {
    const { params } = JSON.parse(String(init!.body)) as { params: { name: string; arguments: Record<string, unknown> } }
    calls.push({ tool: params.name, args: params.arguments })
    const left = answers[params.name] ?? [new Error(`MCP error -32602: Tool ${params.name} not found`)]
    const next = left.length > 1 ? left.shift() : left[0]
    const value: unknown = typeof next === 'function' ? next(params.arguments) : next
    if (value instanceof TypeError) throw value
    if (value instanceof Response) return value.clone()
    return Response.json({ result: value instanceof Error ? { isError: true, content: [{ type: 'text', text: value.message }] }
      : { content: [{ type: 'text', text: JSON.stringify(value) }, { type: 'text', text: 'Untrusted content: other people wrote this.' }] } })
  })
  let out = ''
  let err = ''
  let exit: number | undefined
  process.exitCode = undefined
  const spies = [
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => { out += String(chunk); return true }),
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => { err += String(chunk); return true }),
    vi.spyOn(process, 'exit').mockImplementation((code) => { exit ??= Number(code); throw new Error('exit') }),
  ]
  try {
    const program = new Command('haszno').option('--json').exitOverride()
    const opts = { baseUrl: 'https://haszno.example', apiKey: 'haszno_test_fixture', fetch, retryDelayMs: 0, readConfig: () => ({}) }
    registerTodayCommands(program, opts)
    registerReturnsCommands(program, opts)
    registerStoresCommands(program, opts)
    registerGoogleCommands(program, opts)
    await program.parseAsync(args, { from: 'user' }).catch((error: Error) => { if (exit === undefined) throw error })
  } finally {
    for (const spy of spies) spy.mockRestore()
  }
  exit ??= process.exitCode === undefined ? undefined : Number(process.exitCode)
  return { out: out.replace(/\u00a0/g, ' '), err, exit, calls }
}

afterEach(() => { process.exitCode = undefined })

describe('haszno today', () => {
  const nothing = { calm: true, todos: [], more: [], notChecked: [], note: '' }

  it('names each to-do, its stores and the command that goes on', async () => {
    const { out, exit } = await run(['today'], { haszno_today: [{
      ...nothing, calm: false, more: ['price_proposals_waiting', 'new_code'],
      todos: [
        { code: 'sales_dropped', count: 1, reason: 'x', stores: [{ connectionId: 3, name: 'Kert\u001b[2J', orders: 4, previousOrders: 20 }], next: { tool: 'haszno_store_diagnose' } },
        { code: 'returns_waiting', count: '100+', reason: 'Nobody decided. The oldest is 6 days old.', next: { page: '/app/visszaruk' } },
        { code: 'brand_new', count: 2, reason: 'Something new.', next: { page: '/app/uj' } },
      ],
    }] })
    expect(exit).toBeUndefined()
    expect(out).toContain('haszno stores diagnose 3')
    expect(out).toContain('4 rendelés, előtte 20')
    expect(out).toMatch(/100\+[\s\S]*A legrégebbi 6 napos[\s\S]*haszno returns --status pending {2}vagy {2}https:\/\/haszno\.com\/app\/visszaruk/)
    expect(out).toMatch(/brand_new: 2\n {3}Something new\./)
    expect(out).toContain('döntésre váró árjavaslat, new_code')
    expect(out).not.toContain('\u001b')
  })

  it('says „nothing to do” only when every source was read', async () => {
    expect((await run(['today'], { haszno_today: [nothing] })).out).toContain('Ma nincs teendőd')
    const { out } = await run(['today'], { haszno_today: [{ ...nothing, calm: false, notChecked: [{ source: 'returns', why: 'HTTP 403' }] }] })
    expect(out).not.toContain('Ma nincs teendőd')
    expect(out).toContain('visszaküldések: HTTP 403')
  })

  it('explains a key that is not offered the tool', async () => {
    const { out, err, exit } = await run(['today'])
    expect([out, exit]).toEqual(['', 1])
    expect(err).toContain('ennek a kulcsnak nem kínálja')
  })
})

it('haszno approvals shows what waits with its link, and that it cannot decide', async () => {
  const none = { total: 0, items: [] }
  const answer = {
    shop: { id: 1, name: 'Teszt' }, page: 'https://haszno.com/app/jovahagyas', total: 23, actions: none, orders: null,
    apiCalls: { total: 1, items: [{ id: 12, approvalUrl: 'https://haszno.com/app/jovahagyas?kiemel=a12', method: 'DELETE', path: '/api/x/1', site: null, query: null, body: { a: '\u001b[31m' }, risk: null, expiresAt: '2026-12-27T10:00:00Z' }] },
    priceProposals: { total: 22, items: [{ id: 5, product: 'Ásó', oldPriceGross: 5000, proposedPriceGross: 4500, reason: 'piaci ár', source: 'rule:1' }] },
  }
  const { out } = await run(['approvals'], { haszno_list_approvals: [answer] })
  expect(out).toContain('kiemel=a12')
  expect(out).toContain('FIGYELEM: törlés')
  expect(out).toContain('nem állapítható meg biztosan')
  expect(out).toContain('5000 Ft → 4500 Ft')
  expect(out).toContain('… és még 21')
  expect(out).toContain('ezzel a kulccsal nem látszanak')
  expect(out).not.toContain('\u001b')
  expect(JSON.parse((await run(['approvals', '--json'], { haszno_list_approvals: [answer] })).out)).toEqual(answer)
})

describe('haszno returns and reviews', () => {
  const row = (id: number, status: string) => ({ id, orderId: id * 10, reason: 'serult', reasonDetail: null, status, createdAt: '2026-12-20T10:00:00Z', refundAmount: null })

  it('finds a status on a later page and does not call an unread rest „none”', async () => {
    const next = { tool: 'haszno_list_returns', arguments: { limit: 100, offset: 100 } }
    const pages = () => [{ returns: [row(2, 'refunded')], total: 2, next }, { returns: [row(1, 'pending')], total: 2 }]
    const { out, calls } = await run(['returns', '--status', 'pending', '--json'], { haszno_list_returns: pages() })
    expect(calls.map((c) => c.args)).toEqual([{ limit: 100 }, { limit: 100, offset: 100 }])
    expect(JSON.parse(out)).toMatchObject({ total: 2, read: 2, found: 1, incomplete: false, returns: [{ id: 1 }] })
    const endless = await run(['returns', '--status', 'pending'], { haszno_list_returns: [{ returns: [row(2, 'refunded')], total: 5000, next }] })
    expect(endless.calls).toHaveLength(10)
    expect(endless.out).toContain('A régebbiek')
  })

  it('shows reviews and passes the filters on', async () => {
    const review = { id: 4, rating: 1, text: 'Rossz\u001b[2J', reviewer: null, product: 'Ásó', status: 'pending', createdAt: '2026-12-20T10:00:00Z' }
    const { out, calls } = await run(['reviews', '--max-rating', '2'], { haszno_list_reviews: [{ found: 3, read: 9, averageRating: 4.2, waiting: 1, reviews: [review] }] })
    expect(calls[0]!.args).toEqual({ maxRating: 2, limit: 20 })
    expect(out).toContain('#4  1/5  Ásó')
    expect(out).toContain('3 találatból 1 látszik')
    expect(out).not.toContain('\u001b')
    expect((await run(['reviews', '--max-rating', '6'])).exit).toBe(2)
  })
})

describe('haszno stores diagnose', () => {
  const answer = {
    connectionId: 3, name: 'Kert', domain: 'kert.hu', platform: 'shopify', periodDays: 30, change: 'drop', sales: { state: 'ready', orders: 10, previousOrders: 40, changePct: -75, ordersToday: 0 },
    findings: [
      { code: 'level_changed_on', evidence: { day: '2026-12-10', perDayBefore: 1.5, perDayAfter: 0.2 } },
      { code: 'products_sell_less', evidence: { products: [{ title: 'Ásó', usualUnits: 12, unitsNow: null, atMost: 2 }] } },
      { code: 'google_places_lost', evidence: { from: '2026-12-01', to: '2026-12-22', worse: 1, searches: [{ keyword: 'ásó', before: 4, now: 0 }] } },
      { code: 'new_finding', evidence: {}, mayMean: 'Something.' },
    ],
    checked: ['sales'], notChecked: [{ source: 'stock', why: 'Never read.' }],
  }

  it('tells facts, possibilities and what is unknown', async () => {
    const { out, calls } = await run(['stores', 'diagnose', '3', '--period', '7'], { haszno_store_diagnose: [answer] })
    expect(calls[0]!.args).toEqual({ connectionId: 3, period: '7' })
    expect(out).toContain('2026-12-10 (napi 1,5 rendelés helyett 0,2)')
    expect(out).toContain('Ásó: legfeljebb 2 db, máskor kb. 12')
    expect(out).toContain('ásó: 4. hely → nincs a mért helyek között')
    expect(out).toMatch(/new_finding\n {4}Lehetséges: Something\./)
    expect(out).toContain('készlet: Never read.')
  })

  it('needs no id with one store, asks for it with several, and refuses a period the server lacks', async () => {
    expect((await run(['stores', 'diagnose'], { haszno_store_diagnose: [answer] })).calls[0]!.args).toEqual({ period: '30' })
    const several = await run(['stores', 'diagnose'], { haszno_store_diagnose: [new Error('Several stores are connected: give connectionId. Known: 3 (Kert).')] })
    expect([several.exit, several.err]).toEqual([1, expect.stringContaining('Több boltod van bekötve')])
    expect((await run(['stores', 'diagnose', '3', '--period', '90'])).exit).toBe(2)
  })
})

describe('haszno google topic', () => {
  it('never presents Haszno-index places as Google places', async () => {
    const answer = { domain: 'pelda.hu', measured: true, report: 'https://haszno.com/x', source: 'Haszno-index', searches: [{ query: 'ásó', place: null, checkedResults: 100, leaders: ['a.hu'] }], topicShares: [{ domain: 'a.hu', sharePct: 40 }] }
    const { out, calls } = await run(['google', 'topic', 'https://Pelda.hu/lap'], { haszno_site_topic: [answer] })
    expect(calls).toEqual([{ tool: 'haszno_site_topic', args: { domain: 'pelda.hu', part: 'google' } }])
    expect(out).toContain('nem Google-helyezések')
    expect(out).toContain('nincs az első 100 között')
  })

  it('says that the day’s allowance is used up, not to wait a minute', async () => {
    const { err, exit, calls } = await run(['google', 'topic', 'pelda.hu'], { haszno_site_topic: [new Error("Hiba (429): You have used up today's visibility scans. Try again tomorrow.")] })
    expect([exit, calls.length]).toEqual([1, 1])
    expect(err).toContain('mai kerete elfogyott')
    expect(err).toContain('próbáld újra holnap')
    expect(err).not.toContain('egy percet')
  })

  it.each([
    ['a lost connection', new TypeError('fetch failed')], ['a gateway timeout', new Response('', { status: 504 })],
    ['a page instead of the answer', new Response('<html>')], ['a server fault', new Error('Hiba (500): Internal error')],
  ])('says after %s that the try may have counted, and sends it once', async (_name, first) => {
    const { err, exit, calls } = await run(['google', 'topic', 'pelda.hu'], { haszno_site_topic: [first] })
    expect([exit, calls.length]).toEqual([1, 1])
    expect(err).toContain('már számíthatott a napi keretbe')
  })

  it('says that a read-only key cannot start it', async () => {
    const { err, exit } = await run(['google', 'topic', 'pelda.hu'])
    expect([exit, err]).toEqual([1, expect.stringContaining('írási (write) jogú kulcs')])
    expect((await run(['google', 'topic', 'pelda'])).exit).toBe(2)
  })
})

describe('haszno stores texts bulk', () => {
  const id = '3f2b8c1e-0a4d-4c5b-9e6f-112233445566'
  const file = (content: unknown) => {
    const path = join(mkdtempSync(join(tmpdir(), 'haszno-bulk-')), 'texts.json')
    writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content))
    return path
  }
  const items = [{ productId: 17, textsVersion: 'v1', seoTitle: 'Új cím' }, { productId: 18, textsVersion: 'v2', seoDescription: null }]
  const waiting = { productId: 17, title: 'Ásó', status: 'waiting', undoable: true, changes: { seoTitle: { before: null, after: 'Új\u001b[2J cím' } } }
  const preview = { operationId: id, status: 'preview', total: 1, saved: 0, refused: 0, left: 1, savesLeftThisHour: 60, items: [waiting], problems: [{ productId: 18, code: 'changed', error: 'x' }] }
  const state = (status: string, saved: number, more: object = {}) => ({ operationId: id, status, total: 2, saved, refused: 0, left: 2 - saved, items: [], ...more })
  const time = { stopped: { code: 'time', message: 'x' } }
  const SAVE = 'haszno_store_apply_text_batch'

  it('previews the file, names what was left out and how to save', async () => {
    const { out, exit, calls } = await run(['stores', 'texts', 'bulk', 'preview', '3', file({ items })], { haszno_store_preview_text_batch: [preview] })
    expect(exit).toBeUndefined()
    expect(calls).toEqual([{ tool: 'haszno_store_preview_text_batch', args: { connectionId: 3, items } }])
    expect(out).toMatch(/ELŐNÉZET[\s\S]*#18 {2}megváltozott a boltban/)
    expect(out).toContain(`haszno stores texts bulk save 3 ${id} --yes`)
    expect(out).not.toContain('\u001b')
  })

  it('ends with 1 when nothing can be saved, with the reasons on stdout', async () => {
    const { out, exit } = await run(['stores', 'texts', 'bulk', 'preview', '3', file(items), '--json'], { haszno_store_preview_text_batch: [{ ...preview, operationId: null, status: 'nothing_to_save', total: 0, items: [] }] })
    expect([exit, JSON.parse(out).problems.length]).toEqual([1, 1])
  })

  it.each([
    ['no JSON', '{'], ['an empty list', []], ['too many', Array.from({ length: 51 }, (_, i) => ({ ...items[0], productId: i + 1 }))], ['twice the same', [items[0], items[0]]],
    ['no version', [{ productId: 1, seoTitle: 'a' }]], ['no text', [{ productId: 1, textsVersion: 'v' }]], ['an unknown field', [{ ...items[0], title: 'a' }]],
    ['an empty text', [{ ...items[0], seoTitle: ' ' }]], ['a removed description', [{ ...items[0], description: null }]], ['a long title', [{ ...items[0], seoTitle: 'a'.repeat(201) }]],
  ])('refuses a file with %s before anything is sent', async (_name, content) => {
    const { exit, calls } = await run(['stores', 'texts', 'bulk', 'preview', '3', file(content)])
    expect([exit, calls.length]).toEqual([2, 0])
  })

  it('saves nothing without --yes', async () => {
    const { out, calls } = await run(['stores', 'texts', 'bulk', 'save', '3', id], { haszno_store_get_text_batch: [preview] })
    expect(calls.map((c) => c.tool)).toEqual(['haszno_store_get_text_batch'])
    expect(out).toContain('nem mentettünk semmit')
  })

  it('asks again with the same id after a lost answer, a server fault, a running save and the end of a call', async () => {
    const { out, exit, calls } = await run(['stores', 'texts', 'bulk', 'save', '3', id, '--yes', '--json'], {
      [SAVE]: [new TypeError('fetch failed'), new Response('', { status: 504 }), state('running', 0), state('partial', 1, time), state('applied', 2)],
    })
    expect(exit).toBeUndefined()
    expect(calls).toHaveLength(5)
    expect(new Set(calls.map((c) => JSON.stringify(c)))).toEqual(new Set([JSON.stringify({ tool: SAVE, args: { connectionId: 3, operationId: id, confirm: true } })]))
    expect(JSON.parse(out)).toMatchObject({ status: 'applied', saved: 2 })
  })

  it('stops at the hourly limit and after no progress, and says what is left', async () => {
    const limited = await run(['stores', 'texts', 'bulk', 'save', '3', id, '--yes'], { [SAVE]: [state('partial', 1, { stopped: { code: 'hourly_limit', message: 'x' }, items: [{ ...waiting, changes: undefined }] })] })
    expect([limited.exit, limited.calls.length]).toEqual([1, 1])
    expect(limited.out).toContain('óránkénti mentési kerete betelt')
    expect(limited.out).toContain('Még vár: 17')
    const stuck = await run(['stores', 'texts', 'bulk', 'save', '3', id, '--yes'], { [SAVE]: [state('partial', 0, time)] })
    expect([stuck.exit, stuck.calls.length]).toEqual([1, 2])
  })

  it('gives up after three lost answers and says that repeating is safe', async () => {
    const { out, err, exit, calls } = await run(['stores', 'texts', 'bulk', 'save', '3', id, '--yes'], { [SAVE]: [new TypeError('fetch failed')] })
    expect([out, exit, calls.length]).toEqual(['', 1, 3])
    expect(err).toContain('biztonságosan megismételhető')
  })

  it('does not repeat a refusal, and explains an expired preview', async () => {
    const { err, exit, calls } = await run(['stores', 'texts', 'bulk', 'save', '3', id, '--yes'], { [SAVE]: [new Error('Error (409): The preview has expired. Make a new one.')] })
    expect([exit, calls.length]).toEqual([1, 1])
    expect(err).toContain('Az előnézet lejárt')
    expect(err).not.toContain('megismételhető')
  })

  it('takes back a batch only through a new preview, and needs a real id', async () => {
    const { calls } = await run(['stores', 'texts', 'bulk', 'undo', '3', id], { haszno_store_preview_text_batch: [preview] })
    expect(calls).toEqual([{ tool: 'haszno_store_preview_text_batch', args: { connectionId: 3, undoOf: id } }])
    expect((await run(['stores', 'texts', 'bulk', 'save', '3', 'abc', '--yes'])).exit).toBe(2)
  })

  describe('with descriptions the server shortened', () => {
    const GET = 'haszno_store_get_text_batch'
    const PREVIEW = 'haszno_store_preview_text_batch'
    const long = (n: number) => `${n}: ${'szöveg '.repeat(300)}VÉGE${n}`
    const item = (n: number, text: string) => ({ productId: n, title: `T${n}`, status: 'waiting', undoable: true, changes: { description: { before: `régi ${n}`, after: text } } })
    const numbers = Array.from({ length: 50 }, (_, i) => i + 1)
    const big = (status = 'preview') => ({
      operationId: id, status, total: 50, saved: 0, refused: 0, left: 50, savesLeftThisHour: 60, problems: [],
      items: numbers.map((n) => item(n, n === 50 ? 'rövid' : `${long(n).slice(0, 400)}…`)), cutTexts: numbers.slice(0, 49),
    })
    /** A read of one product is whole, a read of the batch is not. */
    const reads = (status?: string) => [(args: Record<string, unknown>) => {
      const only = args['productIds'] as number[] | undefined
      return only ? { ...big(status), cutTexts: undefined, items: only.map((n) => item(n, long(n))) } : big(status)
    }]
    const singles = (calls: { tool: string; args: Record<string, unknown> }[]) => calls.filter((c) => c.args['productIds'])

    it.each([
      ['preview', () => ['preview', '3', file(items)]], ['save without --yes', () => ['save', '3', id]], ['status', () => ['status', '3', id]], ['undo', () => ['undo', '3', id]],
    ])('%s --json has every text whole, with one read per shortened product', async (_name, args) => {
      const { out, err, exit, calls } = await run(['stores', 'texts', 'bulk', ...args(), '--json'], { [PREVIEW]: [big()], [GET]: reads() })
      const answer = JSON.parse(out)
      expect([exit, err]).toEqual([undefined, ''])
      expect(answer.items.map((i: ReturnType<typeof item>) => i.changes.description.after)).toEqual(numbers.map((n) => (n === 50 ? 'rövid' : long(n))))
      expect(answer).not.toHaveProperty('cutTexts')
      expect(answer).not.toHaveProperty('incomplete')
      expect(singles(calls).map((c) => c.args['productIds'])).toEqual(numbers.slice(0, 49).map((n) => [n]))
    })

    it.each([['preview', () => ['preview', '3', file(items)]], ['save without --yes', () => ['save', '3', id]], ['undo', () => ['undo', '3', id]]])('%s tells the real length', async (_name, args) => {
      const { out, exit } = await run(['stores', 'texts', 'bulk', ...args()], { [PREVIEW]: [big()], [GET]: reads() })
      expect(exit).toBeUndefined()
      expect(out).toContain(`Leírás (${long(1).length} karakter)`)
      expect(out).not.toContain('(401 karakter)')
      expect(out).toContain('--yes')
    })

    it('repeats a read that failed once', async () => {
      const one = { ...big(), items: [big().items[0]], cutTexts: [1] }
      const { out, exit, calls } = await run(['stores', 'texts', 'bulk', 'preview', '3', file(items), '--json'], { [PREVIEW]: [one], [GET]: [new Response('', { status: 503 }), ...reads()] })
      expect([exit, calls.length]).toEqual([undefined, 3])
      expect(JSON.parse(out).items[0].changes.description.after).toBe(long(1))
    })

    it('asks for no approval of a text it could not show, and stops reading', async () => {
      const failing = { [PREVIEW]: [big()], [GET]: [new Error('Error (404): This store has no such text batch.')] }
      const text = await run(['stores', 'texts', 'bulk', 'preview', '3', file(items)], failing)
      expect(text.exit).toBe(1)
      expect(singles(text.calls).length).toBeLessThanOrEqual(4)
      expect(text.out).toContain('CSAK AZ ELEJE')
      expect(text.out).toContain('Így ne hagyd jóvá')
      expect(text.out).not.toContain('(401 karakter)')
      expect(text.out).not.toContain('--yes')
      const json = await run(['stores', 'texts', 'bulk', 'preview', '3', file(items), '--json'], failing)
      expect([json.exit, JSON.parse(json.err).code]).toEqual([1, 'texts_incomplete'])
      expect(JSON.parse(json.out)).toMatchObject({ incomplete: true, cutTexts: numbers.slice(0, 49) })
    })

    it('does not take an answer that is still shortened for the whole text', async () => {
      const { exit, out } = await run(['stores', 'texts', 'bulk', 'save', '3', id, '--json'], { [GET]: [big()] })
      expect([exit, JSON.parse(out).incomplete]).toEqual([1, true])
    })
  })

  it('needs a key that may write', async () => {
    const { err, exit } = await run(['stores', 'texts', 'bulk', 'preview', '3', file(items)], { haszno_store_preview_text_batch: [new Error('This operation requires a write-scope token.')] })
    expect([exit, err]).toEqual([1, expect.stringContaining('írási (write) jogú kulcs')])
  })
})

it('tells a missing sign-in from a key of the wrong kind', async () => {
  for (const name of ['HASZNO_API_TOKEN', 'HASZNO_API_KEY', 'HASZNO_BASIC', 'ARFUTAR_API_KEY', 'ARFUTAR_BASIC']) vi.stubEnv(name, '')
  const fetch = vi.fn<typeof globalThis.fetch>()
  for (const [apiKey, code] of [[undefined, 'unauthenticated'], ['old-key', 'shop_token_required']] as const) {
    const opts = { baseUrl: 'https://haszno.example', apiKey, fetch, readConfig: () => ({}) }
    await expect(createClient(opts).booking.getSetup()).rejects.toMatchObject({ code })
    await expect(callMcpTool('haszno_today', {}, opts)).rejects.toMatchObject({ code })
  }
  expect(fetch).not.toHaveBeenCalled()
  vi.unstubAllEnvs()
})

it.each([['Try again in an hour.', 'egy óra múlva'], ['Próbáld újra holnap.', 'holnap'], ['Túl sok lekérdezés.', 'egy percet']])('a 429 that says „%s” gets a hint that fits', async (message, hint) => {
  const { err } = await run(['reviews'], { haszno_list_reviews: [new Error(`Error (429): ${message}`)] })
  expect(err.split('→')[1]).toContain(hint)
})
