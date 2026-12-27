import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Command } from 'commander'
import { afterEach, expect, it, vi } from 'vitest'
import { registerMediaCommands, type MediaDeps } from '../commands/media.js'

type Call = { name: string; arguments: Record<string, unknown> }
type Reply = object | { refused: object | string } | 'drop'
const servers: Server[] = []
afterEach(() => { for (const server of servers.splice(0)) server.close() })

const REQUEST_ID = '3f2b8c1e-5d4a-4b7e-9c1d-2a6f8e0b7c55'
const price = { dryRun: true, items: 1, pay: 'haszno', money: { amount: 49, currency: 'HUF' }, balanceHuf: 1000, confirmWith: { pay: 'haszno', requestId: REQUEST_ID, maxHuf: 49, confirm: true } }
const creation = (state: string, over: object = {}) => ({ id: 7, kind: 'image', state, model: 'marketing-image', prompt: 'x', resultUrl: null, costHuf: 49, paidBy: 'haszno', askAgainAfterSeconds: 10, ...over })
const running = { creations: [creation('running')] }
const done = { creations: [creation('done', { resultUrl: 'https://cdn.example.com/a/kep.png' })] }

/** An MCP server that gives these answers in order. */
async function standIn(replies: Reply[]) {
  const calls: Call[] = []
  const server = createServer((req, res) => {
    let text = ''
    req.on('data', (part) => { text += part }).on('end', () => {
      calls.push((JSON.parse(text) as { params: Call }).params)
      const reply = replies.shift() ?? { refused: 'unexpected call' }
      if (reply === 'drop') return void req.socket.destroy()
      const refused = 'refused' in reply ? reply.refused : undefined
      const answer = typeof refused === 'string' ? refused : JSON.stringify(refused ?? reply)
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: answer }], ...(refused && { isError: true }) } }))
    })
  })
  servers.push(server)
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready))
  return { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, calls }
}

async function run(replies: Reply[], args: string[], over: Partial<MediaDeps> = {}) {
  const { baseUrl, calls } = await standIn(replies)
  let [out, err] = ['', '']
  let exit: number | undefined
  const spies = [
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => { out += String(chunk); return true }),
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => { err += String(chunk); return true }),
    vi.spyOn(process, 'exit').mockImplementation((code) => { exit ??= Number(code); throw new Error('exit') }),
  ]
  const slept: number[] = []
  try {
    const program = new Command('haszno').option('--json').exitOverride()
    registerMediaCommands(program, { baseUrl, apiKey: 'haszno_test_fixture', retryDelayMs: 0, readConfig: () => ({}) }, {
      sleep: async (ms) => { slept.push(ms) }, confirm: async () => false, ...over,
    })
    await program.parseAsync(['node', 'haszno', ...args])
  } catch (error) {
    if ((error as Error).message !== 'exit' && !(error as { code?: string }).code?.startsWith('commander.')) throw error
    exit ??= (error as { exitCode?: number }).exitCode
  } finally { spies.forEach((spy) => spy.mockRestore()) }
  return { out, err, exit, calls, slept }
}

it('shows the price, asks, starts with what the preview gave, and waits for the file', async () => {
  const questions: string[] = []
  const r = await run([price, running, running, done], ['media', 'create', 'coffee maker', '--image', 'https://example.com/a.jpg', '--aspect', '1:1'], { confirm: async (q) => { questions.push(q); return true } })
  const input = { model: 'marketing-image', prompt: 'coffee maker', count: 1, images: ['https://example.com/a.jpg'], aspect: '1:1' }
  expect(r.calls).toEqual([
    { name: 'haszno_studio_generate', arguments: input },
    { name: 'haszno_studio_generate', arguments: { ...input, pay: 'haszno', requestId: REQUEST_ID, maxHuf: 49, confirm: true } },
    { name: 'haszno_studio_get', arguments: { ids: [7] } }, { name: 'haszno_studio_get', arguments: { ids: [7] } },
  ])
  expect(questions).toHaveLength(1)
  expect(r.err).toContain('Ára: 49 Ft')
  expect(r.out).toContain('https://cdn.example.com/a/kep.png')
  expect(r.slept).toEqual([10_000, 10_000])
  expect(r.exit).toBeUndefined()
})

it('spends nothing without a yes', async () => {
  const human = await run([price], ['media', 'create', 'coffee maker'])
  expect(human).toMatchObject({ exit: 1 })
  expect(human.calls).toHaveLength(1)
  const confirm = vi.fn(async () => true)
  const agent = await run([price], ['--json', 'media', 'create', 'coffee maker'], { confirm })
  expect(agent.exit).toBe(1)
  expect(agent.calls).toHaveLength(1)
  expect(confirm).not.toHaveBeenCalled()
  expect(JSON.parse(agent.out)).toMatchObject({ dryRun: true, money: { amount: 49 } })
  expect(agent.err).toContain('confirmation_required')
})

it('does not start above --max or without enough credits, even with --yes', async () => {
  for (const [reply, more, code] of [[price, ['--max', '40'], 'over_max'], [{ ...price, willBeRefused: 'x' }, [], 'not_enough_credits']] as const) {
    const r = await run([reply], ['--json', 'media', 'create', 'coffee maker', '--yes', ...more])
    expect(r.exit).toBe(1)
    expect(r.err).toContain(code)
    expect(r.calls).toHaveLength(1)
  }
})

it('never charges the own Higgsfield account past a limit in forints, or without being told to', async () => {
  const own = { ...price, pay: 'own', money: { amount: 4.2, currency: 'USD' }, confirmWith: { pay: 'own', requestId: REQUEST_ID, confirm: true } }
  for (const [args, code] of [[['--max', '2000', '--pay', 'own'], 'max_needs_credits'], [[], 'pay_required']] as const) {
    const r = await run([own], ['--json', 'media', 'create', 'coffee maker', '--yes', ...args])
    expect(r).toMatchObject({ exit: 1 })
    expect(r.err).toContain(code)
    expect(r.calls).toHaveLength(1)
  }
  expect((await run([own, running], ['media', 'create', 'coffee maker', '--yes', '--pay', 'own', '--no-wait'])).calls).toHaveLength(2)
})

it('says that it may have started when the server failed, not when it refused', async () => {
  const failed = await run([price, { refused: { status: 500, error: 'Hiba' } }], ['media', 'create', 'coffee maker', '--yes'])
  expect(failed.err).toContain('Lehet, hogy elindult')
  for (const refused of [{ status: 402, code: 'studio_credits_low', error: 'Kevés' }, { status: 503, code: 'studio_credit_back', error: 'Visszaadtuk' }]) {
    expect((await run([price, { refused }], ['media', 'create', 'coffee maker', '--yes'])).err).not.toContain('Lehet, hogy elindult')
  }
})

it('sends the paid call once, and says how to look when its answer is lost', async () => {
  const r = await run([price, 'drop'], ['media', 'create', 'coffee maker', '--yes'])
  expect(r.calls).toHaveLength(2)
  expect(r.exit).toBe(1)
  expect(r.err).toContain('haszno media list')
})

it('goes on waiting after a lost look', async () => {
  const r = await run([price, running, 'drop', done], ['media', 'create', 'coffee maker', '--yes'])
  expect(r.exit).toBeUndefined()
  expect(r.out).toContain('kep.png')
})

it('--no-wait gives the id back; --out needs the file', async () => {
  const r = await run([price, running], ['media', 'create', 'coffee maker', '--yes', '--no-wait'])
  expect(r.calls).toHaveLength(2)
  expect(r.out).toContain('haszno media get 7 --wait')
  expect(await run([], ['media', 'create', 'x', '--no-wait', '--out', '.'])).toMatchObject({ exit: 2, calls: [] })
})

it('saves the finished file, and only from https', async () => {
  const dir = join(mkdtempSync(join(tmpdir(), 'haszno-media-')), 'new')
  const fetchFn = vi.fn(async () => new Response('bytes')) as unknown as typeof fetch
  const r = await run([done], ['media', 'get', '#7', '--out', dir], { fetchFn })
  expect(readFileSync(join(dir, 'haszno-7.png'), 'utf8')).toBe('bytes')
  expect(r.out).toContain('Mentve:')
  const bad = await run([{ creations: [creation('done', { id: 8, resultUrl: 'file:///etc/passwd' })] }], ['media', 'get', '8', '--out', dir], { fetchFn })
  expect(bad.exit).toBe(1)
  expect(existsSync(join(dir, 'haszno-8.png'))).toBe(false)
  expect(fetchFn).toHaveBeenCalledTimes(1)
})

it('ends with 1 when a creation failed or is missing', async () => {
  expect((await run([{ creations: [creation('failed', { error: 'Nem sikerült' })] }], ['media', 'get', '7'])).exit).toBe(1)
  expect((await run([{ ...done, problems: [{ id: 9, status: 404 }] }], ['media', 'get', '7', '9'])).err).toContain('#9')
})

it('swaps the background of a finished video, and refuses half a swap before anything is asked', async () => {
  const sourceVideoUrl = 'https://cdn.example.com/film.mp4'
  const swap = ['media', 'create', 'bright kitchen', '--swap', 'background', '--video', sourceVideoUrl]
  const image = ['--image', 'https://example.com/a.jpg']
  const { calls } = await run([price], [...swap, ...image])
  expect(calls).toEqual([{ name: 'haszno_studio_generate', arguments: { model: 'video-swap', prompt: 'bright kitchen', count: 1, swap: { mode: 'background', sourceVideoUrl }, images: ['https://example.com/a.jpg'] } }])
  for (const args of [swap, [...swap.slice(0, 5), ...image], [...swap, ...image, '--model', 'soul-2'], [...swap.slice(0, 6), 'https://cdn.example.com/film.mp4?a=1', ...image], ['media', 'create', 'x', '--model', 'video-swap', ...image]]) {
    expect(await run([], args)).toMatchObject({ exit: 2, calls: [] })
  }
})

it('refuses a file that is no picture before anything is asked', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'haszno-media-')), 'a.jpg')
  writeFileSync(file, 'text')
  for (const image of [file, 'http://example.com/a.jpg', '/no/such.jpg']) expect(await run([], ['media', 'create', 'x', '--image', image])).toMatchObject({ exit: 2, calls: [] })
})

it('lists what there is, without control characters, and shows the sentence of a refusal', async () => {
  const overview = { credits: { balanceHuf: 3000, agentsMaySpendTodayHuf: 5000 }, models: [{ id: 'soul-2', kind: 'image', name: 'SOUL' }], creations: [creation('done', { prompt: 'a\u001b[31mb' })], more: 0, page: 'https://haszno.com/app/kreativ-studio' }
  const r = await run([overview], ['media'])
  expect(r.calls).toEqual([{ name: 'haszno_studio_overview', arguments: { limit: 12 } }])
  expect(r.out).toContain('soul-2 (kép)')
  expect(r.out).not.toContain('\u001b')
  expect((await run([{ refused: { status: 429, error: 'Elfogyott a napi keret.' } }], ['media'])).err).toMatch(/Elfogyott a napi keret\./)
})
