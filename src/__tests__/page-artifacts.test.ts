import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { headingOf } from '../commands/page-content.js'
import { registerPageCommands } from '../commands/page.js'
import { runCommand, type Answers } from './run-command.js'

vi.mock('../client/open.js', () => ({ openUrl: vi.fn(async () => false) }))

const dir = mkdtempSync(join(tmpdir(), 'haszno-artifacts-'))
const file = (name: string, body: string) => {
  writeFileSync(join(dir, name), body)
  return join(dir, name)
}
const KEY = 'workspace/a'
const PATH = `/api/agent/pages/${KEY}`
const page = { key: KEY, title: 'A', revision: 'r4', html: '<p>x</p>', url: 'https://haszno.example/p/a', shareUrl: 'https://haszno.example/s/t', invited: 2 }
const saved = { ...page, revision: 'r5' }
const run = (args: string[], answers: Answers = {}, more?: Parameters<typeof runCommand>[3]) => runCommand(registerPageCommands, ['page', ...args], answers, more)
const read = { [`GET ${PATH}`]: page }

it('does not recommend replacing a page after an uncertain write', async () => {
  for (const [args, route, status] of [
    [['publish', file('a.html', '<title>A</title>')], `PUT ${PATH}`, 409],
    [['edit', KEY, '--old', 'x', '--new', 'y'], `POST ${PATH}/edit`, 404],
    [['restore', KEY, 'r1', '--yes'], `POST ${PATH}/restore`, 409],
    [['delete', KEY, '--yes'], `DELETE ${PATH}`, 409],
  ] as const) {
    let attempts = 0
    const r = await run([...args], { ...read, [route]: () => ++attempts === 1 ? [409, { code: 'idempotency_in_progress' }] : [status, { error: 'conflict' }] })
    expect([attempts, r.exit]).toEqual([2, 1])
    expect(r.err).toContain('bizonytalan')
    expect(r.err).not.toContain('--replace')
  }
})

describe('publish formats', () => {
  const put = (slug: string) => ({ [`PUT /api/agent/pages/workspace/${slug}`]: saved })

  it('takes the format from the extension and the title from the heading, the <title> or the file name', async () => {
    const md = await run(['publish', file('x.md', '```\n# code\n```\n# **Heti** [terv](u) ##\n'), '--task', 'T', '--note', 'N', '--agent', 'Ag'], put('heti-terv'))
    expect(md.calls[0]!.body).toMatchObject({ title: 'Heti terv', format: 'markdown', task: 'T', note: 'N', agent: 'Ag' })
    const svg = await run(['publish', file('rajz.svg', '<svg><rect/></svg>')], put('rajz'))
    expect(svg.calls[0]!.body).toMatchObject({ title: 'rajz', format: 'svg' })
    const flagged = await run(['publish', file('n.txt', 'sima'), '--format', 'markdown'], put('n'))
    expect(flagged.calls[0]!.body).toMatchObject({ title: 'n', format: 'markdown' })
    expect(headingOf('---\ntitle: x\n---\nFő cím\n===\n')).toBe('Fő cím')
    expect(headingOf('~~~~\n~~~\n# example\n~~~~\n# Real')).toBe('Real')
  })

  it('recognises svg and markdown on stdin, and asks for a title when there is none', async () => {
    const svg = await run(['publish', '-'], put('k'), { stdin: ['<?xml version="1.0"?>\n<svg><title>K</title></svg>'] })
    expect(svg.calls[0]!.body).toMatchObject({ title: 'K', format: 'svg' })
    const md = await run(['publish', '-'], put('m'), { stdin: ['# M\n'] })
    expect(md.calls[0]!.body).toMatchObject({ title: 'M', format: 'markdown' })
    const none = await run(['publish', '-', '--format', 'markdown'], {}, { stdin: ['sima'] })
    expect([none.exit, none.calls.length]).toEqual([2, 0])
    expect(none.err).toContain('--title')
  })

  it('says that unrecognised stdin content is saved as html', async () => {
    const r = await run(['publish', '-', '--title', 'p'], put('p'), { stdin: ['sima szöveg'] })
    expect(r.err).toContain('--format markdown')
    expect(r.calls[0]!.body).not.toHaveProperty('format')
  })

  it('turns a markdown page into html when an html file replaces it', async () => {
    const r = await run(['publish', file('a.html', '<title>a</title>'), '--replace'], { [`GET ${PATH}`]: { ...page, format: 'markdown' }, ...put('a') })
    expect(r.calls[1]!.body).toMatchObject({ format: 'html', revision: 'r4' })
    const piped = await run(['publish', '-', '--replace'], { [`GET ${PATH}`]: { ...page, format: 'svg' }, ...put('a') }, { stdin: ['<title>a</title>'] })
    expect(piped.calls[1]!.body).toMatchObject({ format: 'html', revision: 'r4' })
  })

  it('refuses a bad format or a too long field before any request', async () => {
    for (const args of [['--format', 'pdf'], ['--agent', 'a'.repeat(61)], ['--note', ' ']]) {
      const r = await run(['publish', file('b.html', '<title>b</title>'), ...args])
      expect([r.exit, r.calls.length]).toEqual([2, 0])
    }
  })

  it('says that nothing was saved when the page moved during --replace', async () => {
    const r = await run(['publish', file('c.html', '<title>a</title>'), '--replace', '--json'], { ...read, [`PUT ${PATH}`]: [409, { error: 'moved' }] })
    expect([r.exit, r.out]).toEqual([1, ''])
    expect(r.err).toContain('nem mentettünk')
  })
})

describe('versions, restore and older revisions', () => {
  const list = { versions: [{ revision: 'r4', title: 'A', at: '2026-12-29T10:00:00Z', bytes: 10, format: 'html', agent: 'Codex', note: 'jav', current: true }] }

  it('lists the versions', async () => {
    const answers = { [`GET ${PATH}/versions`]: list }
    expect((await run(['versions', KEY], answers)).out).toMatch(/r4 \(jelenlegi\)[\s\S]*Codex/)
    expect((await run(['versions', KEY, '--json'], answers)).json()).toEqual(list)
  })

  it('gets a kept version, and refuses when the server answers with another', async () => {
    const r = await run(['get', KEY, '--revision', 'r4'], read)
    expect(r.calls[0]!.body).toEqual({ revision: ['r4'] })
    expect(r.out).toBe('<p>x</p>')
    const other = await run(['get', KEY, '--revision', 'r1'], read)
    expect([other.exit, other.out]).toEqual([1, ''])
  })

  it('restores only when confirmed, and reports a moved page', async () => {
    const answers = { ...read, [`POST ${PATH}/restore`]: saved }
    const asked = await run(['restore', KEY, 'r1'], answers, { stdin: [] })
    expect([asked.exit, asked.calls.length]).toEqual([1, 1])
    expect(asked.err).toContain('--yes')
    const done = await run(['restore', KEY, 'r1', '--yes', '--json'], answers)
    expect(done.calls[1]!.body).toEqual({ version: 'r1', revision: 'r4' })
    expect(done.json()).toEqual(saved)
    const moved = await run(['restore', KEY, 'r1', '--yes'], { ...read, [`POST ${PATH}/restore`]: [409, { error: 'moved' }] })
    expect([moved.exit, moved.out]).toEqual([1, ''])
    expect(moved.err).toContain('nem mentettünk')
  })

  it('reports a page that moved before the delete', async () => {
    const r = await run(['delete', KEY, '--yes'], { ...read, [`DELETE ${PATH}`]: [409, { error: 'moved' }] })
    expect(r.exit).toBe(1)
    expect(r.err).toContain('nem töröltünk')
  })
})

describe('edit', () => {
  const answers = { ...read, [`POST ${PATH}/edit`]: saved }

  it('sends one replacement or a list with the revision it read', async () => {
    const one = await run(['edit', KEY, '--old', 'x', '--new', '', '--note', 'N'], answers)
    expect(one.calls[1]!.body).toEqual({ revision: 'r4', edits: [{ old_text: 'x', new_text: '' }], note: 'N' })
    const edits = [{ old_text: 'a', new_text: 'b' }, { old_text: 'b', new_text: 'c' }]
    const many = await run(['edit', KEY, '--edits', '-', '--json'], answers, { stdin: [JSON.stringify(edits)] })
    expect(many.calls[1]!.body.edits).toEqual(edits)
    expect(many.json()).toEqual(saved)
    expect((await run(['edit', KEY, '--edits', file('e.json', JSON.stringify(edits))], answers)).exit).toBe(0)
  })

  it('refuses bad edits before any request', async () => {
    for (const args of [[], ['--old', 'x'], ['--old', '', '--new', 'y'], ['--old', 'x', '--new', 'y', '--edits', 'f'], ['--edits', file('bad.json', '{')], ['--edits', file('empty.json', '[]')], ['--edits', file('null.json', '[null]')]]) {
      const r = await run(['edit', KEY, ...args], answers)
      expect([r.exit, r.calls.length]).toEqual([2, 0])
    }
  })

  it('passes on which text was not found once, and explains a server without edit and a moved page', async () => {
    for (const [status, said] of [[400, '2. csere'], [404, 'még nem tudja'], [409, 'megváltozott']] as const) {
      const r = await run(['edit', KEY, '--old', 'x', '--new', 'y', '--json'], { ...read, [`POST ${PATH}/edit`]: [status, { error: '2. csere: a szöveg kétszer szerepel.' }] })
      expect([r.exit, r.out]).toEqual([1, ''])
      expect(r.err).toContain(said)
    }
  })
})

describe('share state', () => {
  it('is shown by list, get and open', async () => {
    const item = { key: KEY, title: 'A', revision: 'r', bytes: 1, updatedAt: '2026-12-29T10:00:00Z', shareUrl: page.shareUrl, invited: 2 }
    const list = await run(['list'], { 'GET /api/agent/pages': { projects: [], configured: true, nextOffset: null, items: [item] } })
    expect(list.out).toContain('nyilvános link bekapcsolva, 2 meghívott')
    for (const command of ['get', 'open']) expect((await run([command, KEY], read)).err).toContain('nyilvános link bekapcsolva')
    expect((await run(['open', KEY, '--json'], read)).json()).toMatchObject({ shareUrl: page.shareUrl, invited: 2 })
  })
})
