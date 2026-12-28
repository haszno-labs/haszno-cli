/** The file of a stocktake: a code (barcode or SKU) and a quantity in each row. */
import { parseWhole } from './numbers.js'

export const MAX_PIECES = 1_000_000

const CODE = /^(?:(?:vonal|ean|termek|cikk|aru)?kod(?:ja)?|cikkszama?|ean(?:13|8)?|gtin(?:13|14)?|upc|(?:bar|item|product|ean)?code|sku(?:kod)?)$/
const QUANTITY = /^(?:(?:mennyiseg|(?:raktar|tenyleges|bolti)?keszlet|leltar(?:ozott)?|(?:meg)?szamolt|tenyleges)(?:darab(?:szam)?|mennyiseg)?(?:db)?|darab(?:szam)?|db|quantity|qty|(?:stock|counted)?(?:quantity|qty)|stock|count|counted|pieces|pcs)$/
/** Surely no pieces: a price written into the stock would be the worst reading of a file. */
const OTHER = /price|netto|brutto|osszeg|^(?:\w*i)?ar(?:ft|huf)?$|nev$|name$|megnevezes/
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
export function parseStockFile(text: string): { counted: Map<string, number>; repeated: string[] } {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n|\r/).map((line, i) => ({ line, no: i + 1 })).filter(({ line }) => line.trim())
  if (!lines.length) throw new Error('A fájl üres.')
  const first = lines[0]!.line
  const separator = [';', '\t', ','].find((s) => first.includes(s))
  if (!separator) throw new Error('Nem találtunk oszlopelválasztót az első sorban. Soronként egy kód és egy darabszám kell, például: 5991234567890;12')
  const header = cells(first, separator).map(plain)
  const column = (names: RegExp, what: string): number => {
    const found = header.flatMap((name, i) => (names.test(name) ? [i] : []))
    // Taking the wrong one would write wrong numbers into the shop.
    if (found.length > 1) throw new Error(`Több oszlop is lehet a ${what}: ${found.map((i) => header[i]).join(', ')}. Csak egyet hagyj meg a fájlban.`)
    return found[0] ?? -1
  }
  let [code, quantity] = [column(CODE, 'kód'), column(QUANTITY, 'darabszám')]
  if (code >= 0 && quantity >= 0) lines.shift()
  else if (header.length === 2 && (code >= 0 || quantity >= 0)) {
    const other = header[code >= 0 ? 1 - code : 1 - quantity]!
    if (/^\d*$/.test(other)) throw new Error('Nem dönthető el, hogy az első sor fejléc-e. Adj mindkét oszlopnak nevet, például: cikkszám;darab')
    if (OTHER.test(other)) throw new Error(`A fejlécből nem látszik, melyik oszlop a ${code >= 0 ? 'darabszám' : 'kód'}. Két ilyen oszlop kell, például: cikkszám;darab`)
    if (code >= 0) quantity = 1 - code
    else code = 1 - quantity
    lines.shift()
  } else if (header.length === 2) {
    ;[code, quantity] = [0, 1]
    if (header.some((name) => OTHER.test(name))) throw new Error('A fejlécből nem látszik, melyik oszlop a kód és melyik a darabszám. Két ilyen oszlop kell, például: cikkszám;darab')
    // Two words without any digit are a heading of another wording; anything else is a row, and a wrong one is named below.
    if (header[1] && !/\d/.test(header.join(''))) lines.shift()
  } else throw new Error('Kettőnél több oszlop esetén fejléc kell, amelyből látszik, melyik a kód (vonalkód, ean, sku, cikkszám) és melyik a darabszám (darab, mennyiség, számolt).')

  const counted = new Map<string, number>()
  const repeated = new Set<string>()
  for (const { line, no } of lines) {
    const row = cells(line, separator)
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
  return { counted, repeated: [...repeated] }
}
