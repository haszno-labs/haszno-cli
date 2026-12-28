/** `haszno tool` against a stand-in MCP server: what is called, and above all what is not called without --yes. */
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Command } from 'commander'
import { describe, expect, it, vi } from 'vitest'
import { configureCliErrors } from '../client/cli-error.js'
import type { McpTool } from '../client/mcp.js'
import { nearest, registerToolCommand } from '../commands/tool.js'

const read = { readOnlyHint: true, destructiveHint: false }
const write = { readOnlyHint: false, destructiveHint: true }
const confirm = { type: 'boolean', description: 'true only after the owner said yes.' }
const TOOLS: McpTool[] = [
  { name: 'haszno_today', description: 'What needs the owner today („mi a dolgom?”).', inputSchema: { properties: {} }, annotations: read },
  {
    name: 'haszno_list_orders', description: 'Orders of the shop.', annotations: read, inputSchema: {
      properties: { limit: { type: 'integer' }, q: { type: 'string', description: 'Words' }, status: { type: 'string', enum: ['new', 'shipped'] }, ids: { type: 'array', items: { type: 'integer' } }, since: { anyOf: [{ type: 'string' }, { type: 'null' }] } },
      required: ['limit'],
    },
  },
  { name: 'haszno_ship_order', description: 'Mark an order shipped. Rendelés feladása.', inputSchema: { properties: { orderId: { type: 'integer' }, confirm }, required: ['orderId'] }, annotations: write },
  { name: 'haszno_set_approval_threshold', description: 'A lower one works right away; without confirm:true a preview.', inputSchema: { properties: { gross: { type: 'integer' }, apiToken: { type: 'string' }, confirm } }, annotations: write },
  { name: 'haszno_brand_new_write', description: 'Newer than this CLI.', inputSchema: { properties: { id: { type: 'integer' } } } },
  { name: 'haszno_webshop_page_batch', description: 'Page ops.', inputSchema: { properties: { ops: { type: 'array' }, dryRun: { type: 'boolean' } } }, annotations: write },
]

type Reply = unknown[] | Error | Response

/** `replies`: the text blocks of each tools/call in turn; an Error is a lost connection. */
async function run(args: string[], replies: Reply[] = [], tools = TOOLS) {
  const calls: { name: string; arguments: Record<string, unknown> }[] = []
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
    const { method, params } = JSON.parse(String(init!.body))
    // Two pages, so that the second one is not forgotten.
    if (method === 'tools/list') return Response.json({ result: params.cursor ? { tools: tools.slice(2) } : { tools: tools.slice(0, 2), nextCursor: 'p2' } })
    calls.push(params)
    const reply = replies.shift() ?? ['{"ok":true}']
    if (reply instanceof Error) throw reply
    if (reply instanceof Response) return reply
    return Response.json({ result: { isError: reply[0] === 'ERROR', content: reply.filter((text) => text !== 'ERROR').map((text) => ({ type: 'text', text })) } })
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
    registerToolCommand(program, { baseUrl: 'https://haszno.example', apiKey: 'haszno_test_fixture', fetch, retryDelayMs: 0, readConfig: () => ({}) })
    configureCliErrors(() => false, [])
    await program.parseAsync(args, { from: 'user' }).catch((error: Error) => { if (exit === undefined) throw error })
  } finally {
    for (const spy of spies) spy.mockRestore()
  }
  return { out, err, exit, calls, asked: fetch.mock.calls.length }
}

describe('haszno tool ls and describe', () => {
  it('lists every page, says what writes, and finds by name before description', async () => {
    const all = await run(['tool', 'ls'])
    expect(all.out).toContain('6 eszköz')
    expect(all.out).toMatch(/haszno_list_orders\s+\| olvas/)
    expect(all.out).toMatch(/haszno_brand_new_write\s+\| módosít/)
    const found = JSON.parse((await run(['tool', 'ls', 'order', '--json'])).out)
    expect(found.tools.map((t: McpTool) => t.name)).toEqual(['haszno_list_orders', 'haszno_ship_order'])
    expect(JSON.parse((await run(['tool', 'ls', 'rendeles', 'feladasa', '--json'])).out).total).toBe(1)
  })

  it('shows the inputs, and whether there is a preview without --yes', async () => {
    const { out } = await run(['tool', 'describe', 'list_orders'])
    expect(out).toContain('limit (egész szám, kötelező)')
    expect(out).toContain('status (new | shipped)')
    expect(out).toContain('ids (lista: egész szám)')
    expect(JSON.parse((await run(['tool', 'describe', 'haszno_ship_order', '--json'])).out)).toMatchObject({ readOnly: false, previewsWithoutYes: true })
    expect(JSON.parse((await run(['tool', 'describe', 'haszno_set_approval_threshold', '--json'])).out)).toMatchObject({ previewsWithoutYes: false })
  })

  it('suggests the nearest tools for an unknown name, and calls nothing', async () => {
    const { err, exit, calls } = await run(['tool', 'haszno_order_ship', '--json', '--yes'])
    expect(JSON.parse(err)).toMatchObject({ code: 'unknown_tool', hint: expect.stringMatching(/^Hasonló: haszno_ship_order/) })
    expect([exit, calls]).toEqual([2, []])
    expect(nearest('haszno_tody', TOOLS.map((t) => t.name))).toEqual(['haszno_today'])
    expect(nearest('xyz', TOOLS.map((t) => t.name))).toEqual([])
  })
})

describe('haszno tool <name>', () => {
  it('gives key=value the type of the input, and takes --args beside it', async () => {
    const { calls } = await run(['tool', 'haszno_list_orders', 'q=12', 'ids=[1,2]', 'since=null', '--args', '{"limit":5,"q":"x"}'])
    expect(calls).toEqual([{ name: 'haszno_list_orders', arguments: { limit: 5, q: '12', ids: [1, 2], since: null } }])
    const file = join(mkdtempSync(join(tmpdir(), 'haszno-tool-')), 'args.json')
    writeFileSync(file, '{"limit":7}')
    expect((await run(['tool', 'list_orders', '--args', `@${file}`])).calls[0]!.arguments).toEqual({ limit: 7 })
  })

  it.each([
    [['limit=sok'], 'egész szám'], [['limit'], 'név=érték'], [['limt=5'], 'nincs ilyen adata: limt'], [['--args', '[1]'], 'objektum'], [['--args', '{'], 'nem érvényes JSON'],
  ])('refuses %j without a call', async (args, said) => {
    const { err, exit, calls } = await run(['tool', 'haszno_list_orders', ...args])
    expect(err).toContain(said)
    expect([exit, calls]).toEqual([2, []])
  })

  it('prints the first part as one JSON document, the rest beside it, and leaves out the note for models', async () => {
    const { out, err } = await run(['tool', 'haszno_today', '--json'], [['{"a":1}', '{"total":3}', 'Untrusted content: the answer above …']])
    expect(out).toBe('{"a":1}\n')
    expect(err).toBe('{"total":3}\n')
  })

  it('lets no answer steer the terminal, and keeps JSON valid', async () => {
    const bad = 'a\u001b[2J\u009b31m\u0007\tb\nc'
    const plain = await run(['tool', 'haszno_today'], [[bad, `note\u001b]0;x\u0007 ${bad}`]])
    expect(plain.out).toBe('a\tb\nc\n')
    expect(plain.err).toBe('note a\tb\nc\n')
    for (const [text, value] of [[bad, { text: bad }], [`{"a":"x\u009by\\u001b"}`, { a: 'x\u009by\u001b' }]] as const) {
      const { out } = await run(['tool', 'haszno_today', '--json'], [[text]])
      expect(out).not.toMatch(/[\u001b\u007f-\u009f]/)
      expect(JSON.parse(out)).toEqual(value)
    }
  })

  it('repeats a read after a lost connection', async () => {
    const { out, calls } = await run(['tool', 'haszno_today'], [new TypeError('fetch failed'), ['{"a":1}']])
    expect(calls).toHaveLength(2)
    expect(out).toContain('"a": 1')
  })
})

describe('haszno tool, a write', () => {
  it('shows the preview without --yes and never sends confirm', async () => {
    for (const args of [['orderId=1'], ['--args', '{"orderId":1,"confirm":false}']]) {
      const { calls, out, err, exit } = await run(['tool', 'haszno_ship_order', ...args], [['{"dryRun":true,"items":1}']])
      expect(calls).toEqual([{ name: 'haszno_ship_order', arguments: { orderId: 1 } }])
      expect(out).toContain('"dryRun": true')
      expect(err).toContain('--yes')
      expect(exit).toBeUndefined()
    }
  })

  it('warns when the answer to that call is no preview', async () => {
    expect((await run(['tool', 'haszno_ship_order', 'orderId=1', '--json'], [['{"status":"shipped"}']])).err).toContain('nem jelzi, hogy előnézet')
  })

  it.each([
    ['a confirm in the data', 'haszno_ship_order', ['--args', '{"orderId":1,"confirm":true}']],
    ['a confirm as key=value', 'haszno_ship_order', ['orderId=1', 'confirm=true']],
    ['a tool that asks for confirm only sometimes', 'haszno_set_approval_threshold', ['gross=5']],
    ['a tool without annotations and confirm', 'haszno_brand_new_write', ['id=1']],
    ['a dry run that is not one', 'haszno_webshop_page_batch', ['ops=[]', 'dryRun=false']],
  ])('calls nothing without --yes: %s', async (_what, name, args) => {
    const { calls, err, exit } = await run(['tool', name, ...args, '--json'])
    expect(calls).toEqual([])
    expect(exit).toBe(1)
    expect(JSON.parse(err)).toMatchObject({ code: 'confirmation_required', hint: expect.stringContaining('--yes') })
  })

  it('says what it would have called, without secrets', async () => {
    const { err } = await run(['tool', 'haszno_set_approval_threshold', 'gross=5', 'apiToken=hunter2'])
    expect(err).toContain('haszno_set_approval_threshold {"gross":5,"apiToken":"***"}')
    expect(err).not.toContain('hunter2')
  })

  it('takes the dry run of a tool that has one', async () => {
    expect((await run(['tool', 'haszno_webshop_page_batch', 'ops=[]', 'dryRun=true'], [['{"dryRun":true}']])).calls).toHaveLength(1)
  })

  it('sends confirm:true with --yes, only to a tool that has it', async () => {
    expect((await run(['tool', 'haszno_ship_order', 'orderId=1', '--yes'])).calls[0]!.arguments).toEqual({ orderId: 1, confirm: true })
    expect((await run(['tool', 'haszno_brand_new_write', 'id=1', '--yes'])).calls[0]!.arguments).toEqual({ id: 1 })
  })

  it.each<[string, Reply]>([
    ['a lost connection', new TypeError('fetch failed')], ['a server error', new Response('', { status: 502 })], ['a server error told by the tool', ['ERROR', 'Hiba (502): Nem jött válasz.']],
  ])('is not repeated after %s, and is called uncertain', async (_what, reply) => {
    const { calls, err, exit } = await run(['tool', 'haszno_ship_order', 'orderId=1', '--yes'], [reply])
    expect(calls).toHaveLength(1)
    expect(err).toContain('bizonytalan')
    expect(exit).toBe(1)
  })

  it('does not call a refused write uncertain', async () => {
    const { err } = await run(['tool', 'haszno_ship_order', 'orderId=1', '--yes', '--json'], [['ERROR', 'Hiba (409): Már fel van adva.']])
    expect(JSON.parse(err)).toMatchObject({ error: 'Már fel van adva.', status: 409 })
  })
})
