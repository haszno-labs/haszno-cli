/**
 * CLI commands — the packing day of a shop that sends from its own stock.
 *
 *   haszno pack [list]                      what waits for packing, and what was packed today (tool haszno_packing_list)
 *   haszno pack labels [--print]            labels to print; --print makes one PDF of them (haszno_labels_today, haszno_labels_print)
 *   haszno pack done|undo <order...>        packed, or not packed after all (haszno_packing_mark)
 *   haszno pack close <carrier>             the end of the day with a carrier (haszno_carrier_close_day)
 *
 * The routes behind them (/api/orders/packing, /api/fulfilment/…) open only to a browser session when called directly. The
 * PDF does not open to a key at all, so its address is printed for the signed-in browser.
 * Every write is a preview without --yes and is sent once: after a lost answer nobody knows whether it was done.
 *
 * Exit codes: 0 done or preview; 1 error, or something was left out; 2 bad input.
 */
import type { Command } from 'commander'
import { failCli } from '../client/cli-error.js'
import { CodedError, HasznoApiError, uncertainWrite } from '../client/error.js'
import type { HttpOptions } from '../client/http.js'
import { callMcpBlocks, McpToolError } from '../client/mcp.js'
import { apiCall, apiError, mcpJson } from '../client/mcp-json.js'
import { parseWhole } from '../client/numbers.js'
import { answer, clean, cut, refuseExtraWords, table, wantsJson } from '../client/text.js'
import { localTimeOf } from '../client/time.js'

interface OrderRef { orderId: number; externalId: string }
interface Waiting extends OrderRef { createdAt: string; pieces: number; skus: string[]; takenBy: string | null }
interface Packing { total: number; pieces: number; waiting: Waiting[]; packed: (OrderRef & { packedAt: string; packedBy: string | null })[] }
interface Label extends OrderRef { carrier: string; today: boolean; practice?: true }
interface Labels {
  totals: { toPrint: number; printedToday: number; withoutLabel: number }; labelsInOnePrint: number
  toPrint: Label[]; printedToday: (Label & { printedAt: string | null; printedBy: string | null })[]; withoutLabel: OrderRef[]
}
interface Printed { file?: string; printed?: number[]; failed?: { orderId: number; externalId: string | null; reason: string }[]; left?: number[]; error?: string }
interface Closing { open: number; last: { at: string; count: number } | null }
interface Closed { closed: number; open: number; message?: string; postingList: string | null }

const PAGE = 'https://haszno.com/app/rendelesek/csomagolas'
const ORDERS = 'https://haszno.com/app/rendelesek'
const NOTHING = 'ELŐNÉZET, nem változott semmi.'
const AGAIN = 'futtasd újra ugyanezt, és tedd hozzá: --yes'
/** Most rows the server gives, and most orders it takes at once. */
const MAX = 500
/** The carriers are asked for every label, one after the other. */
const SLOW_MS = 120_000

const WHY: Record<string, string> = {
  not_found: 'ez a rendelés nem található', withdrawn: 'a vevő elállt a rendeléstől, vagy vissza akarja küldeni', no_label: 'még nincs címkéje', printed: 'közben már kinyomtattátok',
  no_file: 'nincs letölthető címkéje', reconnect: 'kösd be újra a futárfiókodat', download: 'a futárcég most nem adta oda a címkét, próbáld újra később',
  too_big: 'túl nagy fájl, nyomtasd ki külön a rendelésnél', not_pdf: 'a futárcég nem PDF-et adott, nyisd meg a rendelésnél', locked_pdf: 'a futárcég PDF-je zárolt, nyomtasd ki külön a rendelésnél',
}

const named = (o: { orderId: number; externalId: string | null }) => `${o.orderId}  ${clean(o.externalId) || '–'}`
const more = (total: number, shown: number) => (total > shown ? [`… és még ${total - shown}. Mind: ${PAGE}`] : [])

function listLines({ total, pieces, waiting, packed }: Packing): string[] {
  return [
    ...(total ? [
      `Csomagolásra vár: ${total} rendelés, ${pieces} darab. A legrégebbi van elöl.`, '',
      ...table(['ID', 'Rendelés', 'Érkezett', 'Darab', 'Cikkszámok', 'Kinél van nyitva'], waiting.map((o) => [
        String(o.orderId), clean(o.externalId), localTimeOf(o.createdAt), String(o.pieces), cut(o.skus.map(clean).join(', ') || '–', 50),
        o.takenBy === null ? '' : clean(o.takenBy) || 'egy kollégánál',
      ])), ...more(total, waiting.length),
    ] : ['Nincs csomagolásra váró rendelés.']),
    ...(packed.length ? ['', 'Az utolsó becsomagoltak (24 óra):', ...packed.map((o) => `  ${named(o)}  ${localTimeOf(o.packedAt)}${clean(o.packedBy) ? `  ${clean(o.packedBy)}` : ''}`)] : []),
    ...(total ? ['', 'Ha kész egy csomag: haszno pack done <ID>'] : []),
  ]
}

const labelRows = (labels: Label[]) => labels.map((l) => `  ${named(l)}  ${clean(l.carrier)}${l.practice ? '  (próbacímke, nem adható fel)' : ''}${l.today ? '' : '  (korábbi)'}`)
const withoutLines = ({ withoutLabel, totals }: Labels) => (withoutLabel.length
  ? ['', `Még nincs címkéjük (${totals.withoutLabel}), a rendelésnél készítheted el: ${ORDERS}`, ...withoutLabel.map((o) => `  ${named(o)}`)] : [])

const labelLines = (got: Labels): string[] => [
  ...(got.toPrint.length ? [`Nyomtatásra vár: ${got.totals.toPrint} címke`, ...labelRows(got.toPrint)] : ['Nincs nyomtatásra váró címke.']),
  ...(got.printedToday.length ? ['', `Ma már kinyomtatva: ${got.totals.printedToday}`, ...got.printedToday.map((l) => `  ${named(l)}  ${clean(l.carrier)}  ${localTimeOf(l.printedAt ?? '')}${clean(l.printedBy) ? `  ${clean(l.printedBy)}` : ''}`)] : []),
  ...withoutLines(got),
  ...(got.toPrint.length ? ['', 'Egy fájlban, nyomtatáshoz: haszno pack labels --print'] : []),
]

/** The tools tell an agent in English what to do next; a person gets our own words. */
function plainError(error: unknown): unknown {
  const known = apiError(error)
  if (!(known instanceof HasznoApiError)) return known
  const [first = '', ...rest] = known.message.split('\n')
  return new HasznoApiError(known.status, rest.some((line) => line.startsWith('The outcome is unknown')) ? uncertainWrite(first) : first, known.code)
}

export function registerPackCommands(program: Command, opts: HttpOptions): void {
  const packing = () => mcpJson<Packing>('haszno_packing_list', { limit: MAX }, opts)
  const write = async <T>(tool: string, args: Record<string, unknown>): Promise<T> => {
    try {
      return JSON.parse((await callMcpBlocks(tool, { ...args, confirm: true }, { timeoutMs: SLOW_MS, ...opts }))[0]!) as T
    } catch (error) {
      if (error instanceof SyntaxError) throw new CodedError(uncertainWrite('A szerver válasza nem értelmezhető'), 'invalid_response')
      throw error
    }
  }
  const leftOut = () => { process.exitCode = 1 }

  const pack = program.command('pack')
    .description('Napi csomagolás: mit kell becsomagolni, címkék egy fájlban, becsomagolva, napi zárás a futárnál')

  pack.command('list', { isDefault: true })
    .description('Csomagolásra váró rendelések, a legrégebbi elöl (ez fut a puszta haszno pack parancsra is)')
    .action(async (_o: object, cmd: Command) => {
      refuseExtraWords(cmd)
      await answer(cmd, opts, packing, listLines)
    })

  pack.command('labels')
    .description('A nap csomagcímkéi. A --print a még ki nem nyomtatottakat egy PDF-be teszi (előbb csak előnézet)')
    .option('--print', 'a nyomtatásra váró címkék egy PDF-ben, kinyomtatottnak jelölve')
    .option('--yes', 'a --print megerősítése')
    .addHelpText('after', '\nA PDF-et kulccsal nem lehet letölteni: a kiírt cím abban a böngészőben nyílik meg, ahol be vagy jelentkezve a Hasznóba.\nCímkét ez a parancs nem rendel és nem töröl.')
    .action(async (o: { print?: boolean; yes?: boolean }, cmd: Command) => {
      if (o.yes && !o.print) failCli('A --yes csak a --print mellett használható.', 2, { json: wantsJson(cmd) })
      const labels = () => mcpJson<Labels>('haszno_labels_today', { limit: MAX }, opts)
      if (!o.print) return answer(cmd, opts, labels, labelLines)
      const batch = (got: Labels) => got.toPrint.slice(0, got.labelsInOnePrint)
      if (!o.yes) {
        return answer(cmd, opts, async () => {
          const got = await labels()
          return { dryRun: true, labels: batch(got), waiting: got.totals.toPrint, withoutLabel: got.withoutLabel, totals: got.totals }
        }, ({ labels: batched, waiting, withoutLabel, totals }) => (batched.length ? [
          NOTHING, '', `Egy PDF-be kerül, és kinyomtatottnak számít: ${batched.length} címke`, ...labelRows(batched),
          ...(waiting > batched.length ? [`Egy fájlba ennyi fér. Utána még ${waiting - batched.length} marad.`] : []),
          ...withoutLines({ withoutLabel, totals } as Labels), '', `Nyomtatás: ${AGAIN}`,
        ] : ['Nincs nyomtatásra váró címke.', ...withoutLines({ withoutLabel, totals } as Labels)]))
      }
      await answer(cmd, opts, async (): Promise<Printed> => {
        const got = await labels()
        const wanted = batch(got)
        if (!wanted.length) return { printed: [] }
        try {
          const done = await write<Printed>('haszno_labels_print', { orderIds: wanted.map((l) => l.orderId) })
          const left = [...(done.left ?? []), ...got.toPrint.slice(wanted.length).map((l) => l.orderId)]
          if (left.length || done.failed?.length) leftOut()
          return { ...done, ...(left.length && { left }) }
        } catch (error) {
          // Nothing could be printed: the reasons come label by label.
          const refused = error instanceof McpToolError && error.first.startsWith('{') ? JSON.parse(error.first) as Printed : undefined
          if (!refused?.failed) throw plainError(error)
          leftOut()
          return { printed: [], failed: refused.failed, ...(refused.left && { left: refused.left }) }
        }
      }, ({ file, printed = [], failed = [], left = [] }) => [
        ...(file ? [`${printed.length} címke egy fájlban, kinyomtatottnak jelölve. Nyisd meg abban a böngészőben, ahol be vagy jelentkezve a Hasznóba:`, `  ${clean(file)}`, 'Ugyanez a cím később is megnyitható.']
          : [failed.length || left.length ? 'Egy címke sem került a fájlba, és semmi nem lett kinyomtatottnak jelölve.' : 'Nincs nyomtatásra váró címke.']),
        ...(failed.length ? ['', 'Kimaradt:', ...failed.map((f) => `  ${named(f)}: ${WHY[f.reason] ?? clean(f.reason)}`)] : []),
        ...(left.length ? ['', `Még ${left.length} címke vár. A következő fájlhoz futtasd újra ugyanezt.`] : []),
      ])
    })

  for (const [name, packed] of [['done', true], ['undo', false]] as const) {
    pack.command(`${name} <rendelés...>`)
      .description(`${packed ? 'Becsomagolva' : 'Mégsincs becsomagolva: vissza a csomagolandók közé'}. Alapból csak előnézet; mentés: --yes`)
      .option('--yes', 'a mentés megerősítése')
      .addHelpText('after', `\nA rendelés a haszno pack első oszlopának azonosítója (ID), nem a rendelésszám. A rendelés állapota nem változik, és a vevő nem kap értesítést.${packed ? '\nElőbb a címkét nyomtasd ki: a becsomagolt rendelés címkéjét a haszno pack labels már nem kínálja.' : ''}`)
      .action(async (typed: string[], o: { yes?: boolean }, cmd: Command) => {
        const json = wantsJson(cmd)
        const ids = [...new Set(typed.map((text) => {
          const id = parseWhole(text)
          return id >= 1 && Number.isSafeInteger(id) ? id : failCli(`Érvénytelen azonosító: "${text}". A haszno pack első oszlopának számát add meg, nem a rendelésszámot.`, 2, { json })
        }))]
        if (ids.length > MAX) failCli(`Egyszerre legfeljebb ${MAX} rendelés adható meg.`, 2, { json })
        if (!o.yes) {
          return answer(cmd, opts, async () => {
            const got = await packing()
            const waiting = new Map(got.waiting.map((w) => [w.orderId, w]))
            const done = new Map(got.packed.map((p) => [p.orderId, p]))
            const skipped = (id: number) => {
              const at = waiting.get(id)
              if (packed) return done.has(id) ? 'már be van csomagolva' : at && at.takenBy !== null ? `most nyitva van: ${clean(at.takenBy) || 'egy kollégánál'}` : at ? undefined : 'nincs a csomagolandók között'
              return at ? 'nincs becsomagolva' : undefined
            }
            return {
              dryRun: true, packed,
              orders: ids.filter((id) => !skipped(id)).map((id) => ({ orderId: id, externalId: (waiting.get(id) ?? done.get(id))?.externalId ?? null })),
              skipped: ids.filter(skipped).map((id) => ({ orderId: id, externalId: (waiting.get(id) ?? done.get(id))?.externalId ?? null, reason: skipped(id)! })),
            }
          }, ({ orders, skipped }) => [
            NOTHING, '',
            ...(orders.length ? [packed ? 'Becsomagoltnak jelöljük:' : 'Visszakerül a csomagolandók közé:', ...orders.map((r) => `  ${named(r)}`)] : ['Egyik rendelés sem változna.']),
            ...(skipped.length ? ['', 'Kimarad:', ...skipped.map((s) => `  ${named(s)}: ${s.reason}`)] : []),
            ...(orders.length ? ['', `Mentés: ${AGAIN}`] : []),
          ])
        }
        await answer(cmd, opts, async () => {
          const done = await write<{ orderIds: number[]; notChanged?: number[] }>('haszno_packing_mark', { orderIds: ids, packed }).catch((error: unknown) => {
            if (error instanceof McpToolError && error.first.startsWith('Nothing changed')) return { orderIds: [], notChanged: ids }
            throw plainError(error)
          })
          const { orderIds, notChanged = [] } = done
          if (notChanged.length) leftOut()
          return { packed, orderIds, ...(notChanged.length && { notChanged }) }
        }, ({ orderIds, notChanged = [] }) => [
          ...(orderIds.length ? [`${packed ? 'Becsomagolva' : 'Újra a csomagolandók között'}: ${orderIds.join(', ')}`] : ['Nem változott semmi.']),
          ...(notChanged.length ? [`Nem változott: ${notChanged.join(', ')}. Már ilyen állapotú, egy kollégánál van nyitva, elállt tőle a vevő, vagy nem ennek a boltnak a rendelése. A mostani állapot: haszno pack`] : []),
        ])
      })
  }

  pack.command('close <futár>')
    .description('Napi zárás a futárnál (MPL): átadja a nap csomagjait. Nem vonható vissza. Alapból csak előnézet; zárás: --yes')
    .option('--yes', 'a zárás megerősítése')
    .addHelpText('after', '\nA lezárt csomag már nem módosítható, és a címkéje nem törölhető, ezért ez legyen a nap utolsó lépése. Példa: haszno pack close mpl')
    .action(async (typed: string, o: { yes?: boolean }, cmd: Command) => {
      const carrier = typed.trim().toLowerCase()
      if (!/^[a-z][a-z0-9_-]*$/.test(carrier)) failCli(`Érvénytelen futár: "${typed}". Példa: haszno pack close mpl`, 2, { json: wantsJson(cmd) })
      const waiting = async () => {
        const { data: { carriers = [] }, incomplete } = await apiCall<{ carriers: { id: string; name: string; account: object | null; closing: Closing | null }[] }>('GET', '/api/fulfilment/carriers', opts)
        const found = carriers.find((c) => c.id === carrier)
        if (!found) {
          throw incomplete ? new CodedError(`A futárok listája nem fért bele a válaszba. Itt megnézheted: ${ORDERS}`, 'incomplete')
            : new CodedError(`Nincs ilyen futár: "${typed}". Lehetséges értékek: ${carriers.map((c) => clean(c.id)).join(', ')}`, 'not_found')
        }
        const name = clean(found.name)
        if (!found.account) throw new CodedError(`A(z) ${name} nincs bekötve ehhez a bolthoz. Bekötés: https://haszno.com/app/beallitasok?tab=szallitas`, 'not_connected')
        if (!found.closing) throw new CodedError(`A(z) ${name} nem kér napi zárást, nincs teendőd.`, 'no_closing')
        return { carrier, name, open: found.closing.open, last: found.closing.last && { at: found.closing.last.at, count: found.closing.last.count } }
      }
      if (!o.yes) {
        return answer(cmd, opts, async () => ({ dryRun: true, ...await waiting() }), ({ name, open, last }) => [
          ...(open ? [NOTHING, '', `${name}: ${open} csomag vár zárásra.`] : [`${name}: nincs zárásra váró csomag.`]),
          ...(last ? [`Az utolsó zárás: ${localTimeOf(last.at)}, ${last.count} csomag`] : []),
          ...(open ? ['', 'A zárás NEM VONHATÓ VISSZA: a lezárt csomag nem módosítható, a címkéje nem törölhető.', `Zárás: ${AGAIN}`] : []),
        ])
      }
      await answer(cmd, opts, async () => {
        const got = await write<Closed>('haszno_carrier_close_day', { carrier }).catch((error: unknown) => { throw plainError(error) })
        if (got.open) leftOut()
        return { carrier, closed: got.closed, open: got.open, ...(got.message && { message: got.message }), postingList: got.postingList }
      }, ({ closed, open, message, postingList }) => [
        `Lezárva: ${closed} csomag.${open ? ` Nyitva maradt: ${open}.` : ''}`, ...(clean(message) ? [clean(message)] : []),
        ...(postingList ? ['A feladójegyzék, abban a böngészőben, ahol be vagy jelentkezve a Hasznóba. Nyomtasd ki, és add át a csomagokkal:', `  ${clean(postingList)}`] : [`Feladójegyzéket most nem kaptunk. Az utolsó zárás itt látszik: ${ORDERS}`]),
      ])
    })
}
