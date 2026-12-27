/**
 * CLI commands — the Haszno számlázó, Haszno's own invoicing (/api/shop/szamlazo).
 *
 *   haszno szamlazo status | list | show <id> | pdf <id> | taxpayer <n>
 *   haszno szamlazo issue | storno <id> | report <id>       only a preview without --yes
 *
 * An invoice needs --key: the server makes one invoice for one key, so a lost answer is settled by the same command.
 * --yes also needs --env: a switch on the page never turns a test into a real invoice. Nothing here repeats a write.
 * The seller, the NAV user and test or live mode are set by the owner in the browser and never handled here.
 *
 * Exit codes: 0 done or preview, 1 server error or refusal, 2 bad input.
 */
import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Command } from 'commander'
import { failCli } from '../client/cli-error.js'
import { HasznoApiError } from '../client/error.js'
import { get, getFile, type HttpOptions, request } from '../client/http.js'
import { parseWhole } from '../client/numbers.js'
import { amountLines, buyerLine, invoiceLines, invoiceOf, listLines, modeName, NOT_VALID, overviewLines, PAYMENT, SIMULATE, SZAMLAZO_API as API, TEST_ONLY, type HzAmounts, type HzInvoice, type HzOverview, type InvoiceFlags } from '../client/szamlazo.js'
import { szamlazoHint } from '../client/szamlazo-hints.js'
import { lineExtras, money, othersLine } from '../client/szamlazzhu-text.js'
import { answer, clean, printJson, printLines, requireLogin, wantsJson } from '../client/text.js'

const ENVIRONMENTS = ['test', 'live', 'sandbox']
/** The server waits for NAV up to 15 seconds. */
const TIMEOUT_MS = 60_000
const SAME_KEY = 'Lehet, hogy a számla elkészült. Futtasd újra ugyanezt a parancsot ugyanezzel a --key értékkel: ha elkészült, azt kapod vissza, második nem készül. Új kulcsot ne kérj.'

/** Nobody knows whether the write was done. */
const isLost = (error: unknown) => (error instanceof HasznoApiError ? error.status >= 500 : error instanceof Error && error.cause !== undefined)
const collect = (value: string, all: string[] = []) => [...all, value]

export function registerSzamlazoCommands(program: Command, opts: HttpOptions): void {
  const slow: HttpOptions = { ...opts, timeoutMs: opts.timeoutMs ?? TIMEOUT_MS }
  const post = <T>(path: string, body?: unknown) => request<T>('POST', `${API}${path}`, body, { ...slow, retry: false })
  const read = <T>(cmd: Command, load: () => Promise<T>, lines: (value: T) => string[]) => answer(cmd, opts, load, lines)

  function idOf(value: string, cmd: Command): number {
    const id = parseWhole(value)
    if (!(id > 0 && id <= 2_147_483_647)) failCli(`Érvénytelen azonosító: "${value}". Az azonosítók: haszno szamlazo list (nem a számla száma)`, 2, { json: wantsJson(cmd) })
    return id
  }
  function choice(value: string | undefined, flag: string, allowed: string[], cmd: Command): void {
    if (value !== undefined && !allowed.includes(value)) failCli(`Érvénytelen ${flag} érték: "${value}". Lehetséges értékek: ${allowed.join(', ')}`, 2, { json: wantsJson(cmd) })
  }
  function keyOf(key: string | undefined, cmd: Command): string | undefined {
    if (key !== undefined && !/^[\w-]{8,80}$/.test(key)) failCli('Érvénytelen --key: 8–80 betű, szám, kötőjel vagy aláhúzás.', 2, { json: wantsJson(cmd) })
    return key
  }
  const needsKey = (key: string | undefined, cmd: Command): string =>
    keyOf(key, cmd) ?? failCli('A --yes mellé --key is kell. Az előnézet ad egyet: futtasd a parancsot --yes nélkül.', 2, { json: wantsJson(cmd) })

  /** Prints the invoice as it became. */
  async function write(cmd: Command, load: () => Promise<HzInvoice>, lostHint: string): Promise<void> {
    const json = wantsJson(cmd)
    requireLogin(opts, json)
    const made = await load().catch((error: unknown) => failCli(error, 1, { json, hint: isLost(error) ? lostHint : undefined }))
    if (json) printJson({ ...made, valid: made.environment === 'live' })
    else printLines(invoiceLines(made, false))
  }
  function preview(cmd: Command, data: Record<string, unknown>, lines: string[], again: string, refusal?: string): void {
    if (wantsJson(cmd)) printJson({ dryRun: true, ...data, ...(refusal && { willBeRefused: refusal }) })
    else printLines(['ELŐNÉZET, nem történt semmi.', '', ...lines, '', refusal ? `Így nem fog menni: ${refusal}` : again])
  }
  const load = <T>(cmd: Command, path: string) => get<T>(`${API}${path}`, opts).catch((error: unknown) => failCli(error, 1, { json: wantsJson(cmd) }))

  const root = program.command('szamlazo')
    .description('Haszno számlázó: a Haszno saját számlái NAV-bejelentéssel (egyelőre csak tesztszámlák)')

  root.command('status').description('Teszt vagy éles módban van-e, ki az eladó, megvan-e a NAV-hozzáférés, és van-e elutasított jelentés')
    .action((_o: object, cmd: Command) => read(cmd, () => get<HzOverview>(API, opts), overviewLines))

  root.command('list').description('A Haszno számlázóval készült számlák és sztornók, a legújabb elöl')
    .option('--q <szöveg>', 'a szám vagy a vevő nevének része').option('--cursor <n>', 'a következő oldal (az előző válasz nextCursor értéke)')
    .action((o: { q?: string; cursor?: string }, cmd: Command) => {
      const query = new URLSearchParams({ ...(o.q && { q: o.q }), ...(o.cursor && { cursor: o.cursor }) }).toString()
      return read(cmd, () => get<{ items: HzInvoice[]; nextCursor: number | null }>(`${API}/invoices${query && `?${query}`}`, opts), listLines)
    })

  root.command('show <id>').description('Egy számla vevővel, tételekkel és a NAV válaszával')
    .action((value: string, _o: object, cmd: Command) => {
      const id = idOf(value, cmd)
      return read(cmd, () => get<HzInvoice>(`${API}/invoices/${id}`, opts), (invoice) => invoiceLines(invoice))
    })

  root.command('pdf <id>').description('Egy számla PDF-jének letöltése')
    .option('--out <fájl>', 'hova mentse (alapért.: szamla-<id>.pdf; meglévő fájlt nem ír felül)')
    .action((value: string, o: { out?: string }, cmd: Command) => {
      const id = idOf(value, cmd)
      const file = resolve(o.out ?? `szamla-${id}.pdf`)
      return read(cmd, async () => {
        const data = await getFile(`${API}/invoices/${id}/pdf`, slow)
        if (data.subarray(0, 5).toString('latin1') !== '%PDF-') throw new Error('A szerver nem PDF-et küldött. Nem mentettünk semmit.')
        try {
          writeFileSync(file, data, { flag: 'wx', mode: 0o600 })
        } catch (error) {
          throw new Error((error as NodeJS.ErrnoException).code === 'EEXIST' ? `Már van ilyen fájl: ${file}. Adj meg mást: --out <fájl>` : `Nem menthető ide: ${file}`)
        }
        return { id, file, bytes: data.length }
      }, (saved) => [`Mentve: ${saved.file}`])
    })

  root.command('taxpayer <adószám>').description('Egy magyar cég neve, adószáma és címe a NAV-tól, az első nyolc számjegy alapján')
    .addHelpText('after', '\nTesztkulccsal csak a kitalált cégek találhatók: 00000017, 00000024, 00000031.')
    .action((value: string, _o: object, cmd: Command) => {
      if (!/^\d{8}(?:-?\d-?\d{2})?$/.test(value.trim())) failCli(`Érvénytelen adószám: "${value}". Például: 12345678-1-42 vagy az első nyolc számjegy.`, 2, { json: wantsJson(cmd) })
      type Taxpayer = { found: boolean; name: string | null; taxNumber: string | null; address: { zip: string; city: string; street: string } | null }
      return read(cmd, () => get<Taxpayer>(`${API}/taxpayer/${value.trim().slice(0, 8)}`, slow), (t) => (t.found
        ? [clean(t.name), clean(t.taxNumber), ...(t.address ? [`${clean(t.address.zip)} ${clean(t.address.city)}, ${clean(t.address.street)}`] : [])]
        : ['A NAV nem talál érvényes adóalanyt ezzel az adószámmal.']))
    })

  root.command('issue').description('Számla kiállítása. Alapból csak előnézet; kiállítás: --env, --key és --yes')
    .option('--file <json>', 'a számla mezői JSON-ban, - = szabványos bemenet; a kapcsolók felülírják')
    .option('--name <név>', 'a vevő neve').option('--zip <irsz>', 'irányítószám').option('--city <település>', 'település').option('--street <cím>', 'utca, házszám')
    .option('--tax-number <adószám>', 'cég vevőnél, teljes alakban: 12345678-1-42').option('--other', 'adószám nélküli szervezet, például társasház').option('--email <cím>', 'a vevő e-mail-címe (levelet nem küldünk)')
    .option('--line <tétel>', '"Megnevezés;mennyiség;egységár;áfa[;egység]", többször is megadható; áfa: 27, 18, 5 vagy AAM', collect)
    .option('--net', 'az egységárak nettók').option('--gross', 'az egységárak bruttók')
    .option('--payment <mód>', Object.entries(PAYMENT).map(([key, name]) => `${key} (${name})`).join(', ')).option('--paid', 'már kifizették')
    .option('--delivery-date <nap>', 'teljesítés, ÉÉÉÉ-HH-NN').option('--due <nap>', 'fizetési határidő; alapért.: a beállított')
    .option('--note <szöveg>', 'megjegyzés a számlán').option('--order-id <id>', 'a Haszno-rendelés azonosítója')
    .option('--env <mód>', 'test, live, tesztkulcsnál sandbox; a --yes mellé kötelező').option('--simulate <válasz>', `csak tesztkulccsal, a kitalált NAV válasza: ${SIMULATE.join(', ')}`)
    .option('--key <kulcs>', 'a számla egyedi kulcsa az előnézetből; ugyanazzal a kulccsal nem készül második').option('--yes', 'tényleg kiállítja (nem törölhető, csak sztornózható)')
    .addHelpText('after', '\nPélda: haszno szamlazo issue --name "Kiss Anna" --zip 1011 --city Budapest --street "Fő utca 1." --line "Póló;2;4990;27" --gross --payment card --delivery-date 2026-12-27')
    .action(async (flags: InvoiceFlags & { yes?: boolean }, cmd: Command) => {
      const json = wantsJson(cmd)
      const { invoice, environment, simulate, key } = invoiceOf(flags)
      choice(environment, '--env', ENVIRONMENTS, cmd)
      choice(simulate, '--simulate', SIMULATE, cmd)
      choice(String(invoice.paymentMethod), '--payment', Object.keys(PAYMENT), cmd)
      if (flags.yes) {
        const idempotencyKey = needsKey(key, cmd)
        if (!environment) failCli('A --yes mellé --env is kell: test vagy live. Az előnézet kiírja, melyik.', 2, { json })
        return write(cmd, () => post('/invoices', { ...invoice, environment, ...(simulate && { simulate }), idempotencyKey }), SAME_KEY)
      }
      const useKey = keyOf(key, cmd) ?? randomUUID()
      requireLogin(opts, json)
      const overview = await load<HzOverview>(cmd, '')
      const amounts = await request<HzAmounts>('POST', `${API}/preview`, invoice, { ...slow, changesNothing: true }).catch((error: unknown) => failCli(error, 1, { json }))
      const mode = environment ?? overview.environment
      const refusal = mode === 'live' && overview.liveAvailable === false ? TEST_ONLY
        : mode !== overview.environment && !(overview.environment === 'sandbox' && mode === 'test') ? `a számlázó most ${modeName(overview.environment)} módban van. ${szamlazoHint(overview.environment === 'sandbox' ? 'szamlazo_test_key' : mode === 'sandbox' ? 'szamlazo_test_key_only' : 'szamlazo_other_environment')}`
          : mode === 'live' && !overview.nav?.live.saved ? szamlazoHint('szamlazo_no_credentials')
            : simulate && overview.environment !== 'sandbox' ? szamlazoHint('szamlazo_test_key_only') : undefined
      const buyer = invoice.buyer as Parameters<typeof buyerLine>[0] & Record<string, unknown>
      preview(cmd, { environment: mode, seller: overview.seller, invoice, ...amounts, ...(simulate && { simulate }), buyerGetsEmail: false, key: useKey }, [
        `Mód: ${modeName(mode)}${mode === 'live' ? '' : `. ${NOT_VALID}`}`,
        ...(overview.seller ? [`Eladó: ${clean(overview.seller.name)}, ${clean(overview.seller.taxNumber)}`] : []),
        buyerLine(buyer),
        `Teljesítés: ${clean(invoice.deliveryDate)}, határidő: ${clean(invoice.dueDate) || (invoice.paid || ['card', 'cash'].includes(String(invoice.paymentMethod)) ? 'a kiállítás napja' : 'a beállítás szerint')}, fizetés: ${PAYMENT[String(invoice.paymentMethod)]}${invoice.paid ? ', kifizetve' : ''}`, '',
        ...amountLines(amounts), ...lineExtras(invoice.lines as Record<string, unknown>[], ['unit']),
        ...othersLine({ ...invoice, 'buyer.kind': buyer.kind === 'other' ? 'other' : undefined, 'buyer.email': buyer.email, simulate }, ['buyer', 'lines', 'pricesAre', 'paymentMethod', 'paid', 'deliveryDate', 'dueDate']),
      ], `Ha rendben van, futtasd újra ugyanezt, és tedd hozzá: --env ${mode} --key ${useKey} --yes`, refusal)
    })

  const brief = ({ snapshot: _, ...invoice }: HzInvoice) => invoice
  const briefLine = (i: HzInvoice) => `${clean(i.number)}, ${clean(i.buyerName)}, ${money(i.grossHuf, 'HUF')}`

  root.command('storno <id>').description('Egy számla sztornózása egy ellentétes számlával. Nem vonható vissza. Alapból csak előnézet; végrehajtás: --yes')
    .option('--key <kulcs>', 'a sztornó egyedi kulcsa az előnézetből').option('--yes', 'tényleg sztornózza')
    .action(async (value: string, o: { key?: string; yes?: boolean }, cmd: Command) => {
      const id = idOf(value, cmd)
      if (o.yes) {
        const idempotencyKey = needsKey(o.key, cmd)
        return write(cmd, () => post(`/invoices/${id}/storno`, { idempotencyKey }), SAME_KEY)
      }
      const key = keyOf(o.key, cmd) ?? randomUUID()
      requireLogin(opts, wantsJson(cmd))
      const [found, overview] = [await load<HzInvoice>(cmd, `/invoices/${id}`), await load<HzOverview>(cmd, '')]
      const refusal = found.kind === 'storno' ? 'sztornó számlát nem lehet sztornózni.' : found.related ? `már sztornózva van: ${clean(found.related.number)}`
        : found.environment !== overview.environment ? `ez ${modeName(found.environment)} számla, a számlázó most ${modeName(overview.environment)} módban van.`
          : found.environment === 'live' && overview.liveAvailable === false ? TEST_ONLY : undefined
      preview(cmd, { action: 'storno', invoice: brief(found), key }, [`Sztornózás: ${briefLine(found)}`, 'Ezt nem lehet visszavonni.'], `Ha rendben van, futtasd újra ugyanezt, és tedd hozzá: --key ${key} --yes`, refusal)
    })

  root.command('report <id>').description('A NAV-jelentés újraküldése, vagy a NAV megkérdezése most. Magától is megy, néhány percenként. Alapból csak előnézet; küldés: --yes')
    .option('--yes', 'tényleg elküldi')
    .action(async (value: string, o: { yes?: boolean }, cmd: Command) => {
      const id = idOf(value, cmd)
      if (o.yes) return write(cmd, () => post(`/invoices/${id}/nav`), `Az állapot: haszno szamlazo show ${id}`)
      requireLogin(opts, wantsJson(cmd))
      const [found, overview] = [await load<HzInvoice>(cmd, `/invoices/${id}`), await load<HzOverview>(cmd, '')]
      const done = ['accepted', 'warning'].includes(found.nav.status) ? 'a NAV már elfogadta ezt a számlát, nincs teendő.'
        : found.nav.status === 'no_credentials' && overview.nav?.[found.environment as 'test' | 'live']?.saved === false ? szamlazoHint('szamlazo_no_credentials') : undefined
      preview(cmd, { action: 'report', invoice: brief(found) }, invoiceLines(found, false).slice(0, -2), 'Ha rendben van, futtasd újra ugyanezt, és tedd hozzá: --yes', done)
    })
}
