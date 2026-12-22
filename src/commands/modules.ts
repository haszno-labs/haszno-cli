/**
 * CLI commands — Modulok (workspace modules).
 *
 * Domain: modules
 * Subcommands:
 *   haszno modules list                  list module prices (public, no auth required)
 *   haszno modules status                subscriptions + menu state of this shop
 *   haszno modules show [moduleId]       what each module adds to the app menu and how an agent edits it
 *   haszno modules on <moduleId>         switch a module on — its menu appears in the Haszno app at once
 *                                        (free / trial: immediately; paid without trial: prints the checkout link)
 *   haszno modules off <moduleId> --yes  switch a module off — its menu leaves the app (a paid period runs to its end)
 *   haszno modules enable <moduleId>     (older) start a subscription activation on /api/shop/modules
 *   haszno modules cancel <moduleId>     (older) cancel an active subscription
 *   haszno modules resume <moduleId>     resume a cancelled subscription
 *
 * `on` / `off` / `show` use the agent API (GET /api/agent/modules, POST /api/agent/modules/:id/enable|disable) and
 * are what a coding agent (Claude Code, Codex) should use: one call, and the owner sees the menu change live.
 *
 * Valid moduleId values (plus the short names in ALIASES):
 *   webshop, dropshipping_supplier, fitness, booking_salon,
 *   booking_clinic, booking_other, restaurant
 */
import { writeCliError } from '../client/cli-error.js'
import type { Command } from 'commander'
import type { AgentModule, AgentModuleSwitchResult, HasznoClient, ModulePrice, ModuleSubscription } from '../client/index.js'

export const MODULE_IDS = [
  'webshop',
  'dropshipping_supplier',
  'fitness',
  'booking_salon',
  'booking_clinic',
  'booking_other',
  'restaurant',
  'taxi',
  'courier',
  'b2b',
] as const

type ModuleId = (typeof MODULE_IDS)[number]

/** Short names an agent or a person may type. */
const ALIASES: Record<string, ModuleId> = {
  booking: 'booking_other',
  foglalas: 'booking_other',
  idopontfoglalo: 'booking_other',
  szalon: 'booking_salon',
  rendelo: 'booking_clinic',
  etterem: 'restaurant',
  dropshipping: 'dropshipping_supplier',
  beszallito: 'dropshipping_supplier',
  edzoterem: 'fitness',
  futar: 'courier',
  nagyker: 'b2b',
  nagykereskedelem: 'b2b',
}

export function resolveModuleId(input: string): ModuleId | null {
  const key = input.trim().toLowerCase()
  if ((MODULE_IDS as readonly string[]).includes(key)) return key as ModuleId
  return Object.prototype.hasOwnProperty.call(ALIASES, key) ? (ALIASES[key] ?? null) : null
}

function isJsonMode(cmd: Command): boolean {
  let p: Command | null = cmd
  while (p) {
    const opts = p.opts<{ json?: boolean }>()
    if (opts.json) return true
    p = p.parent
  }
  return false
}

function table(headers: string[], rows: string[][]): void {
  const all = [headers, ...rows]
  const widths = headers.map((_, ci) => Math.max(...all.map((r) => (r[ci] ?? '').length)))
  const fmtRow = (r: string[]) => r.map((c, i) => (c ?? '').padEnd(widths[i] ?? 0)).join(' | ')
  console.log(fmtRow(headers))
  console.log(widths.map((w) => '-'.repeat(w)).join('-+-'))
  for (const row of rows) console.log(fmtRow(row))
}

function printPricesTable(modules: ModulePrice[]): void {
  table(['Modul', 'Havi ár (HUF)', 'Számlázott'], modules.map((m) => [
    m.moduleId,
    m.priceHuf === 0 ? 'ingyenes' : m.priceHuf.toLocaleString('hu-HU'),
    m.billable ? 'igen' : 'nem',
  ]))
}

function printSubscriptionsTable(subs: ModuleSubscription[]): void {
  if (subs.length === 0) {
    console.log('Nincs aktív modul.')
    return
  }
  const fmt = (d: string | null) => (d ? new Date(d).toLocaleDateString('hu-HU', { timeZone: 'Europe/Budapest' }) : '-')
  table(['Modul', 'Menüben', 'Előfizetés', 'Fizetve eddig'], subs.map((s) => [s.moduleId, s.inWorkspace ? 'igen' : 'nem', s.status, fmt(s.paidThroughAt)]))
}

function printModuleDetail(m: AgentModule): void {
  console.log(`${m.label} (${m.id}) — ${m.on ? 'BEKAPCSOLVA' : 'kikapcsolva'}`)
  console.log(m.summary)
  console.log('\nMenü az appban:')
  for (const p of m.menu) console.log(`  ${p.label}  ${p.path}`)
  console.log('\nSzerkesztés CLI-vel:')
  for (const c of m.edit.cli) console.log(`  ${c}`)
  console.log('\nMCP-eszközök:')
  console.log(`  ${m.edit.mcpTools.join(', ')}`)
  if (m.edit.api.length) {
    console.log('\nAgent API:')
    for (const a of m.edit.api) console.log(`  ${a}`)
  }
  console.log('\nElső lépések:')
  m.edit.firstSteps.forEach((s, i) => console.log(`  ${i + 1}. ${s}`))
  if (!m.on) console.log(`\nBekapcsolás: haszno modules on ${m.id}`)
}

function printSwitch(r: AgentModuleSwitchResult): void {
  console.log(`Modul: ${r.moduleId} — ${r.on ? 'a menüben' : 'nincs a menüben'} (állapot: ${r.status})`)
  console.log(r.message)
  if (r.checkout?.redirectUrl) {
    console.log(`\nFizetési link (${r.checkout.amountHuf.toLocaleString('hu-HU')} Ft):\n  ${r.checkout.redirectUrl}`)
    console.log('Küldd el a tulajdonosnak: a modul a sikeres fizetés után kapcsol be.')
  }
  if (r.nextStep) console.log(`\nKövetkező lépés: ${r.nextStep}`)
}

/** Resolves the argument or writes the error; null = stop. */
function moduleArg(input: string): ModuleId | null {
  const id = resolveModuleId(input)
  if (!id) {
    writeCliError(`Ismeretlen modul: "${input}". Érvényes értékek: ${MODULE_IDS.join(', ')}`)
    process.exitCode = 1
  }
  return id
}

export function registerModulesCommands(program: Command, client: HasznoClient): void {
  const modules = program
    .command('modules')
    .description('Haszno modulok be- és kikapcsolása (a menü azonnal követi), és hogyan szerkeszti őket az agent')
    .addHelpText('after', `
Agenteknek (Claude Code, Codex):
  haszno modules show                 minden modul: menü, állapot, szerkesztő parancsok
  haszno modules on webshop           bekapcsolás — a Webshop menü azonnal megjelenik az appban
  haszno modules show webshop         mivel szerkesztheted a bekapcsolt modult
  haszno modules off webshop --yes    kikapcsolás

Rövid nevek: booking, szalon, rendelo, etterem, dropshipping, edzoterem.`)

  // ── haszno modules list ─────────────────────────────────────────────────────

  modules
    .command('list')
    .description('Modulok ára és elérhetősége (nyilvános)')
    .action(async (_opts, cmd) => {
      try {
        const result = await client.modules.listPrices()
        if (isJsonMode(cmd)) {
          process.stdout.write(JSON.stringify(result, null, 2) + '\n')
        } else {
          console.log(`Számlázási időszak: ${result.periodDays} nap | Pénznem: ${result.currency}\n`)
          printPricesTable(result.modules)
        }
      } catch (err) {
        writeCliError(err)
        process.exitCode = 1
      }
    })

  // ── haszno modules status ───────────────────────────────────────────────────

  modules
    .command('status')
    .description('A bolt moduljai: menüben vannak-e, és az előfizetésük állapota (bejelentkezés szükséges)')
    .action(async (_opts, cmd) => {
      try {
        const result = await client.modules.listMy()
        if (isJsonMode(cmd)) {
          process.stdout.write(JSON.stringify(result, null, 2) + '\n')
        } else {
          printSubscriptionsTable(result.items ?? [])
          if (result.monthlyTotalHuf) console.log(`\nHavi modul-díj: ${result.monthlyTotalHuf.toLocaleString('hu-HU')} Ft`)
        }
      } catch (err) {
        writeCliError(err)
        process.exitCode = 1
      }
    })

  // ── haszno modules show [moduleId] ─────────────────────────────────────────

  modules
    .command('show [moduleId]')
    .description('Mit ad a modul a menühöz, és milyen CLI-paranccsal / MCP-eszközzel szerkeszthető')
    .action(async (input: string | undefined, _opts, cmd) => {
      const id = input === undefined ? undefined : moduleArg(input)
      if (id === null) return
      try {
        const view = await client.modules.manifest()
        const entry = id ? (view.modules ?? []).find((m) => m.id === id) : undefined
        if (id && !entry) {
          writeCliError(`A modul nem szerepel a szerver válaszában: ${id}`)
          process.exitCode = 1
          return
        }
        if (isJsonMode(cmd)) {
          process.stdout.write(JSON.stringify(entry ?? view, null, 2) + '\n')
          return
        }
        if (entry) {
          printModuleDetail(entry)
          return
        }
        console.log(`Mód: ${view.workspace.mode === 'demo' ? 'Demó' : 'Éles'}\n`)
        table(['Modul', 'Menüben', 'Leírás'], view.modules.map((m) => [m.id, m.on ? 'igen' : 'nem', m.summary]))
        console.log(`\nKövetkező lépés: ${view.nextStep}`)
        console.log('Részletek egy modulról: haszno modules show <modul>')
      } catch (err) {
        writeCliError(err)
        process.exitCode = 1
      }
    })

  // ── haszno modules on <moduleId> ───────────────────────────────────────────

  modules
    .command('on <moduleId>')
    .description('Modul bekapcsolása — a menüje azonnal megjelenik a Haszno appban (fizetős modulnál fizetési linket ad)')
    .action(async (input: string, _opts, cmd) => {
      const id = moduleArg(input)
      if (!id) return
      try {
        const result = await client.modules.enable(id)
        if (isJsonMode(cmd)) process.stdout.write(JSON.stringify(result, null, 2) + '\n')
        else printSwitch(result)
      } catch (err) {
        writeCliError(err)
        process.exitCode = 1
      }
    })

  // ── haszno modules off <moduleId> ──────────────────────────────────────────

  modules
    .command('off <moduleId>')
    .description('Modul kikapcsolása — a menüje eltűnik az appból (fizetett időszak a végéig fut)')
    .option('--yes', 'Megerősítés (kötelező)')
    .action(async (input: string, opts: { yes?: boolean }, cmd) => {
      const id = moduleArg(input)
      if (!id) return
      if (!opts.yes) {
        console.log(`Modul kikapcsolása: ${id}. Add meg a --yes kapcsolót a megerősítéshez.`)
        process.exitCode = 1
        return
      }
      try {
        const result = await client.modules.disable(id)
        if (isJsonMode(cmd)) process.stdout.write(JSON.stringify(result, null, 2) + '\n')
        else printSwitch(result)
      } catch (err) {
        writeCliError(err)
        process.exitCode = 1
      }
    })

  // ── haszno modules enable <moduleId> ───────────────────────────────────────

  modules
    .command('enable <moduleId>')
    .description('Előfizetés indítása (régebbi út; agenteknek: haszno modules on)')
    .option('--yes', 'Megerősítés kihagyása')
    .action(async (input: string, opts: { yes?: boolean }, cmd) => {
      const moduleId = moduleArg(input)
      if (!moduleId) return
      if (!opts.yes) {
        console.log(`Modul aktiválása: ${moduleId}`)
        console.log('Add meg a --yes kapcsolót a megerősítéshez.')
        process.exitCode = 1
        return
      }
      try {
        const result = await client.modules.activate(moduleId)
        if (isJsonMode(cmd)) {
          process.stdout.write(JSON.stringify(result, null, 2) + '\n')
        } else if (result.checkout?.redirectUrl) {
          console.log(`Modul: ${moduleId}`)
          console.log(`Állapot: ${result.status}`)
          console.log(`Összeg: ${result.checkout.amountHuf} HUF`)
          console.log(`Rendelési szám: ${result.checkout.orderRef}`)
          console.log(`\nFizetési link:\n  ${result.checkout.redirectUrl}`)
          console.log('\nNyisd meg a linket a böngészőben a fizetés befejezéséhez.')
          console.log('A modul csak a sikeres fizetés után aktív.')
        } else {
          console.log(`Modul aktiválva: ${moduleId} (állapot: ${result.status})`)
          if (result.message) console.log(result.message)
        }
      } catch (err) {
        writeCliError(err)
        process.exitCode = 1
      }
    })

  // ── haszno modules cancel <moduleId> ───────────────────────────────────────

  modules
    .command('cancel <moduleId>')
    .description('Modul előfizetés lemondása (az időszak végéig aktív marad)')
    .option('--yes', 'Megerősítés kihagyása')
    .action(async (input: string, opts: { yes?: boolean }, cmd) => {
      const moduleId = moduleArg(input)
      if (!moduleId) return
      if (!opts.yes) {
        console.log(`Modul lemondása: ${moduleId}. Add meg a --yes kapcsolót a megerősítéshez.`)
        process.exitCode = 1
        return
      }
      try {
        const result = await client.modules.cancel(moduleId)
        if (isJsonMode(cmd)) {
          process.stdout.write(JSON.stringify(result, null, 2) + '\n')
        } else {
          console.log(`Modul lemondva: ${result.moduleId} (állapot: ${result.status})`)
          console.log('A modul az előfizetési időszak végéig aktív marad.')
        }
      } catch (err) {
        writeCliError(err)
        process.exitCode = 1
      }
    })

  // ── haszno modules resume <moduleId> ───────────────────────────────────────

  modules
    .command('resume <moduleId>')
    .description('Lemondott modul újraindítása (csak akkor, ha az időszak még nem járt le)')
    .option('--yes', 'Megerősítés kihagyása')
    .action(async (input: string, opts: { yes?: boolean }, cmd) => {
      const moduleId = moduleArg(input)
      if (!moduleId) return
      if (!opts.yes) {
        console.log(`Modul újraindítása: ${moduleId}. Add meg a --yes kapcsolót a megerősítéshez.`)
        process.exitCode = 1
        return
      }
      try {
        const result = await client.modules.resume(moduleId)
        if (isJsonMode(cmd)) {
          process.stdout.write(JSON.stringify(result, null, 2) + '\n')
        } else {
          console.log(`Modul újraindítva: ${result.moduleId} (állapot: ${result.status})`)
        }
      } catch (err) {
        writeCliError(err)
        process.exitCode = 1
      }
    })
}
