import { execFileSync } from 'node:child_process'
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Command } from 'commander'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { detectAgents, inspectEntry, writeEntry } from '../client/agents.js'
import { configureCliErrors } from '../client/cli-error.js'
import { planFixes } from '../client/doctor-fix.js'
import { HasznoApiError } from '../client/error.js'
import type { HasznoClient, Order } from '../client/index.js'
import { openerCommand } from '../client/open.js'
import { completionScript } from '../commands/completion.js'
import { hasznoPageUrl, registerDocsCommands } from '../commands/docs.js'
import { type InitOptions, registerInitCommand } from '../commands/init.js'
import { registerOrdersCommands } from '../commands/orders.js'
import { registerRulesCommands } from '../commands/rules.js'

const TOKEN = 'haszno_live_secretsecret'
const URL_ = 'https://haszno.com/api/mcp'
let home: string

const output = (stream: 'stdout' | 'stderr') => vi.mocked(process[stream].write).mock.calls.map(([v]) => String(v)).join('')

async function run(register: (program: Command) => void, args: string[]) {
  const program = new Command('haszno').option('--json').exitOverride()
  configureCliErrors(() => program.opts().json === true, [TOKEN])
  register(program)
  await program.parseAsync(args, { from: 'user' }).catch((error: Error) => {
    if (error.message !== 'exit') throw error
  })
  return { exit: vi.mocked(process.exit).mock.lastCall?.[0], stdout: output('stdout'), stderr: output('stderr') }
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'haszno-cli-next-'))
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
  vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('exit') })
})
afterEach(() => {
  configureCliErrors(() => false, [])
  vi.restoreAllMocks()
  process.exitCode = undefined
  rmSync(home, { recursive: true, force: true })
})

describe('haszno init', () => {
  const setup = (options: Partial<InitOptions> = {}) => {
    mkdirSync(join(home, '.claude'))
    mkdirSync(join(home, '.cursor'))
    mkdirSync(join(home, '.codex'))
    writeFileSync(join(home, '.claude.json'), JSON.stringify({ keep: 1, mcpServers: { other: { command: 'x' } } }))
    writeFileSync(join(home, '.codex', 'config.toml'), '[mcp_servers.haszno]\ncommand = "mine"\n')
    const configPath = join(home, 'config.json')
    writeFileSync(configPath, JSON.stringify({ apiKey: TOKEN }))
    const installSkill = vi.fn(async () => {})
    const register = (program: Command) =>
      registerInitCommand(program, { home, env: {}, configPath, isTTY: () => false, installSkill, verifyToken: async () => true, ...options })
    return { register, installSkill }
  }

  it('adds missing entries with a backup, keeps existing ones and never prints the token', async () => {
    const { register, installSkill } = setup()
    const { stdout, stderr } = await run(register, ['init', '--yes', '--json'])
    const claude = JSON.parse(readFileSync(join(home, '.claude.json'), 'utf8'))
    expect(claude).toMatchObject({ keep: 1, mcpServers: { other: { command: 'x' } } })
    expect(claude.mcpServers.haszno).toEqual({ type: 'http', url: URL_, headers: { Authorization: `Bearer ${TOKEN}` } })
    expect(readdirSync(home).filter((f) => f.startsWith('.claude.json.haszno-backup-'))).toHaveLength(1)
    expect(readFileSync(join(home, '.codex', 'config.toml'), 'utf8')).toBe('[mcp_servers.haszno]\ncommand = "mine"\n')
    expect(statSync(join(home, '.cursor', 'mcp.json')).mode & 0o777).toBe(0o600)
    expect(installSkill).toHaveBeenCalledOnce()
    expect(JSON.parse(stdout).steps.map((s: { target: string; status: string }) => [s.target, s.status])).toEqual([
      ['claude', 'added'], ['codex', 'exists'], ['cursor', 'added'], ['skill', 'installed'],
    ])
    expect(stdout + stderr).not.toContain(TOKEN)
  })

  it('signs in at the saved server, not at haszno.com', async () => {
    const { register } = setup()
    writeFileSync(join(home, 'config.json'), JSON.stringify({ apiUrl: 'https://staging.example' }))
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ error: 'x' }, { status: 400 }))
    vi.stubEnv('HASZNO_EMAIL', 'a@example.com')
    vi.stubEnv('HASZNO_PASSWORD', 'x')
    try {
      await run(register, ['init', '--yes', '--json'])
      expect(fetch).toHaveBeenCalled()
      for (const [url] of fetch.mock.calls) expect(String(url)).toMatch(/^https:\/\/staging\.example\//)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('counts a saved HTTP Basic login as signed in', async () => {
    const { register } = setup()
    writeFileSync(join(home, 'config.json'), JSON.stringify({ basicAuth: 'user:pass' }))
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'))
    const { stderr } = await run(register, ['init', '--yes', '--json'])
    expect(stderr).toContain('már van beállított hitelesítés')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('does not copy a token the server refuses', async () => {
    const { register } = setup({ verifyToken: async () => false })
    await run(register, ['init', '--yes', '--json'])
    expect(readFileSync(join(home, '.claude.json'), 'utf8')).not.toContain(TOKEN)
    expect(readdirSync(join(home, '.cursor'))).toEqual([])
  })

  it('changes nothing without a TTY or --yes', async () => {
    const { register, installSkill } = setup()
    const before = readFileSync(join(home, '.claude.json'), 'utf8')
    const { exit, stderr } = await run(register, ['init', '--json'])
    expect(exit).toBe(2)
    expect(stderr).toContain('confirmation_required')
    expect(readFileSync(join(home, '.claude.json'), 'utf8')).toBe(before)
    expect(installSkill).not.toHaveBeenCalled()
  })

  it('asks for every change and skips the refused ones', async () => {
    const confirm = vi.fn(async (question: string) => question.includes('Cursor'))
    const { register, installSkill } = setup({ confirm, isTTY: () => true })
    await run(register, ['init'])
    expect(confirm).toHaveBeenCalledTimes(3)
    expect(readFileSync(join(home, '.claude.json'), 'utf8')).not.toContain(TOKEN)
    expect(readFileSync(join(home, '.cursor', 'mcp.json'), 'utf8')).toContain(URL_)
    expect(installSkill).not.toHaveBeenCalled()
  })
})

describe('MCP entries and doctor fixes', () => {
  const codex = () => {
    mkdirSync(join(home, '.codex'))
    return detectAgents({ home, env: {} })[0]!
  }

  it('appends to a Codex config and replaces only the haszno tables', () => {
    const agent = codex()
    writeFileSync(agent.configPath, 'model = "m"\n\n[mcp_servers.haszno]\nurl = "https://old.example/api/mcp"\n\n[mcp_servers.haszno.env]\nA = "1"\n\n[mcp_servers.other]\ncommand = "o"\n')
    expect(inspectEntry(agent, URL_).status).toBe('wrong')
    expect(() => writeEntry(agent, URL_, TOKEN)).toThrow('nem írom felül')
    writeEntry(agent, URL_, TOKEN, { replace: true })
    const text = readFileSync(agent.configPath, 'utf8')
    expect(text).toContain('model = "m"')
    expect(text).toContain('[mcp_servers.other]\ncommand = "o"')
    expect(text).not.toContain('old.example')
    expect(text).not.toContain('mcp_servers.haszno.env')
    expect(inspectEntry(agent, URL_).status).toBe('ok')
  })

  it('reads commented table headers with Windows line endings', () => {
    const agent = codex()
    writeFileSync(agent.configPath, '[mcp_servers.haszno] # mine\r\nurl = "https://old.example/api/mcp"\r\n\r\n[profiles.x] # note\r\nmodel = "m"\r\n')
    writeEntry(agent, URL_, TOKEN, { replace: true })
    const text = readFileSync(agent.configPath, 'utf8')
    expect(text).toContain('[profiles.x] # note\r\nmodel = "m"')
    expect(text.match(/mcp_servers\.haszno/g)).toHaveLength(1)
  })

  it('keeps bracketed tables, comments and multi-line strings around a replaced entry', () => {
    const agent = codex()
    const before = 'notes = """\n[mcp_servers.haszno]\n"""\n\n'
    const after = '# my project\n[projects."/home/u/[slug]"]\ntrust_level = "trusted"\n'
    writeFileSync(agent.configPath, `${before}["mcp_servers".haszno]\nurl = "https://old.example/api/mcp?token=${TOKEN}"\n\n${after}`)
    const state = inspectEntry(agent, URL_)
    expect(state).toMatchObject({ status: 'wrong', reason: 'más címre mutat: https://old.example/api/mcp' })
    writeEntry(agent, URL_, 'haszno_live_other', { replace: true })
    const text = readFileSync(agent.configPath, 'utf8')
    expect(text).toContain(before)
    expect(text).toContain(after)
    expect(text).not.toContain('old.example')
    expect(inspectEntry(agent, URL_).status).toBe('ok')
  })

  it('writes through a symlink and refuses a dangling one', () => {
    const agent = codex()
    const target = join(home, 'dotfiles.toml')
    symlinkSync(target, agent.configPath)
    expect(() => writeEntry(agent, URL_, TOKEN)).toThrow('nem létezik')
    writeFileSync(target, 'model = "m"\n')
    writeEntry(agent, URL_, TOKEN)
    expect(lstatSync(agent.configPath).isSymbolicLink()).toBe(true)
    expect(readFileSync(target, 'utf8')).toContain(URL_)
  })

  it('does not swap the production entry for a temporary address', async () => {
    const agent = codex()
    writeEntry(agent, URL_, TOKEN)
    const fixes = await planFixes({
      home, env: {}, configPath: join(home, 'none.json'), connection: { baseUrl: 'http://localhost:8790', apiKey: TOKEN }, authOk: true,
      version: '1.0.0', latestVersion: async () => undefined,
    })
    expect(fixes.map((f) => [f.id, Boolean(f.apply)])).toEqual([['mcp_codex', false]])
  })

  it('leaves a broken or inline config alone, and refuses plain http', () => {
    const agent = codex()
    writeFileSync(agent.configPath, 'mcp_servers = { haszno = { command = "x" } }\n')
    expect(inspectEntry(agent, URL_).status).toBe('unreadable')
    expect(() => writeEntry(agent, URL_, TOKEN, { replace: true })).toThrow()
    expect(() => writeEntry(agent, 'http://example.com/api/mcp', TOKEN)).toThrow('https')
  })

  it('repairs permissions and a missing entry, and only prints the update command', async () => {
    const agent = codex()
    const configPath = join(home, 'config.json')
    writeFileSync(configPath, '{}')
    chmodSync(configPath, 0o644)
    const fixes = await planFixes({
      home, env: {}, configPath, connection: { baseUrl: 'https://haszno.com', apiKey: TOKEN }, authOk: true,
      version: '0.16.0', latestVersion: async () => '0.17.0',
    })
    expect(fixes.map((f) => [f.id, Boolean(f.apply)])).toEqual([['config_permissions', true], ['mcp_codex', true], ['cli_outdated', false]])
    expect(JSON.stringify(fixes)).not.toContain(TOKEN)
    fixes.forEach((f) => f.apply?.())
    expect(statSync(configPath).mode & 0o777).toBe(0o600)
    expect(inspectEntry(agent, URL_).status).toBe('ok')
  })

  it('writes no token that the server did not accept', async () => {
    codex()
    const fixes = await planFixes({
      home, env: {}, configPath: join(home, 'none'), connection: { baseUrl: 'https://haszno.com', apiKey: TOKEN },
      authOk: false, version: '0.16.0', latestVersion: async () => undefined,
    })
    expect(fixes).toHaveLength(1)
    expect(fixes[0]!.apply).toBeUndefined()
  })
})

describe('haszno completion', () => {
  const program = () => {
    const root = new Command('haszno').option('--json').option('--api-url <url>')
    const rules = root.command('rules').description("Sza'bályok")
    rules.command('automation').command('pause').option('--yes')
    rules.command('secret', { hidden: true })
    return root
  }
  const complete = (...words: string[]) => execFileSync('bash', ['-c',
    `${completionScript('bash', program())}\nCOMP_WORDS=("$@"); COMP_CWORD=$((\${#COMP_WORDS[@]}-1)); _haszno; echo "\${COMPREPLY[*]}"`,
    'bash', 'haszno', ...words], { encoding: 'utf8' }).trim().split(' ')

  it('completes nested commands and options in bash, skipping option values', () => {
    expect(complete('r')).toEqual(['rules'])
    expect(complete('--api-url', 'rules', 'ru')).toEqual(['rules'])
    expect(complete('rules', '')).toContain('automation')
    expect(complete('rules', '')).not.toContain('secret')
    expect(complete('--json', 'rules', 'automation', 'pause', '--y')).toEqual(['--yes'])
  })

  it('generates zsh and fish scripts from the same tree', () => {
    expect(completionScript('zsh', program())).toContain('"rules automation") choices="pause')
    expect(completionScript('zsh', program())).not.toContain('local path')
    expect(completionScript('fish', program())).toContain("-a 'rules' -d 'Sza\\'bályok'")
  })
})

describe('haszno docs cache and open', () => {
  const index = JSON.stringify({ languages: { hu: [{ slug: 'errors', title: 'Hibák', description: '', html: 'https://docs.haszno.com/hu/errors.html', sections: [] }] } })
  const docs = (fetchImpl: typeof fetch, args: string[], open = vi.fn(async () => true)) =>
    run((p) => registerDocsCommands(p, { fetch: fetchImpl, cacheDir: join(home, 'cache'), open }), ['docs', ...args])
  const later = () => {
    const now = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(now + 2 * 3_600_000)
  }

  it('uses the fresh copy, revalidates it after an hour and serves it offline', async () => {
    const fetchFn = vi.fn<typeof fetch>(async () => new Response(index, { headers: { etag: '"v1"' } }))
    await docs(fetchFn, ['list'])
    await docs(fetchFn, ['list'])
    expect(fetchFn).toHaveBeenCalledTimes(1)
    later()
    fetchFn.mockImplementation(async () => new Response(null, { status: 304 }))
    await docs(fetchFn, ['list'])
    expect(fetchFn.mock.lastCall![1]!.headers).toEqual({ 'If-None-Match': '"v1"' })
    fetchFn.mockImplementation(async () => { throw new TypeError('offline') })
    const { stdout, stderr, exit } = await docs(fetchFn, ['list', '--refresh'])
    expect(stderr).toContain('helyi másolatot')
    expect(stdout).toContain('errors — Hibák')
    expect(exit).toBeUndefined()
  })

  it('ignores a corrupt cache entry', async () => {
    mkdirSync(join(home, 'cache'))
    writeFileSync(join(home, 'cache', 'docs-index.json.json'), '{"fetchedAt":')
    const fetchFn = vi.fn<typeof fetch>(async () => new Response(index))
    const { stdout } = await docs(fetchFn, ['list'])
    expect(stdout).toContain('errors — Hibák')
    expect(fetchFn).toHaveBeenCalledTimes(1)
  })

  it('opens a page, or prints the URL with --print', async () => {
    const open = vi.fn(async () => true)
    await docs(async () => new Response(index), ['open', 'errors'], open)
    expect(open).toHaveBeenCalledWith('https://docs.haszno.com/hu/errors.html')
    const { stdout } = await docs(async () => new Response(index), ['open', '--print'], open)
    expect(stdout).toContain('https://docs.haszno.com/\n')
    expect(open).toHaveBeenCalledTimes(1)
  })

  it('accepts only Haszno https addresses and needs a display on Linux', () => {
    for (const bad of ['http://haszno.com/', 'https://haszno.com.evil.test/', 'https://a@haszno.com/', 'file:///etc/passwd']) {
      expect(hasznoPageUrl(bad)).toBeUndefined()
    }
    expect(openerCommand('u', 'linux', {})).toBeUndefined()
    expect(openerCommand('u', 'linux', { DISPLAY: ':0' })).toEqual(['xdg-open', ['u']])
  })
})

describe('haszno orders watch', () => {
  const order = (id: number): Order => ({
    id, externalId: `E${id}`, customerName: 'A', address: '', status: 'received', supplierOrderId: null,
    trackingNumber: null, totalGross: 100, events: [], createdAt: '2026-01-01T00:00:00Z', items: [],
  })

  it('prints each new order once, honours Retry-After and stops on Ctrl-C', async () => {
    const limited = new HasznoApiError(429, 'HTTP 429')
    limited.retryAfterMs = 90_000
    const list = vi.fn<() => Promise<Order[]>>()
      .mockResolvedValueOnce([order(1)])
      .mockRejectedValueOnce(limited)
      .mockResolvedValueOnce([order(2), order(1)])
      .mockResolvedValueOnce([order(3), order(2)])
    const delays: number[] = []
    const sleep = async (ms: number) => {
      delays.push(ms)
      if (delays.length === 4) process.emit('SIGINT', 'SIGINT')
    }
    const { stdout, exit } = await run((p) => registerOrdersCommands(p, { orders: { list } } as unknown as HasznoClient, { sleep }),
      ['orders', 'watch', '--interval', '15', '--json'])
    expect(stdout.trim().split('\n').map((line) => JSON.parse(line).id)).toEqual([2, 3])
    expect(delays).toEqual([15_000, 90_000, 15_000, 15_000])
    expect(exit).toBeUndefined()
  })

  it('warns when none of the returned orders is known', async () => {
    const list = vi.fn<() => Promise<Order[]>>().mockResolvedValueOnce([order(1)]).mockResolvedValueOnce([order(30), order(29)])
    let naps = 0
    const sleep = async () => { if (++naps === 2) process.emit('SIGINT', 'SIGINT') }
    const { stderr } = await run((p) => registerOrdersCommands(p, { orders: { list } } as unknown as HasznoClient, { sleep }), ['orders', 'watch'])
    expect(stderr).toContain('kimaradhattak')
  })

  it.each([['14'], ['abc']])('rejects --interval %s', async (value) => {
    const { exit } = await run((p) => registerOrdersCommands(p, {} as HasznoClient), ['orders', 'watch', '--interval', value])
    expect(exit).toBe(2)
  })

  it('stops on an error that will not go away', async () => {
    const list = vi.fn(async () => { throw new HasznoApiError(401, 'HTTP 401') })
    const { exit } = await run((p) => registerOrdersCommands(p, { orders: { list } } as unknown as HasznoClient), ['orders', 'watch'])
    expect(exit).toBe(1)
    expect(list).toHaveBeenCalledTimes(1)
  })
})

describe('haszno rules create with own conditions', () => {
  const create = vi.fn(async (body: object) => ({ id: 7, ...body }))
  const rules = (args: string[]) => run((p) => registerRulesCommands(p, { rules: { create } } as unknown as HasznoClient),
    ['rules', 'create', '--name', 'N', ...args])
  beforeEach(() => create.mockClear())

  it('previews without --yes and sends the validated rule with it', async () => {
    const args = ['--trigger', 'manual', '--condition', 'marginPct lt 8', '--condition', 'stock changed',
      '--action', 'propose_price', '--strategy', 'floor', '--max-change-pct', '10']
    const preview = await rules(args)
    expect(preview.stdout).toContain('marginPct lt 8 ÉS stock changed')
    expect(create).not.toHaveBeenCalled()
    await rules([...args, '--yes'])
    expect(create).toHaveBeenCalledWith({
      name: 'N', enabled: true, trigger: 'manual',
      conditions: [{ field: 'marginPct', op: 'lt', value: 8 }, { field: 'stock', op: 'changed' }],
      actions: [{ type: 'propose_price', params: { strategy: 'floor', maxChangePct: 10 } }],
    })
  })

  it.each([
    [['--trigger', 'watch', '--action', 'list']],
    [['--trigger', 'manual', '--action', 'delete']],
    [['--trigger', 'manual', '--action', 'notify']],
    [['--trigger', 'manual', '--action', 'list', '--strategy', 'floor']],
    [['--trigger', 'manual', '--action', 'list', '--condition', 'margin lt 8']],
    [['--trigger', 'manual', '--action', 'list', '--condition', 'stock < 8']],
    [['--trigger', 'manual', '--action', 'list', '--condition', 'stock lt many']],
    [['--template', 'x', '--trigger', 'manual']],
    [[]],
  ])('exits 2 for %j', async (args) => {
    const { exit } = await rules([...args, '--yes'])
    expect(exit).toBe(2)
    expect(create).not.toHaveBeenCalled()
  })
})
