/** The Haszno számlázó of the API (/api/shop/szamlazo): the answers, how they look, and what is typed or read from a file for an invoice. */
import { failCli } from './cli-error.js'
import { wholeFlag } from './numbers.js'
import { SZAMLAZO_PAGE } from './szamlazo-hints.js'
import { given, lineOf, readJsonFile } from './szamlazzhu.js'
import { money } from './szamlazzhu-text.js'
import { clean, cut, table } from './text.js'

export const SZAMLAZO_API = '/api/shop/szamlazo'

type Json = Record<string, unknown>
interface Address { zip: string; city: string; street: string }
interface Seller { name: string; taxNumber: string }
export interface HzOverview {
  /** sandbox: signed in with a test key; then only `seller` stands beside it. */
  environment: 'test' | 'live' | 'sandbox'; liveAvailable?: boolean; seller: Seller | null; sellerIsMadeUp?: boolean; defaultDueDays: number
  nav?: Record<'test' | 'live', { saved: boolean }>; waiting?: number; rejected?: number
}
export interface HzAmounts {
  lines: { name: string; unit: string; qty: number; unitNet: number; vat: string; net: number; vatAmount: number; gross: number }[]
  totals: { net: number; vat: number; gross: number }
}
export interface HzInvoice {
  id: number; number: string; kind: 'normal' | 'storno'; environment: string; issueDate: string; buyerName: string; grossHuf: number; orderId: number | null
  nav: { status: string; messages: { level: string; code: string; text: string }[] }; related: { id: number; number: string } | null
  snapshot?: HzAmounts & { seller: Seller; buyer: { name: string; taxNumber?: string; address: Address }; deliveryDate: string; dueDate: string; paymentMethod: string; paid: boolean; note: string | null }
}
export interface InvoiceFlags {
  file?: string; name?: string; zip?: string; city?: string; street?: string; taxNumber?: string; other?: boolean; email?: string; line?: string[]; net?: boolean; gross?: boolean
  payment?: string; paid?: boolean; deliveryDate?: string; due?: string; note?: string; orderId?: string; env?: string; simulate?: string; key?: string
}

export const PAYMENT: Record<string, string> = { transfer: 'átutalás', card: 'bankkártya', cash: 'készpénz', cod: 'utánvét', other: 'egyéb' }
export const SIMULATE = ['accepted', 'warning', 'rejected', 'unavailable']
const MODE: Record<string, string> = { test: 'TESZT', live: 'éles', sandbox: 'PRÓBA (tesztkulcs)' }
const NAV: Record<string, string> = {
  queued: 'beküldésre vár', uncertain: 'a NAV nem válaszolt időben', submitted: 'a NAV feldolgozza', accepted: 'elfogadva', warning: 'elfogadva, megjegyzéssel',
  rejected: 'ELUTASÍTVA', no_credentials: 'nincs NAV-hozzáférés',
}
export const modeName = (environment: string) => MODE[environment] ?? clean(environment)
export const NOT_VALID = 'Ez nem érvényes számla, vevőnek ne add oda.'
export const TEST_ONLY = 'Éles számla a Haszno számlázóval még nem állítható ki, csak tesztszámla.'

/** The invoice from the file, with the flags on top of it. */
export function invoiceOf(flags: InvoiceFlags): { invoice: Json; environment?: string; simulate?: string; key?: string } {
  const { idempotencyKey, environment: fileEnv, simulate: fileSimulate, ...file } = flags.file ? readJsonFile(flags.file) : {}
  if (flags.net && flags.gross) failCli('A --net és a --gross közül csak az egyiket add meg.', 2)
  if (flags.other && flags.taxNumber) failCli('A --other adószám nélküli szervezet: a --tax-number mellől hagyd el.', 2)
  const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value)
  const fileBuyer = isObject(file.buyer) ? file.buyer : {}
  const buyer: Json = {
    ...fileBuyer,
    ...given({ name: flags.name, taxNumber: flags.taxNumber, email: flags.email }),
    kind: flags.other ? 'other' : flags.taxNumber ? 'company' : fileBuyer.kind ?? (fileBuyer.taxNumber ? 'company' : 'private'),
    address: { ...(isObject(fileBuyer.address) ? fileBuyer.address : {}), ...given({ zip: flags.zip, city: flags.city, street: flags.street }) },
  }
  if (flags.other) delete buyer.taxNumber
  const invoice: Json = {
    ...file, buyer,
    ...given({
      lines: flags.line?.length ? flags.line.map(lineOf) : undefined, pricesAre: flags.net ? 'net' : flags.gross ? 'gross' : undefined,
      paymentMethod: flags.payment, paid: flags.paid, deliveryDate: flags.deliveryDate, dueDate: flags.due, note: flags.note,
      orderId: flags.orderId === undefined ? undefined : wholeFlag(flags.orderId, '--order-id'),
    }),
  }
  const address = buyer.address as Json
  const missing = [
    ...(buyer.name ? [] : ['--name']), ...(['zip', 'city', 'street'] as const).filter((field) => !address[field]).map((field) => `--${field}`),
    ...(Array.isArray(invoice.lines) && invoice.lines.length ? [] : ['--line']),
    // Net or gross is never guessed: it is the difference of the VAT.
    ...(invoice.pricesAre ? [] : ['--net vagy --gross']), ...(invoice.paymentMethod ? [] : ['--payment']), ...(invoice.deliveryDate ? [] : ['--delivery-date']),
  ]
  if (missing.length) failCli(`Hiányzik: ${missing.join(', ')} (vagy ugyanez a --file JSON-ban).`, 2)
  const text = (value: unknown) => (typeof value === 'string' ? value : undefined)
  const key = flags.key ?? text(idempotencyKey)
  return { invoice, ...given({ environment: flags.env ?? text(fileEnv), simulate: flags.simulate ?? text(fileSimulate), key }) }
}

export function overviewLines(o: HzOverview): string[] {
  const seller = o.seller ? `${clean(o.seller.name)}, ${clean(o.seller.taxNumber)}` : 'nincs megadva'
  if (o.environment === 'sandbox') return ['Tesztkulccsal vagy bejelentkezve: a számlák kitaláltak, a NAV-hoz semmi nem jut el.', `Eladó: ${seller}${o.sellerIsMadeUp ? ' (kitalált)' : ''}`]
  return [
    `Haszno számlázó, mód: ${modeName(o.environment)}`,
    ...(o.liveAvailable ? [] : [`${TEST_ONLY} ${NOT_VALID}`]),
    `Eladó: ${seller}`,
    `NAV-hozzáférés: ${o.nav?.[o.environment]?.saved ? 'megadva' : 'nincs megadva'}`,
    `NAV-válaszra vár: ${o.waiting ?? 0}, elutasítva: ${o.rejected ?? 0}`,
    `Fizetési határidő: ${o.defaultDueDays} nap`,
    `Beállítások (a tulajdonosnak, a böngészőben): ${SZAMLAZO_PAGE}?resz=beallitasok`,
  ]
}

export function listLines({ items, nextCursor }: { items: HzInvoice[]; nextCursor: number | null }): string[] {
  if (!items.length) return ['Nincs ilyen számla.']
  return [
    ...table(['ID', 'Szám', 'Kelt', 'Vevő', 'Bruttó', 'NAV', 'Kapcsolódó'], items.map((i) => [
      String(i.id), clean(i.number), clean(i.issueDate), cut(clean(i.buyerName) || '–', 30), money(i.grossHuf, 'HUF'), NAV[i.nav.status] ?? clean(i.nav.status),
      i.related ? `${i.kind === 'storno' ? 'ezt sztornózza' : 'sztornózva'}: ${clean(i.related.number)}` : '–',
    ])),
    ...(nextCursor ? ['', `Továbbiak: ugyanez a parancs --cursor ${nextCursor}`] : []),
  ]
}

export const amountLines = ({ lines, totals }: HzAmounts): string[] => [
  ...table(['Tétel', 'Mennyiség', 'Nettó egységár', 'Áfa', 'Nettó', 'Áfa összege', 'Bruttó'], lines.map((l) => [
    cut(clean(l.name), 45), `${l.qty.toLocaleString('hu-HU')} ${clean(l.unit)}`, money(l.unitNet, 'HUF'), /^\d/.test(l.vat) ? `${clean(l.vat)}%` : clean(l.vat), money(l.net, 'HUF'), money(l.vatAmount, 'HUF'), money(l.gross, 'HUF'),
  ])),
  '', `Nettó: ${money(totals.net, 'HUF')}, áfa: ${money(totals.vat, 'HUF')}, bruttó: ${money(totals.gross, 'HUF')}`,
]

export const buyerLine = (buyer: { name: string; taxNumber?: string; address: Address }) =>
  `Vevő: ${clean(buyer.name)}, ${clean(buyer.address.zip)} ${clean(buyer.address.city)}, ${clean(buyer.address.street)}${buyer.taxNumber ? `, adószám: ${clean(buyer.taxNumber)}` : ''}`

/** `whole`: with the buyer and the lines. */
export function invoiceLines(i: HzInvoice, whole = true): string[] {
  const { snapshot: s, nav } = i
  return [
    `#${i.id}  ${i.kind === 'storno' ? 'sztornó számla' : 'számla'}  ${clean(i.number)}  ${money(i.grossHuf, 'HUF')}  ${modeName(i.environment)}`,
    ...(i.environment === 'live' ? [] : [NOT_VALID]),
    ...(i.related ? [i.kind === 'storno' ? `Ezt sztornózza: #${i.related.id} ${clean(i.related.number)}` : `Sztornózva: #${i.related.id} ${clean(i.related.number)}`] : []),
    `NAV: ${NAV[nav.status] ?? clean(nav.status)}`,
    ...nav.messages.map((m) => `  ${clean(m.code)}: ${clean(m.text)}`),
    ...(nav.status === 'rejected' ? [`A számla kiállítva marad, ne állítsd ki újra. Ha a hiba oka megszűnt: haszno szamlazo report ${i.id} --yes`] : []),
    ...(nav.status === 'no_credentials' ? [`A NAV-hozzáférést a tulajdonos adja meg: ${SZAMLAZO_PAGE}?resz=beallitasok`] : []),
    ...(whole && s ? [
      '', `Eladó: ${clean(s.seller.name)}, ${clean(s.seller.taxNumber)}`, buyerLine(s.buyer),
      `Kelt: ${clean(i.issueDate)}, teljesítés: ${clean(s.deliveryDate)}, határidő: ${clean(s.dueDate)}, fizetés: ${PAYMENT[s.paymentMethod] ?? clean(s.paymentMethod)}${s.paid ? ', kifizetve' : ''}`,
      ...(i.orderId ? [`Haszno-rendelés: ${i.orderId}`] : []), ...(s.note ? [`Megjegyzés: ${clean(s.note)}`] : []), '', ...amountLines(s),
    ] : []),
    '', `PDF: haszno szamlazo pdf ${i.id}`,
  ]
}
