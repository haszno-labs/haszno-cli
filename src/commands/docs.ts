/**
 * CLI commands — the developer documentation of docs.haszno.com, without a login.
 *
 *   haszno docs search <query> [--lang hu|en|sk|de|ro] [--limit n]
 *   haszno docs read <page> [--section <id>] [--lang …]
 *   haszno docs list [--lang …]
 *
 * The source is docs-index.json and the Markdown mirrors. Only the fixed docs host is called, the language and
 * the page slug of a URL come from the index, and no credential is ever sent. The text is reference data.
 */
import { type Command, InvalidArgumentError, Option } from 'commander'
import { stripVTControlCharacters } from 'node:util'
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

async function download(path: string, fetchFn: typeof fetch): Promise<string> {
  const unavailable = (reason: string) =>
    new DocsError(`A dokumentáció nem érhető el (${reason}). Próbáld később, vagy nyisd meg böngészőben: ${HOST}/`)
  try {
    // No Authorization or API key here: the documentation is public.
    const response = await fetchFn(HOST + path, { redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) })
    if (!response.ok) {
      await response.body?.cancel()
      throw unavailable(`HTTP ${response.status}: ${HOST}${path}`)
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
    return Buffer.concat(chunks).toString('utf8')
  } catch (error) {
    if (error instanceof DocsError) throw error
    throw unavailable(error instanceof Error && error.name === 'TimeoutError' ? 'időtúllépés' : 'hálózati hiba')
  }
}

async function loadPages(lang: string, fetchFn: typeof fetch): Promise<Page[]> {
  const text = await download('/docs-index.json', fetchFn)
  let languages: Record<string, unknown>
  try {
    languages = (JSON.parse(text) as { languages: Record<string, unknown> }).languages
    if (!languages || typeof languages !== 'object') throw new Error()
  } catch {
    throw new DocsError('A dokumentáció indexe nem olvasható.')
  }
  const list = Object.hasOwn(languages, lang) ? languages[lang] : undefined
  if (!Array.isArray(list)) {
    throw new DocsError(`Ezen a nyelven nincs dokumentáció: ${lang}. Elérhető: ${oneLine(Object.keys(languages).join(', '))}`, true)
  }
  // A slug becomes part of a URL, so anything that is not a plain name is left out.
  return (list as Page[]).filter((page) => /^[a-z0-9][a-z0-9-]*$/.test(page?.slug) && Array.isArray(page.sections))
}

const loadMarkdown = (lang: string, page: Page, fetchFn: typeof fetch) => download(`/${lang}/${page.slug}.md`, fetchFn)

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
async function search(query: string, lang: string, limit: number, fetchFn: typeof fetch) {
  const pages = await loadPages(lang, fetchFn)
  const entries = (await Promise.all(pages.map(async (page) => {
    const { intro, blocks } = split(await loadMarkdown(lang, page, fetchFn), page.sections)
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

async function readPage(slug: string, anchor: string | undefined, lang: string, fetchFn: typeof fetch) {
  const pages = await loadPages(lang, fetchFn)
  const page = pages.find((p) => p.slug === slug)
  if (!page) {
    throw new DocsError(`Ismeretlen oldal: ${oneLine(slug)}. Érvényes oldalak: ${pages.map((p) => p.slug).join(', ')}`, true)
  }
  const markdown = await loadMarkdown(lang, page, fetchFn)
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

export function registerDocsCommands(program: Command, { fetch: fetchFn }: { fetch?: typeof fetch } = {}): void {
  const docs = program.command('docs').description('A fejlesztői dokumentáció (docs.haszno.com) keresése és olvasása')

  /** Loads, then prints: JSON with --json, otherwise the human form with control characters removed. */
  const run = async <T>(cmd: Command, load: (fetchFn: typeof fetch) => Promise<T>, human: (result: T) => string) => {
    const json = cmd.optsWithGlobals().json === true
    let result: T
    try {
      result = await load(fetchFn ?? fetch)
    } catch (error) {
      const invalid = error instanceof DocsError && error.invalid
      return failCli(error, invalid ? 2 : 1, { json, code: invalid ? 'invalid_input' : 'docs_unavailable' })
    }
    process.stdout.write((json ? JSON.stringify(result) : clean(human(result))) + '\n')
  }

  docs.command('search <query>')
    .description('Keresés a dokumentációban; minden szónak szerepelnie kell')
    .addOption(langOption())
    .option('--limit <n>', 'találatok száma (1–20)', (value) => {
      const n = Number(value)
      if (!/^\d+$/.test(value) || n < 1 || n > 20) throw new InvalidArgumentError('A limit 1 és 20 közötti egész szám.')
      return n
    }, 8)
    .action(async (query: string, opts: { lang: string; limit: number }, cmd: Command) => {
      const q = query.trim()
      if (!q || q.length > 200) return failCli('A keresés 1–200 karakter lehet.', 2, { json: cmd.optsWithGlobals().json === true })
      await run(cmd, (f) => search(q, opts.lang, opts.limit, f), ({ results }) => results.length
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
    .action((page: string, opts: { section?: string; lang: string }, cmd: Command) =>
      run(cmd, (f) => readPage(page, opts.section, opts.lang, f), (result) => result.markdown.trimEnd()))

  docs.command('list')
    .description('Az elérhető oldalak')
    .addOption(langOption())
    .action((opts: { lang: string }, cmd: Command) => run(cmd, async (f) => ({
      lang: opts.lang,
      pages: (await loadPages(opts.lang, f)).map((p) => ({
        page: p.slug, title: p.title, description: p.description, group: p.group, url: p.html,
        sections: p.sections.map((s) => s.id),
      })),
    }), ({ pages }) => pages.map((p) => `${p.page} — ${oneLine(p.title)}`).join('\n')))
}
