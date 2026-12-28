/**
 * CLI commands — the e-mail templates of Haszno Mail („levélsablonok”), through the hosted haszno_email_template_* tools.
 *
 *   haszno mail-templates [list]                                    the shop's templates
 *   haszno mail-templates starters                                  the ready letters a new one can begin from
 *   haszno mail-templates get <id>                                  outline, version, variables, last changes, offered variants
 *   haszno mail-templates create <name> [--starter s | --copy-of id]   a new draft
 *   haszno mail-templates edit <id> --ops <json|@file|-> --base-version n [--group g] [--client c]
 *   haszno mail-templates check <id> [--links]                      what to put right before it goes out
 *   haszno mail-templates preview <id> [--vars <json|@file|->] [--html <file>]
 *   haszno mail-templates variants <id> --title t --variants <json|@file|-> --base-version n [--group g]   offers 2-3 ways, the owner chooses
 *   haszno mail-templates undo <id> (--change <version> | --group g) [--client c]
 *   haszno mail-templates publish <id> [--expected-version n --yes]   preview; with --yes the owner is asked
 *   haszno mail-templates guide                                     blocks, ops and advice for a good letter
 *
 * create, edit, variants and undo change the draft at once: nothing is sent, and every edit can be taken back. Publishing is the
 * owner's: --yes only puts the request on the Jóváhagyás page. (`--version` would print the version of the CLI itself.)
 *
 * Exit codes: 0 success, preview or a request that waits, 1 server error, 2 bad input.
 */
import { writeFileSync } from 'node:fs'
import type { Command } from 'commander'
import { failCli } from '../client/cli-error.js'
import { HasznoApiError } from '../client/error.js'
import type { HttpOptions } from '../client/http.js'
import { callMcpTool } from '../client/mcp.js'
import { mcpJson } from '../client/mcp-json.js'
import { parseWhole } from '../client/numbers.js'
import { answer, clean, cut, refuseExtraWords, table, wantsJson, whole } from '../client/text.js'
import { localTimeOf } from '../client/time.js'
import { readJsonArg } from '../client/tool-args.js'

interface Row { id: number; name: string; subject: string; version: number; published_version: number | null; updated_at: string }
interface List { templates: Row[]; starters?: string[]; page: string }
interface Warning { code: string; message: string; block?: string; about?: string; blocking: boolean; fix?: unknown[] }
interface Variable { name: string; fallback: string | null }
interface Template extends Row {
  outline: string[]; variables?: Variable[]; page: string
  changes?: { version: number; by: string; group: string | null; kinds: string[]; undone: boolean; at: string }[]
  variants?: { set: number; title: string; state: string; chosen: string | null; variants: { id: string; title: string }[] }[]
}
interface Saved { version: number; client: string; group: string | null; outline: string[]; rebased?: boolean; warnings?: Warning[]; page: string }
interface Rendered { subject: string; text: string; size: number; warnings: Warning[]; html?: string; page: string }

const PAGE = 'https://haszno.com/app/mailer/sablonok'
const APPROVALS = 'https://haszno.com/app/jovahagyas'
const MAX_NAME = 80
const STARTERS: Record<string, string> = {
  welcome: 'üdvözlő levél', 'password-reset': 'jelszó-visszaállítás', 'login-code': 'belépési kód', 'order-confirmation': 'rendelés visszaigazolása',
  shipped: 'csomag feladva', invoice: 'számla', cart: 'kosáremlékeztető', newsletter: 'hírlevél', sale: 'akció', invitation: 'meghívó',
}
const SET_STATE: Record<string, string> = { open: 'választásra vár', chosen: 'választottak', dismissed: 'elvetve' }
/** As the server takes them. */
const GROUP = /^[\w-]{1,60}$/
const CLIENT = /^[\w-]{1,40}$/

/** Letters are written by other people: a text of several lines is cleaned line by line. */
const paragraphs = (text: unknown) => String(text ?? '').split(/\r?\n/).map((line) => clean(line))
/** The outline is indented by its columns. */
const outlineLines = (outline: string[] = []) => outline.map((line) => `  ${/^ */.exec(line)![0]}${clean(line)}`)
const published = (t: Row) => (t.published_version === null ? 'nincs közzétéve' : t.published_version === t.version ? 'közzétéve' : `közzétéve a ${t.published_version}. verzió, a vázlat újabb`)

function warningLines(id: number, warnings: Warning[] | undefined): string[] {
  if (!warnings) return [`A figyelmeztetéseket most nem sikerült lekérni: haszno mail-templates check ${id}`]
  if (!warnings.length) return ['Nincs mit javítani rajta.']
  return warnings.map((w) => `${w.blocking ? 'JAVÍTANDÓ' : 'figyelmeztetés'}: ${clean(w.message)}${w.about ? ` (${clean(w.about)})` : ''}${w.block ? ` [${clean(w.block)}]` : ''}`).concat(
    warnings.some((w) => w.fix) ? ['Kész javítások (a fix mező az edit --ops értéke): --json'] : [])
}

/** A refusal has its words in the first line, and its code and details as JSON in the last one. */
export function refusal(error: unknown): unknown {
  if (!(error instanceof HasznoApiError)) return error
  const at = error.message.lastIndexOf('\n{')
  if (at < 0) return error
  let more: { code?: string; field?: string; op?: number; current_version?: number }
  try {
    more = JSON.parse(error.message.slice(at + 1)) as typeof more
  } catch {
    return error
  }
  const where = [
    more.op !== undefined && `művelet: ${more.op}`, more.field && `mező: ${more.field}`, more.current_version !== undefined && `a vázlat mostani verziója: ${more.current_version}`,
  ].filter(Boolean)
  return new HasznoApiError(error.status, `${error.message.slice(0, at)}${where.length ? ` (${where.join(', ')})` : ''}`, more.code ?? error.code, error.requestId, error.docs)
}

export function registerMailTemplatesCommands(program: Command, opts: HttpOptions): void {
  const tool = <T>(name: string, args: Record<string, unknown> = {}): Promise<T> =>
    mcpJson<T>(name, Object.fromEntries(Object.entries(args).filter(([, value]) => value !== undefined)), opts).catch((error: unknown) => { throw refusal(error) })

  const positive = (text: string, what: string, json: boolean): number => {
    const n = parseWhole(text)
    if (!(n >= 1 && Number.isSafeInteger(n))) failCli(`Érvénytelen ${what}: "${text}". Pozitív egész számot adj meg.`, 2, { json })
    return n
  }
  const jsonArg = (value: string, flag: string, json: boolean): unknown => {
    try {
      return readJsonArg(value, flag)
    } catch (error) {
      return failCli(error, 2, { json })
    }
  }
  const tag = (value: string | undefined, flag: string, form: RegExp, json: boolean) => {
    if (value !== undefined && !form.test(value)) failCli(`Érvénytelen ${flag} érték: betű, számjegy, - és _ lehet benne.`, 2, { json })
    return value
  }
  const savedLines = (id: number) => (saved: Saved): string[] => [
    `Elmentve a vázlatba, az új verzió: ${saved.version}.${saved.rebased ? ' Közben más is módosította, az ő változtatása is megmaradt.' : ''}`, '', ...outlineLines(saved.outline), '',
    ...warningLines(id, saved.warnings), '', `Visszavonás: haszno mail-templates undo ${id} --change ${saved.version}`,
    `Következő szerkesztés: --base-version ${saved.version} --client ${clean(saved.client)}${saved.group && saved.group !== saved.client ? ` --group ${clean(saved.group)}` : ''}`,
    'A kimenő levelek a közzétett verziót használják, azok nem változtak.', clean(saved.page) || `${PAGE}/${id}`,
  ]

  const templates = program.command('mail-templates').alias('levelsablonok')
    .description('E-mail sablonok (levélsablonok) a Haszno Mailben: lista, szerkesztés, ellenőrzés, változatok, közzététel kérése')

  templates.command('list', { isDefault: true })
    .description('A bolt levélsablonjai (ez fut a puszta haszno mail-templates parancsra is)')
    .action(async (_o: object, cmd: Command) => {
      refuseExtraWords(cmd)
      await answer(cmd, opts, () => tool<List>('haszno_email_templates_list'), ({ templates: rows, page }) => (rows.length ? [
        ...table(['ID', 'Név', 'Tárgy', 'Verzió', 'Állapot', 'Módosítva'], rows.map((t) => [
          String(t.id), cut(clean(t.name), 40), cut(clean(t.subject), 50), String(t.version), published(t), localTimeOf(t.updated_at),
        ])), '', `Egy sablon: haszno mail-templates get ${rows[0]!.id}`, clean(page) || PAGE,
      ] : ['Még nincs levélsablonod. Kész kiindulások: haszno mail-templates starters']))
    })

  templates.command('starters')
    .description('Kész levelek, amelyekből új sablon indítható')
    .action(async (_o: object, cmd: Command) => {
      await answer(cmd, opts, async () => ({ starters: (await tool<List>('haszno_email_templates_list')).starters ?? [] }), ({ starters }) => (starters.length ? [
        ...table(['Azonosító', 'Mire való'], starters.map((id) => [clean(id), STARTERS[id] ?? ''])),
        '', `Új sablon belőle: haszno mail-templates create "Üdvözlő levél" --starter ${clean(starters[0])}`,
      ] : ['Ez a szerver nem ad kész kiindulásokat.']))
    })

  templates.command('get <id>')
    .description('Egy sablon vázlata: tagolás a blokkok azonosítóival, verzió, változók, utolsó módosítások. A teljes dokumentum: --json')
    .action(async (text: string, _o: object, cmd: Command) => {
      const id = positive(text, 'azonosító', wantsJson(cmd))
      await answer(cmd, opts, () => tool<Template>('haszno_email_template_get', { id }), (t) => [
        `#${t.id}  ${clean(t.name)}  (${t.version}. verzió, ${published(t)})`, `Tárgy: ${clean(t.subject) || '–'}`, '', ...outlineLines(t.outline),
        ...(t.variables?.length ? ['', 'Változók:', ...t.variables.map((v) => `  ${clean(v.name)}${v.fallback === null ? '' : ` (ha nincs megadva: ${clean(v.fallback)})`}`)] : []),
        ...(t.changes?.length ? ['', 'Utolsó módosítások:', ...t.changes.map((c) => `  ${c.version}.  ${localTimeOf(c.at)}  ${c.by === 'person' ? 'ember' : 'ügynök'}  ${c.kinds.map(clean).join(', ')}${c.group ? `  (csoport: ${clean(c.group)})` : ''}${c.undone ? '  visszavonva' : ''}`)] : []),
        ...(t.variants?.length ? ['', 'Felajánlott változatok:', ...t.variants.map((s) => `  ${clean(s.title)} (${SET_STATE[s.state] ?? clean(s.state)}): ${s.variants.map((v) => `${clean(v.title)}${v.id === s.chosen ? ' ✓' : ''}`).join(' | ')}`)] : []),
        '', `Szerkesztés: haszno mail-templates edit ${t.id} --base-version ${t.version} --ops @muveletek.json`, clean(t.page) || `${PAGE}/${t.id}`,
      ])
    })

  templates.command('create <név>')
    .description('Új sablon vázlata: kész levélből, egy másik sablon másolataként vagy üresen')
    .option('--starter <azonosító>', 'kész levél (haszno mail-templates starters)')
    .option('--copy-of <id>', 'másolat erről a sablonról; az eredeti nem változik')
    .action(async (typed: string, o: { starter?: string; copyOf?: string }, cmd: Command) => {
      const json = wantsJson(cmd)
      const name = typed.trim()
      if (!name || name.length > MAX_NAME) failCli(`A sablon neve 1–${MAX_NAME} karakter lehet.`, 2, { json })
      if (o.starter !== undefined && o.copyOf !== undefined) failCli('A --starter és a --copy-of közül csak egyet adj meg.', 2, { json })
      const copy_of = o.copyOf === undefined ? undefined : positive(o.copyOf, '--copy-of érték', json)
      await answer(cmd, opts, () => tool<Template>('haszno_email_template_create', { name, starter: o.starter, copy_of }), (t) => [
        `Létrejött a #${t.id} sablon vázlata (${t.version}. verzió).`, '', ...outlineLines(t.outline), '',
        `Szerkesztés: haszno mail-templates edit ${t.id} --base-version ${t.version} --ops @muveletek.json`, clean(t.page) || `${PAGE}/${t.id}`,
      ])
    })

  const baseOpt = ['--base-version <n>', 'a verzió, amelyet utoljára olvastál (get vagy az előző edit version mezője)'] as const
  const groupOpt = ['--group <azonosító>', 'egy kérés összes módosításának közös azonosítója, hogy egyben visszavonható legyen'] as const
  const clientOpt = ['--client <azonosító>', 'az előző szerkesztésed client értéke: a saját korábbi módosításod így nem számít ütközésnek'] as const

  templates.command('edit <id>')
    .description('A vázlat módosítása műveletekkel, mind vagy egyik sem. Azonnal ment, visszavonható; a kimenő leveleket nem változtatja meg')
    .requiredOption('--ops <json>', 'a műveletek tömbje: JSON, @fájl vagy - (szabványos bemenet)')
    .requiredOption(...baseOpt).option(...groupOpt).option(...clientOpt)
    .addHelpText('after', '\nPélda: --ops \'[{"op":"update","id":"<blokk>","props":{"label":"Megnézem"}}]\'\nA műveletek és blokkok leírása: haszno mail-templates guide')
    .action(async (text: string, o: { ops: string; baseVersion: string; group?: string; client?: string }, cmd: Command) => {
      const json = wantsJson(cmd)
      const id = positive(text, 'azonosító', json)
      const base_version = positive(o.baseVersion, '--base-version érték', json)
      const group = tag(o.group, '--group', GROUP, json)
      const client = tag(o.client, '--client', CLIENT, json)
      const ops = jsonArg(o.ops, '--ops', json)
      if (!Array.isArray(ops) || !ops.length) failCli('A(z) --ops műveletek nem üres tömbje legyen.', 2, { json })
      await answer(cmd, opts, () => tool<Saved>('haszno_email_template_edit', { id, base_version, ops, group, client }), savedLines(id))
    })

  templates.command('check <id>')
    .description('Mit kell javítani a vázlaton, mielőtt kimegy: linkek, képek, tárgy, kontraszt, változók, leiratkozás')
    .option('--links', 'a levél linkjeit is megnyitja (legfeljebb 5 másodperc)')
    .action(async (text: string, o: { links?: boolean }, cmd: Command) => {
      const id = positive(text, 'azonosító', wantsJson(cmd))
      await answer(cmd, opts, () => tool<{ version: number; size: number; findings: Warning[]; page: string }>('haszno_email_template_check', { id, links: o.links }), (r) => [
        `${r.version}. verzió, ${whole(r.size / 1024)} kB`, '', ...warningLines(id, r.findings), '', clean(r.page) || `${PAGE}/${id}`,
      ])
    })

  templates.command('preview <id>')
    .description('Hogyan olvasható a vázlat: tárgy, szöveg, figyelmeztetések. Nem küld és nem ment semmit')
    .option('--vars <json>', 'a változók értékei, például {"first_name":"Anna"}: JSON, @fájl vagy -')
    .option('--html <fájl>', 'a kész HTML mentése ebbe a fájlba, böngészőben megnézhető')
    .action(async (text: string, o: { vars?: string; html?: string }, cmd: Command) => {
      const json = wantsJson(cmd)
      const id = positive(text, 'azonosító', json)
      const variables = o.vars === undefined ? undefined : jsonArg(o.vars, '--vars', json)
      if (variables !== undefined && (variables === null || typeof variables !== 'object' || Array.isArray(variables))) failCli('A(z) --vars objektum legyen.', 2, { json })
      await answer(cmd, opts, async () => {
        const { html, ...letter } = await tool<Rendered>('haszno_email_template_preview', { id, variables, includeHtml: o.html === undefined ? undefined : true })
        if (o.html === undefined) return letter
        if (typeof html !== 'string') throw new Error('A szerver nem küldött HTML-t, a fájl nem készült el.')
        writeFileSync(o.html, html)
        return { ...letter, htmlFile: o.html }
      }, (letter: Rendered & { htmlFile?: string }) => [
        `Tárgy: ${clean(letter.subject) || '–'}`, '', ...paragraphs(letter.text), '', ...warningLines(id, letter.warnings), '',
        ...(letter.htmlFile ? [`HTML: ${letter.htmlFile}`] : []), clean(letter.page) || `${PAGE}/${id}`,
      ])
    })

  templates.command('variants <id>')
    .description('Két-három változat felajánlása (tárgy, egy blokk vagy a kinézet). A levél nem változik, a tulajdonos választ a szerkesztőben')
    .requiredOption('--title <szöveg>', 'minek a változatai, röviden: „Három tárgy”')
    .requiredOption('--variants <json>', '2–3 változat: [{"title":"…","ops":[…]}, …]: JSON, @fájl vagy -')
    .requiredOption(...baseOpt).option(...groupOpt)
    .addHelpText('after', '\nA már felajánlottakat a haszno mail-templates get <id> mutatja.')
    .action(async (text: string, o: { title: string; variants: string; baseVersion: string; group?: string }, cmd: Command) => {
      const json = wantsJson(cmd)
      const id = positive(text, 'azonosító', json)
      const base_version = positive(o.baseVersion, '--base-version érték', json)
      const group = tag(o.group, '--group', GROUP, json)
      const variants = jsonArg(o.variants, '--variants', json)
      if (!Array.isArray(variants) || variants.length < 2 || variants.length > 3) failCli('A(z) --variants két vagy három változat tömbje legyen.', 2, { json })
      await answer(cmd, opts, () => tool<{ variants: { id: string; title: string }[]; page: string }>('haszno_email_template_variants', { id, base_version, title: o.title, variants, group }), (r) => [
        `Felajánlva: ${r.variants.map((v) => clean(v.title)).join(' | ')}`, 'A levél nem változott. A tulajdonos itt választ:', clean(r.page) || `${PAGE}/${id}`,
      ])
    })

  templates.command('undo <id>')
    .description('Egy módosítás, vagy egy kérés összes módosításának visszavonása a vázlatban')
    .option('--change <verzió>', 'a verzió, amelyet a visszavonandó módosítás hozott létre (get: Utolsó módosítások)')
    .option('--group <azonosító>', 'egy kérés minden módosítása egyszerre')
    .option(...clientOpt)
    .action(async (text: string, o: { change?: string; group?: string; client?: string }, cmd: Command) => {
      const json = wantsJson(cmd)
      const id = positive(text, 'azonosító', json)
      if ((o.change === undefined) === (o.group === undefined)) failCli('Add meg, mit vonjunk vissza: --change <verzió> vagy --group <azonosító>.', 2, { json })
      const version = o.change === undefined ? undefined : positive(o.change, '--change érték', json)
      const group = tag(o.group, '--group', GROUP, json)
      const client = tag(o.client, '--client', CLIENT, json)
      await answer(cmd, opts, () => tool<Saved>('haszno_email_template_undo', { id, version, group, client }), savedLines(id))
    })

  templates.command('publish <id>')
    .description('Közzététel kérése a tulajdonostól. Alapból csak előnézet; a kérés elküldése: --expected-version <n> --yes')
    .option('--expected-version <n>', 'a vázlat verziója az előnézetből: pontosan ezt hagyja jóvá a tulajdonos')
    .option('--yes', 'a kérés elküldése a tulajdonosnak')
    .action(async (text: string, o: { expectedVersion?: string; yes?: boolean }, cmd: Command) => {
      const json = wantsJson(cmd)
      const id = positive(text, 'azonosító', json)
      const version = o.expectedVersion === undefined ? undefined : positive(o.expectedVersion, '--expected-version érték', json)
      if (!o.yes) {
        return answer(cmd, opts, () => tool<Rendered & { name: string; version: number; published_version: number | null }>('haszno_email_template_publish', { id }), (t) => [
          'ELŐNÉZET, nem kértünk és nem tettünk közzé semmit.', '', `${clean(t.name)}, ${t.version}. verzió${t.published_version === null ? '' : ` (most a ${t.published_version}. van közzétéve)`}`,
          `Tárgy: ${clean(t.subject) || '–'}`, '', ...paragraphs(t.text), '', ...warningLines(id, t.warnings), '',
          t.warnings.some((w) => w.blocking) ? 'Előbb a JAVÍTANDÓ hibákat kell rendbe tenni, addig nem tehető közzé.'
            : `Kérés a tulajdonosnak: haszno mail-templates publish ${id} --expected-version ${t.version} --yes`,
        ])
      }
      if (version === undefined) {
        failCli('Add meg az előnézetben látott verziót is: --expected-version <n>', 2, { json, hint: `Az előnézet: haszno mail-templates publish ${id}` })
      }
      await answer(cmd, opts, async () => {
        const asked = await tool<{ pending?: boolean; approvalUrl?: string; expiresAt?: string }>('haszno_email_template_publish', { id, version, confirm: true })
        if (!asked.pending) throw new Error('A szerver nem erősítette meg a kérést. Ami jóváhagyásra vár: haszno approvals')
        return asked
      }, (asked) => [
        'Még nem változott semmi: a közzététel a tulajdonos jóváhagyására vár. Ne küldd újra.', `Jóváhagyás: ${clean(asked.approvalUrl) || APPROVALS}`,
        ...(asked.expiresAt ? [`Eddig érvényes: ${localTimeOf(asked.expiresAt)}`] : []), 'Ha közben módosul a vázlat, új kérés kell.',
      ])
    })

  templates.command('guide')
    .description('Útmutató az ügynöknek: blokkok, műveletek, változók, és mitől jó egy levél (angolul)')
    .action(async (_o: object, cmd: Command) => {
      await answer(cmd, opts, async () => ({ text: await callMcpTool('haszno_email_template_skill', {}, opts) }), ({ text }) => [text])
    })
}
