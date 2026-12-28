/**
 * CLI commands — known vulnerabilities in the shop's plugins and packages („Boltbiztonság”).
 *
 *   haszno security [--site <id>] [--fail-on high|critical]     sites and open findings (GET /api/shop-security)
 *   haszno security plan <siteId>                               what could be updated (GET /api/shop-security/sites/:id/repair)
 *
 * Read only: a repair is started by the signed-in owner, on the page. The routes open only to a browser session when called
 * directly, so they go through haszno_api_call, which cuts long answers: `incomplete`.
 * No finding is not the same as safe: it is only said of what was read and compared, and nothing else passes --fail-on.
 *
 * Exit codes: 0 read (with --fail-on: read whole, and no such finding is open); 1 error; 2 bad input; only with --fail-on:
 * 3 such a finding is open; 4 the check could not be read or was not finished.
 */
import type { Command } from 'commander'
import { failCli } from '../client/cli-error.js'
import type { HttpOptions } from '../client/http.js'
import { apiCall } from '../client/mcp-json.js'
import { parseWhole } from '../client/numbers.js'
import { answer, clean, cut, notOffered, printJson, printLines, refuseExtraWords, table, wantsJson } from '../client/text.js'
import { localTimeOf } from '../client/time.js'

const SEVERITIES = ['critical', 'high', 'moderate', 'low', 'unknown'] as const
type Severity = (typeof SEVERITIES)[number]
interface Finding { id: string; title: string; severity: Severity; url: string; fixedIn: string | null; cve: string | null; name: string; packageTitle: string | null; version: string; status: string }
interface Site {
  id: number; kind: string; name: string; state: string; packages: number; unknownPackages: number; leftOut?: number
  readAt: string | null; checkedAt: string | null; counts: Record<Severity, number>; findings: Finding[]
  /** Set by the CLI: the answer was cut inside the findings of this site. */
  incomplete?: true
}
interface Security { sites: Site[]; demo?: true; incomplete?: true }
interface Verdict { failOn: string; result: 'pass' | 'found' | 'not_checked'; open: number; reasons: string[] }

interface Item { name: string; title: string | null; from: string; to: string | null; state: string; why?: string }
interface Repair { state: string; createdAt: string; finishedAt: string | null; checks: { name: string; state: string }[]; prUrl: string | null }
interface Plan { state: string; items: Item[]; why?: string; reason?: string; autoOn: boolean; last: Repair | null; incomplete?: true }

const PAGE = 'https://haszno.com/app/boltbiztonsag'
const FOUND = 3
const NOT_CHECKED = 4
const DAY_MS = 86_400_000
/** Every package is compared daily: an older comparison means that nobody has looked since. */
const COMPARED_DAYS = 3
/** The server reads a WooCommerce store daily. A list of npm packages only changes when a build sends it, and the server's own lists count for a week. */
const READ_DAYS = { woocommerce: 3, node: 7 }

const SEVERITY: Record<Severity, string> = { critical: 'kritikus', high: 'magas', moderate: 'közepes', low: 'alacsony', unknown: 'ismeretlen' }
const FAIL_ON: Record<string, Severity[]> = { critical: ['critical'], high: ['critical', 'high'] }
const STATE: Record<string, string> = {
  new: 'még nem olvastuk ki', limited: 'a kulcs vagy a csomaglista miatt nem nézhető át teljesen', failed: 'legutóbb nem válaszolt', off: 'a bekötése most nem működik',
}

const fresh = (at: string | null, days: number) => at !== null && Date.now() - Date.parse(at) < days * DAY_MS
const readDays = (s: Site) => (s.kind === 'woocommerce' ? READ_DAYS.woocommerce : READ_DAYS.node)
/** Why the absence of a finding at this site proves nothing; undefined: everything that can be compared was compared. */
const notChecked = (s: Site): string | undefined => (s.state !== 'ok' ? STATE[s.state] ?? `ismeretlen állapot: ${clean(s.state)}`
  : !s.checkedAt ? 'még nem vetettük össze minden verzióját az ismert hibákkal'
    : !fresh(s.checkedAt, COMPARED_DAYS) ? `az utolsó összevetés ${COMPARED_DAYS} napnál régebbi: ${localTimeOf(s.checkedAt)}`
      : !fresh(s.readAt, readDays(s)) ? `a csomagok listája ${readDays(s)} napnál régebbi: ${localTimeOf(s.readAt ?? '')}. ${s.kind === 'woocommerce' ? 'Olvastasd be újra a lapon' : 'Küldd be újra a buildből'}`
        : s.leftOut ? `${s.leftOut} csomag kimaradt a figyelésből, mert nem a nyilvános npm-ből jön` : undefined)
const opened = (s: Site) => SEVERITIES.reduce((n, severity) => n + s.counts[severity], 0)

async function loadSites(opts: HttpOptions, only: number | undefined): Promise<Security> {
  const { data, incomplete, cutItem } = await apiCall<Security>('GET', '/api/shop-security', opts)
  if (!Array.isArray(data.sites) && !incomplete) throw new Error('A szerver nem adott értelmezhető listát.')
  // The counts stand before the findings, so they are known of the site in which the answer was cut.
  const cutSite = cutItem?.['counts'] ? [{ findings: [], ...cutItem, incomplete: true } as unknown as Site] : []
  const sites = [...data.sites ?? [], ...cutSite].filter((s) => only === undefined || s.id === only)
  // A count that is not there must never read as none.
  if (sites.some((s) => SEVERITIES.some((severity) => !Number.isInteger(s.counts?.[severity])))) throw new Error('A szerver nem adott értelmezhető listát.')
  const missing = incomplete && !(only !== undefined && sites.length)
  if (only !== undefined && !sites.length && !incomplete) throw new Error(`Nincs ilyen figyelt oldal: ${only}. Az azonosítók: haszno security`)
  return { sites, ...(data.demo && { demo: true as const }), ...(missing && { incomplete: true as const }) }
}

/** A known finding decides at once; otherwise everything that was not looked at does. */
function judge({ sites, demo, incomplete }: Security, failOn: string): Verdict {
  const open = sites.reduce((n, s) => n + FAIL_ON[failOn]!.reduce((sum, severity) => sum + s.counts[severity], 0), 0)
  const reasons = [
    ...(demo ? ['példaadatok érkeztek, nem a te boltjaid'] : []),
    ...(incomplete ? ['a lista túl hosszú, nem érkezett meg minden oldal (egy oldal: --site <id>)'] : sites.length ? [] : ['egy oldalad sincs figyelve']),
    ...sites.flatMap((s) => {
      const why = notChecked(s) ?? (s.counts.unknown ? `${s.counts.unknown} hibának nem ismert a súlyossága` : undefined)
      return why ? [`${clean(s.name)} (${s.id}): ${why}`] : []
    }),
  ]
  return { failOn, open, reasons, result: open && !demo ? 'found' : reasons.length ? 'not_checked' : 'pass' }
}

function siteLines(s: Site): string[] {
  const open = s.findings.filter((f) => f.status === 'open')
  const why = notChecked(s)
  const total = opened(s)
  return [
    '', `#${s.id}  ${clean(s.name)}  (${s.kind === 'woocommerce' ? 'WooCommerce' : 'csomaglista'}, ${s.packages} csomag)`,
    `  Csomagok beolvasva: ${localTimeOf(s.readAt ?? '')}, összevetve: ${localTimeOf(s.checkedAt ?? '')}`,
    ...(why ? [`  NEM TELJES: ${why}. Amit itt nem látsz, attól még lehet hibás.`] : []),
    ...(total ? [`  Nyitott: ${SEVERITIES.filter((severity) => s.counts[severity]).map((severity) => `${s.counts[severity]} ${SEVERITY[severity]}`).join(', ')}`]
      : why ? [] : [`  Nincs ismert sérülékenység az összevetett csomagokban.`]),
    ...(s.unknownPackages ? [`  ${s.unknownPackages} csomagról nincs adat, azokat nem tudjuk összevetni.`] : []),
    ...open.flatMap((f) => [
      `  - [${SEVERITY[f.severity] ?? clean(f.severity)}] ${clean(f.packageTitle) || clean(f.name)} ${clean(f.version)}: ${cut(clean(f.title), 140)}`,
      `      ${f.fixedIn ? `Javítva ebben: ${clean(f.fixedIn)}` : 'Javított verziót még nem ismerünk'}  ${clean(f.cve) || clean(f.id)}  ${clean(f.url)}`,
    ]),
    ...(total > open.length ? [`  … ${s.incomplete ? 'a hibák listája nem fért bele a válaszba' : `és még ${total - open.length}`}: ${PAGE}`] : []),
  ]
}

const listLines = ({ sites, demo, incomplete }: Security): string[] => [
  ...(demo ? ['PÉLDAADATOK: ezek nem a te boltjaid.'] : []),
  ...(sites.length ? ['Figyelt oldalak és ismert sérülékenységeik:', ...sites.flatMap(siteLines)] : incomplete ? [] : [`Még nincs figyelt oldalad. A bekötött WooCommerce-boltok maguktól ide kerülnek: ${PAGE}`]),
  ...(incomplete ? ['', `HIÁNYOS LISTA: nem fért bele minden oldal a válaszba. Mind: ${PAGE}`] : []),
  ...(sites.some(opened) ? ['', `Mi frissíthető: haszno security plan ${sites.find(opened)!.id}`, `Javítást a bejelentkezett tulajdonos indíthat: ${PAGE}`] : []),
]

const PLAN: Record<string, string> = {
  ready: 'A javítás elindítható.', plugin_missing: 'A javításhoz a Haszno bővítménye kell a WordPressben. Letöltés a lapon.', plugin_old: 'Előbb frissítsd a Haszno bővítményét a WordPressben.',
  not_allowed: 'Előbb engedélyezd a javítást a WordPressben, rendszergazdaként.', repo_missing: 'Előbb válaszd ki a lapon, melyik GitHub-repóhoz tartozik ez a csomaglista.',
  no_write: 'A bekötés csak olvashat: a javításhoz írási jog kell.', unavailable: 'Innen most nem javítható.',
}
const BLOCK: Record<string, string> = {
  multisite: 'Több oldalból álló WordPress-hálózatban nem frissítünk.', files_locked: 'A WordPress beállítása tiltja a bővítmények frissítését (DISALLOW_FILE_MODS).',
  no_file_access: 'Ezen a tárhelyen a WordPress nem írhatja a bővítmények fájljait.', read_key: 'A bolt kulcsa csak olvashat.', no_right: 'A bolt kulcsa nem rendszergazdához tartozik.',
  no_answer: 'Most nem jött válasz. Próbáld újra kicsit később.', not_connected: 'A bolt bekötése most nem működik.', unsupported: 'Ezt a projektet nem tudjuk magától javítani.',
}
const ITEM: Record<string, string> = { todo: 'sorra kerül', updated: 'frissítve', undone: 'visszatéve', skipped: 'marad', failed: 'nem sikerült' }
const WHY: Record<string, string> = {
  major: 'új főverzió kellene hozzá, azt nem telepítjük helyetted', no_fix: 'még nincs ismert javított verzió', not_updatable: 'magától nem frissíthető', too_young: 'a javítás 3 napnál fiatalabb, várunk vele',
  broke_shop: 'az új verzióval elromlott a bolt', broke_build: 'az új verzióval hibás lett a build', not_allowed: 'nem kaptunk rá engedélyt', error: 'nem tudtuk végigvinni',
  stuck: 'az új verzióval baj van, és a régit nem tudtuk visszatenni: nézd meg most a boltodat', tried: 'ezt a verziót egyszer már vissza kellett tenni', no_copy: 'a régi verzió már nincs meg',
}
const REPAIR: Record<string, string> = {
  queued: 'sorban áll', running: 'fut', checking: 'ellenőrzés alatt', waiting: 'elkészült a pull request, rád vár', done: 'kész', partly: 'részben elkészült', undone: 'a régi verziók vannak fenn', failed: 'nem sikerült',
}

function planLines({ state, items, why, reason, last, incomplete }: Plan): string[] {
  const failed = last?.checks.filter((c) => c.state === 'failed').length ?? 0
  const unseen = last?.checks.filter((c) => c.state === 'unknown').length ?? 0
  return [
    PLAN[state] ?? `Állapot: ${clean(state)}`, ...(clean(reason) || why ? [`  ${clean(reason) || (BLOCK[why!] ?? clean(why))}`] : []), '',
    ...(items.length ? table(['Csomag', 'Most', 'Új', 'Mi lesz vele'], items.map((i) => [
      cut(clean(i.title) || clean(i.name), 45), clean(i.from), clean(i.to) || '–', `${ITEM[i.state] ?? clean(i.state)}${i.why ? `: ${WHY[i.why] ?? clean(i.why)}` : ''}`,
    ])) : [incomplete ? 'A csomagok listája nem fért bele a válaszba.' : 'Most nincs frissítendő csomag.']),
    ...(incomplete && items.length ? ['', 'HIÁNYOS LISTA: nem fért bele minden csomag a válaszba.'] : []),
    ...(last ? ['', `Az utolsó javítás (${localTimeOf(last.createdAt)}): ${REPAIR[last.state] ?? clean(last.state)}`,
      ...(failed ? [`  ${failed} ellenőrzés hibás volt utána.`] : []), ...(unseen ? [`  ${unseen} ellenőrzést nem tudtunk elvégezni, azokról nem tudjuk, rendben vannak-e.`] : []),
      ...(clean(last.prUrl) ? [`  ${clean(last.prUrl)}`] : [])] : []),
    '', `Itt semmi nem indult el. Javítást a bejelentkezett tulajdonos indíthat: ${PAGE}`,
  ]
}

export function registerSecurityCommands(program: Command, opts: HttpOptions): void {
  const siteId = (text: string, json: boolean): number => {
    const id = parseWhole(text)
    return id >= 1 && Number.isSafeInteger(id) ? id : failCli(`Érvénytelen oldalazonosító: "${text}". Az azonosítók: haszno security`, 2, { json })
  }

  const security = program.command('security')
    .description('Boltbiztonság: ismert sérülékenységek a boltjaid bővítményeiben és csomagjaiban, és mi frissíthető')

  security.command('list', { isDefault: true })
    .description('Figyelt oldalak és nyitott hibák (ez fut a puszta haszno security parancsra is). CI-hez: --fail-on')
    .option('--site <id>', 'csak ez az oldal')
    .option('--fail-on <szint>', 'CI-hez: high (magas vagy kritikus) vagy critical (csak kritikus)')
    .addHelpText('after', ['', 'Kilépési kódok a --fail-on mellett:',
      '  0  minden oldalt megnéztünk, és nincs nyitott ilyen hiba',
      '  3  van nyitott ilyen hiba',
      '  4  nem sikerült megnézni, vagy nem minden oldalt sikerült (hálózat, kulcs, lassú vagy ki nem olvasott bolt): ez nem jelenti, hogy nincs hiba',
      `     Ide tartozik a ${COMPARED_DAYS} napnál régebbi összevetés, a WooCommerce-boltnál ${READ_DAYS.woocommerce}, npm-listánál ${READ_DAYS.node} napnál régebbi csomaglista,`,
      '     és az is, ha a listából csomagok maradtak ki, mert nem a nyilvános npm-ből jönnek',
      '  2  érvénytelen kapcsolóérték', '',
      'Amelyik beolvasott csomagról nincs adat (például fizetős bővítmény), azt nem tudjuk összevetni: ezt kiírjuk, de a kódot nem változtatja.'].join('\n'))
    .action(async (o: { site?: string; failOn?: string }, cmd: Command) => {
      const json = wantsJson(cmd)
      refuseExtraWords(cmd)
      const only = o.site === undefined ? undefined : siteId(o.site, json)
      const { failOn } = o
      if (failOn === undefined) return answer(cmd, opts, () => loadSites(opts, only), listLines)
      if (!Object.hasOwn(FAIL_ON, failOn)) failCli(`Érvénytelen --fail-on érték: "${failOn}". Lehetséges értékek: high, critical`, 2, { json })
      let data: Security
      let verdict: Verdict
      try {
        data = await loadSites(opts, only)
        verdict = judge(data, failOn)
      } catch (error) {
        return failCli(notOffered(error), NOT_CHECKED, { json })
      }
      if (json) printJson({ ...data, verdict })
      else {
        printLines([...listLines(data), '', ...(verdict.result === 'found' ? [`HIBA: ${verdict.open} nyitott ${failOn === 'high' ? 'magas vagy kritikus' : 'kritikus'} sérülékenység.`]
          : verdict.result === 'pass' ? [`Rendben: nincs nyitott ${failOn === 'high' ? 'magas vagy kritikus' : 'kritikus'} sérülékenység az összevetett csomagokban.`] : []),
        ...(verdict.reasons.length ? ['NEM TELJES AZ ELLENŐRZÉS:', ...verdict.reasons.map((r) => `  - ${r}`)] : [])])
      }
      process.exitCode = { pass: 0, found: FOUND, not_checked: NOT_CHECKED }[verdict.result]
    })

  security.command('plan <oldal>')
    .description('Mit lehetne frissíteni egy oldalon, és hogyan sikerült az utolsó javítás. Nem indít el semmit')
    .action(async (typed: string, _o: object, cmd: Command) => {
      const id = siteId(typed, wantsJson(cmd))
      await answer(cmd, opts, async (): Promise<Plan & { page: string }> => {
        // The server asks the shop itself.
        const { data, incomplete } = await apiCall<Plan>('GET', `/api/shop-security/sites/${id}/repair`, { timeoutMs: 90_000, ...opts })
        if (typeof data.state !== 'string') throw new Error('A szerver nem adott értelmezhető választ.')
        return { ...data, state: data.state, items: data.items ?? [], autoOn: data.autoOn ?? false, last: data.last ?? null, page: PAGE, ...(incomplete && { incomplete: true as const }) }
      }, planLines)
    })
}
