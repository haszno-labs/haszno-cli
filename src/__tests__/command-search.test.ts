import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { Command } from 'commander'
import { describe, expect, it, vi } from 'vitest'
import { searchCommands, WORDS } from '../client/command-search.js'
import { explainParseError } from '../client/did-you-mean.js'
import { registerCapabilityCommands } from '../commands/capabilities.js'

/** The real command tree, read from the built CLI (the CI builds before the tests). */
function realTree(): Command {
  const script = execFileSync(process.execPath, [join(__dirname, '../../dist/index.js'), 'completion', 'fish'], { encoding: 'utf8' })
  const root = new Command('haszno').exitOverride()
  const found = script.matchAll(/^complete -c haszno -n 'test \(__haszno_path\) = "([^"]*)"' -f -a '([^']+)' -d '((?:\\'|[^'])*)'$/gm)
  for (const [, path, name, description] of found) {
    const parent = path!.split(' ').filter(Boolean).reduce<Command>((at, part) => at.commands.find((c) => c.name() === part)!, root)
    parent.command(name!).description(description!)
  }
  return root
}
const root = realTree()

describe('command search', () => {
  it('names only commands that exist', () => {
    const exists = (path: string) => path.split(' ').reduce<Command | undefined>((at, part) => at?.commands.find((c) => c.name() === part), root)
    expect(Object.keys(WORDS).filter((path) => !exists(path))).toEqual([])
  })

  it.each([
    ['készlet', 'restock'], ['mi fogy ki a raktárból', 'restock'], ['mit rendeljek', 'restock'],
    ['késik a rendelésem', 'orders late'], ['késő feladások', 'orders late'],
    ['visszaesett a forgalom', 'stores'], ['hogy mennek a boltjaim', 'stores'],
    ['termékleírás átírása', 'stores texts save'], ['versenytársaim', 'data competitors'], ['bejelentkezés', 'login'],
    ['mit csináljak ma', 'today'], ['mi vár a jóváhagyásomra', 'approvals'], ['miért esett vissza a forgalmam', 'stores diagnose'],
    ['visszaküldések', 'returns'], ['vevői vélemények', 'reviews'], ['tömeges termékleírás', 'stores texts bulk preview'],
    ['figyelők', 'watchers'], ['figyelő kikapcsolása', 'watchers off'], ['levélsablonjaim', 'mail-templates list'], ['webshop dizájnok', 'webshop designs'],
    ['kép feltöltése', 'upload'], ['html riport mentése linkkel', 'page publish'], ['html oldal kinézete telefonon képernyőkép', 'page look'], ['saját sablonjaim', 'webshop templates list'], ['saját html dizájn feltöltése', 'webshop own-designs upload'],
    ['leltár', 'stock count'], ['mit kell becsomagolni', 'pack list'], ['csomagcímkék nyomtatása', 'pack labels'], ['sérülékeny bővítmények', 'security list'],
  ])('%s → %s', (query, path) => {
    expect(searchCommands(root, query)[0]?.path).toBe(path)
  })

  it('finds nothing for filler words or nonsense, and never a team command', () => {
    expect(searchCommands(root, 'hogy van ez')).toEqual([])
    expect(searchCommands(root, 'qqqq')).toEqual([])
    expect(searchCommands(root, 'admin release token', { limit: 5 }).filter((f) => f.path.startsWith('admin'))).toEqual([])
  })

  it('answers an unknown everyday word with commands, without the ones that remove something', () => {
    const hint = (argv: string[]) => explainParseError(root, `error: unknown command '${argv[0]}'`, argv, (v) => v).hint
    expect(hint(['készlet'])).toBe('Ezt keresed? haszno restock, haszno restock orders, haszno restock draft')
    expect(hint(['hirdetés', 'törlése'])).not.toMatch(/delete|remove/)
    expect(hint(['xyzabc'])).toBe('A parancsok listája: haszno help')
  })
})

describe('capabilities without the server', () => {
  async function run(args: string[], fetch: typeof globalThis.fetch) {
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    try {
      const program = new Command('haszno').option('--json').exitOverride()
      program.command('restock').description('Mi fogy ki')
      registerCapabilityCommands(program, { baseUrl: 'https://haszno.example', apiKey: 'haszno_test_fixture', fetch, retryDelayMs: 0 })
      await program.parseAsync(args, { from: 'user' })
      return stdout.mock.calls.map(([v]) => String(v)).join('')
    } finally {
      stdout.mockRestore()
    }
  }

  it('searches the CLI itself with --offline', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
    const answer = JSON.parse(await run(['capabilities', 'készlet', '--offline', '--json'], fetch))
    expect(fetch).not.toHaveBeenCalled()
    expect(answer).toMatchObject({ schemaVersion: 1, coverage: 'offline', matches: [{ cli: 'haszno restock', access: 'unknown', risk: 'unknown' }] })
  })

  it.each<[string, typeof globalThis.fetch]>([
    ['no connection', async () => { throw new TypeError('fetch failed') }],
    ['no sign-in', async () => Response.json({ error: 'x' }, { status: 401 })],
  ])('falls back to it with %s and says so', async (_name, fetch) => {
    const out = await run(['capabilities', 'készlet'], fetch)
    expect(out).toContain('nem érhető el')
    expect(out).toContain('haszno restock\n')
  })
})
