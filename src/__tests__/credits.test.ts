import { Command } from 'commander'
import { describe, expect, it, vi } from 'vitest'
import { registerCreditsCommands } from '../commands/credits.js'

const route = '/api/agent/credit-limits'
const overview = {
  parts: [
    { id: 'blue:voice', group: 'blue', name: 'Hang' },
    { id: 'blue', group: null, name: 'BLUE' },
    { id: 'data', group: null, name: 'Adat' },
  ],
  limits: [{ part: 'blue:voice', userId: 7, name: 'Éva', credits: 40, used: 10, period: 'day', stop: false, resetsAt: '2027-01-01T00:00:00Z' }],
  people: [{ userId: 7, name: 'Éva' }, { userId: 8, name: 'a@example.com' }],
  use: [{ part: 'blue', process: 'blue:voice', credits: 60 }, { part: 'blue', process: null, credits: 20 }],
  canManage: true, settings: { agentDailyCap: 50, agentToday: 5, paidToday: 0, dailyPaidCap: null },
}
const pending = { pending: true, actionId: 12, approvalUrl: 'https://haszno.example/approve/12' }
const tool = (data: unknown, isError = false) => Response.json({ result: { isError, content: [{ type: 'text', text: JSON.stringify(data) }] } })
const saved = () => Response.json({ changed: true, limits: [] })

async function run(args: string[], ...responses: Response[]) {
  const calls: { path: string; method?: string; body: any }[] = []
  const fetch: typeof globalThis.fetch = async (input, init) => {
    calls.push({ path: new URL(String(input)).pathname, method: init?.method, body: init?.body && JSON.parse(String(init.body)) })
    return responses.shift() ?? Response.json({}, { status: 400 })
  }
  let out = ''
  let err = ''
  let exit: number | undefined
  const spies = [
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => { out += String(chunk); return true }),
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => { err += String(chunk); return true }),
    vi.spyOn(process, 'exit').mockImplementation((code) => { exit = Number(code); throw new Error('exit') }),
  ]
  try {
    const program = new Command('haszno').option('--json').exitOverride()
    registerCreditsCommands(program, { baseUrl: 'https://haszno.example', apiKey: 'haszno_test_fixture', fetch, readConfig: () => ({}) })
    await program.parseAsync(['credits', ...args], { from: 'user' }).catch((error: unknown) => { if (exit === undefined) throw error })
  } finally {
    for (const spy of spies) spy.mockRestore()
  }
  return { calls, out, err, exit }
}

describe('haszno credits', () => {
  it('groups monthly use and shows the separate daily limit and reset', async () => {
    const { out, calls } = await run(['limits'], Response.json(overview))
    expect(calls[0]).toMatchObject({ method: 'GET', path: route })
    expect(out).toMatch(/blue · BLUE\s+\| 80.*\n  blue:voice · Hang\s+\| 60.*Éva.*napi.*10 \/ 40.*figyelés.*25%.*jan\. 1\. 01:00/)
    expect(out).toContain('data · Adat')
    expect(out).toContain('Ügynökök és API-kulcsok napi korlátja (agents): 5 / 50')
    expect(JSON.parse((await run(['limits', '--json'], Response.json(overview))).out)).toEqual(overview)
  })

  it.each(['20000', '20_000', '20 000'])('tightens directly for %s', async (amount) => {
    const { calls, out } = await run(['limit', 'set', 'blue:voice', amount, '--json'], saved())
    expect(calls).toEqual([{ method: 'POST', path: route, body: { part: 'blue:voice', credits: 20000, userId: null, period: 'month' } }])
    expect(JSON.parse(out).changed).toBe(true)
  })

  it.each(['+1', '1e3', '2.5', '20__000', '20 00', '1_000 000', '1000000001'])('rejects %s before writing', async (amount) => {
    expect(await run(['limit', 'set', 'all', amount])).toMatchObject({ calls: [], exit: 2 })
  })

  it('resolves a name and queues the exact set request on owner conflict', async () => {
    const body = { part: null, userId: 7, period: 'day', credits: 20000, stop: false }
    const request = { method: 'POST', path: route + '/request', body: { action: 'set', ...body } }
    const conflict = Response.json({ code: 'credit_limit_needs_owner', request }, { status: 409 })
    const { calls, out } = await run(['limit', 'set', 'all', '20', '000', '--watch', '--person', 'éva', '--per', 'day'],
      Response.json(overview), conflict, tool(pending))
    expect(calls[1].body).toEqual(body)
    expect(calls[2].body.params).toEqual({ name: 'haszno_api_call', arguments: { ...request, confirm: true } })
    expect(out).toContain('jóváhagyásra vár')
    expect(out).toContain(pending.approvalUrl)
    expect(out).not.toContain('mentve')
  })

  it('queues removal directly and preserves the approval URL in JSON', async () => {
    const { calls, out } = await run(['limit', 'remove', 'blue:voice', '--person', 'Éva', '--per', 'day', '--json'], Response.json(overview), Response.json(overview), tool(pending))
    expect(calls).toHaveLength(3)
    expect(calls[2].body.params.arguments).toEqual({
      method: 'POST', path: route + '/request', confirm: true, body: { action: 'remove', part: 'blue:voice', userId: 7, period: 'day' },
    })
    expect(JSON.parse(out)).toEqual(pending)
  })

  it.each([
    [['blue:voice', '--person', '7'], '--per day'], [['blue:voice', '--per', 'day'], 'Nincs ilyen korlát'], [['paid'], 'Nincs ilyen korlát'],
  ])('does not ask the owner to remove a limit that is not there: %s', async (args, says) => {
    const { calls, err, exit } = await run(['limit', 'remove', ...args], Response.json(overview))
    expect(calls).toHaveLength(1)
    expect(exit).toBe(1)
    expect(err).toContain(says)
  })

  it('takes an amount copied from its own table, and says what was saved', async () => {
    const { calls, out } = await run(['limit', 'set', 'blue', '20\u00a0000'], Response.json({ changed: true, limits: [{ credits: 20000, period: 'month' }] }))
    expect(calls[0].body.credits).toBe(20000)
    expect(out).toContain('mentve: havi 20')
  })

  it('says whether the limit stops only when asked to', async () => {
    expect((await run(['limit', 'set', 'blue', '5', '--stop'], saved())).calls[0].body.stop).toBe(true)
    expect((await run(['limit', 'off', 'blue'], saved())).calls[0].body).toEqual({ part: 'blue', userId: null, period: 'month', credits: 0, stop: true })
    expect(await run(['limit', 'set', 'blue', '5', '--stop', '--watch'])).toMatchObject({ calls: [], exit: 2 })
  })

  it('uses the setting forms and sends zero for off', async () => {
    expect((await run(['limit', 'off', 'agents'], saved())).calls[0].body).toEqual({ setting: 'agentDailyCap', credits: 0 })
    expect((await run(['limit', 'remove', 'agents'], Response.json(overview), tool(pending))).calls[1].body.params.arguments.body)
      .toEqual({ setting: 'agentDailyCap', action: 'remove' })
  })

  it('does not claim approval is pending without confirmation', async () => {
    expect(await run(['limit', 'remove', 'agents'], Response.json(overview), tool({}))).toMatchObject({ exit: 1, out: '' })
  })

  it('explains unavailable REST and MCP routes', async () => {
    const missing = { status: 404, error: 'Route not found' }
    for (const result of [
      await run(['limits'], Response.json(missing, { status: 404 })),
      await run(['limit', 'remove', 'agents'], Response.json(overview), tool(missing, true)),
    ]) {
      expect(result.exit).toBe(1)
      expect(result.err).toContain('A szerver még nem ismeri')
    }
  })
})
