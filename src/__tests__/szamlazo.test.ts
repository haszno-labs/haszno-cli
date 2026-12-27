import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Command } from 'commander'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { registerSzamlazoCommands } from '../commands/szamlazo.js'

const P = '/api/shop/szamlazo'
const KEY = 'key-for-the-test'
const seller = { name: 'Minta Bolt Kft.', taxNumber: '00000017-2-42' }
const overview = { environment: 'test', liveAvailable: false, seller, defaultDueDays: 8, nav: { test: { saved: true }, live: { saved: false } }, waiting: 0, rejected: 1 }
const lines = [{ name: 'Póló', unit: 'db', qty: 2, unitNet: 3929.13, vat: '27', net: 7858, vatAmount: 2122, gross: 9980 }]
const totals = { net: 7858, vat: 2122, gross: 9980 }
const view = { id: 7, number: 'TESZT-H1-2026-00007', kind: 'normal', environment: 'test', issueDate: '2026-12-27', buyerName: 'Kiss\u001b[31m Anna', grossHuf: 9980, orderId: null, nav: { status: 'accepted', messages: [] }, related: null }
const detail = { ...view, snapshot: { seller, buyer: { kind: 'private', name: 'Kiss Anna', address: { zip: '1011', city: 'Budapest', street: 'Fő utca 1.' } }, lines, totals, deliveryDate: '2026-12-27', dueDate: '2026-12-27', paymentMethod: 'card', paid: true, note: null } }
const ISSUE = ['issue', '--name', 'Kiss Anna', '--zip', '1011', '--city', 'Budapest', '--street', 'Fő utca 1.', '--line', 'Póló;2;4990;27%', '--gross', '--payment', 'card', '--delivery-date', '2026-12-27']

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'szamlazo-')) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }); process.exitCode = 0 })

async function run(args: string[], routes: Record<string, unknown> = {}) {
  const calls: { route: string; body?: any }[] = []
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const url = new URL(String(input))
    const route = `${init!.method} ${url.pathname.replace(P, '')}${url.search}`
    calls.push({ route, ...(init!.body ? { body: JSON.parse(String(init!.body)) } : {}) })
    const found = { 'GET ': overview, 'POST /preview': { lines, totals }, 'GET /invoices/7': detail, 'POST /invoices': detail, ...routes }[route]
    if (found instanceof Error) throw found
    return found instanceof Response ? found : found === undefined ? Response.json({ error: 'nincs', code: 'szamlazo_not_found' }, { status: 404 }) : Response.json(found)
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
    registerSzamlazoCommands(program, { baseUrl: 'https://haszno.example', apiKey: 'haszno_test_fixture', fetch, retryDelayMs: 0 })
    await program.parseAsync(['szamlazo', ...args], { from: 'user' }).catch((error: Error) => { if (error.message !== 'exit') throw error })
  } finally {
    spies.forEach((spy) => spy.mockRestore())
  }
  return { calls, out, err, exit: exit ?? Number(process.exitCode ?? 0), writes: calls.filter((c) => !c.route.startsWith('GET') && !c.route.endsWith('/preview')) }
}
const refusal = (status: number, code: string) => Response.json({ error: 'Nem megy.', code }, { status })

describe('reading', () => {
  it('says that only test invoices can be made, and where the owner sets it up', async () => {
    const { out } = await run(['status'])
    expect(out).toMatch(/mód: TESZT/)
    expect(out).toContain('Éles számla a Haszno számlázóval még nem állítható ki')
    expect(out).toContain('elutasítva: 1')
    expect(out).toContain('https://haszno.com/app/fejlesztoknek/szamlazo?resz=beallitasok')
    expect((await run(['status'], { 'GET ': { ...overview, seller: null } })).out).toContain('Eladó: nincs megadva')
  })

  it('knows a test key', async () => {
    expect((await run(['status'], { 'GET ': { environment: 'sandbox', seller, sellerIsMadeUp: true, defaultDueDays: 8 } })).out).toMatch(/Tesztkulccsal.*\n.*\(kitalált\)/)
  })

  it('lists with the filters and lets no control character through', async () => {
    const { out, calls } = await run(['list', '--q', 'Kiss', '--cursor', '9'], { 'GET /invoices?q=Kiss&cursor=9': { items: [view, { ...view, id: 8, related: { id: 9, number: 'TESZT-9' } }], nextCursor: 5 } })
    expect(calls).toHaveLength(1)
    expect(out).toContain('elfogadva')
    expect(out).toContain('sztornózva: TESZT-9')
    expect(out).toContain('--cursor 5')
    expect(out).not.toContain('\u001b')
  })

  it('shows what NAV said, and that the invoice stays issued', async () => {
    const { out } = await run(['show', '7'], { 'GET /invoices/7': { ...detail, nav: { status: 'rejected', messages: [{ level: 'error', code: 'INVALID', text: 'Hibás adószám' }] } } })
    expect(out).toContain('INVALID: Hibás adószám')
    expect(out).toContain('ne állítsd ki újra')
    expect(out).toContain('nem érvényes számla')
    expect(out).toContain('1011 Budapest, Fő utca 1.')
  })

  it('saves the PDF once', async () => {
    const file = join(dir, 'a.pdf')
    const pdf = () => ({ 'GET /invoices/7/pdf': new Response('%PDF-1.7 x') })
    expect((await run(['pdf', '7', '--out', file], pdf())).exit).toBe(0)
    expect(readFileSync(file, 'latin1')).toContain('%PDF-')
    expect(await run(['pdf', '7', '--out', file], pdf())).toMatchObject({ exit: 1, err: expect.stringContaining('Már van ilyen fájl') })
    const other = join(dir, 'b.pdf')
    expect((await run(['pdf', '7', '--out', other], { 'GET /invoices/7/pdf': new Response('<html>') })).exit).toBe(1)
    expect(existsSync(other)).toBe(false)
  })

  it('takes a tax number in any usual form', async () => {
    const { calls, out } = await run(['taxpayer', '12345678-2-41'], { 'GET /taxpayer/12345678': { found: true, name: 'Minta Kft.', taxNumber: '12345678-2-41', address: { zip: '1011', city: 'Budapest', street: 'Fő utca 1.' } } })
    expect(calls).toHaveLength(1)
    expect(out).toContain('Minta Kft.')
    expect((await run(['taxpayer', '123'])).exit).toBe(2)
  })
})

describe('issuing', () => {
  it('previews first and gives the rest of the command', async () => {
    const { out, writes, calls } = await run(ISSUE)
    expect(writes).toEqual([])
    expect(out).toMatch(/ELŐNÉZET[^]*Mód: TESZT[^]*Kiss Anna[^]*bruttó: 9\s?980 Ft/)
    expect(out).toMatch(/--env test --key [\w-]{36} --yes/)
    expect(calls.find((c) => c.route === 'POST /preview')!.body).toEqual({
      buyer: { kind: 'private', name: 'Kiss Anna', address: { zip: '1011', city: 'Budapest', street: 'Fő utca 1.' } },
      lines: [{ name: 'Póló', qty: 2, unitPrice: 4990, vat: '27' }], pricesAre: 'gross', paymentMethod: 'card', deliveryDate: '2026-12-27',
    })
  })

  it('issues with the key and the environment, and marks a test invoice as not valid', async () => {
    const { writes, out, exit } = await run([...ISSUE, '--env', 'test', '--key', KEY, '--yes', '--json'])
    expect(writes).toEqual([{ route: 'POST /invoices', body: expect.objectContaining({ environment: 'test', idempotencyKey: KEY }) }])
    expect(JSON.parse(out)).toMatchObject({ id: 7, valid: false })
    expect(exit).toBe(0)
  })

  it('needs the key and the environment with --yes', async () => {
    for (const args of [['--yes', '--env', 'test'], ['--yes', '--key', KEY], ['--yes', '--env', 'test', '--key', 'x'], ['--env', 'prod']]) {
      const { exit, calls } = await run([...ISSUE, ...args])
      expect(exit, args.join(' ')).toBe(2)
      expect(calls).toEqual([])
    }
  })

  it('says beforehand that it will be refused', async () => {
    expect((await run([...ISSUE, '--env', 'live'])).out).toContain('Így nem fog menni: Éles számla')
    expect((await run([...ISSUE, '--env', 'live'], { 'GET ': { ...overview, liveAvailable: true } })).out).toContain('most TESZT módban van')
    expect((await run([...ISSUE, '--simulate', 'rejected'])).out).toContain('--simulate')
    expect((await run([...ISSUE, '--env', 'sandbox'])).out).toContain('csak tesztkulccsal megy')
    const live = await run([...ISSUE, '--json'], { 'GET ': { ...overview, liveAvailable: true, environment: 'live' } })
    expect(JSON.parse(live.out)).toMatchObject({ dryRun: true, environment: 'live', willBeRefused: expect.stringContaining('NAV technikai') })
  })

  it('lets a test key choose the answer of NAV', async () => {
    const sandbox = { 'GET ': { environment: 'sandbox', seller, sellerIsMadeUp: true, defaultDueDays: 8 } }
    const { out } = await run([...ISSUE, '--simulate', 'rejected'], sandbox)
    expect(out).toContain('--env sandbox')
    expect(out).not.toContain('Így nem fog menni')
    expect((await run([...ISSUE, '--simulate', 'rejected', '--env', 'sandbox', '--key', KEY, '--yes'], sandbox)).writes[0]!.body).toMatchObject({ simulate: 'rejected', environment: 'sandbox' })
  })

  it('makes the buyer a company by the tax number, and takes a file with flags on top', async () => {
    const file = join(dir, 'szamla.json')
    writeFileSync(file, JSON.stringify({ idempotencyKey: KEY, environment: 'test', buyer: { kind: 'private', name: 'X', address: { zip: '1', city: 'Y', street: 'Z' } }, lines: [{ name: 'a', qty: 1, unitPrice: 1, vat: '27' }], pricesAre: 'net', paymentMethod: 'cash', deliveryDate: '2026-12-01' }))
    const { writes } = await run(['issue', '--file', file, '--name', 'Minta Kft.', '--tax-number', '00000017-2-42', '--zip', '1011', '--yes'])
    expect(writes[0]!.body).toMatchObject({ buyer: { kind: 'company', name: 'Minta Kft.', taxNumber: '00000017-2-42', address: { zip: '1011', city: 'Y', street: 'Z' } }, idempotencyKey: KEY, environment: 'test' })
    expect((await run([...ISSUE, '--other'])).out).toContain('buyer.kind: other')
    expect((await run([...ISSUE, '--other', '--tax-number', '1'])).exit).toBe(2)
  })

  it('drops the tax number of the file with --other, and takes one there for a company', async () => {
    const file = join(dir, 'ceg.json')
    writeFileSync(file, JSON.stringify({ buyer: { taxNumber: '00000017-2-42' } }))
    const buyer = async (...more: string[]) => (await run([...ISSUE, '--file', file, ...more])).calls.find((c) => c.route === 'POST /preview')!.body.buyer
    expect(await buyer()).toMatchObject({ kind: 'company', taxNumber: '00000017-2-42' })
    expect(await buyer('--other')).not.toHaveProperty('taxNumber')
  })

  it('leaves nothing uncertain after a failed preview, and tells the deadline the server takes', async () => {
    expect((await run(ISSUE, { 'POST /preview': new Error('no answer') })).err).not.toMatch(/bizonytalan|--key/)
    expect((await run(ISSUE)).out).toContain('határidő: a kiállítás napja')
    expect((await run(ISSUE.map((arg) => (arg === 'card' ? 'transfer' : arg)))).out).toContain('határidő: a beállítás szerint')
  })

  it('names what is missing', async () => {
    const { err, exit } = await run(['issue', '--name', 'Kiss Anna'])
    expect(exit).toBe(2)
    expect(err).toMatch(/--zip, --city, --street, --line, --net vagy --gross, --payment, --delivery-date/)
  })

  it('allows only the same key after a lost answer, and never repeats by itself', async () => {
    const lost = await run([...ISSUE, '--env', 'test', '--key', KEY, '--yes'], { 'POST /invoices': refusal(503, 'unavailable') })
    expect(lost.writes).toHaveLength(1)
    expect(lost.err).toContain('ugyanezzel a --key értékkel')
    expect(lost.exit).toBe(1)
  })

  it('gives a way on for a refusal', async () => {
    const err = async (code: string) => (await run([...ISSUE, '--env', 'test', '--key', KEY, '--yes'], { 'POST /invoices': refusal(409, code) })).err
    expect(await err('szamlazo_order_invoiced')).toContain('Ne hagyd el az --order-id')
    expect(await err('szamlazo_no_seller')).toContain('resz=beallitasok')
  })
})

describe('steps on an invoice', () => {
  it('cancels only with the key and --yes', async () => {
    const { out, writes } = await run(['storno', '7'])
    expect(writes).toEqual([])
    expect(out).toMatch(/Sztornózás: TESZT-H1-2026-00007[^]*--key [\w-]{36} --yes/)
    expect((await run(['storno', '7', '--yes'])).exit).toBe(2)
    expect((await run(['storno', '7', '--yes', '--key', KEY], { 'POST /invoices/7/storno': { ...detail, id: 8, kind: 'storno', related: { id: 7, number: view.number } } })).writes).toEqual([{ route: 'POST /invoices/7/storno', body: { idempotencyKey: KEY } }])
  })

  it('says beforehand what cannot be cancelled', async () => {
    const out = async (change: object) => (await run(['storno', '7'], { 'GET /invoices/7': { ...detail, ...change } })).out
    expect(await out({ kind: 'storno' })).toContain('sztornó számlát nem lehet')
    expect(await out({ related: { id: 8, number: 'TESZT-8' } })).toContain('már sztornózva van: TESZT-8')
    expect(await out({ environment: 'live' })).toContain('most TESZT módban van')
    expect((await run(['storno', '7'], { 'GET ': { ...overview, environment: 'live' }, 'GET /invoices/7': { ...detail, environment: 'live' } })).out).toContain('Így nem fog menni: Éles számla')
  })

  it('sends a rejected report again, with --yes', async () => {
    const rejected = { 'GET /invoices/7': { ...detail, nav: { status: 'rejected', messages: [] } }, 'POST /invoices/7/nav': detail }
    const { out, writes } = await run(['report', '7'], rejected)
    expect(writes).toEqual([])
    expect(out).toContain('ELUTASÍTVA')
    expect((await run(['report', '7', '--yes'], rejected)).writes).toEqual([{ route: 'POST /invoices/7/nav' }])
    expect((await run(['report', '7'])).out).toContain('már elfogadta')
    const noUser = { 'GET ': { ...overview, nav: { test: { saved: false }, live: { saved: false } } }, 'GET /invoices/7': { ...detail, nav: { status: 'no_credentials', messages: [] } } }
    expect((await run(['report', '7'], noUser)).out).toContain('Így nem fog menni: A NAV technikai')
  })
})
