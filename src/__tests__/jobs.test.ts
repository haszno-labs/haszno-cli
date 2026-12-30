/**
 * Tests for `haszno jobs` — mocked fetch, no live network.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { Command } from 'commander'
import { createShopClient } from '../client/shop.js'
import { registerJobsCommands } from '../commands/jobs.js'

const BASE = 'https://haszno.com'
const TOKEN = 'haszno_testtoken123'

type Call = { url: string; method: string; body: unknown }

function setup(routes: Record<string, unknown>) {
  const calls: Call[] = []
  const fn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url).replace(BASE, '')
    const method = init?.method ?? 'GET'
    calls.push({ url: u, method, body: init?.body ? JSON.parse(init.body as string) : undefined })
    const key = `${method} ${u}`
    if (!(key in routes)) return new Response(JSON.stringify({ error: 'nincs' }), { status: 404 })
    const route = routes[key]
    const { status, body } = typeof route === 'function' ? (route as () => { status: number; body: unknown })() : { status: 200, body: route }
    return new Response(JSON.stringify(body), { status })
  }) as unknown as typeof fetch
  const sc = createShopClient({ baseUrl: BASE, apiKey: TOKEN, fetch: fn, readConfig: () => ({}) })
  const prog = new Command().name('haszno').option('--json').exitOverride()
  registerJobsCommands(prog, sc)
  return { prog, calls }
}

function capture() {
  const out: string[] = []
  const err: string[] = []
  const a = vi.spyOn(process.stdout, 'write').mockImplementation((s) => { out.push(String(s)); return true })
  const b = vi.spyOn(process.stderr, 'write').mockImplementation((s) => { err.push(String(s)); return true })
  return { text: () => out.join(''), errText: () => err.join(''), restore() { a.mockRestore(); b.mockRestore() } }
}

function mockExit() {
  return vi.spyOn(process, 'exit').mockImplementation((() => {
    throw new Error('process.exit called')
  }) as typeof process.exit)
}

const DESC = 'Keresünk egy megbízható kollégát a csapatunkba, aki szeret emberekkel dolgozni.'
const baseArgs = ['jobs', 'post', '--title', 'Pultos', '--description', DESC, '--contact-email', 'hr@ceg.hu', '--county', 'Budapest', '--city', 'Budapest', '--contact-name', 'HR Csapat']
const PROFILE_URL = '/api/v1/shop/my/seller-profile'

const ad = (over: Record<string, unknown> = {}) => ({
  id: 9, title: 'Pultos', status: 'aktiv', category: 'szolgaltatas', subcategory: 'allas', priceGross: 500000,
  attrs: { allas_tipus: 'ajanlat', szakterulet: 'vendeglatas' }, reserved: false, images: [], ...over,
})

let restore: Array<() => void> = []
afterEach(() => { restore.forEach((r) => r()); restore = [] })

function arm() {
  const cap = capture()
  const exit = mockExit()
  restore.push(() => cap.restore(), () => exit.mockRestore())
  return { cap, exit }
}

describe('haszno jobs post', () => {
  it('sends the job body shape and prints id + URL', async () => {
    const { cap } = arm()
    const { prog, calls } = setup({
      [`GET ${PROFILE_URL}`]: { sellerType: 'kereskedo', companyName: 'Teszt Kft.' },
      'POST /api/v1/shop/ads': ad(),
    })
    await prog.parseAsync([...baseArgs, '--field', 'vendeglatas', '--employment', 'teljes', '--salary', '500000', '--headcount', '2', '--yes'], { from: 'user' })
    const post = calls.find((c) => c.method === 'POST')!
    const b = post.body as Record<string, any>
    expect(b.category).toBe('szolgaltatas')
    expect(b.subcategory).toBe('allas')
    expect(b.priceGross).toBe(500000)
    expect(b.attrs).toMatchObject({
      allas_tipus: 'ajanlat', szakterulet: 'vendeglatas', foglalkoztatas: 'teljes',
      ber_idoszak: 'ho', ber_tipus: 'brutto', letszam: 2,
    })
    expect(cap.text()).toContain('#9')
    expect(cap.text()).toContain('https://haszno.com/hirdetes/9')
  })

  it('rejects an invalid enum without any request', async () => {
    const { exit } = arm()
    const { prog, calls } = setup({})
    await expect(prog.parseAsync([...baseArgs, '--field', 'bogus', '--yes'], { from: 'user' })).rejects.toThrow('process.exit called')
    expect(exit).toHaveBeenCalledWith(2)
    expect(calls).toHaveLength(0)
  })

  it('refuses a non-company profile', async () => {
    const { exit, cap } = arm()
    const { prog, calls } = setup({ [`GET ${PROFILE_URL}`]: { sellerType: 'maganszemely', companyName: null } })
    await expect(prog.parseAsync([...baseArgs, '--yes'], { from: 'user' })).rejects.toThrow('process.exit called')
    expect(exit).toHaveBeenCalledWith(1)
    expect(cap.errText()).toContain('kereskedo')
    expect(calls.some((c) => c.method === 'POST')).toBe(false)
  })

  it('refuses without --yes when stdin is not a TTY', async () => {
    const { exit } = arm()
    const tty = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')
    Object.defineProperty(process.stdin, 'isTTY', { value: false, configurable: true })
    restore.push(() => { if (tty) Object.defineProperty(process.stdin, 'isTTY', tty); else delete (process.stdin as any).isTTY })
    const { prog, calls } = setup({ [`GET ${PROFILE_URL}`]: { sellerType: 'kereskedo', companyName: 'X' } })
    await expect(prog.parseAsync(baseArgs, { from: 'user' })).rejects.toThrow('process.exit called')
    expect(exit).toHaveBeenCalledWith(1)
    expect(calls.some((c) => c.method === 'POST')).toBe(false)
  })

  it('dry-run sends nothing', async () => {
    const { cap } = arm()
    const { prog, calls } = setup({})
    await prog.parseAsync([...baseArgs, '--salary', '1000', '--dry-run'], { from: 'user' })
    expect(calls).toHaveLength(0)
    expect(cap.text()).toContain('"subcategory": "allas"')
  })

  it('rejects a too-short description', async () => {
    const { exit } = arm()
    const { prog, calls } = setup({})
    await expect(
      prog.parseAsync(['jobs', 'post', '--title', 'X', '--description', 'rövid', '--contact-email', 'a@b.hu', '--yes'], { from: 'user' }),
    ).rejects.toThrow('process.exit called')
    expect(exit).toHaveBeenCalledWith(2)
    expect(calls).toHaveLength(0)
  })
  it('rejects a missing county without any request', async () => {
    const { exit } = arm()
    const { prog, calls } = setup({})
    const args = baseArgs.filter((a, k) => a !== '--county' && baseArgs[k - 1] !== '--county')
    await expect(prog.parseAsync([...args, '--yes'], { from: 'user' })).rejects.toThrow('process.exit called')
    expect(exit).toHaveBeenCalledWith(2)
    expect(calls).toHaveLength(0)
  })
})

describe('haszno jobs list / edit / close / reopen / fields', () => {
  it('list filters out non-job ads', async () => {
    const { cap } = arm()
    const { prog } = setup({
      'GET /api/v1/shop/my/ads': [
        ad({ applicationCount: 3, unreadApplications: 1 }),
        ad({ id: 10, title: 'Bicikli', subcategory: 'kerekpar', category: 'sport' }),
      ],
    })
    await prog.parseAsync(['jobs', 'list'], { from: 'user' })
    expect(cap.text()).toContain('Pultos')
    expect(cap.text()).toContain('3 (1 új)')
    expect(cap.text()).not.toContain('Bicikli')
  })

  it('edit refuses a non-job ad', async () => {
    const { exit } = arm()
    const { prog, calls } = setup({ 'GET /api/v1/shop/my/ads': [ad({ id: 10, subcategory: 'kerekpar' })] })
    await expect(prog.parseAsync(['jobs', 'edit', '10', '--title', 'Új'], { from: 'user' })).rejects.toThrow('process.exit called')
    expect(exit).toHaveBeenCalledWith(1)
    expect(calls.some((c) => c.method === 'PUT')).toBe(false)
  })

  it('edit PUTs the changed fields and keeps other attrs', async () => {
    arm()
    const existing = { ...ad(), description: DESC, negotiable: false, condition: 'uj', county: '', city: '', contactName: '', contactPhone: null, contactEmail: 'hr@ceg.hu', showPhone: false, resellable: false, partnerCommissionPct: 0 }
    const { prog, calls } = setup({
      'GET /api/v1/shop/my/ads': [existing],
      'GET /api/v1/shop/my/ads/9': existing,
      'PUT /api/v1/shop/ads/9': existing,
    })
    await prog.parseAsync(['jobs', 'edit', '9', '--workplace', 'hibrid'], { from: 'user' })
    const put = calls.find((c) => c.method === 'PUT')!
    expect((put.body as any).attrs).toMatchObject({ allas_tipus: 'ajanlat', szakterulet: 'vendeglatas', munkavegzes: 'hibrid' })
  })

  it('close / reopen set the status', async () => {
    arm()
    const { prog, calls } = setup({ 'GET /api/v1/shop/my/ads': [ad()], 'POST /api/v1/shop/ads/9/status': ad() })
    await prog.parseAsync(['jobs', 'close', '9'], { from: 'user' })
    await prog.parseAsync(['jobs', 'reopen', '9'], { from: 'user' })
    expect(calls.filter((c) => c.method === 'POST').map((c) => (c.body as any).status)).toEqual(['szunetel', 'aktiv'])
  })

  it('close refuses a non-job ad', async () => {
    const { exit } = arm()
    const { prog, calls } = setup({ 'GET /api/v1/shop/my/ads': [ad({ id: 10, subcategory: 'kerekpar', category: 'sport' })] })
    await expect(prog.parseAsync(['jobs', 'close', '10'], { from: 'user' })).rejects.toThrow('process.exit called')
    expect(exit).toHaveBeenCalledWith(1)
    expect(calls.some((c) => c.method === 'POST')).toBe(false)
  })

  it('fields prints values offline', async () => {
    const { cap } = arm()
    const { prog, calls } = setup({})
    await prog.parseAsync(['jobs', 'fields'], { from: 'user' })
    expect(calls).toHaveLength(0)
    expect(cap.text()).toContain('Távmunka')
    expect(cap.text()).toContain('5_plusz')
  })
})

describe('haszno jobs search / best / chance', () => {
  const exit = mockExit()
  afterEach(() => { exit.mockClear() })
  const job = (over: Record<string, unknown> = {}) => ({
    id: 7, title: 'Raktáros', company: 'Minta Kft.', location: { text: 'Gyula', countries: ['HU'], remote: false }, distanceKm: 16,
    salary: { min: 400000, max: null, currency: 'HUF', period: 'ho' }, trust: { score: 81, level: 'high', warning: false },
    hasznoUrl: 'https://haszno.com/hu/allasok/kulso/7', ...over,
  })
  const chance = { score: 39, level: 'low', method: 'keywords', met: ['leltár'], missing: ['angol nyelv', 'Targoncavezetői jogosítvány'], blockers: ['Targoncavezetői jogosítvány'], summary: 'Összegzés.' }
  const run = async (routes: Record<string, unknown>, ...args: string[]) => {
    const { prog, calls } = setup(routes)
    const io = capture()
    let failed = false
    try { await prog.parseAsync(['node', 'haszno', 'jobs', ...args]) } catch { failed = true } finally { io.restore() }
    return { out: io.text(), err: io.errText(), calls, failed }
  }

  it('search sends the town and prints how it was read, the distance and a scam warning', async () => {
    const url = '/api/v1/shop/agent/jobs?place=B%C3%A9k%C3%A9scsaba&km=20&pageSize=10&q=rakt%C3%A1ros'
    const r = await run({ [`GET ${url}`]: { items: [job({ title: 'Rak\u001b[31mtáros' }), job({ id: 8, trust: { score: 20, level: 'low', warning: true } })], total: 2, page: 1, understood: { q: 'raktáros', place: 'Békéscsaba', km: 20 } } },
      'search', 'raktáros', '--place', 'Békéscsaba', '--km', '20')
    expect(r.calls.map((c) => c.url)).toEqual([url])
    expect(r.out).toContain('raktáros · Békéscsaba és 20 km-es környéke')
    expect(r.out).toContain('Gyula (16 km)')
    expect(r.out.match(/Csalásra utaló jel/g)).toHaveLength(1)
    expect(r.out).not.toContain('\u001b')
  })

  it('search with no result offers the wider searches as commands', async () => {
    const r = await run({ 'GET /api/v1/shop/agent/jobs?pageSize=10&q=bolti+elad%C3%B3': { items: [], total: 0, page: 1, suggestions: [
      { change: 'larger_km', params: { q: 'bolti eladó', place: 'Gyula', km: '60', pageSize: '10' }, total: 4 },
      { change: 'without_place', params: { q: 'x', minTrust: '70' }, total: 1 },
    ] } }, 'search', 'bolti', 'eladó')
    expect(r.out).toContain("haszno jobs search 'bolti eladó' --place Gyula --km 60   # 4 állás")
    expect(r.out).not.toContain('1 állás')
  })

  it('an empty town is refused before any request', async () => {
    const r = await run({}, 'search', '--place', ' ')
    expect(r.failed).toBe(true)
    expect(r.calls).toEqual([])
  })

  it('a wrong radius is refused before any request', async () => {
    const r = await run({}, 'search', '--km', '500')
    expect(r.failed).toBe(true)
    expect(r.calls).toEqual([])
  })

  it('best with a radius but no town is refused before any request', async () => {
    const r = await run({}, 'best', '--km', '10')
    expect(r.failed).toBe(true)
    expect(r.calls).toEqual([])
  })

  it('best without a match blames the filters, also without an uploaded CV', async () => {
    const r = await run({ 'GET /api/v1/shop/agent/jobs/best?country=XX&limit=10': { hasCv: false, considered: 0, items: [] } }, 'best', '--country', 'XX')
    expect(r.out).toBe('Nincs hozzád illő állás ezekkel a szűrőkkel.\n')
  })

  it('invisible characters of a posting do not reach the terminal', async () => {
    const r = await run({ 'GET /api/v1/shop/agent/jobs?pageSize=10': { items: [{ ...job(), title: 'Rakt\u202eáros\u200b \u001b]0;pwn\u0007' }], total: 1, page: 1 } }, 'search')
    expect(r.out).toContain('Raktáros')
    expect(r.out).not.toMatch(/[\u001b\u202e\u200b]|pwn/)
  })

  it('best and chance print the score, what is there and what may decide', async () => {
    const best = await run({ 'GET /api/v1/shop/agent/jobs/best?limit=3': { hasCv: true, considered: 9, items: [{ ...job(), chance }] } }, 'best', '--limit', '3')
    expect(best.out).toContain('illik: 39/100 (kevés)')
    expect(best.out).toContain('Nem annak az esélye, hogy felvesznek')
    const one = await run({ 'GET /api/v1/shop/agent/jobs/7/chance': { jobId: 7, chance, cvTips: [{ title: 'T', after: 'Írd bele.' }] } }, 'chance', '7')
    expect(one.out).toContain('Megvan:\n  - leltár')
    expect(one.out).toContain('Hiányzik az önéletrajzodból:\n  - angol nyelv\n\nEzen múlhat:\n  - Targoncavezetői jogosítvány')
    expect(one.out).toContain('T: Írd bele.')
  })

  it('--json gives the raw answer', async () => {
    const answer = { jobId: 7, chance, cvTips: [] }
    const { prog } = setup({ 'GET /api/v1/shop/agent/jobs/7/chance': answer })
    const io = capture()
    await prog.parseAsync(['node', 'haszno', '--json', 'jobs', 'chance', '7'])
    io.restore()
    expect(JSON.parse(io.text())).toEqual(answer)
  })

  it('a server without the route is not reported as a missing job', async () => {
    const r = await run({}, 'chance', '7')
    expect(r.failed).toBe(true)
    expect(r.err).toContain('még nem ismeri')
  })
  it('tells a missing job, a missing CV and an old server apart', async () => {
    const said = async (status: number, body: unknown, ...args: string[]) => {
      const path = args[0] === 'best' ? '/best?limit=10' : '/7/chance'
      const r = await run({ [`GET /api/v1/shop/agent/jobs${path}`]: () => ({ status, body }) }, ...args)
      expect(r.failed).toBe(true)
      return r.err
    }
    const gone = await said(404, { error: 'Állás nem található.' }, 'chance', '7')
    expect(gone).toContain('Állás nem található')
    expect(gone).not.toContain('még nem ismeri')
    expect(await said(400, { error: 'Érvénytelen állás.' }, 'best')).toContain('még nem ismeri')
    expect(await said(409, { error: 'x', code: 'no_cv' }, 'best')).toContain('haszno.com/oneletrajzom')
  })

  it('says when the server did not use the town', async () => {
    const r = await run({ 'GET /api/v1/shop/agent/jobs?place=Gyula&pageSize=10': { items: [job()], total: 1, page: 1 } }, 'search', '--place', 'Gyula')
    expect(r.err).toContain('bárhol lehetnek')
    expect(r.out).toContain('legalább 400')
  })
})
