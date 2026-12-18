/**
 * CLI commands — álláshirdetések cégként.
 *
 * Command group: haszno jobs
 *
 *   haszno jobs post          Álláshirdetés feladása (cég kereskedő profillal)
 *   haszno jobs list          Saját álláshirdetések
 *   haszno jobs edit <id>     Álláshirdetés szerkesztése
 *   haszno jobs close <id>    Álláshirdetés lezárása (szüneteltetés)
 *   haszno jobs reopen <id>   Álláshirdetés újranyitása
 *   haszno jobs fields        Megengedett értékek (offline)
 *
 * A job ad is a normal marketplace ad: category `szolgaltatas`, subcategory `allas`.
 */

import { createInterface } from 'node:readline'
import type { Command } from 'commander'
import { exitCli, failCli } from '../client/cli-error.js'
import type { ShopAdPostBody, ShopHasznoClient, ShopMyAd } from '../client/shop.js'
import { handleError, printJson } from './account.js'

const CATEGORY = 'szolgaltatas'
const SUBCATEGORY = 'allas'
const AD_URL = 'https://haszno.com/hirdetes/'

type Enum = Record<string, string>

const FIELDS: Record<string, { label: string; values: Enum }> = {
  szakterulet: {
    label: 'Szakterület (--field)',
    values: {
      it: 'IT', ertekesites: 'Értékesítés', ugyfelszolgalat: 'Ügyfélszolgálat', adminisztracio: 'Adminisztráció',
      penzugy: 'Pénzügy', marketing: 'Marketing', vendeglatas: 'Vendéglátás', epitoipar: 'Építőipar',
      gyartas: 'Gyártás', logisztika: 'Logisztika', egeszsegugy: 'Egészségügy', oktatas: 'Oktatás',
      mezogazdasag: 'Mezőgazdaság', szepsegipar: 'Szépségipar', egyeb: 'Egyéb',
    },
  },
  foglalkoztatas: {
    label: 'Foglalkoztatás (--employment)',
    values: {
      teljes: 'Teljes munkaidő', resz: 'Részmunkaidő', diak: 'Diákmunka', alkalmi: 'Alkalmi',
      vallalkozo: 'Vállalkozói', gyakornok: 'Gyakornok',
    },
  },
  munkavegzes: {
    label: 'Munkavégzés helye (--workplace)',
    values: { helyszini: 'Helyszíni', hibrid: 'Hibrid', tavmunka: 'Távmunka' },
  },
  tapasztalat: {
    label: 'Tapasztalat (--experience)',
    values: { palyakezdo: 'Pályakezdő', '1_3': '1–3 év', '3_5': '3–5 év', '5_plusz': '5+ év' },
  },
  ber_idoszak: {
    label: 'Bér időszaka (--salary-period)',
    values: { ora: 'Óránként', nap: 'Naponta', ho: 'Havonta', projekt: 'Projektenként' },
  },
  ber_tipus: {
    label: 'Bér típusa (--salary-type)',
    values: { brutto: 'Bruttó', netto: 'Nettó' },
  },
}

interface JobOpts {
  title?: string
  description?: string
  field?: string
  employment?: string
  workplace?: string
  experience?: string
  salary?: string
  salaryPeriod?: string
  salaryType?: string
  headcount?: string
  county?: string
  city?: string
  contactName?: string
  contactEmail?: string
  contactPhone?: string
  showPhone?: boolean
  image?: string[]
  dryRun?: boolean
  yes?: boolean
}

function getJsonFlag(cmd: Command): boolean {
  try {
    return (cmd.optsWithGlobals() as { json?: boolean }).json === true
  } catch {
    return false
  }
}

async function askConfirm(message: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stderr })
  return new Promise<boolean>((resolve) => {
    rl.question(`${message} [y/N] `, (ans) => {
      rl.close()
      resolve(ans.toLowerCase() === 'y' || ans.toLowerCase() === 'igen')
    })
  })
}

function parseId(idStr: string): number {
  const id = Number(idStr)
  if (!Number.isInteger(id) || id <= 0) failCli('Érvénytelen hirdetés-azonosító.\n', 2)
  return id
}

function checkEnum(key: string, flag: string, value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  const def = FIELDS[key]
  if (!Object.hasOwn(def.values, value)) {
    failCli(`Érvénytelen ${flag} érték: "${value}". Megengedett értékek: ${Object.keys(def.values).join(', ')}\n`, 2)
  }
  return value
}

function parseIntIn(value: string, flag: string, min: number, max?: number): number {
  const n = Number(value)
  if (!Number.isInteger(n) || n < min || (max !== undefined && n > max)) {
    failCli(`Érvénytelen ${flag} érték: "${value}" (egész szám${max !== undefined ? `, ${min}–${max}` : `, legalább ${min}`}).\n`, 2)
  }
  return n
}

/** Validate flags and turn them into job attributes (only the ones that were given). */
function buildAttrs(opts: JobOpts): Record<string, string | number> {
  const attrs: Record<string, string | number> = {}
  const set = (k: string, v: string | number | undefined) => { if (v !== undefined) attrs[k] = v }
  set('szakterulet', checkEnum('szakterulet', '--field', opts.field))
  set('foglalkoztatas', checkEnum('foglalkoztatas', '--employment', opts.employment))
  set('munkavegzes', checkEnum('munkavegzes', '--workplace', opts.workplace))
  set('tapasztalat', checkEnum('tapasztalat', '--experience', opts.experience))
  set('ber_idoszak', checkEnum('ber_idoszak', '--salary-period', opts.salaryPeriod))
  set('ber_tipus', checkEnum('ber_tipus', '--salary-type', opts.salaryType))
  if (opts.headcount !== undefined) set('letszam', parseIntIn(opts.headcount, '--headcount', 1, 99))
  return attrs
}

function parseSalary(value: string | undefined): number | undefined {
  return value === undefined ? undefined : parseIntIn(value, '--salary', 1)
}

function collect(v: string, a: string[]): string[] {
  return [...a, v]
}

function addJobOptions(cmd: Command): Command {
  return cmd
    .option('--field <szakterulet>', 'Szakterület (lásd: haszno jobs fields)')
    .option('--employment <foglalkoztatas>', 'Foglalkoztatás típusa')
    .option('--workplace <munkavegzes>', 'Munkavégzés helye: helyszini | hibrid | tavmunka')
    .option('--experience <tapasztalat>', 'Elvárt tapasztalat')
    .option('--salary <Ft>', 'Bér (bruttó Ft szám)')
    .option('--salary-period <időszak>', 'Bér időszaka: ora | nap | ho | projekt (alapért. ho)')
    .option('--salary-type <típus>', 'Bér típusa: brutto | netto (alapért. brutto)')
    .option('--headcount <n>', 'Felvett létszám (1–99)')
    .option('--county <megye>', 'Megye (feladáskor kötelező)')
    .option('--city <város>', 'Város (feladáskor kötelező)')
    .option('--contact-name <név>', 'Kapcsolattartó neve (feladáskor kötelező)')
    .option('--contact-phone <telefon>', 'Kapcsolattartó telefonszáma')
    .option('--show-phone', 'Telefonszám megjelenítése')
}

/** Refuse ids that are not the user's own job ads, so `jobs close` never pauses a product listing. */
async function requireJobAd(shopClient: ShopHasznoClient, id: number): Promise<void> {
  const all = await shopClient.myAds.list()
  const ad = (Array.isArray(all) ? all : []).find((a) => a.id === id)
  if (!ad) failCli(`Nem található saját hirdetés: #${id}\n`, 1)
  if (ad.subcategory !== SUBCATEGORY) failCli(`A #${id} hirdetés nem álláshirdetés.\n`, 1)
}

export function registerJobsCommands(program: Command, shopClient: ShopHasznoClient): void {
  const jobs = program.command('jobs').description('Álláshirdetések cégként — feladás, kezelés')

  // ── post ────────────────────────────────────────────────────────────────────
  addJobOptions(
    jobs
      .command('post')
      .description('Álláshirdetés feladása')
      .requiredOption('--title <cím>', 'Hirdetés címe')
      .requiredOption('--description <leírás>', 'Leírás (min. 30 karakter)')
      .requiredOption('--contact-email <email>', 'Kapcsolattartó e-mail-cím')
      .option('--image <fájl>', 'Képfájl feltöltése (megismételhető)', collect, [] as string[])
      .option('--dry-run', 'Csak megjeleníti a kérést, nem küldi el')
      .option('--yes', 'Megerősítés kihagyása (ügynököknél kötelező)'),
  ).action(async (opts: JobOpts, cmd: Command) => {
    try {
      const attrs = buildAttrs(opts)
      attrs.allas_tipus = 'ajanlat'
      const salary = parseSalary(opts.salary)
      if (salary !== undefined) {
        attrs.ber_idoszak ??= 'ho'
        attrs.ber_tipus ??= 'brutto'
      }
      if ((opts.description ?? '').trim().length < 30) {
        failCli('A --description legalább 30 karakter legyen.\n', 2)
      }
      // The API rejects a job ad without these (validation.ts adInputSchema): fail before any request.
      if (!opts.county?.trim()) failCli('Hiányzik a megye (--county), pl. "Pest" vagy "Budapest".\n', 2)
      if (!opts.city?.trim()) failCli('Hiányzik a város (--city).\n', 2)
      if (!opts.contactName?.trim()) failCli('Hiányzik a kapcsolattartó neve (--contact-name).\n', 2)

      const body: ShopAdPostBody = {
        category: CATEGORY,
        subcategory: SUBCATEGORY,
        title: opts.title as string,
        description: opts.description as string,
        priceGross: salary ?? null,
        negotiable: false,
        condition: 'uj',
        county: opts.county!.trim(),
        city: opts.city!.trim(),
        images: [],
        attrs,
        contactName: opts.contactName!.trim(),
        contactPhone: opts.contactPhone ?? null,
        contactEmail: opts.contactEmail as string,
        showPhone: opts.showPhone ?? false,
        resellable: false,
        partnerCommissionPct: 0,
      }

      if (opts.dryRun) {
        if (!getJsonFlag(cmd)) process.stdout.write('Kérés (dry-run, NEM LETT ELKÜLDVE):\n')
        printJson({ ...body, imageFiles: opts.image ?? [] })
        return
      }

      const profile = await shopClient.sellerProfile.get()
      if (profile.sellerType !== 'kereskedo') {
        failCli(
          'Álláshirdetést csak céges (kereskedő) fiók adhat fel.\n' +
            'Állítsd be: haszno shop profile seller-type kereskedo --company-name "…"\n' +
            'vagy hozz létre céges fiókot: haszno signup --company\n',
          1,
        )
      }

      if (!opts.yes) {
        if (!process.stdin.isTTY) {
          failCli('Megerősítés nélkül nem adható fel hirdetés: add meg a --yes kapcsolót.\n', 1)
        }
        process.stdout.write(`Munkáltató: ${profile.companyName ?? '(nincs cégnév)'}\n`)
        printJson(body)
        if (!(await askConfirm('Feladjuk így?'))) {
          process.stdout.write('Megszakítva.\n')
          exitCli(0)
        }
      }

      if ((opts.image ?? []).length > 0) {
        process.stderr.write(`${opts.image!.length} kép feltöltése...\n`)
        for (const filePath of opts.image!) {
          body.images.push((await shopClient.myAds.uploadImage(filePath)).url)
        }
      }

      const ad = await shopClient.myAds.post(body)
      if (getJsonFlag(cmd)) {
        printJson({ ...ad, url: `${AD_URL}${ad.id}` })
      } else {
        process.stdout.write(`Álláshirdetés feladva: #${ad.id}  ${ad.title}\n`)
        process.stdout.write(`  ${AD_URL}${ad.id}\n`)
      }
    } catch (err) {
      handleError(err)
    }
  })

  // ── list ────────────────────────────────────────────────────────────────────
  jobs
    .command('list')
    .description('Saját álláshirdetések')
    .action(async (_opts: Record<string, unknown>, cmd: Command) => {
      try {
        const all = await shopClient.myAds.list()
        const items = (Array.isArray(all) ? all : []).filter((a) => a.subcategory === SUBCATEGORY)
        if (getJsonFlag(cmd)) {
          printJson(items)
          return
        }
        if (items.length === 0) {
          process.stdout.write('Nincs álláshirdetésed.\n')
          return
        }
        for (const ad of items) {
          const x = ad as ShopMyAd & { applicationCount?: number; unreadApplications?: number }
          const salary = ad.priceGross != null ? `${ad.priceGross.toLocaleString('hu-HU')} Ft` : '-'
          const apps = `${x.applicationCount ?? 0} (${x.unreadApplications ?? 0} új)`
          process.stdout.write(
            `  #${String(ad.id).padStart(5)}  ${ad.status.padEnd(9)}  ${salary.padStart(12)}  jelentkező: ${apps.padEnd(10)}  ${ad.title}\n`,
          )
        }
      } catch (err) {
        handleError(err)
      }
    })

  // ── edit ────────────────────────────────────────────────────────────────────
  addJobOptions(
    jobs
      .command('edit <id>')
      .description('Álláshirdetés szerkesztése (csak a megadott mezők változnak)')
      .option('--title <cím>', 'Új cím')
      .option('--description <leírás>', 'Új leírás (min. 30 karakter)')
      .option('--contact-email <email>', 'Kapcsolattartó e-mail-cím'),
  ).action(async (idStr: string, opts: JobOpts, cmd: Command) => {
    const id = parseId(idStr)
    try {
      const changes = buildAttrs(opts)
      const salary = parseSalary(opts.salary)
      if (opts.description !== undefined && opts.description.trim().length < 30) {
        failCli('A --description legalább 30 karakter legyen.\n', 2)
      }

      const all = await shopClient.myAds.list()
      const existing = (Array.isArray(all) ? all : []).find((a) => a.id === id)
      if (!existing) failCli(`Nem található saját hirdetés: #${id}\n`, 1)
      if (existing.subcategory !== SUBCATEGORY) {
        failCli(`A #${id} hirdetés nem álláshirdetés, ezért ez a parancs nem szerkeszti.\n`, 1)
      }

      const body: Partial<ShopAdPostBody> = {}
      if (opts.title !== undefined) body.title = opts.title
      if (opts.description !== undefined) body.description = opts.description
      if (salary !== undefined) body.priceGross = salary
      if (opts.county !== undefined) body.county = opts.county.trim() || failCli('Hiányzik a megye (--county).\n', 2)
      if (opts.city !== undefined) body.city = opts.city.trim() || failCli('Hiányzik a város (--city).\n', 2)
      if (opts.contactName !== undefined) body.contactName = opts.contactName.trim() || failCli('Hiányzik a kapcsolattartó neve (--contact-name).\n', 2)
      if (opts.contactEmail !== undefined) body.contactEmail = opts.contactEmail
      if (opts.contactPhone !== undefined) body.contactPhone = opts.contactPhone
      if (opts.showPhone !== undefined) body.showPhone = opts.showPhone
      if (salary !== undefined) {
        if (existing.attrs?.['ber_idoszak'] === undefined) changes['ber_idoszak'] ??= 'ho'
        if (existing.attrs?.['ber_tipus'] === undefined) changes['ber_tipus'] ??= 'brutto'
      }
      if (Object.keys(changes).length > 0) {
        if (existing.attrs === undefined) failCli('A hirdetés meglévő attribútumai nem ismertek; a szerkesztés felülírná őket.\n', 1)
        body.attrs = { ...existing.attrs, ...changes }
      }

      if (Object.keys(body).length === 0) {
        failCli('Nincs módosítandó mező: adj meg legalább egy kapcsolót.\n', 2)
      }

      const ad = await shopClient.myAds.edit(id, body)
      if (getJsonFlag(cmd)) printJson(ad)
      else process.stdout.write(`Álláshirdetés #${ad.id} frissítve.\n`)
    } catch (err) {
      handleError(err)
    }
  })

  // ── close / reopen ──────────────────────────────────────────────────────────
  jobs
    .command('close <id>')
    .description('Álláshirdetés lezárása (szüneteltetés)')
    .action(async (idStr: string, _opts: Record<string, unknown>, cmd: Command) => {
      const id = parseId(idStr)
      try {
        await requireJobAd(shopClient, id)
        const ad = await shopClient.myAds.pause(id)
        if (getJsonFlag(cmd)) printJson(ad)
        else process.stdout.write(`Álláshirdetés #${id} lezárva.\n`)
      } catch (err) {
        handleError(err)
      }
    })

  jobs
    .command('reopen <id>')
    .description('Álláshirdetés újranyitása')
    .action(async (idStr: string, _opts: Record<string, unknown>, cmd: Command) => {
      const id = parseId(idStr)
      try {
        await requireJobAd(shopClient, id)
        const ad = await shopClient.myAds.activate(id)
        if (getJsonFlag(cmd)) printJson(ad)
        else process.stdout.write(`Álláshirdetés #${id} újranyitva.\n`)
      } catch (err) {
        handleError(err)
      }
    })

  // ── fields ──────────────────────────────────────────────────────────────────
  jobs
    .command('fields')
    .description('Megengedett értékek (offline)')
    .action((_opts: Record<string, unknown>, cmd: Command) => {
      if (getJsonFlag(cmd)) {
        printJson({ ...Object.fromEntries(Object.entries(FIELDS).map(([k, v]) => [k, v.values])), letszam: '1-99' })
        return
      }
      for (const [key, def] of Object.entries(FIELDS)) {
        process.stdout.write(`${def.label}  [${key}]\n`)
        for (const [value, label] of Object.entries(def.values)) {
          process.stdout.write(`  ${value.padEnd(16)} ${label}\n`)
        }
      }
      process.stdout.write('Létszám (--headcount)  [letszam]\n  egész szám, 1–99\n')
    })
}
