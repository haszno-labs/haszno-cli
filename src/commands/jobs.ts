/**
 * CLI commands — álláskeresés, és álláshirdetések cégként.
 *
 * Command group: haszno jobs
 *
 *   haszno jobs search        Állások keresése (településre is)
 *   haszno jobs best          A saját önéletrajzodhoz leginkább illő állások
 *   haszno jobs chance <id>   Mennyire fedi le az önéletrajzod az állást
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
import { stripVTControlCharacters } from 'node:util'
import type { Command } from 'commander'
import { declined, exitCli, failCli } from '../client/cli-error.js'
import { HasznoApiError } from '../client/error.js'
import type { BoardJob, JobChance, ShopAdPostBody, ShopHasznoClient, ShopMyAd } from '../client/shop.js'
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

interface SearchOpts {
  place?: string
  km?: string
  country?: string
  remote?: boolean
  sector?: string
  posted?: string
  salary?: boolean
  limit?: string
  page?: string
}

function searchParams(opts: SearchOpts, limit: { key: string; max: number }): Record<string, string> {
  const params: Record<string, string> = {}
  if (opts.place !== undefined) {
    if (!opts.place.trim()) failCli('A --place értéke nem lehet üres.\n', 2)
    params.place = opts.place.trim()
  }
  if (opts.km !== undefined) params.km = String(parseIntIn(opts.km, '--km', 0, 200))
  if (opts.country !== undefined) {
    if (!/^[A-Za-z]{2}$/.test(opts.country)) failCli('A --country kétbetűs országkód legyen, pl. HU.\n', 2)
    params.country = opts.country.toUpperCase()
  }
  if (opts.remote) params.remote = '1'
  if (opts.sector !== undefined) params.sector = opts.sector
  if (opts.posted !== undefined) {
    if (!['24h', '3d', '7d', '30d'].includes(opts.posted)) failCli('A --posted értéke: 24h, 3d, 7d vagy 30d.\n', 2)
    params.posted = opts.posted
  }
  if (opts.salary) params.salary = '1'
  if (opts.page !== undefined) params.page = String(parseIntIn(opts.page, '--page', 1, 1000))
  params[limit.key] = String(parseIntIn(opts.limit ?? '10', '--limit', 1, limit.max))
  return params
}

/** Texts of a posting are written by strangers: no control or invisible characters reach the terminal. */
const said = (s: string) => stripVTControlCharacters(s).replace(/\p{Cc}+/gu, ' ').replace(/\p{Cf}/gu, '').trim()

const LEVELS: Record<string, string> = { high: 'jó', medium: 'közepes', low: 'kevés' }
const PERIODS: Record<string, string> = { ora: 'óra', nap: 'nap', ho: 'hó', ev: 'év' }

function jobLines(job: BoardJob, chance?: JobChance): string {
  const { min, max, currency, period } = job.salary ?? {}
  const amount = (n: number) => n.toLocaleString('hu-HU')
  const pay = min != null && max != null
    ? (min === max ? amount(min) : `${amount(min)}–${amount(max)}`)
    : min != null ? `legalább ${amount(min)}` : max != null ? `legfeljebb ${amount(max)}` : ''
  const facts = [
    said(job.company),
    `${said(job.location.text ?? job.location.countries.join(', '))}${job.distanceKm != null ? ` (${job.distanceKm} km)` : ''}`,
    job.location.remote ? 'távmunka' : '',
    pay ? `${pay} ${said(currency ?? '')}${period ? ` / ${PERIODS[period] ?? said(period)}` : ''}` : '',
    `megbízhatóság ${job.trust.score}/100`,
  ].filter(Boolean)
  return `  #${job.id}  ${said(job.title)}${chance ? `  — illik: ${chance.score}/100 (${LEVELS[chance.level] ?? chance.level})` : ''}\n`
    + `      ${facts.join(' · ')}\n`
    + (job.trust.warning ? '      ⚠ Csalásra utaló jel van a hirdetésben: ne adj meg benne személyes adatot.\n' : '')
    + `      ${job.hasznoUrl}\n`
}

const shellWord = (s: string) => (/^[\p{L}\p{N}_:.-]+$/u.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`)

/** The command of a suggested search; null when it has a filter this command does not know. */
function searchCommand(params: Record<string, string>): string | null {
  const flags: Record<string, string> = { place: '--place', km: '--km', country: '--country', sector: '--sector', posted: '--posted' }
  const words = ['haszno jobs search']
  if (params.q) words.push(shellWord(params.q))
  for (const [key, value] of Object.entries(params)) {
    if (key === 'q' || key === 'pageSize' || key === 'page') continue
    if (key === 'remote' || key === 'salary') words.push(`--${key}`)
    else if (flags[key]) words.push(flags[key], shellWord(value))
    else return null
  }
  return words.join(' ')
}

const NO_CV = 'Ehhez önéletrajz vagy készségek kellenek a profilodban: https://haszno.com/oneletrajzom (vagy: haszno oneletrajz set --help)\n'

/** A server from before these two routes takes „best” for a job id (400), and has nothing at /chance (404 not_found). */
function failJob(err: unknown, route: 'best' | 'chance'): never {
  if (err instanceof HasznoApiError && (route === 'best'
    ? err.status === 400 && /^(?:Érvénytelen állás|Invalid job posting)\.?$/.test(err.message)
    : err.status === 404 && (err.code === 'not_found' || !err.code) && !/^(?:Állás nem található|Job not found)/.test(err.message))) {
    failCli('A Haszno szervere ezt a parancsot még nem ismeri. Addig: haszno jobs search\n', 1)
  }
  if (err instanceof HasznoApiError && err.code === 'no_cv') {
    failCli(NO_CV, 1)
  }
  return handleError(err)
}

const CHANCE_NOTE = 'A pontszám azt mutatja, mennyire fedi le az önéletrajzod a hirdetést. Nem annak az esélye, hogy felvesznek.\n'

function addSearchOptions(cmd: Command): Command {
  return cmd
    .option('--place <település>', 'Település, pl. Békéscsaba')
    .option('--km <n>', 'Sugár a település körül (0–200, alapért. 30)')
    .option('--country <kód>', 'Kétbetűs országkód, pl. HU')
    .option('--remote', 'Csak távmunka')
    .option('--sector <szakterület>', 'Szakterület, pl. logisztika')
    .option('--posted <idő>', 'Ennyi időn belül feladva: 24h | 3d | 7d | 30d')
}

export function registerJobsCommands(program: Command, shopClient: ShopHasznoClient): void {
  const jobs = program.command('jobs').description('Álláskeresés, és álláshirdetések cégként — feladás, kezelés')

  // ── search / best / chance ──────────────────────────────────────────────────
  addSearchOptions(jobs.command('search [szöveg...]').description('Állások keresése az állástáblán'))
    .option('--salary', 'Csak ahol a bér is szerepel')
    .option('--limit <n>', 'Ennyi találat (1–50, alapért. 10)')
    .option('--page <n>', 'Oldal')
    .action(async (text: string[], opts: SearchOpts, cmd: Command) => {
      const params = searchParams(opts, { key: 'pageSize', max: 50 })
      if (text.length) params.q = text.join(' ')
      try {
        const r = await shopClient.jobBoard.search(params)
        if (params.place && !r.understood) process.stderr.write('A Haszno szervere a települést még nem tudja szűrni: ezek az állások bárhol lehetnek.\n')
        if (getJsonFlag(cmd)) {
          printJson(r)
          return
        }
        if (r.understood) process.stdout.write(`Keresés: ${r.understood.q ?? 'minden állás'} · ${r.understood.place} és ${r.understood.km} km-es környéke\n`)
        process.stdout.write(r.total ? `${r.total} állás\n\n` : 'Nincs találat.\n')
        for (const job of r.items) process.stdout.write(jobLines(job))
        const wider = (r.suggestions ?? []).flatMap((s) => { const line = searchCommand(s.params); return line ? [`  ${line}   # ${s.total} állás\n`] : [] })
        if (wider.length) process.stdout.write(`Ezeknek van találatuk:\n${wider.join('')}`)
      } catch (err) {
        handleError(err)
      }
    })

  addSearchOptions(jobs.command('best').description('A saját önéletrajzodhoz leginkább illő állások'))
    .option('--limit <n>', 'Ennyi állás (1–20, alapért. 10)')
    .action(async (opts: SearchOpts, cmd: Command) => {
      if (opts.km !== undefined && opts.place === undefined) failCli('A --km csak a --place mellett számít.\n', 2)
      const params = searchParams(opts, { key: 'limit', max: 20 })
      try {
        const r = await shopClient.jobBoard.best(params)
        if (getJsonFlag(cmd)) {
          printJson(r)
          return
        }
        if (!r.items.length) process.stdout.write('Nincs hozzád illő állás ezekkel a szűrőkkel.\n')
        for (const { chance, ...job } of r.items) process.stdout.write(jobLines(job, chance))
        if (r.items.length) process.stdout.write(`\n${CHANCE_NOTE}Részletek: haszno jobs chance <id>\n`)
      } catch (err) {
        failJob(err, 'best')
      }
    })

  jobs
    .command('chance <id>')
    .description('Mennyire fedi le az önéletrajzod az állást, és mi hiányzik belőle')
    .action(async (idStr: string, _opts: Record<string, unknown>, cmd: Command) => {
      const id = Number(idStr.replace(/^#/, ''))
      if (!Number.isInteger(id) || id <= 0) failCli('Érvénytelen állás-azonosító.\n', 2)
      try {
        const r = await shopClient.jobBoard.chance(id)
        if (getJsonFlag(cmd)) {
          printJson(r)
          return
        }
        const { chance } = r
        const list = (title: string, items: string[]) => (items.length ? `\n${title}:\n${items.map((item) => `  - ${said(item)}\n`).join('')}` : '')
        process.stdout.write(`#${id}: ${chance.score}/100 (${LEVELS[chance.level] ?? chance.level})\n${chance.summary.split('\n').map(said).join('\n')}\n`
          + list('Megvan', chance.met)
          + list('Hiányzik az önéletrajzodból', chance.missing.filter((item) => !chance.blockers.includes(item)))
          + list('Ezen múlhat', chance.blockers)
          + list('Mit írj át az önéletrajzodban', r.cvTips.map((tip) => `${tip.title}: ${tip.after}`))
          + `\n${CHANCE_NOTE}`)
      } catch (err) {
        failJob(err, 'chance')
      }
    })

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
          declined(getJsonFlag(cmd))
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
