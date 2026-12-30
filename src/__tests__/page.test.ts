import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { openUrl } from '../client/open.js'
import { externalFiles, MAX_PAGE_BYTES, registerPageCommands, slugOf, titleOf } from '../commands/page.js'
import { runCommand, type Answers } from './run-command.js'

vi.mock('../client/open.js', () => ({ openUrl: vi.fn(async () => false) }))

const dir = mkdtempSync(join(tmpdir(), 'haszno-page-'))
const file = (name: string, body: string | Buffer) => {
  writeFileSync(join(dir, name), body)
  return join(dir, name)
}
const HTML = '<!doctype html><title>Heti  riport: Őszi &amp; t&eacute;li</title><h1>x</h1>'
const report = file('riport.html', HTML)
const KEY = 'workspace/heti-riport-oszi-teli'
const PATH = `/api/agent/pages/${KEY}`
const URL_ = 'https://haszno.example/p/abc'
const saved = { key: KEY, revision: 1, title: 'Heti riport: Őszi & téli', url: URL_ }
const page = { key: KEY, title: saved.title, revision: 4, html: HTML }
const run = (args: string[], answers: Answers = {}, more?: Parameters<typeof runCommand>[3]) => runCommand(registerPageCommands, ['page', ...args], answers, more)

beforeEach(() => vi.mocked(openUrl).mockClear())

describe('haszno page publish', () => {
  it('takes title and slug from the file and ends with the link', async () => {
    const r = await run(['publish', report], { [`PUT ${PATH}`]: saved })
    expect(r.exit).toBe(0)
    expect(r.out.trimEnd().split('\n').at(-1)).toBe(URL_)
    expect(r.calls).toEqual([{ route: `PUT ${PATH}`, body: { title: saved.title, html: HTML } }])
    expect(r.err).toBe('')
    expect(openUrl).not.toHaveBeenCalled()
  })

  it('reads stdin, takes the flags, prints the answer and opens the link', async () => {
    const r = await run(['publish', '-', '--title', 'T', '--slug', 's', '--project', 'p1', '--open', '--json'], { 'PUT /api/agent/pages/p1/s': saved }, { stdin: ['<h1>', 'x</h1>'] })
    expect(r.json()).toEqual(saved)
    expect(r.calls[0]!.body).toEqual({ title: 'T', html: '<h1>x</h1>' })
    expect(openUrl).toHaveBeenCalledWith(URL_)
    await run(['publish', '-', '--title', 'T', '--slug', 's', '--project', 'p1', '--open'], { 'PUT /api/agent/pages/p1/s': { ...saved, url: 'file:///etc/passwd' } }, { stdin: ['x'] })
    expect(openUrl).toHaveBeenCalledTimes(1)
  })

  it('does not overwrite without --replace, and says so', async () => {
    const r = await run(['publish', report], { [`PUT ${PATH}`]: [409, { error: 'revision', code: 'conflict' }] })
    expect(r.exit).toBe(1)
    expect(r.out).toBe('')
    expect(r.err).toContain('--replace')
    expect(r.calls).toHaveLength(1)
  })

  it('with --replace sends the current revision, or creates a page that is not there yet', async () => {
    const found = await run(['publish', report, '--replace'], { [`GET ${PATH}`]: page, [`PUT ${PATH}`]: saved })
    expect(found.calls.map((c) => c.route)).toEqual([`GET ${PATH}`, `PUT ${PATH}`])
    expect(found.calls[1]!.body.revision).toBe(4)
    const missing = await run(['publish', report, '--replace'], { [`PUT ${PATH}`]: saved })
    expect(missing.exit).toBe(0)
    expect(missing.calls[1]!.body).not.toHaveProperty('revision')
    const broken = await run(['publish', report, '--replace'], { [`GET ${PATH}`]: [403, { error: 'Nem.' }] })
    expect([broken.exit, broken.calls.length]).toEqual([1, 1])
  })

  it('refuses bad input before any request', async () => {
    for (const [args, said] of [
      [[file('ures.html', '')], 'Üres fájl'], [[file('nagy.html', Buffer.alloc(MAX_PAGE_BYTES + 1, 'a'))], '900 KB'], [[file('cimtelen.html', '<h1>x</h1>')], '--title'],
      [[report, '--slug', 'Rossz Slug'], '--slug'], [[report, '--project', '..'], '--project'], [[report, '--title', 'a'.repeat(101)], '100'],
    ] as const) {
      const r = await run(['publish', ...args])
      expect([r.exit, r.calls.length]).toEqual([2, 0])
      expect(r.err).toContain(said)
    }
    const piped = await run(['publish', '-'], {}, { stdin: [] })
    expect([piped.exit, piped.calls.length]).toEqual([2, 0])
  })

  it('warns about external files on stderr and still publishes', async () => {
    const r = await run(['publish', file('kulso.html', '<title>a</title><script src="https://cdn.example/x.js"></script>')], { 'PUT /api/agent/pages/workspace/a': saved })
    expect(r.exit).toBe(0)
    expect(r.err).toContain('https://cdn.example/x.js')
    expect(r.out).not.toContain('cdn.example')
  })
})

describe('other page commands', () => {
  const item = (slug: string) => ({ key: `workspace/${slug}`, title: slug, revision: 1, bytes: 2000, updatedAt: '2026-12-29T10:00:00Z' })

  it('lists every page of the answer', async () => {
    const answers = { 'GET /api/agent/pages': (q: { offset: string[] }) => ({ projects: [], configured: true, items: [item(`o${q.offset[0]}`)], nextOffset: q.offset[0] === '0' ? 1 : null }) }
    const r = await run(['list'], answers)
    expect(r.calls).toHaveLength(2)
    expect(r.out).toMatch(/workspace\/o0[\s\S]*workspace\/o1/)
    expect((await run(['list', '--json'], answers)).json().items).toHaveLength(2)
  })

  it('gets the html to stdout or into a file', async () => {
    expect((await run(['get', KEY], { [`GET ${PATH}`]: page })).out).toBe(HTML)
    const target = join(dir, 'ki.html')
    const r = await run(['get', KEY, '-o', target], { [`GET ${PATH}`]: page })
    expect([r.out, readFileSync(target, 'utf8')]).toEqual(['', HTML])
    expect((await run(['get', 'a/../b'])).exit).toBe(2)
  })

  it('opens or prints the link the server gives, and says when it gives none', async () => {
    expect((await run(['open', KEY], { [`GET ${PATH}`]: { ...page, url: URL_ } })).out).toBe(`${URL_}\n`)
    expect(openUrl).toHaveBeenCalledWith(URL_)
    const none = await run(['open', KEY], { [`GET ${PATH}`]: page })
    expect([none.exit, none.out]).toEqual([1, ''])
    expect(none.err).toContain('haszno page publish')
  })

  it('deletes only when confirmed, with the current revision', async () => {
    const answers = { [`GET ${PATH}`]: page, [`DELETE ${PATH}`]: { ok: true } }
    const asked = await run(['delete', KEY], answers, { stdin: [] })
    expect(asked.exit).toBe(1)
    expect(asked.calls.map((c) => c.route)).toEqual([`GET ${PATH}`])
    const done = await run(['delete', KEY, '--yes'], answers)
    expect(done.exit).toBe(0)
    expect(done.calls[1]).toEqual({ route: `DELETE ${PATH}`, body: { revision: ['4'] } })
  })
})

it('makes slugs and titles, and finds external files', () => {
  expect(slugOf('Árvíztűrő  Tükörfúrógép!')).toBe('arvizturo-tukorfurogep')
  expect(slugOf(`${'a'.repeat(62)} b`)).toBe('a'.repeat(62))
  expect(titleOf('<!-- <title>no</title> --><title>\n Egy &#233;s\n k&#x151; </title>')).toBe('Egy és kő')
  expect(externalFiles('<img src=a.png><img data-src="x" src="data:image/png;base64,AA"><link href=\'b.css\'><script>"<img src=c.png>"</script><a href="https://x">')).toEqual(['a.png', 'b.css'])
})

it('reads broken files of 1 MB at once, and odd titles as they are', () => {
  const started = Date.now()
  for (const part of ['<img ', '<!--', '<title>', '<script>', '<img src="', '<style><title>', '<title></titles>', '<img a=', 'src ']) {
    const html = part.repeat(Math.floor(MAX_PAGE_BYTES / part.length))
    titleOf(html)
    externalFiles(html)
  }
  expect(Date.now() - started).toBeLessThan(5000)
  expect(titleOf('<title>&constructor;</title>')).toBe('&constructor;')
  expect(titleOf('<p>İİİİ</p><TITLE lang="hu">Jó > rossz</Title>')).toBe('Jó > rossz')
  expect(externalFiles('<img alt="a > b" src="c.png">')).toEqual(['c.png'])
  expect(titleOf('<script>var a="</scripts>"; var b="<title>X</title>"</script><title>A</title>')).toBe('A')
  expect(titleOf('<!--><title>A</title>')).toBe('A')
  expect(externalFiles("<a href=/s?q='>l</a><img src=a.png>")).toEqual(['a.png'])
  expect(externalFiles('<img alt=\n          "a > b" src=c.png>')).toEqual(['c.png'])
})
