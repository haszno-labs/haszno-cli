/** haszno stock count: a stocktake from a file or a scanner, against a stand-in that counts like the server. */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { CONFIG_PATH } from '../client/config.js'
import { ScanJournal } from '../client/scan-journal.js'
import { parseStockFile } from '../client/stock-file.js'
import { registerStockCommands } from '../commands/stock.js'
import { type Answers, type Call, runCommand } from './run-command.js'

const ROOT = '/api/shop-connections/3/stock-counts'
const COUNT = '11111111-1111-4111-8111-111111111111'
const JOURNAL = join(dirname(CONFIG_PATH), 'stock-count-haszno.example-3.jsonl')
const dir = mkdtempSync(join(tmpdir(), 'haszno-stock-'))
const file = (text: string | Buffer) => {
  writeFileSync(join(dir, 'leltar.csv'), text)
  return join(dir, 'leltar.csv')
}

const thing = (productId: string, sku: string, stock: number | null, name = `Termék ${productId}`) => ({ productId, variantId: null, name, sku, imageUrl: null, stock })
const THINGS = [thing('1', '599001', 10, 'Bögre\u001b[2J'), thing('2', 'AB-2', 5), thing('3', 'dupla', 1), thing('4', 'DUPLA', 1), thing('5', 'valtozatos', 9)]

/** Counts by request id, as the server does. Product 5 cannot be counted as a whole. */
function shop(over: Answers = {}) {
  const rows = new Map<string, any>()
  const seen = new Set<string>()
  let open = false
  let version: string | null = null
  const count = (extra = {}) => ({ id: COUNT, status: 'open', savedAt: null, version, items: [...rows.values()], ...extra })
  const answers: Answers = {
    [`GET ${ROOT}`]: () => ({ store: { id: 3, name: 'Teaház' }, supported: true, canEdit: true, ready: true, reading: false, open: open ? count() : null, last: null }),
    [`GET ${ROOT}/find`]: ({ code }: { code: string[] }) => ({ items: THINGS.filter((t) => code.some((c) => c.toLowerCase().replace(/-/g, '') === t.sku.toLowerCase().replace(/-/g, ''))), left: [] }),
    [`POST ${ROOT}/items`]: ({ items, requestId }: any) => {
      if (seen.has(requestId)) return { added: [], count: count() }
      if (items.some((i: any) => i.productId === '5')) return [422, { error: 'Ennek a terméknek változatai vannak.', code: 'variant_needed' }]
      seen.add(requestId)
      open = true
      version = null
      for (const i of items) {
        const t = THINGS.find((x) => x.productId === i.productId)!
        const before = i.mode === 'add' ? rows.get(i.productId)?.counted ?? 0 : 0
        rows.set(i.productId, { itemId: Number(i.productId), ...t, counted: before + i.counted, expected: null, status: 'counted', error: null, notes: [] })
      }
      return { added: [], count: count() }
    },
    [`POST ${ROOT}/check`]: () => {
      for (const row of rows.values()) row.expected = row.stock
      version = 'v1'
      return { count: count() }
    },
    [`POST ${ROOT}/${COUNT}/save`]: () => {
      for (const row of rows.values()) row.status = row.counted === row.expected ? 'unchanged' : 'saved'
      open = false
      return { count: count({ status: 'saved' }) }
    },
    ...over,
  }
  return { answers, counted: () => Object.fromEntries([...rows].map(([id, row]) => [id, row.counted])) }
}
const run = (args: string[], answers: Answers, stdin?: Iterable<string> | AsyncIterable<string>) => runCommand(registerStockCommands, ['stock', 'count', ...args], answers, { stdin })
const writes = (calls: Call[]) => calls.filter((c) => c.route.endsWith('/save'))
const sent = (calls: Call[]) => calls.filter((c) => c.route.endsWith('/items')).map((c) => c.body)

beforeEach(() => { rmSync(JOURNAL, { force: true }); rmSync(`${JOURNAL}.lock`, { force: true }) })

describe('the file of a stocktake', () => {
  const parse = (text: string) => Object.fromEntries(parseStockFile(text).counted)

  it('reads two columns, a heading, quotes, and adds up a repeated code', () => {
    expect(parse('599001;3\r\n"AB;2";4\n\n599001;2')).toEqual({ 599001: 5, 'AB;2': 4 })
    expect(parse('\uFEFFVonalkód,Darab\n0012,0')).toEqual({ '0012': 0 })
    expect(parse('Megnevezés\tCikkszám\tMennyiség\nBögre\tA1\t7')).toEqual({ A1: 7 })
    expect(parseStockFile('a;1\na;1').repeated).toEqual(['a'])
  })

  it('takes the other column for the code when only the pieces are named, and says which column was read', () => {
    expect(parseStockFile('Cikkszám;Készlet\nA1;7')).toMatchObject({ columns: { code: 'Cikkszám', pieces: 'Készlet' } })
    expect(parseStockFile('A1;7').columns).toBeUndefined()
    expect(parse('Cikkszám;Talált db;Ár\nA1;7;1990')).toEqual({ A1: 7 })
    expect(parse('Darab;Jelölés\n7;A1')).toEqual({ A1: 7 })
    expect(parse('Készlet;Termékkód\n7;A1')).toEqual({ A1: 7 })
    expect(parse('Megnevezés;EAN kód;Megszámolt db;Ár\nBögre;599001;7;1990')).toEqual({ 599001: 7 })
    expect(parse('Raktár;Leltár\nA1;7')).toEqual({ A1: 7 })
  })

  it.each(['Cikkszám;Készlet;Számolt\nA1;10;8', 'SKU,Name,Stock,Counted\nA1,Mug,10,8', 'Cikkszám;Raktárkészlet;Leltár\nA1;10;8', 'Cikkszám;Nyilvántartott készlet;Leltár db\nA1;10;8'])('takes the counted column of a count sheet, not the book stock: %j', (text) => {
    expect(parse(text)).toEqual({ A1: 8 })
  })

  it.each(['Cikkszám;Készlet;\nA1;8;\n;;', 'A1;8;\n;;\n;;', 'Cikkszám;Darabszám (db)\nA1;8', 'Cikkszám;Számolt készlet\nA1;8', 'Cikkszám;Megszámlált\nA1;8', 'sku,Quantity counted\nA1,8'])('reads an ordinary sheet, with the empty rows and columns of a spreadsheet: %j', (text) => {
    expect(parse(text)).toEqual({ A1: 8 })
  })

  it.each([
    // What the books say, a price, a weight or a minimum must never be written into the store as counted.
    ['Cikkszám;Készlet;Darab\nA1;10;8', /Több oszlop is lehet a darabszám/], ['Cikkszám;Mennyiség;Polcon\nA1;10;8', /Több oszlop is lehet a darabszám/], ['Sorszám;Db\n1;8', /melyik oszlop a kód/], ['Készlet;Számolt\n10;8', /melyik oszlop a kód/], ['Leltár;Készlet\n8;10', /melyik oszlop a kód/],
    ['Cikkszám;Nyilvántartott készlet\nA1;10', /nem a megszámolt/], ['Cikkszám;Könyv szerinti készlet\nA1;10', /nem a megszámolt/], ['sku,book stock\nA1,10', /nem a megszámolt/], ['Cikkszám;Leltárkészlet;Név\nA1;10;x', /nyilvántartott/], [';;\n;', /üres/],
    ['Cikkszám;Készlet;Hány van\nA1;10;8', /„Készlet” oszlop.*nyilvántartott/], ['sku;name;stock\nA1;x;10', /„stock” oszlop/],
    ['Cikkszám;Egységár\nA1;2990', /„Egységár” oszlop/], ['Cikkszám;Súly (g)\nA1;250', /„Súly \(g\)” oszlop/], ['Cikkszám;Min. készlet\nA1;3', /„Min\. készlet” oszlop/], ['Jelölés;Hány van\nA1;7', /melyik oszlop a kód és melyik/],
    ['Vételár;Darab\n990;2', /melyik oszlop a kód/], ['Cikkszám;Ár\nA1;1990', /„Ár” oszlop/], ['Név;Darab\nBögre;2', /melyik oszlop a kód/], ['Jelölés;Bruttó ár\nA1;1990', /nem látszik/],
    ['kód;5\nA1;7', /fejléc-e/], ['A1;\nB2;3', /1\. sor: érvénytelen darabszám: ""/], ['A;\nB2;3', /1\. sor/], ['A1;sok\nB2;3', /1\. sor/], ['kód;név;x\nA1;Bögre;3', /fejléc kell/],
    ['', /üres/], ['599001', /oszlopelválasztó/], ['kód;darab', /csak fejléc/], ['a;1,5', /1\. sor: érvénytelen darabszám/], ['a;1\nb;-2', /2\. sor/], ['a;1\nb;', /2\. sor/], [';1', /hiányzik a kód/],
    ['név;ár;db\nx;1;2', /fejléc kell/], ['ean;sku;db\n1;2;3', /Több oszlop is lehet a kód/], ['kód;készlet;számolt;darab\n1;2;3;4', /Több oszlop is lehet a darabszám/], ['5,99E+12;3', /táblázatkezelő/],
  ])('refuses %j', (text, message) => { expect(() => parseStockFile(text)).toThrow(message) })
})

describe('haszno stock count from a file', () => {
  it('shows the differences and writes nothing into the store without --yes', async () => {
    const { answers, counted } = shop()
    const { out, exit, calls } = await run(['3', file('599001;12\nab-2;5')], answers)
    expect(exit).toBe(0)
    expect(counted()).toEqual({ 1: 12, 2: 5 })
    expect(sent(calls)[0].items[0]).toMatchObject({ productId: '1', counted: 12, mode: 'set' })
    expect(writes(calls)).toEqual([])
    expect(out).toContain('2 tétel a leltárban, 1 egyezik a bolttal, 1 eltér.')
    expect(out).toMatch(/Bögre +\| 599001 +\| 10 +\| 12 +\| \+2/)
    expect(out).toContain('haszno stock count 3 --yes --list-version v1')
    expect(out).toContain('mostaninak vesszük')
  })

  it('lists unknown and ambiguous codes and the ones the count refuses, and counts the rest', async () => {
    const { answers, counted } = shop()
    // AB2 is only like the SKU AB-2.
    const { out, exit } = await run(['3', file('599001;1\nAB2;1\ndupla;1\nvaltozatos;4')], answers)
    expect(exit).toBe(1)
    expect(counted()).toEqual({ 1: 1 })
    expect(out).toContain('KIMARADT 3 kód')
    expect(out).toContain('AB2  (1 db): nincs ilyen cikkszám')
    expect(out).toContain('dupla  (1 db): több terméknek is')
    expect(out).toContain('valtozatos  (4 db): Ennek a terméknek változatai vannak.')
  })

  it('adds up two spellings of one code, and asks again for what a slow store left', async () => {
    const { answers, counted } = shop()
    const all = answers[`GET ${ROOT}/find`] as (b: { code: string[] }) => object
    let first = true
    answers[`GET ${ROOT}/find`] = ({ code }: { code: string[] }) => {
      if (!first) return all({ code })
      first = false
      return { ...all({ code: code.slice(0, 1) }), left: code.slice(1) }
    }
    expect((await run(['3', file('AB-2;1\nab-2;2\n599001;4')], answers)).exit).toBe(0)
    expect(counted()).toEqual({ 1: 4, 2: 3 })
  })

  it('saves with --yes exactly the version it has shown', async () => {
    const { answers } = shop()
    const { out, exit, calls } = await run(['3', file('599001;12'), '--yes'], answers)
    expect(exit).toBe(0)
    expect(writes(calls)).toEqual([{ route: `POST ${ROOT}/${COUNT}/save`, body: { confirm: true, version: 'v1' } }])
    expect(out).toMatch(/\+2[^]*Kész, a leltár lezárult\. Beírva a boltba: 1/)
  })

  it('saves the list that was shown, and refuses another one', async () => {
    const { answers } = shop()
    const shown = await run(['3', file('599001;12')], answers)
    expect(shown.out).toMatch(/megkezdett leltárban maradnak.*https:\/\/haszno\.com\/app\/leltar/)
    const other = await run(['3', '--yes', '--list-version', 'v0'], answers)
    expect([other.exit, writes(other.calls), other.err.includes('közben megváltozott')]).toEqual([1, [], true])
    const same = await run(['3', '--yes', '--list-version', 'v1', '--json'], answers)
    expect(same.calls.map((c) => c.route)).toEqual([`GET ${ROOT}`, `POST ${ROOT}/${COUNT}/save`])
    expect(same.json()).toMatchObject({ finished: true, saved: 1, unchanged: 0, refused: [] })
  })

  it('with a file and --yes, writes nothing when the open count holds rows of somebody else', async () => {
    const { answers, counted } = shop()
    await run(['3', file('ab-2;1')], answers)
    const { exit, err, calls } = await run(['3', file('599001;12'), '--yes'], answers)
    expect(exit).toBe(1)
    expect(calls.map((c) => c.route).filter((r) => r.startsWith('POST'))).toEqual([])
    expect(err).toContain('1 olyan tétel is van, amely nincs a fájlban: Termék 2')
    expect(err).toContain('--list-version')
    expect(counted()).toEqual({ 2: 1 })
    // The preview names them, and its version stands for the whole list.
    const preview = await run(['3', file('599001;12')], answers)
    expect(preview.out).toContain('FIGYELEM: 1 tétel nem ebből a fájlból való')
    expect((await run(['3', '--yes', '--list-version', 'v1'], answers)).exit).toBe(0)
  })

  it.each([
    ['a new row', { items: [{ productId: '2', counted: 1 }] }, 'Termék 2'], ['another number', { items: [{ productId: '1', counted: 1, mode: 'add' }] }, 'átírták vagy kivették ezt: Bögre'],
  ])('with a file and --yes, does not write %s that comes before the check', async (_what, theirs, message) => {
    const { answers } = shop()
    const check = answers[`POST ${ROOT}/check`] as () => unknown
    const items = answers[`POST ${ROOT}/items`] as (b: unknown) => unknown
    answers[`POST ${ROOT}/check`] = () => { items({ ...theirs, requestId: 'theirs' }); return check() }
    const { exit, err, calls } = await run(['3', file('599001;12'), '--yes'], answers)
    expect([exit, writes(calls)]).toEqual([1, []])
    expect(err).toContain(message)
  })

  it('with a file and --yes, saves nothing when one of its rows was taken out before the check', async () => {
    const { answers } = shop()
    const check = answers[`POST ${ROOT}/check`] as () => { count: { items: { productId: string }[] } }
    answers[`POST ${ROOT}/check`] = () => { const { count } = check(); return { count: { ...count, items: count.items.filter((r) => r.productId !== '2') } } }
    const { exit, err, calls } = await run(['3', file('599001;12\nAB-2;4'), '--yes'], answers)
    expect([exit, writes(calls)]).toEqual([1, []])
    expect(err).toContain('átírták vagy kivették ezt: Termék 2')
  })

  it('says which columns it read, in the preview and when it saves', async () => {
    const { answers } = shop()
    const text = 'Cikkszám;Készlet\n599001;12'
    expect((await run(['3', file(text)], answers)).out).toContain('a kód a(z) „Cikkszám”, a megszámolt darab a(z) „Készlet” oszlop')
    expect((await run(['3', file(text), '--json'], answers)).json()).toMatchObject({ columns: { code: 'Cikkszám', pieces: 'Készlet' } })
    expect((await run(['3', file(text), '--yes'], answers)).out).toContain('a megszámolt darab a(z) „Készlet” oszlop')
  })

  it('accepts its own row that the check has pointed at the only variation, and only one', async () => {
    const { answers } = shop()
    const row = { ...THINGS[0], itemId: 1, variantId: '71', counted: 12, expected: 10, status: 'counted', error: null }
    answers[`POST ${ROOT}/check`] = { count: { id: COUNT, status: 'open', version: 'v1', savedAt: null, items: [row] } }
    expect((await run(['3', file('599001;12'), '--yes'], answers)).exit).toBe(0)
    answers[`POST ${ROOT}/check`] = { count: { id: COUNT, status: 'open', version: 'v1', savedAt: null, items: [row, { ...row, itemId: 2, variantId: '72' }] } }
    expect((await run(['3', file('599001;12'), '--yes'], answers)).err).toContain('nincs a fájlban')
  })

  it('does not save without the version of the list that was shown, only goes on with an interrupted save', async () => {
    const { answers } = shop()
    await run(['3', file('599001;12')], answers)
    const plain = await run(['3', '--yes'], answers)
    expect([plain.exit, writes(plain.calls)]).toEqual([1, []])
    expect(plain.err).toContain('--list-version')
    const overview = (answers[`GET ${ROOT}`] as () => { open: object })()
    const partial = (approved: boolean) => ({ ...answers, [`GET ${ROOT}`]: { ...overview, open: { ...overview.open, status: 'partial', version: 'v1', approved } } })
    expect(writes((await run(['3', '--yes'], partial(false))).calls)).toEqual([])
    expect(writes((await run(['3', '--yes'], partial(true))).calls)).toEqual([{ route: `POST ${ROOT}/${COUNT}/save`, body: { confirm: true, version: 'v1' } }])
  })

  it('goes on with a save that ran out of time, and names what the store did not take', async () => {
    const { answers } = shop()
    const save = `POST ${ROOT}/${COUNT}/save`
    const done = answers[save] as () => { count: any }
    let calls = 0
    answers[save] = () => {
      if (++calls === 1) return { count: { id: COUNT, status: 'partial', version: 'v1', savedAt: null, items: [], stopped: { code: 'time', message: 'Lejárt.' } } }
      const { count } = done()
      return { count: { ...count, items: [{ ...count.items[0], status: 'failed', error: 'A webshop nem vette át.' }] } }
    }
    const { out, exit } = await run(['3', file('599001;12'), '--yes'], answers)
    expect([calls, exit]).toEqual([2, 1])
    expect(out).toContain('Bögre (12 db): A webshop nem vette át.')
  })

  it('sends a save once: a lost answer is unknown', async () => {
    const { answers } = shop({ [`POST ${ROOT}/${COUNT}/save`]: () => { throw new TypeError('fetch failed') } })
    const { err, exit, calls } = await run(['3', file('599001;12'), '--yes'], answers)
    expect(writes(calls)).toHaveLength(1)
    expect(exit).toBe(1)
    expect(err).toContain('bizonytalan')
    expect(err).toContain('nézd meg, hol tart: haszno stock count 3')
  })

  it('refuses bad input before anything is sent', async () => {
    for (const args of [['x'], ['3', file('a;x')], ['3', join(dir, 'nincs.csv')], ['3', file('a;1'), '--scan'], ['3', '--scan', '--yes'], ['3', '--list-version', 'v1'],
      ['3', file(Array.from({ length: 501 }, (_, i) => `k${i};1`).join('\n'))]]) {
      const { exit, calls } = await run(args, {})
      expect([args, exit, calls]).toEqual([args, 2, []])
    }
  })

  it('says why a store cannot be counted, and reads the old Hungarian encoding', async () => {
    const overview = { store: { id: 3, name: 'Teaház' }, supported: true, canEdit: true, ready: false, reading: true, open: null, last: null }
    expect((await run(['3', file('a;1')], { [`GET ${ROOT}`]: overview })).err).toContain('most olvassuk be')
    expect((await run(['3', file('a;1')], { [`GET ${ROOT}`]: { ...overview, canEdit: false } })).err).toContain('írási')
    expect((await run(['3', file('a;1')], { [`GET ${ROOT}`]: { ...overview, supported: false } })).err).toContain('WooCommerce')
    const { answers, counted } = shop()
    // „Név;Cikkszám;Mennyiség” as Excel saves it.
    await run(['3', file(Buffer.from('4ee9763b43696b6b737ae16d3b4d656e6e79697365670a783b3539393030313b36', 'hex'))], answers)
    expect(counted()).toEqual({ 1: 6 })
  })
})

describe('haszno stock count without a file', () => {
  it('says that nothing is counted yet, and there is nothing to save', async () => {
    const { answers } = shop()
    expect((await run(['3'], answers)).out).toContain('nincs megkezdett leltár')
    expect((await run(['3', '--yes'], answers)).exit).toBe(1)
  })

  it('names the rows to count again', async () => {
    const { answers } = shop()
    await run(['3', file('599001;12')], answers)
    answers[`POST ${ROOT}/check`] = { count: { id: COUNT, status: 'open', version: 'v2', savedAt: null, items: [{ ...THINGS[0], itemId: 1, counted: 12, expected: 9, status: 'changed', error: 'A készlet közben megváltozott.' }] } }
    const { out } = await run(['3'], answers)
    expect(out).toMatch(/Számold meg újra[^]*Bögre \(12 db\): A készlet közben megváltozott\./)
  })
})

describe('haszno stock count --scan', () => {
  it('adds one for every scan, lists unknown codes and leaves no file behind', async () => {
    const { answers, counted } = shop()
    const { out, err, exit, calls } = await run(['3', '--scan'], answers, ['599001\r\n599001\r\n\r\nnincs\r\nab-2\r\n599001\r\n'])
    expect(counted()).toEqual({ 1: 3, 2: 1 })
    expect(sent(calls)[0].items[0]).toMatchObject({ counted: 3, mode: 'add' })
    expect(sent(calls)[0].items[0].age).toBeLessThan(60_000)
    expect(out).toContain('nincs  (1 db): nincs ilyen cikkszám')
    expect(err).toContain('+ 3 db  Bögre')
    expect(exit).toBe(1)
    expect(writes(calls)).toEqual([])
    expect([existsSync(JOURNAL), existsSync(`${JOURNAL}.lock`)]).toEqual([false, false])
  })

  it('keeps every scan when the connection is lost, and goes on from there without counting one twice', async () => {
    const { answers, counted } = shop()
    const items = answers[`POST ${ROOT}/items`] as (b: unknown) => unknown
    // The server counts the lot, and its answer is lost.
    answers[`POST ${ROOT}/items`] = (body: unknown) => { items(body); throw new TypeError('fetch failed') }
    const first = await run(['3', '--scan'], answers, ['599001\n599001\nab-2\n'])
    expect(first.exit).toBe(1)
    expect(first.err).toContain('3 beolvasás ezen a gépen megmaradt. Folytatás: haszno stock count 3 --scan')
    expect(first.err).not.toContain('bizonytalan')
    expect(counted()).toEqual({ 1: 2, 2: 1 })

    answers[`POST ${ROOT}/items`] = items
    const second = await run(['3', '--scan'], answers, ['599001\n'])
    expect(second.exit).toBe(0)
    expect(second.err).toContain('3 beolvasás megmaradt')
    expect(counted()).toEqual({ 1: 3, 2: 1 })
    expect(sent(second.calls)[0].requestId).toBe(sent(first.calls)[0].requestId)
  })

  it.each([
    '{}', 'null', '{"t":"other"}', '{"t":"scan","code":"A","at":null}',
    '{"t":"done"}', '{"t":"old","id":1}', '{"t":"split","id":"one","lots":[]}',
    '{"t":"left","taken":{"A":-1},"out":{"code":"A","quantity":1,"reason":"unknown"}}',
    '{"t":"lot","id":"one","at":1,"taken":{"A":1},"items":[{"code":"A","counted":1}]}',
    '{bad', '{"t":"bogus",', '{"t":"scan","code":false', '{"t":"sca\n',
  ])('blocks inspection and replay without changing damaged bytes: %s', tail => {
    mkdirSync(dirname(JOURNAL), { recursive: true })
    const bytes = Buffer.from('{"t":"scan","code":"Á","at":1}\n' + tail)
    writeFileSync(JOURNAL, bytes)
    for (const inspect of [true, false]) {
      expect(() => ScanJournal.open('https://haszno.example', 3, inspect)).toThrow(/Sérült/)
      expect(readFileSync(JOURNAL)).toEqual(bytes)
      expect(existsSync(JOURNAL + '.lock')).toBe(false)
    }
  })

  it('rejects reused request IDs and inconsistent scan timestamps before sending a lot', () => {
    mkdirSync(dirname(JOURNAL), { recursive: true })
    const scan = { t: 'scan', code: 'A', at: 1 }
    const item = { code: 'A', counted: 1, productId: '1', variantId: null, name: 'A', at: 1 }
    const lot = { t: 'lot', id: 'one', at: 2, taken: { A: 1 }, items: [item] }
    for (const events of [
      [scan, lot, { t: 'done', id: 'one' }, scan, lot],
      [scan, { ...lot, at: Date.now() + 86_400_000 }],
      [scan, { ...lot, at: Date.now() }, { t: 'old', id: 'one' }],
      [scan, { ...lot, items: [{ ...item, at: 2 }] }],
      [scan, { ...lot, at: 0 }],
    ]) {
      writeFileSync(JOURNAL, events.map(e => JSON.stringify(e)).join('\n') + '\n')
      expect(() => ScanJournal.open('https://haszno.example', 3)).toThrow(/Sérült/)
    }
  })

  it('repairs only a torn append, even after a nested brace or inside a UTF-8 character', () => {
    mkdirSync(dirname(JOURNAL), { recursive: true })
    const good = '{"t":"scan","code":"Á","at":1}\n'
    const lot = '{"t":"lot","id":"one","at":2,"taken":{"Á":1}'
    for (const tail of [Buffer.from(lot), Buffer.from(lot + ',"items":[{"productId":"Á').subarray(0, -1)]) {
      const bytes = Buffer.concat([Buffer.from(good), tail])
      writeFileSync(JOURNAL, bytes)
      ScanJournal.open('https://haszno.example', 3, true).close(false)
      expect(readFileSync(JOURNAL)).toEqual(bytes)
      const journal = ScanJournal.open('https://haszno.example', 3)
      try {
        expect(journal.waiting).toBe(1)
        expect(readFileSync(JOURNAL, 'utf8')).toBe(good)
        const backups = readdirSync(dirname(JOURNAL)).filter(name => name.startsWith('stock-count-haszno.example-3.jsonl.torn-'))
        expect(backups.some(name => readFileSync(join(dirname(JOURNAL), name)).equals(tail))).toBe(true)
      } finally { journal.close(false) }
    }
  })

  it('goes on after a killed process, with a half written last line and the real age of the scans', async () => {
    const at = Date.now() - 600_000
    mkdirSync(dirname(JOURNAL), { recursive: true })
    writeFileSync(JOURNAL, `{"t":"scan","code":"599001","at":${at}}\n{"t":"scan","code":"599001","at":${at + 5}}\n{"t":"sca`)
    // No process has this number.
    writeFileSync(`${JOURNAL}.lock`, '4194999')
    const { answers, counted } = shop()
    const { calls } = await run(['3', '--scan'], answers, ['ab-2\n'])
    expect(counted()).toEqual({ 1: 2, 2: 1 })
    expect(sent(calls)[0].items[0].age).toBeGreaterThanOrEqual(600_000)
  })

  it('sends the scans while the scanner is still reading', async () => {
    const { answers, counted } = shop()
    const input = (async function* () {
      yield '599001\n'
      await new Promise((resolve) => setTimeout(resolve, 3_300))
      expect(counted()).toEqual({ 1: 1 })
      yield '599001\n'
    })()
    expect((await run(['3', '--scan'], answers, input)).exit).toBe(0)
    expect(counted()).toEqual({ 1: 2 })
  }, 10_000)

  it('takes a refused thing out of its lot and counts the rest once', async () => {
    const { answers, counted } = shop()
    const { out } = await run(['3', '--scan'], answers, ['valtozatos\n599001\nab-2\n'])
    expect(counted()).toEqual({ 1: 1, 2: 1 })
    expect(out).toContain('valtozatos  (1 db): Ennek a terméknek')
  })

  it('refuses to start over another profile’s interrupted scans', async () => {
    const other = join(dirname(JOURNAL), 'profiles', 'other', 'stock-count-haszno.example-3.jsonl')
    mkdirSync(dirname(other), { recursive: true })
    writeFileSync(other, 'private')
    try {
      const { exit, err } = await run(['3', '--scan'], shop().answers, ['599001\n'])
      expect(exit).toBe(1)
      expect(err).toContain('másik profilban')
      expect(readFileSync(other, 'utf8')).toBe('private')
      expect(existsSync(JOURNAL + '.lock')).toBe(false)
    } finally { rmSync(other, { force: true }) }
  })

  it.each(['', '\n{"t":"scan","code":'])('ignores acknowledged scans without changing the other profile: %s', async tail => {
    const other = join(dirname(JOURNAL), 'profiles', 'other', 'stock-count-haszno.example-3.jsonl')
    mkdirSync(dirname(other), { recursive: true })
    const entries = [
      { t: 'scan', code: 'A', at: 1 },
      { t: 'lot', id: 'one', at: 2, taken: { A: 1 }, items: [{ code: 'A', counted: 1, productId: '1', variantId: null, name: 'A', at: 1 }] },
      { t: 'done', id: 'one' },
    ].map(entry => JSON.stringify(entry)).join('\n')
    writeFileSync(other, entries + tail)
    try {
      const { answers, counted } = shop()
      await run(['3', '--scan'], answers, ['599001\n'])
      expect(counted()).toEqual({ 1: 1 })
      expect(readFileSync(other, 'utf8')).toBe(entries + tail)
    } finally { rmSync(other, { force: true }) }
  })

  it('recovers a dead recovery owner and never steals a fresh same-process lock', () => {
    mkdirSync(dirname(JOURNAL), { recursive: true })
    const lock = JOURNAL + '.lock'
    writeFileSync(lock, '4194999')
    writeFileSync(lock + '.recover', '4194999')
    const journal = ScanJournal.open('https://haszno.example', 3)
    try {
      expect(existsSync(lock + '.recover')).toBe(false)
      expect(() => ScanJournal.open('https://haszno.example', 3)).toThrow(/már fut/)
      expect(existsSync(lock)).toBe(true)
    } finally { journal.close(false) }
  })

  it.each([true, false])('recovers a crashed directory lock (marker present: %s)', marked => {
    const lock = JOURNAL + '.lock'
    mkdirSync(lock, { recursive: true })
    if (marked) writeFileSync(join(lock, '4194999-deadbeef'), '')
    const journal = ScanJournal.open('https://haszno.example', 3)
    try {
      expect(readdirSync(lock)).toEqual([expect.stringMatching(`^${process.pid}-`)])
    } finally { journal.close(false) }
    expect(existsSync(lock)).toBe(false)
  })

  it('does not replace a stale lock while another process is recovering it', async () => {
    mkdirSync(dirname(JOURNAL), { recursive: true })
    const lock = JOURNAL + '.lock'
    writeFileSync(lock, '4194999')
    writeFileSync(lock + '.recover', String(process.ppid))
    try {
      expect((await run(['3', '--scan'], shop().answers, ['599001\n'])).exit).toBe(1)
      expect(readFileSync(lock, 'utf8')).toBe('4194999')
    } finally { rmSync(lock + '.recover', { force: true }) }
  })

  it('does not run twice for one store', async () => {
    mkdirSync(dirname(JOURNAL), { recursive: true })
    // Another process that is alive, and one that has just made its lock.
    for (const owner of [String(process.ppid), '']) {
      writeFileSync(`${JOURNAL}.lock`, owner)
      const { exit, err } = await run(['3', '--scan'], shop().answers, ['599001\n'])
      expect(exit).toBe(1)
      expect(err).toContain('már fut egy beolvasás')
      expect(err).toContain(`${JOURNAL}.lock`)
      expect(readFileSync(`${JOURNAL}.lock`, 'utf8')).toBe(owner)
    }
  })

  it.each([['an empty lock', ''], ['a lock with something else in it', 'x'], ['its own number from before a restart', String(process.pid)]])('takes over %s', async (_what, owner) => {
    mkdirSync(dirname(JOURNAL), { recursive: true })
    writeFileSync(`${JOURNAL}.lock`, owner)
    const old = new Date(Date.now() - 60_000)
    utimesSync(`${JOURNAL}.lock`, old, old)
    expect((await run(['3', '--scan'], shop().answers, ['599001\n'])).exit).toBe(0)
    expect(readdirSync(dirname(JOURNAL)).filter((f) => f.includes('.lock'))).toEqual([])
  })

  it('does not send a lot again that the server may have forgotten, and names it', async () => {
    const lot = (id: string, days: number, code: string, productId: string) => {
      const at = Date.now() - days * 86_400_000
      const scan = JSON.stringify({ t: 'scan', code, at }) + '\n'
      return scan.repeat(2) + JSON.stringify({ t: 'lot', id, at, taken: { [code]: 2 }, items: [{ productId, variantId: null, name: 'Termék', code, counted: 2, at }] }) + '\n'
    }
    mkdirSync(dirname(JOURNAL), { recursive: true })
    writeFileSync(JOURNAL, lot('old', 6.1, '599001', '1') + lot('new', 5.9, 'AB-2', '2'))
    const { answers, counted } = shop()
    const { out, exit, calls } = await run(['3', '--scan'], answers, [])
    expect(sent(calls).map((b) => b.requestId)).toEqual(['new'])
    expect(counted()).toEqual({ 2: 2 })
    expect(out).toContain('599001  (2 db): nem tudni, bekerült-e')
    expect(exit).toBe(1)
  })
})
