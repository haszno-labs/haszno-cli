/** haszno stock count: a stocktake from a file or a scanner, against a stand-in that counts like the server. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { CONFIG_PATH } from '../client/config.js'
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

  it.each([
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
    await run(['3', file('599001;12')], answers)
    const other = await run(['3', '--yes', '--list-version', 'v0'], answers)
    expect([other.exit, writes(other.calls), other.err.includes('közben megváltozott')]).toEqual([1, [], true])
    const same = await run(['3', '--yes', '--list-version', 'v1', '--json'], answers)
    expect(same.calls.map((c) => c.route)).toEqual([`GET ${ROOT}`, `POST ${ROOT}/${COUNT}/save`])
    expect(same.json()).toMatchObject({ finished: true, saved: 1, unchanged: 0, refused: [] })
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

  it('does not run twice for one store', async () => {
    mkdirSync(dirname(JOURNAL), { recursive: true })
    writeFileSync(`${JOURNAL}.lock`, String(process.pid))
    const { exit, err } = await run(['3', '--scan'], shop().answers, ['599001\n'])
    expect(exit).toBe(1)
    expect(err).toContain('már fut egy beolvasás')
    expect(readFileSync(`${JOURNAL}.lock`, 'utf8')).toBe(String(process.pid))
  })
})
