/**
 * CLI commands — the developer documentation of docs.haszno.com, without a login.
 *
 *   haszno docs search <query> [--lang hu|en|sk|de|ro] [--limit n]
 *   haszno docs read <page> [--section <id>] [--lang …]
 *   haszno docs list [--lang …]
 *   haszno docs open [page|query] [--print]
 *
 * The source is docs-index.json and the Markdown mirrors. Only the fixed docs host is called, the language and
 * the page slug of a URL come from the index, and no credential is ever sent. The text is reference data.
 *
 * Downloads are cached (~/.cache/haszno/docs), revalidated with their ETag after an hour, and used as they
 * are when the host cannot be reached.
 */
import { type Command, InvalidArgumentError, Option } from 'commander'
import { stripVTControlCharacters } from 'node:util'
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { openUrl } from '../client/open.js'
import { failCli } from '../client/cli-error.js'

const HOST = 'https://docs.haszno.com'
const LANGS = ['hu', 'en', 'sk', 'de', 'ro']
const TIMEOUT_MS = 10_000
export const MAX_DOCS_BYTES = 2_000_000
const SNIPPET_CHARS = 200

type Section = { id: string; title: string; depth: number; url: string }
type Page = { slug: string; title: string; description: string; group?: string; html: string; sections: Section[] }
/** A section of a mirror: from its heading to the next heading of the same or higher level. */
type Block = Section & { markdown: string; own: string }

/** A failure the user can act on; `invalid` ones are wrong input (exit code 2). */
class DocsError extends Error {
  constructor(message: string, readonly invalid = false) { super(message) }
}

/** Removes terminal control sequences; line breaks and tabs stay. */
const clean = (value: string) => stripVTControlCharacters(value).replace(/(?![\n\t])[\p{Cc}\p{Cf}]/gu, '')
const oneLine = (value: string) => clean(String(value ?? '')).replace(/\s+/g, ' ')

/** Where downloads are kept; `dir` null turns the cache off. */
interface Cache { fetch: typeof fetch; dir: string | null; refresh: boolean; noted?: boolean }
interface Cached { fetchedAt: number; etag?: string; body: string }

const FRESH_MS = 60 * 60_000

export function defaultDocsCacheDir(env: NodeJS.ProcessEnv = process.env): string {
  const base = env['XDG_CACHE_HOME']
  return join(base && isAbsolute(base) ? base : join(homedir(), '.cache'), 'haszno', 'docs')
}

const cacheFile = (dir: string, path: string) => join(dir, path.slice(1).replace(/[^a-z0-9.-]/gi, '_') + '.json')

/** A missing, oversized, unreadable or invalid cache entry counts as none. */
function readCache(dir: string, path: string, valid: (body: string) => boolean): Cached | undefined {
  try {
    const file = cacheFile(dir, path)
    if (statSync(file).size > 3 * MAX_DOCS_BYTES) return undefined
    const entry = JSON.parse(readFileSync(file, 'utf8')) as Cached
    if (typeof entry?.body !== 'string' || typeof entry.fetchedAt !== 'number' || !valid(entry.body)) return undefined
    return { fetchedAt: entry.fetchedAt, body: entry.body, etag: typeof entry.etag === 'string' ? entry.etag : undefined }
  } catch {
    return undefined
  }
}

function writeCache(dir: string, path: string, entry: Cached): void {
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const file = cacheFile(dir, path)
    writeFileSync(`${file}.${process.pid}`, JSON.stringify(entry), { mode: 0o600 })
    renameSync(`${file}.${process.pid}`, file)
  } catch {
    // the cache is only a convenience
  }
}

async function download(path: string, cache: Cache, valid: (body: string) => boolean = () => true): Promise<string> {
  const unavailable = (reason: string) =>
    new DocsError(`A dokumentáció nem érhető el (${reason}). Próbáld később, vagy nyisd meg böngészőben: ${HOST}/`)
  const cached = cache.dir ? readCache(cache.dir, path, valid) : undefined
  const age = cached ? Date.now() - cached.fetchedAt : Infinity
  if (cached && !cache.refresh && age >= 0 && age < FRESH_MS) return cached.body

  const offline = (reason: string): string => {
    if (!cached) throw unavailable(reason)
    if (!cache.noted) process.stderr.write(`Megjegyzés: a dokumentáció most nem érhető el (${reason}); a helyi másolatot használom.\n`)
    cache.noted = true
    return cached.body
  }
  try {
    // No Authorization or API key here: the documentation is public.
    const response = await cache.fetch(HOST + path, {
      redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS),
      ...(cached?.etag && !cache.refresh ? { headers: { 'If-None-Match': cached.etag } } : {}),
    })
    if (response.status === 304 && cached && cache.dir) {
      writeCache(cache.dir, path, { ...cached, fetchedAt: Date.now() })
      return cached.body
    }
    if (!response.ok) {
      await response.body?.cancel()
      const reason = `HTTP ${response.status}: ${HOST}${path}`
      if (response.status === 429 || response.status >= 500) return offline(reason)
      throw unavailable(reason)
    }
    const chunks: Uint8Array[] = []
    let size = 0
    const reader = response.body?.getReader()
    while (reader) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MAX_DOCS_BYTES) {
        await reader.cancel()
        throw unavailable('a válasz túl nagy')
      }
      chunks.push(value)
    }
    const body = Buffer.concat(chunks).toString('utf8')
    if (cache.dir && valid(body)) {
      writeCache(cache.dir, path, { fetchedAt: Date.now(), etag: response.headers.get('etag') ?? undefined, body })
    }
    return body
  } catch (error) {
    if (error instanceof DocsError) throw error
    return offline(error instanceof Error && error.name === 'TimeoutError' ? 'időtúllépés' : 'hálózati hiba')
  }
}

function parseIndex(text: string): Record<string, unknown> | undefined {
  try {
    const languages = (JSON.parse(text) as { languages: unknown }).languages
    return languages && typeof languages === 'object' ? (languages as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

async function loadPages(lang: string, cache: Cache): Promise<Page[]> {
  const languages = parseIndex(await download('/docs-index.json', cache, (body) => parseIndex(body) !== undefined))
  if (!languages) throw new DocsError('A dokumentáció indexe nem olvasható.')
  const list = Object.hasOwn(languages, lang) ? languages[lang] : undefined
  if (!Array.isArray(list)) {
    throw new DocsError(`Ezen a nyelven nincs dokumentáció: ${lang}. Elérhető: ${oneLine(Object.keys(languages).join(', '))}`, true)
  }
  // A slug becomes part of a URL, so anything that is not a plain name is left out.
  return (list as Page[]).filter((page) => /^[a-z0-9][a-z0-9-]*$/.test(page?.slug) && Array.isArray(page.sections))
}

const loadMarkdown = (lang: string, page: Page, cache: Cache) => download(`/${lang}/${page.slug}.md`, cache)

/**
 * Splits a Markdown mirror by its h2/h3 headings, ignoring "#" lines inside code fences. The mirrors carry
 * no heading ids, so the n-th heading is the n-th section of the index.
 */
function split(markdown: string, sections: Section[]): { intro: string; blocks: Block[] } {
  const lines = markdown.split('\n')
  const headings: Array<{ line: number; depth: number }> = []
  let fence = ''
  lines.forEach((line, i) => {
    const mark = /^\s*(`{3,}|~{3,})(.*)$/.exec(line)
    if (fence) {
      if (mark && mark[1]!.startsWith(fence) && !mark[2]!.trim()) fence = ''
    } else if (mark) fence = mark[1]!
    else {
      const h = /^(#{2,3}) /.exec(line)
      if (h) headings.push({ line: i, depth: h[1]!.length })
    }
  })
  const slice = (from: number, to?: number) => lines.slice(from, to).join('\n').trim()
  // The last page part is the generated previous/next list, not text of the last section.
  const nav = lines.lastIndexOf('Navigation:')
  const end = nav < 0 ? lines.length : nav
  const blocks = sections.flatMap((section, n) => {
    const at = headings[n]
    if (!at) return []
    const same = headings.slice(n + 1).find((h) => h.depth <= at.depth)
    return [{ ...section, markdown: slice(at.line, same?.line ?? end), own: slice(at.line + 1, headings[n + 1]?.line ?? end) }]
  })
  // Before the first heading: title, description, source and the generated section list, then the lead text.
  const intro = slice(0, headings[0]?.line ?? end).replace(/^# .*\n|^Source: .*$|^Sections:\n\n(- .*\n?)+/gm, '')
  return { intro, blocks }
}

const fold = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
const plainText = (markdown: string) => markdown
  .replace(/^\s*(`{3,}|~{3,}).*$/gm, '')
  .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
  .replace(/^\s*#{1,6}\s+|^>\s?(\[![A-Z]+\])?|\*\*|`/gm, '')
  .replace(/\s+/g, ' ')
  .trim()

/** Same ranking as the hosted haszno_docs_search tool: page title, then section heading, then text. */
async function search(query: string, lang: string, limit: number, cache: Cache) {
  const pages = await loadPages(lang, cache)
  const entries = (await Promise.all(pages.map(async (page) => {
    const { intro, blocks } = split(await loadMarkdown(lang, page, cache), page.sections)
    const parts: Array<{ section?: Section; text: string }> = [
      { text: plainText(intro) },
      ...blocks.map((block) => ({ section: block as Section, text: plainText(block.own) })),
    ]
    return parts.map(({ section, text }) => {
      const title = fold(page.title)
      const heading = section ? fold(section.title) : ''
      return { page, section, text, title, heading, all: `${title} ${heading} ${fold(text)}` }
    })
  }))).flat()

  // Lower is better. A section must match by itself, not by its page title alone.
  const rank = (e: (typeof entries)[number], words: string[]) => {
    const has = (where: string) => words.every((w) => where.includes(w))
    if (!e.section && has(e.title)) return 1
    if (e.section && has(e.heading)) return 2
    if (!has(e.all) || (e.section && !words.some((w) => e.all.slice(e.title.length).includes(w)))) return 0
    return 3
  }
  const typed = fold(query).split(/\s+/).filter(Boolean)
  // Suffixed words (Hungarian „termékeket”) fall back to their stem, only when the typed form finds nothing.
  for (let drop = 0; drop <= 3; drop++) {
    const words = typed.map((w) => (drop && w.length >= 5 ? w.slice(0, -drop) : w))
    const hits = entries.map((e) => ({ e, r: rank(e, words) })).filter((h) => h.r > 0).sort((a, b) => a.r - b.r)
    if (!hits.length) continue
    return {
      lang,
      total: hits.length,
      results: hits.slice(0, limit).map(({ e }) => {
        const folded = fold(e.text)
        const at = words.map((w) => folded.indexOf(w)).find((i) => i >= 0) ?? 0
        const from = Math.max(0, at - 50)
        const cut = e.text.slice(from, from + SNIPPET_CHARS)
        return {
          page: e.page.slug,
          section: e.section?.id ?? null,
          title: e.section ? `${e.page.title} › ${e.section.title}` : e.page.title,
          snippet: `${from ? '…' : ''}${cut}${from + SNIPPET_CHARS < e.text.length ? '…' : ''}`,
          url: e.section?.url ?? e.page.html,
        }
      }),
    }
  }
  return { lang, total: 0, results: [] }
}

async function readPage(slug: string, anchor: string | undefined, lang: string, cache: Cache) {
  const pages = await loadPages(lang, cache)
  const page = pages.find((p) => p.slug === slug)
  if (!page) {
    throw new DocsError(`Ismeretlen oldal: ${oneLine(slug)}. Érvényes oldalak: ${pages.map((p) => p.slug).join(', ')}`, true)
  }
  const markdown = await loadMarkdown(lang, page, cache)
  const id = anchor?.replace(/^#/, '')
  const blocks = id === undefined ? [] : split(markdown, page.sections).blocks
  const block = blocks.find((b) => b.id === id)
  if (id !== undefined && !block) {
    throw new DocsError(`Ismeretlen szakasz: ${oneLine(id)} (${page.slug}). Érvényes szakaszok: ${oneLine(blocks.map((b) => b.id).join(', '))}`, true)
  }
  return {
    lang,
    page: page.slug,
    section: block?.id ?? null,
    title: block?.title ?? page.title,
    url: block?.url ?? page.html,
    markdown: block?.markdown ?? markdown,
  }
}

const langOption = () => new Option('--lang <lang>', 'a dokumentáció nyelve').choices(LANGS).default('hu')

/** Only https pages of haszno.com and its documentation host are ever handed to the browser. */
export function hasznoPageUrl(value: unknown): string | undefined {
  try {
    const url = new URL(String(value))
    const ok = url.protocol === 'https:' && ['haszno.com', 'docs.haszno.com'].includes(url.hostname) && !url.username && !url.password && !url.port
    return ok ? url.href : undefined
  } catch {
    return undefined
  }
}

/** The page named by slug (optionally `slug#section`), else the best search hit. */
async function findPage(target: string | undefined, lang: string, cache: Cache): Promise<string> {
  let found: unknown = `${HOST}/`
  if (target) {
    const [slug = '', anchor] = target.split('#', 2)
    const page = (await loadPages(lang, cache)).find((p) => p.slug === slug)
    if (page) found = anchor ? page.sections.find((s) => s.id === anchor)?.url : page.html
    else found = (await search(target, lang, 1, cache)).results[0]?.url
    if (!found) throw new DocsError(`Nincs ilyen oldal vagy találat: ${oneLine(target)}. Az oldalak listája: haszno docs list`, true)
  }
  const url = hasznoPageUrl(found)
  if (!url) throw new DocsError('A dokumentáció indexe nem haszno.com címet adott; nem nyitom meg.')
  return url
}

export interface DocsOptions {
  fetch?: typeof fetch
  /** Cache folder; null turns the cache off. */
  cacheDir?: string | null
  open?: (url: string) => Promise<boolean>
}

export function registerDocsCommands(program: Command, { fetch: fetchFn, cacheDir = defaultDocsCacheDir(), open = openUrl }: DocsOptions = {}): void {
  const docs = program.command('docs').description('A fejlesztői dokumentáció (docs.haszno.com) keresése és olvasása')

  /** Loads, then prints: JSON with --json, otherwise the human form with control characters removed. */
  const run = async <T>(cmd: Command, load: (cache: Cache) => Promise<T>, human: (result: T) => string) => {
    const json = cmd.optsWithGlobals().json === true
    let result: T
    try {
      result = await load({ fetch: fetchFn ?? fetch, dir: cacheDir, refresh: cmd.opts().refresh === true })
    } catch (error) {
      const invalid = error instanceof DocsError && error.invalid
      return failCli(error, invalid ? 2 : 1, { json, code: invalid ? 'invalid_input' : 'docs_unavailable' })
    }
    process.stdout.write((json ? JSON.stringify(result) : clean(human(result))) + '\n')
  }
  const refresh = ['--refresh', 'a helyi másolat frissítése'] as const

  docs.command('search <query>')
    .description('Keresés a dokumentációban; minden szónak szerepelnie kell')
    .addOption(langOption())
    .option('--limit <n>', 'találatok száma (1–20)', (value) => {
      const n = Number(value)
      if (!/^\d+$/.test(value) || n < 1 || n > 20) throw new InvalidArgumentError('A limit 1 és 20 közötti egész szám.')
      return n
    }, 8)
    .option(...refresh)
    .action(async (query: string, opts: { lang: string; limit: number }, cmd: Command) => {
      const q = query.trim()
      if (!q || q.length > 200) return failCli('A keresés 1–200 karakter lehet.', 2, { json: cmd.optsWithGlobals().json === true })
      await run(cmd, (c) => search(q, opts.lang, opts.limit, c), ({ results }) => results.length
        ? results.map((r) => [
          oneLine(r.title),
          `  haszno docs read ${r.page}${r.section ? ` --section ${oneLine(r.section)}` : ''}${opts.lang === 'hu' ? '' : ` --lang ${opts.lang}`}`,
          `  ${oneLine(r.snippet)}`,
          `  ${oneLine(r.url)}`,
        ].join('\n')).join('\n\n')
        : 'Nincs találat. Az oldalak listája: haszno docs list')
    })

  docs.command('read <page>')
    .description('Egy oldal vagy szakasz Markdownként (csőbe irányítható)')
    .option('--section <id>', 'csak egy szakasz (az URL horgonya)')
    .addOption(langOption())
    .option(...refresh)
    .action((page: string, opts: { section?: string; lang: string }, cmd: Command) =>
      run(cmd, (c) => readPage(page, opts.section, opts.lang, c), (result) => result.markdown.trimEnd()))

  docs.command('list')
    .description('Az elérhető oldalak')
    .addOption(langOption())
    .option(...refresh)
    .action((opts: { lang: string }, cmd: Command) => run(cmd, async (c) => ({
      lang: opts.lang,
      pages: (await loadPages(opts.lang, c)).map((p) => ({
        page: p.slug, title: p.title, description: p.description, group: p.group, url: p.html,
        sections: p.sections.map((s) => s.id),
      })),
    }), ({ pages }) => pages.map((p) => `${p.page} — ${oneLine(p.title)}`).join('\n')))

  docs.command('open [page]')
    .description('Egy dokumentációs oldal megnyitása böngészőben (oldalnév, oldal#szakasz vagy keresés)')
    .addOption(langOption())
    .option('--print', 'csak a cím kiírása')
    .option(...refresh)
    .action((target: string | undefined, opts: { lang: string; print?: boolean }, cmd: Command) => run(cmd, async (c) => {
      const url = await findPage(target?.trim().slice(0, 200), opts.lang, c)
      return { url, opened: opts.print ? false : await open(url) }
    }, ({ url, opened }) => (opened ? `Megnyitva: ${url}` : url)))
}
