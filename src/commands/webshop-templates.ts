/**
 * CLI commands — the shop's own page templates („saját sablonok”) for its hosted webshop, on /api/webshop/templates.
 *
 *   haszno webshop templates [list]                               the shop's own ones and the ready ones of Haszno
 *   haszno webshop templates get <id|kit>                         one with its blocks (--json: the whole content)
 *   haszno webshop templates save <name> --from-draft [--pages home,rolunk] [--look]
 *   haszno webshop templates save <name> --content <json|@file|->
 *   haszno webshop templates save [name] --id <id> --base-version n (--from-draft | --content …) [--yes]     changes one
 *   haszno webshop templates apply <id|kit> [--pages …] [--no-look] [--copy] [--base-version n --plan-hash h --yes]
 *   haszno webshop templates delete <id> [--base-version n --yes]
 *
 * apply lands in the draft and only with what its preview showed (planHash, baseVersion). Nothing here publishes.
 *
 * Exit codes: 0 success or preview, 1 server error, 2 bad input.
 */
import type { Command } from 'commander'
import { failCli } from '../client/cli-error.js'
import { shellQuote } from '../client/did-you-mean.js'
import { CodedError, HasznoApiError } from '../client/error.js'
import { del, get, type HttpOptions, patch, post } from '../client/http.js'
import { mcpJson } from '../client/mcp-json.js'
import { parseWhole } from '../client/numbers.js'
import { answer, clean, cut, refuseExtraWords, table, wantsJson } from '../client/text.js'
import { localTimeOf } from '../client/time.js'

interface PageRow { slug: string; title: string; blocks: number }
interface Block { type?: unknown }
interface Content { pages?: { slug: string; title: string; sections: Block[] }[]; home?: Block[] | null; look?: Record<string, unknown> | null }
interface Row { id: number; name: string; description: string; pages: PageRow[]; homeBlocks: number | null; look: boolean; version: number; updatedAt: string }
interface Kit { kit: string; name: string; description: string; pages: PageRow[] }
interface List { templates: Row[]; limit: number; kits: Kit[]; page?: string }
type One = (Row | Kit) & { content: Content }
interface Change { page: string; title: string; action: 'add' | 'replace'; blocks: number; replacedBlocks?: number; from?: string }
interface Applied {
  name: string; webshop: { id: number; slug: string; name: string }; changes: Change[]; look: string[]
  renamedForms: { page: string; from: string; to: string }[]; homeSkipped: boolean
  baseVersion?: number | null; planHash?: string; version?: number
}

const PATH = '/api/webshop/templates'
const PAGE = 'https://haszno.com/app/kits'
const EDITOR = 'https://haszno.com/app/webshop/editor'
const MAX_NAME = 80
const PARTS = ['pages', 'home', 'look'] as const

const pageName = (slug: string) => (slug === 'home' ? 'főoldal' : clean(slug))
const contents = (t: { pages: PageRow[]; homeBlocks?: number | null; look?: boolean }) => [
  ...(typeof t.homeBlocks === 'number' ? ['főoldal'] : []), ...t.pages.map((p) => clean(p.slug)), ...(t.look ? ['kinézet'] : []),
].join(', ') || 'üres'

/** What a file gives: { pages, home, look }, or the answer of `get --json`, which has them in `content`. */
function contentOf(value: unknown, json: boolean): Record<string, unknown> {
  const object = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
  if (object(value)) {
    const content = object(value['content']) ? value['content'] : value
    const other = Object.keys(content).filter((key) => !(PARTS as readonly string[]).includes(key))
    if (!other.length && PARTS.some((key) => key in content)) return content
    if (other.length) return failCli(`Ismeretlen mező a sablon tartalmában: ${other.slice(0, 5).map(clean).join(', ')}. Ezek lehetnek benne: ${PARTS.join(', ')}.`, 2, { json })
  }
  return failCli(`A(z) --content objektum legyen, ezekből: ${PARTS.join(', ')}. Minta: haszno webshop templates get coffee --json`, 2, { json })
}

export function registerWebshopTemplatesCommands(webshop: Command, opts: HttpOptions, readJsonArg: (value: string, label: string) => unknown): void {
  const positive = (text: string, what: string, json: boolean): number => {
    const n = parseWhole(text)
    if (!(n >= 1 && Number.isSafeInteger(n))) failCli(`Érvénytelen ${what}: "${text}". Pozitív egész számot adj meg.`, 2, { json })
    return n
  }
  /** An own template by its number, or a ready one of Haszno by its name. */
  const sourceOf = (text: string, json: boolean): { template: number } | { kit: string } => {
    if (/^[a-z][a-z-]{0,39}$/.test(text)) return { kit: text }
    return { template: positive(text, 'sablon', json) }
  }
  const pagesOf = (text: string | undefined, json: boolean): string[] | undefined => {
    if (text === undefined) return undefined
    const pages = [...new Set(text.split(',').map((page) => page.trim()).filter(Boolean))]
    if (!pages.length) failCli('A(z) --pages vesszővel elválasztott oldalakat vár, például: home,rolunk', 2, { json })
    return pages
  }
  /** The query that names the webshop; the routes take its number, a person knows its slug. */
  const inWebshop = async (slug: string | undefined): Promise<string> => {
    if (slug === undefined) return ''
    const { items = [] } = await mcpJson<{ items?: { id: number; slug: string }[] }>('haszno_webshop_list', {}, opts)
    const id = items.find((shop) => shop.slug === slug.toLowerCase())?.id
    if (!Number.isSafeInteger(id)) {
      throw new CodedError(`Nincs „${slug}” webshop ebben a fiókban${items.length ? `; a meglévők: ${items.map((shop) => clean(shop.slug)).join(', ')}` : ''}.`, 'webshop_not_found')
    }
    return `?webshop=${id}`
  }
  const read = async (id: number, baseVersion?: number): Promise<Row & { content: Content }> => {
    const now = await get<Row & { content: Content }>(`${PATH}/${id}`, opts)
    if (baseVersion !== undefined && now.version !== baseVersion) {
      throw new CodedError(`A sablon közben megváltozott: a mostani verziója ${now.version}, nem ${baseVersion}. Olvasd be újra: haszno webshop templates get ${id}`, 'template_changed')
    }
    return now
  }
  const slugOpt = ['--slug <slug>', 'melyik webshop (ha a fiókban több van)'] as const

  const templates = webshop.command('templates').alias('mintak')
    .description('Saját sablonok: elmentett oldalak és kinézet, amelyeket bármelyik webshopod vázlatába beteszel. Semmit nem tesz közzé')

  templates.command('list', { isDefault: true })
    .description('A saját sablonjaid és a Haszno kész sablonjai (ez fut a puszta haszno webshop templates parancsra is)')
    .action(async (_o: object, cmd: Command) => {
      refuseExtraWords(cmd)
      await answer(cmd, opts, () => get<List>(PATH, opts), ({ templates: own, kits, limit }) => [
        ...(own.length ? table(['ID', 'Név', 'Mi van benne', 'Verzió', 'Módosítva'], own.map((t) => [
          String(t.id), cut(clean(t.name), 40), cut(contents(t), 50), String(t.version), localTimeOf(t.updatedAt),
        ])) : ['Még nincs saját sablonod. A vázlatból így lesz: haszno webshop templates save "Nyári főoldal" --from-draft --pages home']),
        ...(own.length ? [`${own.length} / ${limit} saját sablon`] : []),
        '', 'Kész sablonok:', ...table(['Azonosító', 'Név', 'Leírás'], kits.map((k) => [clean(k.kit), cut(clean(k.name), 30), cut(clean(k.description), 80)])),
        '', `Mit tenne a vázlatba: haszno webshop templates apply ${own[0]?.id ?? clean(kits[0]?.kit)}`, `A lap: ${PAGE}`,
      ])
    })

  templates.command('get <sablon>')
    .description('Egy sablon oldalai és elemei: a száma, vagy egy kész sablon azonosítója. A teljes tartalom: --json')
    .action(async (typed: string, _o: object, cmd: Command) => {
      const source = sourceOf(typed, wantsJson(cmd))
      const id = 'kit' in source ? source.kit : source.template
      await answer(cmd, opts, () => get<One>(`${PATH}/${id}`, opts), (t) => {
        const blocks = (list: Block[]) => list.map((block) => `    ${clean(block.type)}`)
        const { pages = [], home, look } = t.content
        return [
          `${'kit' in t ? clean(t.kit) : `#${t.id}`}  ${clean(t.name)}${'version' in t ? `  (${t.version}. verzió)` : '  (kész sablon)'}`, ...(clean(t.description) ? [clean(t.description)] : []), '',
          ...(home ? ['  Főoldal (home)', ...blocks(home)] : []), ...pages.flatMap((p) => [`  ${clean(p.title)} (${clean(p.slug)})`, ...blocks(p.sections)]),
          ...(look ? [`  Kinézet: ${Object.keys(look).map(clean).join(', ')}`] : []),
          '', `Mit tenne a vázlatba: haszno webshop templates apply ${id}`,
        ]
      })
    })

  templates.command('save [név]')
    .description('Új sablon a webshop vázlatából vagy JSON-ból (azonnal elmenti). Meglévő módosítása: --id, ez --yes nélkül csak előnézet')
    .option('--from-draft', 'a tartalom a webshop mostani vázlata')
    .option('--pages <oldalak>', 'a vázlatnak csak ezek az oldalai, vesszővel: home,rolunk (a home a főoldal)')
    .option('--look', 'a vázlat színei, betűi és kinézete is')
    .option('--content <json>', 'a tartalom: {"pages":[…],"home":[…],"look":{…}}: JSON, @fájl vagy -')
    .option('--description <szöveg>', 'rövid leírás')
    .option('--id <id>', 'ezt a saját sablont módosítja; amit nem adsz meg, marad')
    .option('--base-version <n>', 'a sablon verziója, amelyet utoljára olvastál; az --id mellé kötelező')
    .option('--yes', 'a módosítás mentése (--id mellett)').option(...slugOpt)
    .addHelpText('after', '\nA --content a get --json válaszát is elfogadja: haszno webshop templates get 5 --json > sablon.json')
    .action(async (typed: string | undefined, o: { fromDraft?: boolean; pages?: string; look?: boolean; content?: string; description?: string; id?: string; baseVersion?: string; yes?: boolean; slug?: string }, cmd: Command) => {
      const json = wantsJson(cmd)
      const name = typed?.trim()
      const id = o.id === undefined ? undefined : positive(o.id, '--id érték', json)
      if (name === undefined ? id === undefined : !name || name.length > MAX_NAME) failCli(`Add meg a sablon nevét, 1–${MAX_NAME} karakterrel.`, 2, { json })
      if (o.fromDraft && o.content !== undefined) failCli('A --from-draft és a --content közül csak egyet adj meg.', 2, { json })
      if (!o.fromDraft && (o.pages !== undefined || o.look)) failCli('A --pages és a --look a --from-draft mellé való.', 2, { json })
      if (!o.fromDraft && o.content === undefined && (id === undefined || (name === undefined && o.description === undefined))) {
        failCli('Add meg, miből készüljön: --from-draft (a webshop vázlata) vagy --content <json>.', 2, { json })
      }
      const baseVersion = o.baseVersion === undefined ? undefined : positive(o.baseVersion, '--base-version érték', json)
      if (id !== undefined && baseVersion === undefined) {
        failCli('Meglévő sablonhoz add meg azt a verziót is, amelyet láttál: --base-version <n>', 2, { json, hint: `A mostani: haszno webshop templates get ${id}` })
      }
      const pages = pagesOf(o.pages, json)
      let content: Record<string, unknown> = {}
      if (o.content !== undefined) {
        let given: unknown
        try {
          given = readJsonArg(o.content, '--content')
        } catch (error) {
          return failCli(error, 2, { json })
        }
        content = contentOf(given, json)
      }
      const body = { ...(name && { name }), ...(o.description !== undefined && { description: o.description }), ...content, ...(o.fromDraft && { fromDraft: { ...(pages && { pages }), ...(o.look && { look: true }) } }) }
      const saved = (t: Row) => [
        `Elmentve: #${t.id} „${clean(t.name)}” (${t.version}. verzió): ${contents(t)}`, 'A webshopod nem változott.',
        `Mit tenne a vázlatba: haszno webshop templates apply ${t.id}`, `A sablonjaid: ${PAGE}`,
      ]
      if (id === undefined) return answer(cmd, opts, async () => post<Row>(`${PATH}${await inWebshop(o.slug)}`, body, opts), saved)
      if (o.yes) return answer(cmd, opts, async () => patch<Row>(`${PATH}/${id}${await inWebshop(o.slug)}`, { ...body, baseVersion }, opts), saved)
      await answer(cmd, opts, async () => {
        const { content: _, ...template } = await read(id, baseVersion)
        return { dryRun: true, template, changes: Object.keys(body) }
      }, ({ template }) => [
        'ELŐNÉZET, nem változott semmi.', '', `#${template.id} „${clean(template.name)}” (${template.version}. verzió), most: ${contents(template)}`,
        ...(name ? [`  új név: ${clean(name)}`] : []), ...(o.description !== undefined ? [`  új leírás: ${clean(o.description) || '(üres)'}`] : []),
        ...(o.fromDraft ? [`  új tartalom a vázlatból: ${pages ? pages.map(pageName).join(', ') : 'minden oldal'}${o.look ? ', kinézet' : ''}. Ami most benne van, elvész.`] : []),
        ...(Array.isArray(content['pages']) ? [`  új oldalak a mostaniak helyére: ${content['pages'].map((p: { slug?: unknown } | null) => clean(p?.slug)).join(', ') || 'egy sem'}`] : []),
        ...(content['home'] ? ['  új főoldal'] : 'home' in content && template.homeBlocks !== null ? ['  a főoldal kikerül belőle'] : []),
        ...(content['look'] ? ['  új kinézet'] : 'look' in content && template.look ? ['  a kinézet kikerül belőle'] : []),
        '', 'Mentés: futtasd újra ugyanezt, és tedd hozzá: --yes',
      ])
    })

  templates.command('apply <sablon>')
    .description('Egy sablon a webshop vázlatába. Alapból csak előnézet; mentés az előnézet értékeivel: --base-version <n> --plan-hash <h> --yes. Nem tesz közzé')
    .option('--pages <oldalak>', 'csak ezek az oldalai, vesszővel: home,rolunk')
    .option('--no-look', 'a webshop színei és kinézete maradnak')
    .option('--copy', 'ha már van ilyen című oldal, mellé kerül, nem a helyére; a főoldal marad')
    .option('--base-version <n>', 'a vázlat verziója az előnézetből (0: még nem volt vázlat)')
    .option('--plan-hash <h>', 'az előnézet planHash értéke: csak az menthető, amit az előnézet mutatott')
    .option('--yes', 'mentés a vázlatba').option(...slugOpt)
    .action(async (typed: string, o: { pages?: string; look: boolean; copy?: boolean; baseVersion?: string; planHash?: string; yes?: boolean; slug?: string }, cmd: Command) => {
      const json = wantsJson(cmd)
      const source = sourceOf(typed, json)
      const pages = pagesOf(o.pages, json)
      const request = { ...source, ...(pages && { pages }), ...(!o.look && { look: false }), ...(o.copy && { existing: 'copy' }) }
      const same = ['haszno webshop templates apply', typed, ...(pages ? ['--pages', shellQuote(pages.join(','))] : []), ...(o.look ? [] : ['--no-look']), ...(o.copy ? ['--copy'] : []),
        ...(o.slug === undefined ? [] : ['--slug', shellQuote(o.slug)])].join(' ')
      const send = async (more: object, how: HttpOptions) => post<Applied>(`${PATH}/apply${await inWebshop(o.slug)}`, { ...request, ...more }, how).catch((error: unknown) => {
        // The server lists every name it takes, in English.
        if ('kit' in source && error instanceof HasznoApiError && /^kit: /.test(error.message)) throw new CodedError(`Nincs ilyen kész sablon: ${source.kit}. A sablonok: haszno webshop templates`, 'template_not_found')
        throw error
      })
      const lines = (r: Applied) => [
        `Sablon: ${clean(r.name)}  →  webshop: ${clean(r.webshop.name)} (${clean(r.webshop.slug)})`, '',
        ...r.changes.map((c) => `  ${c.page === 'home' ? 'Főoldal' : `${clean(c.title)} (${clean(c.page)})`}: ${c.action === 'add' ? `új oldal, ${c.blocks} elem` : `a helyére kerül: ${c.replacedBlocks ?? 0} elem → ${c.blocks} elem`}`),
        ...(r.look.length ? [`  Kinézet: ${r.look.map(clean).join(', ')}`] : []),
        ...(r.changes.length || r.look.length ? [] : ['  Nincs mit változtatni a vázlaton.']),
        ...(r.renamedForms.length ? [`  Új azonosítót kap az űrlap: ${r.renamedForms.map((f) => `${pageName(f.page)}: ${clean(f.from)} → ${clean(f.to)}`).join(', ')}`] : []),
        ...(r.homeSkipped ? ['  A sablon főoldala kimarad, a tiéd marad (kérni a --pages home kapcsolóval lehet).'] : []), '',
      ]
      if (!o.yes) {
        return answer(cmd, opts, () => send({ preview: true }, { ...opts, changesNothing: true }), (r) => [
          'ELŐNÉZET, a vázlat nem változott.', '', ...lines(r),
          ...(r.changes.length || r.look.length ? [`Mentés a vázlatba: ${same} --base-version ${r.baseVersion ?? 0} --plan-hash ${shellQuote(clean(r.planHash))} --yes`] : []),
        ])
      }
      if (o.baseVersion === undefined || o.planHash === undefined) {
        failCli('Add meg az előnézet értékeit is: --base-version <n> --plan-hash <h>', 2, { json, hint: `Az előnézet: ${same}` })
      }
      const base = o.baseVersion.trim() === '0' ? null : positive(o.baseVersion, '--base-version érték', json)
      await answer(cmd, opts, async () => {
        const got = await send({ expectedVersion: base, planHash: o.planHash }, opts)
        if (typeof got?.version !== 'number') throw new Error('A szerver nem erősítette meg a mentést. Nézd meg a vázlatot: haszno webshop pages')
        return got
      }, (r) => [
        `Elmentve a vázlatba (${r.version}. verzió). A vásárlók még nem látják.`, '', ...lines(r),
        `Megnézni és közzétenni: ${EDITOR}`, `Visszavonás: haszno webshop undo --base-version ${r.version}${o.slug === undefined ? '' : ` --slug ${shellQuote(o.slug)}`}`,
      ])
    })

  templates.command('delete <id>')
    .description('Egy saját sablon végleges törlése; a belőle készült oldalak maradnak. Alapból csak előnézet; törlés: --base-version <n> --yes')
    .option('--base-version <n>', 'a sablon verziója az előnézetből')
    .option('--yes', 'végleges törlés')
    .action(async (text: string, o: { baseVersion?: string; yes?: boolean }, cmd: Command) => {
      const json = wantsJson(cmd)
      const id = positive(text, 'azonosító', json)
      const baseVersion = o.baseVersion === undefined ? undefined : positive(o.baseVersion, '--base-version érték', json)
      if (!o.yes) {
        return answer(cmd, opts, async () => {
          const { content: _, ...template } = await read(id, baseVersion)
          return { dryRun: true, deletes: template }
        }, ({ deletes: t }) => [
          'ELŐNÉZET, nem töröltünk semmit.', '', `#${t.id} „${clean(t.name)}” (${t.version}. verzió): ${contents(t)}`, '',
          `Végleges törlés: haszno webshop templates delete ${t.id} --base-version ${t.version} --yes`,
        ])
      }
      if (baseVersion === undefined) failCli('Add meg az előnézetben látott verziót is: --base-version <n>', 2, { json, hint: `Az előnézet: haszno webshop templates delete ${id}` })
      await answer(cmd, opts, () => del<{ id: number; deleted: boolean }>(`${PATH}/${id}?baseVersion=${baseVersion}`, opts), () => [`Törölve: #${id}. A belőle készült oldalak maradtak.`])
    })
}
