/**
 * CLI commands — Foglalási modul (Booking).
 *
 * Command group: haszno booking
 *
 *   haszno booking status                     Teljesítési ellenőrzőlista + következő lépés
 *   haszno booking export                     Teljes konfiguráció JSON-ban (apply bemenetként)
 *   haszno booking apply <fájl|->             Konfiguráció alkalmazása (alapért. dry-run)
 *   haszno booking theme set [opciók...]      Megjelenés testreszabása
 *   haszno booking service list               Szolgáltatások listája
 *   haszno booking service add [opciók...]    Új szolgáltatás
 *   haszno booking service update <id> [...]  Szolgáltatás módosítása
 *   haszno booking service remove <id>        Szolgáltatás törlése
 *   haszno booking resource list              Erőforrások listája
 *   haszno booking resource add [opciók...]   Új erőforrás
 *   haszno booking resource update <id> [...] Erőforrás módosítása
 *   haszno booking resource remove <id>       Erőforrás törlése
 *   haszno booking hours set <fájl|->         Nyitvatartás beállítása (JSON)
 *   haszno booking closure add [opciók...]    Zárás / kivétel hozzáadása
 *   haszno booking closure remove <id>        Zárás törlése
 *   haszno booking publish --yes              Foglalási oldal közzététele
 *   haszno booking unpublish --yes            Foglalási oldal visszavonása
 *   haszno booking appointments               Időpontok listája (--from --to kötelező)
 *
 * Mindegyik parancs bolt API-tokent (haszno_… prefix) igényel — legacy kulccsal
 * az összes booking művelet LegacyKeyNotSupportedError hibával meghiúsul.
 */

import { parseWhole, wholeFlag } from '../client/numbers.js'
import { failCli, writeCliError } from '../client/cli-error.js'
import { readFileSync } from 'node:fs'
import type { Command } from 'commander'
import type {
  HasznoClient,
  BookingTheme,
  BookingService,
  BookingResource,
  BookingExceptionInput,
  BookingHoursRow,
  BookingResourceInput,
  BookingServiceInput,
  BookingSetup,
  BookingAppointment,
} from '../client/index.js'
import { clean } from '../client/text.js'
import { handleError, printJson } from './account.js'

// ── Output helpers ────────────────────────────────────────────────────────────

function getJsonFlag(cmd: Command): boolean {
  try {
    return (cmd.optsWithGlobals() as { json?: boolean }).json === true
  } catch {
    return false
  }
}

async function readStdinOrFile(source: string): Promise<string> {
  if (source === '-') {
    const chunks: Buffer[] = []
    for await (const chunk of process.stdin) chunks.push(chunk as Buffer)
    return Buffer.concat(chunks).toString('utf8').trim()
  }
  return readFileSync(source, 'utf8').trim()
}

function parseJson<T>(text: string, label: string): T {
  try {
    return JSON.parse(text) as T
  } catch {
    failCli(`Érvénytelen JSON (${label}).\n`, 2)
  }
}

function fmtService(s: BookingService): string {
  const price = s.priceHuf ? `${s.priceHuf.toLocaleString('hu-HU')} Ft` : 'ár nincs'
  const active = s.active ? '' : ' [inaktív]'
  return `  #${String(s.id).padStart(4)}  ${clean(s.name).padEnd(30)} ${String(s.durationMin).padStart(3)} perc  ${price}${active}`
}

function fmtResource(r: BookingResource): string {
  const active = r.active ? '' : ' [inaktív]'
  return `  #${String(r.id).padStart(4)}  ${clean(r.name)}${active}`
}

const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']
const DAY_LABELS = ['hétfő', 'kedd', 'szerda', 'csütörtök', 'péntek', 'szombat', 'vasárnap']

/** Appointments are stored in UTC; the shop's opening hours are Hungarian time, whatever this computer is set to. */
const budapest = (iso: string) => new Date(iso).toLocaleString('sv-SE', { timeZone: 'Europe/Budapest', dateStyle: 'short', timeStyle: 'short' })

function fmtAppointment(a: BookingAppointment): string {
  return (
    `  ${budapest(a.startsAt)}–${budapest(a.endsAt).slice(-5)}  ${clean(a.serviceName).padEnd(28)}  ` +
    `${clean(a.customerName)}  ${clean(a.status)}`
  )
}

/** "09:30" → 570. Anything else ends the command with exit code 2. */
function minutes(value: unknown, label: string): number {
  const match = typeof value === 'string' ? /^(\d{1,2}):([0-5]\d)$/.exec(value) : null
  const total = match ? Number(match[1]) * 60 + Number(match[2]) : NaN
  if (!(total <= 24 * 60)) failCli(`${label}: az időt ÓÓ:PP formában add meg, pl. 09:00.`, 2)
  return total
}

const clock = (min: number) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`

function openingWindow(open: unknown, close: unknown, label: string): { opensMin: number; closesMin: number } {
  const opensMin = minutes(open, label)
  const closesMin = minutes(close, label)
  if (closesMin <= opensMin) failCli(`${label}: a zárás legyen később, mint a nyitás.`, 2)
  return { opensMin, closesMin }
}

const DAY_KEYS = ['day', 'open', 'close']
const ROW_KEYS = ['resourceId', 'weekday', 'opensMin', 'closesMin']

/**
 * The rows the server stores, from `{ day, open, close }` items or from its own form (as `booking export` prints it).
 * Saving replaces the whole week and a day without a row is closed, so nothing here may be dropped without a word.
 */
function hoursRows(items: unknown[]): BookingHoursRow[] {
  const rows = items.flatMap((item): BookingHoursRow[] => {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      return failCli(`Érvénytelen nyitvatartási sor: ${JSON.stringify(item)}. Elvárt: { "day": "mon", "open": "09:00", "close": "17:00" }`, 2)
    }
    const row = item as Record<string, unknown>
    const known = 'weekday' in row ? ROW_KEYS : DAY_KEYS
    const odd = Object.keys(row).filter((key) => !known.includes(key))
    if (odd.length) failCli(`Ismeretlen mező a nyitvatartásban: ${odd.join(', ')}. Lehet: ${known.join(', ')}.`, 2)
    if ('weekday' in row) return [row as unknown as BookingHoursRow]
    const weekday = DAYS.indexOf(String(row['day']))
    if (weekday < 0) failCli(`Ismeretlen nap: „${String(row['day'])}”. Lehet: ${DAYS.join(', ')}.`, 2)
    if (row['open'] === null && row['close'] === null) return []
    if (row['open'] == null || row['close'] == null) {
      failCli(`${String(row['day'])}: add meg az open és a close értékét is. Zárva tartó nap: "open": null, "close": null.`, 2)
    }
    return [{ weekday, ...openingWindow(row['open'], row['close'], String(row['day'])) }]
  })
  if (!rows.length) failCli('Így egyetlen nyitott nap sem maradna, ezért nem mentettünk semmit. Egy-egy nap zárása: haszno booking closure add.', 2)
  return rows
}

const STEPS: { key: keyof BookingSetup['checklist']; label: string; next: string }[] = [
  { key: 'hasPage', label: 'Foglalási oldal létrehozva', next: 'Hozd létre az oldalt: haszno booking apply <fájl> --yes, a fájlban { "page": { "name": "…", "preset": "salon|clinic|other" } }' },
  { key: 'hasService', label: 'Van aktív szolgáltatás', next: 'Adj hozzá szolgáltatást: haszno booking service add --name <név> --duration <perc>' },
  { key: 'hasResource', label: 'Van aktív erőforrás (munkatárs, helyiség)', next: 'Adj hozzá erőforrást: haszno booking resource add --name <név>' },
  { key: 'hasHours', label: 'Nyitvatartás beállítva', next: 'Állítsd be a nyitvatartást: haszno booking hours set <fájl>' },
  { key: 'published', label: 'Közzétéve', next: 'Tedd közzé: haszno booking publish --yes' },
]

/** The server ignores a resource description; say so instead of pretending that it was saved. */
function warnDescription(given: string | undefined): void {
  if (given !== undefined) process.stderr.write('Figyelem: az erőforrásnak nincs leírása a Hasznóban, a --description értéke nem lett elmentve.\n')
}

// ── Registration ──────────────────────────────────────────────────────────────

export function registerBookingCommands(program: Command, client: HasznoClient): void {
  const booking = program
    .command('booking')
    .description('Foglalási modul konfigurálása és lekérdezése (bolt API-token szükséges)')

  // ── haszno booking status ─────────────────────────────────────────────────

  booking
    .command('status')
    .description('Ellenőrzőlista és következő teendő')
    .action(async (_opts: Record<string, unknown>, cmd: Command) => {
      try {
        const setup = await client.booking.getSetup()
        if (getJsonFlag(cmd)) {
          printJson({ checklist: setup.checklist, nextStep: setup.nextStep })
          return
        }
        const { checklist } = setup
        const state = !checklist.hasPage ? 'még nincs létrehozva' : checklist.published ? 'közzétéve' : 'vázlat'
        process.stdout.write(`Foglalási oldal állapota: ${state}\n\n`)
        for (const { key, label } of STEPS) process.stdout.write(`  ${checklist[key] ? '[x]' : '[ ]'}  ${label}\n`)
        const next = STEPS.find(({ key }) => !checklist[key])
        if (next) process.stdout.write(`\nKövetkező lépés:\n  ${next.next}\n`)
        else if (setup.page?.publicUrl) process.stdout.write(`\nCím: ${clean(setup.page.publicUrl)}\n`)
      } catch (err) {
        handleError(err)
      }
    })

  // ── haszno booking export ─────────────────────────────────────────────────

  booking
    .command('export')
    .description('Teljes konfiguráció JSON-ban (haszno booking apply bemenetként használható)')
    .action(async (_opts: Record<string, unknown>, _cmd: Command) => {
      try {
        const setup = await client.booking.getSetup()
        // What `apply` takes back; the exceptions are there for reading, `closure add` saves them.
        const { page } = setup
        const exportPayload = {
          ...(page ? { page: { name: page.name, slug: page.slug, preset: page.preset, settings: page.settings } } : {}),
          services: setup.services,
          resources: setup.resources,
          ...(setup.hours.length ? { hours: setup.hours } : {}),
          exceptions: setup.exceptions,
        }
        printJson(exportPayload)
      } catch (err) {
        handleError(err)
      }
    })

  // ── haszno booking apply <fájl|-> ─────────────────────────────────────────

  booking
    .command('apply <forrás>')
    .description('Konfiguráció alkalmazása JSON fájlból vagy stdin-ről (alapért. dry-run)')
    .option('--dry-run', 'Csak a változásokat listázza, nem ment (alapértelmezett --yes nélkül)')
    .option('--yes', 'Tényleges alkalmazás (dry-run kihagyása)')
    .action(async (source: string, opts: { dryRun?: boolean; yes?: boolean }, cmd: Command) => {
      try {
        const rawText = await readStdinOrFile(source)
        const parsed = parseJson<unknown>(rawText, source)
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
          failCli('Érvénytelen konfiguráció: egy JSON-objektum kell, ahogy a haszno booking export kiírja.', 2)
        }
        const { theme, ...body } = parsed as Record<string, unknown>
        if (Array.isArray(body['hours'])) body['hours'] = hoursRows(body['hours'])
        if (Array.isArray(body['exceptions']) && body['exceptions'].length) {
          process.stderr.write('Figyelem: a zárásokat (exceptions) ez a parancs nem menti: haszno booking closure add\n')
        }
        // Exports made before 0.25 have the theme at the top, where the server does not look.
        if (theme !== undefined) {
          const page = (body['page'] ?? {}) as { settings?: Record<string, unknown> }
          body['page'] = { ...page, settings: { theme, ...page.settings } }
        }

        // --dry-run overrides --yes; without --yes it's always a dry run
        const dryRun = !!opts.dryRun || !opts.yes

        const result = await client.booking.applySetup(body, dryRun)
        if (getJsonFlag(cmd)) {
          printJson(result)
          return
        }
        if (dryRun) {
          process.stdout.write('Dry-run — változások (nem lett mentve):\n')
        } else {
          process.stdout.write('Alkalmazva. Változások:\n')
        }
        if (result.changes.length === 0) {
          process.stdout.write('  (nincs változás)\n')
        } else {
          for (const ch of result.changes) {
            process.stdout.write(`  • ${clean(ch)}\n`)
          }
        }
        if (dryRun) {
          process.stdout.write('\nAz alkalmazáshoz add meg a --yes kapcsolót.\n')
        }
      } catch (err) {
        handleError(err)
      }
    })

  // ── haszno booking theme set ──────────────────────────────────────────────

  const theme = booking
    .command('theme')
    .description('Megjelenés (téma) beállításai')

  theme
    .command('set')
    .description('Téma részleges frissítése (csak a megadott mezők változnak)')
    .option('--accent <#hex>', 'Kiemelési szín (pl. #12b5a0)')
    .option('--background <értéke>', 'Háttér: light | soft | dark')
    .option('--radius <értéke>', 'Saroksugár: sharp | soft | round')
    .option('--font <értéke>', 'Betűtípus: inter | serif | rounded')
    .option('--logo <url>', 'Logó URL (https://…)')
    .option('--cover <url>', 'Borítókép URL (https://…)')
    .option('--headline <szöveg>', 'Főcím (max. 80 karakter)')
    .option('--button <szöveg>', 'Gombfelirat (max. 40 karakter)')
    .action(
      async (
        opts: {
          accent?: string
          background?: string
          radius?: string
          font?: string
          logo?: string
          cover?: string
          headline?: string
          button?: string
        },
        cmd: Command,
      ) => {
        const partial: BookingTheme = {}
        if (opts.accent !== undefined) partial.accent = opts.accent
        if (opts.background !== undefined)
          partial.background = opts.background as BookingTheme['background']
        if (opts.radius !== undefined) partial.radius = opts.radius as BookingTheme['radius']
        if (opts.font !== undefined) partial.font = opts.font as BookingTheme['font']
        if (opts.logo !== undefined) partial.logoUrl = opts.logo
        if (opts.cover !== undefined) partial.coverUrl = opts.cover
        if (opts.headline !== undefined) partial.headline = opts.headline
        if (opts.button !== undefined) partial.buttonLabel = opts.button

        if (Object.keys(partial).length === 0) {
          writeCliError('Legalább egy opciót adj meg (pl. --accent, --background).\n', { code: 'invalid_input' })
          process.exitCode = 2
          return
        }

        try {
          const result = await client.booking.setTheme(partial)
          if (getJsonFlag(cmd)) {
            printJson(result)
            return
          }
          process.stdout.write('Téma frissítve.\n')
          if (result.accent) process.stdout.write(`  Kiemelési szín:  ${clean(result.accent)}\n`)
          if (result.background) process.stdout.write(`  Háttér:          ${clean(result.background)}\n`)
          if (result.radius) process.stdout.write(`  Saroksugár:      ${clean(result.radius)}\n`)
          if (result.font) process.stdout.write(`  Betűtípus:       ${clean(result.font)}\n`)
          if (result.logoUrl) process.stdout.write(`  Logó URL:        ${clean(result.logoUrl)}\n`)
          if (result.coverUrl) process.stdout.write(`  Borítókép URL:   ${clean(result.coverUrl)}\n`)
          if (result.headline) process.stdout.write(`  Főcím:           ${clean(result.headline)}\n`)
          if (result.buttonLabel) process.stdout.write(`  Gombfelirat:     ${clean(result.buttonLabel)}\n`)
        } catch (err) {
          handleError(err)
        }
      },
    )

  // ── haszno booking service ────────────────────────────────────────────────

  const service = booking
    .command('service')
    .description('Foglalható szolgáltatások kezelése')

  service
    .command('list')
    .description('Szolgáltatások listája')
    .action(async (_opts: Record<string, unknown>, cmd: Command) => {
      try {
        const services = await client.booking.listServices()
        if (getJsonFlag(cmd)) {
          printJson(services)
          return
        }
        if (services.length === 0) {
          process.stdout.write('Nincs szolgáltatás.\n')
          return
        }
        for (const s of services) process.stdout.write(fmtService(s) + '\n')
      } catch (err) {
        handleError(err)
      }
    })

  service
    .command('add')
    .description('Új szolgáltatás hozzáadása')
    .requiredOption('--name <név>', 'Szolgáltatás neve')
    .requiredOption('--duration <perc>', 'Időtartam percben')
    .option('--price <Ft>', 'Ár (bruttó Ft, üresen = ár nélkül)')
    .option('--description <szöveg>', 'Leírás')
    .action(
      async (
        opts: { name: string; duration: string; price?: string; description?: string },
        cmd: Command,
      ) => {
        const durationMin = parseWhole(opts.duration)
        if (isNaN(durationMin) || durationMin <= 0) {
          writeCliError('--duration értéke pozitív egész szám kell legyen.\n', { code: 'invalid_input' })
          process.exitCode = 2
          return
        }
        try {
          const body: BookingServiceInput = {
            name: opts.name,
            durationMin,
            ...(opts.price !== undefined ? { priceHuf: wholeFlag(opts.price, '--price') } : {}),
            ...(opts.description !== undefined ? { description: opts.description } : {}),
          }
          const result = await client.booking.createService(body)
          if (getJsonFlag(cmd)) {
            printJson(result)
            return
          }
          process.stdout.write(`Szolgáltatás hozzáadva:\n${fmtService(result)}\n`)
        } catch (err) {
          handleError(err)
        }
      },
    )

  service
    .command('update <id>')
    .description('Meglévő szolgáltatás módosítása')
    .option('--name <név>', 'Új neve')
    .option('--duration <perc>', 'Új időtartam percben')
    .option('--price <Ft>', 'Új ár (bruttó Ft)')
    .option('--description <szöveg>', 'Leírás')
    .option('--active', 'Aktiválás')
    .option('--no-active', 'Deaktiválás')
    .action(
      async (
        idStr: string,
        opts: {
          name?: string
          duration?: string
          price?: string
          description?: string
          active?: boolean
        },
        cmd: Command,
      ) => {
        const id = parseWhole(idStr)
        if (isNaN(id)) {
          writeCliError('Érvénytelen azonosító.\n', { code: 'invalid_input' })
          process.exitCode = 2
          return
        }
        const body: Partial<BookingServiceInput> = {}
        if (opts.name !== undefined) body.name = opts.name
        if (opts.duration !== undefined) {
          const dur = parseWhole(opts.duration)
          if (isNaN(dur) || dur <= 0) {
            writeCliError('--duration értéke pozitív egész szám kell legyen.\n', { code: 'invalid_input' })
            process.exitCode = 2
            return
          }
          body.durationMin = dur
        }
        if (opts.price !== undefined) body.priceHuf = wholeFlag(opts.price, '--price')
        if (opts.description !== undefined) body.description = opts.description
        if (opts.active !== undefined) body.active = opts.active

        if (Object.keys(body).length === 0) {
          writeCliError('Legalább egy módosítandó mezőt adj meg.\n', { code: 'invalid_input' })
          process.exitCode = 2
          return
        }
        try {
          const result = await client.booking.updateService(id, body)
          if (getJsonFlag(cmd)) {
            printJson(result)
            return
          }
          process.stdout.write(`Szolgáltatás #${id} frissítve:\n${fmtService(result)}\n`)
        } catch (err) {
          handleError(err)
        }
      },
    )

  service
    .command('remove <id>')
    .description('Szolgáltatás törlése (soft-delete)')
    .action(async (idStr: string, _opts: Record<string, unknown>, cmd: Command) => {
      const id = parseWhole(idStr)
      if (isNaN(id)) {
        writeCliError('Érvénytelen azonosító.\n', { code: 'invalid_input' })
        process.exitCode = 2
        return
      }
      try {
        const result = await client.booking.deleteService(id)
        if (getJsonFlag(cmd)) {
          printJson(result)
          return
        }
        process.stdout.write(`Szolgáltatás #${id} törölve.\n`)
      } catch (err) {
        handleError(err)
      }
    })

  // ── haszno booking resource ───────────────────────────────────────────────

  const resource = booking
    .command('resource')
    .description('Erőforrások kezelése (személyek, termek, eszközök)')

  resource
    .command('list')
    .description('Erőforrások listája')
    .action(async (_opts: Record<string, unknown>, cmd: Command) => {
      try {
        const resources = await client.booking.listResources()
        if (getJsonFlag(cmd)) {
          printJson(resources)
          return
        }
        if (resources.length === 0) {
          process.stdout.write('Nincs erőforrás.\n')
          return
        }
        for (const r of resources) process.stdout.write(fmtResource(r) + '\n')
      } catch (err) {
        handleError(err)
      }
    })

  resource
    .command('add')
    .description('Új erőforrás hozzáadása')
    .requiredOption('--name <név>', 'Erőforrás neve')
    .option('--description <szöveg>', 'Nem mentődik: az erőforrásnak nincs leírása')
    .action(
      async (opts: { name: string; description?: string }, cmd: Command) => {
        try {
          const result = await client.booking.createResource({ name: opts.name })
          warnDescription(opts.description)
          if (getJsonFlag(cmd)) {
            printJson(result)
            return
          }
          process.stdout.write(`Erőforrás hozzáadva:\n${fmtResource(result)}\n`)
        } catch (err) {
          handleError(err)
        }
      },
    )

  resource
    .command('update <id>')
    .description('Meglévő erőforrás módosítása')
    .option('--name <név>', 'Új neve')
    .option('--description <szöveg>', 'Nem mentődik: az erőforrásnak nincs leírása')
    .option('--active', 'Aktiválás')
    .option('--no-active', 'Deaktiválás')
    .action(
      async (
        idStr: string,
        opts: { name?: string; description?: string; active?: boolean },
        cmd: Command,
      ) => {
        const id = parseWhole(idStr)
        if (isNaN(id)) {
          writeCliError('Érvénytelen azonosító.\n', { code: 'invalid_input' })
          process.exitCode = 2
          return
        }
        const body: Partial<BookingResourceInput> = {}
        if (opts.name !== undefined) body.name = opts.name
        warnDescription(opts.description)
        if (opts.active !== undefined) body.active = opts.active

        if (Object.keys(body).length === 0) {
          writeCliError('Legalább egy módosítandó mezőt adj meg.\n', { code: 'invalid_input' })
          process.exitCode = 2
          return
        }
        try {
          const result = await client.booking.updateResource(id, body)
          if (getJsonFlag(cmd)) {
            printJson(result)
            return
          }
          process.stdout.write(`Erőforrás #${id} frissítve:\n${fmtResource(result)}\n`)
        } catch (err) {
          handleError(err)
        }
      },
    )

  resource
    .command('remove <id>')
    .description('Erőforrás törlése (soft-delete)')
    .action(async (idStr: string, _opts: Record<string, unknown>, cmd: Command) => {
      const id = parseWhole(idStr)
      if (isNaN(id)) {
        writeCliError('Érvénytelen azonosító.\n', { code: 'invalid_input' })
        process.exitCode = 2
        return
      }
      try {
        const result = await client.booking.deleteResource(id)
        if (getJsonFlag(cmd)) {
          printJson(result)
          return
        }
        process.stdout.write(`Erőforrás #${id} törölve.\n`)
      } catch (err) {
        handleError(err)
      }
    })

  // ── haszno booking hours set ──────────────────────────────────────────────

  const hours = booking
    .command('hours')
    .description('Nyitvatartás beállítása')

  hours
    .command('set <forrás>')
    .description(
      'Nyitvatartás teljes felülírása JSON fájlból vagy stdin-ről\n' +
        '  Formátum: { "hours": [{ "day": "mon", "open": "09:00", "close": "17:00" }, …] }\n' +
        '  Zárva tartás jelzése: "open": null, "close": null — a fel nem sorolt napok is zárva lesznek',
    )
    .action(async (source: string, _opts: Record<string, unknown>, cmd: Command) => {
      try {
        const rawText = await readStdinOrFile(source)
        const parsed = parseJson<{ hours?: unknown } | unknown[] | null>(rawText, source)
        const hoursArray = Array.isArray(parsed) ? parsed : parsed?.hours
        if (!Array.isArray(hoursArray) || hoursArray.length === 0) {
          writeCliError('Érvénytelen formátum. Elvárt: { "hours": [...] } vagy [{ "day": ..., "open": ..., "close": ... }]',
            { code: 'invalid_input' })
          process.exitCode = 2
          return
        }
        const result = await client.booking.setHours(hoursRows(hoursArray))
        if (getJsonFlag(cmd)) {
          printJson(result)
          return
        }
        process.stdout.write('Nyitvatartás beállítva:\n')
        const general = result.filter((h) => h.resourceId == null)
        DAY_LABELS.forEach((label, weekday) => {
          const windows = general.filter((h) => h.weekday === weekday).map((h) => `${clock(h.opensMin)} – ${clock(h.closesMin)}`)
          process.stdout.write(`  ${label.padEnd(9)}  ${windows.join(', ') || 'zárva'}\n`)
        })
        if (general.length < result.length) process.stdout.write(`  (+ ${result.length - general.length} külön sor erőforráshoz)\n`)
      } catch (err) {
        handleError(err)
      }
    })

  // ── haszno booking closure ────────────────────────────────────────────────

  const closure = booking
    .command('closure')
    .description('Zárások és kivételek kezelése')

  closure
    .command('add')
    .description('Zárás / kivétel nap hozzáadása')
    .requiredOption('--date <ÉÉÉÉ-HH-NN>', 'Dátum (ISO-8601)')
    .option('--label <szöveg>', 'Felirat (pl. „Állami ünnep")')
    .option('--open <ÓÓ:PP>', 'Különleges nyitvatartás kezdete (üresen = zárva)')
    .option('--close <ÓÓ:PP>', 'Különleges nyitvatartás vége')
    .action(
      async (
        opts: { date: string; label?: string; open?: string; close?: string },
        cmd: Command,
      ) => {
        try {
          const special = opts.open !== undefined || opts.close !== undefined
          if (special && (opts.open === undefined || opts.close === undefined)) {
            failCli('Különleges nyitvatartáshoz az --open és a --close is kell; egész napos záráshoz egyiket se add meg.', 2)
          }
          const body: BookingExceptionInput = {
            date: opts.date,
            closed: !special,
            ...(special ? openingWindow(opts.open, opts.close, '--open / --close') : {}),
            ...(opts.label !== undefined ? { note: opts.label } : {}),
          }
          const result = await client.booking.addClosure(body)
          if (getJsonFlag(cmd)) {
            printJson(result)
            return
          }
          const time = !result.closed && result.opensMin !== null && result.closesMin !== null
            ? `${clock(result.opensMin)} – ${clock(result.closesMin)}` : 'zárva'
          process.stdout.write(
            `Zárás/kivétel hozzáadva: #${result.id}  ${clean(result.date)}  ${time}${result.note ? `  (${clean(result.note)})` : ''}\n`,
          )
        } catch (err) {
          handleError(err)
        }
      },
    )

  closure
    .command('remove <id>')
    .description('Zárás / kivétel törlése')
    .action(async (idStr: string, _opts: Record<string, unknown>, cmd: Command) => {
      const id = parseWhole(idStr)
      if (isNaN(id)) {
        writeCliError('Érvénytelen azonosító.\n', { code: 'invalid_input' })
        process.exitCode = 2
        return
      }
      try {
        const result = await client.booking.removeClosure(id)
        if (getJsonFlag(cmd)) {
          printJson(result)
          return
        }
        process.stdout.write(`Zárás/kivétel #${id} törölve.\n`)
      } catch (err) {
        handleError(err)
      }
    })

  // ── haszno booking publish / unpublish ────────────────────────────────────

  booking
    .command('publish')
    .description('Foglalási oldal közzététele (--yes kötelező)')
    .option('--yes', 'Megerősítés')
    .action(async (opts: { yes?: boolean }, cmd: Command) => {
      if (!opts.yes) {
        writeCliError('A közzétételhez add meg a --yes kapcsolót: haszno booking publish --yes',
          { code: 'confirmation_required' })
        process.exitCode = 1
        return
      }
      try {
        const result = await client.booking.publish(true)
        if (getJsonFlag(cmd)) {
          printJson(result)
          return
        }
        process.stdout.write(
          result.published
            ? `Foglalási oldal közzétéve.${result.publicUrl ? ` Cím: ${clean(result.publicUrl)}` : ''}\n`
            : 'A közzététel sikertelen (ellenőrizd az ellenőrzőlistát: haszno booking status).\n',
        )
      } catch (err) {
        handleError(err)
      }
    })

  booking
    .command('unpublish')
    .description('Foglalási oldal visszavonása (--yes kötelező)')
    .option('--yes', 'Megerősítés')
    .action(async (opts: { yes?: boolean }, cmd: Command) => {
      if (!opts.yes) {
        writeCliError('A visszavonáshoz add meg a --yes kapcsolót: haszno booking unpublish --yes',
          { code: 'confirmation_required' })
        process.exitCode = 1
        return
      }
      try {
        const result = await client.booking.publish(false)
        if (getJsonFlag(cmd)) {
          printJson(result)
          return
        }
        process.stdout.write(result.published ? 'Még mindig közzétéve.\n' : 'Foglalási oldal visszavonva.\n')
      } catch (err) {
        handleError(err)
      }
    })

  // ── haszno booking appointments ───────────────────────────────────────────

  booking
    .command('appointments')
    .description('Időpontok listája (--from és --to kötelező)')
    .requiredOption('--from <ÉÉÉÉ-HH-NN>', 'Kezdő dátum (ISO-8601)')
    .requiredOption('--to <ÉÉÉÉ-HH-NN>', 'Záró dátum (ISO-8601)')
    .action(async (opts: { from: string; to: string }, cmd: Command) => {
      try {
        const appointments = await client.booking.listAppointments({ from: opts.from, to: opts.to })
        if (getJsonFlag(cmd)) {
          printJson(appointments)
          return
        }
        if (appointments.length === 0) {
          process.stdout.write('Nincs időpont a megadott időszakban.\n')
          return
        }
        process.stdout.write(
          `Időpontok (${opts.from} – ${opts.to}): ${appointments.length} db\n\n`,
        )
        for (const a of appointments) {
          process.stdout.write(fmtAppointment(a) + '\n')
          if (a.customerPhone) process.stdout.write(`         Tel: ${clean(a.customerPhone)}\n`)
          if (a.note) process.stdout.write(`         Megjegyzés: ${clean(a.note)}\n`)
        }
      } catch (err) {
        handleError(err)
      }
    })
}
