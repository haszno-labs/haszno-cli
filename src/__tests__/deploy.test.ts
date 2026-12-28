/** `haszno deploy` against a stand-in MCP server with a Coolify and a Vercel. */
import { Command } from 'commander'
import { describe, expect, it, vi } from 'vitest'
import { registerDeployCommands } from '../commands/deploy.js'

const app = { connectionId: 1, uuid: 'app1', name: 'bolt', state: 'running', status: 'running:healthy', domains: ['https://bolt.hu'], repository: null, branch: 'main' }
const raw = { commit: 'abcdef1234567', commitMessage: 'Javítás\u001b[2J', startedAt: '2026-12-28T10:00:00Z', finishedAt: null, durationSeconds: 61, url: 'https://x.example/d' }
const cDeploy = { ...raw, connectionId: 1, uuid: 'dep1', applicationUuid: 'app1', application: 'bolt', state: 'failed', kind: 'deploy' }
const vDeploy = { ...raw, connectionId: 5, id: 'dpl_1', projectId: 'prj_1', project: 'web', state: 'passed', production: true, staged: false, error: null }
const project = { connectionId: 5, id: 'prj_1', name: 'web', domains: ['web.hu'], branch: 'main', last: vDeploy, lastUnread: null }
const none = { connected: false, next: 'No … connected' }

const BOTH: Record<string, unknown> = {
  haszno_coolify_overview: { connections: [{ id: 1 }], applications: [app], problems: [] },
  haszno_coolify_deployments: { deployments: [{ ...cDeploy, uuid: 'pr9', kind: 'preview', state: 'passed' }, cDeploy], partial: false, problems: [] },
  haszno_vercel_overview: { connections: [{ id: 5 }], projects: [project], total: 1, partial: false, problems: [] },
}

/** `answers`: by tool name, a value or a function of the arguments; an Error is a tool error, a TypeError a lost connection. */
async function run(args: string[], answers: Record<string, unknown> = {}) {
  const calls: { tool: string; args: Record<string, unknown> }[] = []
  const all = { ...BOTH, ...answers }
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
    const { name, arguments: given } = JSON.parse(String(init!.body)).params
    calls.push({ tool: name, args: given })
    const found = name in all ? all[name] : new Error(`MCP error -32602: Tool ${name} not found`)
    const value: unknown = typeof found === 'function' ? found(given) : found
    if (value instanceof TypeError) throw value
    return Response.json({ result: value instanceof Error ? { isError: true, content: [{ type: 'text', text: value.message }] } : { content: [{ type: 'text', text: JSON.stringify(value) }] } })
  })
  let out = ''
  let err = ''
  let exit: number | undefined
  let clock = 0
  const spies = [
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => { out += String(chunk); return true }),
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => { err += String(chunk); return true }),
    vi.spyOn(process, 'exit').mockImplementation((code) => { exit ??= Number(code); throw new Error('exit') }),
  ]
  try {
    const program = new Command('haszno').option('--json').exitOverride()
    registerDeployCommands(program, { baseUrl: 'https://haszno.example', apiKey: 'haszno_test_fixture', fetch, retryDelayMs: 0, readConfig: () => ({}) },
      { sleep: async (ms) => { clock += ms }, now: () => clock })
    await program.parseAsync(args, { from: 'user' }).catch((error: Error) => { if (exit === undefined) throw error })
  } finally {
    for (const spy of spies) spy.mockRestore()
  }
  return { out, err, exit, calls, of: (tool: string) => calls.filter((c) => c.tool === tool).map((c) => c.args) }
}

describe('haszno deploy status', () => {
  it.each([[['deploy']], [['deploy', 'status']]])('%j shows both services with the last real deployment', async (args) => {
    const { out, exit } = await run(args)
    expect(exit).toBeUndefined()
    expect(out).toMatch(/Coolify \| bolt\s+\| fut\s+\| hibás\s+\| .* \| dep1\s+\| https:\/\/bolt\.hu/)
    expect(out).toMatch(/Vercel\s+\| web\s+\| –\s+\| kész/)
    expect(out).toContain('haszno deploy log dep1')
  })

  it('gives one shape in JSON', async () => {
    const answer = JSON.parse((await run(['deploy', 'status', 'WEB', '--json'])).out)
    expect(answer).toMatchObject({ connected: { coolify: true, vercel: true }, partial: false, problems: [], applications: [{ on: 'vercel', id: 'prj_1', lastKnown: true, last: { id: 'dpl_1', state: 'passed' } }] })
    expect(answer.applications).toHaveLength(1)
  })

  it('names the page when nothing is connected', async () => {
    const answers = { haszno_coolify_overview: none, haszno_vercel_overview: none }
    const { out, exit } = await run(['deploy'], answers)
    expect(out).toContain('https://haszno.com/app/bekotesek')
    expect(exit).toBeUndefined()
    expect(JSON.parse((await run(['deploy', '--json'], answers)).out)).toMatchObject({ connected: { coolify: false, vercel: false }, connectUrl: 'https://haszno.com/app/bekotesek' })
  })

  it('shows one service when the other cannot be read, and says so', async () => {
    const { out, exit } = await run(['deploy'], { haszno_vercel_overview: new Error('Hiba (409): A Vercel nem fogadta el a tokent.') })
    expect(out).toContain('bolt')
    expect(out).toContain('Vercel: A Vercel nem fogadta el a tokent.')
    expect(exit).toBeUndefined()
  })

  it('does not call an unread deployment „never deployed”', async () => {
    expect((await run(['deploy'], { haszno_coolify_deployments: new Error('Hiba (409): Régi Coolify.') })).out).toMatch(/bolt\s+\| fut\s+\| nem ismert/)
  })

  it('refuses a mistyped subcommand with its argument', async () => {
    expect(await run(['deploy', 'redploy', 'bolt'])).toMatchObject({ exit: 2, calls: [] })
  })
})

describe('haszno deploy log', () => {
  it('asks only Vercel for its ids, and shows a log that cannot steer the terminal', async () => {
    const { out, calls, of } = await run(['deploy', 'log', 'dpl_1', '--lines', '20'], { haszno_vercel_deployment: { ...vDeploy, state: 'failed', error: 'Build failed', log: { text: 'a\n  b\u001b[2J\u0007', cut: true, lines: 2, hidden: 0 }, logNote: null } })
    expect(calls.some((c) => c.tool.includes('coolify'))).toBe(false)
    expect(of('haszno_vercel_deployment')).toEqual([{ connectionId: 5, deploymentId: 'dpl_1', lines: 20 }])
    expect(out).toContain('hiba: Build failed')
    expect(out).toContain('\na\n  b\n')
    expect(out).not.toMatch(/[\u001b\u0007]/)
  })

  it('looks on every connected server until one has it', async () => {
    const { out, of } = await run(['deploy', 'log', 'dep1', '--json'], {
      haszno_coolify_overview: { connections: [{ id: 1 }, { id: 2 }], applications: [] },
      haszno_coolify_deployment: ({ connectionId }: { connectionId: number }) => (connectionId === 2 ? { ...cDeploy, connectionId: 2, log: null, logNote: 'x' } : new Error('Hiba (404): Ez a tétel nem található a Coolify-ban.')),
    })
    expect(JSON.parse(out)).toMatchObject({ on: 'coolify', connectionId: 2, uuid: 'dep1' })
    expect(of('haszno_coolify_deployment').map((a) => a['connectionId'])).toEqual([1, 2])
  })

  it('ends with an error for an unknown one and when nothing is connected', async () => {
    const missing = await run(['deploy', 'log', 'dpl_9', '--json'], { haszno_vercel_deployment: new Error('Hiba (404): Ez a tétel nem található a Vercelben.') })
    expect(missing.exit).toBe(1)
    expect(JSON.parse(missing.err).status).toBe(404)
    const off = await run(['deploy', 'log', 'dpl_9', '--json'], { haszno_vercel_overview: none })
    expect(JSON.parse(off.err)).toMatchObject({ code: 'not_connected', error: expect.stringContaining('/app/bekotesek') })
  })
})

describe('haszno deploy redeploy', () => {
  const REDEPLOY = 'haszno_coolify_redeploy'
  const target = { connectionId: 1, applicationUuid: 'app1', application: 'bolt' }
  const started = { status: 'started', application: 'bolt', connectionId: 1, deploymentUuid: 'dep2' }
  const go = ['deploy', 'redeploy', 'bolt', '--yes']

  it('only previews without --yes', async () => {
    const { out, of } = await run(['deploy', 'redeploy', 'Bolt'], { [REDEPLOY]: { dryRun: true } })
    expect(of(REDEPLOY)).toEqual([target])
    expect(out).toContain('ELŐNÉZET')
    expect(out).toContain('haszno deploy redeploy Bolt --yes')
  })

  it('names the version that Vercel builds again', async () => {
    const { of, out } = await run(['deploy', 'redeploy', 'prj_1', '--json'], { haszno_vercel_redeploy: { dryRun: true } })
    expect(of('haszno_vercel_redeploy')).toEqual([{ connectionId: 5, projectId: 'prj_1', project: 'web', deploymentId: 'dpl_1' }])
    expect(JSON.parse(out)).toEqual({ on: 'vercel', dryRun: true })
  })

  it('reads the last deployment by itself when the overview left it out', async () => {
    const { of } = await run(['deploy', 'redeploy', 'web'], { haszno_vercel_overview: { connections: [{ id: 5 }], projects: [{ ...project, last: null, lastUnread: 'not_asked' }], total: 1 }, haszno_vercel_deployments: { deployments: [vDeploy] }, haszno_vercel_redeploy: { dryRun: true } })
    expect(of('haszno_vercel_deployments')).toEqual([{ connectionId: 5, projectId: 'prj_1', productionOnly: true, limit: 1 }])
    expect(of('haszno_vercel_redeploy')[0]).toMatchObject({ deploymentId: 'dpl_1' })
  })

  it('starts nothing when the name is on both, until --on says which', async () => {
    const same = { haszno_vercel_overview: { connections: [{ id: 5 }], projects: [{ ...project, name: 'bolt' }], total: 1 }, [REDEPLOY]: started }
    const both = await run([...go, '--json'], same)
    expect(JSON.parse(both.err)).toMatchObject({ code: 'ambiguous', error: expect.stringContaining('--on coolify') })
    expect(both.of(REDEPLOY)).toEqual([])
    expect((await run([...go, '--on', 'coolify'], same)).of(REDEPLOY)).toEqual([{ ...target, confirm: true }])
  })

  it('starts nothing when the other service cannot be read or no name fits', async () => {
    const unread = await run([...go, '--json'], { haszno_vercel_overview: new Error('Hiba (503): A Vercel most nem érhető el.'), [REDEPLOY]: started })
    expect(JSON.parse(unread.err)).toMatchObject({ code: 'ambiguous' })
    expect(unread.of(REDEPLOY)).toEqual([])
    const typo = await run(['deploy', 'redeploy', 'bol', '--yes', '--json'], { [REDEPLOY]: started })
    expect(JSON.parse(typo.err)).toMatchObject({ code: 'not_found', error: expect.stringContaining('Hasonló: bolt') })
    expect(typo.of(REDEPLOY)).toEqual([])
  })

  describe('one connection of several cannot be read', () => {
    const problem = (part: string) => ({ connectionId: 2, connection: 'Régi szerver', part, fault: 'timeout', message: 'Nem válaszolt.' })
    const coolify = (part: string) => ({ haszno_coolify_overview: { connections: [{ id: 1 }, { id: 2 }], applications: [app], problems: [problem(part)] }, [REDEPLOY]: started })
    const vercel = (part: string) => ({ haszno_vercel_overview: { connections: [{ id: 5 }, { id: 2 }], projects: [project], total: 1, problems: [problem(part)] }, haszno_vercel_redeploy: { status: 'started', deploymentId: 'dpl_2' } })

    it.each([['all', [...go]], ['applications', [...go]], ['all', ['deploy', 'redeploy', 'bolt']], ['all', [...go, '--on', 'coolify']]])('starts nothing by name (part: %s, %j)', async (part, args) => {
      const { err, exit, of } = await run([...args, '--json'], coolify(part))
      expect(JSON.parse(err)).toMatchObject({ code: 'ambiguous', error: expect.stringMatching(/Coolify: „Régi szerver” kapcsolat.*bolt \(app1\)/) })
      expect([exit, of(REDEPLOY)]).toEqual([1, []])
    })

    it('starts nothing by name on Vercel either, nor when another team has more projects than it could read', async () => {
      const unread = await run(['deploy', 'redeploy', 'web', '--yes'], vercel('all'))
      expect(unread.err).toContain('Vercel: „Régi szerver” kapcsolat')
      const more = await run(['deploy', 'redeploy', 'web', '--yes'], { haszno_vercel_overview: { connections: [{ id: 5 }, { id: 2 }], projects: [project], total: 1, partial: true } })
      expect(more.err).toContain('nem minden projekt')
      expect([...unread.of('haszno_vercel_redeploy'), ...more.of('haszno_vercel_redeploy')]).toEqual([])
    })

    it('does not advise an id that it could not find: beyond the first hundred projects the server knows names only', async () => {
      const overview = ({ name }: { name?: string }) => ({ connections: [{ id: 5 }, { id: 2 }], projects: [name ? { ...project, id: 'prj_110', name } : project], total: 1, partial: true })
      const { err, of } = await run(['deploy', 'redeploy', 'far', '--yes'], { haszno_vercel_overview: overview })
      expect(err).toContain('a Vercel oldalán indítsd el')
      expect(err).not.toContain('Add meg az azonosítóját')
      expect(of('haszno_vercel_redeploy')).toEqual([])
      // One of two is beyond them: only the other one can be started by id.
      const two = ({ name }: { name?: string }) => ({ connections: [{ id: 5 }, { id: 2 }], projects: name ? [project, { ...project, id: 'prj_110', connectionId: 2 }] : [project], total: name ? 2 : 110, partial: false })
      expect((await run(['deploy', 'redeploy', 'web', '--yes'], { haszno_vercel_overview: two })).err).toMatch(/\(prj_1\), .*\(prj_110\) \(ez csak a Vercel oldalán indítható\)/)
    })

    it('starts by id, and by name when only something else was not read', async () => {
      expect((await run(['deploy', 'redeploy', 'app1', '--yes'], coolify('all'))).of(REDEPLOY)).toHaveLength(1)
      expect((await run(go, coolify('databases'))).of(REDEPLOY)).toHaveLength(1)
      expect((await run(['deploy', 'redeploy', 'web', '--yes'], vercel('deployments'))).of('haszno_vercel_redeploy')).toHaveLength(1)
      // One team: a project name is there only once.
      const one = { haszno_vercel_overview: { connections: [{ id: 5 }], projects: [project], total: 1, partial: true }, haszno_vercel_redeploy: { status: 'started', deploymentId: 'dpl_2' } }
      expect((await run(['deploy', 'redeploy', 'web', '--yes'], one)).of('haszno_vercel_redeploy')).toHaveLength(1)
    })
  })

  it('does not take a deployment that was already running for the one asked for', async () => {
    const answers = (state: string) => ({ [REDEPLOY]: { ...started, status: 'already_running' }, haszno_coolify_deployment: { ...cDeploy, state, log: null, logNote: null } })
    const passed = await run([...go, '--wait', '--json'], answers('passed'))
    expect(passed.exit).toBe(3)
    expect(JSON.parse(passed.out)).toMatchObject({ status: 'already_running', state: 'passed', commit: 'abcdef1234567' })
    expect(JSON.parse(passed.err)).toMatchObject({ code: 'not_started', error: expect.stringContaining('nem indult el') })
    expect((await run([...go, '--wait'], answers('passed'))).out).not.toContain('Kész')
    expect(await run([...go, '--wait'], answers('failed'))).toMatchObject({ exit: 1, err: expect.stringContaining('A már futó telepítés nem sikerült') })
  })

  it('works on a server that does not know the Vercel tools', async () => {
    const { of } = await run(go, { haszno_vercel_overview: new Error('MCP error -32602: Tool haszno_vercel_overview not found'), [REDEPLOY]: started })
    expect(of(REDEPLOY)).toHaveLength(1)
  })

  it.each([['a lost connection', new TypeError('fetch failed')], ['an unclear start', new Error('Hiba (502): Nem jött egyértelmű válasz a Coolify-tól.')]])('does not repeat the start after %s', async (_what, reply) => {
    const { of, err, exit } = await run([...go, '--wait'], { [REDEPLOY]: reply })
    expect(of(REDEPLOY)).toHaveLength(1)
    expect(err).toContain('bizonytalan')
    expect(err).toContain('haszno deploy status')
    expect(exit).toBe(1)
  })

  it('waits until it has passed, over a lost connection', async () => {
    const states: unknown[] = ['queued', new Error('Hiba (503): x'), 'running', 'passed']
    const { out, of, exit } = await run([...go, '--wait', '--json'], { [REDEPLOY]: started, haszno_coolify_deployment: () => { const s = states.shift(); return s instanceof Error ? s : { ...cDeploy, uuid: 'dep2', state: s, log: null, logNote: null } } })
    expect(exit).toBeUndefined()
    expect(of('haszno_coolify_deployment')).toHaveLength(4)
    expect(JSON.parse(out)).toMatchObject({ on: 'coolify', status: 'started', deployment: 'dep2', state: 'passed' })
  })

  it('ends with 1 and the log when it failed', async () => {
    const { out, err, exit } = await run([...go, '--wait'], { [REDEPLOY]: started, haszno_coolify_deployment: { ...cDeploy, log: { text: 'npm ERR!', cut: false }, logNote: null } })
    expect(exit).toBe(1)
    expect(out).toContain('npm ERR!')
    expect(err).toContain('nem sikerült: hibás')
  })

  it('stops waiting at the time limit, and does not start it again', async () => {
    const { err, of, exit } = await run([...go, '--wait', '--timeout', '1', '--json'], { [REDEPLOY]: { ...started, status: 'already_running' }, haszno_coolify_deployment: { ...cDeploy, state: 'running' } })
    expect(JSON.parse(err)).toMatchObject({ code: 'wait_timeout', hint: expect.stringContaining('haszno deploy log dep2 --on coolify') })
    expect(of('haszno_coolify_deployment')).toHaveLength(6)
    expect(of(REDEPLOY)).toHaveLength(1)
    expect(exit).toBe(1)
  })

  it('refuses --wait without --yes', async () => {
    expect(await run(['deploy', 'redeploy', 'bolt', '--wait'])).toMatchObject({ exit: 2, calls: [] })
  })
})
