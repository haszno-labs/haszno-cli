import { Command } from 'commander'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { configureCliErrors } from '../client/cli-error.js'
import { MAX_DOCS_BYTES, registerDocsCommands } from '../commands/docs.js'

const section = (id: string, title: string, depth = 2) => ({ id, title, depth, url: `https://docs.haszno.com/hu/errors.html#${id}` })
const index = {
  languages: {
    hu: [
      {
        slug: 'errors', title: 'Hibák', description: 'Hibakódok', group: 'Alapok', html: 'https://docs.haszno.com/hu/errors.html',
        sections: [section('codes', 'Hibakódok'), section('limits', 'Sebességkorlát', 3), section('retry', 'Újrapróbálás')],
      },
      { slug: '../secret', title: 'x', description: '', html: '', sections: [] },
    ],
  },
}
const markdown = [
  '# Hibák', '## Hibakódok', 'Táblázat.', '```bash', '## nem címsor', '```',
  '### Sebességkorlát', 'Túl sok kérés a termékeknél.', '## Újrapróbálás', 'Várj, majd próbáld újra.\u001b[31m',
  'Navigation:', '- Next: x',
].join('\n\n')

const answer = async (url: string | URL | Request) =>
  new Response(String(url).endsWith('docs-index.json') ? JSON.stringify(index) : markdown)

async function run(args: string[], impl: typeof fetch = answer) {
  const fetch = vi.fn<typeof globalThis.fetch>(impl)
  const program = new Command('haszno').option('--json').exitOverride()
  configureCliErrors(() => program.opts().json === true, [])
  registerDocsCommands(program, { fetch, cacheDir: null })
  await program.parseAsync(['docs', ...args], { from: 'user' }).catch((error: Error) => {
    if (error.message !== 'exit') throw error
  })
  const text = (spy: typeof process.stdout.write) => vi.mocked(spy).mock.calls.map(([v]) => String(v)).join('')
  const exit = vi.mocked(process.exit).mock.lastCall?.[0]
  return { fetch, exit, stdout: text(process.stdout.write), stderr: text(process.stderr.write) }
}

beforeEach(() => {
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
  vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('exit') })
})
afterEach(() => {
  configureCliErrors(() => false, [])
  vi.restoreAllMocks()
})

describe('haszno docs', () => {
  it('reads a section as plain Markdown from the fixed host without credentials', async () => {
    const { fetch, stdout } = await run(['read', 'errors', '--section', 'codes'])
    expect(stdout).toBe('## Hibakódok\n\nTáblázat.\n\n```bash\n\n## nem címsor\n\n```\n\n### Sebességkorlát\n\nTúl sok kérés a termékeknél.\n')
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      'https://docs.haszno.com/docs-index.json', 'https://docs.haszno.com/hu/errors.md',
    ])
    for (const [, init] of fetch.mock.calls) {
      expect(Object.keys(init!)).toEqual(['redirect', 'signal'])
      expect(init!.redirect).toBe('error')
    }
  })

  it('strips terminal control characters and the navigation block from a section', async () => {
    const { stdout } = await run(['read', 'errors', '--section', '#retry'])
    expect(stdout).toBe('## Újrapróbálás\n\nVárj, majd próbáld újra.\n')
  })

  it('searches without accents, falls back to the stem and gives JSON', async () => {
    const { stdout } = await run(['search', 'termekeket', '--json'])
    expect(JSON.parse(stdout)).toMatchObject({
      lang: 'hu', total: 1,
      results: [{ page: 'errors', section: 'limits', url: 'https://docs.haszno.com/hu/errors.html#limits' }],
    })
  })

  it('prints a runnable read command for a search hit and honours --limit', async () => {
    const { stdout } = await run(['search', 'hibak', '--limit', '1'])
    expect(stdout).toContain('haszno docs read errors\n')
    expect(stdout).not.toContain('--section')
  })

  it('lists only pages whose slug is a plain name', async () => {
    const { stdout } = await run(['list'])
    expect(stdout).toBe('errors — Hibák\n')
  })

  it.each([
    [['read', 'nincs'], 'Érvényes oldalak: errors'],
    [['read', '../secret'], 'Érvényes oldalak: errors'],
    [['read', 'errors', '--section', 'nincs'], 'Érvényes szakaszok: codes, limits, retry'],
    [['list', '--lang', 'de'], 'Elérhető: hu'],
  ])('exits 2 and lists the valid values for %j', async (args, expected) => {
    const { exit, stderr } = await run(args)
    expect(exit).toBe(2)
    expect(stderr).toContain(expected)
  })

  it.each<[string, typeof fetch]>([
    ['unreachable', async () => { throw new TypeError('fetch failed') }],
    ['not published yet', async () => new Response('no', { status: 404 })],
    ['too large', async () => new Response('x'.repeat(MAX_DOCS_BYTES + 1))],
    ['not JSON', async () => new Response('<html>')],
  ])('reports a documentation that is %s', async (_name, impl) => {
    const { exit, stderr } = await run(['list', '--json'], impl)
    expect(exit).toBe(1)
    expect(JSON.parse(stderr)).toMatchObject({ code: 'docs_unavailable' })
  })
})
