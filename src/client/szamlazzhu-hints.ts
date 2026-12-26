/** What to do about the refusals of the Számlázz.hu section. Here, without imports, because cli-error.ts puts them before its general hints. */
export const SZAMLAZZHU_PAGE = 'https://haszno.com/app/fejlesztoknek/szamlazzhu'

const HINTS: Record<string, string> = {
  szamlazzhu_no_key: `A tulajdonos itt kötheti be, a böngészőben: ${SZAMLAZZHU_PAGE}`,
  szamlazzhu_key_refused: `A tulajdonos itt ellenőrizheti az Agent kulcsot: ${SZAMLAZZHU_PAGE}`,
  szamlazzhu_not_found: 'Az azonosítók: haszno szamlazzhu list (nem a bizonylat száma)',
  szamlazzhu_not_found_there: 'Ellenőrizd a számot. Nyugtához tedd hozzá: --receipt',
  szamlazzhu_order_invoiced: 'Keresd meg: haszno szamlazzhu list --q <rendelésszám>',
  szamlazzhu_not_issued: 'Előbb: haszno szamlazzhu refresh <id>',
  szamlazzhu_proforma_unclear: `A kifizetett díjbekérőből a Számlázz.hu magától is készíthet számlát. Ne hagyd el a rendelést, hogy átmenjen: a tulajdonos nézi meg a Számlázz.hu-n, és a díjbekérőnél jelöli itt: ${SZAMLAZZHU_PAGE}`,
  szamlazzhu_overpaid: 'Nem rögzítettünk semmit. Nézd meg, mi van már rögzítve: haszno szamlazzhu feed show <id>. Csak akkor tedd hozzá, hogy --allow-overpay, ha ez biztosan egy további befizetés.',
  szamlazzhu_other_account: `Ne állítsd ki újra a mostani kulccsal. A korábbi Agent kulcsot a tulajdonos mentheti el újra itt: ${SZAMLAZZHU_PAGE}`,
  szamlazzhu_exchange_missing: 'Add meg: --bank MNB (az aktuális árfolyam), vagy --bank <bank> --rate <árfolyam>',
  szamlazzhu_receipt_rate: 'Nyugtánál mindkettő kell: --bank <bank> --rate <árfolyam>',
  szamlazzhu_key_conflict: 'Ha ez egy másik bizonylat, futtasd --yes nélkül, és használd az új kulcsot.',
}

/** The refusals that name another document. */
const NAMED: Record<string, (id: number) => string> = {
  szamlazzhu_busy: (id) => `Egy korábbi sztornó nincs elintézve. Azt frissítsd, ne az eredetit: haszno szamlazzhu refresh ${id}. Másik sztornót ne indíts. Ha bizonytalan marad, a tulajdonos rendezi itt: ${SZAMLAZZHU_PAGE}`,
  szamlazzhu_proforma_unclear: (id) => `${HINTS.szamlazzhu_proforma_unclear} A díjbekérő azonosítója: ${id}`,
  szamlazzhu_too_many_attempts: (id) => `Lehet, hogy elkészült, ezért ne állíts ki újat. A tulajdonos nézi meg a Számlázz.hu-n, és ha nincs ott, itt jelöli, hogy nem készült el (a bizonylat azonosítója: ${id}): ${SZAMLAZZHU_PAGE}`,
}

export const szamlazzhuHint = (code: string | undefined, documentId?: number): string | undefined =>
  !code ? undefined : documentId !== undefined && Object.hasOwn(NAMED, code) ? NAMED[code]!(documentId) : Object.hasOwn(HINTS, code) ? HINTS[code] : undefined
