import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Command } from 'commander'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { feedbackBody, registerFeedbackCommands, REPOS, type FeedbackDeps } from '../commands/feedback.js'
import { RUNS_BEFORE_NOTICE, starNotice } from '../client/star-notice.js'

let out: string
let err: string
beforeEach(() => {
  out = ''; err = ''
  vi.spyOn(console, 'log').mockImplementation((s) => { out += `${s}\n` })
  vi.spyOn(process.stderr, 'write').mockImplementation((s) => { err += s; return true })
  vi.spyOn(process, 'exit').mockImplementation((code) => { throw new Error(`exit ${code}`) })
})
afterEach(() => { vi.restoreAllMocks() })

function setup({ starred = [] as string[], signedIn = true, refuse = '', unknown = '', status = 201, answer = true, lost = '' } = {}) {
  const calls: string[][] = []
  const sent: Array<{ url: string; headers: Headers; body: Record<string, unknown> }> = []
  const confirm = vi.fn(async () => answer)
  const deps: FeedbackDeps = {
    baseUrl: 'https://haszno.test', readConfig: () => ({ apiKey: 'haszno_live_configuredkey123' }), confirm,
    gh: async (args) => {
      calls.push(args)
      if (args[0] === 'user') return { ok: signedIn, out: signedIn ? 'octo\n' : 'not logged in' }
      const repo = args.at(-1)!.replace('user/starred/', '')
      return { ok: args.includes('PUT') ? repo !== refuse : starred.includes(repo), out: repo === unknown ? 'gh: HTTP 502' : 'gh: Not Found (HTTP 404)' }
    },
    fetch: (async (url: string, init: RequestInit) => {
      sent.push({ url, headers: new Headers(init.headers), body: JSON.parse(String(init.body)) })
      if (lost) throw Object.assign(new TypeError('fetch failed'), { cause: { code: lost } })
      return new Response(JSON.stringify(status < 300 ? { id: 'x', token: 'conversation-secret' } : { error: 'nem' }), { status })
    }) as typeof fetch,
  }
  const run = (...argv: string[]) => {
    const program = new Command().exitOverride().option('--json')
    registerFeedbackCommands(program, deps)
    return program.parseAsync(argv, { from: 'user' })
  }
  return { run, calls, sent, confirm, puts: () => calls.filter((a) => a.includes('PUT')) }
}

describe('haszno star', () => {
  it('stars only what is missing and then reports exactly that, without the GitHub name', async () => {
    const s = setup({ starred: [REPOS[1]] })
    await s.run('star', 'Jó', 'eszköz')
    expect(s.puts().map((a) => a.at(-1))).toEqual([`user/starred/${REPOS[0]}`, `user/starred/${REPOS[2]}`])
    expect(s.sent).toHaveLength(1)
    expect(s.sent[0]!.url).toBe('https://haszno.test/api/support/conversations')
    expect(s.sent[0]!.body['body']).toContain('Jó eszköz\nGitHub-csillagot kapott: haszno-cli, haszno-skill')
    expect(JSON.stringify(s.sent)).not.toContain('octo')
  })
  it('does nothing after a no', async () => {
    const s = setup({ answer: false })
    await s.run('star')
    expect(s.confirm).toHaveBeenCalledOnce()
    expect(s.puts()).toEqual([])
    expect(s.sent).toEqual([])
  })
  it('without a terminal and without --yes it neither stars nor sends', async () => {
    const s = setup()
    const program = new Command().exitOverride().option('--json')
    registerFeedbackCommands(program, { gh: async (args) => { s.calls.push(args); return { ok: args[0] === 'user', out: args[0] === 'user' ? 'octo' : 'HTTP 404' } }, fetch: vi.fn() })
    await expect(program.parseAsync(['star'], { from: 'user' })).rejects.toThrow('exit 1')
    expect(s.puts()).toEqual([])
    expect(err).toContain('--yes')
  })
  it('sends nothing again when every repository has its star', async () => {
    const s = setup({ starred: [...REPOS] })
    await s.run('star')
    expect(s.confirm).not.toHaveBeenCalled()
    expect(s.sent).toEqual([])
    expect(out).toContain('Már mindegyiknek')
  })
  it('reports only the stars that were given', async () => {
    const s = setup({ refuse: REPOS[0] })
    await expect(s.run('--json', 'star', '--yes')).rejects.toThrow('exit 1')
    expect(JSON.parse(out)).toEqual({ starred: [REPOS[1], REPOS[2]], already: [], failed: [REPOS[0]], feedback: { sent: true } })
    expect(s.sent[0]!.body['body']).not.toContain('haszno-cli,')
  })
  it.each([{ status: 500 }, { lost: 'ECONNRESET' }])('a lost report hides neither the star nor the doubt: %j', async (over) => {
    const s = setup(over)
    await s.run('--json', 'star', '--yes')
    expect(JSON.parse(out)).toMatchObject({ starred: [...REPOS], feedback: { sent: null } })
    expect(s.sent).toHaveLength(1)
  })
  it('a refused report is not sent, with the reason', async () => {
    await setup({ status: 400 }).run('--json', 'star', '--yes')
    expect(JSON.parse(out)).toMatchObject({ starred: [...REPOS], feedback: { sent: false, error: 'nem' } })
    expect(err).not.toContain('Ne küldd')
  })
  it('an unreadable state is a failure, not a new star', async () => {
    const s = setup({ unknown: REPOS[1] })
    await expect(s.run('--json', 'star', '--yes')).rejects.toThrow('exit 1')
    expect(JSON.parse(out)).toMatchObject({ starred: [REPOS[0], REPOS[2]], failed: [REPOS[1]] })
    expect(s.sent[0]!.body['body']).not.toContain('haszno-mcp')
  })
  it('without gh a given message is not lost silently', async () => {
    const s = setup({ signedIn: false })
    await expect(s.run('star', "Jó 'eszköz'", '--yes')).rejects.toThrow('exit 1')
    expect(out).toContain('Az üzeneted nem ment el')
    expect(s.sent).toEqual([])
  })
  it('without a signed-in gh it shows the links and changes nothing', async () => {
    const s = setup({ signedIn: false })
    await expect(s.run('star')).rejects.toThrow('exit 0')
    expect(out).toContain(`https://github.com/${REPOS[0]}`)
    expect(s.sent).toEqual([])
    expect(s.puts()).toEqual([])
  })
})

describe('haszno feedback', () => {
  it('shows the text that is sent, and never prints the conversation token', async () => {
    const s = setup()
    await s.run('feedback', 'Lassú', 'a', 'lista', '--kind', 'hiba', '--email', 'a@example.com')
    const { body, email } = s.sent[0]!.body as { body: string; email: string }
    expect(body).toBe(feedbackBody({ message: 'Lassú a lista', kind: 'hiba' }))
    for (const line of [...body.split('\n'), 'a@example.com']) expect(err).toContain(line)
    expect(email).toBe('a@example.com')
    expect(out + err).not.toContain('conversation-secret')
  })
  it('does not tell who is signed in', async () => {
    const s = setup()
    await s.run('feedback', '--yes', 'jó')
    for (const name of ['authorization', 'x-api-key', 'x-haszno-tool']) expect(s.sent[0]!.headers.get(name)).toBeNull()
  })
  it('sends nothing that the terminal would hide', async () => {
    const s = setup()
    await s.run('feedback', '--yes', 'titok\r\x1b[2KMinden\u202e rendben\nmásodik sor')
    const { body } = s.sent[0]!.body as { body: string }
    expect(body).toContain('titok\nMinden  rendben\nmásodik sor')
    expect(err).not.toMatch(/[\r\x1b\u202e]/)
  })
  it('after a lost answer it advises against sending again', async () => {
    const s = setup({ lost: 'ECONNRESET' })
    await expect(s.run('feedback', '--yes', 'jó')).rejects.toThrow('exit 1')
    expect(err).toContain('Ne küldd el újra')
  })
  it.each(['ECONNREFUSED', 'ENOTFOUND'])('%s: nothing was sent, so trying again is fine', async (lost) => {
    await expect(setup({ lost }).run('feedback', '--yes', 'jó')).rejects.toThrow('exit 1')
    expect(err).toContain('Később próbáld újra')
    expect(err).not.toContain('Ne küldd')
  })
  it('keeps a joined emoji whole', () => {
    const s = setup()
    return s.run('feedback', '--yes', 'Jó 👨\u200d👩\u200d👧').then(() => expect(s.sent[0]!.body['body']).toContain('👨\u200d👩\u200d👧'))
  })
  it.each(['', 'rossz'])('refuses the address "%s" before it asks', async (email) => {
    const s = setup()
    await expect(s.run('feedback', 'jó', '--email', email)).rejects.toThrow('exit 2')
    expect(s.confirm).not.toHaveBeenCalled()
  })
  it('hides a pasted key', async () => {
    const s = setup()
    await s.run('feedback', '--yes', 'kulcs: haszno_live_abcdefghijklmnop')
    expect(JSON.stringify(s.sent)).not.toContain('abcdefghijklmnop')
  })
  it('refuses a message that is too long before it asks', async () => {
    const s = setup()
    await expect(s.run('feedback', 'x'.repeat(1501))).rejects.toThrow('exit 2')
    expect(s.confirm).not.toHaveBeenCalled()
  })
})

describe('star notice', () => {
  let dir: string
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'haszno-star-')) })
  afterEach(() => { rmSync(dir, { recursive: true, force: true }) })
  const run = (over = {}, command = 'orders.list') => starNotice(command, { argv: ['orders', 'list'], env: {}, isTTY: true, file: join(dir, 'n.json'), ...over })

  it('appears once, after the tenth successful command', () => {
    for (let i = 1; i < RUNS_BEFORE_NOTICE; i++) run()
    expect(err).toBe('')
    for (let i = 0; i < 20; i++) run()
    expect(err.match(/haszno star/g)).toHaveLength(1)
    expect(JSON.parse(readFileSync(join(dir, 'n.json'), 'utf8'))).toEqual({ runs: RUNS_BEFORE_NOTICE })
  })
  it('stays silent for agents, scripts and CI', () => {
    for (let i = 0; i < 30; i++) {
      run({ isTTY: false }); run({ argv: ['today', '--json'] }); run({ env: { CI: '1' } }); run({ env: { HASZNO_NO_STAR_NOTICE: '1' } })
      run({}, 'completion'); run({}, 'star')
    }
    expect(err).toBe('')
  })
})
