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
    res.end(JSON.stringify(req.url === '/api/agent/orders' ? orders : {}))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => { server.close() })
beforeEach(() => { seen.length = 0 })

function cli(args: string[], { url = base, key = 'legacy-key' } = {}): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [join(__dirname, '../../dist/index.js'), ...args], {
      stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: process.env['PATH'], HOME: process.env['HOME'], HASZNO_API_URL: url, HASZNO_API_KEY: key },
    })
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
  expect(product.out).toContain('--yes')
  expect(seen).toEqual([])
})

it('names an unreachable server', async () => {
  const { code, err } = await cli(['orders', 'list', '--json'], { url: 'http://127.0.0.1:1' })
  expect(code).toBe(1)
  expect(JSON.parse(err)).toMatchObject({ code: 'network_error', hint: expect.stringContaining('haszno account doctor') })
})
