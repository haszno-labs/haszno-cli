import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Command } from 'commander'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { registerSzamlazzhuCommands } from '../commands/szamlazzhu.js'

const P = '/api/shop/szamlazzhu'
const KEY = 'key-for-the-test'
const overview = {
  connected: true, usedForOrders: false, settings: { eInvoice: false, invoicePrefix: 'E', receiptPrefix: 'NY', paymentDays: 8, language: 'hu' },
  feed: { enabled: false, lastAt: null }, counts: { documents: 2, uncertain: 1 },
}
const doc = {
  id: 7, kind: 'invoice', status: 'issued', number: 'E-2026-7', currency: 'HUF', net: 7858, gross: 9980, paidAmount: null, buyerName: 'Kiss\u001b[31m Anna',
  issueDate: '2026-12-26', dueDate: null, orderNumber: null, orderId: null, buyerUrl: null, isTest: true, error: null, related: [], notMadeFrom: null, released: false, createdAt: '2026-12-26T10:00:00Z', refreshedAt: null,
}
/** What only the detail has. */
const detail = { ...doc, idempotencyKey: KEY, input: { paymentMethod: 'átutalás' }, given: ['prefix'], remote: null }
const amounts = { lines: [{ name: 'Póló', qty: 2, unit: 'db', unitNet: 3929.13, vat: '27', net: 7858, vatAmount: 2122, gross: 9980 }], net: 7858, vat: 2122, gross: 9980 }
const ISSUE = ['issue', '--name', 'Kiss Anna', '--zip', '1011', '--city', 'Budapest', '--street', 'Fő utca 1.', '--line', 'Póló;2;4990;27%', '--gross', '--payment', 'átutalás']

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'szamlazzhu-')) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }); process.exitCode = 0 })

async function run(args: string[], routes: Record<string, unknown> = {}, group = 'szamlazzhu') {
  const calls: { route: string; body?: any }[] = []
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const url = new URL(String(input))
    const route = `${init!.method} ${url.pathname.replace(P, '')}${url.search}`
    calls.push({ route, ...(init!.body ? { body: JSON.parse(String(init!.body)) } : {}) })
    const found = { 'GET ': overview, 'POST /documents/amounts': amounts, 'GET /documents/7': detail, ...routes }[route]
    if (found instanceof Error) throw found
    return found instanceof Response ? found : found === undefined ? Response.json({ error: 'nincs', code: 'not_found' }, { status: 404 }) : Response.json(found)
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
    registerSzamlazzhuCommands(program, { baseUrl: 'https://haszno.example', apiKey: 'haszno_test_fixture', fetch, retryDelayMs: 0 })
    await program.parseAsync([group, ...args], { from: 'user' }).catch((error: Error) => { if (error.message !== 'exit') throw error })
  } finally {
    spies.forEach((spy) => spy.mockRestore())
  }
  return { calls, out, err, exit: exit ?? Number(process.exitCode ?? 0), writes: calls.filter((c) => !c.route.startsWith('GET') && !c.route.endsWith('/amounts')) }
}

describe('reading', () => {
  it('shows the state under both names of the group', async () => {
    for (const group of ['szamlazzhu', 'szamlazz']) {
      const { out } = await run(['status'], {}, group)
      expect(out).toContain('be van kötve')
      expect(out).toContain('BIZONYTALAN: 1')
    }
  })

  it('says where the owner connects it', async () => {
    expect((await run(['status'], { 'GET ': { ...overview, connected: false } })).out).toContain('https://haszno.com/app/fejlesztoknek/szamlazzhu')
  })

  it('lists with the filters and lets no control character through', async () => {
    const { calls, out } = await run(['list', '--q', 'Kiss', '--kind', 'invoice'], { 'GET /documents?q=Kiss&kind=invoice': { items: [doc], nextCursor: 5 } })
    expect(calls).toHaveLength(1)
    expect(out).toContain('E-2026-7')
    expect(out).toContain('nincs adat')
    expect(out).toContain('--cursor 5')
    expect(out).not.toContain('\u001b')
  })

  it('marks an issued document in the list that has something wrong with it', async () => {
    const error = { code: 'two_bills', message: 'Ehhez a rendeléshez több érvényes számla is van: A-1, B-2.' }
    const { out } = await run(['list'], { 'GET /documents': { items: [{ ...doc, error }, { ...doc, id: 8, status: 'refused', error: { code: '54', message: 'nincs e-számla' } }], nextCursor: null } })
    expect(out).toContain('FIGYELEM, #7: Ehhez a rendeléshez több érvényes számla is van: A-1, B-2.')
    expect(out).not.toContain('FIGYELEM, #8')
  })

  it('shows the order of a document, and a pro forma that the owner has settled', async () => {
    const seen = (await run(['show', '7'], { 'GET /documents/7': { ...detail, kind: 'proforma', orderId: 5, released: true } })).out
    expect(seen).toMatch(/Haszno-rendelés: 5[^]*nem készült belőle számla/)
    const plain = (await run(['show', '7'])).out
    expect(plain).not.toContain('Haszno-rendelés')
    expect(plain).not.toContain('nem készült belőle')
  })

  it.each([['uncertain', 1], ['pending', 1], ['refused', 0], ['issued', 0]])('refresh of a document that is %s ends with %i', async (status, exit) => {
    const routes = () => ({ 'POST /documents/7/refresh': { ...detail, status } })
    const seen = await run(['refresh', '7', '--json'], routes())
    expect(seen.exit).toBe(exit)
    expect(JSON.parse(seen.out)).toMatchObject({ id: 7, status })
    expect(JSON.parse(seen.out).certain).toBe(exit ? false : undefined)
    expect(JSON.parse(seen.out).next).toBe(exit ? 'haszno szamlazzhu refresh 7' : undefined)
    process.exitCode = 0
    expect(await run(['refresh', '7'], routes())).toMatchObject({ exit, out: expect.stringContaining('#7') })
  })

  it('says that a refresh without an answer may be repeated', async () => {
    const { writes, err, exit } = await run(['refresh', '7'], { 'POST /documents/7/refresh': Response.json({ error: 'x' }, { status: 503 }) })
    expect(writes).toHaveLength(1)
    expect(exit).toBe(1)
    expect(err).toContain('nyugodtan futtasd újra')
  })

  it('takes exactly one key of a lookup', async () => {
    expect(await run(['lookup', '--number', 'E-1', '--order', '5'])).toMatchObject({ exit: 2, calls: [] })
    const { calls } = await run(['lookup', '--number', 'NY-1', '--receipt'])
    expect(calls[0]!.route).toBe('GET /lookup?number=NY-1&receipt=1')
  })

  it('saves the PDF and never overwrites a file', async () => {
    const file = join(dir, 'a.pdf')
    const pdf = () => ({ 'GET /documents/7/pdf': new Response('%PDF-1.4 ékezet', { headers: { 'content-type': 'application/pdf' } }) })
    expect((await run(['pdf', '7', '--out', file], pdf())).out).toContain(file)
    expect(readFileSync(file, 'utf8')).toBe('%PDF-1.4 ékezet')
    expect(await run(['pdf', '7', '--out', file], pdf())).toMatchObject({ exit: 1, err: expect.stringContaining('Már van ilyen fájl') })
    const other = join(dir, 'b.pdf')
    expect((await run(['pdf', '7', '--out', other], { 'GET /documents/7/pdf': {} })).exit).toBe(1)
    expect(existsSync(other)).toBe(false)
  })
})

describe('issuing', () => {
  it('only previews without --yes, and says that the buyer gets no e-mail', async () => {
    const { out, writes, calls, exit } = await run([...ISSUE, '--email', 'anna@example.com'])
    expect(exit).toBe(0)
    expect(writes).toEqual([])
    expect(calls.at(-1)!.body).toEqual({
      lines: [{ name: 'Póló', qty: 2, unitPrice: 4990, vat: '27' }], pricesAre: 'gross', paymentMethod: 'átutalás',
      buyer: { name: 'Kiss Anna', zip: '1011', city: 'Budapest', street: 'Fő utca 1.', email: 'anna@example.com' },
    })
    expect(out).toContain('ELŐNÉZET')
    expect(out).toContain('E-mail a vevőnek: nem')
    expect(out).toMatch(/--key [\w-]{36} --yes/)
  })

  it('does not issue with --yes until a key is given', async () => {
    expect(await run([...ISSUE, '--yes'])).toMatchObject({ exit: 2, calls: [] })
    const { writes, out, exit } = await run([...ISSUE, '--send-email', '--email', 'a@example.com', '--key', KEY, '--yes'], { 'POST /documents': doc })
    expect(exit).toBe(0)
    expect(writes).toEqual([{ route: 'POST /documents', body: expect.objectContaining({ idempotencyKey: KEY, buyer: expect.objectContaining({ sendEmail: true }) }) }])
    expect(out).toContain('haszno szamlazzhu pdf 7')
  })

  it.each([
    ['a lost answer', new TypeError('fetch failed')],
    ['a server error', Response.json({ error: 'x' }, { status: 503 })],
  ])('sends it once and keeps the key after %s', async (_name, answer) => {
    const { writes, err, exit } = await run([...ISSUE, '--key', KEY, '--yes'], { 'POST /documents': answer })
    expect(writes).toHaveLength(1)
    expect(exit).toBe(1)
    expect(err).toContain('ugyanezzel a --key')
  })

  it.each([['uncertain', 'haszno szamlazzhu refresh 7'], ['refused', 'Biztosan nem készült el']])('is no success when the document is %s', async (status, text) => {
    const { out, exit } = await run([...ISSUE, '--key', KEY, '--yes'], { 'POST /documents': { ...doc, status, number: null, error: { code: '54', message: 'Nincs e-számla' } } })
    expect(exit).toBe(1)
    expect(out).toContain(text)
  })

  it('marks an unclear document in JSON', async () => {
    const { out, exit } = await run([...ISSUE, '--key', KEY, '--yes', '--json'], { 'POST /documents': Response.json({ ...doc, status: 'pending', number: null }, { status: 202 }) })
    expect(exit).toBe(1)
    expect(JSON.parse(out)).toMatchObject({ status: 'pending', certain: false, next: 'haszno szamlazzhu refresh 7' })
  })

  it('takes a file with its own key, and flags go on top', async () => {
    const file = join(dir, 'x.json')
    writeFileSync(file, JSON.stringify({ type: 'proforma', buyer: { name: 'A', zip: '1', city: 'B', street: 'C' }, lines: [{ name: 'x', qty: 1, unitPrice: 1, vat: 'AAM' }], pricesAre: 'net', paymentMethod: 'átutalás', idempotencyKey: KEY }))
    const { writes } = await run(['issue', '--file', file, '--city', 'Pécs', '--yes'], { 'POST /documents': doc })
    expect(writes[0]!.body).toMatchObject({ type: 'proforma', buyer: { name: 'A', city: 'Pécs' }, idempotencyKey: KEY })
  })

  it.each([
    [[...ISSUE, '--net']], [['issue', '--name', 'A']], [['issue', '--file', '/nincs/ilyen.json']], [[...ISSUE, '--type', 'szamla']], [[...ISSUE, '--order-id', '5.7']],
    [['receipt', '--payment', 'készpénz', '--line', 'Kávé;1;25.000;27']], [['receipt', '--payment', 'készpénz', '--line', 'Kávé;1']], [['receipt', '--payment', 'készpénz', '--line', 'Kávé;1,5;900;27']],
  ])('refuses bad input before any call: %j', async (args) => {
    expect(await run(args)).toMatchObject({ exit: 2, calls: [] })
  })

  it('takes the exchange rate, the sku switch and the receipt form, and shows them before the yes', async () => {
    const seen = await run([...ISSUE, '--currency', 'EUR', '--bank', 'MNB', '--rate', '392.150', '--show-sku', '--eu-tax-number', 'DE1'])
    expect(seen.calls.at(-1)!.body).toMatchObject({ currency: 'EUR', exchange: { bank: 'MNB', rate: 392.15 }, showSku: true, buyer: { euTaxNumber: 'DE1' } })
    expect(seen.out).toMatch(/Még megadva:[^]*showSku: true[^]*exchange: \{"bank":"MNB","rate":392\.15\}[^]*buyer\.euTaxNumber: DE1/)
    const receipt = ['receipt', '--payment', 'készpénz', '--line', 'Kávé;3;1.25;27', '--net', '--currency', 'EUR', '--bank', 'MNB', '--rate', '392', '--template', 'J']
    expect((await run(receipt)).out).toMatch(/4,76 EUR[^]*template: J/)
    expect(await run([...receipt, '--template', 'X'])).toMatchObject({ exit: 2, calls: [] })
    expect(await run([...ISSUE, '--rate', '0'])).toMatchObject({ exit: 2, calls: [] })
  })

  it('shows every field of the lines before the yes', async () => {
    const file = join(dir, 'x.json')
    writeFileSync(file, JSON.stringify({ lines: [{ name: 'A', qty: 1, unitPrice: 1, vat: '27' }, { name: 'B', qty: 1, unit: 'doboz', unitPrice: 1, vat: '27', sku: 'SKU-9', note: 'Törékeny', ledger: { event: 'E1' }, erasureCodes: 2 }] }))
    const extras = /2\. tétel, sku: SKU-9\n2\. tétel, note: Törékeny\n2\. tétel, ledger: \{"event":"E1"\}\n2\. tétel, erasureCodes: 2/
    const invoice = (await run([...ISSUE.filter((arg, i) => arg !== '--line' && ISSUE[i - 1] !== '--line'), '--file', file])).out
    expect(invoice).toMatch(extras)
    expect(invoice).not.toContain('1. tétel')
    const receipt = (await run(['receipt', '--payment', 'készpénz', '--file', file])).out
    expect(receipt).toMatch(extras)
    expect(receipt).toContain('2. tétel, unit: doboz')
  })

  it('warns that a paid pro forma may have its invoice already', async () => {
    const warning = 'magától is készíthet számlát'
    expect((await run([...ISSUE, '--proforma', 'D-1'])).out).toContain(warning)
    expect(JSON.parse((await run([...ISSUE, '--proforma', 'D-1', '--json'])).out).warning).toContain(warning)
    expect((await run(ISSUE)).out).not.toContain(warning)
    const pay = ['pay', '7', '--amount', '1', '--method', 'x', '--date', '2026-12-26', '--yes']
    const paid = (kind: string) => ({ 'POST /documents/7/payments': { ...detail, kind } })
    expect((await run(pay, paid('proforma'))).out).toContain(warning)
    expect(JSON.parse((await run([...pay, '--json'], paid('proforma'))).out).warning).toContain(warning)
    expect((await run(pay, paid('invoice'))).out).not.toContain(warning)
  })

  it('says before the yes that a payment on a pro forma can make a real invoice', async () => {
    const pay = ['pay', '7', '--amount', '1', '--method', 'x', '--date', '2026-12-26']
    const kind = (name: string) => ({ 'GET /documents/7': { ...detail, kind: name } })
    const warning = 'magától valódi számlát készíthet a díjbekérőből'
    const seen = await run(pay, kind('proforma'))
    expect(seen.writes).toEqual([])
    expect(seen.out).toContain(`FIGYELEM: Ha ezt rögzíted, a Számlázz.hu ${warning}`)
    expect(JSON.parse((await run([...pay, '--json'], kind('proforma'))).out)).toMatchObject({ dryRun: true, warning: expect.stringContaining(warning) })
    expect((await run(pay, kind('invoice'))).out).not.toContain(warning)
    expect(JSON.parse((await run([...pay, '--json'], kind('invoice'))).out)).not.toHaveProperty('warning')
  })

  it('names the owner where only a person can settle it', async () => {
    const { err } = await run([...ISSUE, '--order-id', '5', '--key', KEY, '--yes'], { 'POST /documents': Response.json({ error: 'x', code: 'szamlazzhu_proforma_unclear' }, { status: 409 }) })
    expect(err).toMatch(/Ne hagyd el a rendelést[^]*app\/fejlesztoknek\/szamlazzhu/)
    expect((await run(['show', '7'], { 'GET /documents/7': { ...doc, status: 'uncertain' } })).out).toMatch(/a tulajdonos[^]*app\/fejlesztoknek\/szamlazzhu/)
    expect((await run(['show', '7'], { 'GET /documents/7': { ...doc, idempotencyKey: KEY } })).out).toContain(KEY)
  })

  it('previews a receipt with whole forints per line', async () => {
    const args = ['receipt', '--payment', 'készpénz', '--line', 'Kávé;1;1000.4;27', '--line', 'Süti;0.125;800;5', '--json']
    const { out, writes } = await run(args)
    expect(JSON.parse(out)).toMatchObject({ dryRun: true, kind: 'receipt', gross: 1100, key: expect.any(String) })
    expect(writes).toEqual([])
    expect((await run([...args, '--key', KEY, '--yes'], { 'POST /receipts': { ...doc, kind: 'receipt' } })).writes).toHaveLength(1)
  })
})

describe('incoming invoices', () => {
  const item = { id: 3, feed: 'incoming', number: 'BE-9', partner: 'Nagyker Kft.', date: '2026-12-01', currency: 'HUF', gross: 25400, data: { seller: { taxNumber: '12345678-2-42' } } }
  const pay = ['feed', 'pay', '3', '--amount', '25400', '--method', 'átutalás', '--date', '2026-12-26']

  it('lists them and shows one', async () => {
    expect((await run(['feed', '--kind', 'incoming'], { 'GET /feed?kind=incoming': { items: [item], nextCursor: null } })).out).toContain('BE-9')
    expect((await run(['feed', 'show', '3'], { 'GET /feed/3': item })).out).toContain('Nagyker Kft.')
  })

  it('previews a payment, then records it with --yes', async () => {
    const seen = await run(pay, { 'GET /feed/3': item })
    expect(seen.writes).toEqual([])
    expect(seen.out).toMatch(/ELŐNÉZET[^]*BE-9, Nagyker Kft\./)
    const done = await run([...pay, '--yes'], { 'POST /feed/3/payments': { gross: 25400, receivable: 0 } })
    expect(done.writes).toEqual([{ route: 'POST /feed/3/payments', body: { additive: true, payments: [{ date: '2026-12-26', method: 'átutalás', amount: 25400 }] } }])
    expect(done.out).toContain('még fizetendő: 0')
  })

  it('says what is left, and records more only with --allow-overpay', async () => {
    const paid = { recorded: [{ date: '2026-12-20', method: 'átutalás', amount: 5400, note: null, unclear: true }], receivable: 25400 }
    expect((await run(['feed', 'show', '3'], { 'GET /feed/3': { ...item, paid } })).out).toMatch(/BIZONYTALAN[^]*Még fizetendő: 25.400 Ft/)
    expect((await run(pay, { 'GET /feed/3': { ...item, paid } })).out).toContain('--allow-overpay')
    expect(JSON.parse((await run([...pay, '--allow-overpay', '--json'], { 'GET /feed/3': { ...item, paid } })).out)).not.toHaveProperty('willBeRefused')
    const refused = await run([...pay, '--yes'], { 'POST /feed/3/payments': Response.json({ error: 'x', code: 'szamlazzhu_overpaid', receivable: 0 }, { status: 409 }) })
    expect(refused).toMatchObject({ exit: 1, err: expect.stringContaining('feed show') })
    expect((await run([...pay, '--allow-overpay', '--yes'], { 'POST /feed/3/payments': { gross: 1, receivable: 0 } })).writes[0]!.body).toMatchObject({ allowOverpay: true })
  })

  it('refuses what cannot be paid, and sends an unclear one only once', async () => {
    expect(await run(pay, { 'GET /feed/3': { ...item, feed: 'outgoing' } })).toMatchObject({ exit: 2, writes: [] })
    const { writes, err, exit } = await run([...pay, '--yes'], { 'POST /feed/3/payments': Response.json({ error: 'x', code: 'szamlazzhu_payment_unclear' }, { status: 503 }) })
    expect(writes).toHaveLength(1)
    expect(exit).toBe(1)
    expect(err).toContain('nézd meg ezt a számlát a Számlázz.hu-n')
  })
})

describe('steps on a document', () => {
  it.each([
    [['storno', '7', '--tax-number', '12345678-1-42'], ['--key', KEY], 'POST /documents/7/storno', { idempotencyKey: KEY, taxNumber: '12345678-1-42' }, doc],
    [['pay', '7', '--amount', '9980', '--method', 'átutalás', '--date', '2026-12-26'], [], 'POST /documents/7/payments', { additive: true, payments: [{ date: '2026-12-26', method: 'átutalás', amount: 9980 }] }, doc],
    [['delete-proforma', '7'], [], 'DELETE /documents/7', undefined, { ...doc, kind: 'proforma' }],
    [['send-receipt', '7', '--email', 'a@example.com'], [], 'POST /documents/7/send', { email: 'a@example.com' }, { ...doc, kind: 'receipt' }],
  ])('%j: previews, then does it with --yes', async (args, extra, route, body, target) => {
    const routes = { 'GET /documents/7': target, [route]: target }
    const seen = await run(args, routes)
    expect(seen.writes).toEqual([])
    expect(seen.out).toContain('ELŐNÉZET')
    expect((await run([...args, ...extra, '--yes'], routes)).writes).toEqual([{ route, ...(body && { body }) }])
  })

  it('refuses a step that the kind or the state does not allow', async () => {
    expect((await run(['delete-proforma', '7'])).err).toContain('Csak díjbekérő')
    expect((await run(['storno', '7'], { 'GET /documents/7': { ...doc, status: 'uncertain' } })).err).toContain('refresh 7')
  })

  it('points to the document that a refusal names', async () => {
    const answer = (code: string, documentId: number) => Response.json({ error: 'x', code, documentId }, { status: 409 })
    const storno = await run(['storno', '7', '--key', KEY, '--yes'], { 'POST /documents/7/storno': answer('szamlazzhu_busy', 8) })
    expect(storno.err).toContain('refresh 8')
    expect((await run([...ISSUE, '--order-id', '5', '--key', KEY, '--yes'], { 'POST /documents': answer('szamlazzhu_proforma_unclear', 9) })).err).toMatch(/Ne hagyd el a rendelést.*azonosítója: 9/)
    expect((await run([...ISSUE, '--key', KEY, '--yes'], { 'POST /documents': answer('szamlazzhu_too_many_attempts', 9) })).err).toContain('ne állíts ki újat')
    expect(JSON.parse((await run(['storno', '7', '--key', KEY, '--yes', '--json'], { 'POST /documents/7/storno': answer('szamlazzhu_busy', 8) })).err)).toMatchObject({ code: 'szamlazzhu_busy', documentId: 8 })
  })

  it('does not send an agent around a refusal', async () => {
    const refuse = (code: string, documentId?: number) => Response.json({ error: 'x', code, documentId }, { status: 409 })
    const running = await run(['feed', 'pay', '3', '--amount', '1', '--method', 'x', '--date', '2026-12-26', '--yes'], { 'POST /feed/3/payments': refuse('szamlazzhu_payment_running') })
    expect(running.err).toMatch(/Várj két percet[^]*Csak akkor rögzítsd újra, ha a befizetés nincs ott/)
    expect(running.err).not.toContain('küldd újra')
    const other = await run([...ISSUE, '--proforma', 'D-1', '--order-id', '6', '--key', KEY, '--yes'], { 'POST /documents': refuse('szamlazzhu_proforma_other_order', 9) })
    expect(other.err).toMatch(/Ne hagyd el sem az --order-id, sem a --proforma[^]*show 9/)
    const conflict = await run([...ISSUE, '--key', KEY, '--yes'], { 'POST /documents': refuse('szamlazzhu_key_conflict') })
    expect(conflict.err).toMatch(/haszno szamlazzhu list[^]*--key és --yes nélkül/)
  })

  it('shows the state of the related documents and from when the owner can settle an unclear one', async () => {
    const { out } = await run(['show', '7'], { 'GET /documents/7': { ...doc, related: [{ id: 8, number: null, kind: 'storno', status: 'uncertain' }] } })
    expect(out).toContain('Kapcsolódó: #8 sztornó számla (nincs száma), bizonytalan')
    expect((await run(['show', '7'], { 'GET /documents/7': { ...doc, status: 'uncertain', notMadeFrom: '2026-12-26T10:05:00Z' } })).out).toMatch(/2026-12-26 \d\d:05 után/)
  })

  it('warns against recording a payment twice after a lost answer', async () => {
    const { err, writes } = await run(['pay', '7', '--amount', '1', '--method', 'x', '--date', '2026-12-26', '--yes'], { 'POST /documents/7/payments': Response.json({ error: 'x', code: 'szamlazzhu_payment_unclear' }, { status: 503 }) })
    expect(writes).toHaveLength(1)
    expect(err).toContain('refresh 7')
  })
})
