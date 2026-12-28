/** haszno pack: the packing day over the hosted tools. */
import { describe, expect, it } from 'vitest'
import { registerPackCommands } from '../commands/pack.js'
import { type Answers, runCommand, ToolError } from './run-command.js'

const run = (args: string[], answers: Answers = {}) => runCommand(registerPackCommands, ['pack', ...args], answers)

const waiting = (orderId: number, over = {}) => ({ orderId, externalId: `WEB-${orderId}`, createdAt: '2026-12-28T08:00:00Z', pieces: 2, skus: ['A\u001b[2J1'], takenBy: null, ...over })
const packing = {
  total: 3, pieces: 6, waiting: [waiting(11), waiting(12, { takenBy: 'Kati' }), waiting(13, { takenBy: '' })],
  packed: [{ orderId: 9, externalId: 'WEB-9', packedAt: '2026-12-28T09:00:00Z', packedBy: 'Kati' }],
}
const label = (orderId: number, over = {}) => ({ orderId, externalId: `WEB-${orderId}`, carrier: 'mpl', today: true, ...over })
const labels = {
  totals: { toPrint: 3, printedToday: 1, withoutLabel: 1 }, labelsInOnePrint: 2,
  toPrint: [label(11), label(12, { practice: true }), label(13, { today: false })],
  printedToday: [label(9, { printedAt: '2026-12-28T09:00:00Z', printedBy: 'Kati' })], withoutLabel: [{ orderId: 20, externalId: 'WEB-20' }],
}
const carriers = (closing: unknown, account: unknown = {}) => ({ carriers: [{ id: 'gls', name: 'GLS', account: {}, closing: null }, { id: 'mpl', name: 'MPL', account, closing }], sender: {} })
const LIST = 'haszno_packing_list'
const TODAY = 'haszno_labels_today'
const CARRIERS = 'api GET /api/fulfilment/carriers'

describe('haszno pack', () => {
  it('lists what waits, who has it open, and what was packed', async () => {
    const { out, exit, calls } = await run([], { [LIST]: packing })
    expect(exit).toBe(0)
    expect(calls).toEqual([{ route: LIST, body: { limit: 500 } }])
    expect(out).toMatch(/11 \| WEB-11 +\|.*\| 2 +\| A1/)
    expect(out).toMatch(/12 \|.*Kati/)
    expect(out).toMatch(/13 \|.*egy kollégánál/)
    expect(out).toContain('9  WEB-9')
  })

  it('refuses a mistyped subcommand, and says when the server does not have the tool', async () => {
    await expect(run(['lits'], { [LIST]: packing })).rejects.toThrow(/unknown command/)
    const { exit, err } = await run([])
    expect(exit).toBe(1)
    expect(err).toContain('nem kínálja')
  })
})

describe('haszno pack labels', () => {
  it('lists the labels and the orders without one', async () => {
    const { out, calls } = await run(['labels'], { [TODAY]: labels })
    expect(calls).toHaveLength(1)
    expect(out).toContain('Nyomtatásra vár: 3 címke')
    expect(out).toMatch(/12 {2}WEB-12 {2}mpl {2}\(próbacímke/)
    expect(out).toMatch(/20 {2}WEB-20/)
  })

  it('previews one file and prints nothing without --yes', async () => {
    const { out, calls } = await run(['labels', '--print'], { [TODAY]: labels })
    expect(calls.map((c) => c.route)).toEqual([TODAY])
    expect(out).toContain('ELŐNÉZET')
    expect(out).toContain('Utána még 1 marad')
    expect((await run(['labels', '--yes'])).exit).toBe(2)
  })

  it('prints one file, gives its address and names what was left out', async () => {
    const file = 'https://haszno.com/api/fulfilment/labels/download?orders=11'
    const answers = { [TODAY]: labels, haszno_labels_print: { file, printed: [11], failed: [{ orderId: 12, externalId: 'WEB-12', reason: 'reconnect' }] } }
    const { out, exit, calls } = await run(['labels', '--print', '--yes'], answers)
    expect(calls[1]).toEqual({ route: 'haszno_labels_print', body: { orderIds: [11, 12], confirm: true } })
    expect(out).toContain(file)
    expect(out).toContain('12  WEB-12: kösd be újra a futárfiókodat')
    expect(out).toContain('Még 1 címke vár')
    expect(exit).toBe(1)
  })

  it('gives the reasons when nothing could be printed', async () => {
    const refused = new ToolError(JSON.stringify({ error: 'Nothing was printed or marked.', failed: [{ orderId: 11, externalId: null, reason: 'withdrawn' }] }))
    const { out, exit } = await run(['labels', '--print', '--yes'], { [TODAY]: labels, haszno_labels_print: refused })
    expect(exit).toBe(1)
    expect(out).toContain('Egy címke sem került a fájlba')
    expect(out).toContain('a vevő elállt')
  })

  it('calls a lost answer unknown and does not send the print again', async () => {
    const { err, exit, calls } = await run(['labels', '--print', '--yes'], { [TODAY]: labels, haszno_labels_print: () => { throw new TypeError('fetch failed') } })
    expect(calls.filter((c) => c.route === 'haszno_labels_print')).toHaveLength(1)
    expect(exit).toBe(1)
    expect(err).toContain('bizonytalan')
  })
})

describe('haszno pack done and undo', () => {
  it('previews from the list, with the reason of what stays', async () => {
    const { json, calls } = await run(['done', '11', '12', '9', '77', '--json'], { [LIST]: packing })
    expect(calls.map((c) => c.route)).toEqual([LIST])
    expect(json()).toEqual({
      dryRun: true, packed: true, orders: [{ orderId: 11, externalId: 'WEB-11' }],
      skipped: [
        { orderId: 12, externalId: 'WEB-12', reason: 'most nyitva van: Kati' }, { orderId: 9, externalId: 'WEB-9', reason: 'már be van csomagolva' },
        { orderId: 77, externalId: null, reason: 'nincs a csomagolandók között' },
      ],
    })
    expect((await run(['undo', '9', '11'], { [LIST]: packing })).out).toMatch(/Visszakerül[^]*9 {2}WEB-9[^]*Kimarad:[^]*11 {2}WEB-11: nincs becsomagolva/)
  })

  it('marks with --yes and says what did not change', async () => {
    const { out, exit, calls } = await run(['done', '11', '12', '--yes'], { haszno_packing_mark: { packed: true, orderIds: [11], notChanged: [12], note: 'why' } })
    expect(calls).toEqual([{ route: 'haszno_packing_mark', body: { orderIds: [11, 12], packed: true, confirm: true } }])
    expect(out).toContain('Becsomagolva: 11')
    expect(out).toContain('Nem változott: 12')
    expect(exit).toBe(1)
    expect((await run(['undo', '9', '--yes'], { haszno_packing_mark: { packed: false, orderIds: [9] } })).exit).toBe(0)
    const none = await run(['done', '12', '--yes'], { haszno_packing_mark: new ToolError('Nothing changed. notChanged: …') })
    expect([none.exit, none.out.includes('Nem változott semmi')]).toEqual([1, true])
  })

  it('takes only ids, and shows an uncertain server error without the English advice', async () => {
    expect((await run(['done', 'WEB-11'])).exit).toBe(2)
    const { err, calls } = await run(['done', '11', '--yes'], { haszno_packing_mark: new ToolError('Hiba (500): Váratlan hiba\nThe outcome is unknown: it may have been done.') })
    expect(calls).toHaveLength(1)
    expect(err).toContain('Váratlan hiba. A művelet eredménye bizonytalan')
    expect(err).not.toMatch(/outcome|Próbáld újra/)
  })
})

describe('haszno pack close', () => {
  const closing = { open: 4, last: { id: 1, at: '2026-12-27T15:00:00Z', count: 7, hasDocument: true } }

  it('previews the closing as final', async () => {
    const { out, calls } = await run(['close', 'MPL'], { [CARRIERS]: carriers(closing) })
    expect(calls.map((c) => c.route)).toEqual([CARRIERS])
    expect(out).toContain('MPL: 4 csomag vár zárásra')
    expect(out).toContain('NEM VONHATÓ VISSZA')
  })

  it('names a carrier without a closing, without an account, or not known', async () => {
    expect((await run(['close', 'gls'], { [CARRIERS]: carriers(closing) })).err).toContain('nem kér napi zárást')
    expect((await run(['close', 'mpl'], { [CARRIERS]: carriers(null, null) })).err).toContain('nincs bekötve')
    expect((await run(['close', 'dpd'], { [CARRIERS]: carriers(closing) })).err).toContain('gls, mpl')
  })

  it('closes once with --yes and gives the posting list', async () => {
    const postingList = 'https://haszno.com/api/fulfilment/carriers/mpl/closings/2/document'
    const { out, exit, calls } = await run(['close', 'mpl', '--yes'], { haszno_carrier_close_day: { closed: 3, open: 1, message: 'Egy csomag hibás.', postingList, next: 'Give …' } })
    expect(calls).toEqual([{ route: 'haszno_carrier_close_day', body: { carrier: 'mpl', confirm: true } }])
    expect(out).toContain('Lezárva: 3 csomag. Nyitva maradt: 1.')
    expect(out).toContain(postingList)
    expect(out).not.toContain('Give')
    expect(exit).toBe(1)
  })
})
