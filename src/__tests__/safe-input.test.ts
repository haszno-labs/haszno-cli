/** Mistakes that used to change or show the wrong thing without a word: runs the built CLI against a local server. */
import { spawn } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

let server: Server
let base = ''
const seen: string[] = []
const orders = [{ id: 7, externalId: 'E\u001b[2J-7', customerName: 'Kiss', status: 'received', totalGross: 25000, createdAt: '2026-12-24T10:00:00Z', items: [{ orderId: 7, qty: 1, priceGross: 25000, name: 'Ásó', sku: 'A' }] }]

beforeAll(async () => {
  server = createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`)
    res.setHeader('content-type', 'application/json')
    if (req.url?.endsWith('/closed')) {
      res.statusCode = 401
      return void res.end(JSON.stringify({ error: 'Ez a cím API-kulccsal közvetlenül nem hívható.', code: 'key_not_accepted_here' }))
    }
    res.end(JSON.stringify(req.url === '/api/agent/orders' ? orders : {}))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => { server.close() })
beforeEach(() => { seen.length = 0 })

function cli(args: string[], { url = base, key = 'legacy-key', input = '' } = {}): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [join(__dirname, '../../dist/index.js'), ...args], {
      stdio: 'pipe', env: { PATH: process.env['PATH'], HOME: process.env['HOME'], HASZNO_API_URL: url, HASZNO_API_KEY: key },
    })
    child.stdin.end(input)
    let out = ''
    let err = ''
    child.stdout.on('data', (chunk) => { out += String(chunk) })
    child.stderr.on('data', (chunk) => { err += String(chunk) })
    child.on('close', (code) => resolve({ code, out: out.replace(/\u00a0/g, ' '), err }))
  })
}

describe('input that is no whole number', () => {
  it.each([
    [['products', 'update', '1', '--price', '25.000', '--yes']],
    [['shop', 'edit', '1', '--price', '25 000 Ft']],
    [['shop', 'sold', '1', '--price', '25.000']],
    [['orders', 'ship', '5.7', '--yes']],
    // The invalid ids used to be dropped, and an empty list is not "the chosen products".
    [['products', 'apply-prices', '--ids', '12,x', '--yes']],
    [['products', 'apply-prices', '--ids', '', '--yes']],
    [['actions', 'propose', '--type', 'ar', '--product-id', '1', '--price', '25.000', '--reason', 'olcsóbb']],
  ])('%j is refused and nothing is sent', async (args) => {
    const { code } = await cli(args)
    expect([code, seen]).toEqual([2, []])
  })
})

it('shows order amounts in whole forints, and an order without an event log', async () => {
  const key = 'haszno_test_fixture'
  const list = await cli(['orders', 'list'], { key })
  expect(list.out).toContain('25 000 Ft')
  expect(list.out).not.toContain('\u001b')
  const show = await cli(['orders', 'show', '7'], { key })
  expect([show.code, show.err]).toEqual([0, ''])
  expect(show.out).toContain('1 db  × 25 000 Ft')
  expect(show.out).not.toContain('undefined')
})

it('tells a script that an unconfirmed write did not happen', async () => {
  const { code, out, err } = await cli(['orders', 'ship', '5', '--json'])
  expect([code, out, JSON.parse(err).code, seen]).toEqual([1, '', 'confirmation_required', []])
  const product = await cli(['products', 'listing', '5', '--off'])
  expect([product.code, product.out]).toEqual([1, ''])
  expect(product.err).toContain('--yes')
  expect(seen).toEqual([])
})

it('does not take a piped answer for a confirmation, and says so with exit code 1', async () => {
  for (const args of [['products', 'update', '5', '--price', '100'], ['orders', 'ship', '5'], ['orders', 'demo'], ['ideas', 'fill-keywords'], ['shop', 'reserve', '5']]) {
    const { code, err } = await cli(args, { input: 'y\n' })
    expect([args.join(' '), code]).toEqual([args.join(' '), 1])
    expect(err).toContain('--yes')
  }
  expect(seen.filter((request) => !request.startsWith('GET'))).toEqual([])
})

it('never repeats the approval code of a mistyped command', async () => {
  const code = 'v2:private.code-123'
  const base = ['webshop', 'publish', '--webshop-id', '4', '--yes']
  for (const args of [[...base, '--aproval-code', code], [...base, `--aproval-code=${code}`], [...base, '--approval-codes', code], [...base, '--kod', code], [...base, code],
    ['webshop', 'publsh', '--approval-code', code], ['webshop', 'publsh', code], [...base, '--approval-code', code]]) {
    const { code: exit, out, err } = await cli(args)
    expect(exit).not.toBe(0)
    expect(out + err, args.join(' ')).not.toContain('private')
  }
})

it('does not suggest signing in again when only the address is closed to keys', async () => {
  const { code, err } = await cli(['api', 'get', '/api/closed', '--json'])
  expect(code).toBe(1)
  expect(JSON.parse(err)).toMatchObject({ code: 'key_not_accepted_here', hint: expect.not.stringContaining('haszno login') })
})

it('names an unreachable server', async () => {
  const { code, err } = await cli(['orders', 'list', '--json'], { url: 'http://127.0.0.1:1' })
  expect(code).toBe(1)
  expect(JSON.parse(err)).toMatchObject({ code: 'network_error', hint: expect.stringContaining('haszno account doctor') })
})
