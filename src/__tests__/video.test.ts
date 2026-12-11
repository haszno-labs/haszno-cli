import { Command } from 'commander'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { registerVideoCommands, extractVideoUrl, buildGenerateArgs, MissingBinaryError, type HiggsfieldRunner, type VideoDeps } from '../commands/video.js'

class ExitError extends Error { constructor(readonly code: number) { super(`exit ${code}`) } }

const MODEL_JSON = JSON.stringify({ params: [{ name: 'prompt' }, { name: 'aspect_ratio' }, { name: 'duration' }, { name: 'start_image' }] })
const OK_STATUS = { code: 0, stdout: JSON.stringify({ credits: 120, email: 'x@y.z' }), stderr: '' }
const GEN_OK = { code: 0, stdout: JSON.stringify({ jobs: [{ id: 'j1', status: 'completed', result: { url: 'https://cdn.example/out.mp4' } }] }), stderr: '' }

let tmp: string
let img: string
let out: string[]
let err: string[]

beforeEach(() => {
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
  const fetchFn = vi.fn(async () => new Response(Buffer.from('mp4data'), { status: 200 })) as unknown as typeof fetch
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

  it('happy path: generates, downloads, uploads via client token, registers', async () => {
    const hf = vi.fn<HiggsfieldRunner>(async (args) => {
      if (args[0] === 'account') return OK_STATUS
      if (args[0] === 'model') return { code: 0, stdout: MODEL_JSON, stderr: '' }
      return GEN_OK
    })
    const deps = makeDeps(hf)
    const code = await run(['--json', 'video', 'create', '--image', img, '--prompt', 'szép', '--model', 'kling', '--aspect', '9:16', '--duration', '5', '--title', 'T', '--product', '12'], deps)
    expect(code).toBe(0)
    const gen = hf.mock.calls.find((c) => c[0][0] === 'generate')!
    expect(gen[0]).toEqual(['generate', 'create', 'kling3_0_turbo', '--prompt', 'szép', '--start-image', img, '--aspect_ratio', '9:16', '--duration', '5', '--wait', '--json'])
    expect(deps.callTool).toHaveBeenCalledWith('haszno_marketing_video_upload_url', { filename: 'video.mp4', contentType: 'video/mp4', size: 7 })
    expect(deps.putBlob).toHaveBeenCalledWith('marketing-videos/1/local-a.mp4', expect.any(Buffer), 'tok')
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
})

describe('haszno video list', () => {
  it('lists via the MCP tool', async () => {
    const deps = makeDeps(vi.fn())
    expect(await run(['video', 'list'], deps)).toBe(0)
    expect(deps.callTool).toHaveBeenCalledWith('haszno_marketing_video_list', {})
    expect(out.join('')).toContain('#7')
  })
})

describe('helpers', () => {
  it('extractVideoUrl prefers mp4 over thumbnails', () => {
    expect(extractVideoUrl({ thumbnail_url: 'https://c/t.png', results: [{ url: 'https://c/v.mp4' }] })).toBe('https://c/v.mp4')
    expect(extractVideoUrl({ nothing: 1 })).toBeUndefined()
  })
  it('buildGenerateArgs only passes declared params', () => {
    const args = buildGenerateArgs('veo3_1', new Set(['prompt', 'start_image']), { prompt: 'p', image: 'a.png', aspect: '9:16', duration: '5' })
    expect(args).not.toContain('--aspect_ratio')
    expect(args).not.toContain('--duration')
  })
})
