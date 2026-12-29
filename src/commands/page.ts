/**
 * CLI commands — private single-file HTML pages of the workspace (/api/agent/pages).
 *
 *   haszno page publish <file.html|-> [--title t] [--slug s] [--project p] [--replace] [--open] [--json]
 *   haszno page list
 *   haszno page get <key> [-o file]
 *   haszno page open <key>
 *   haszno page delete <key> [--yes]
 *
 * <key> is "<project>/<slug>"; a slug alone means the project "workspace".
 * Exit codes: 0 OK, 1 runtime error, 2 bad input.
 */
import { writeFileSync } from 'node:fs'
import type { Command } from 'commander'
import { declined, failCli } from '../client/cli-error.js'
import { HasznoApiError } from '../client/error.js'
import { del, get, put, type HttpOptions } from '../client/http.js'
import { openUrl } from '../client/open.js'
import { clean, cut, printJson, printLines, requireLogin, table, wantsJson } from '../client/text.js'
import { localDateTime } from '../client/time.js'
import { askConfirm } from './products.js'
import { readLocalFile } from './upload.js'

export const MAX_PAGE_BYTES = 1024 * 1024
const BASE = '/api/agent/pages'
const TOO_BIG = 'Az oldal legfeljebb 1 MB lehet.'
const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/
const PROJECT = /^[A-Za-z0-9_-]+$/

interface Page { key: string; title: string; revision: string; html: string; url?: string }
interface Saved { key: string; revision: string; title: string; url: string }
interface Listed { key: string; title: string; revision: string; bytes: number; updatedAt: string }
interface Listing { projects: { id: string; name: string }[]; items: Listed[]; nextOffset: number | null; configured: boolean }

/** A slug made of the title: without accents, at most 63 characters; empty when nothing usable is left. */
export function slugOf(title: string): string {
  return title.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+/, '').slice(0, 63).replace(/-+$/, '')
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—' }
const SRC = /[\s"'/]src\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i
const HREF = /[\s"'/]href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i
/** Only a web address is handed to the browser, whatever the server answers. */
const webAddress = (url: string | undefined): url is string => !!url && /^https?:\/\//i.test(url)
const ACCENTS: Record<string, string> = { acute: '\u0301', uml: '\u0308', dblac: '\u030b' }

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name.startsWith('#')) {
      const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : Number(name.slice(1))
      return code <= 0x10ffff ? String.fromCodePoint(code) : whole
    }
    const accented = /^([aeiou])(acute|uml|dblac)$/i.exec(name)
    if (accented) return (accented[1]! + ACCENTS[accented[2]!.toLowerCase()]!).normalize('NFC')
    return Object.hasOwn(ENTITIES, name.toLowerCase()) ? ENTITIES[name.toLowerCase()]! : whole
  })
}

/**
 * The opening tags of the page. Comments, and the text inside a script, a style or the title, hold no elements.
 * It walks once from left to right: a regular expression over unclosed tags would take minutes on 1 MB.
 */
function* openingTags(html: string): Generator<{ name: string; tag: string; text: string }> {
  // ASCII only: toLowerCase makes some letters longer and would shift the positions.
  const lower = html.replace(/[A-Z]+/g, (part) => part.toLowerCase())
  const missing = new Set<string>()
  for (let at = html.indexOf('<'); at !== -1; at = html.indexOf('<', at)) {
    if (html.startsWith('<!--', at)) {
      const empty = /^<!--(?:-?>)/.exec(html.slice(at, at + 6))?.[0]
      if (empty) { at += empty.length; continue }
      const close = html.indexOf('-->', at + 4)
      if (close === -1) return
      at = close + 3
      continue
    }
    const name = /^[a-z][a-z0-9-]*/.exec(lower.slice(at + 1, at + 40))?.[0]
    if (!name) { at++; continue }
    let end = at + 1 + name.length
    while (end < html.length && html[end] !== '>') {
      if (html[end++] !== '=') continue
      while (/\s/.test(html[end] ?? '')) end++
      const quote = html[end]
      if (quote === '"' || quote === "'") {
        const close = html.indexOf(quote, end + 1)
        end = close === -1 ? html.length : close + 1
      } else while (end < html.length && !/[\s>]/.test(html[end]!)) end++
    }
    if (end >= html.length) return
    const tag = html.slice(at, end + 1)
    at = end + 1
    let text = ''
    if ((name === 'script' || name === 'style' || name === 'title') && !missing.has(name)) {
      let close = lower.indexOf(`</${name}`, at)
      // </scripts> does not end a script.
      while (close !== -1 && !/[\s/>]/.test(lower[close + name.length + 2] ?? '>')) close = lower.indexOf(`</${name}`, close + 2)
      if (close === -1) missing.add(name)
      else { text = html.slice(at, close); at = close + 1 }
    }
    yield { name, tag, text }
  }
}

export function titleOf(html: string): string {
  for (const { name, text } of openingTags(html)) if (name === 'title') return decodeEntities(text).replace(/\s+/g, ' ').trim()
  return ''
}

/** Files the page refers to outside itself: the sandboxed frame may not load them. */
export function externalFiles(html: string): string[] {
  const found = new Set<string>()
  for (const { name, tag } of openingTags(html)) {
    if (name !== 'script' && name !== 'link' && name !== 'img') continue
    const match = (name === 'link' ? HREF : SRC).exec(tag)
    const value = (match?.[1] ?? match?.[2] ?? match?.[3] ?? '').trim()
    if (value && !/^(data:|#)/i.test(value)) found.add(value)
  }
  return [...found]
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

async function readHtml(source: string, json: boolean): Promise<string> {
  let bytes: Buffer
  if (source === '-') {
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of process.stdin) {
      const part = Buffer.from(chunk as Buffer | string)
      size += part.length
      if (size > MAX_PAGE_BYTES) failCli(TOO_BIG, 2, { json })
      chunks.push(part)
    }
    bytes = Buffer.concat(chunks)
    if (!bytes.length) failCli('Üres bemenet: a stdin-en nem érkezett HTML.', 2, { json })
  } else bytes = readLocalFile(source, MAX_PAGE_BYTES, TOO_BIG, json)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return failCli('A fájl nem UTF-8 kódolású szöveg.', 2, { json })
  }
}

interface PublishOptions { title?: string; slug?: string; project: string; replace?: boolean; open?: boolean }

async function publish(source: string, o: PublishOptions, cmd: Command, opts: HttpOptions): Promise<void> {
  const json = wantsJson(cmd)
  const refuse = (message: string) => failCli(message, 2, { json })
  requireLogin(opts, json)
  const html = await readHtml(source, json)
  const title = o.title === undefined ? titleOf(html).slice(0, 100).replace(/[\ud800-\udbff]$/, '').trim() : o.title.trim()
  if (!title) refuse(o.title === undefined ? 'A HTML-ben nincs <title>: add meg a címet a --title kapcsolóval.' : 'A --title nem lehet üres.')
  if (title.length > 100) refuse('A cím legfeljebb 100 karakter lehet.')
  const slug = o.slug ?? slugOf(title)
  if (!SLUG.test(slug)) {
    refuse(o.slug === undefined ? 'A címből nem képezhető slug: add meg a --slug kapcsolóval.' : 'A --slug kisbetűt, számot és kötőjelet tartalmazhat (1–63 karakter), és nem kezdődhet kötőjellel.')
  }
  if (!PROJECT.test(o.project)) refuse('A --project értéke workspace vagy egy projekt azonosítója legyen (haszno page list).')

  const external = externalFiles(html)
  if (external.length) {
    const names = external.slice(0, 5).map((name) => cut(clean(name), 80)).join(', ')
    process.stderr.write(`Figyelem: az oldal külső fájlokra hivatkozik, ezeket lehet, hogy nem tölti be: ${names}${external.length > 5 ? ` és még ${external.length - 5}` : ''}\n`)
  }

  const { key, path } = pageAt(`${o.project}/${slug}`, json)
  let revision: Page['revision'] | undefined
  if (o.replace) {
    revision = await load(json, () => head(path, opts).then((page) => page.revision, (error) => {
      if (error instanceof HasznoApiError && error.status === 404) return undefined
      throw error
    }))
  }
  let saved: Saved
  try {
    saved = await put<Saved>(path, { title, html, ...(revision !== undefined && { revision }) }, opts)
  } catch (error) {
    if (!o.replace && error instanceof HasznoApiError && error.status === 409) {
      return failCli(`Már van ilyen oldal: ${key}. A cseréjéhez futtasd újra a --replace kapcsolóval (vagy adj meg másik --slug értéket).`, 1, { json, code: 'page_exists' })
    }
    return failCli(error, 1, { json })
  }
  if (json) printJson(saved)
  // The link is the last line of stdout on its own: scripts and agents take it from there.
  else printLines([`Közzétéve: ${clean(saved.title)} (${clean(saved.key)})`, clean(saved.url)])
  if (o.open && webAddress(saved.url)) await openUrl(saved.url)
}

async function list(cmd: Command, opts: HttpOptions): Promise<void> {
  const json = wantsJson(cmd)
  requireLogin(opts, json)
  const all = await load(json, async () => {
    let page = await get<Listing>(`${BASE}?offset=0`, opts)
    const items = [...page.items]
    for (let offset = 0; page.nextOffset !== null && page.nextOffset > offset;) {
      offset = page.nextOffset
      page = await get<Listing>(`${BASE}?offset=${offset}`, opts)
      items.push(...page.items)
    }
    return { ...page, items, nextOffset: null }
  })
  if (json) return printJson(all)
  if (all.configured === false) return printLines(['Az oldalak tárhelye nincs beállítva a szerveren.'])
  if (!all.items.length) return printLines(['Még nincs oldal. Új oldal: haszno page publish <fájl.html>'])
  printLines(table(['Kulcs', 'Cím', 'KB', 'Módosítva'], all.items.map((item) => [
    clean(item.key), cut(clean(item.title), 60), String(Math.ceil(item.bytes / 1024)), localDateTime(new Date(item.updatedAt)),
  ])))
}

export function registerPageCommands(program: Command, opts: HttpOptions): void {
  const group = program.command('page').description('Privát HTML-oldalak a Hasznóban: kész HTML-fájl mentése és a linkje')

  group.command('publish <fájl>')
    .description('HTML-fájl (vagy „-”: stdin) mentése oldalként; az utolsó sor az oldal linkje')
    .option('--title <cím>', 'az oldal címe (alapból a fájl <title> eleme)')
    .option('--slug <slug>', 'az oldal azonosítója a címében (alapból a címből, ékezetek nélkül)')
    .option('--project <projekt>', 'workspace vagy egy projekt azonosítója', 'workspace')
    .option('--replace', 'a meglévő oldal felülírása')
    .option('--open', 'megnyitás böngészőben')
    .addHelpText('after', '\nAz oldal egyetlen HTML-fájl, legfeljebb 1 MB: beágyazott CSS és JS, a képek data: címként. Külső fájl, fetch, űrlap és localStorage nem működik benne.\nA linket csak a bejelentkezett tulajdonos tudja megnyitni.')
    .action((source: string, options: PublishOptions, cmd: Command) => publish(source, options, cmd, opts))

  group.command('list').description('A mentett oldalak')
    .action((_options: object, cmd: Command) => list(cmd, opts))

  group.command('get <kulcs>')
    .description('Egy oldal HTML-je a stdout-ra vagy fájlba')
    .option('-o, --output <fájl>', 'mentés ebbe a fájlba')
    .action(async (value: string, { output }: { output?: string }, cmd: Command) => {
      const json = wantsJson(cmd)
      requireLogin(opts, json)
      const { path } = pageAt(value, json)
      const page = await load(json, () => get<Page>(path, opts))
      if (output !== undefined) {
        await load(json, async () => writeFileSync(output, page.html))
        process.stderr.write(`Mentve: ${output}\n`)
      }
      if (json) printJson(page)
      else if (output === undefined) process.stdout.write(page.html)
    })

  group.command('open <kulcs>')
    .description('Egy oldal megnyitása böngészőben (böngésző nélkül a linkjét írja ki)')
    .action(async (value: string, _options: object, cmd: Command) => {
      const json = wantsJson(cmd)
      requireLogin(opts, json)
      const { key, path } = pageAt(value, json)
      const { url } = await load(json, () => head(path, opts))
      // The address is not put together here: only the server knows it.
      if (!webAddress(url)) {
        return failCli('A szerver nem adta meg az oldal linkjét.', 1, {
          json, code: 'url_unavailable', hint: 'A linket a mentéskor a haszno page publish kimenetének utolsó sora adta meg.',
        })
      }
      const opened = await openUrl(url)
      if (json) printJson({ url, opened })
      else printLines([opened ? `Megnyitva: ${clean(url)}` : clean(url)])
    })

  group.command('delete <kulcs>')
    .description('Egy oldal törlése (rákérdez)')
    .option('--yes', 'törlés kérdés nélkül')
    .action(async (value: string, { yes }: { yes?: boolean }, cmd: Command) => {
      const json = wantsJson(cmd)
      requireLogin(opts, json)
      const { key, path } = pageAt(value, json)
      const page = await load(json, () => head(path, opts))
      if (!yes && !(await askConfirm(`Törlöd ezt az oldalt: ${clean(page.title)} (${key})?`))) return declined(json)
      const done = await load(json, () => del<{ ok: boolean }>(`${path}?revision=${encodeURIComponent(page.revision)}`, opts))
      if (json) printJson(done)
      else printLines([`Törölve: ${key}`])
    })
}
