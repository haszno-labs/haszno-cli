/**
 * CLI commands — stocktaking of a connected WooCommerce store, from a file or with a barcode scanner.
 *
 *   haszno stock count <storeId> <file|->     each row: a code and the pieces on the shelf (stock-file.ts)
 *   haszno stock count <storeId> --scan       a scanner is a keyboard: one code per line, a repeated code adds one
 *   haszno stock count <storeId>              the open count compared with the store
 *   haszno stock count <storeId> --yes --list-version <v>    writes the list that was shown into the store
 *   haszno stock count <storeId> <file> --yes                writes the file, if the open count holds nothing else
 *
 * It is the same open count that colleagues see on the page, so a save may only write what the person was shown or what is in
 * this very file. The server saves exactly the version it is given, and every added or changed row gives another one (/api/shop-connections/:id/stock-counts, open to the shop's key).
 * The server finds a thing only by its SKU, so a barcode works where it is the SKU. A code of nothing or of several things is
 * listed, never guessed. Scans stay on this machine until the server has them (scan-journal.ts).
 *
 * The age of a scan is sent with it: a number that arrives late cannot show what was sold in between, and the server asks for
 * that thing to be counted again. A file has no such times, so its numbers are taken as counted now, and the preview says so.
 *
 * Exit codes: 0 done or preview; 1 error, or something was left out; 2 bad input.
 */
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { readFileSync, statSync } from 'node:fs'
import { createInterface } from 'node:readline'
import type { Command } from 'commander'
import { failCli } from '../client/cli-error.js'
import { resolveConnection } from '../client/config.js'
import { CodedError, HasznoApiError, NetworkError } from '../client/error.js'
import { get, post, type HttpOptions } from '../client/http.js'
import { parseWhole } from '../client/numbers.js'
import type { LeftOut, Lot, LotItem, ScanJournal } from '../client/scan-journal.js'
import { parseStockFile } from '../client/stock-file.js'
import { clean, cut, printJson, printLines, requireLogin, table, wantsJson, whole } from '../client/text.js'
import { localDateTime, localTimeOf } from '../client/time.js'

interface Row {
  itemId: number; productId: string; variantId: string | null; name: string; sku: string | null; counted: number; expected: number | null
  status: string; error: string | null; notes?: { message: string }[]
}
interface Count { id: string; status: string; savedAt: string | null; version: string | null; /** Somebody said yes to this version, and its save was interrupted. */ approved?: boolean; items: Row[]; stopped?: { code: string; message: string } }
interface Overview { store: { id: number; name: string }; supported: boolean; canEdit: boolean; ready: boolean; reading: boolean; open: Count | null; last: Count | null }
interface Thing { productId: string; variantId: string | null; name: string; sku: string | null }
interface Coded { code: string; quantity: number }

/** Codes in one search, items in one call, and rows in one count, as the server takes them. */
const MAX_CODES = 50
const MAX_ITEMS = 100
const MAX_ROWS = 500
/** A check or a save works up to a minute; a slow shop may take longer to finish its last row. */
const CALL_MS = 130_000
/** Scans go up this often: after a minute the server can no longer tell what was sold since. */
const FLUSH_MS = 3_000
const MAX_CHECKS = 10
const MAX_SAVES = 60

const PAGE = 'https://haszno.com/app/leltar'
const NOT_PACKED = 'A webshop a megrendelt darabot azonnal levonja. Ami meg van rendelve, de még a polcon áll, azt ne számold bele.'
const LEFT: Record<LeftOut['reason'], string> = { unknown: 'nincs ilyen cikkszám a boltban', ambiguous: 'több terméknek is ez a cikkszáma', refused: 'a leltár nem vette át', doubtful: 'nem tudni, bekerült-e: több napja félbeszakadt a küldése. Nézd meg a leltárban, és számold meg újra' }

const say = (line: string): void => { process.stderr.write(`${line}\n`) }
const sameCode = (sku: string | null, code: string) => sku?.trim().toLowerCase() === code.trim().toLowerCase()
const keyOf = (thing: { productId: string; variantId: string | null }) => `${thing.productId}/${thing.variantId ?? ''}`
const names = (rows: { name: string }[]) => `${rows.slice(0, 5).map((r) => clean(r.name)).join(', ')}${rows.length > 5 ? ` és még ${rows.length - 5}` : ''}`
const leftLine = (l: LeftOut) => `  ${clean(l.code)}  (${whole(l.quantity)} db): ${clean(l.message) || LEFT[l.reason]}`

/** A count that was cut off, and how it goes on. */
class Stopped {
  constructor(readonly error: unknown, readonly hint: string) {}
}

/** Excel saves „CSV” in the old Hungarian encoding unless it is told otherwise. */
function textOf(bytes: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return new TextDecoder('windows-1250').decode(bytes)
  }
}

export function registerStockCommands(program: Command, opts: HttpOptions): void {
  const baseOf = (storeId: number) => `/api/shop-connections/${storeId}/stock-counts`

  /** Looks up at most MAX_CODES codes. `later`: a slow shop left no time for them. */
  async function find(storeId: number, codes: Coded[]): Promise<{ found: (Coded & { thing: Thing })[]; out: LeftOut[]; later: string[] }> {
    const query = new URLSearchParams(codes.map(({ code }): [string, string] => ['code', code]))
    const { items, left } = await get<{ items: Thing[]; left?: string[] }>(`${baseOf(storeId)}/find?${query}`, { timeoutMs: 60_000, ...opts })
    const later = left ?? []
    if (later.length >= codes.length) throw new CodedError('A bolt most túl lassan válaszol. Próbáld újra kicsit később.', 'store_slow')
    const found: (Coded & { thing: Thing })[] = []
    const out: LeftOut[] = []
    for (const { code, quantity } of codes.filter((c) => !later.includes(c.code))) {
      const hits = items.filter((item) => sameCode(item.sku, code))
      if (hits.length === 1) found.push({ code, quantity, thing: hits[0]! })
      else out.push({ code, quantity, reason: hits.length ? 'ambiguous' : 'unknown' })
    }
    return { found, out, later }
  }

  /** The server counts one request id once, so for a repeat it is like a read. */
  const send = (storeId: number, { id, items }: Lot, mode: 'set' | 'add') => post(`${baseOf(storeId)}/items`, {
    requestId: id,
    items: items.map(({ productId, variantId, counted, at }) => ({ productId, variantId, counted, mode, age: Math.max(0, Date.now() - at) })),
  }, { timeoutMs: CALL_MS, ...opts, changesNothing: true })

  /** One item that cannot be counted refuses its whole lot, and nothing of the lot was counted then. */
  const refusedItem = (error: unknown): error is HasznoApiError => error instanceof HasznoApiError && (error.status === 404 || error.status === 422) && error.code !== 'count_full'
  const single = (item: LotItem): Lot => ({ id: randomUUID(), at: Date.now(), items: [item] })
  const refusal = (item: LotItem, error: HasznoApiError): LeftOut => ({ code: item.code, quantity: item.counted, reason: 'refused', message: error.message })

  /** What the codes of a file stand for in the store. */
  async function thingsOf(storeId: number, counted: Map<string, number>): Promise<{ things: Map<string, LotItem>; out: LeftOut[] }> {
    const out: LeftOut[] = []
    const things = new Map<string, LotItem>()
    let codes = [...counted].map(([code, quantity]) => ({ code, quantity }))
    while (codes.length) {
      const batch = codes.slice(0, MAX_CODES)
      const got = await find(storeId, batch)
      out.push(...got.out)
      // Two spellings of one code are one thing: the later one must not replace the earlier number.
      for (const { code, quantity, thing } of got.found) {
        const before = things.get(keyOf(thing))
        things.set(keyOf(thing), { productId: thing.productId, variantId: thing.variantId, name: thing.name, code, counted: (before?.counted ?? 0) + quantity, at: 0 })
      }
      codes = [...batch.filter((c) => got.later.includes(c.code)), ...codes.slice(MAX_CODES)]
    }
    return { things, out }
  }

  /** Puts them into the open count; what the server refuses is taken out of `things`. */
  async function countThings(storeId: number, things: Map<string, LotItem>): Promise<LeftOut[]> {
    const out: LeftOut[] = []
    const items = [...things.values()]
    for (let i = 0; i < items.length; i += MAX_ITEMS) {
      const lots: Lot[] = [{ id: randomUUID(), at: Date.now(), items: items.slice(i, i + MAX_ITEMS) }]
      for (let lot = lots.shift(); lot; lot = lots.shift()) {
        for (const item of lot.items) item.at = Date.now()
        try {
          await send(storeId, lot, 'set')
        } catch (error) {
          if (!refusedItem(error)) throw error
          if (lot.items.length > 1) lots.push(...lot.items.map(single))
          else {
            out.push(refusal(lot.items[0]!, error))
            things.delete(keyOf(lot.items[0]!))
          }
        }
      }
    }
    return out
  }

  /** Rows of the open count that this file did not put there. Of its own rows, by somebody else since: `other` have another number, `gone` were taken out. */
  function notOfFile(items: Row[], things: Map<string, LotItem>): { foreign: Row[]; other: Row[]; gone: LotItem[] } {
    const seen = new Set<LotItem>()
    const [foreign, other]: [Row[], Row[]] = [[], []]
    for (const row of items) {
      // The check points the row of a product with one variation at that variation.
      const mine = things.get(keyOf(row)) ?? things.get(`${row.productId}/`)
      if (!mine || seen.has(mine)) foreign.push(row)
      else if (mine.counted !== row.counted) other.push(row)
      if (mine) seen.add(mine)
    }
    return { foreign, other, gone: [...things.values()].filter((item) => !seen.has(item)) }
  }

  /** Sends everything that was scanned so far. What fails stays in the journal. */
  async function flush(storeId: number, journal: ScanJournal): Promise<void> {
    for (;;) {
      for (const lot of [...journal.lots.values()]) {
        try {
          await send(storeId, lot, 'add')
          journal.note({ t: 'done', id: lot.id })
          for (const item of lot.items) say(`  + ${whole(item.counted)} db  ${clean(item.name)}`)
        } catch (error) {
          if (!refusedItem(error)) throw error
          if (lot.items.length > 1) journal.note({ t: 'split', id: lot.id, lots: lot.items.map(single) })
          else {
            const out = refusal(lot.items[0]!, error)
            journal.note({ t: 'left', id: lot.id, out })
            say(`\u0007  KIMARADT${leftLine(out)}`)
          }
        }
      }
      if (journal.lots.size) continue
      if (!journal.pending.size) return
      const times = new Map([...journal.pending].slice(0, MAX_CODES))
      const { found, out } = await find(storeId, [...times].map(([code, at]) => ({ code, quantity: at.length })))
      for (const o of out) {
        journal.note({ t: 'left', taken: { [o.code]: o.quantity }, out: o })
        say(`\u0007  KIMARADT${leftLine(o)}`)
      }
      if (found.length) {
        journal.note({
          t: 'lot', id: randomUUID(), at: Date.now(), taken: Object.fromEntries(found.map((f) => [f.code, f.quantity])),
          items: found.map(({ code, quantity, thing }) => ({ productId: thing.productId, variantId: thing.variantId, name: thing.name, code, counted: quantity, at: times.get(code)![0]! })),
        })
      }
    }
  }

  function countCommand(storeId: number) {
    const profile = program.opts().profile ?? process.env.HASZNO_PROFILE
    return `haszno${profile ? ' --profile ' + profile : ''} stock count ${storeId}`
  }

  async function withoutPendingScans<T>(storeId: number, work: () => Promise<T>): Promise<T> {
    const { baseUrl } = resolveConnection(opts, process.env, opts.readConfig)
    const { ScanJournal } = await import('../client/scan-journal.js')
    const journal = ScanJournal.open(baseUrl, storeId, true)
    try {
      if (journal.waiting) throw new CodedError(`Előbb fejezd be a beolvasást: ${countCommand(storeId)} --scan`, 'scan_pending')
      return await work()
    } finally { journal.close(false) }
  }

  async function scan(storeId: number, open: Count | null): Promise<LeftOut[]> {
    const { baseUrl } = resolveConnection(opts, process.env, opts.readConfig)
    const { ScanJournal } = await import('../client/scan-journal.js')
    const journal = ScanJournal.open(baseUrl, storeId)
    const goOn = countCommand(storeId) + ' --scan'
    const interrupted = () => {
      const n = journal.waiting
      journal.close(false)
      say(`\nFélbeszakítva. ${n ? `${n} beolvasás még nem ért fel, de ezen a gépen megmaradt.` : 'Minden beolvasás felment.'} Folytatás: ${goOn}`)
      process.exit(130)
    }
    process.once('SIGINT', interrupted)
    try {
      for (const { id, items } of journal.tooOld) {
        journal.note({ t: 'old', id })
        for (const { code, counted } of items) say(`\u0007  KIMARADT${leftLine({ code, quantity: counted, reason: 'doubtful' })}`)
      }
      if (open?.items.length) say(`Megkezdett leltár: ${open.items.length} tétel van benne, a beolvasások ezekhez adódnak hozzá. Ha elölről kezdenéd, előbb dobd el itt: ${PAGE}`)
      if (journal.waiting) say(`${journal.waiting} beolvasás megmaradt a legutóbbi alkalomról, most ezek is felmennek.`)
      say(`Olvasd be a vonalkódokat: minden beolvasás egy darab. Vége: Ctrl+D (Windowson Ctrl+Z, Enter). ${NOT_PACKED}`)

      const input = createInterface({ input: process.stdin })
      const closed = once(input, 'close')
      let failed: unknown
      input.on('line', (line) => {
        const code = clean(line)
        if (!code || failed) return
        if (code.length > 64) return say(`\u0007  KIMARADT: túl hosszú kód: ${cut(code, 70)}`)
        try {
          journal.note({ t: 'scan', code, at: Date.now() })
        } catch (error) {
          // Not on the disk is not safe: better to stop at once than to lose it later.
          failed = error
          input.close()
        }
      })
      let running: Promise<void> | undefined
      let told = ''
      const timer = setInterval(() => {
        running ??= flush(storeId, journal).then(() => { told = '' }, (error: unknown) => {
          const message = clean(error instanceof NetworkError ? error.text : error instanceof Error ? error.message : String(error))
          if (message !== told) say(`\u0007  Most nem megy fel (${message}). Folytathatod: a beolvasások ezen a gépen megmaradnak, és újra elküldjük őket.`)
          told = message
        }).finally(() => { running = undefined })
      }, FLUSH_MS)
      await closed
      clearInterval(timer)
      await running
      if (failed) throw failed
      await flush(storeId, journal)
    } catch (error) {
      const n = journal.waiting
      journal.close(false)
      throw new Stopped(error, `${n ? `${n} beolvasás ezen a gépen megmaradt. ` : ''}Folytatás: ${goOn}`)
    } finally {
      process.off('SIGINT', interrupted)
    }
    const left = [...journal.left]
    journal.close(true)
    return left
  }

  async function check(storeId: number): Promise<Count> {
    for (let call = 1; ; call++) {
      const { count } = await post<{ count: Count }>(`${baseOf(storeId)}/check`, {}, { timeoutMs: CALL_MS, ...opts, changesNothing: true })
      if (count.version) return count
      if (call === MAX_CHECKS) throw new CodedError(clean(count.stopped?.message) || 'Nem sikerült minden tételt összevetni a webshoppal. Próbáld újra.', 'check_unfinished')
    }
  }

  async function save(storeId: number, { id, version }: Count): Promise<Count> {
    for (let call = 1; ; call++) {
      const { count } = await post<{ count: Count }>(`${baseOf(storeId)}/${id}/save`, { confirm: true, version }, { timeoutMs: CALL_MS, ...opts })
      if (count.status !== 'partial' || count.stopped?.code !== 'time' || call === MAX_SAVES) return count
    }
  }

  const rowView = ({ name, sku, expected, counted, error }: Row) => ({ name, sku, inStore: expected, counted, ...(error && { reason: error }) })
  const notesOf = (rows: Row[]) => [...new Set(rows.flatMap((r) => (r.notes ?? []).map((n) => `${clean(r.name)}: ${clean(n.message)}`)))]
  function summary(count: Count) {
    const of = (status: string) => count.items.filter((r) => r.status === status)
    const differs = of('counted').filter((r) => r.counted !== r.expected)
    return {
      countId: count.id, status: count.status, version: count.version, total: count.items.length, same: of('counted').length - differs.length,
      differences: differs.map(rowView), recount: of('changed').map(rowView), problems: of('failed').map(rowView), notes: notesOf(differs),
    }
  }
  type Summary = ReturnType<typeof summary>
  type Shown = ReturnType<typeof rowView>

  const rows = (list: Shown[]) => table(['Termék', 'Cikkszám', 'A boltban', 'Számolt', 'Eltérés'], list.map((r) => [
    cut(clean(r.name), 50), clean(r.sku) || '–', r.inStore === null ? '–' : whole(r.inStore), whole(r.counted),
    r.inStore === null ? '–' : `${r.counted > r.inStore ? '+' : ''}${whole(r.counted - r.inStore)}`,
  ]))
  const reasons = (title: string, list: Shown[]) => (list.length ? ['', title, ...list.map((r) => `  ${clean(r.name)} (${whole(r.counted)} db): ${clean(r.reason)}`)] : [])
  const leftLines = (left: LeftOut[]) => (left.length ? ['', `KIMARADT ${left.length} kód (vonalkód csak akkor található, ha a boltban az a cikkszám):`, ...left.map(leftLine)] : [])
  const differenceLines = (s: Summary) => [
    `${s.total} tétel a leltárban, ${s.same} egyezik a bolttal, ${s.differences.length} eltér.`,
    ...(s.differences.length ? ['', ...rows(s.differences)] : []), ...(s.notes.length ? ['', ...s.notes] : []),
    ...reasons('Számold meg újra (mentéskor kimarad):', s.recount), ...reasons('Nem menthető:', s.problems),
  ]

  const stock = program.command('stock').description('Leltár: a megszámolt darabok összevetése a bolt készletével')

  stock.command('count <storeId> [fájl]')
    .description('Leltár fájlból (kód;darab) vagy vonalkódolvasóval (--scan). Kiírja az eltéréseket; a boltba csak a --yes írja be')
    .option('--scan', 'vonalkódolvasóval: soronként egy kód, az ismételt kód eggyel növeli a darabot')
    .option('--yes', 'a megszámolt darabok beírása a bolt készletébe')
    .option('--list-version <v>', 'a --yes mellé, fájl nélkül: pontosan azt a listát írja be, amelyet az előnézetben láttál (ott van a száma)')
    .addHelpText('after', ['',
      'A storeId a haszno stores azonosítója; csak WooCommerce-bolttal működik.',
      'A fájl CSV: egy kód és egy darabszám soronként, pontosvesszővel, vesszővel vagy tabulátorral elválasztva; a - a szabványos bemenet.',
      'Több oszlopnál fejléc kell (például vonalkód vagy cikkszám, és darab). A darabszám oszlopát a nevéről kell felismernünk, különben nem olvassuk be.',
      'Az ismételt kód összeadódik.',
      'A kódot a boltban a cikkszámok (SKU) között keressük. Az ismeretlent kiírjuk, és nem találgatunk.',
      'Amit nem számoltál meg, ahhoz a leltár nem nyúl.', NOT_PACKED,
      `Az előnézet tételei a megkezdett leltárban maradnak, amely a kollégáiddal közös. Eldobni itt lehet: ${PAGE}`,
      'Fájl és --yes együtt csak akkor ír a boltba, ha a megkezdett leltárban a fájl tételein kívül nincs más.',
      'A félbeszakadt beolvasás ezen a gépen megmarad: a --scan onnan folytatja.', `Ugyanez a leltár a weboldalon, visszavonással együtt: ${PAGE}`].join('\n'))
    .action(async (typedId: string, file: string | undefined, o: { scan?: boolean; yes?: boolean; listVersion?: string }, cmd: Command) => {
      const json = wantsJson(cmd)
      const refuse = (message: string): never => failCli(message, 2, { json })
      const storeId = parseWhole(typedId)
      if (!(storeId >= 1 && Number.isSafeInteger(storeId))) refuse(`Érvénytelen boltazonosító: "${typedId}". Az azonosítók: haszno stores`)
      if (o.scan && file !== undefined) refuse('A --scan és a fájl együtt nem használható.')
      if (o.scan && o.yes) refuse('Előbb nézd meg az eltéréseket: a --scan mellé nem adható --yes. A beolvasás végén kiírjuk a mentés parancsát.')
      if (o.listVersion !== undefined && (!o.yes || file !== undefined)) refuse('A --list-version csak a --yes mellett, fájl nélkül használható.')
      let fromFile: ReturnType<typeof parseStockFile> | undefined
      let writtenAt: Date | undefined
      if (file !== undefined) {
        try {
          const text = textOf(readFileSync(file === '-' ? 0 : file))
          if (file !== '-') writtenAt = statSync(file).mtime
          fromFile = parseStockFile(text)
        } catch (error) {
          return refuse((error as NodeJS.ErrnoException).code ? `Nem olvasható: ${file}` : (error as Error).message)
        }
        if (fromFile.counted.size > MAX_ROWS) refuse(`Egy leltárban legfeljebb ${MAX_ROWS} tétel lehet, a fájlban ${fromFile.counted.size} kód van. Bontsd több részre, és mentsd őket egymás után.`)
      }
      requireLogin(opts, json)

      const execute = async () => {
        const command = countCommand(storeId)
        let things: Map<string, LotItem> | undefined
        /** With a file, --yes stands for that file alone. */
        const onlyFile = (items: Row[], mine: Map<string, LotItem>, sent: boolean): void => {
          const { foreign, other, gone } = notOfFile(items, mine)
          // Before the file is sent, its own rows may still hold an earlier number.
          const changed: { name: string }[] = sent ? [...other, ...gone] : []
          const where = sent ? 'A fájl számai már a megkezdett leltárban vannak.' : 'A fájl számai sem kerültek a leltárba.'
          if (!foreign.length && !changed.length) return
          throw new Stopped(new CodedError(foreign.length
            ? `Nem írtunk semmit a boltba: a megkezdett leltárban ${foreign.length} olyan tétel is van, amely nincs a fájlban: ${names(foreign)}. ${where}`
            : `Nem írtunk semmit a boltba: a leltárban közben átírták vagy kivették ezt: ${names(changed)}. ${where}`, 'other_rows'),
          `Az egészet így nézheted át: ${command}. Ha rendben van, az ott kiírt paranccsal (--yes --list-version …) mentsd. Ha nem kell, dobd el: ${PAGE}`)
        }
        const columnLines = () => (fromFile?.columns ? [`A fájlból: a kód a(z) „${clean(fromFile.columns.code)}”, a megszámolt darab a(z) „${clean(fromFile.columns.pieces)}” oszlop.`] : [])
        let left: LeftOut[] = []
        let foreign: Row[] = []
        let store = ''
        let result: Summary
        let count: Count
        try {
          const now = await get<Overview>(baseOf(storeId), opts)
          store = clean(now.store.name)
          if (!now.supported) throw new CodedError('A leltár egyelőre csak WooCommerce-bolttal működik.', 'platform_not_supported')
          if (fromFile || o.scan) {
            if (!now.canEdit) throw new CodedError('Ezzel a kulccsal nem lehet leltározni: írási (write) jogú kulcs kell, olyan tagtól, aki szerkesztheti a termékeket.', 'forbidden')
            if (!now.ready) throw new CodedError(now.reading ? 'A bolt termékeit most olvassuk be. Pár perc múlva kezdheted a leltárt.' : 'A bolt termékeit még nem olvastuk be, vagy a bekötése nem működik. Indíts termékszinkront a Bekötések oldalon.', 'products_not_ready')
          }
          if (fromFile) {
            const again = (error: unknown): never => { throw new Stopped(error, 'A bolt készlete nem változott. Futtasd újra ugyanezt: a fájl számai nem adódnak össze kétszer.') }
            const known = await thingsOf(storeId, fromFile.counted).catch(again)
            left = known.out
            things = known.things
            if (o.yes && now.open) onlyFile(now.open.items, things, false)
            left.push(...await countThings(storeId, known.things).catch(again))
          }
          else if (o.scan) left = await scan(storeId, now.open)
          const counting = fromFile || o.scan
          const open = counting ? (await get<Overview>(baseOf(storeId), opts)).open : now.open
          if (!open?.items.length) {
            if (left.length) process.exitCode = 1
            else if (o.yes) throw new CodedError(`Nincs megkezdett leltár, ezért nincs mit menteni.${now.last?.savedAt ? ` Az utolsó mentése: ${localTimeOf(now.last.savedAt)}.` : ''}`, 'no_open_count')
            const last = now.last?.savedAt ? { savedAt: now.last.savedAt, items: now.last.items.length } : null
            if (json) return printJson({ open: null, last, ...(left.length && { left }) })
            return printLines([`${store}: nincs megkezdett leltár.`, ...(last ? [`Az utolsót ekkor mentették: ${localTimeOf(last.savedAt)} (${last.items} tétel).`] : []), ...leftLines(left),
              '', `Leltár fájlból: ${command} leltar.csv`, `Vonalkódolvasóval: ${command} --scan`])
          }
          // Checked again, the list could become another one than the person said yes to.
          const asSeen = !counting && o.yes
          if (asSeen && o.listVersion === undefined && !(open.status === 'partial' && open.approved && open.version)) {
            throw new Stopped(new CodedError('Nem írtunk semmit a boltba: a leltár közös, ezért a --yes mellé kell a --list-version is, annak a listának a száma, amelyet láttál.', 'list_version_required'), `Az eltérések és a mentés parancsa: ${command}`)
          }
          if (o.listVersion !== undefined && open.version !== o.listVersion) throw new CodedError(`A leltár közben megváltozott, ezért nem írtunk semmit a boltba. Nézd meg újra: ${command}`, 'version_changed')
          count = asSeen ? open : await check(storeId)
          if (things) {
            foreign = notOfFile(count.items, things).foreign
            // Compared with the very list whose version is saved: a row that comes later makes the server refuse it.
            if (o.yes) onlyFile(count.items, things, true)
          }
          result = summary(count)
        } catch (caught) {
          // They are nowhere else any more.
          if (left.length) say(leftLines(left).join('\n'))
          const { error, hint } = caught instanceof Stopped ? caught : { error: caught, hint: undefined }
          return failCli(error, 1, { json, hint })
        }
        if (left.length) process.exitCode = 1

        if (!o.yes) {
          const stays = `Ezek a tételek a megkezdett leltárban maradnak, amely a kollégáiddal közös. Ha nem kellenek, dobd el itt: ${PAGE}`
          const next = `${command} --yes --list-version ${count.version}`
          if (json) return printJson({ dryRun: true, store: storeId, ...result, ...(fromFile?.columns && { columns: fromFile.columns }), ...(foreign.length && { notInFile: foreign.map(rowView) }), ...(left.length && { left }), next, discard: PAGE })
          const old = writtenAt && Date.now() - writtenAt.getTime() > 3_600_000
          return printLines([
            `${store}: ELŐNÉZET, a bolt készlete nem változott.`, ...columnLines(), '', ...differenceLines(result), ...leftLines(left),
            ...(fromFile?.repeated.length ? ['', `Többször szerepelt a fájlban, összeadtuk: ${fromFile.repeated.map(clean).join(', ')}`] : []),
            ...(fromFile ? ['', `A fájl számait mostaninak vesszük${old ? `, pedig a fájl régebbi: ${localDateTime(writtenAt!)}` : ''}. Ami a számolás óta fogyott vagy érkezett, az nincs bennük.`] : []),
            ...(foreign.length ? ['', `FIGYELEM: ${foreign.length} tétel nem ebből a fájlból való, a megkezdett leltárban volt, és a mentés ezt is beírja: ${names(foreign)}`] : []),
            '', NOT_PACKED, stays, `Beírás a boltba: ${next}`,
          ])
        }

        if (!json) printLines([`${store}`, ...columnLines(), '', ...differenceLines(result), ''])
        try {
          count = await save(storeId, count)
        } catch (error) {
          return failCli(error, 1, { json, hint: `Mielőtt újra mentenél, nézd meg, hol tart: ${command}` })
        }
        const of = (status: string) => count.items.filter((r) => r.status === status)
        const [saved, unchanged, waiting] = [of('saved').length, of('unchanged').length, of('counted').length]
        const refused = [...of('failed'), ...of('changed')].map(rowView)
        const finished = count.status === 'saved'
        if (!finished || refused.length) process.exitCode = 1
        if (json) return printJson({ store: storeId, countId: count.id, status: count.status, ...(fromFile?.columns && { columns: fromFile.columns }), finished, saved, unchanged, waiting, refused, ...(left.length && { left }), ...(count.stopped && { stopped: count.stopped }) })
        printLines([
          `${finished ? 'Kész, a leltár lezárult.' : 'A mentés nem fejeződött be.'} Beírva a boltba: ${saved}, már eddig is egyezett: ${unchanged}${waiting ? `, még hátravan: ${waiting}` : ''}.`,
          ...reasons('Ezek nem kerültek be:', refused), ...leftLines(left),
          ...(finished ? [`Visszavonás 24 óráig: ${PAGE}`] : [...(count.stopped ? [clean(count.stopped.message)] : []), `Folytatás: ${command}${count.approved === false ? '' : ' --yes'}`]),
        ])
      }
      // Scanning owns the lock itself; --scan with --yes was refused above.
      if (o.scan || (!fromFile && !o.yes)) return execute()
      try {
        return await withoutPendingScans(storeId, execute)
      } catch (error) {
        return failCli(error, 1, { json })
      }
    })
}
