import { Command } from 'commander'
import { describe, expect, it, vi } from 'vitest'
import { registerWatchersCommands } from '../commands/watchers.js'

/** `answers`: by tool name, a value or a function of the arguments. An Error is a tool error. A tool without one is unknown to the server. */
async function run(args: string[], answers: Record<string, unknown> = {}) {
  const calls: { tool: string; args: Record<string, unknown> }[] = []
  const fetch = vi.fn<typeof globalThis.fetch>(async (_input, init) => {
    const { name, arguments: given } = JSON.parse(String(init!.body)).params
    calls.push({ tool: name, args: given })
    const found = name in answers ? answers[name] : new Error(`MCP error -32602: Tool ${name} not found`)
    const value: unknown = typeof found === 'function' ? found(given) : found
    if (value instanceof TypeError) throw value
    return Response.json({ result: value instanceof Error ? { isError: true, content: [{ type: 'text', text: value.message }] }
      : { content: [{ type: 'text', text: JSON.stringify(value) }] } })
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
    registerWatchersCommands(program, { baseUrl: 'https://haszno.example', apiKey: 'haszno_test_fixture', fetch, retryDelayMs: 0, readConfig: () => ({}) })
    program.commands[0]!.exitOverride()
    await program.parseAsync(args, { from: 'user' }).catch((error: Error) => { if (exit === undefined) throw error })
  } finally {
    for (const spy of spies) spy.mockRestore()
  }
  return { out: out.replace(/\u00a0/g, ' '), err, exit, calls }
}

const costs = { paymentFeePct: 1.5, shippingCostNetPerUnit: 490 }
const dear = { id: 12, kind: 'dragulas', foundAt: '2026-12-26T03:00:00Z', name: 'Kulacs\u001b[2J', sku: 'K1', oldCostNet: 2400, newCostNet: 2900, priceGross: 4990, neededGross: 5690 }
const list = {
  watchers: [{ kind: 'dragulas', name: 'Beszerzési ár', on: true, open: 1, mayAct: true }, { kind: 'google', name: 'Google-javító', on: false, open: 0, mayAct: true, failed: true }],
  findings: [dear], total: 3, costs, maySwitch: true, checkedAt: '2026-12-26T03:00:00Z', running: false, page: 'https://haszno.com/app/figyelok',
}
const LIST = 'haszno_watchers_list'
const SET = 'haszno_watchers_set'
const ACT = 'haszno_watchers_request_action'

describe('haszno watchers', () => {
  it.each([[['watchers']], [['figyelok']], [['watchers', 'list']]])('%j shows the switches, the costs and the findings', async (args) => {
    const { out, calls, exit } = await run(args, { [LIST]: list })
    expect(exit).toBeUndefined()
    expect(calls).toEqual([{ tool: LIST, args: { limit: 20 } }])
    expect(out).toMatch(/google\s+\| Google-javító\s+\| ki, legutóbb nem tudott ránézni/)
    expect(out).toMatch(/12 \| Kulacs \(K1\) \| beszerzés 2400 → 2900 Ft; mostani ár 4990 Ft, új ár: 5690 Ft/)
    expect(out).toContain('fizetési díj 1,5%, szállítás 490 Ft')
    expect(out).toContain('még 2 találat: --limit 3')
    expect(out).toContain('haszno watchers act dragulas 12=5690')
    expect(out).not.toContain('\u001b')
  })

  it('describes every kind, and a kind it does not know without breaking', async () => {
    const findings = [
      { kind: 'csomag', carrier: 'GLS', tracking: '1', since: '2026-12-20T00:00:00Z', hold: 'pickup' }, { kind: 'utanrendeles', stock: 4, quantity: 26, supplierName: 'Kert Kft.' },
      { kind: 'hirdetes', reason: 'product_loss', spendHuf: 8400, lossHuf: 5200 }, { kind: 'haszon', priceGross: 5990, lossNet: 248 },
      { kind: 'google', clicksBefore: 84, clicksNow: 37, placeBefore: 4.2 }, { kind: 'szezon', day: '2026-12-24', products: [{}, {}] },
      { kind: 'kulcsszo', keywords: [{ keyword: 'kerti ásó', low: 100, high: 1000, missing: 'title' }] },
      { kind: 'visszakuldes', orders: 24, returns: 5 }, { kind: 'kifogyott_masnal', soldOut: 4, shops: 5, stock: 40 }, { kind: 'elfekvo', stock: 32, tiedNet: 67200 }, { kind: 'uj_fajta' },
      { kind: 'kozel', place: 16.4, views: 380, clicks: 3 }, { kind: 'kategoria', keyword: 'porszívó', missing: ['intro', 'title'], products: 14 }, { kind: 'kategoria', keyword: 'pad', missing: ['meta'], products: 2 },
      { kind: 'hianyzo', low: 1000, high: 10000, products: [{ name: 'CleanBot S7', profitNet: 10984 }] }, { kind: 'hianyzo', products: [] },
      { kind: 'bolti_kereses', webshopName: 'Pékség', misses: 9, days: 14, product: { title: 'Töltőkábel' } }, { kind: 'bolti_kereses', misses: 4, days: 14 },
      { kind: 'eredmeny', verdict: 'ours', clicksBefore: 24, clicksAfter: 67, restore: false }, { kind: 'eredmeny', verdict: 'worse', clicksBefore: 41, clicksAfter: 22, restore: true },
      { kind: 'eredmeny', verdict: 'worse', clicksBefore: 1, clicksAfter: 0, shopChanged: true }, { kind: 'kepleiras', pictures: [{}, {}] },
    ].map((f, i) => ({ id: i + 1, foundAt: '', name: 'Példa', ...f }))
    const { out } = await run(['watchers', '--limit', '100'], { [LIST]: { ...list, findings, total: 10 } })
    for (const part of ['GLS 1: 2026-12-20 óta nem mozdul, átvételre vár', 'javasolt rendelés 26 db (Kert Kft.)', 'csak a hirdetési fiókban állítható le', 'árral nem hozható rendbe', '84 → 37, hely 4,2 → nem látszik',
      '„kerti ásó”: így keresik','2 hozzá illő termék', '24 rendelésből 5', '5 boltból 4 helyen', '32 db, 67 200 Ft', 'uj_fajta', 'haszno watchers act utanrendeles 2=26',
      'átlagos helye a Google-ben 16,4, 28 nap alatt 380 megjelenés és 3 kattintás (új szöveg hozzá: https://haszno.com/app/figyelok)', '„porszívó”: ezt keresik, de az oldalán nincs rendes bevezető, 14 termék',
      'nincs a Google rövid leírásában', 'havi kb. 1000–10 000 keresés, a boltodban nincs ilyen; a katalógusban: CleanBot S7, a te árszabályoddal kb. 10 984 Ft haszon', 'több bolt is így hívja',
      '14 nap alatt 9 keresés találat nélkül (Pékség); talán ezt keresték: Töltőkábel', 'nem látunk hozzá illő terméket', 'valószínűleg a módosítás miatt: 24 → 67 Google-kattintás\n',
      'a módosítás óta romlott: 41 → 22 Google-kattintás (a régi szöveg itt visszatehető: https://haszno.com/app/figyelok)', 'nem egyértelmű, mert közben az egész boltot módosítottad: 1 → 0 Google-kattintás\n',
      '2 képéhez nincs leírás']) expect(out).toContain(part)
    expect(out).not.toMatch(/undefined|NaN/)
  })

  it('filters by kind, passes the answer through with --json, and refuses bad input before any call', async () => {
    const { out, calls } = await run(['watchers', '--kind', 'kifogyott-masnal', '--limit', '5', '--json'], { [LIST]: list })
    expect(calls[0]!.args).toEqual({ limit: 5, kind: 'kifogyott_masnal' })
    expect(JSON.parse(out)).toEqual(list)
    for (const bad of [['--kind', 'x'], ['--limit', '0'], ['--limit', '101'], ['list', 'google']]) {
      expect(await run(['watchers', ...bad], { [LIST]: list })).toMatchObject({ exit: 2, calls: [] })
    }
    await expect(run(['watchers', 'dismis'])).rejects.toMatchObject({ code: 'commander.unknownCommand', message: expect.stringContaining("'dismis'") })
  })

  it('previews a switch without confirm, and saves with --yes', async () => {
    const change = { dryRun: true, before: { on: ['dragulas'], off: ['google'], costs }, after: { on: ['dragulas', 'google'], off: [], costs } }
    const preview = await run(['watchers', 'on', 'google', 'dragulas', 'google'], { [SET]: change })
    expect(preview.calls).toEqual([{ tool: SET, args: { on: ['google', 'dragulas'] } }])
    for (const part of ['nem változott semmi', 'google: ki → be', 'dragulas: már most is be van kapcsolva', '--yes']) expect(preview.out).toContain(part)
    const saved = await run(['watchers', 'off', 'google', '--yes'], { [SET]: { saved: true, on: ['dragulas'], off: ['google'], costs } })
    expect(saved.calls).toEqual([{ tool: SET, args: { off: ['google'], confirm: true } }])
    expect(saved.out).toContain('Kikapcsolva: google')
    expect((await run(['watchers', 'on', 'nincs', '--yes'])).exit).toBe(2)
    expect(JSON.parse((await run(['watchers', 'on', 'google', '--json'], { [SET]: change })).out)).toEqual(change)
  })

  it('says that nothing had to be saved', async () => {
    const same = { [SET]: { unchanged: true, message: 'x', on: ['google'], off: ['szezon'], costs } }
    for (const yes of [[], ['--yes']]) {
      expect((await run(['watchers', 'on', 'google', ...yes], same)).out).toMatch(/^Már [\s\S]*Kikapcsolva: szezon/)
      expect((await run(['watchers', 'costs', '--payment-fee', '1.5', '--shipping', '490', ...yes], same)).out).toMatch(/^Már .*fizetési díj 1,5%/)
    }
  })

  it('never reports a save the server did not confirm', async () => {
    expect(await run(['watchers', 'off', 'google', '--yes'], { [SET]: { dryRun: true } })).toMatchObject({ exit: 1, out: '' })
  })

  it('keeps the cost that was not given', async () => {
    const answers = { [LIST]: list, [SET]: { saved: true, costs: { ...costs, paymentFeePct: 2.1 } } }
    expect((await run(['watchers', 'costs', '--payment-fee', '2,1', '--yes'], answers)).calls.at(-1)!.args).toEqual({ costs: { paymentFeePct: 2.1, shippingCostNetPerUnit: 490 }, confirm: true })
    const free = { paymentFeePct: 1.5, shippingCostNetPerUnit: 0 }
    const preview = await run(['watchers', 'costs', '--shipping', '0'], { ...answers, [SET]: { dryRun: true, before: { costs }, after: { costs: free } } })
    expect(preview.calls.at(-1)!.args).toEqual({ costs: free })
    expect(preview.out).toMatch(/nem változott semmi[\s\S]*szállítás 490 Ft[\s\S]*szállítás 0 Ft/)
    expect((await run(['watchers', 'costs', '--payment-fee', '1', '--shipping', '500', '--yes'], answers)).calls).toHaveLength(1)
    expect((await run(['watchers', 'costs'], answers)).out).toContain('Most: fizetési díj 1,5%')
    expect(await run(['watchers', 'costs', '--shipping', '500', '--yes'], { ...answers, [LIST]: { ...list, costs: null } })).toMatchObject({ exit: 1, err: expect.stringContaining('Add meg mindkettőt') })
    for (const bad of [['--payment-fee', '21'], ['--payment-fee', 'x'], ['--shipping', '1.000'], ['--shipping', '50001'], ['--yes']]) {
      expect(await run(['watchers', 'costs', ...bad], answers)).toMatchObject({ exit: 2, calls: [] })
    }
  })

  it('looks now, and says where the last findings are when it is too soon', async () => {
    expect((await run(['watchers', 'run'], { haszno_watchers_run: { ran: true, total: 4 } })).out).toContain('Az átnézés elkészült, 4 nyitott találat')
    // A watcher that could not look is not „nothing found”, and neither is a list that could not be read.
    const watchers = [{ kind: 'hirdetes', name: 'Hirdetésfigyelő', on: true, open: 0, failed: true }, { kind: 'google', name: 'Google-javító', on: true, open: 0 }]
    const partly = (await run(['watchers', 'run'], { haszno_watchers_run: { ran: true, total: 0, watchers } })).out
    expect(partly).toContain('Nem tudott ránézni: Hirdetésfigyelő.')
    expect(partly).not.toContain('nincs nyitott találat')
    const unread = (await run(['watchers', 'run'], { haszno_watchers_run: { ran: true, notChecked: 'The findings could not be read' } })).out
    expect(unread).toContain('a találatokat most nem sikerült lekérni')
    expect((await run(['watchers', 'run'], { haszno_watchers_run: { ran: true, total: 0, watchers: [] } })).out).toContain('nincs nyitott találat')
    const { exit, err } = await run(['watchers', 'run'], { haszno_watchers_run: new Error('{"status":429,"error":"Hiba (429): Pár perce néztük át a boltodat. Próbáld újra 10 perc múlva.","code":"watch_too_soon"}') })
    expect([exit, err]).toEqual([1, expect.stringContaining('haszno watchers\n')])
    expect(err).toMatch(/^Hiba: Pár perce/)
    expect(err).not.toContain('várj egy percet')
  })

  it('dismisses only with --yes', async () => {
    const preview = await run(['watchers', 'dismiss', '12', '99'], { haszno_watchers_dismiss: { dryRun: true, items: 1, findings: [{ id: 12, kind: 'dragulas', name: 'Kulacs' }], notOpen: [99] } })
    expect(preview.calls[0]).toEqual({ tool: 'haszno_watchers_dismiss', args: { ids: [12, 99] } })
    expect(preview.out).toMatch(/nem változott semmi[\s\S]*Kulacs[\s\S]*: 99/)
    const done = await run(['watchers', 'dismiss', '12', '99', '--yes'], { haszno_watchers_dismiss: { dismissed: 1, notOpen: [99] } })
    expect(done.calls[0]!.args).toEqual({ ids: [12, 99], confirm: true })
    expect(done.out).toMatch(/1 találat elrejtve[\s\S]*Nincs ilyen nyitott találat: 99/)
    expect((await run(['watchers', 'dismiss', '12', '99', '--yes'], { haszno_watchers_dismiss: { dismissed: 0 } })).exit).toBeUndefined()
    for (const bad of [['x'], ['0'], ['1', '1'], Array.from({ length: 101 }, (_, i) => String(i + 1))]) expect((await run(['watchers', 'dismiss', ...bad])).exit).toBe(2)
  })

  it('only asks the owner, and says that nothing has changed yet', async () => {
    const change = { dryRun: true, kind: 'dragulas', changes: [{ id: 12, name: 'Kulacs', priceGross: 4990, newPriceGross: 5690 }] }
    const preview = await run(['watchers', 'act', 'dragulas', '12'], { [ACT]: change })
    expect(preview.calls).toEqual([{ tool: ACT, args: { kind: 'dragulas', items: [{ id: 12 }] } }])
    expect(preview.out).toMatch(/nem változott semmi[\s\S]*12 {2}Kulacs: 4990 Ft → 5690 Ft[\s\S]*haszno watchers act dragulas 12=5690 --yes/)
    const proposed = await run(['watchers', 'act', 'utanrendeles', '2'], { [ACT]: { dryRun: true, changes: [{ id: 2, name: 'Ásó', stock: 4, quantity: 26 }] } })
    expect(proposed.out).toMatch(/Ásó: 26 db[\s\S]*act utanrendeles 2=26 --yes/)
    const more = await run(['watchers', 'act', 'utanrendeles', '2=30'], { [ACT]: { dryRun: true, changes: [{ id: 2, name: 'Ásó', stock: 4, quantity: 30 }] } })
    expect(more.out).toMatch(/Ásó: 30 db[\s\S]*act utanrendeles 2=30 --yes/)
    const pending = { pending: true, approvalUrl: 'https://haszno.com/app/jovahagyas?id=7', expiresAt: '2026-12-27T10:00:00Z', next: { tool: 'haszno_api_call_status', actionId: 7 } }
    const asked = await run(['watchers', 'act', 'elfekvo', '21', '22', '--percent', '20', '--yes'], { [ACT]: pending })
    expect(asked.calls).toEqual([{ tool: ACT, args: { kind: 'elfekvo', items: [{ id: 21 }, { id: 22 }], percent: 20, confirm: true } }])
    expect(asked.exit).toBeUndefined()
    expect(asked.out).toMatch(/^Még nem változott semmi[\s\S]*https:\/\/haszno\.com\/app\/jovahagyas\?id=7/)
    expect(JSON.parse((await run(['watchers', 'act', 'hirdetes', '3', '--yes', '--json'], { [ACT]: pending })).out)).toEqual(pending)
  })

  it('knows the kinds that only tell, and says that nothing can be asked for them here', async () => {
    for (const kind of ['kozel', 'kategoria', 'hianyzo', 'bolti-kereses', 'eredmeny', 'kepleiras']) {
      expect((await run(['watchers', '--kind', kind], { [LIST]: list })).calls[0]!.args).toMatchObject({ kind: kind.replace('-', '_') })
      expect(await run(['watchers', 'act', kind, '1', '--yes'])).toMatchObject({ exit: 2, calls: [], err: expect.stringContaining('csak szól') })
    }
  })

  it.each([
    ['google', '12'], ['csomag', '12'], ['dragulas', '12'], ['haszon', '12=5.690'], ['utanrendeles', '12=0'], ['hirdetes', '12=1'], ['elfekvo', '12'], ['elfekvo', '12', '--percent', '25'],
    ['utanrendeles', '12', '--percent', '10'], ['utanrendeles', '12', '12=3'],
  ])('refuses act %s %s %s %s without a call', async (...args) => {
    expect(await run(['watchers', 'act', ...args.filter(Boolean), '--yes'])).toMatchObject({ exit: 2, calls: [] })
  })

  it('marks the example findings of the demo mode, and proposes nothing that the key may not ask for', async () => {
    expect((await run(['watchers'], { [LIST]: { ...list, example: true } })).out).toMatch(/^PÉLDAADATOK/)
    const { out } = await run(['watchers'], { [LIST]: { ...list, watchers: [{ ...list.watchers[0], mayAct: false }], maySwitch: false } })
    expect(out).not.toContain('watchers act')
    expect(out).toContain('nem lehet ki- és bekapcsolni')
  })

  it('explains a server that does not know the tools yet, and a read-only key', async () => {
    const old = await run(['watchers', '--json'])
    expect([old.exit, JSON.parse(old.err)]).toEqual([1, expect.objectContaining({ code: 'not_available', error: expect.stringContaining('nem kínálja') })])
    const readOnly = await run(['watchers', 'run'], { haszno_watchers_run: new Error('{"status":403,"error":"A write-scope token is required."}') })
    expect(readOnly.err).toContain('írási (write) jogú kulcs')
  })

  it('calls a lost request uncertain and sends it once, but repeats the list', async () => {
    const lost = () => { throw new TypeError('fetch failed') }
    const write = await run(['watchers', 'act', 'hirdetes', '3', '--yes'], { [ACT]: lost })
    expect([write.exit, write.calls.length, write.err]).toEqual([1, 1, expect.stringContaining('bizonytalan')])
    const read = await run(['watchers'], { [LIST]: lost })
    expect([read.exit, read.calls.length]).toEqual([1, 3])
    expect((await run(['watchers', 'on', 'google', '--json'], { [SET]: lost })).err).not.toContain('bizonytalan')
  })
})
