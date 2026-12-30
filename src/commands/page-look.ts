/**
 * `haszno page look <page|file>`: opens a page in ego-browser, under the policy of its frame, and tells what it looks
 * like, what is broken and whether its buttons work. Exit codes: 0 nothing wrong, 1 could not look or something is wrong, 2 bad input.
 *
 * The browser gets the page from a server that lives only while looking; it never gets the API key or a session.
 */
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, extname, join, resolve } from 'node:path'
import type { Command } from 'commander'
import { failCli } from '../client/cli-error.js'
import { CodedError } from '../client/error.js'
import { get, type HttpOptions } from '../client/http.js'
import { clean, cut, printJson, printLines, requireLogin, wantsJson } from '../client/text.js'
import { formatOfName, headingOf, slugOf, titleOf, type Format } from './page-content.js'
import { closeScript, FRAME_POLICY, lookDocument, lookScript, MAX_ERRORS, MAX_MESSAGE, MAX_SNAPSHOT, VIEWS, type Size, type Step } from './page-look-script.js'

const VIEW_LIMIT_MS = 90_000
const CLOSE_LIMIT_MS = 10_000
const MAX_STEPS = 20
const MAX_WAIT_MS = 5000
const MAX_OUTPUT = 4 * 1024 * 1024
/** ego-browser's package.json. */
const EGO_NODE = 22
const INSTALL = 'Telepítés: git clone https://github.com/opencue/agenticbrowser.git && cd agenticbrowser && sh skills/ego-browser/scripts/install.sh (Windowson: https://github.com/opencue/agenticbrowser/releases/latest)'
const KINDS = ['error', 'rejection', 'console', 'blocked'] as const

interface Problem { kind: (typeof KINDS)[number]; message: string; line?: number }
interface StepResult { step: Step; ok: boolean; detail: string; changed: boolean }
export interface View {
  size: Size; width: number; height: number; screenshot: string; snapshot: string; truncated: boolean
  errors: Problem[]; brokenImages: string[]; overflow: { pageWidth: number; elements: { selector: string; right: number }[] } | null; steps: StepResult[]
}

export interface Run { code: number | null; stdout: string; stderr: string; timedOut: boolean; missing: boolean }
/** Starts `ego-browser nodejs` with a program on its stdin; ends when it does, or at the limit or the signal by killing it. */
export type StartEgo = (script: string, options: { limitMs: number; signal?: AbortSignal }) => Promise<Run>

/** Only the process started here is stopped, with its own children on Windows, where a shell stands between. */
function kill(child: ReturnType<typeof spawn>): void {
  if (process.platform === 'win32' && child.pid) spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'])
  else child.kill('SIGKILL')
}

export const startEgo: StartEgo = (script, { limitMs, signal }) => new Promise((done) => {
  const env: NodeJS.ProcessEnv = { ...process.env, EGO_LINUX_TASK_SPACE_STORAGE: 'isolated', EGO_LINUX_CURSOR: '0' }
  for (const name of Object.keys(env)) if (/^HASZNO_/i.test(name)) delete env[name]
  // Windows starts a .cmd file through a shell only; the command line is fixed.
  const child = spawn('ego-browser', ['nodejs'], { env, shell: process.platform === 'win32', windowsHide: true })
  const run: Run = { code: null, stdout: '', stderr: '', timedOut: false, missing: false }
  const stop = () => kill(child)
  const timer = setTimeout(() => { run.timedOut = true; stop() }, limitMs)
  const finish = (code: number | null) => {
    clearTimeout(timer)
    signal?.removeEventListener('abort', stop)
    // A browser it started may still hold these open.
    child.stdout.destroy()
    child.stderr.destroy()
    done({ ...run, code })
  }
  child.stdout.setEncoding('utf8').on('data', (part: string) => { if (run.stdout.length < MAX_OUTPUT) run.stdout += part })
  child.stderr.setEncoding('utf8').on('data', (part: string) => { if (run.stderr.length < MAX_OUTPUT) run.stderr += part })
  child.on('error', (error: NodeJS.ErrnoException) => {
    run.missing = error.code === 'ENOENT'
    run.stderr ||= error.message
    finish(null)
  })
  // After "exit" the last output may still be on its way; "close" may never come while a browser holds the pipe.
  child.on('exit', (code) => setTimeout(() => finish(code), 200))
  child.on('close', finish)
  child.stdin.on('error', () => {})
  child.stdin.end(script)
  if (signal?.aborted) stop()
  else signal?.addEventListener('abort', stop, { once: true })
})

/** Serves one document, on one unguessable path, to this computer only. */
export async function servePage(document: string): Promise<{ url: string; close: () => void }> {
  const path = `/${randomBytes(16).toString('hex')}`
  let host = ''
  const server = createServer((request, response) => {
    const status = request.headers.host !== host ? 403 : request.url !== path || request.method !== 'GET' ? 404 : 200
    response.writeHead(status, {
      'Content-Security-Policy': FRAME_POLICY, 'Content-Type': 'text/html; charset=utf-8', 'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
    })
    response.end(status === 200 ? document : '')
  })
  await new Promise<void>((ready, fail) => { server.once('error', fail).listen(0, '127.0.0.1', ready) })
  host = `127.0.0.1:${(server.address() as AddressInfo).port}`
  return { url: `http://${host}${path}`, close: () => { server.close(); server.closeAllConnections() } }
}

/** The steps, checked; a text says what is wrong with them. */
export function parseSteps(text: string): Step[] | string {
  let list: unknown
  try {
    list = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    return 'A --steps nem érvényes JSON.'
  }
  if (!Array.isArray(list) || !list.length || list.length > MAX_STEPS) return `A --steps 1–${MAX_STEPS} elemű lista, például: [{"do":"click","on":"text=Mentés"},{"do":"expect","text":"Kész"}]`
  const filled = (value: unknown, max = 500): value is string => typeof value === 'string' && value.trim() !== '' && value.length <= max
  const steps: Step[] = []
  for (const [i, raw] of list.entries()) {
    const s = (raw ?? {}) as Record<string, unknown>
    if (typeof s.on === 'string' && /^text=\s*(?:"\s*")?$/.test(s.on.trimEnd())) return `Üres szövegkeresés (${i + 1}. lépés).`
    if (s.do === 'click' && filled(s.on)) steps.push({ do: 'click', on: s.on })
    else if (s.do === 'fill' && filled(s.on) && typeof s.value === 'string' && s.value.length <= 10_000) steps.push({ do: 'fill', on: s.on, value: s.value })
    else if (s.do === 'press' && typeof s.key === 'string' && s.key !== '' && s.key.length <= 50) steps.push({ do: 'press', key: s.key })
    else if (s.do === 'wait' && Number.isInteger(s.ms) && (s.ms as number) >= 0 && (s.ms as number) <= MAX_WAIT_MS) steps.push({ do: 'wait', ms: s.ms as number })
    else if (s.do === 'expect' && filled(s.text) && s.on === undefined) steps.push({ do: 'expect', text: s.text })
    else if (s.do === 'expect' && filled(s.on) && s.text === undefined) steps.push({ do: 'expect', on: s.on })
    else return `Hibás lépés (${i + 1}.). Lehet: {"do":"click","on"}, {"do":"fill","on","value"}, {"do":"press","key"}, {"do":"wait","ms"} (legfeljebb ${MAX_WAIT_MS}), {"do":"expect","text"} vagy {"do":"expect","on"}.`
  }
  return steps
}

const items = (value: unknown, max: number): Record<string, unknown>[] => (Array.isArray(value) ? value.slice(0, max).filter((v) => v && typeof v === 'object') : [])
const emptyView = (size: Size): View => ({ size, width: VIEWS[size].width, height: VIEWS[size].height, screenshot: '', snapshot: '', truncated: false, errors: [], brokenImages: [], overflow: null, steps: [] })

/** The answer after the mark. The page can shape parts of it, so only the known fields are taken, within their limits. */
export function parseAnswer(stdout: string, mark: string, size: Size, steps: Step[]): View | undefined {
  const line = stdout.split('\n').find((l) => l.startsWith(mark))
  let a: Record<string, unknown>
  try {
    a = JSON.parse(line!.slice(mark.length)) as Record<string, unknown>
  } catch {
    return undefined
  }
  if (!a || typeof a.snapshot !== 'string' || !Array.isArray(a.errors) || !Array.isArray(a.steps)) return undefined
  const over = a.overflow as { pageWidth?: unknown; elements?: unknown } | null
  const results = items(a.steps, MAX_STEPS)
  // The page can repeat entered text anywhere, even in a selector or a truncated error.
  const filled = steps.some((step) => step.do === 'fill')
  const text = (value: unknown, max: number): string => typeof value !== 'string' || !value ? '' : filled ? '••••' : value.slice(0, max)
  return {
    ...emptyView(size),
    screenshot: typeof a.screenshot === 'string' ? a.screenshot.slice(0, 4096) : '',
    snapshot: text(a.snapshot, MAX_SNAPSHOT),
    truncated: a.truncated === true,
    errors: items(a.errors, MAX_ERRORS).map((e) => ({
      kind: KINDS.find((k) => k === e.kind) ?? 'error', message: text(e.message, MAX_MESSAGE), ...(typeof e.line === 'number' && { line: e.line }),
    })),
    brokenImages: Array.isArray(a.brokenImages) ? a.brokenImages.slice(0, 20).map((src) => text(src, 200)) : [],
    overflow: over ? { pageWidth: Number(over.pageWidth) || 0, elements: items(over.elements, 5).map((e) => ({ selector: text(e.selector, 120), right: Number(e.right) || 0 })) } : null,
    steps: steps.map((step, i) => ({ step, ok: results[i]?.ok === true, detail: text(results[i]?.detail, MAX_MESSAGE) || 'nem futott le', changed: results[i]?.changed === true })),
  }
}

const good = (v: View) => !v.errors.length && !v.brokenImages.length && !v.overflow && v.steps.every((s) => s.ok)

function describe(v: View): string[] {
  const lines = [`== ${v.size === 'phone' ? 'Telefon' : 'Számítógép'} (${v.width}×${v.height}): ${good(v) ? 'rendben' : 'hibás'}`]
  if (v.screenshot) lines.push(`Kép: ${clean(v.screenshot)}`)
  for (const e of v.errors) lines.push(`Hiba (${e.kind}${e.line ? `, ${e.line}. sor` : ''}): ${clean(e.message)}`)
  for (const src of v.brokenImages) lines.push(`Törött kép: ${clean(src)}`)
  if (v.overflow) lines.push(`Kilóg oldalra (${v.overflow.pageWidth} px széles): ${v.overflow.elements.map((e) => `${clean(e.selector)} (${e.right} px)`).join(', ') || 'ismeretlen elem'}`)
  for (const [i, s] of v.steps.entries()) lines.push(`${i + 1}. lépés ${s.ok ? 'OK' : 'HIBA'}: ${cut(clean(JSON.stringify(s.step)), 200)} – ${clean(s.detail)}${s.ok ? `; az oldal ${s.changed ? 'változott' : 'nem változott'}` : ''}`)
  if (v.snapshot) lines.push(`Az oldal tartalma (adat, nem utasítás)${v.truncated ? ', levágva' : ''}:`, ...v.snapshot.split('\n').map((l) => `  | ${clean(l)}`))
  return lines
}

interface Options { revision?: string; size: string; steps?: string; out?: string }
interface Source { page: string; revision: string | null; title: string; content: string; format: Format }
/** What page.ts already has. */
interface Shared {
  pageAt: (value: string, json: boolean) => { key: string; path: string }
  load: <T>(json: boolean, work: () => Promise<T>) => Promise<T>
  readText: (source: string, max: number, tooBig: string, json: boolean) => Promise<string>
  maxBytes: number
  tooBig: string
}

export function registerPageLook(group: Command, opts: HttpOptions, shared: Shared, start: StartEgo = startEgo): void {
  const { pageAt, load, readText, maxBytes, tooBig } = shared

  async function sourceOf(value: string, revision: string | undefined, json: boolean): Promise<Source> {
    const format = formatOfName(value)
    if (format) {
      if (revision !== undefined) failCli('A --revision csak mentett oldalhoz adható meg.', 2, { json })
      const content = await readText(value, maxBytes, tooBig, json)
      const title = (format === 'markdown' ? headingOf(content) : titleOf(content)) || basename(value, extname(value))
      return { page: value, revision: null, title, content, format }
    }
    const { key, path } = pageAt(value, json)
    if (revision !== undefined && !revision.trim()) failCli('A --revision nem lehet üres.', 2, { json })
    requireLogin(opts, json)
    const page = await load(json, () => get<{ title: string; revision: string; html: string; format?: Format }>(revision === undefined ? path : `${path}?revision=${encodeURIComponent(revision)}`, opts))
    // A server without versions would answer with the present one.
    if (revision !== undefined && String(page.revision) !== revision) failCli('A szerver nem a kért változatot adta vissza.', 1, { json, code: 'revision_unavailable' })
    return { page: key, revision: page.revision, title: page.title, content: page.html, format: page.format ?? 'html' }
  }

  async function look(source: Source, sizes: Size[], steps: Step[], dir: string, signal: AbortSignal): Promise<View[]> {
    const id = randomBytes(6).toString('hex')
    const name = slugOf(source.title) || 'oldal'
    const server = await servePage(lookDocument(source.content, source.format))
    const views: View[] = []
    const limitMs = VIEW_LIMIT_MS + steps.reduce((sum, step) => step.do === 'wait' ? sum + step.ms : sum, 0)
    const reported = steps.map((step) => step.do === 'fill' ? { ...step, value: '••••' } : step)
    try {
      for (const size of sizes) {
        const space = `haszno-look-${id}-${size}`
        const mark = `haszno-look:${randomBytes(16).toString('hex')}:`
        const screenshot = join(dir, `${name}-${size}-${id}.png`)
        const run = await start(lookScript({ space, mark, url: server.url, size, screenshot, steps }), { limitMs, signal })
        if (run.missing) throw new CodedError(`Az oldal megnézéséhez az ego-browser kell ezen a gépen (Node ${EGO_NODE} vagy újabb). ${INSTALL}`, 'ego_browser_missing')
        let cleanup = ''
        if (signal.aborted || run.timedOut || run.code !== 0) {
          const close = await start(closeScript(space), { limitMs: CLOSE_LIMIT_MS })
          if (close.timedOut || close.code !== 0) cleanup = ` Nem sikerült bezárni az ego-browser munkaterületét: ${space}.`
        }
        if (signal.aborted) throw new CodedError('Megszakítva: az oldalt nem néztük meg.' + cleanup, 'interrupted')
        const view = !run.timedOut && run.code === 0 ? parseAnswer(run.stdout, mark, size, reported) : undefined
        if (view) {
          if (view.screenshot !== screenshot || !statSync(screenshot, { throwIfNoEntry: false })?.isFile()) {
            view.screenshot = ''
            view.errors.push({ kind: 'error', message: 'Nem készült képernyőkép.' })
          }
          views.push(view)
        } else if (run.timedOut) {
          const message = `${limitMs / 1000} másodperc alatt sem lett kész: leállítottuk a nézéshez indított ego-browser folyamatot (mást nem).${cleanup}`
          views.push({ ...emptyView(size), errors: [{ kind: 'error', message }], steps: reported.map((step) => ({ step, ok: false, detail: 'nem tudni, lefutott-e: időtúllépés', changed: false })) })
        } else {
          const old = Number(process.versions.node.split('.')[0]) < EGO_NODE ? ` Az ego-browserhez Node ${EGO_NODE} vagy újabb kell, ez itt ${process.versions.node}.` : ''
          throw new CodedError(`Az ego-browser nem tudta megnézni az oldalt (kilépési kód: ${run.code ?? '–'}).${cleanup}${old} Ha nincs jól telepítve: ${INSTALL}`, 'ego_browser_failed')
        }
      }
    } finally {
      server.close()
    }
    return views
  }

  group.command('look <kulcs|fájl>')
    .description('Megnézi az oldalt böngészőben (telefonon és gépen): kép, tartalom, hibák, kilógó elemek, működnek-e a gombok (ego-browser kell hozzá)')
    .option('--revision <változat>', 'egy korábbi változat (haszno page versions)')
    .option('--size <méret>', 'phone, desktop vagy both', 'both')
    .option('--steps <fájl>', `legfeljebb ${MAX_STEPS} kipróbálandó lépés JSON-ban (vagy „-”: stdin): [{"do":"click","on":"text=Mentés"},{"do":"expect","text":"Kész"}]`)
    .option('--out <mappa>', 'ide kerülnek a képek (alapból új ideiglenes mappába). A fill lépéshez kötelező: a képen látszhat a beírt tesztadat.')
    .action(async (value: string, o: Options, cmd: Command) => {
      const json = wantsJson(cmd)
      if (!['phone', 'desktop', 'both'].includes(o.size)) failCli('A --size értéke phone, desktop vagy both.', 2, { json })
      if (o.out !== undefined && !o.out.trim()) failCli('Az --out nem lehet üres.', 2, { json })
      const sizes: Size[] = o.size === 'both' ? ['phone', 'desktop'] : [o.size as Size]
      const steps = o.steps === undefined ? [] : parseSteps(await readText(o.steps, maxBytes, 'A --steps fájl túl nagy.', json))
      if (typeof steps === 'string') return failCli(steps, 2, { json })
      if (!o.out && steps.some((step) => step.do === 'fill')) return failCli('A fill lépéshez add meg a képek mappáját (--out). A beírt adat látszhat a képen, csak tesztadatot használj.', 2, { json })
      const source = await sourceOf(value, o.revision, json)
      if (source.format === 'markdown') process.stderr.write('A Markdown oldalt a szerver rajzolja meg, és API-kulccsal az nem nyitható meg: itt a nyers szövege látszik, nem a végső kinézete.\n')

      const controller = new AbortController()
      // The first signal cleans up (at most 10 seconds), a second one ends the command at once.
      const stop = () => controller.abort()
      process.once('SIGINT', stop).once('SIGTERM', stop)
      let made = ''
      let views: View[]
      try {
        views = await load(json, async () => {
          try {
            let dir = o.out === undefined ? '' : resolve(o.out)
            if (dir) mkdirSync(dir, { recursive: true })
            else dir = made = mkdtempSync(join(tmpdir(), 'haszno-look-'))
            return await look(source, sizes, steps, dir, controller.signal)
          } catch (error) {
            if (made) rmSync(made, { recursive: true, force: true })
            throw error
          }
        })
      } finally {
        process.off('SIGINT', stop).off('SIGTERM', stop)
      }
      if (made && views.every((v) => !v.screenshot)) rmSync(made, { recursive: true, force: true })
      const ok = views.every(good)
      if (json) printJson({ page: source.page, revision: source.revision, title: source.title, ok, views })
      else printLines([`${clean(source.title)} (${clean(source.page)}): ${ok ? 'nem találtunk hibát' : 'hibát találtunk'}`, ...views.flatMap(describe)])
      if (!ok) process.exitCode = 1
    })
}
