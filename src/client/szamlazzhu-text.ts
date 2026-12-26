/** How Számlázz.hu documents look in the terminal. */
import type { SzAmounts, SzDocument, SzFeedItem, SzFeedPaid, SzOverview, SzRemote } from './szamlazzhu.js'
import { SZAMLAZZHU_PAGE } from './szamlazzhu.js'
import { clean, cut, table } from './text.js'
import { localDateTime } from './time.js'

export const KIND: Record<string, string> = {
  invoice: 'számla', proforma: 'díjbekérő', delivery_note: 'szállítólevél', prepayment: 'előlegszámla', final: 'végszámla', corrective: 'helyesbítő számla',
  storno: 'sztornó számla', credit: 'jóváíró számla', receipt: 'nyugta', receipt_storno: 'sztornó nyugta',
}
const STATUS: Record<string, string> = {
  pending: 'folyamatban', issued: 'elkészült', refused: 'elutasítva', uncertain: 'bizonytalan', stornoed: 'sztornózva', deleted: 'törölve',
}
export const FEED: Record<string, string> = { outgoing: 'kimenő számla', incoming: 'bejövő számla', bank: 'banki tétel', receipt: 'nyugta' }
export const kindName = (kind: string) => KIND[kind] ?? clean(kind)

export const money = (n: number | null | undefined, currency: string | null) =>
  (n == null ? '–' : `${n.toLocaleString('hu-HU', { maximumFractionDigits: 2 })} ${currency === 'HUF' ? 'Ft' : clean(currency)}`.trim())
const paid = (d: SzDocument) => (d.paidAmount == null ? 'nincs adat' : money(d.paidAmount, d.currency))

export const isUnclear = (d: SzDocument) => d.status === 'uncertain' || d.status === 'pending'

export function overviewLines(o: SzOverview): string[] {
  if (!o.connected) return ['A Számlázz.hu nincs bekötve.', `A bolt tulajdonosa itt kötheti be, a böngészőben: ${SZAMLAZZHU_PAGE}`]
  const s = o.settings
  return [
    'A Számlázz.hu be van kötve.',
    `Rendelések számlázása ezzel a fiókkal: ${o.usedForOrders ? 'igen' : 'nem'}`,
    `Számla-előtag: ${clean(s.invoicePrefix) || '(a fiók alapértelmezettje)'}, nyugta-előtag: ${clean(s.receiptPrefix) || 'nincs megadva'}`,
    `Fizetési határidő: ${s.paymentDays} nap, forma: ${s.eInvoice ? 'e-számla' : 'papíralapú'}, nyelv: ${clean(s.language)}`,
    `Bejövő adatok (pénzügyi adatkapcsolat): ${o.feed.enabled ? 'bekapcsolva' : 'kikapcsolva'}`,
    `Bizonylatok: ${o.counts.documents}`,
    ...(o.counts.uncertain ? [`BIZONYTALAN: ${o.counts.uncertain}. Előbb ezeket rendezd: haszno szamlazzhu list, majd haszno szamlazzhu refresh <id>`] : []),
    `Beállítások: ${SZAMLAZZHU_PAGE}`,
  ]
}

/** Számlázz.hu does this by a setting of the account, on by default. */
export const PROFORMA_WARNING = 'A kifizetett díjbekérőből a Számlázz.hu magától is készíthet számlát. Mielőtt számlát állítasz ki belőle, nézd meg a Számlázz.hu-n, nincs-e már.'
/** Before a payment is recorded on a pro forma. */
export const PROFORMA_PAY_WARNING = 'Ha ezt rögzíted, a Számlázz.hu magától valódi számlát készíthet a díjbekérőből.'

export function listLines({ items, nextCursor }: { items: SzDocument[]; nextCursor: number | null }, more: string): string[] {
  if (!items.length) return ['Nincs ilyen bizonylat.', 'Ha máshol készült: haszno szamlazzhu lookup --number <szám>']
  return [
    ...table(['ID', 'Szám', 'Fajta', 'Állapot', 'Vevő', 'Bruttó', 'Befizetve', 'Kelt', 'Határidő'], items.map((d) => [
      String(d.id), clean(d.number) || '–', kindName(d.kind), STATUS[d.status] ?? clean(d.status), cut(clean(d.buyerName) || '–', 30),
      money(d.gross, d.currency), paid(d), clean(d.issueDate) || '–', clean(d.dueDate) || '–',
    ])),
    // The other states say themselves that something is wrong; „elkészült” does not (two_bills, an e-mail that was not sent).
    ...items.flatMap((d) => (d.status === 'issued' && d.error ? ['', `FIGYELEM, #${d.id}: ${clean(d.error.message)}`] : [])),
    ...(nextCursor ? ['', `Továbbiak: ${more} --cursor ${nextCursor}`] : []),
  ]
}

export const amountLines = (a: SzAmounts, currency: string): string[] => [
  ...table(['Tétel', 'Mennyiség', 'Nettó egységár', 'Áfa', 'Nettó', 'Áfa összege', 'Bruttó'], a.lines.map((l) => [
    cut(clean(l.name), 45), `${l.qty.toLocaleString('hu-HU')} ${clean(l.unit)}`, money(l.unitNet, currency),
    /^\d/.test(l.vat) ? `${clean(l.vat)}%` : clean(l.vat), money(l.net, currency), money(l.vatAmount, currency), money(l.gross, currency),
  ])),
  '', `Nettó: ${money(a.net, currency)}, áfa: ${money(a.vat, currency)}, bruttó: ${money(a.gross, currency)}`,
]

/** Given fields a preview does not show otherwise: what is not seen is not agreed to. */
export function othersLine(fields: Record<string, unknown>, shown: string[]): string[] {
  const rest = Object.entries(fields).filter(([key, value]) => !shown.includes(key) && value != null && value !== false)
    .map(([key, value]) => `${key}: ${clean(cut(key === 'attachments' && Array.isArray(value) ? value.map((a) => (a as { name?: string } | null)?.name).join(', ') : typeof value === 'object' ? JSON.stringify(value) : String(value), 300))}`)
  return rest.length ? ['', 'Még megadva:', ...rest.map((line) => `  ${line}`)] : []
}

/** What was given of the lines beside the columns of the preview. */
export function lineExtras(lines: Record<string, unknown>[], shown: string[]): string[] {
  return lines.flatMap((line, i) => othersLine(line, ['name', 'qty', 'unitPrice', 'vat', ...shown]).slice(2).map((text) => `${i + 1}. tétel, ${text.trim()}`))
}

export function remoteLines(r: SzRemote): string[] {
  return [
    `${kindName(r.kind)} ${clean(r.number)}${r.isTest ? ' (TESZT)' : ''}${r.stornoed ? ', sztornózva' : ''}`,
    ...(r.buyer ? [`Vevő: ${clean(r.buyer.name)}${r.buyer.taxNumber ? `, ${clean(r.buyer.taxNumber)}` : ''}, ${clean(r.buyer.address)}`] : []),
    `Kelt: ${clean(r.issueDate)}${r.deliveryDate ? `, teljesítés: ${clean(r.deliveryDate)}` : ''}${r.dueDate ? `, határidő: ${clean(r.dueDate)}` : ''}, fizetés: ${clean(r.paymentMethod)}`,
    ...(r.orderNumber ? [`Rendelésszám: ${clean(r.orderNumber)}`] : []),
    '', ...amountLines(r, r.currency),
    ...r.payments.map((p) => `Befizetés: ${clean(p.date)}, ${clean(p.method)}, ${money(p.amount, r.currency)}`),
  ]
}

/** What to do about a document that is not simply there. */
export function documentLines(d: SzDocument): string[] {
  const lines = [`#${d.id}  ${kindName(d.kind)}  ${clean(d.number) || '(nincs száma)'}  ${STATUS[d.status] ?? clean(d.status)}${d.isTest ? '  TESZT' : ''}`]
  if (d.error) lines.push(`Hiba: ${clean(d.error.message)}${d.error.code ? ` (${clean(d.error.code)})` : ''}`)
  if (isUnclear(d)) return [...lines, 'NEM BIZTOS, hogy elkészült: a Számlázz.hu nem adott egyértelmű választ. Ne állítsd ki újra és ne kérj új kulcsot, ezt futtasd:', `  haszno szamlazzhu refresh ${d.id}`,
    `Ha így is bizonytalan marad, a tulajdonos nézi meg a Számlázz.hu-n, és itt jelöli, ha nem készült el${d.notMadeFrom ? ` (${localDateTime(new Date(d.notMadeFrom))} után)` : ''}: ${SZAMLAZZHU_PAGE}`]
  for (const r of d.related ?? []) lines.push(`Kapcsolódó: #${r.id} ${kindName(r.kind)} ${clean(r.number) || '(nincs száma)'}, ${STATUS[r.status] ?? clean(r.status)}`)
  if (d.orderId) lines.push(`Haszno-rendelés: ${d.orderId}`)
  if (d.released) lines.push('A tulajdonos szerint nem készült belőle számla.')
  if (d.status === 'refused') return [...lines, 'Biztosan nem készült el. Javítsd, amit a hiba mond, és a javítotthoz kérj új kulcsot az előnézettel.']
  if (d.remote) lines.push('', ...remoteLines(d.remote))
  else lines.push(`Vevő: ${clean(d.buyerName) || '–'}, bruttó: ${money(d.gross, d.currency)}, befizetve: ${paid(d)}, kelt: ${clean(d.issueDate) || '–'}`)
  if (d.idempotencyKey) lines.push(`Kulcs (--key): ${clean(d.idempotencyKey)}`)
  return [...lines, ...(d.number && d.status !== 'deleted' ? ['', `PDF: haszno szamlazzhu pdf ${d.id}`] : [])]
}

export const feedPaidLines = (paid: SzFeedPaid | null | undefined, currency: string | null): string[] => (paid ? [
  ...paid.recorded.map((p) => `Innen rögzítve: ${clean(p.date)}, ${clean(p.method)}, ${money(p.amount, currency)}${p.unclear ? ' (BIZONYTALAN, nézd meg a Számlázz.hu-n)' : ''}`),
  `Még fizetendő: ${paid.receivable === null ? 'nincs adat' : money(paid.receivable, currency)}`,
] : [])

export function feedLines({ items, nextCursor }: { items: SzFeedItem[]; nextCursor: number | null }, more: string): string[] {
  if (!items.length) return ['Nem érkezett ilyen adat.', `A pénzügyi adatkapcsolatot a tulajdonos kapcsolja be: ${SZAMLAZZHU_PAGE}`]
  return [
    ...table(['ID', 'Fajta', 'Szám', 'Partner', 'Dátum', 'Bruttó'], items.map((f) => [
      String(f.id), FEED[f.feed] ?? clean(f.feed), clean(f.number) || '–', cut(clean(f.partner) || '–', 40), clean(f.date) || '–', money(f.gross, f.currency),
    ])),
    ...(nextCursor ? ['', `Továbbiak: ${more} --cursor ${nextCursor}`] : []),
  ]
}
