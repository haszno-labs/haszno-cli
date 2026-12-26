/**
 * CLI commands — the shop's own Számlázz.hu account (/api/shop/szamlazzhu): documents, receipts, incoming invoices.
 *
 *   haszno szamlazzhu status | list | show <id> | lookup | import | refresh <id> | pdf <id> | taxpayer <n>
 *   haszno szamlazzhu feed | feed show <id> | feed pay <id>
 *   haszno szamlazzhu amounts | issue | receipt      a document from --file <json> and/or flags
 *   haszno szamlazzhu storno <id> | pay <id> | delete-proforma <id> | send-receipt <id>
 *
 * What issues, reverses, records, deletes or e-mails only previews without --yes. A document needs --key: the server
 * makes one document for one key, so a lost answer is settled by the same command. Nothing here repeats a write.
 * The Agent key is typed by the owner in the browser and is never handled here.
 *
 * Exit codes: 0 done or preview, 1 server error, or the document was refused or is not certain (it is still printed), 2 bad input.
 * refresh: 1 while it is not certain, 0 once it is known what became of it, also when it was refused.
 */
import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Command } from 'commander'
import { failCli } from '../client/cli-error.js'
import { HasznoApiError } from '../client/error.js'
import { get, getFile, type HttpOptions, request } from '../client/http.js'
import { parseWhole } from '../client/numbers.js'
import { amountOf, documentOf, receiptGross, SZAMLAZZHU_API as API, SZAMLAZZHU_PAGE, type DocumentFlags, type SzAmounts, type SzDocument, type SzFeedItem, type SzFeedPaid, type SzOverview, type SzPaid, type SzRemote } from '../client/szamlazzhu.js'
import { szamlazzhuHint } from '../client/szamlazzhu-hints.js'
import { amountLines, documentLines, FEED, feedLines, feedPaidLines, isUnclear, KIND, kindName, lineExtras, listLines, money, othersLine, overviewLines, PROFORMA_PAY_WARNING, PROFORMA_WARNING, remoteLines } from '../client/szamlazzhu-text.js'
import { answer, clean, printJson, printLines, requireLogin, wantsJson } from '../client/text.js'

const TYPES = ['invoice', 'proforma', 'delivery_note', 'prepayment', 'final', 'corrective']
const PAYABLE = ['invoice', 'proforma', 'prepayment', 'final', 'corrective']
/** Of receipts: A4, 80 mm, ticket, ticket with logo. */
const RECEIPT_TEMPLATES = ['A', 'N', 'J', 'L']
const REVERSIBLE = ['invoice', 'prepayment', 'final', 'corrective', 'receipt']
/** Számlázz.hu may answer slowly; giving up early only makes the outcome unclear. */
const TIMEOUT_MS = 90_000


interface LookupFlags { number?: string; order?: string; ownId?: string; receipt?: boolean }

interface PaymentFlags { amount: string; method: string; date: string; note?: string; replace?: boolean; yes?: boolean }
const paymentFlags = (command: Command) => command
  .requiredOption('--amount <összeg>', 'a bizonylat pénznemében').requiredOption('--method <mód>', 'átutalás, készpénz, bankkártya …').requiredOption('--date <nap>', 'ÉÉÉÉ-HH-NN')
  .option('--note <szöveg>', 'megjegyzés').option('--replace', 'az eddig rögzített befizetések helyére kerül, nem melléjük').option('--yes', 'tényleg rögzíti')
const paymentOf = (o: PaymentFlags) => ({ additive: !o.replace, payments: [{ date: o.date, method: o.method, amount: amountOf(o.amount, 'összeg'), note: o.note }] })
const REPLACES = 'Az eddig rögzített befizetések törlődnek, csak ez marad.'

/** Nobody knows whether the write was done. */
const isLost = (error: unknown) => (error instanceof HasznoApiError ? error.status >= 500 : error instanceof Error && error.cause !== undefined)

const collect = (value: string, all: string[] = []) => [...all, value]

export function registerSzamlazzhuCommands(program: Command, opts: HttpOptions): void {
  const slow: HttpOptions = { ...opts, timeoutMs: opts.timeoutMs ?? TIMEOUT_MS }
  const once: HttpOptions = { ...slow, retry: false }
  const send = <T>(method: 'POST' | 'DELETE', path: string, body?: unknown) => request<T>(method, `${API}${path}`, body, once)
  const read = <T>(cmd: Command, load: () => Promise<T>, lines: (value: T) => string[]) => answer(cmd, opts, load, lines)

  function idOf(value: string, cmd: Command, where = 'haszno szamlazzhu list (nem a bizonylat száma)'): number {
    const id = parseWhole(value)
    if (!(id > 0 && id <= 2_147_483_647)) failCli(`Érvénytelen azonosító: "${value}". Az azonosítók: ${where}`, 2, { json: wantsJson(cmd) })
    return id
  }
  function choice(value: string | undefined, flag: string, allowed: string[], cmd: Command): void {
    if (value !== undefined && !allowed.includes(value)) failCli(`Érvénytelen ${flag} érték: "${value}". Lehetséges értékek: ${allowed.join(', ')}`, 2, { json: wantsJson(cmd) })
  }
  const query = (values: Record<string, string | undefined>) => {
    const set = Object.entries(values).filter((entry): entry is [string, string] => entry[1] !== undefined)
    return set.length ? `?${new URLSearchParams(set)}` : ''
  }

  /** Prints the document as it became; unclear, and for a write refused too, is no success for a script. */
  async function write(cmd: Command, load: () => Promise<SzDocument>, lostHint: string, { said, settles = false }: { said?: (d: SzDocument) => string; settles?: boolean } = {}): Promise<void> {
    const json = wantsJson(cmd)
    requireLogin(opts, json)
    const made = await load().catch((error: unknown) => {
      return failCli(error, 1, { json, hint: isLost(error) ? lostHint : undefined })
    })
    const warning = said && made.kind === 'proforma' ? PROFORMA_WARNING : undefined
    if (json) printJson(isUnclear(made) ? { ...made, certain: false, next: `haszno szamlazzhu refresh ${made.id}` } : { ...made, ...(warning && { warning }) })
    else printLines([...(said && !isUnclear(made) && made.status !== 'refused' ? [said(made)] : []), ...documentLines(made), ...(warning ? ['', warning] : [])])
    if (isUnclear(made) || (made.status === 'refused' && !settles)) process.exitCode = 1
  }
  const sameKey = 'Lehet, hogy a bizonylat elkészült. Keresd meg: haszno szamlazzhu list, majd haszno szamlazzhu refresh <id>. Ha nincs a listán, futtasd újra ugyanezt a parancsot ugyanezzel a --key értékkel. Új kulccsal második bizonylat készülhetne.'

  function preview(cmd: Command, data: Record<string, unknown>, lines: string[], again: string): void {
    if (wantsJson(cmd)) printJson({ dryRun: true, ...data })
    else printLines(['ELŐNÉZET, nem történt semmi.', '', ...lines, '', again])
  }
  const withKey = (key: string) => `Ha rendben van, futtasd újra ugyanezt, és tedd hozzá: --key ${key} --yes`
  const withYes = 'Ha rendben van, futtasd újra ugyanezt, és tedd hozzá: --yes'
  function needsKey(key: string | undefined, cmd: Command): string {
    return key ?? failCli('A --yes mellé --key is kell. Az előnézet ad egyet: futtasd a parancsot --yes nélkül.', 2, { json: wantsJson(cmd) })
  }

  /** The document a step is about, refused here when the step cannot work on it. */
  async function target(value: string, cmd: Command, kinds: string[], notThese: string): Promise<SzDocument> {
    const json = wantsJson(cmd)
    const id = idOf(value, cmd)
    requireLogin(opts, json)
    const found = await get<SzDocument>(`${API}/documents/${id}`, opts).catch((error: unknown) => failCli(error, 1, { json }))
    if (!kinds.includes(found.kind)) failCli(`#${id} ${kindName(found.kind)}. ${notThese}`, 2, { json })
    if (found.status !== 'issued') failCli(`Ez csak elkészült, érvényes bizonylattal megy; #${id} állapota: ${clean(found.status)}. Friss állapot: haszno szamlazzhu refresh ${id}`, 1, { json, code: 'szamlazzhu_not_issued' })
    return found
  }
  const brief = ({ id, kind, status, number, buyerName, gross, paidAmount, currency, isTest }: SzDocument) => ({ id, kind, status, number, buyerName, gross, paidAmount, currency, isTest })
  const briefLine = (d: SzDocument) => `${kindName(d.kind)} ${clean(d.number)}, ${clean(d.buyerName) || 'vevő nélkül'}, ${money(d.gross, d.currency)}${d.isTest ? ' (TESZT)' : ''}`

  const root = program.command('szamlazzhu').alias('szamlazz')
    .description('A saját Számlázz.hu-fiókod: számla, díjbekérő, nyugta, sztornó, befizetés, bejövő számlák')

  root.command('status').description('Be van-e kötve, milyen beállításokkal számláz, és van-e bizonytalan bizonylat')
    .action((_o: object, cmd: Command) => read(cmd, () => get<SzOverview>(API, opts), overviewLines))

  root.command('list').description('A Hasznóban lévő Számlázz.hu-bizonylatok, a legújabb elöl')
    .option('--q <szöveg>', 'a szám, a vevő neve vagy a rendelésszám része')
    .option('--kind <fajta>', Object.keys(KIND).join(', '))
    .option('--cursor <n>', 'a következő oldal (az előző válasz nextCursor értéke)')
    .action(async (o: { q?: string; kind?: string; cursor?: string }, cmd: Command) => {
      choice(o.kind, '--kind', Object.keys(KIND), cmd)
      await read(cmd, () => get<{ items: SzDocument[]; nextCursor: number | null }>(`${API}/documents${query({ q: o.q, kind: o.kind, cursor: o.cursor })}`, opts),
        (list) => listLines(list, 'ugyanez a parancs'))
    })

  root.command('show <id>').description('Egy bizonylat tételekkel, vevővel és befizetésekkel, ahogy utoljára beolvastuk')
    .action(async (value: string, _o: object, cmd: Command) => {
      const id = idOf(value, cmd)
      await read(cmd, () => get<SzDocument>(`${API}/documents/${id}`, opts), documentLines)
    })

  root.command('refresh <id>').description('Friss állapot a Számlázz.hu-tól: befizetés, sztornó, és hogy elkészült-e egy bizonytalan bizonylat')
    .action(async (value: string, _o: object, cmd: Command) => {
      const id = idOf(value, cmd)
      await write(cmd, () => send('POST', `/documents/${id}/refresh`), 'A frissítés nem állít ki és nem küld semmit: nyugodtan futtasd újra.', { settles: true })
    })

  const whichOf = (o: LookupFlags, cmd: Command) => {
    const which = { number: o.number, orderNumber: o.order, ownId: o.ownId }
    if (Object.values(which).filter((value) => value !== undefined).length !== 1) failCli('Pontosan egyet adj meg: --number, --order vagy --own-id.', 2, { json: wantsJson(cmd) })
    return which
  }
  const lookupFlags = (command: Command) => command
    .option('--number <szám>', 'a bizonylat száma').option('--order <rendelésszám>', 'a bizonylaton lévő rendelésszám')
    .option('--own-id <azonosító>', 'külső azonosító (szamlaKulsoAzon)').option('--receipt', 'nyugtát keres')

  lookupFlags(root.command('lookup').description('Egy bizonylat keresése a Számlázz.hu-n, akkor is, ha nem a Hasznóban készült. Nem változtat semmit'))
    .action(async (o: LookupFlags, cmd: Command) => {
      const which = whichOf(o, cmd)
      await read(cmd, () => get<SzRemote>(`${API}/lookup${query({ ...which, ...(o.receipt && { receipt: '1' }) })}`, slow), remoteLines)
    })

  lookupFlags(root.command('import').description('Máshol készült bizonylat felvétele a listára, hogy innen is sztornózható és letölthető legyen. Nem állít ki semmit'))
    .action(async (o: LookupFlags, cmd: Command) => {
      const which = whichOf(o, cmd)
      await read(cmd, () => send<SzDocument>('POST', '/import', { ...which, ...(o.receipt && { receipt: true }) }), documentLines)
    })

  root.command('pdf <id>').description('Egy bizonylat PDF-jének letöltése')
    .option('--out <fájl>', 'hova mentse (alapért.: szamla-<id>.pdf; meglévő fájlt nem ír felül)')
    .action(async (value: string, o: { out?: string }, cmd: Command) => {
      const id = idOf(value, cmd)
      const file = resolve(o.out ?? `szamla-${id}.pdf`)
      await read(cmd, async () => {
        const data = await getFile(`${API}/documents/${id}/pdf`, slow)
        if (data.subarray(0, 5).toString('latin1') !== '%PDF-') throw new Error('A szerver nem PDF-et küldött. Nem mentettünk semmit.')
        try {
          writeFileSync(file, data, { flag: 'wx', mode: 0o600 })
        } catch (error) {
          throw new Error((error as NodeJS.ErrnoException).code === 'EEXIST' ? `Már van ilyen fájl: ${file}. Adj meg mást: --out <fájl>` : `Nem menthető ide: ${file}`)
        }
        return { id, file, bytes: data.length }
      }, (saved) => [`Mentve: ${saved.file}`])
    })

  root.command('taxpayer <adószám>').description('Egy magyar cég neve és címe adószám alapján (NAV)')
    .action(async (value: string, _o: object, cmd: Command) => {
      if (!/^\d{8}(?:-?\d-?\d{2})?$/.test(value.trim())) failCli(`Érvénytelen adószám: "${value}". Például: 12345678-1-42 vagy az első nyolc számjegy.`, 2, { json: wantsJson(cmd) })
      type Taxpayer = { found: boolean; name: string | null; taxNumber: string | null; address: { country: string | null; zip: string; city: string; street: string } | null }
      await read(cmd, () => get<Taxpayer>(`${API}/taxpayer/${value.trim().slice(0, 8)}`, slow), (t) => (t.found
        ? [clean(t.name), clean(t.taxNumber), ...(t.address ? [`${clean(t.address.zip)} ${clean(t.address.city)}, ${clean(t.address.street)}`] : [])]
        : ['A NAV nem talál érvényes adóalanyt ezzel az adószámmal.']))
    })

  const feed = root.command('feed').allowExcessArguments(false).description('Amit a Számlázz.hu a pénzügyi adatkapcsolaton küldött: bejövő és kimenő számlák, banki tételek, nyugták')
    .option('--kind <fajta>', Object.keys(FEED).join(', ')).option('--cursor <n>', 'a következő oldal')
    .action(async (o: { kind?: string; cursor?: string }, cmd: Command) => {
      choice(o.kind, '--kind', Object.keys(FEED), cmd)
      await read(cmd, () => get<{ items: SzFeedItem[]; nextCursor: number | null }>(`${API}/feed${query({ kind: o.kind, cursor: o.cursor })}`, opts), (list) => feedLines(list, 'ugyanez a parancs'))
    })
  type FeedDetail = SzFeedItem & { data: Partial<SzRemote> & { seller?: { taxNumber?: string | null } | null }; paid?: SzFeedPaid | null }
  const feedIds = 'haszno szamlazzhu feed --kind incoming'

  feed.command('show <id>').description('Egy érkezett tétel; minden adata: --json')
    .action(async (value: string, _o: object, cmd: Command) => {
      const id = idOf(value, cmd, feedIds)
      await read(cmd, () => get<FeedDetail>(`${API}/feed/${id}`, opts), (item) => [...feedLines({ items: [item], nextCursor: null }, ''), '', ...feedPaidLines(item.paid, item.currency), 'Minden adata: --json'])
    })

  paymentFlags(feed.command('pay <id>').description('Kifizettél egy bejövő számlát: a befizetés rögzítése a Számlázz.hu-n (pénzt nem mozgat). Alapból csak előnézet; rögzítés: --yes'))
    .option('--allow-overpay', 'akkor is rögzíti, ha több, mint amennyi a számlából hátravan')
    .action(async (value: string, o: PaymentFlags & { allowOverpay?: boolean }, cmd: Command) => {
      const json = wantsJson(cmd)
      const id = idOf(value, cmd, feedIds)
      const body = { ...paymentOf(o), ...(o.allowOverpay && { allowOverpay: true }) }
      requireLogin(opts, json)
      if (o.yes) {
        // Haszno cannot look here: refresh works on the shop's own documents only.
        const unclear = 'Ne rögzítsd újra vakon, mert kétszer számítana. Előbb nézd meg ezt a számlát a Számlázz.hu-n.'
        const done = await send<SzPaid>('POST', `/feed/${id}/payments`, body).catch((error: unknown) => failCli(error, 1, { json, hint: isLost(error) ? unclear : undefined }))
        return json ? printJson(done) : printLines(['Rögzítve.', `Végösszeg: ${done.gross ?? 'nincs adat'}, még fizetendő: ${done.receivable ?? 'nincs adat'}`])
      }
      const item = await get<FeedDetail>(`${API}/feed/${id}`, opts).catch((error: unknown) => failCli(error, 1, { json }))
      if (item.feed !== 'incoming' || !item.number || !item.data?.seller?.taxNumber) failCli('Befizetést csak olyan bejövő számlához lehet rögzíteni, amelyen ott van a kibocsátó adószáma.', 2, { json, code: 'szamlazzhu_feed_cannot_pay' })
      const { number, partner, date, gross, currency, paid } = item
      const amount = body.payments[0]!.amount
      const unclearSum = (paid?.recorded ?? []).reduce((sum, p) => sum + (p.unclear ? p.amount : 0), 0)
      const left = o.replace ? gross : paid?.receivable ?? null
      const tooMuch = !o.allowOverpay && left !== null && amount > 0 && amount > left - unclearSum + 0.005
      preview(cmd, { action: 'feed-payments', invoice: { id, number, partner, date, gross, currency }, paid: paid ?? null, ...body, ...(tooMuch && { willBeRefused: 'szamlazzhu_overpaid' }) }, [
        `Befizetés: ${money(amount, currency)}, ${clean(o.method)}, ${clean(o.date)}`, `Bejövő számla: ${clean(number)}, ${clean(partner) || 'ismeretlen kibocsátó'}, ${money(gross, currency)}`,
        ...feedPaidLines(paid, currency), ...(o.replace ? [REPLACES] : []),
        ...(tooMuch ? ['', 'FIGYELEM: ez több, mint amennyi hátravan, ezért így nem rögzítjük. Nézd meg, nincs-e már rögzítve. Ha biztosan további befizetés: --allow-overpay'] : []),
      ], withYes)
    })

  const lineFlags = (command: Command) => command
    .option('--file <json>', 'a bizonylat mezői JSON-ban, - = szabványos bemenet; a kapcsolók felülírják')
    .option('--line <tétel>', '"Megnevezés;mennyiség;egységár;áfa[;egység]", többször is megadható', collect)
    .option('--net', 'az egységárak nettók').option('--gross', 'az egységárak bruttók')
    .option('--payment <mód>', 'fizetési mód: átutalás, készpénz, bankkártya, utánvét …')
    .option('--currency <kód>', 'alapért.: HUF').option('--bank <bank>', 'devizánál: melyik bank árfolyama, például MNB').option('--rate <árfolyam>', 'devizánál: az árfolyam; számlán MNB mellett elhagyható').option('--order-number <szám>', 'a bizonylatra kerülő rendelésszám').option('--order-id <id>', 'a Haszno-rendelés azonosítója')
    .option('--prefix <előtag>', 'alapért.: a beállított').option('--note <szöveg>', 'megjegyzés a bizonylaton')
  const documentFlags = (command: Command) => lineFlags(command)
    .option('--type <fajta>', `${TYPES.map((type) => `${type} (${KIND[type]})`).join(', ')}; alapért.: invoice`)
    .option('--name <név>', 'a vevő neve').option('--zip <irsz>', 'irányítószám').option('--city <település>', 'település').option('--street <cím>', 'utca, házszám')
    .option('--country <ország>', 'ország').option('--tax-number <adószám>', 'a vevő adószáma').option('--eu-tax-number <szám>', 'a vevő közösségi adószáma').option('--email <cím>', 'a vevő e-mail-címe')
    .option('--send-email', 'a Számlázz.hu e-mailben elküldi a vevőnek (e nélkül nem)').option('--paid', 'már kifizették')
    .option('--issue-date <nap>', 'kelt, ÉÉÉÉ-HH-NN; alapért.: ma').option('--delivery-date <nap>', 'teljesítés').option('--due <nap>', 'fizetési határidő; alapért.: a beállított')
    .option('--proforma <szám>', 'ebből a díjbekérőből készül').option('--prepayment <szám>', 'végszámlához: az előlegszámla').option('--corrected <szám>', 'helyesbítőhöz: az eredeti számla')
    .option('--show-sku', 'a tételek cikkszáma is rákerül (a --file JSON sku mezője)')
  const keyed = (command: Command) => command
    .option('--key <kulcs>', 'a bizonylat egyedi kulcsa az előnézetből; ugyanazzal a kulccsal nem készül második')

  async function connected(json: boolean): Promise<SzOverview> {
    requireLogin(opts, json)
    const overview = await get<SzOverview>(API, opts).catch((error: unknown) => failCli(error, 1, { json }))
    if (!overview.connected) failCli('A Számlázz.hu nincs bekötve.', 1, { json, code: 'szamlazzhu_no_key', hint: szamlazzhuHint('szamlazzhu_no_key') })
    return overview
  }
  const amountsOf = (document: Record<string, unknown>) => request<SzAmounts>('POST', `${API}/documents/amounts`, document, once)
  const currencyOf = (document: Record<string, unknown>) => String(document.currency ?? 'HUF')

  documentFlags(root.command('amounts').description('Nettó, áfa és bruttó a Számlázz.hu kerekítésével. Nem állít ki semmit'))
    .action(async (flags: DocumentFlags, cmd: Command) => {
      // The amounts depend on the lines alone; the route takes a whole document.
      const { document } = documentOf({ name: '-', zip: '-', city: '-', street: '-', payment: '-', ...flags })
      await read(cmd, () => amountsOf(document), (a) => amountLines(a, currencyOf(document)))
    })

  keyed(documentFlags(root.command('issue').description('Számla, díjbekérő, szállítólevél, előleg-, vég- vagy helyesbítő számla. Alapból csak előnézet; kiállítás: --yes')))
    .option('--yes', 'tényleg kiállítja a Számlázz.hu-n (a számla nem törölhető, csak sztornózható)')
    .addHelpText('after', '\nPélda: haszno szamlazzhu issue --name "Kiss Anna" --zip 1011 --city Budapest --street "Fő utca 1." --line "Póló;2;4990;27" --gross --payment átutalás')
    .action(async (flags: DocumentFlags & { yes?: boolean }, cmd: Command) => {
      const json = wantsJson(cmd)
      choice(flags.type, '--type', TYPES, cmd)
      const { document, key } = documentOf(flags)
      if (flags.yes) {
        const idempotencyKey = needsKey(key, cmd)
        return write(cmd, () => send('POST', '/documents', { ...document, idempotencyKey }), sameKey)
      }
      await connected(json)
      const amounts = await amountsOf(document).catch((error: unknown) => failCli(error, 1, { json }))
      const buyer = document.buyer as { name: string; zip: string; city: string; street: string; taxNumber?: string; email?: string; sendEmail?: boolean }
      const kind = String(document.type ?? 'invoice')
      const mail = buyer.sendEmail === true && Boolean(buyer.email)
      const useKey = key ?? randomUUID()
      const warning = document.proformaNumber && ['invoice', 'prepayment', 'final'].includes(kind) ? PROFORMA_WARNING : undefined
      preview(cmd, { kind, document, amounts, buyerGetsEmail: mail, key: useKey, ...(warning && { warning }) }, [
        `Fajta: ${kindName(kind)}`,
        `Vevő: ${clean(buyer.name)}, ${clean(buyer.zip)} ${clean(buyer.city)}, ${clean(buyer.street)}${buyer.taxNumber ? `, adószám: ${clean(buyer.taxNumber)}` : ''}`,
        `E-mail a vevőnek: ${mail ? `IGEN, ${clean(buyer.email)}` : buyer.sendEmail ? 'nem, mert nincs megadva cím (--email)' : 'nem'}`,
        `Fizetés: ${clean(document.paymentMethod)}${document.paid ? ', kifizetve' : ''}`, '',
        ...amountLines(amounts, currencyOf(document)),
        ...lineExtras(document.lines as Record<string, unknown>[], ['unit']),
        ...othersLine({ ...document, ...Object.fromEntries(Object.entries(buyer).map(([key, value]) => [`buyer.${key}`, value])) },
          ['type', 'buyer', 'lines', 'currency', 'paymentMethod', 'paid', ...['name', 'zip', 'city', 'street', 'taxNumber', 'email', 'sendEmail'].map((key) => `buyer.${key}`)]),
        ...(warning ? ['', `FIGYELEM: ${warning}`] : []),
      ], withKey(useKey))
    })

  keyed(lineFlags(root.command('receipt').description('Nyugta, vevőadatok nélkül. Az árak alapból bruttók. Alapból csak előnézet; kiállítás: --yes')))
    .option('--template <kép>', 'A (A4, alapért.), N (80 mm), J (jegy), L (jegy logóval)').option('--yes', 'tényleg kiállítja (csak sztornózható)')
    .action(async (flags: DocumentFlags & { yes?: boolean }, cmd: Command) => {
      choice(flags.template, '--template', RECEIPT_TEMPLATES, cmd)
      const { document, key } = documentOf(flags, { receipt: true })
      if (flags.yes) {
        const idempotencyKey = needsKey(key, cmd)
        return write(cmd, () => send('POST', '/receipts', { ...document, idempotencyKey }), sameKey)
      }
      const gross = receiptGross(document)
      if (!Number.isFinite(gross)) failCli('A tételekhez mennyiség (qty) és egységár (unitPrice) kell, számként.', 2, { json: wantsJson(cmd) })
      const { settings } = await connected(wantsJson(cmd))
      if (!document.prefix && !settings.receiptPrefix) failCli('Nincs beállított nyugta-előtag. Add meg: --prefix <előtag> (nem lehet számlához használt).', 2, { json: wantsJson(cmd) })
      const useKey = key ?? randomUUID()
      const lines = document.lines as { name: string; qty: number; unitPrice: number; vat: string }[]
      preview(cmd, { kind: 'receipt', document, gross, buyerGetsEmail: false, key: useKey }, [
        ...lines.map((l) => `${clean(l.qty)} × ${clean(l.name)}, ${money(Number(l.unitPrice), currencyOf(document))} (${document.pricesAre === 'net' ? 'nettó' : 'bruttó'}), áfa: ${clean(l.vat)}`),
        ...lineExtras(document.lines as Record<string, unknown>[], []),
        '', `Összesen: ${money(gross, currencyOf(document))}, fizetés: ${clean(document.paymentMethod)}`,
        ...othersLine(document, ['lines', 'pricesAre', 'currency', 'paymentMethod']),
      ], withKey(useKey))
    })

  keyed(root.command('storno <id>').description('Számla vagy nyugta sztornózása. Nem vonható vissza. Alapból csak előnézet; végrehajtás: --yes'))
    .option('--note <szöveg>', 'megjegyzés a sztornón').option('--email <cím>', 'erre a címre elküldi a vevőnek (e nélkül nem megy levél)')
    .option('--delivery-date <nap>', 'teljesítés, ÉÉÉÉ-HH-NN; nyugtánál nem kell')
    .option('--tax-number <adószám>', 'a vevő adószáma; nyugtánál nem kell').option('--eu-tax-number <szám>', 'a vevő közösségi adószáma; nyugtánál nem kell').option('--yes', 'tényleg sztornózza')
    .action(async (value: string, o: { note?: string; email?: string; deliveryDate?: string; taxNumber?: string; euTaxNumber?: string; key?: string; yes?: boolean }, cmd: Command) => {
      if (o.yes) {
        const body = { idempotencyKey: needsKey(o.key, cmd), note: o.note, email: o.email, deliveryDate: o.deliveryDate, taxNumber: o.taxNumber, euTaxNumber: o.euTaxNumber }
        const id = idOf(value, cmd)
        return write(cmd, () => send('POST', `/documents/${id}/storno`, body), sameKey)
      }
      const found = await target(value, cmd, REVERSIBLE, 'Csak számla és nyugta sztornózható. Díjbekérő törlése: haszno szamlazzhu delete-proforma <id>')
      const key = o.key ?? randomUUID()
      preview(cmd, { action: 'storno', document: brief(found), buyerGetsEmail: Boolean(o.email), key },
        [`Sztornózás: ${briefLine(found)}`, `E-mail a vevőnek: ${o.email ? `IGEN, ${clean(o.email)}` : 'nem'}`, 'Ezt nem lehet visszavonni.',
          ...othersLine({ note: o.note, deliveryDate: o.deliveryDate, taxNumber: o.taxNumber, euTaxNumber: o.euTaxNumber }, [])], withKey(key))
    })

  paymentFlags(root.command('pay <id>').description('Befizetés rögzítése számlán vagy díjbekérőn (pénzt nem mozgat). Alapból csak előnézet; rögzítés: --yes'))
    .action(async (value: string, o: PaymentFlags, cmd: Command) => {
      const body = paymentOf(o)
      if (o.yes) {
        const id = idOf(value, cmd)
        return write(cmd, () => send('POST', `/documents/${id}/payments`, body), `Ne rögzítsd újra vakon, mert kétszer számítana. Előbb: haszno szamlazzhu refresh ${id}`, { said: () => 'Rögzítve.' })
      }
      const found = await target(value, cmd, PAYABLE, 'Befizetést számlán és díjbekérőn lehet rögzíteni.')
      const warning = found.kind === 'proforma' ? PROFORMA_PAY_WARNING : undefined
      preview(cmd, { action: 'payments', document: brief(found), ...body, ...(warning && { warning }) }, [
        `Befizetés: ${money(body.payments[0]!.amount, found.currency)}, ${clean(o.method)}, ${clean(o.date)}`, `Bizonylat: ${briefLine(found)}`,
        `Eddig rögzítve: ${found.paidAmount == null ? 'nincs adat' : money(found.paidAmount, found.currency)}`,
        ...(o.replace ? [REPLACES] : []),
        ...(warning ? ['', `FIGYELEM: ${warning}`] : []),
      ], withYes)
    })

  root.command('delete-proforma <id>').description('Díjbekérő törlése. Alapból csak előnézet; törlés: --yes').option('--yes', 'tényleg törli')
    .action(async (value: string, o: { yes?: boolean }, cmd: Command) => {
      if (o.yes) {
        const id = idOf(value, cmd)
        return write(cmd, () => send('DELETE', `/documents/${id}`), `Nézd meg, törlődött-e: haszno szamlazzhu refresh ${id}`)
      }
      const found = await target(value, cmd, ['proforma'], 'Csak díjbekérő törölhető. Számlához: haszno szamlazzhu storno <id>')
      preview(cmd, { action: 'delete', document: brief(found) }, [`Végleges törlés: ${briefLine(found)}`], withYes)
    })

  root.command('send-receipt <id>').description('Nyugta elküldése e-mailben a vevőnek. Alapból csak előnézet; küldés: --yes')
    .requiredOption('--email <cím>', 'a vevő címe; több cím vesszővel').option('--subject <tárgy>', 'a levél tárgya').option('--body <szöveg>', 'a levél szövege')
    .option('--reply-to <cím>', 'válaszcím').option('--yes', 'tényleg elküldi')
    .action(async (value: string, o: { email: string; subject?: string; body?: string; replyTo?: string; yes?: boolean }, cmd: Command) => {
      const body = { email: o.email, subject: o.subject, body: o.body, replyTo: o.replyTo }
      if (o.yes) {
        const id = idOf(value, cmd)
        return write(cmd, () => send('POST', `/documents/${id}/send`, body), 'Lehet, hogy a levél elment. Kérdezd meg a vevőt, mielőtt újra küldöd.', { said: () => 'Elküldve.' })
      }
      const found = await target(value, cmd, ['receipt', 'receipt_storno'], 'Így csak nyugta küldhető.')
      preview(cmd, { action: 'send', document: brief(found), ...body, buyerGetsEmail: true }, [`Nyugta: ${briefLine(found)}`, `Címzett: ${clean(o.email)}`], withYes)
    })
}
