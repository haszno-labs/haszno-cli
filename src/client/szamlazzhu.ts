/** The Számlázz.hu section of the API (/api/shop/szamlazzhu): the answers, and what is typed or read from a file for a document. */
import { readFileSync } from 'node:fs'
import { failCli } from './cli-error.js'
import { wholeFlag } from './numbers.js'

export const SZAMLAZZHU_API = '/api/shop/szamlazzhu'
export { SZAMLAZZHU_PAGE } from './szamlazzhu-hints.js'

export interface SzDocument {
  id: number; kind: string; status: string; number: string | null; currency: string; net: number | null; gross: number | null; paidAmount: number | null
  buyerName: string | null; issueDate: string | null; dueDate: string | null; orderNumber: string | null; isTest: boolean | null
  error: { code: string | null; message: string } | null; refreshedAt: string | null
  /** The --key it was made with; null when it was made elsewhere. */
  idempotencyKey?: string | null
  related?: { id: number; number: string | null; kind: string; status: string }[]
  /** The Haszno order it belongs to: an invoice that names an order's pro forma gets that order. */
  orderId?: number | null
  /** A pro forma: the owner has said that no invoice was made of it. */
  released?: boolean
  /** From when the owner can say that this unclear document was not made. */
  notMadeFrom?: string | null
  remote?: SzRemote | null
}
export interface SzLine { name: string; qty: number; unit: string; unitNet: number; vat: string; net: number; vatAmount: number; gross: number }
export interface SzAmounts { lines: SzLine[]; net: number; vat: number; gross: number }
export interface SzRemote extends SzAmounts {
  kind: string; number: string; issueDate: string; deliveryDate: string | null; dueDate: string | null; paymentMethod: string; currency: string
  orderNumber: string | null; isTest: boolean; stornoed: boolean | null
  buyer: { name: string; taxNumber: string | null; email: string | null; address: string } | null
  payments: { date: string; method: string; amount: number }[]
}
export interface SzOverview {
  connected: boolean; usedForOrders: boolean
  settings: { eInvoice: boolean; invoicePrefix: string | null; receiptPrefix: string | null; paymentDays: number; language: string }
  feed: { enabled: boolean; lastAt: string | null }
  counts: { documents: number; uncertain: number }
}
export interface SzFeedItem { id: number; feed: string; number: string | null; partner: string | null; date: string | null; currency: string | null; gross: number | null }
/** What was paid of an incoming invoice; `receivable` leaves out the unclear ones. */
export interface SzFeedPaid { recorded: { date: string; method: string; amount: number; unclear: boolean }[]; receivable: number | null }
/** What an incoming invoice still costs after a payment; null: they did not say. */
export interface SzPaid { gross: number | null; receivable: number | null }

/** What issue, receipt and amounts take. The server checks the values; here only what a flag means is decided. */
export interface DocumentFlags {
  file?: string; type?: string; name?: string; zip?: string; city?: string; street?: string; country?: string; taxNumber?: string; email?: string; sendEmail?: boolean
  line?: string[]; net?: boolean; gross?: boolean; payment?: string; paid?: boolean; issueDate?: string; deliveryDate?: string; due?: string; currency?: string
  orderNumber?: string; orderId?: string; prefix?: string; note?: string; proforma?: string; prepayment?: string; corrected?: string; key?: string
  euTaxNumber?: string; showSku?: boolean; template?: string; bank?: string; rate?: string
}
type Json = Record<string, unknown>
const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value)

export function readJsonFile(path: string): Json {
  let text: string
  try {
    text = readFileSync(path === '-' ? 0 : path, 'utf8')
  } catch {
    return failCli(`Nem olvasható: ${path === '-' ? 'szabványos bemenet' : path}`, 2)
  }
  try {
    const value: unknown = JSON.parse(text)
    if (isObject(value)) return value
  } catch { /* said below */ }
  return failCli('A fájl nem érvényes JSON-objektum.', 2)
}

/** Strict: "25.000" is no 25, and "25,5" is no number of JavaScript. */
export function amountOf(text: string | undefined, what: string): number {
  if (!/^-?\d+(?:\.\d+)?$/.test(text?.trim() ?? '')) return failCli(`Érvénytelen ${what}: "${text ?? ''}". Számot adj meg, ezres elválasztó nélkül, tizedesponttal, például 1990 vagy 12.5.`, 2)
  // "25.000" is far more likely twenty-five thousand than twenty-five.
  if (/^-?[1-9]\d{0,2}\.\d{3}$/.test(text!.trim())) return failCli(`Nem egyértelmű ${what}: "${text}". Ha ezres: ${text!.trim().replace('.', '')}, ha tört: a --file JSON-ban add meg.`, 2)
  return Number(text)
}

/** 392.150 is an ordinary rate, so three decimals are no thousands here. */
function rateOf(text: string): number {
  const rate = /^\d+(?:\.\d+)?$/.test(text.trim()) ? Number(text) : 0
  return rate > 0 ? rate : failCli(`Érvénytelen --rate: "${text}". Számot adj meg tizedesponttal, például 392.15.`, 2)
}

/** "Megnevezés;mennyiség;egységár;áfa[;egység]". The name may hold a semicolon only in a JSON file. */
export function lineOf(text: string): Json {
  const [name, qty, price, vat, unit, ...rest] = text.split(';').map((part) => part.trim())
  if (!name || !vat || rest.length) return failCli(`Érvénytelen --line: "${text}". Így add meg: "Megnevezés;mennyiség;egységár;áfa", például "Póló;2;4990;27".`, 2)
  return { name, qty: amountOf(qty, 'mennyiség'), unitPrice: amountOf(price, 'egységár'), vat: vat.replace(/\s*%$/, ''), ...(unit && { unit }) }
}

export const given = (values: Json): Json => Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined))

/** The document from the file, with the flags on top of it. `receipt`: it has no buyer. */
export function documentOf(flags: DocumentFlags, { receipt = false } = {}): { document: Json; key?: string } {
  const { idempotencyKey, ...file } = flags.file ? readJsonFile(flags.file) : {}
  if (flags.net && flags.gross) failCli('A --net és a --gross közül csak az egyiket add meg.', 2)
  const buyer = given({
    name: flags.name, country: flags.country, zip: flags.zip, city: flags.city, street: flags.street, taxNumber: flags.taxNumber, euTaxNumber: flags.euTaxNumber,
    email: flags.email, sendEmail: flags.sendEmail,
  })
  const exchange = given({ bank: flags.bank, rate: flags.rate === undefined ? undefined : rateOf(flags.rate) })
  const document: Json = {
    ...file,
    ...given({
      type: flags.type, lines: flags.line?.length ? flags.line.map(lineOf) : undefined, pricesAre: flags.net ? 'net' : flags.gross ? 'gross' : undefined,
      paymentMethod: flags.payment, paid: flags.paid, issueDate: flags.issueDate, deliveryDate: flags.deliveryDate, dueDate: flags.due, currency: flags.currency,
      orderNumber: flags.orderNumber, orderId: flags.orderId === undefined ? undefined : wholeFlag(flags.orderId, '--order-id'), prefix: flags.prefix, note: flags.note,
      proformaNumber: flags.proforma, prepaymentNumber: flags.prepayment, correctedNumber: flags.corrected, showSku: flags.showSku, template: flags.template,
    }),
    ...(Object.keys(exchange).length ? { exchange: { ...(isObject(file.exchange) ? file.exchange : {}), ...exchange } } : {}),
    ...(Object.keys(buyer).length && !receipt ? { buyer: { ...(isObject(file.buyer) ? file.buyer : {}), ...buyer } } : {}),
  }
  const own = isObject(document.buyer) ? document.buyer : {}
  const missing = [
    ...(receipt ? [] : (['name', 'zip', 'city', 'street'] as const).filter((field) => !own[field]).map((field) => `--${field}`)),
    ...(Array.isArray(document.lines) && document.lines.length ? [] : ['--line']),
    // Net or gross is never guessed: it is the difference of the VAT.
    ...(document.pricesAre || receipt ? [] : ['--net vagy --gross']),
    ...(document.paymentMethod ? [] : ['--payment']),
  ]
  if (missing.length) failCli(`Hiányzik: ${missing.join(', ')} (vagy ugyanez a --file JSON-ban).`, 2)
  const key = flags.key ?? (typeof idempotencyKey === 'string' ? idempotencyKey : undefined)
  if (key !== undefined && !/^[\w-]{8,80}$/.test(key)) failCli('Érvénytelen --key: 8–80 betű, szám, kötőjel vagy aláhúzás.', 2)
  return { document, ...(key && { key }) }
}

/** Half away from zero; 1.005 must give 1.01 although it is stored as 1.00499… */
const roundTo = (value: number, digits: number) => (Math.sign(value) * Math.round(Number((Math.abs(value) * 10 ** digits).toPrecision(15)))) / 10 ** digits

/** The total by the server's rules, which has no preview of a receipt: in forints each line's gross is whole. */
export function receiptGross(document: Json): number {
  const forint = (document.currency ?? 'HUF') === 'HUF'
  return roundTo((document.lines as Json[]).reduce((sum, { qty, unitPrice, vat }) => {
    const price = Number(qty) * Number(unitPrice)
    const rate = document.pricesAre === 'net' ? Number(vat) || 0 : 0
    if (forint) return sum + roundTo(price * (1 + rate / 100), 0)
    const net = roundTo(price, 2)
    return sum + net + roundTo((net * rate) / 100, 2)
  }, 0), 2)
}
