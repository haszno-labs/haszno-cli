/** The file of a stocktake: a code (barcode or SKU) and a quantity in each row. */
import { parseWhole } from './numbers.js'

export const MAX_PIECES = 1_000_000

const CODE = /^(?:(?:vonal|ean|termek|cikk|aru)?kod(?:ja)?|cikkszama?|ean(?:13|8)?|gtin(?:13|14)?|upc|(?:bar|item|product|ean)?code|sku(?:kod)?)$/
const UNIT = '(?:darab(?:szam)?|mennyiseg|keszlet)?(?:db)?'
/** Says by itself that somebody counted it. */
const COUNTED = new RegExp(`^(?:leltar(?:darab(?:szam)?|mennyiseg)?(?:db)?|(?:leltarozott|(?:meg)?(?:szamolt|szamlalt|talalt)|tenyleges|valos|polcon)${UNIT}|(?:counted|actual|found)(?:quantity|qty|stock)?|(?:quantity|qty|stock)counted|count)$`)
/** On a count sheet these can be what the books say, not what was counted. */
const BOOK = /^(?:(?:raktar|bolti|leltari?|nyilvantartott|konyv(?:szerinti)?)?keszlet(?:darab(?:szam)?|mennyiseg)?(?:db)?|(?:book)?stock(?:quantity|qty)?)$/
/** Says by itself that nobody counted it. */
const BOOKED = /^(?:nyilvantartott|konyv|book)/
const PLAIN = /^(?:mennyiseg(?:db)?|darab(?:szam)?(?:db)?|db|quantity|qty|pieces|pcs)$/
const isQuantity = (name: string) => COUNTED.test(name) || BOOK.test(name) || PLAIN.test(name)
/** Surely no code. */
const OTHER = /price|netto|brutto|osszeg|(?<!lelt|rakt)ar(?:ft|huf|eur)?$|nev$|name$|megnevezes|sorszam|suly|weight/
const plain = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '')

function cells(line: string, separator: string): string[] {
  const row: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!
    if (quoted) {
      if (c !== '"') cell += c
      else if (line[i + 1] === '"') cell += line[++i]
      else quoted = false
    } else if (c === '"' && !cell.trim()) { quoted = true; cell = '' } else if (c === separator) { row.push(cell.trim()); cell = '' } else cell += c
  }
  return [...row, cell.trim()]
}

/** Code → pieces; a code in several rows is added up (`repeated`). Throws with the number of the row that is wrong. */
export function parseStockFile(text: string): { counted: Map<string, number>; repeated: string[]; columns?: { code: string; pieces: string } } {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n|\r/).map((line, i) => ({ line, no: i + 1 })).filter(({ line }) => line.trim())
  if (!lines.length) throw new Error('A fájl üres.')
  const first = lines[0]!.line
  const separator = [';', '\t', ','].find((s) => first.includes(s))
  if (!separator) throw new Error('Nem találtunk oszlopelválasztót az első sorban. Soronként egy kód és egy darabszám kell, például: 5991234567890;12')
  // A spreadsheet saves its empty rows and last columns too.
  const table = lines.map(({ line, no }) => ({ row: cells(line, separator), no })).filter(({ row }) => row.some(Boolean))
  if (!table.length) throw new Error('A fájl üres.')
  const width = Math.max(2, ...table.map(({ row }) => row.reduce((last, cell, at) => (cell ? at + 1 : last), 0)))
  const titles = Array.from({ length: Math.min(width, Math.max(table[0]!.row.length, 2)) }, (_, at) => table[0]!.row[at] ?? '')
  const header = titles.map(plain)
  let columns: { code: string; pieces: string } | undefined
  const heading = () => {
    columns = { code: titles[code]!, pieces: titles[quantity]! }
    table.shift()
  }
  const column = (names: (name: string) => boolean, what: string): number => {
    let found = header.flatMap((name, i) => (names(name) ? [i] : []))
    // The usual count sheet: what the books say beside what was counted.
    const counted = found.filter((i) => COUNTED.test(header[i]!))
    if (counted.length === 1 && found.every((i) => i === counted[0] || BOOK.test(header[i]!))) found = counted
    // Taking the wrong one would write wrong numbers into the shop.
    if (found.length > 1) throw new Error(`Több oszlop is lehet a ${what}: ${found.map((i) => header[i]).join(', ')}. Csak egyet hagyj meg a fájlban.`)
    return found[0] ?? -1
  }
  let [code, quantity] = [column((name) => CODE.test(name), 'kód'), column(isQuantity, 'darabszám')]
  if (quantity >= 0 && BOOKED.test(header[quantity]!)) throw new Error(`A(z) „${titles[quantity]}” oszlop a nyilvántartott készlet, nem a megszámolt darab. A megszámolt darabok oszlopának adj „darab” vagy „számolt” nevet.`)
  if (code >= 0 && quantity >= 0) {
    if (header.length > 2 && BOOK.test(header[quantity]!)) throw new Error(`Nem látszik, hogy a(z) „${titles[quantity]}” oszlop a megszámolt darab vagy a nyilvántartott készlet. A megszámolt darabok oszlopának adj „darab” vagy „számolt” nevet, vagy hagyj csak két oszlopot a fájlban.`)
    heading()
  }
  else if (header.length === 2 && (code >= 0 || quantity >= 0)) {
    const other = header[code >= 0 ? 1 - code : 1 - quantity]!
    if (/^\d*$/.test(other)) throw new Error('Nem dönthető el, hogy az első sor fejléc-e. Adj mindkét oszlopnak nevet, például: cikkszám;darab')
    // Whatever else it is (a price, a weight, a minimum), it must not be written into the stock.
    if (code >= 0) throw new Error(`Nem látszik, hogy a(z) „${titles[1 - code]}” oszlop a megszámolt darab. Ha az, nevezd át erre: darab`)
    if (OTHER.test(other) || isQuantity(other)) throw new Error('A fejlécből nem látszik, melyik oszlop a kód. Két ilyen oszlop kell, például: cikkszám;darab')
    code = 1 - quantity
    heading()
  } else if (header.length === 2) {
    ;[code, quantity] = [0, 1]
    // Two words without any digit are a heading of another wording; anything else is a row, and a wrong one is named below.
    if (header[1] && !/\d/.test(header.join(''))) throw new Error('A fejlécből nem látszik, melyik oszlop a kód és melyik a darabszám. Két ilyen oszlop kell, például: cikkszám;darab')
  } else throw new Error('Kettőnél több oszlop esetén fejléc kell, amelyből látszik, melyik a kód (vonalkód, ean, sku, cikkszám) és melyik a darabszám (darab, mennyiség, számolt).')

  const counted = new Map<string, number>()
  const repeated = new Set<string>()
  for (const { row, no } of table) {
    const [key, typed] = [row[code] ?? '', row[quantity] ?? '']
    if (!key) throw new Error(`${no}. sor: hiányzik a kód.`)
    // A spreadsheet has rounded this barcode: the real one cannot be known.
    if (/^\d(?:[.,]\d+)?E\+\d+$/i.test(key)) throw new Error(`${no}. sor: a táblázatkezelő elrontotta a vonalkódot (${key}). Állítsd az oszlopot szöveg formátumúra, és mentsd újra a fájlt.`)
    if (key.length > 64) throw new Error(`${no}. sor: a kód legfeljebb 64 karakter lehet.`)
    const pieces = parseWhole(typed)
    if (!(pieces <= MAX_PIECES)) throw new Error(`${no}. sor: érvénytelen darabszám: "${typed}". 0 és ${MAX_PIECES} közötti egész szám kell, elválasztó nélkül.`)
    if (counted.has(key)) repeated.add(key)
    const sum = (counted.get(key) ?? 0) + pieces
    if (sum > MAX_PIECES) throw new Error(`${no}. sor: ebből a kódból összesen több mint ${MAX_PIECES} darab van a fájlban.`)
    counted.set(key, sum)
  }
  if (!counted.size) throw new Error('A fájlban csak fejléc van.')
  return { counted, repeated: [...repeated], ...(columns && { columns }) }
}
