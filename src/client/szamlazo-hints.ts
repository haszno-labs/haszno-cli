/** What to do about the refusals of the Haszno számlázó. Without imports, like szamlazzhu-hints.ts. */
export const SZAMLAZO_PAGE = 'https://haszno.com/app/fejlesztoknek/szamlazo'
const SETTINGS = `${SZAMLAZO_PAGE}?resz=beallitasok`
const ASK_VAT = 'Ne írd át az áfakulcsot csak azért, hogy átmenjen: kérdezd meg a tulajdonost.'

const HINTS: Record<string, string> = {
  szamlazo_no_seller: `A tulajdonos itt adhatja meg, a böngészőben: ${SETTINGS}`,
  szamlazo_no_credentials: `A NAV technikai felhasználót a tulajdonos itt adhatja meg, a böngészőben: ${SETTINGS}`,
  szamlazo_nav_credentials: `A tulajdonos itt ellenőrizheti a NAV-hozzáférést: ${SETTINGS}`,
  szamlazo_live_off: 'Most csak tesztszámla készülhet (kiállításnál: --env test). Az nem érvényes számla, vevőnek ne add oda.',
  szamlazo_not_found: 'Az azonosítók: haszno szamlazo list (nem a számla száma)',
  szamlazo_order_invoiced: 'Ne hagyd el az --order-id kapcsolót, hogy átmenjen: a rendelés kétszer lenne számlázva. Keresd meg a számláját.',
  szamlazo_key_conflict: 'Nézd meg, elkészült-e a korábbi számla: haszno szamlazo list. Új kulcs csak egy valóban másik számlához kell: futtasd --key és --yes nélkül.',
  szamlazo_other_environment: `A teszt és az éles mód között a tulajdonos vált, itt: ${SETTINGS}. Állapot: haszno szamlazo status`,
  szamlazo_environment_required: 'Add meg: --env test vagy --env live',
  szamlazo_test_key: 'Tesztkulccsal: --env sandbox',
  szamlazo_test_key_only: 'A sandbox mód és a --simulate csak tesztkulccsal megy. Rendes kulccsal --env test vagy --env live kell.',
  szamlazo_vat_aam_only: ASK_VAT,
  szamlazo_vat_no_aam: ASK_VAT,
  szamlazo_vat_group: 'Ne írd át az adószámot, hogy átmenjen: ezt a számlát másik számlázóval kell kiállítani.',
}

export const szamlazoHint = (code: string | undefined): string | undefined => (code && Object.hasOwn(HINTS, code) ? HINTS[code] : undefined)
