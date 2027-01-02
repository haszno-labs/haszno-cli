import { Command } from 'commander'
import { afterEach, expect, it, vi } from 'vitest'
import { configureCliErrors } from '../client/cli-error.js'
import { registerHelpCommands } from '../commands/help.js'

function setup() {
  const program = new Command('haszno').version('0.8.0').option('--json').exitOverride()
  const action = vi.fn()
  const api = program.command('api')
  api.command('get <path>').alias('GET').requiredOption('--format <name>').action(action)
  api.command('internal', { hidden: true }).action(action)
  registerHelpCommands(program)
  configureCliErrors(() => Boolean(program.opts().json), [])
  const stdout = vi.spyOn(console, 'log').mockImplementation(() => {})
  return { program, action, stdout }
}

afterEach(() => {
  configureCliErrors(() => false, [])
  vi.restoreAllMocks()
})

it('offers human-friendly starting points without executing commands', async () => {
  const { program, action, stdout } = setup()
  await program.parseAsync(['help'], { from: 'user' })
  expect(stdout.mock.calls[0][0]).toContain('gyors útmutató')
  for (const group of ['customers', 'messages', 'coupons', 'carts', 'campaigns', 'warranty']) {
    expect(stdout.mock.calls[0][0]).toContain('haszno ' + group + ' list')
  }
  expect(stdout.mock.calls[0][0]).toContain('haszno help --json')
  expect(action).not.toHaveBeenCalled()
})

it('lists visible child commands in versioned JSON and includes agent tips at the root', async () => {
  const { program, stdout } = setup()
  await program.parseAsync(['--json', 'help'], { from: 'user' })
  expect(JSON.parse(stdout.mock.calls[0][0])).toMatchObject({
    schemaVersion: 1, cliVersion: '0.8.0', path: [],
    agentTips: expect.any(Array),
    commands: expect.arrayContaining([expect.objectContaining({ name: 'api', hasSubcommands: true })]),
  })
})

it('documents leaf arguments and mandatory options without enforcing them or executing the action', async () => {
  const { program, action, stdout } = setup()
  await program.parseAsync(['help', 'api', 'GET', '--json'], { from: 'user' })
  expect(JSON.parse(stdout.mock.calls[0][0])).toMatchObject({
    path: ['api', 'get'],
    arguments: [expect.objectContaining({ name: 'path', required: true })],
    options: expect.arrayContaining([{ flags: '--format <name>', description: '', required: true }]),
    commands: [],
  })
  expect(action).not.toHaveBeenCalled()
})

it('rejects hidden and unknown commands with the same structured invalid-input error', async () => {
  const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
  const exit = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('exit') })
  for (const name of ['not-a-command', 'internal']) {
    const { program, action, stdout } = setup()
    await expect(program.parseAsync(['help', 'api', name, '--json'], { from: 'user' })).rejects.toThrow('exit')
    expect(JSON.parse(String(stderr.mock.lastCall?.[0]))).toMatchObject({ code: 'invalid_input' })
    expect(exit).toHaveBeenLastCalledWith(2)
    expect(action).not.toHaveBeenCalled()
    expect(stdout).not.toHaveBeenCalled()
  }
})

it.each([
  [['help', 'pai', 'gte', '--json'], 'Erre gondoltál? Futtasd: haszno help api get --json'],
  [['help', 'api', 'gte', '--json'], 'Erre gondoltál? Futtasd: haszno help api get --json'],
  [['help', 'pai', 'nothing-like-it', '--json'], undefined],
])('suggests the whole help path for %j', async (args, hint) => {
  const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
  vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('exit') })
  const { program } = setup()
  await expect(program.parseAsync(args, { from: 'user' })).rejects.toThrow('exit')
  expect(JSON.parse(String(stderr.mock.lastCall?.[0])).hint).toBe(hint)
})
