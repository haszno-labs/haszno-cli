import { Command } from 'commander'
import { afterEach, expect, it, vi } from 'vitest'
import type { HasznoClient } from '../client/index.js'
import { registerModulesCommands, resolveModuleId } from '../commands/modules.js'

const webshop = {
  id: 'webshop', label: 'Webshop', summary: 'Saját webshop.', home: '/app/webshop',
  menu: [{ path: '/app/webshop', label: 'Webshop' }],
  edit: { cli: ['haszno webshop list'], mcpTools: ['haszno_webshop_list'], api: [], firstSteps: ['Read the guide.'] },
  on: false, subscription: null,
}

function setup() {
  const modules = {
    listPrices: vi.fn(),
    listMy: vi.fn().mockResolvedValue({ items: [{ moduleId: 'webshop', status: 'active', billable: false, priceHuf: 0, paidThroughAt: null, cancelledAt: null, inWorkspace: true }], monthlyTotalHuf: 0 }),
    activate: vi.fn(), cancel: vi.fn(), resume: vi.fn(),
    manifest: vi.fn().mockResolvedValue({ workspace: { mode: 'demo', modulesChosen: true, modules: [] }, trialEndsAt: null, modules: [webshop], nextStep: 'haszno modules on webshop' }),
    enable: vi.fn().mockResolvedValue({ moduleId: 'webshop', status: 'active', on: true, message: 'A modul bekapcsolva.', checkout: null, nextStep: 'Read the guide.' }),
    disable: vi.fn().mockResolvedValue({ moduleId: 'webshop', status: 'ended', on: false, message: 'Kikapcsolva.' }),
  }
  const program = new Command().option('--json').exitOverride()
  registerModulesCommands(program, { modules } as unknown as HasznoClient)
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const out = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
  const err = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
  const run = (...args: string[]) => program.parseAsync(['node', 'haszno', 'modules', ...args])
  return { modules, run, log, out, err }
}

afterEach(() => {
  vi.restoreAllMocks()
  process.exitCode = 0
})

it('resolves module ids and short names', () => {
  expect(resolveModuleId('webshop')).toBe('webshop')
  expect(resolveModuleId('Etterem')).toBe('restaurant')
  expect(resolveModuleId('booking')).toBe('booking_other')
  expect(resolveModuleId('nincs')).toBeNull()
  for (const k of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) expect(resolveModuleId(k)).toBeNull()
})

it('`on` switches a module on through the agent API, without a confirmation flag', async () => {
  const { modules, run, log } = setup()
  await run('on', 'webshop')
  expect(modules.enable).toHaveBeenCalledWith('webshop')
  expect(log.mock.calls.flat().join('\n')).toContain('a menüben')
  expect(process.exitCode).toBe(0)
})

it('`on` accepts a short name', async () => {
  const { modules, run } = setup()
  await run('on', 'etterem')
  expect(modules.enable).toHaveBeenCalledWith('restaurant')
})

it('`on` rejects an unknown module without calling the API', async () => {
  const { modules, run, err } = setup()
  await run('on', 'nincs')
  expect(modules.enable).not.toHaveBeenCalled()
  expect(err).toHaveBeenCalled()
  expect(process.exitCode).toBe(1)
})

it('`off` needs --yes', async () => {
  const { modules, run } = setup()
  await run('off', 'webshop')
  expect(modules.disable).not.toHaveBeenCalled()
  expect(process.exitCode).toBe(1)
  process.exitCode = 0
  await run('off', 'webshop', '--yes')
  expect(modules.disable).toHaveBeenCalledWith('webshop')
})

it('`show <id>` prints how to edit the module; --json gives the manifest entry', async () => {
  const { run, log, out } = setup()
  await run('show', 'webshop')
  const text = log.mock.calls.flat().join('\n')
  expect(text).toContain('haszno webshop list')
  expect(text).toContain('haszno modules on webshop')
  await run('show', 'webshop', '--json')
  expect(JSON.parse(String(out.mock.calls.at(-1)?.[0]))).toMatchObject({ id: 'webshop', edit: { cli: ['haszno webshop list'] } })
})

it('`status` reads the items of /api/shop/modules/my', async () => {
  const { run, log } = setup()
  await run('status')
  expect(log.mock.calls.flat().join('\n')).toMatch(/webshop\s*\|\s*igen/)
})

it('`show <id>` fails when the server does not list the module', async () => {
  const { run, err, out } = setup()
  await run('show', 'fitness')
  expect(process.exitCode).toBe(1)
  expect(String(err.mock.calls.flat().join(''))).toContain('fitness')
  expect(out).not.toHaveBeenCalled()
})

it('`status` says so when no module is active', async () => {
  const { modules, run, log } = setup()
  modules.listMy.mockResolvedValue({ items: [], monthlyTotalHuf: 0 })
  await run('status')
  const printed = log.mock.calls.flat().join('\n')
  expect(printed).toContain('Nincs aktív modul.')
  expect(printed).not.toContain('Előfizetés')
})
