import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { Command } from 'commander'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { NetworkError } from '../client/error.js'
import { mcpJson } from '../client/mcp-json.js'
import { registerWatchCommands } from '../commands/watch.js'

vi.mock('../client/mcp-json.js', () => ({ mcpJson: vi.fn() }))
vi.mock('../client/text.js', async importOriginal => ({
  ...await importOriginal<typeof import('../client/text.js')>(), requireLogin: (opts: object) => ({ ...opts, apiKey: 'first' }),
}))
vi.mock('node:child_process', () => ({ spawn: vi.fn() }))

const read = vi.mocked(mcpJson)
const output: string[] = []
function start(...args: string[]) {
  const group = new Command().option('--json')
  registerWatchCommands(group)
  return group.parseAsync([...args, '--json', '--interval', '15'], { from: 'user' })
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(process.stdout, 'write').mockImplementation(line => !!output.push(String(line)))
  vi.spyOn(process.stderr, 'write').mockReturnValue(true)
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.resetAllMocks()
  output.length = 0
})

// Shaped as the hosted tools answer.
it.each([
  ['stock', 'haszno_list_restock', { id: 1, connectionId: null, stock: 5 }, { id: 1, connectionId: null, stock: 0 }],
  ['prices', 'haszno_market_price_watch', { id: 1, kind: 'price', new_price: 5 }, { id: 2, kind: 'price', new_price: 6 }],
  ['uptime', 'haszno_shop_uptime', { connectionId: 1, state: 'up' }, { connectionId: 1, state: 'down' }],
  ['messages', 'haszno_incoming_messages', { source: 'chat', id: 1, at: 'a' }, { source: 'ads', id: 1, at: 'a' }],
] as const)('%s skips baseline and repeated readings', async (kind, tool, first, next) => {
  const wrap = (item: object) => kind === 'uptime' ? { stores: [item] } : kind === 'prices' ? { data: { items: [item] } } : { items: [item] }
  read.mockResolvedValueOnce(wrap(first)).mockResolvedValueOnce(wrap(next))
    .mockResolvedValue(wrap({ ...next, checkedAt: 3 }))
  const count = process.listenerCount('SIGINT')
  const done = start(kind)
  await vi.advanceTimersByTimeAsync(30_000)
  process.emit('SIGINT')
  await done
  expect(process.listenerCount('SIGINT')).toBe(count)
  expect(read.mock.calls.map(call => call[0])).toEqual([tool, tool, tool])
  expect(read.mock.calls.map(call => call[2]?.apiKey)).toEqual(['first', 'first', 'first'])
  expect(output).toEqual([JSON.stringify(next) + '\n'])
})

it('tells again about a product that left the reorder list and came back', async () => {
  const row = { id: 7, connectionId: 1, stock: 0, suggestedQty: 10 }
  read.mockResolvedValueOnce({ items: [row] }).mockResolvedValueOnce({ items: [] }).mockResolvedValue({ items: [row] })
  const done = start('stock')
  await vi.advanceTimersByTimeAsync(45_000)
  process.emit('SIGINT')
  await done
  expect(output).toEqual([JSON.stringify(row) + '\n'])
})

it('does not tell again about a product that only slid off a full reorder list', async () => {
  const rows = Array.from({ length: 101 }, (_, i) => ({ id: i + 1, connectionId: 1, stock: 0, suggestedQty: 10 }))
  read.mockResolvedValueOnce({ items: rows.slice(0, 100) }).mockResolvedValueOnce({ items: rows.slice(1) }).mockResolvedValue({ items: rows.slice(0, 100) })
  const done = start('stock')
  await vi.advanceTimersByTimeAsync(45_000)
  process.emit('SIGINT')
  await done
  expect(output).toEqual([JSON.stringify(rows[100]) + '\n'])
})

it('backs off before establishing the baseline and resets after success', async () => {
  read.mockRejectedValueOnce(new NetworkError('offline')).mockResolvedValueOnce({ items: [{ id: 1 }] })
    .mockResolvedValue({ items: [{ id: 2 }] })
  const done = start('messages')
  await vi.advanceTimersByTimeAsync(29_999)
  expect(read).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(15_001)
  process.emit('SIGINT')
  await done
  expect(output).toEqual(['{"id":2}\n'])
})

it('previews exec and sends untrusted content only to stdin', async () => {
  const args = ['messages', '--exec', 'handler']
  await start(...args)
  expect(read).not.toHaveBeenCalled()
  const item = { id: 7, text: '$(echo test)\n\x1b[31m' }
  read.mockResolvedValueOnce({ items: [] }).mockResolvedValue({ items: [{ ...item, phone: '123' }, item] })
  const child = new EventEmitter()
  const end = vi.fn(() => child.emit('close', 0))
  vi.mocked(spawn).mockReturnValue(Object.assign(child, { stdin: { on: vi.fn(), end } }) as unknown as ReturnType<typeof spawn>)
  const done = start(...args, '--yes')
  await vi.advanceTimersByTimeAsync(15_000)
  process.emit('SIGINT')
  await done
  expect(spawn).toHaveBeenCalledTimes(1)
  expect(spawn).toHaveBeenCalledWith('handler', expect.objectContaining({ shell: true }))
  expect(end).toHaveBeenCalledWith(JSON.stringify(item) + '\n')
})
