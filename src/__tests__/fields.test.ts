import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { Command } from 'commander'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { filterOutput, filterStdout, parseFields, pickFields } from '../client/fields.js'
import { registerOrdersCommands } from '../commands/orders.js'
import { registerProductsCommands } from '../commands/products.js'

describe('pickFields', () => {
  it('keeps the named fields of every item, nested ones in place', () => {
    const data = [{ id: 1, name: 'A', current: { marginPct: 5, cost: 9 } }, { id: 2, name: 'B', current: { marginPct: 7, cost: 1 } }]
    expect(pickFields(data, ['id', 'current.marginPct']).value).toEqual([{ id: 1, current: { marginPct: 5 } }, { id: 2, current: { marginPct: 7 } }])
  })
  it('reaches into { items, total } and keeps the simple values', () => {
    expect(pickFields({ items: [{ id: 1, name: 'A' }], total: 1, next: null, meta: { a: 1 } }, ['name']).value)
      .toEqual({ items: [{ name: 'A' }], total: 1, next: null })
  })
  it('keeps nothing but the named fields of a record', () => {
    const order = { id: 7, customerName: 'X', items: [{ sku: 'x', qty: 1 }], events: [{ note: 'y' }] }
    expect(pickFields(order, ['id', 'items']).value).toEqual({ id: 7, items: order.items })
    expect(pickFields(order, ['items.sku']).value).toEqual({ items: [{ sku: 'x' }] })
    expect(pickFields(order, ['sku'])).toMatchObject({ value: {}, missing: ['sku'], available: ['id', 'customerName', 'items', 'events'] })
  })
  it('reports a field only when no item has it', () => {
    const data = [{ id: 1 }, { id: 2, note: 'x' }]
    expect(pickFields(data, ['id', 'note']).missing).toEqual([])
    expect(pickFields(data, ['nmae'])).toMatchObject({ missing: ['nmae'], available: ['id', 'note'] })
    expect(pickFields([], ['id']).missing).toEqual([])
  })
  it('keeps the shape of a page, whatever it holds', () => {
    const page = { items: [{ id: 1, status: 'new', a: 1 }], total: 1, status: 'ok', meta: { a: 1 } }
    expect(pickFields(page, ['id', 'status'])).toMatchObject({ value: { items: [{ id: 1, status: 'new' }], total: 1, status: 'ok' }, missing: [] })
    expect(pickFields(page, ['items.id']).value).toEqual({ items: [{ id: 1 }], total: 1, status: 'ok' })
    expect(pickFields({ ...page, items: [] }, ['id'])).toMatchObject({ value: { items: [], total: 1, status: 'ok' }, missing: [] })
    expect(pickFields(page, ['nmae'])).toMatchObject({ missing: ['nmae'], available: ['id', 'status', 'a'] })
  })
  it('reaches into nested lists', () => {
    const order = { id: 7, items: [{ sku: 'x', qty: 1, a: 1 }, { sku: 'y', qty: 2, a: 2 }] }
    const value = { id: 7, items: [{ sku: 'x', qty: 1 }, { sku: 'y', qty: 2 }] }
    expect(pickFields(order, ['id', 'items.sku', 'items.qty'])).toMatchObject({ value, missing: [] })
    expect(pickFields([order], ['id', 'items.sku', 'items.qty']).value).toEqual([value])
    for (const both of [['items', 'items.sku'], ['items.sku', 'items']]) expect(pickFields(order, both)).toMatchObject({ value: { items: order.items }, missing: [] })
  })
  it('does not empty lists that have none of the names', () => {
    const errors = [{ code: 'X', message: 'failed' }]
    expect(pickFields({ items: [{ id: 1, a: 1 }], errors }, ['id']).value).toEqual({ items: [{ id: 1 }], errors })
  })
  it('treats an empty nested value as empty, not as a wrong name', () => {
    expect(pickFields({ id: 7, items: [] }, ['id', 'items.sku'])).toMatchObject({ value: { id: 7, items: [] }, missing: [] })
    expect(pickFields([{ current: null }], ['current.marginPct'])).toMatchObject({ value: [{ current: null }], missing: [] })
    expect(pickFields([{ tags: ['a', 'b'] }], ['tags.x'])).toMatchObject({ value: [{ tags: [] }], missing: ['tags.x'] })
  })
  it('keeps null values and ignores inherited names', () => {
    expect(pickFields([{ id: null }], ['id']).value).toEqual([{ id: null }])
    expect(pickFields([{ id: 1 }], ['constructor']).missing).toEqual(['constructor'])
  })
})

describe('filterOutput', () => {
  it('leaves everything that is not one JSON document alone', () => {
    for (const text of ['Kész.\n', '[2026-12-01] Anna: szia\n', '{ nem json\n', '', '"text"\n']) expect(filterOutput(text, ['id'], vi.fn())).toBe(text)
  })
  it('keeps the layout', () => {
    expect(filterOutput('{"id":1,"a":2}\n', ['id'], vi.fn())).toBe('{"id":1}\n')
    expect(filterOutput('{\n  "id": 1,\n  "a": 2\n}', ['id'], vi.fn())).toBe('{\n  "id": 1\n}')
  })
  it('names the available fields when one is missing', () => {
    const warn = vi.fn()
    filterOutput('[{"id":1,"name":"A"}]', ['nmae'], warn)
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/nmae.*id, name/))
  })
})

it('parses the list', () => {
  expect(parseFields(' id, name ,,id')).toEqual(['id', 'name'])
  expect(parseFields(' , ')).toEqual([])
})

describe('commands', () => {
  const original = process.stdout.write
  afterEach(() => { process.stdout.write = original; vi.restoreAllMocks() })

  const run = async (register: (program: Command, client: never) => void, client: unknown, args: string[]) => {
    let out = ''
    process.stdout.write = ((chunk: string) => { out += chunk; return true }) as typeof process.stdout.write
    // Vitest replaces console.log; in Node it writes to stdout.
    vi.spyOn(console, 'log').mockImplementation((text: string) => { process.stdout.write(`${text}\n`) })
    filterStdout(['id'])
    const program = new Command().option('--json').exitOverride()
    register(program, client as never)
    await program.parseAsync(['--json', ...args], { from: 'user' })
    return JSON.parse(out)
  }

  it('covers a command that writes to stdout', async () => {
    const client = { orders: { list: async () => [{ id: 'o1', status: 'new', customer: 'X' }] } }
    expect(await run(registerOrdersCommands as never, client, ['orders', 'list'])).toEqual([{ id: 'o1' }])
  })
  it('covers a command that uses console.log', async () => {
    const client = { products: { list: async () => [{ id: 'p1', name: 'A' }] } }
    expect(await run(registerProductsCommands as never, client, ['products', 'list'])).toEqual([{ id: 'p1' }])
  })
})

describe('the built CLI', () => {
  const haszno = (...args: string[]) => {
    const env = { PATH: process.env['PATH'], HOME: '/nonexistent' }
    return spawnSync(process.execPath, [fileURLToPath(new URL('../../dist/index.js', import.meta.url)), ...args], { env, encoding: 'utf8', timeout: 20_000 })
  }
  it('takes --fields after the command and turns on JSON', () => {
    const { status, stdout } = haszno('help', 'orders', 'list', '--fields', 'usage')
    expect(status).toBe(0)
    expect(Object.keys(JSON.parse(stdout))).toEqual(['usage'])
  })
  it('refuses an empty list', () => {
    expect(haszno('help', '--fields', ',')).toMatchObject({ status: 2, stdout: '' })
  })
})
