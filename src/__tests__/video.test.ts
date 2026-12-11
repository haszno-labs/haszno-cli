import { Command } from 'commander'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChildProcess, spawn } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { PassThrough } from 'node:stream'
import { registerVideoCommands, createHiggsfieldRunner, extractVideoUrl, buildGenerateArgs, MissingBinaryError, type HiggsfieldRunner, type VideoDeps } from '../commands/video.js'

vi.mock('node:child_process', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  spawn: vi.fn(),
}))

class ExitError extends Error { constructor(readonly code: number) { super(`exit ${code}`) } }

const MODEL_JSON = JSON.stringify({ params: [{ name: 'prompt' }, { name: 'aspect_ratio' }, { name: 'duration' }, { name: 'start_image' }] })
const OK_STATUS = { code: 0, stdout: JSON.stringify({ credits: 120, email: 'x@y.z' }), stderr: '' }
const GEN_OK = { code: 0, stdout: JSON.stringify({ jobs: [{ id: 'j1', status: 'completed', result: { url: 'https://cdn.example/out.mp4' } }] }), stderr: '' }
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 16]), Buffer.from('ftypisom0000')])

let tmp: string
let img: string
let out: string[]
let err: string[]

beforeEach(() => {
  vi.mocked(spawn).mockReset()
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'video-test-'))
  img = path.join(tmp, 'p.png')
  fs.writeFileSync(img, 'png')
  out = []; err = []
  vi.spyOn(process.stdout, 'write').mockImplementation((s) => { out.push(String(s)); return true })
  vi.spyOn(process.stderr, 'write').mockImplementation((s) => { err.push(String(s)); return true })
  vi.spyOn(process, 'exit').mockImplementation(((c?: number) => { throw new ExitError(c ?? 0) }) as never)
})
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(tmp, { recursive: true, force: true }) })

function makeDeps(hf: HiggsfieldRunner, extra: Partial<VideoDeps> = {}) {
  const callTool = vi.fn(async (name: string) => {
    if (name === 'haszno_marketing_video_upload_url') return JSON.stringify({ pathname: 'marketing-videos/1/local-a.mp4', clientToken: 'tok', expiresAt: 'x' })
    if (name === 'haszno_marketing_video_register') return JSON.stringify({ id: 7, status: 'done', videoUrl: 'https://blob.example/v.mp4' })
    return JSON.stringify({ videos: [{ id: 7, status: 'done', provider: 'higgsfield-local', model: 'kling', title: 'T', videoUrl: 'https://blob.example/v.mp4' }] })
  })
  const putBlob = vi.fn(async () => ({ url: 'https://blob.example/marketing-videos/1/local-a.mp4' }))
  const fetchFn = vi.fn<typeof fetch>(async () => new Response(MP4, { headers: { 'content-type': 'video/mp4' } }))
  return { callTool, putBlob, fetchFn, higgsfield: hf, ...extra } as VideoDeps & { callTool: typeof callTool; putBlob: typeof putBlob }
}

async function run(args: string[], deps: VideoDeps) {
  const program = new Command().option('--json').exitOverride()
  registerVideoCommands(program, {}, deps)
  try { await program.parseAsync(['node', 'haszno', ...args]); return 0 } catch (e) { if (e instanceof ExitError) return e.code; throw e }
}

describe('haszno video create', () => {
  it('stops with an install hint when higgsfield is not installed', async () => {
    const deps = makeDeps(async () => { throw new MissingBinaryError('higgsfield') })
    expect(await run(['video', 'create', '--image', img, '--prompt', 'p'], deps)).toBe(2)
    expect(err.join('')).toContain('npm i -g @higgsfield/cli')
    expect(deps.callTool).not.toHaveBeenCalled()
  })

  it('stops with a login hint when not logged in', async () => {
    const deps = makeDeps(async () => ({ code: 1, stdout: '', stderr: 'not logged in' }))
    expect(await run(['video', 'create', '--image', img, '--prompt', 'p'], deps)).toBe(2)
    expect(err.join('')).toContain('higgsfield auth login')
  })

  it('stops on zero credits without generating', async () => {
    const hf = vi.fn<HiggsfieldRunner>(async () => ({ code: 0, stdout: JSON.stringify({ credits: 0 }), stderr: '' }))
    expect(await run(['video', 'create', '--image', img, '--prompt', 'p'], makeDeps(hf))).toBe(2)
    expect(err.join('')).toContain('nincs kredit')
    expect(hf).toHaveBeenCalledTimes(1)
  })

  it('rejects an unknown model before touching higgsfield', async () => {
    const hf = vi.fn<HiggsfieldRunner>()
    expect(await run(['video', 'create', '--image', img, '--prompt', 'p', '--model', 'sora'], makeDeps(hf))).toBe(2)
    expect(err.join('')).toContain('Ismeretlen modell')
    expect(hf).not.toHaveBeenCalled()
  })

  it.each([
    'video/mp4', 'application/octet-stream; charset=binary', 'application/binary', 'binary/octet-stream',
  ])('generates, downloads %s, uploads via client token, registers', async (type) => {
    const hf = vi.fn<HiggsfieldRunner>(async (args) => {
      if (args[0] === 'account') return OK_STATUS
      if (args[0] === 'model') return { code: 0, stdout: MODEL_JSON, stderr: '' }
      return GEN_OK
    })
    const fetchFn = vi.fn<typeof fetch>(async () => new Response(MP4, { headers: { 'content-type': type } }))
    const deps = makeDeps(hf, { fetchFn })
    const code = await run(['--json', 'video', 'create', '--image', img, '--prompt', 'szép', '--model', 'kling', '--aspect', '9:16', '--duration', '5', '--title', 'T', '--product', '12'], deps)
    expect(code).toBe(0)
    const gen = hf.mock.calls.find((c) => c[0][0] === 'generate')!
    expect(gen[0]).toEqual(['generate', 'create', 'kling3_0_turbo', '--prompt', 'szép', '--start-image', img, '--aspect_ratio', '9:16', '--duration', '5', '--wait', '--json'])
    expect(deps.callTool).toHaveBeenCalledWith('haszno_marketing_video_upload_url', { filename: 'video.mp4', contentType: 'video/mp4', size: MP4.length })
    expect(deps.putBlob).toHaveBeenCalledWith('marketing-videos/1/local-a.mp4', MP4, 'tok')
    expect(deps.callTool).toHaveBeenCalledWith('haszno_marketing_video_register', {
      blobUrl: 'https://blob.example/marketing-videos/1/local-a.mp4', prompt: 'szép', model: 'kling', title: 'T', productId: 12,
    })
    expect(JSON.parse(out.join(''))).toMatchObject({ id: 7, status: 'done' })
  })

  it('errors when the video is over the size cap', async () => {
    const hf: HiggsfieldRunner = async (args) => args[0] === 'account' ? OK_STATUS : args[0] === 'model' ? { code: 1, stdout: '', stderr: '' } : GEN_OK
    const fetchFn = vi.fn(async () => new Response('x', { status: 200, headers: { 'content-length': String(61 * 1024 * 1024) } })) as unknown as typeof fetch
    const deps = makeDeps(hf, { fetchFn })
    expect(await run(['video', 'create', '--image', img, '--prompt', 'p'], deps)).toBe(1)
    expect(err.join('')).toContain('túl nagy')
    expect(deps.putBlob).not.toHaveBeenCalled()
  })

  it.each([
    { reason: 'non-video content type', type: 'text/html', body: MP4, message: 'A letöltött fájl tartalomtípusa nem videó' },
    { reason: 'missing ftyp', type: 'video/mp4', body: Buffer.from('not an MP4'), message: 'A letöltött fájl nem MP4-videó' },
  ])('stops before uploading on $reason', async ({ type, body, message }) => {
    const fetchFn = vi.fn<typeof fetch>(async () => new Response(body, { headers: { 'content-type': type } }))
    const deps = makeDeps(async ([command]) => command === 'account' ? OK_STATUS : GEN_OK, { fetchFn })
    expect(await run(['video', 'create', '--image', img, '--prompt', 'p'], deps)).toBe(1)
    expect(err.join('')).toContain(message)
    expect(deps.callTool).not.toHaveBeenCalled()
    expect(deps.putBlob).not.toHaveBeenCalled()
  })

  it('prints raw Higgsfield output when it only contains a page URL', async () => {
    const stdout = JSON.stringify({ result: { url: 'https://higgsfield.ai/jobs/j1' } })
    const fetchFn = vi.fn<typeof fetch>()
    const deps = makeDeps(async ([command]) => command === 'account' ? OK_STATUS : { ...GEN_OK, stdout }, { fetchFn })
    expect(await run(['video', 'create', '--image', img, '--prompt', 'p'], deps)).toBe(1)
    expect(err.join('')).toContain(`Nyers kimenet:\n${stdout}`)
    expect(fetchFn).not.toHaveBeenCalled()
    expect(deps.callTool).not.toHaveBeenCalled()
  })
})

describe('haszno video list', () => {
  it('lists via the MCP tool', async () => {
    const deps = makeDeps(vi.fn())
    expect(await run(['video', 'list'], deps)).toBe(0)
    expect(deps.callTool).toHaveBeenCalledWith('haszno_marketing_video_list', {})
    expect(out.join('')).toContain('#7')
  })
})

describe('Higgsfield runner', () => {
  const prefix = 'C:\\Program Files\\npm'
  const entry = `${prefix}\\node_modules\\@higgsfield\\cli\\bin\\higgsfield.js`
  const args = ['generate', 'create', 'seedance_2_5', '--prompt', 'szép & "idézet" %PATH% !x!']

  function mockChild() {
    const child = Object.assign(new ChildProcess(), { stdout: new PassThrough(), stderr: new PassThrough() })
    vi.mocked(spawn).mockReturnValue(child)
    return child
  }

  it.each(['higgsfield.cmd', 'higgsfield'])('runs the npm entry with Node on win32 when %s exists', async (shim) => {
    const files = new Set([`D:\\stale\\${shim}`, `${prefix}\\${shim}`, entry])
    const runner = createHiggsfieldRunner({
      platform: 'win32',
      env: { Path: `D:\\stale;"${prefix}"`, PATHEXT: '.EXE;.cMd' },
      existsSync: (file) => files.has(String(file)),
    })
    const child = mockChild()
    const result = runner(args)
    expect(spawn).toHaveBeenCalledTimes(1)
    expect(spawn).toHaveBeenCalledWith(process.execPath, [entry, ...args], { stdio: ['ignore', 'pipe', 'pipe'] })
    child.stdout.write('ok')
    child.emit('close', 0)
    await expect(result).resolves.toEqual({ code: 0, stdout: 'ok', stderr: '' })
  })

  it.each([
    { reason: 'the shim has no JavaScript entry', pathext: '.CMD', files: [`${prefix}\\higgsfield.cmd`] },
    { reason: 'PATHEXT excludes the cmd shim', pathext: '.EXE', files: [`${prefix}\\higgsfield.cmd`, entry] },
  ])('refuses to start on win32 when $reason', async ({ pathext, files }) => {
    const runner = createHiggsfieldRunner({
      platform: 'win32',
      env: { PATH: prefix, PATHEXT: pathext },
      existsSync: (file) => files.includes(String(file)),
    })
    await expect(runner(args)).rejects.toThrow('A Higgsfield CLI Windows-indítófájlja (higgsfield.js) nem található')
    expect(spawn).not.toHaveBeenCalled()
  })

  it('runs a native higgsfield.exe directly on win32 (non-npm install)', async () => {
    const exe = `${prefix}\\higgsfield.exe`
    const runner = createHiggsfieldRunner({ platform: 'win32', env: { PATH: prefix, PATHEXT: '.EXE' }, existsSync: (f) => String(f) === exe })
    const child = mockChild()
    const result = runner(args)
    expect(spawn).toHaveBeenCalledWith(exe, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    child.emit('close', 0)
    await expect(result).resolves.toMatchObject({ code: 0 })
  })

  it.each(['linux', 'darwin'] as const)('spawns higgsfield directly on %s', async (platform) => {
    const existsSync = vi.fn()
    const runner = createHiggsfieldRunner({ platform, existsSync })
    const child = mockChild()
    const result = runner(args)
    expect(spawn).toHaveBeenCalledTimes(1)
    expect(spawn).toHaveBeenCalledWith('higgsfield', args, { stdio: ['ignore', 'pipe', 'pipe'] })
    expect(existsSync).not.toHaveBeenCalled()
    child.emit('close', 0)
    await expect(result).resolves.toMatchObject({ code: 0 })
  })
})

describe('helpers', () => {
  it('extractVideoUrl prefers mp4 over thumbnails and other video formats', () => {
    expect(extractVideoUrl({
      thumbnail_url: 'https://c/t.png', video_url: 'https://c/v.webm', results: [{ url: 'https://c/v.mp4' }],
    })).toBe('https://c/v.mp4')
    expect(extractVideoUrl({ nothing: 1 })).toBeUndefined()
  })
  it.each([
    'https://higgsfield.ai/jobs/j1',
    'https://higgsfield.ai/jobs/j1?file=out.mp4',
  ])('extractVideoUrl rejects a page URL even under a generic URL key (%s)', (url) => {
    expect(extractVideoUrl({ result: { url } })).toBeUndefined()
  })

  it.each(['mp4', 'mov'])('extractVideoUrl accepts a signed .%s URL', (ext) => {
    const url = `https://cdn.example/out.${ext}?token=example`
    expect(extractVideoUrl({ result: [url] })).toBe(url)
  })

  it('extractVideoUrl ignores .webm (no MP4 ftyp box, the upload is video/mp4)', () => {
    expect(extractVideoUrl({ result: ['https://cdn.example/out.webm?token=example'] })).toBeUndefined()
  })

  it('extractVideoUrl accepts an extensionless URL under an explicit video_url key', () => {
    expect(extractVideoUrl({ video_url: 'https://cdn.example/signed-download' })).toBe('https://cdn.example/signed-download')
  })

  it('extractVideoUrl accepts an extensionless URL inside a video object', () => {
    const url = 'https://cdn.example/signed-download'
    expect(extractVideoUrl({ result: { videos: [{ page_url: 'https://higgsfield.ai/jobs/j1', url }] } })).toBe(url)
  })
  it('buildGenerateArgs only passes declared params', () => {
    const args = buildGenerateArgs('veo3_1', new Set(['prompt', 'start_image']), { prompt: 'p', image: 'a.png', aspect: '9:16', duration: '5' })
    expect(args).not.toContain('--aspect_ratio')
    expect(args).not.toContain('--duration')
  })
})
