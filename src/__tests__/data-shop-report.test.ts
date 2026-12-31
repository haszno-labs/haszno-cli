/** `haszno data shop-report`: nothing is charged without --yes, and a lost answer is not asked for again. */
import { Command } from 'commander'
import { afterEach, expect, it, vi } from 'vitest'
import { registerDataCommands } from '../commands/data.js'

type Reply = object | string | Error
async function run(args: string[], reply: Reply) {
  const calls: { name: string; arguments: Record<string, unknown> }[] = []
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
    calls.push(JSON.parse(String(init!.body)).params)
    if (reply instanceof Error) throw reply
    return Response.json({ result: { isError: typeof reply === 'string', content: [{ type: 'text', text: typeof reply === 'string' ? reply : JSON.stringify(reply) }] } })
  })
  let out = '', err = '', exit = 0
  vi.spyOn(process.stdout, 'write').mockImplementation((s) => { out += String(s); return true })
  vi.spyOn(process.stderr, 'write').mockImplementation((s) => { err += String(s); return true })
  vi.spyOn(process, 'exit').mockImplementation((code) => { exit = Number(code); throw new Error('exit') })
  const program = new Command().option('--json').exitOverride()
  registerDataCommands(program, { apiKey: 'haszno_test_fixture', baseUrl: 'https://fixture.example', fetch, retryDelayMs: 0, readConfig: () => ({}) })
  await program.parseAsync(['node', 'haszno', 'data', 'shop-report', ...args]).catch((e: Error) => { if (e.message !== 'exit') throw e })
  return { calls, out, err, exit }
}
afterEach(() => { vi.restoreAllMocks(); process.exitCode = 0 })

it('without --yes asks only for the price and says how to run it', async () => {
  const { calls, out } = await run(['pelda.hu', '--sections', 'prices,rivals,prices'],
    { domain: 'pelda.hu', estimate: true, sections: { prices: { credits: 5 }, rivals: { credits: 5 } }, credits_at_most: 10, balance: 40 })
  expect(calls).toEqual([{ name: 'haszno_market_shop_report', arguments: { domain: 'pelda.hu', sections: ['prices', 'rivals'], estimate: true } }])
  expect(out).toContain('Legfeljebb 10 kredit (egyenleg: 40)')
  expect(out).toContain('haszno data shop-report pelda.hu --sections prices,rivals --yes')
})

it('with --yes prints the sections, what is missing and why it stopped', async () => {
  const { calls, out } = await run(['pelda.hu', '--yes'], {
    domain: 'pelda.hu', sections: { prices: { source: 'Haszno', data: { index: 104, name: 'a\u001b[31m' } }, ratings: { data: null, code: 'domain_not_found' } },
    credits: { charged: 5, balance: 0 }, missing: ['ratings', 'traffic'], stopped: { code: 'insufficient_credits', error: 'Elfogyott a kredit', not_asked: ['traffic'] },
  })
  expect(calls[0]!.arguments).toEqual({ domain: 'pelda.hu' })
  for (const text of ['== Árak a piachoz képest ==', 'index: 104', 'Erről nincs adatunk: Értékelések\n', 'Félbemaradt: Elfogyott a kredit', 'Nem kértük le: Forgalom (becslés)', 'Levont kredit: 5 (egyenleg: 0)']) expect(out).toContain(text)
  expect(out).not.toContain('\u001b')
})

it('asks once with --yes when the answer is lost, and says it is uncertain', async () => {
  const { calls, err, exit } = await run(['pelda.hu', '--yes'], new Error('reset'))
  expect([calls.length, exit]).toEqual([1, 1])
  expect(err).toContain('bizonytalan')
})

it('refuses an unknown section before the request, and says when the server has no such tool', async () => {
  expect(await run(['pelda.hu', '--sections', 'costs'], {})).toMatchObject({ calls: [], exit: 2 })
  const old = await run(['pelda.hu'], 'MCP error -32602: Tool haszno_market_shop_report not found')
  expect(old.exit).toBe(1)
  expect(old.err).toContain('Ezt a szerver ennek a kulcsnak nem kínálja')
})
