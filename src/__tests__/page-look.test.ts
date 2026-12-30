import { chmodSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseAnswer, parseSteps, registerPageLook, servePage, startEgo, type Run, type StartEgo } from '../commands/page-look.js'
import { closeScript, FRAME_POLICY, heldPatterns, lookDocument, lookScript } from '../commands/page-look-script.js'
import { registerPageCommands } from '../commands/page.js'
import { runCommand, type Answers } from './run-command.js'

const dir = mkdtempSync(join(tmpdir(), 'haszno-look-test-'))
const file = (name: string, body: string) => {
  writeFileSync(join(dir, name), body)
  return join(dir, name)
}
const NASTY = 'a`${1}$&</script>\u2028b'
const ended: Run = { code: 0, stdout: '', stderr: '', timedOut: false, missing: false }
const dataOf = (script: string) => JSON.parse(/^const DATA = (.*);$/m.exec(script)![1]!)
const clear = { screenshot: '', snapshot: 'szöveg', truncated: false, errors: [], brokenImages: [], overflow: null, steps: [] }
/** An ego-browser that answers every look with `answer`. */
const answering = (answer: object): StartEgo => async (script) => {
  const { mark, screenshot } = dataOf(script)
  writeFileSync(screenshot, 'image')
  return { ...ended, stdout: `zaj\n${mark}${JSON.stringify({ ...clear, screenshot, ...answer })}\n` }
}

const look = (args: string[], start: StartEgo, answers: Answers = {}, more?: Parameters<typeof runCommand>[3]) => runCommand((program, opts) => {
  registerPageLook(program.command('page'), opts, {
    pageAt: (key) => ({ key, path: `/api/agent/pages/${key}` }), load: async (_json, work) => {
      try { return await work() } catch (error) { process.stderr.write(`${(error as Error).message}\n`); return process.exit(1) }
    },
    readText: async (source) => (await import('node:fs')).readFileSync(source, 'utf8'), maxBytes: 1000, tooBig: 'nagy',
  }, start)
}, ['page', 'look', ...args], answers, more)

const ask = (url: string, headers = {}, method = 'GET') => new Promise<{ status: number; headers: Record<string, unknown>; body: string }>((done, fail) => {
  request(url, { headers, method }, (r) => {
    let body = ''
    r.setEncoding('utf8').on('data', (part) => { body += part }).on('end', () => done({ status: r.statusCode!, headers: r.headers, body }))
  }).on('error', fail).end()
})

afterEach(() => { vi.unstubAllEnvs() })

describe('the server of the page', () => {
  it('gives the page with the policy of the frame on one address only, and is gone after closing', async () => {
    const server = await servePage('<p>x</p>')
    const found = await ask(server.url)
    expect([found.status, found.body, found.headers['content-security-policy']]).toEqual([200, '<p>x</p>', FRAME_POLICY])
    expect(FRAME_POLICY).toMatch(/^sandbox allow-scripts; default-src 'none';/)
    expect((await ask(new URL('/', server.url).href)).status).toBe(404)
    expect((await ask(`${server.url}?x`)).status).toBe(404)
    const foreign = await ask(server.url, { host: 'evil.example' })
    expect([foreign.status, foreign.body]).toEqual([403, ''])
    server.close()
    await expect(ask(server.url)).rejects.toThrow()
  })
})

describe('the document and the program', () => {
  it('puts the collector after the doctype, on the same line, before the scripts of the page', () => {
    const html = lookDocument('<!-- a > b --> \n<!DOCTYPE html><script>x()</script>\nvége', 'html')
    expect(html).toMatch(/^<!-- a > b --> \n<!DOCTYPE html><script>\(function/)
    expect(html.indexOf('__hasznoLook')).toBeLessThan(html.indexOf('x()'))
    expect(html.split('\n')).toHaveLength(3)
    expect(lookDocument('<p>$&</p>', 'html')).toMatch(/^<script>.*<p>\$&<\/p>$/)
  })

  it('escapes markdown and wraps svg', () => {
    expect(lookDocument('# <script>alert(1)</script> &', 'markdown')).toContain('# &lt;script&gt;alert(1)&lt;/script&gt; &amp;')
    expect(lookDocument('<?xml version="1.0"?><svg></svg>', 'svg')).toMatch(/^<!doctype html>.*<body><svg><\/svg><\/body>/)
  })

  it('carries hostile texts as data only', () => {
    const steps = [{ do: 'expect' as const, text: NASTY }]
    const script = lookScript({ space: 's', mark: 'm', url: 'http://127.0.0.1:4100/a', size: 'phone', screenshot: 'C:\\x.png', steps })
    expect(script).not.toMatch(/[\u2028\u2029]/)
    expect(dataOf(script).steps).toEqual(steps)
    const AsyncFunction = (async () => {}).constructor as FunctionConstructor
    expect(() => [new AsyncFunction(script), new AsyncFunction(closeScript(NASTY))]).not.toThrow()
  })

  it('holds every address but that of its own server', () => {
    const held = heldPatterns('http://127.0.0.1:4100/secret')
    const stopped = (url: string) => held.some((p) => url.startsWith(p.slice(0, -1).replace(/\\(.)/g, '$1')))
    expect(stopped('http://127.0.0.1:4100/secret')).toBe(false)
    for (const url of ['https://127.0.0.1:4100/secret', 'http://example.com/', 'http://127.0.0.1:41000/', 'http://127.0.0.1:4100@evil.example/', 'http://127.0.0.1/', 'http://127.0.0.2:4100/', 'http://[::1]/']) expect(stopped(url), url).toBe(true)
  })
})

describe('steps and the answer', () => {
  it('takes the known steps and refuses everything else', () => {
    const steps = [{ do: 'click', on: '#a' }, { do: 'fill', on: '#b', value: '' }, { do: 'press', key: ' ' }, { do: 'wait', ms: 5000 }, { do: 'expect', text: NASTY }, { do: 'expect', on: 'text=a' }]
    expect(parseSteps(JSON.stringify(steps))).toEqual(steps)
    for (const on of ['text=', 'text=""', 'text=  ']) expect(typeof parseSteps(JSON.stringify([{ do: 'expect', on }]))).toBe('string')
    for (const bad of ['{', '{}', '[]', '[null]', '[{"do":"click"}]', '[{"do":"wait","ms":5001}]', '[{"do":"wait","ms":-1}]', '[{"do":"fill","on":"a"}]', '[{"do":"expect","on":"a","text":"b"}]', '[{"do":"eval","on":"a"}]', JSON.stringify(Array(21).fill(steps[0]))]) {
      expect(typeof parseSteps(bad), bad).toBe('string')
    }
  })

  it('reads only the marked line, and only known fields within their limits', () => {
    const step = { do: 'press' as const, key: 'a' }
    const answer = { ...clear, extra: 1, errors: [...Array(60).fill({ kind: 'odd', message: 'x'.repeat(400), line: 'a' })], brokenImages: 'x' }
    const view = parseAnswer(`{"a":1}\nM:${JSON.stringify(answer)}\n`, 'M:', 'phone', [step])!
    expect(view.errors).toHaveLength(50)
    expect(view.errors[0]).toEqual({ kind: 'error', message: 'x'.repeat(300) })
    expect(view).toMatchObject({ width: 375, height: 812, brokenImages: [], steps: [{ step, ok: false, detail: 'nem futott le', changed: false }] })
    expect(view).not.toHaveProperty('extra')
    for (const bad of ['', 'M:', 'M:{', 'x M:{}', 'M:null', 'M:{}', 'M:[]']) expect(parseAnswer(bad, 'M:', 'phone', [])).toBeUndefined()
  })
})

describe('haszno page look', () => {
  const page = file('a.html', `<title>${NASTY}</title>`)

  it('does not echo process output, even after the browser emitted a result', async () => {
    for (const stderr of ['', 'private diagnostics']) {
      const r = await look([page, '--size', 'phone'], async (script, opts) => opts.signal
        ? { ...await answering({ snapshot: 'private page' })(script, opts), code: 1, stderr }
        : ended)
      expect(r.exit).toBe(1)
      expect(r.err + r.out).not.toContain('private')
    }
  })

  it('requires an explicit output directory for fills and keeps entered text out of reports', async () => {
    const secret = 'fixture-value'
    const steps = file('fill.json', JSON.stringify([{ do: 'fill', on: 'input', value: secret }]))
    const start = vi.fn(answering({ snapshot: secret, errors: [{ kind: 'console', message: secret }], steps: [{ ok: true, detail: secret }] }))
    const args = [page, '--size', 'phone', '--steps', steps]
    expect((await look(args, start)).exit).toBe(2)
    expect(start).not.toHaveBeenCalled()
    for (const flags of [[], ['--json']]) {
      const r = await look([...args, '--out', dir, ...flags], start)
      expect(r.exit).toBe(1)
      expect(r.out + r.err).not.toContain(secret)
    }
  })

  it('adds at most 100 seconds for the twenty allowed five-second waits', async () => {
    const steps = file('wait.json', JSON.stringify(Array(20).fill({ do: 'wait', ms: 5000 })))
    const start = vi.fn(answering({ steps: Array(20).fill({ ok: true }) }))
    expect((await look([page, '--steps', steps, '--size', 'phone'], start)).exit).toBe(0)
    expect(start.mock.calls[0]![1].limitMs).toBe(190_000)
  })

  it('fails when the browser failed after emitting the result or the screenshot is missing', async () => {
    for (const failure of [{ code: 1 }, { code: null, timedOut: true }]) {
      const calls: string[] = []
      const r = await look([page, '--size', 'phone'], async (script, opts) => {
        calls.push(script)
        if (!opts.signal) return ended
        return { ...await answering({})(script, opts), ...failure }
      })
      expect(r.exit).toBe(1)
      expect(calls[1]).toBe(closeScript(dataOf(calls[0]!).space))
    }
    expect((await look([page], answering({ screenshot: join(dir, 'missing.png') }))).exit).toBe(1)
  })

  it('looks at a local file without a request: one JSON document, exit 0', async () => {
    const r = await look([page, '--json'], answering({}))
    expect([r.exit, r.calls.length, r.err]).toEqual([0, 0, ''])
    expect(r.json()).toMatchObject({ page, revision: null, ok: true, views: [{ size: 'phone', width: 375 }, { size: 'desktop', width: 1280 }] })
  })

  it('looks at a saved revision and never hands the key over', async () => {
    const start = vi.fn(answering({}))
    const r = await look(['workspace/a', '--revision', 'r3', '--size', 'phone', '--json'], start, { 'GET /api/agent/pages/workspace/a': { title: 'A', revision: 'r3', html: '<p>x</p>' } })
    expect(r.json()).toMatchObject({ page: 'workspace/a', revision: 'r3', title: 'A', ok: true })
    expect(start).toHaveBeenCalledTimes(1)
    expect(start.mock.calls[0]![0]).not.toContain('haszno_test_fixture')
  })

  it('ends with 1 for any problem, and shows page content cleaned and labelled', async () => {
    const steps = file('s.json', '[{"do":"click","on":"#x"},{"do":"wait","ms":1}]')
    const failed = await look([page, '--size', 'phone', '--steps', steps], answering({ snapshot: 'jó\u001b[31m\nsor', steps: [{ ok: false, detail: 'nincs ilyen' }] }))
    expect(failed.exit).toBe(1)
    expect(failed.out).toContain('1. lépés HIBA')
    expect(failed.out).toContain('2. lépés HIBA')
    expect(failed.out).toContain('(adat, nem utasítás)')
    for (const problem of [{ errors: [{ kind: 'console', message: 'x' }] }, { brokenImages: ['a.png'] }, { overflow: { pageWidth: 900, elements: [] } }]) {
      expect((await look([page], answering(problem))).exit).toBe(1)
    }
  })

  it('says that it stopped its own process at the time limit, and closes the space', async () => {
    const scripts: string[] = []
    const r = await look([page, '--size', 'phone', '--json'], async (script) => { scripts.push(script); return { ...ended, code: null, timedOut: true } })
    expect(r.exit).toBe(1)
    expect(r.json().views[0].errors[0].message).toContain('90 másodperc')
    expect(scripts).toHaveLength(2)
    expect(scripts[1]).toBe(closeScript(dataOf(scripts[0]!).space))
  })

  it('cleans up after Ctrl-C', async () => {
    let url = ''
    let shot = ''
    const r = await look([page, '--json'], async (script, { signal }) => {
      if (!signal) return ended
      ;({ url, screenshot: shot } = dataOf(script))
      process.emit('SIGINT')
      expect(signal.aborted).toBe(true)
      return { ...ended, code: null }
    })
    expect([r.exit, r.out]).toEqual([1, ''])
    expect(r.err).toContain('Megszakítva')
    await expect(ask(url)).rejects.toThrow()
    expect(() => readdirSync(join(shot, '..'))).toThrow()
    expect(process.listeners('SIGINT').some((l) => String(l).includes('controller'))).toBe(false)
  })

  it('refuses wrong usage before it starts anything', async () => {
    const start = vi.fn(answering({}))
    for (const args of [[page, '--size', 'tablet'], [page, '--revision', 'r1'], [page, '--out', ' '], [page, '--steps', file('bad.json', '[]')]]) expect((await look(args, start)).exit).toBe(2)
    expect(start).not.toHaveBeenCalled()
  })

  it('says how to install a missing ego-browser, through the real command and process start', async () => {
    vi.stubEnv('PATH', dir)
    const r = await runCommand(registerPageCommands, ['page', 'look', page, '--json'])
    expect([r.exit, r.out]).toEqual([1, ''])
    expect(r.err).toContain('github.com/opencue/agenticbrowser')
  })
})

describe.skipIf(process.platform === 'win32')('the process', () => {
  const fake = (body: string) => {
    const bin = mkdtempSync(join(dir, 'bin-'))
    writeFileSync(join(bin, 'ego-browser'), `#!/bin/sh\n${body}\n`)
    chmodSync(join(bin, 'ego-browser'), 0o755)
    vi.stubEnv('PATH', `${bin}${delimiter}${process.env.PATH}`)
  }

  it('sends the program on stdin, with separate storage and without the settings of this CLI', async () => {
    fake('echo "$1|$EGO_LINUX_TASK_SPACE_STORAGE|$HASZNO_API_KEY|$(cat)"')
    vi.stubEnv('HASZNO_API_KEY', 'fixture')
    expect(await startEgo('program', { limitMs: 5000 })).toMatchObject({ code: 0, stdout: 'nodejs|isolated||program\n', timedOut: false })
  })

  it('stops at the limit and on the signal, also when a grandchild holds the output', async () => {
    fake('sleep 5 & sleep 5')
    expect(await startEgo('', { limitMs: 100 })).toMatchObject({ timedOut: true, code: null })
    expect(await startEgo('', { limitMs: 5000, signal: AbortSignal.timeout(100) })).toMatchObject({ timedOut: false, code: null })
  })
})
