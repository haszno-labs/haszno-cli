/**
 * CLI commands — the owner's pages (Haszno Artifacts, /api/agent/pages): one HTML, Markdown or SVG file with its versions.
 *
 *   haszno page publish <file|-> [--format f] [--title t] [--slug s] [--project p] [--task t] [--note n] [--agent a] [--replace] [--open]
 *   haszno page list
 *   haszno page get <key> [--revision r] [-o file]
 *   haszno page open <key>
 *   haszno page versions <key>
 *   haszno page restore <key> <revision> [--yes]
 *   haszno page edit <key> (--old text --new text | --edits file.json|-) [--title t] [--note n] [--agent a]
 *   haszno page look <key|file> [--revision r] [--size phone|desktop|both] [--steps file.json|-] [--out dir]
 *   haszno page delete <key> [--yes]
 *
 * <key> is "<project>/<slug>"; a slug alone means the project "workspace". Every command takes --json.
 * Sharing is switched on by the signed-in owner in the web page only; here its state is shown.
 * Exit codes: 0 OK, 1 runtime error, 2 bad input.
 */
import { writeFileSync } from 'node:fs'
import { basename, extname } from 'node:path'
import type { Command } from 'commander'
import { declined, failCli } from '../client/cli-error.js'
import { HasznoApiError, uncertainWrite } from '../client/error.js'
import { del, get, post, put, type HttpOptions } from '../client/http.js'
import { openUrl } from '../client/open.js'
import { clean, cut, printJson, printLines, requireLogin, table, wantsJson } from '../client/text.js'
import { localDateTime } from '../client/time.js'
import { externalFiles, FORMATS, formatOfContent, formatOfName, headingOf, slugOf, titleOf, type Format } from './page-content.js'
import { registerPageLook } from './page-look.js'
import { askConfirm } from './products.js'
import { readLocalFile } from './upload.js'

export { externalFiles, slugOf, titleOf }

export const MAX_PAGE_BYTES = 900 * 1024
const BASE = '/api/agent/pages'
const TOO_BIG = 'Az oldal legfeljebb 900 KB lehet.'
const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/
const PROJECT = /^[A-Za-z0-9_-]+$/
const MAX_EDITS = 50
/** The longest text each field takes. */
const LIMITS = { title: 100, task: 500, note: 300, agent: 60 }
const OWNER_ONLY = 'Az oldalt csak a tulajdonos tudja megnyitni, amíg az oldal „Megosztás” ablakában be nem kapcsolja a nyilvános linket, vagy meg nem hív valakit. A CLI erre nem képes.'

interface Share { shareUrl?: string | null; invited?: number }
interface Page extends Share { key: string; title: string; revision: string; html: string; url?: string; format?: Format }
interface Saved extends Share { key: string; revision: string; title: string; url: string }
interface Listed extends Share { key: string; title: string; revision: string; bytes: number; updatedAt: string }
interface Listing { projects: { id: string; name: string }[]; items: Listed[]; nextOffset: number | null; configured: boolean }
interface Version { revision: string; title: string; at: string; bytes: number; format: Format; agent: string | null; note: string | null; current: boolean }
interface Edit { old_text: string; new_text: string }

/** Only a web address is handed to the browser, whatever the server answers. */
const webAddress = (url: string | undefined): url is string => !!url && /^https?:\/\//i.test(url)
const kilobytes = (bytes: number) => String(Math.ceil(bytes / 1024))

/** Who else sees the page; empty when the server does not tell. */
function shareState({ shareUrl, invited = 0 }: Share): string {
  const parts = [shareUrl ? 'nyilvános link bekapcsolva' : '', invited > 0 ? `${invited} meghívott` : ''].filter(Boolean)
  return parts.join(', ') || (shareUrl === null ? 'csak a tulajdonos' : '')
}

function tellShare(page: Share): void {
  const state = shareState(page)
  if (state) process.stderr.write(`Megosztás: ${state}\n`)
}

/** The path of a page from "<project>/<slug>" or a slug alone. */
function pageAt(value: string, json: boolean): { key: string; path: string } {
  const parts = value.includes('/') ? value.split('/') : ['workspace', value]
  const [project = '', slug = ''] = parts
  if (parts.length !== 2 || !PROJECT.test(project) || !SLUG.test(slug)) {
    return failCli('Az oldal kulcsa <projekt>/<slug> alakú (a kulcsokat a haszno page list írja ki).', 2, { json })
  }
  return { key: `${project}/${slug}`, path: `${BASE}/${project}/${slug}` }
}

async function load<T>(json: boolean, work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    return failCli(error, 1, { json })
  }
}

/** The page without its whole html: the first part carries the key, the title and the revision. */
const head = (path: string, opts: HttpOptions) => get<Page>(`${path}?offset=0`, opts)

/** The text of a file, or of stdin for "-"; UTF-8 only, at most `max` bytes. */
async function readText(source: string, max: number, tooBig: string, json: boolean): Promise<string> {
  let bytes: Buffer
  if (source === '-') {
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of process.stdin) {
      const part = Buffer.from(chunk as Buffer | string)
      size += part.length
      if (size > max) failCli(tooBig, 2, { json })
      chunks.push(part)
    }
    bytes = Buffer.concat(chunks)
    if (!bytes.length) failCli('Üres bemenet: a stdin-en nem érkezett semmi.', 2, { json })
  } else bytes = readLocalFile(source, max, tooBig, json)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return failCli('A fájl nem UTF-8 kódolású szöveg.', 2, { json })
  }
}

/** The texts given as options, checked against their limits; those left out are not sent. */
function fields(o: Partial<Record<keyof typeof LIMITS, string>>, json: boolean): Partial<Record<keyof typeof LIMITS, string>> {
  const given: Partial<Record<keyof typeof LIMITS, string>> = {}
  for (const name of Object.keys(LIMITS) as (keyof typeof LIMITS)[]) {
    const value = o[name]?.trim()
    if (value === undefined) continue
    if (!value) failCli(`A --${name} nem lehet üres.`, 2, { json })
    if (value.length > LIMITS[name]) failCli(`A --${name} legfeljebb ${LIMITS[name]} karakter lehet.`, 2, { json })
    given[name] = value
  }
  return given
}

/** A write the server refused. 409 without an earlier unanswered attempt: the page moved on and nothing was written. */
function refused(error: unknown, json: boolean, hint?: string): never {
  if (error instanceof HasznoApiError && error.mayHaveRun) {
    return failCli(error, 1, { json, hint: uncertainWrite('Olvasd újra az oldalt (haszno page get)') })
  }
  if (error instanceof HasznoApiError && error.status === 409) {
    return failCli('Az oldal közben megváltozott: nem mentettünk és nem töröltünk semmit. Olvasd újra (haszno page get), és ismételd meg a műveletet.', 1, { json, code: 'revision_conflict' })
  }
  return failCli(error, 1, { json, ...(hint !== undefined && error instanceof HasznoApiError && error.status === 400 && { hint }) })
}

interface PublishOptions { format?: string; title?: string; slug?: string; project: string; task?: string; note?: string; agent?: string; replace?: boolean; open?: boolean }

/** The title the content itself gives: <title> of HTML and SVG, the first heading of Markdown, else the file name. */
function ownTitle(content: string, format: Format | undefined, source: string): string {
  const html = format === undefined || format === 'html'
  const found = format === 'markdown' ? headingOf(content) : titleOf(content)
  const name = !html && source !== '-' ? basename(source, extname(source)) : ''
  return (found || name).slice(0, LIMITS.title).replace(/[\ud800-\udbff]$/, '').trim()
}

async function publish(source: string, o: PublishOptions, cmd: Command, opts: HttpOptions): Promise<void> {
  const json = wantsJson(cmd)
  const refuse = (message: string) => failCli(message, 2, { json })
  requireLogin(opts, json)
  if (o.format !== undefined && !(FORMATS as readonly string[]).includes(o.format)) refuse('A --format értéke html, markdown vagy svg lehet.')
  const { title: givenTitle, ...about } = fields(o, json)
  const content = await readText(source, MAX_PAGE_BYTES, TOO_BIG, json)
  const format = (o.format as Format | undefined) ?? formatOfName(source) ?? formatOfContent(content) ?? (content.trimStart().startsWith('<') ? 'html' : undefined)
  const title = givenTitle ?? ownTitle(content, format, source)
  if (!title) refuse(format === undefined || format === 'html' ? 'A HTML-ben nincs <title>: add meg a címet a --title kapcsolóval.' : 'Nincs miből címet adni: add meg a --title kapcsolót.')
  const slug = o.slug ?? slugOf(title)
  if (!SLUG.test(slug)) {
    refuse(o.slug === undefined ? 'A címből nem képezhető slug: add meg a --slug kapcsolóval.' : 'A --slug kisbetűt, számot és kötőjelet tartalmazhat (1–63 karakter), és nem kezdődhet kötőjellel.')
  }
  if (!PROJECT.test(o.project)) refuse('A --project értéke workspace vagy egy projekt azonosítója legyen (haszno page list).')

  const external = format === undefined || format === 'html' ? externalFiles(content) : []
  if (external.length) {
    const names = external.slice(0, 5).map((name) => cut(clean(name), 80)).join(', ')
    process.stderr.write(`Figyelem: az oldal külső fájlokra hivatkozik, ezeket lehet, hogy nem tölti be: ${names}${external.length > 5 ? ` és még ${external.length - 5}` : ''}\n`)
  }

  const { key, path } = pageAt(`${o.project}/${slug}`, json)
  let present: Page | undefined
  if (o.replace) {
    present = await load(json, () => head(path, opts).catch((error) => {
      if (error instanceof HasznoApiError && error.status === 404) return undefined
      throw error
    }))
  }
  if (source === '-' && format === undefined && !present && !content.trimStart().startsWith('<')) {
    process.stderr.write('Figyelem: a bemenet HTML-ként kerül mentésre. Markdownhoz add meg: --format markdown\n')
  }
  // Left out, the server keeps the format of the page, and takes html for a new one.
  const changes = o.format !== undefined || (format !== undefined && format !== 'html') || (format === 'html' && (present?.format ?? 'html') !== 'html')
  let saved: Saved
  try {
    saved = await put<Saved>(path, { title, html: content, ...(present && { revision: present.revision }), ...(changes && { format }), ...about }, opts)
  } catch (error) {
    if (!o.replace && error instanceof HasznoApiError && error.status === 409 && !error.mayHaveRun) {
      return failCli(`Már van ilyen oldal: ${key}. A cseréjéhez futtasd újra a --replace kapcsolóval (vagy adj meg másik --slug értéket).`, 1, { json, code: 'page_exists' })
    }
    return refused(error, json)
  }
  if (json) printJson(saved)
  // The link is the last line of stdout on its own: scripts and agents take it from there.
  else printLines([`Közzétéve: ${clean(saved.title)} (${clean(saved.key)})`, clean(saved.url)])
  if (o.open && webAddress(saved.url)) await openUrl(saved.url)
}

async function versions(value: string, cmd: Command, opts: HttpOptions): Promise<void> {
  const json = wantsJson(cmd)
  requireLogin(opts, json)
  const { path } = pageAt(value, json)
  const answer = await load(json, () => get<{ versions: Version[] }>(`${path}/versions`, opts))
  if (json) return printJson(answer)
  printLines(table(['Változat', 'Mikor', 'KB', 'Formátum', 'Ki', 'Megjegyzés'], answer.versions.map((v) => [
    `${clean(String(v.revision))}${v.current ? ' (jelenlegi)' : ''}`, localDateTime(new Date(v.at)), kilobytes(v.bytes), clean(v.format),
    cut(clean(v.agent ?? ''), 30), cut(clean(v.note ?? ''), 60),
  ])))
}

function printSaved(done: string, saved: Saved, json: boolean): void {
  if (json) return printJson(saved)
  printLines([`${done}: ${clean(saved.title)} (${clean(saved.key)})`, clean(saved.url)])
}

async function restore(value: string, version: string, yes: boolean | undefined, cmd: Command, opts: HttpOptions): Promise<void> {
  const json = wantsJson(cmd)
  requireLogin(opts, json)
  if (!version.trim()) failCli('Add meg a visszaállítandó változatot (haszno page versions).', 2, { json })
  const { key, path } = pageAt(value, json)
  const page = await load(json, () => head(path, opts))
  const state = shareState(page)
  if (!yes && !(await askConfirm(`Visszaállítod a(z) ${clean(version)} változatot: ${clean(page.title)} (${key}${state && `; ${state}`})?`))) return declined(json)
  let saved: Saved
  try {
    saved = await post<Saved>(`${path}/restore`, { version, revision: page.revision }, opts)
  } catch (error) {
    return refused(error, json)
  }
  printSaved('Visszaállítva', saved, json)
}

interface EditOptions { old?: string; new?: string; edits?: string; title?: string; note?: string; agent?: string }

/** The replacements asked for: one from --old and --new, or a JSON list from --edits. */
async function editsOf(o: EditOptions, json: boolean): Promise<Edit[]> {
  const refuse = (message: string) => failCli(message, 2, { json })
  const single = o.old !== undefined || o.new !== undefined
  if (single === (o.edits !== undefined)) return refuse('Add meg vagy a --old és --new párt, vagy az --edits fájlt.')
  let edits: unknown
  if (single) {
    if (o.old === undefined || o.new === undefined) return refuse('A --old és a --new csak együtt adható meg (törléshez: --new "").')
    edits = [{ old_text: o.old, new_text: o.new }]
  } else {
    const text = await readText(o.edits!, 4 * MAX_PAGE_BYTES, 'Az --edits fájl túl nagy.', json)
    try {
      edits = JSON.parse(text.replace(/^\uFEFF/, ''))
    } catch {
      return refuse('Az --edits nem érvényes JSON.')
    }
  }
  const valid = (e: Partial<Edit> | null) => typeof e?.old_text === 'string' && e.old_text !== '' && typeof e.new_text === 'string'
  if (!Array.isArray(edits) || !edits.length || edits.length > MAX_EDITS || !edits.every(valid)) {
    return refuse(`A módosítás 1–${MAX_EDITS} elemű lista: [{"old_text": "…", "new_text": "…"}], az old_text nem lehet üres.`)
  }
  return (edits as Edit[]).map(({ old_text, new_text }) => ({ old_text, new_text }))
}

async function edit(value: string, o: EditOptions, cmd: Command, opts: HttpOptions): Promise<void> {
  const json = wantsJson(cmd)
  requireLogin(opts, json)
  const { path, key } = pageAt(value, json)
  const about = fields(o, json)
  const edits = await editsOf(o, json)
  const { revision } = await load(json, () => head(path, opts))
  let saved: Saved
  try {
    saved = await post<Saved>(`${path}/edit`, { revision, edits, ...about }, opts)
  } catch (error) {
    // The page was just read, so a 404 means the server has no such route (or the page went away meanwhile).
    if (error instanceof HasznoApiError && error.status === 404 && !error.mayHaveRun) {
      return failCli('A szerver még nem tudja a helyben módosítást (vagy az oldal közben törlődött): nem mentettünk semmit.', 1, {
        json, code: 'edit_unsupported', hint: `A teljes tartalom cseréje: haszno page publish <fájl> --project ${key.split('/')[0]} --slug ${key.split('/')[1]} --replace`,
      })
    }
    return refused(error, json, 'Semmit sem mentettünk: minden old_text pontosan egyszer szerepelhet az oldalban.')
  }
  printSaved('Módosítva', saved, json)
}

async function list(cmd: Command, opts: HttpOptions): Promise<void> {
  const json = wantsJson(cmd)
  requireLogin(opts, json)
  const all = await load(json, async () => {
    let page = await get<Listing>(`${BASE}?offset=0`, opts)
    const items = [...page.items]
    for (let offset = 0; page.nextOffset != null;) {
      if (!Number.isSafeInteger(page.nextOffset) || page.nextOffset <= offset) throw new Error('Az oldalak listája hiányos: hibás lapozás.')
      offset = page.nextOffset
      page = await get<Listing>(`${BASE}?offset=${offset}`, opts)
      items.push(...page.items)
    }
    return { ...page, items, nextOffset: null }
  })
  if (json) return printJson(all)
  if (all.configured === false) return printLines(['Az oldalak tárhelye nincs beállítva a szerveren.'])
  if (!all.items.length) return printLines(['Még nincs oldal. Új oldal: haszno page publish <fájl.html>'])
  printLines(table(['Kulcs', 'Cím', 'KB', 'Módosítva', 'Megosztás'], all.items.map((item) => [
    clean(item.key), cut(clean(item.title), 60), kilobytes(item.bytes), localDateTime(new Date(item.updatedAt)), shareState(item) || '—',
  ])))
}

export function registerPageCommands(program: Command, opts: HttpOptions): void {
  const group = program.command('page').description('Privát oldalak a Hasznóban (HTML, Markdown, SVG): mentés, változatok, módosítás')

  group.command('publish <fájl>')
    .description('HTML-, Markdown- vagy SVG-fájl (vagy „-”: stdin) mentése oldalként; az utolsó sor az oldal linkje')
    .option('--format <formátum>', 'html, markdown vagy svg (alapból a fájl kiterjesztése)')
    .option('--title <cím>', 'az oldal címe (alapból <title>, Markdownnál az első címsor, vagy a fájlnév)')
    .option('--slug <slug>', 'az oldal azonosítója a címében (alapból a címből, ékezetek nélkül)')
    .option('--project <projekt>', 'workspace vagy egy projekt azonosítója', 'workspace')
    .option('--task <szöveg>', 'mit kért a tulajdonos (legfeljebb 500 karakter)')
    .option('--note <szöveg>', 'mi változott ebben a változatban (legfeljebb 300 karakter)')
    .option('--agent <név>', 'ki készítette (legfeljebb 60 karakter)')
    .option('--replace', 'a meglévő oldal felülírása')
    .option('--open', 'megnyitás böngészőben')
    .addHelpText('after', `\nAz oldal egyetlen fájl, legfeljebb 900 KB. HTML-ben beágyazott CSS és JS, a képek data: címként; külső fájl, fetch, űrlap és localStorage nem működik.\n${OWNER_ONLY}`)
    .action((source: string, options: PublishOptions, cmd: Command) => publish(source, options, cmd, opts))

  group.command('list').description('A mentett oldalak')
    .action((_options: object, cmd: Command) => list(cmd, opts))

  group.command('get <kulcs>')
    .description('Egy oldal tartalma a stdout-ra vagy fájlba')
    .option('--revision <változat>', 'egy korábbi változat (haszno page versions)')
    .option('-o, --output <fájl>', 'mentés ebbe a fájlba')
    .action(async (value: string, { output, revision }: { output?: string; revision?: string }, cmd: Command) => {
      const json = wantsJson(cmd)
      requireLogin(opts, json)
      const { path } = pageAt(value, json)
      if (revision !== undefined && !revision.trim()) failCli('A --revision nem lehet üres.', 2, { json })
      const page = await load(json, () => get<Page>(revision === undefined ? path : `${path}?revision=${encodeURIComponent(revision)}`, opts))
      // A server without versions would answer with the present one.
      if (revision !== undefined && String(page.revision) !== revision) failCli('A szerver nem a kért változatot adta vissza.', 1, { json, code: 'revision_unavailable' })
      if (output !== undefined) {
        await load(json, async () => writeFileSync(output, page.html))
        process.stderr.write(`Mentve: ${output}\n`)
      }
      if (json) printJson(page)
      else {
        if (output === undefined) process.stdout.write(process.stdout.isTTY ? page.html.split('\n').map(clean).join('\n') : page.html)
        tellShare(page)
      }
    })

  group.command('open <kulcs>')
    .description('Egy oldal megnyitása böngészőben (böngésző nélkül a linkjét írja ki)')
    .action(async (value: string, _options: object, cmd: Command) => {
      const json = wantsJson(cmd)
      requireLogin(opts, json)
      const { key, path } = pageAt(value, json)
      const page = await load(json, () => head(path, opts))
      const { url } = page
      // The address is not put together here: only the server knows it.
      if (!webAddress(url)) {
        return failCli('A szerver nem adta meg az oldal linkjét.', 1, {
          json, code: 'url_unavailable', hint: 'A linket a mentéskor a haszno page publish kimenetének utolsó sora adta meg.',
        })
      }
      const opened = await openUrl(url)
      if (json) return printJson({ url, opened, shareUrl: page.shareUrl, invited: page.invited })
      printLines([opened ? `Megnyitva: ${clean(url)}` : clean(url)])
      tellShare(page)
    })

  group.command('versions <kulcs>').description('Egy oldal megőrzött változatai (a legújabb 20), a legújabb elöl')
    .action((value: string, _options: object, cmd: Command) => versions(value, cmd, opts))

  group.command('restore <kulcs> <változat>')
    .description('Korábbi változat visszaállítása új változatként (rákérdez)')
    .option('--yes', 'visszaállítás kérdés nélkül')
    .action((value: string, version: string, { yes }: { yes?: boolean }, cmd: Command) => restore(value, version, yes, cmd, opts))

  group.command('edit <kulcs>')
    .description('Pontos szövegrészek cseréje az oldalban, új változatként')
    .option('--old <szöveg>', 'a lecserélendő szöveg; pontosan egyszer szerepelhet')
    .option('--new <szöveg>', 'az új szöveg')
    .option('--edits <fájl>', 'több csere JSON-listából (vagy „-”: stdin): [{"old_text","new_text"}]')
    .option('--title <cím>', 'új cím')
    .option('--note <szöveg>', 'mi változott')
    .option('--agent <név>', 'ki módosította')
    .action((value: string, options: EditOptions, cmd: Command) => edit(value, options, cmd, opts))

  registerPageLook(group, opts, { pageAt, load, readText, maxBytes: MAX_PAGE_BYTES, tooBig: TOO_BIG })

  group.command('delete <kulcs>')
    .description('Egy oldal törlése minden változatával, nyilvános linkjével és meghívásával; nem vonható vissza (rákérdez)')
    .option('--yes', 'törlés kérdés nélkül')
    .action(async (value: string, { yes }: { yes?: boolean }, cmd: Command) => {
      const json = wantsJson(cmd)
      requireLogin(opts, json)
      const { key, path } = pageAt(value, json)
      const page = await load(json, () => head(path, opts))
      const state = shareState(page)
      if (!yes && !(await askConfirm(`Törlöd ezt az oldalt minden változatával és linkjével együtt, visszavonhatatlanul: ${clean(page.title)} (${key}${state && `; ${state}`})?`))) return declined(json)
      let done: { ok: boolean }
      try {
        done = await del<{ ok: boolean }>(`${path}?revision=${encodeURIComponent(page.revision)}`, opts)
      } catch (error) {
        return refused(error, json)
      }
      if (json) printJson(done)
      else printLines([`Törölve: ${key}`])
    })
}
