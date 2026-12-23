/**
 * CLI commands — video (marketingvideó a helyi, bejelentkezett Higgsfield CLI-vel).
 *
 *   haszno video create --image <path|url> --prompt "<text>" [--model seedance|kling|veo] [--aspect 9:16|16:9|1:1]
 *                       [--duration <s>] [--title <t>] [--product <id>]
 *   haszno video list
 *
 * A Higgsfield OAuth-tokent SOHA nem látja a Haszno: a helyi `higgsfield` CLI generál a saját fiókod
 * kreditjeiből, a kész mp4-et a CLI tölti fel a Haszno Blob-tárába (MCP: upload_url → put → register).
 *
 * Exit codes: 0 ok · 1 futásidejű hiba · 2 hibás használat / hiányzó előfeltétel
 */
import { spawn } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { Command, Option } from 'commander'
import { failCli } from '../client/cli-error.js'
import { callMcpTool } from '../client/mcp.js'
import type { HttpOptions } from '../client/http.js'

export const MAX_VIDEO_BYTES = 60 * 1024 * 1024
export const VIDEO_MODELS: Record<string, string> = { seedance: 'seedance_2_5', kling: 'kling3_0_turbo', veo: 'veo3_1' }
const ASPECTS = ['9:16', '16:9', '1:1']
const INSTALL_HINT = 'A Higgsfield CLI nincs telepítve. Telepítsd: npm i -g @higgsfield/cli'
const LOGIN_HINT = 'A Higgsfield CLI nincs bejelentkezve. Futtasd: higgsfield auth login'
const NO_CREDITS = 'A Higgsfield-fiókodban nincs kredit (0). A videógeneráláshoz Higgsfield-előfizetés kell: https://higgsfield.ai'

export interface RunResult { code: number; stdout: string; stderr: string }
/** Runs `higgsfield <args>`; `stream` mirrors the child's stderr to ours (progress). Never uses a shell. */
export type HiggsfieldRunner = (args: string[], opts?: { stream?: boolean }) => Promise<RunResult>

export interface VideoDeps {
  higgsfield: HiggsfieldRunner
  callTool: (name: string, args: Record<string, unknown>) => Promise<string>
  putBlob: (pathname: string, data: Buffer, token: string) => Promise<{ url: string }>
  fetchFn: typeof fetch
}

export class MissingBinaryError extends Error {}

/** win32: the npm shim's JS entry (`{ entry }`, run with node), or a native `higgsfield.exe` (`{ exe }`, run directly). */
function resolveWindowsHiggsfield(env: NodeJS.ProcessEnv, existsSync: typeof fs.existsSync): { entry?: string; exe?: string } | undefined {
  const allowCmdShim = (env.PATHEXT ?? '.CMD').split(';').some((ext) => ext.trim().toLowerCase() === '.cmd')
  for (const dir of (env.PATH ?? env.Path ?? '').split(';')) {
    const value = dir.trim().replace(/^"(.*)"$/, '$1')
    if (!value) continue
    const prefix = path.win32.resolve(value)
    const shim = path.win32.join(prefix, 'higgsfield')
    if (existsSync(`${shim}.exe`)) return { exe: `${shim}.exe` } // non-npm install: a real executable needs no shell
    if (!existsSync(shim) && !(allowCmdShim && existsSync(`${shim}.cmd`))) continue
    const entry = path.win32.join(prefix, 'node_modules', '@higgsfield', 'cli', 'bin', 'higgsfield.js')
    if (existsSync(entry)) return { entry }
  }
  return undefined
}

export function createHiggsfieldRunner({ platform = process.platform, env = process.env, existsSync = fs.existsSync } = {}): HiggsfieldRunner {
  return async (args, opts = {}) => {
    const win = platform === 'win32' ? resolveWindowsHiggsfield(env, existsSync) : undefined
    const entry = win?.entry
    if (platform === 'win32' && !win) {
      throw new PrereqError('A Higgsfield CLI Windows-indítófájlja (higgsfield.js) nem található. Ellenőrizd a PATH beállítását, vagy telepítsd újra: npm i -g @higgsfield/cli')
    }
    return new Promise((resolve, reject) => {
      const child = spawn(entry ? process.execPath : win?.exe ?? 'higgsfield', entry ? [entry, ...args] : args, { stdio: ['ignore', 'pipe', 'pipe'] })
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', (d: Buffer) => { stdout += d.toString() })
      child.stderr.on('data', (d: Buffer) => { stderr += d.toString(); if (opts.stream) process.stderr.write(d) })
      child.on('error', (e: NodeJS.ErrnoException) => reject(!entry && e.code === 'ENOENT' ? new MissingBinaryError('higgsfield') : e))
      child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }))
    })
  }
}

export const spawnHiggsfield = createHiggsfieldRunner()

function parseJson(text: string): unknown {
  const t = text.trim()
  if (!t) return undefined
  try { return JSON.parse(t) } catch { /* maybe JSON lines */ }
  const items: unknown[] = []
  for (const line of t.split('\n')) {
    try { items.push(JSON.parse(line.trim())) } catch { /* progress text */ }
  }
  return items.length ? items : undefined
}

/** Ranks HTTP(S) video files and URLs identified by their video object. */
export function extractVideoUrl(value: unknown): string | undefined {
  const urls: Array<{ url: string; score: number }> = []
  const walk = (v: unknown, key: string, depth: number, inVideo: boolean) => {
    if (depth > 8) return
    if (typeof v === 'string') {
      if (!isUrl(v)) return
      let pathname: string
      try { pathname = new URL(v).pathname } catch { return }
      const videoExtension = /\.(mp4|mov)$/i.exec(pathname)?.[1].toLowerCase()
      const urlKey = /^(?:(?:video|result|raw|min|download)[_-]?)?url$/i.test(key)
      const preview = /\.(png|jpe?g|webp|gif)$/i.test(pathname) || /thumb|preview|poster/i.test(key)
      const explicitVideoKey = /^video[_-]?(?:url|download[_-]?url)$/i.test(key)
      if (!videoExtension && !((explicitVideoKey || (inVideo && (urlKey || /^video$/i.test(key)))) && !preview)) return
      let score = videoExtension === 'mp4' ? 4 : 0
      if (/video/i.test(key)) score += 2
      if (/url$/i.test(key)) score += 1
      if (preview) score -= 5
      urls.push({ url: v, score })
    } else if (Array.isArray(v)) v.forEach((x) => walk(x, key, depth + 1, inVideo))
    else if (v && typeof v === 'object') {
      const isVideoObject = inVideo || /^videos?$/i.test(key)
      for (const [k, x] of Object.entries(v)) walk(x, k, depth + 1, isVideoObject)
    }
  }
  walk(value, '', 0, false)
  urls.sort((a, b) => b.score - a.score)
  return urls[0] && urls[0].score >= 0 ? urls[0].url : undefined
}

function declaredParams(model: unknown): Set<string> | undefined {
  const params = (model as { params?: Array<{ name?: string }> } | null)?.params
  return Array.isArray(params) ? new Set(params.map((p) => String(p.name))) : undefined
}

export function buildGenerateArgs(jobType: string, declared: Set<string> | undefined, o: { prompt: string; image: string; aspect?: string; duration?: string }): string[] {
  const has = (n: string) => !declared || declared.has(n)
  const args = ['generate', 'create', jobType, '--prompt', o.prompt]
  if (declared?.has('start_image')) args.push('--start-image', o.image)
  else args.push('--image', o.image)
  if (o.aspect && has('aspect_ratio')) args.push('--aspect_ratio', o.aspect)
  if (o.duration && has('duration')) args.push('--duration', o.duration)
  args.push('--wait', '--json')
  return args
}

async function ensureHiggsfield(run: HiggsfieldRunner): Promise<void> {
  let res: RunResult
  try { res = await run(['account', 'status', '--json']) } catch (e) {
    if (e instanceof MissingBinaryError) throw new PrereqError(INSTALL_HINT)
    throw e
  }
  const status = res.code === 0 ? parseJson(res.stdout) as { credits?: unknown } | undefined : undefined
  if (!status || typeof status !== 'object' || Array.isArray(status)) throw new PrereqError(LOGIN_HINT)
  const credits = Number(status.credits)
  if (Number.isFinite(credits) && credits <= 0) throw new PrereqError(NO_CREDITS)
}

class PrereqError extends Error {}

function isUrl(s: string): boolean { return /^https?:\/\//i.test(s) }

async function downloadVideo(url: string, fetchFn: typeof fetch, dest: string): Promise<number> {
  const res = await fetchFn(url, { signal: AbortSignal.timeout(5 * 60_000) })
  if (!res.ok) throw new Error(`A videó letöltése nem sikerült (HTTP ${res.status}).`)
  const declared = Number(res.headers.get('content-length') ?? 0)
  if (declared > MAX_VIDEO_BYTES) throw new Error(`A videó túl nagy (${Math.round(declared / 1048576)} MB, max 60 MB).`)
  // A missing type or application/mp4 is fine: the ftyp check below is what proves it is an MP4.
  const contentType = res.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() ?? ''
  if (!/^video\/[^\s/]+$/.test(contentType) && !['', 'application/mp4', 'application/octet-stream', 'application/binary', 'binary/octet-stream'].includes(contentType)) {
    throw new Error('A letöltött fájl tartalomtípusa nem videó.')
  }
  const buf = Buffer.from(await res.arrayBuffer())
  if (buf.length > MAX_VIDEO_BYTES) throw new Error(`A videó túl nagy (${Math.round(buf.length / 1048576)} MB, max 60 MB).`)
  if (buf.toString('latin1', 4, 8) !== 'ftyp') throw new Error('A letöltött fájl nem MP4-videó.')
  fs.writeFileSync(dest, buf)
  return buf.length
}

function defaultDeps(http: HttpOptions): VideoDeps {
  return {
    higgsfield: spawnHiggsfield,
    callTool: (name, args) => callMcpTool(name, args, http),
    putBlob: async (pathname, data, token) => {
      const { put } = await import('@vercel/blob') // slow to load, so only the upload loads it
      return put(pathname, data, {
        access: 'public', token, contentType: 'video/mp4', addRandomSuffix: false, abortSignal: AbortSignal.timeout(5 * 60_000),
      })
    },
    fetchFn: fetch,
  }
}

interface CreateOpts { image: string; prompt: string; model: string; aspect?: string; duration?: string; title?: string; product?: string }

export async function createVideo(opts: CreateOpts, deps: VideoDeps, log: (m: string) => void): Promise<unknown> {
  const jobType = VIDEO_MODELS[opts.model]
  if (!jobType) throw new PrereqError(`Ismeretlen modell: ${opts.model}. Választható: ${Object.keys(VIDEO_MODELS).join(', ')}`)
  if (opts.aspect && !ASPECTS.includes(opts.aspect)) throw new PrereqError(`Ismeretlen képarány: ${opts.aspect}. Választható: ${ASPECTS.join(', ')}`)
  if (opts.duration && !/^[1-9]\d{0,2}$/.test(opts.duration)) throw new PrereqError('A --duration egész másodperc legyen.')
  if (opts.product && !/^[1-9]\d*$/.test(opts.product)) throw new PrereqError('A --product egész azonosító legyen.')
  if (!isUrl(opts.image) && !fs.existsSync(opts.image)) throw new PrereqError(`A kép nem található: ${opts.image}`)

  await ensureHiggsfield(deps.higgsfield)

  let declared: Set<string> | undefined
  try {
    const m = await deps.higgsfield(['model', 'get', jobType, '--json'])
    if (m.code === 0) declared = declaredParams(parseJson(m.stdout))
  } catch { /* fall back to default params */ }

  log(`Generálás: ${jobType} (a Higgsfield-fiókod kreditjéből)…`)
  const gen = await deps.higgsfield(buildGenerateArgs(jobType, declared, { prompt: opts.prompt, image: opts.image, aspect: opts.aspect, duration: opts.duration }), { stream: true })
  if (gen.code !== 0) {
    if (/insufficient (credits?|balance)|not enough credits?|no credits? (left|remaining)|out of credits?/i.test(gen.stderr + gen.stdout)) throw new PrereqError(NO_CREDITS)
    throw new Error(`A Higgsfield generálás nem sikerült (kilépési kód ${gen.code}).${gen.stderr.trim() ? ' ' + gen.stderr.trim().split('\n').pop() : ''}`)
  }
  const parsed = parseJson(gen.stdout)
  const videoUrl = extractVideoUrl(parsed)
  if (!videoUrl) {
    log(`Nem található videó-URL a Higgsfield válaszában. Nyers kimenet:\n${gen.stdout.slice(0, 2000)}`)
    throw new Error('A Higgsfield válaszából nem olvasható ki a videó címe.')
  }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'haszno-video-'))
  const file = path.join(dir, 'video.mp4')
  try {
    log('Videó letöltése…')
    const size = await downloadVideo(videoUrl, deps.fetchFn, file)
    log('Feltöltés a Haszno tárhelyre…')
    const up = JSON.parse(await deps.callTool('haszno_marketing_video_upload_url', { filename: 'video.mp4', contentType: 'video/mp4', size })) as
      { pathname: string; clientToken: string }
    const blob = await deps.putBlob(up.pathname, fs.readFileSync(file), up.clientToken)
    const registered = await deps.callTool('haszno_marketing_video_register', {
      blobUrl: blob.url,
      prompt: opts.prompt,
      model: opts.model,
      ...(opts.title ? { title: opts.title } : {}),
      ...(isUrl(opts.image) ? { imageUrl: opts.image } : {}),
      ...(opts.product ? { productId: Number(opts.product) } : {}),
    })
    try { return JSON.parse(registered) } catch { return registered }
  } catch (e) {
    // The Higgsfield credits are already spent: never lose the finished video.
    log(`A legenerált videó (a kredit már levonva) itt érhető el: ${videoUrl}`)
    throw e
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

export function registerVideoCommands(program: Command, http: HttpOptions, depsOverride?: Partial<VideoDeps>): void {
  const deps = (): VideoDeps => ({ ...defaultDeps(http), ...depsOverride })
  const json = (c: Command) => Boolean(c.optsWithGlobals().json)
  const video = program.command('video').description('Marketingvideók (Higgsfield — a saját fiókoddal)')

  video.command('create')
    .description('Videó generálása a helyi Higgsfield CLI-vel és feltöltése a Hasznóba')
    .requiredOption('--image <path|url>', 'kiinduló kép (fájl vagy URL)')
    .requiredOption('--prompt <text>', 'a videó leírása')
    .addOption(new Option('--model <model>', 'modell').default('seedance'))
    .option('--aspect <ratio>', 'képarány: 9:16 | 16:9 | 1:1')
    .option('--duration <s>', 'hossz másodpercben')
    .option('--title <title>', 'cím')
    .option('--product <id>', 'termék azonosító')
    .action(async (o: CreateOpts, command: Command) => {
      const asJson = json(command)
      try {
        const result = await createVideo(o, deps(), (m) => process.stderr.write(m + '\n'))
        if (asJson) process.stdout.write(JSON.stringify(result) + '\n')
        else {
          const r = result as { id?: number; videoUrl?: string; url?: string }
          process.stdout.write(`Kész. Videó${r?.id ? ` #${r.id}` : ''}: ${r?.videoUrl ?? r?.url ?? JSON.stringify(result)}\n`)
        }
      } catch (e) {
        if (e instanceof PrereqError) failCli(e, 2, { json: asJson, code: 'video_prerequisite' })
        failCli(e, 1, { json: asJson, code: 'video_failed' })
      }
    })

  video.command('list')
    .description('A bolt marketingvideói')
    .action(async (_o: unknown, command: Command) => {
      const asJson = json(command)
      try {
        const text = await deps().callTool('haszno_marketing_video_list', {})
        if (asJson) { process.stdout.write(text.trim() + '\n'); return }
        const data = JSON.parse(text) as { videos?: Array<{ id: number; status: string; title?: string | null; model?: string | null; provider?: string; videoUrl?: string | null }> }
        const rows = data.videos ?? []
        if (!rows.length) { process.stdout.write('Még nincs marketingvideó.\n'); return }
        for (const v of rows) process.stdout.write(`#${v.id}  ${v.status}  ${v.provider ?? ''}  ${v.model ?? ''}  ${v.title ?? ''}  ${v.videoUrl ?? ''}\n`)
      } catch (e) {
        failCli(e, 1, { json: asJson, code: 'video_failed' })
      }
    })
}
