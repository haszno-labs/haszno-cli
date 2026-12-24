import { afterEach, describe, expect, it, vi } from 'vitest'
import { Command, Option } from 'commander'
import { configureCommandErrors } from '../client/cli-error.js'
import { closest } from '../client/did-you-mean.js'

afterEach(() => vi.restoreAllMocks())

async function fail(args: string[], json = false) {
  const action = vi.fn()
  const program = new Command('haszno').option('--json').option('--api-key <key>').exitOverride()
  const products = program.command('products')
  products.command('list').option('--status <status>').action(action)
  products.command('delete <id>').action(action)
  products.command('images').command('list').action(action)
  program.command('propose').requiredOption('--price <gross>').requiredOption('--reason <text>').action(action)
  program.command('upload <file>').addOption(new Option('--target <target>').choices(['bazaar', 'webshop'])).action(action)
  program.command('login').option('--password').action(action)
  configureCommandErrors(program, () => json, () => args)
  const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
  const error: unknown = await program.parseAsync(args, { from: 'user' }).catch((e: unknown) => e)
  const out = stderr.mock.calls.map(([v]) => String(v)).join('')
  stderr.mockRestore()
  expect(error).toMatchObject({ exitCode: 1 })
  expect(action).not.toHaveBeenCalled()
  return out
}

describe('did you mean', () => {
  it.each([
    [['prodcuts', 'lsit', '--status', 'a b'], "Erre gondoltál? Futtasd: haszno products list --status 'a b'"],
    [['products', 'list', '--stauts=new'], 'Erre gondoltál? Futtasd: haszno products list --status=new'],
    [['upload', 'x', '--target', 'baazar'], 'Erre gondoltál? Futtasd: haszno upload x --target bazaar'],
    [['upload', 'baazar', '--target', 'baazar'], 'Erre gondoltál? Futtasd: haszno upload baazar --target bazaar'],
    [['prodcuts', 'images', 'lsit'], 'Erre gondoltál? Futtasd: haszno products images list'],
    [['products', 'list', '--json=true'], 'A(z) --json kapcsoló nem vár értéket.'],
    [['upload', '--target', 'webshop'], 'Helyes forma: haszno upload <file> --target webshop'],
    [['propose', '--price', '10'], 'Helyes forma: haszno propose --price 10 --reason <text>'],
    [['propose', '--price'], 'Helyes forma: haszno propose --price <gross>'],
  ])('gives the whole command for %j', async (args, hint) => {
    const out = await fail(args)
    expect(out).toMatch(/^error: /)
    expect(out.split('\n')).toEqual([expect.any(String), hint, ''])
  })

  it('lists the valid names when nothing is close', async () => {
    expect(await fail(['products', 'zzzz'])).toContain('Érvényes alparancsok: list, delete, images')
    expect(await fail(['products', 'list', '--limit'])).toContain('Érvényes kapcsolók: --status, --json, --api-key')
  })

  it('knows other names of the same command', async () => {
    expect(await fail(['products', 'ls'])).toContain('Erre gondoltál? Futtasd: haszno products list')
  })

  it('keeps the JSON error shape and adds a hint', async () => {
    expect(JSON.parse(await fail(['products', 'lsit', '--json'], true))).toEqual({
      error: "unknown command 'lsit'", code: 'invalid_input', hint: 'Erre gondoltál? Futtasd: haszno products list --json',
    })
  })

  it.each([
    [['--api-kye=hunter2', 'products', 'list']],
    [['products', 'list', '--api-kye', 'hunter2']],
    [['login', '--pasword', 'hunter2']],
    [['products', 'lsit', '--api-key', 'hunter2']],
    [['products', 'lsit', '--api-kye', 'hunter2']],
    [['products', 'lsit', '--api-key', '-hunter2']],
    [['products', 'lsit', '--api-kye', '-hunter2']],
    [['logn', '--pasword', 'hunter2']],
    [['products', 'list', '--zzzzzz=hunter2']],
    [['products', 'lsit', 'token=hunter2']],
    [['products', 'lsit', 'Authorization: Bearer hunter2']],
  ])('never echoes a secret: %j', async (args) => {
    const out = await fail(args)
    expect(out).toContain('***')
    expect(out).not.toContain('hunter2')
  })

  it('offers a destructive word only for an unmistakable typo', () => {
    const commands = [['list'], ['delete']]
    expect(closest('lsit', commands)).toBe('list')
    expect(closest('dleete', commands)).toBe('delete')
    expect(closest('delet', commands)).toBeUndefined()
    expect(closest('--ye', [['--yes']])).toBeUndefined()
    expect(closest('--yse', [['--yes']])).toBe('--yes')
    expect(closest('bsh', [['bash'], ['zsh']])).toBeUndefined()
  })
})
