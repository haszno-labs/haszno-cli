import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Command } from 'commander'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CliExit } from '../client/cli-error.js'
import { createClient, LegacyKeyNotSupportedError } from '../client/index.js'
import { registerRepoCommands } from '../commands/repo.js'

const apiKey = 'haszno_repo_test_token'
const baseUrl = 'https://example.test'
const repoPath = '/api/agent/repos'
const date = '2026-12-01T10:00:00Z'
const change = {
  id: 8, repoId: 7, branch: 'haszno/update-abcd', baseBranch: 'main', prNumber: 23,
  prUrl: 'https://github.com/shop/code/pull/23', title: 'Frissítés', status: 'open',
  createdAt: date, updatedAt: date,
}

function setup(response: unknown, status = 200) {
  const fetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
    new Response(JSON.stringify(response), { status }))
  const client = createClient({ apiKey, baseUrl, fetch, readConfig: () => ({}) })
  const program = new Command().option('--json').exitOverride()
  registerRepoCommands(program, client)
  const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
  const run = (args: string[]) => program.parseAsync(['repo', ...args], { from: 'user' })
  return { client, fetch, program, run, stdout }
}

function captureFailure() {
  const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
  vi.spyOn(process, 'exit').mockImplementation(code => { throw new CliExit(Number(code)) })
  return stderr
}

function gitFixture(root: string) {
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' }).trim()
  git('init', '-q')
  return {
    git,
    setHead() {
      git('add', '.')
      const tree = git('write-tree')
      const ident = 'Fixture <fixture@example.test> 1600000000 +0000'
      const fixture = '.git/fixture-commit'
      writeFileSync(join(root, fixture), `tree ${tree}\nauthor ${ident}\ncommitter ${ident}\n\nFixture\n`)
      git('update-ref', 'HEAD', git('hash-object', '-t', 'commit', '-w', fixture))
    },
  }
}

afterEach(() => vi.restoreAllMocks())

describe('repo HTTP contract through the CLI', () => {
  const examples = [
    { args: ['list'], path: '', response: { githubConnected: true, githubLogin: 'shop', repos: [], policy: 'Ember egyesíti a PR-t.' } },
    { args: ['tree', '7'], path: '/7/tree', response: { ref: 'main', truncated: true, entries: [] } },
    {
      args: ['tree', '7', '--ref', 'release/2026', '--path', 'src/a & b'],
      path: '/7/tree?ref=release%2F2026&path=src%2Fa+%26+b',
      response: { ref: 'release/2026', truncated: false, entries: [{ path: 'src/a & b/index.ts', type: 'file', size: 12 }] },
    },
    {
      args: ['cat', '7', 'src/ár #1.ts', '--ref', 'haszno/update'],
      path: '/7/file?path=src%2F%C3%A1r+%231.ts&ref=haszno%2Fupdate',
      response: { path: 'src/ár #1.ts', content: 'export {}\n', truncated: false, ref: 'haszno/update', size: 10, sha: 'abc' },
    },
    { args: ['search', '7', 'ár + #&'], path: '/7/search?q=%C3%A1r+%2B+%23%26', response: { items: [], total: 0 } },
    { args: ['runs', '7'], path: '/7/runs', response: { runs: [] } },
    { args: ['changes', '7'], path: '/7/changes', response: { changes: [change] } },
    { args: ['change', '7', '8'], path: '/7/changes/8', response: { ...change, mergeable: true, files: [], comments: [], checks: [] } },
    { args: ['comment', '7', '8', '--body', 'Átnézésre kész.'], path: '/7/changes/8/comment', body: { body: 'Átnézésre kész.' }, response: { ok: true } },
  ]

  it.each(examples)('$args uses the contract and emits the wire response as JSON', async ({ args, path, body, response }) => {
    const { fetch, run, stdout } = setup(response)
    await run([...args, '--json'])
    expect(fetch).toHaveBeenCalledTimes(1)
    const [url, init] = fetch.mock.calls[0]
    expect(url).toBe(baseUrl + repoPath + path)
    expect(init?.headers).toMatchObject({ Authorization: `Bearer ${apiKey}` })
    expect(init?.method).toBe(body ? 'POST' : 'GET')
    expect(init?.body).toBe(body ? JSON.stringify(body) : undefined)
    expect(JSON.parse(String(stdout.mock.calls[0][0]))).toEqual(response)
  })

  it('proposes a draft with repeatable file and delete flags and explicit branch settings', async () => {
    const previous = process.cwd()
    const root = mkdtempSync(join(tmpdir(), 'haszno-repo-test-'))
    try {
      writeFileSync(join(root, 'index.ts'), '\uFEFFexport {}\r\n')
      writeFileSync(join(root, 'helyi fájl.txt'), '')
      process.chdir(root)
      const { fetch, run, stdout } = setup(change, 201)
      await run(['propose', '7', '--title', 'Frissítés', '--body', 'Leírás', '--branch', 'update', '--base', 'stable',
        '--draft', '--file', './index.ts', '--file', 'helyi fájl.txt:docs/útmutató.txt', '--delete', 'old.ts',
        '--delete', 'legacy.ts', '--json'])
      expect(fetch).toHaveBeenCalledTimes(1)
      const [url, init] = fetch.mock.calls[0]
      expect(url).toBe(baseUrl + repoPath + '/7/changes')
      expect(init?.method).toBe('POST')
      expect(JSON.parse(String(init?.body))).toEqual({
        title: 'Frissítés', body: 'Leírás', branch: 'update', baseBranch: 'stable', draft: true,
        files: [
          { path: 'index.ts', content: '\uFEFFexport {}\r\n' },
          { path: 'docs/útmutató.txt', content: '' },
          { path: 'old.ts', delete: true },
          { path: 'legacy.ts', delete: true },
        ],
      })
      expect(JSON.parse(String(stdout.mock.calls[0][0]))).toEqual(change)
    } finally {
      process.chdir(previous)
      rmSync(root, { force: true, recursive: true })
    }
  })

  it('commits staged, unstaged, added and deleted paths relative to the Git root from a nested directory', async () => {
    const previous = process.cwd()
    const root = mkdtempSync(join(tmpdir(), 'haszno-repo-git-test-'))
    try {
      const { git, setHead } = gitFixture(root)
      mkdirSync(join(root, 'src'))
      writeFileSync(join(root, '.gitignore'), 'ignored.txt\n')
      writeFileSync(join(root, 'src/staged.txt'), 'original')
      writeFileSync(join(root, 'edited.txt'), 'original')
      writeFileSync(join(root, 'old.txt'), 'move me')
      setHead()
      writeFileSync(join(root, 'src/staged.txt'), 'staged')
      git('add', 'src/staged.txt')
      writeFileSync(join(root, 'edited.txt'), 'unstaged')
      renameSync(join(root, 'old.txt'), join(root, 'src/new file.txt'))
      git('add', '-A', '--', 'old.txt', 'src/new file.txt')
      writeFileSync(join(root, 'src/ár új.txt'), 'new\n')
      writeFileSync(join(root, 'ignored.txt'), 'exclude')

      process.chdir(join(root, 'src'))
      const { fetch, run, stdout } = setup(change)
      const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
      await run(['commit', '7', '8', '--message', 'Második commit', '--from-git'])
      expect(fetch).toHaveBeenCalledTimes(1)
      const [url, init] = fetch.mock.calls[0]
      expect(url).toBe(baseUrl + repoPath + '/7/changes/8/commits')
      expect(init?.method).toBe('POST')
      expect(JSON.parse(String(init?.body))).toEqual({
        message: 'Második commit',
        files: [
          { path: 'edited.txt', content: 'unstaged' },
          { path: 'old.txt', delete: true },
          { path: 'src/new file.txt', content: 'move me' },
          { path: 'src/staged.txt', content: 'staged' },
          { path: 'src/ár új.txt', content: 'new\n' },
        ],
      })
      expect(stdout).toHaveBeenCalledWith(expect.stringContaining(change.prUrl))
      expect(stderr).toHaveBeenCalledWith(expect.stringMatching(/helyi HEAD.*teljes fájltartalmát.*git fetch/u))
    } finally {
      process.chdir(previous)
      rmSync(root, { force: true, recursive: true })
    }
  })

  it('rejects --from-git while the index has unmerged files', async () => {
    const previous = process.cwd()
    const root = mkdtempSync(join(tmpdir(), 'haszno-repo-git-test-'))
    try {
      const { git, setHead } = gitFixture(root)
      writeFileSync(join(root, 'a.txt'), 'original')
      setHead()
      const blob = String(git('hash-object', '-w', '--', 'a.txt')).trim()
      execFileSync('git', ['update-index', '--index-info'], {
        cwd: root, input: `0 ${'0'.repeat(40)}\ta.txt\n100644 ${blob} 2\ta.txt\n100644 ${blob} 3\ta.txt\n`,
      })
      process.chdir(root)
      const { fetch, run } = setup(change)
      const stderr = captureFailure()
      await expect(run(['propose', '7', '--title', 'Frissítés', '--from-git'])).rejects.toMatchObject({ exitCode: 2 })
      expect(stderr).toHaveBeenCalledWith(expect.stringMatching(/feloldatlan ütközés/u))
      expect(fetch).not.toHaveBeenCalled()
    } finally {
      process.chdir(previous)
      rmSync(root, { recursive: true, force: true })
    }
  })

  it.each(['mode change', 'index removal with mode change', 'staged executable', 'untracked executable'])('rejects --from-git with a %s', async kind => {
    const previous = process.cwd()
    const root = mkdtempSync(join(tmpdir(), 'haszno-repo-git-test-'))
    try {
      const { git, setHead } = gitFixture(root)
      const tracked = join(root, 'already tracked')
      const added = join(root, 'new executable')
      writeFileSync(tracked, 'original', { mode: 0o644 })
      setHead()
      if (kind.endsWith('mode change')) {
        if (kind.startsWith('index removal')) git('rm', '--cached', '--', 'already tracked')
        chmodSync(tracked, 0o755)
      } else {
        writeFileSync(added, 'new', { mode: 0o755 })
        if (kind === 'staged executable') {
          git('add', '--chmod=+x', '--', 'new executable')
          chmodSync(added, 0o644)
        }
      }
      process.chdir(root)
      const { fetch, run } = setup(change)
      const stderr = captureFailure()
      await expect(run(['propose', '7', '--title', 'Frissítés', '--from-git'])).rejects.toMatchObject({ exitCode: 2 })
      expect(stderr).toHaveBeenCalledWith(expect.stringMatching(/fájlmód|futtatható/iu))
      expect(fetch).not.toHaveBeenCalled()
    } finally {
      process.chdir(previous)
      rmSync(root, { force: true, recursive: true })
    }
  })

  it.each([
    (token: string) => ['propose', '7', '--title', token, '--delete', 'old.ts'],
    (token: string) => ['propose', '7', '--title', 'Frissítés', '--body', token, '--delete', 'old.ts'],
    (token: string) => ['commit', '7', '8', '--message', token, '--delete', 'old.ts'],
    (token: string) => ['comment', '7', '8', '--body', token],
  ])('refuses GitHub tokens in repo write text', async args => {
    const { fetch, run } = setup(change)
    const stderr = captureFailure()
    const token = 'ghp_' + 'a'.repeat(36)
    await expect(run(args(token))).rejects.toMatchObject({ exitCode: 2 })
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining('GitHub-tokent tartalmaz'))
    expect(stderr).not.toHaveBeenCalledWith(expect.stringContaining(token))
    expect(fetch).not.toHaveBeenCalled()
  })

  it('refuses a GitHub token in the optional proposal commit message in the client', async () => {
    const { client, fetch } = setup(change)
    await expect(client.repo.propose(7, {
      title: 'Frissítés', commitMessage: 'github_pat_' + 'a'.repeat(22), files: [{ path: 'old.ts', delete: true }],
    })).rejects.toThrow('A commit üzenete GitHub-tokent tartalmaz.')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('distinguishes unavailable checks from an empty list in human output', async () => {
    const response = { ...change, mergeable: true, files: [], comments: [], checks: [] }
    const available = setup(response)
    await available.run(['change', '7', '8'])
    expect(available.stdout).toHaveBeenLastCalledWith(expect.stringContaining('Nincs ellenőrzés.'))
    const unavailable = setup({ ...response, checksUnavailable: true })
    await unavailable.run(['change', '7', '8'])
    expect(unavailable.stdout).toHaveBeenLastCalledWith(expect.stringContaining(
      'Az ellenőrzések nem érhetők el (a tokennek nincs Checks: olvasás joga)',
    ))
  })

  it.each([
    { status: 409, code: 'github_not_connected', githubHint: true },
    { status: 409, code: 'github_token_invalid', githubHint: true },
    { status: 409, code: 'conflict' },
    { status: 422, code: 'unprocessable' },
  ])('uses the repo API error hint for $code', async ({ status, code, githubHint }) => {
    const { run } = setup({ error: 'Hiba történt.', code, requestId: 'repo-request' }, status)
    const stderr = captureFailure()
    await expect(run(['list', '--json'])).rejects.toMatchObject({ exitCode: 1 })
    const error = JSON.parse(String(stderr.mock.calls[0][0]))
    expect(error).toMatchObject({ status, code, requestId: 'repo-request' })
    if (githubHint) expect(error.hint).toContain('https://haszno.com/app/kod-repok')
    else expect(error).not.toHaveProperty('hint')
  })

  it('enforces inclusive UTF-8 file and total size limits in the client', async () => {
    const { client, fetch } = setup(change)
    const content = 'á'.repeat(500_000)
    const files = ['a.txt', 'b.txt', 'c.txt'].map(path => ({ path, content }))
    await expect(client.repo.commit(7, 8, { message: 'Frissítés', files })).resolves.toEqual(change)
    await expect(client.repo.commit(7, 8, { message: 'Frissítés', files: [{ path: 'a.txt', content: content + 'a' }] }))
      .rejects.toThrow('1 MB')
    await expect(client.repo.commit(7, 8, { message: 'Frissítés', files: [...files, { path: 'd.txt', content: 'a' }] }))
      .rejects.toThrow('3 MB')
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('enforces the inclusive serialized JSON limit after escaping', async () => {
    const { client, fetch } = setup(change)
    const files = [
      { path: 'a.txt', content: '"'.repeat(1_000_000) },
      { path: 'b.txt', content: '\\'.repeat(999_000) },
      { path: 'c.txt', content: '' },
    ]
    const body = { message: 'Frissítés', files }
    files[2].content = 'a'.repeat(4_000_000 - Buffer.byteLength(JSON.stringify(body)))
    await expect(client.repo.commit(7, 8, body)).resolves.toEqual(change)
    expect(Buffer.byteLength(String(fetch.mock.calls[0][1]?.body))).toBe(4_000_000)
    files[2].content += 'a'
    await expect(client.repo.commit(7, 8, body)).rejects.toThrow('4 MB')
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['propose', '7', '--title', 'Frissítés'],
    ['propose', '7', '--title', 'Frissítés', '--from-git', '--delete', 'old.ts'],
    ['commit', '7', '8', '--message', 'Frissítés', '--delete', '.github/workflows/release.yml'],
    ['commit', '7', '8', '--message', 'Frissítés', '--delete', 'config/.envrc'],
    ['commit', '7', '8', '--message', 'Frissítés', '--delete', 'dup.ts', '--delete', 'dup.ts'],
    ['cat', '7junk', 'index.ts'],
  ].map(args => ({ args })))('rejects invalid input without calling the API: $args', async ({ args }) => {
    const { fetch, run } = setup({})
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    vi.spyOn(process, 'exit').mockImplementation(code => { throw new CliExit(Number(code)) })
    await expect(run(args)).rejects.toMatchObject({ exitCode: 2 })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('writes cat content without an extra newline and masks GitHub tokens in human and JSON output', async () => {
    const token = 'ghp_' + 'a'.repeat(36)
    const response = { path: 'example.txt', content: `token=${token}`, truncated: false }
    const human = setup(response)
    await human.run(['cat', '7', 'example.txt'])
    expect(human.stdout).toHaveBeenLastCalledWith('token=[kitakarva]')
    const json = setup(response)
    await json.run(['cat', '7', 'example.txt', '--json'])
    expect(JSON.parse(String(json.stdout.mock.lastCall?.[0]))).toEqual({ ...response, content: 'token=[kitakarva]' })
  })

  it('keeps API errors and avoids retrying a potentially successful POST', async () => {
    const { client, fetch } = setup({ error: 'Hiba történt a GitHub-kérésben.' }, 502)
    await expect(client.repo.comment(7, 8, { body: 'Ellenőrizve.' })).rejects.toMatchObject({ status: 502 })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('blocks legacy credentials before making any request', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
    const client = createClient({ apiKey: 'legacy-key', baseUrl, fetch, readConfig: () => ({}) })
    await expect(client.repo.list()).rejects.toBeInstanceOf(LegacyKeyNotSupportedError)
    await expect(client.repo.commit(7, 8, { message: 'Törlés', files: [{ path: 'old.txt', delete: true }] }))
      .rejects.toBeInstanceOf(LegacyKeyNotSupportedError)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('exposes the human merge policy in help without offering a merge command', () => {
    const { program } = setup({})
    const repo = program.commands.find(command => command.name() === 'repo')!
    expect(repo.helpInformation().replace(/\s+/g, ' ')).toContain('A PR-t ember egyesíti a GitHubon.')
    expect(repo.commands.map(command => command.name())).toEqual([
      'list', 'tree', 'cat', 'search', 'runs', 'changes', 'change', 'propose', 'commit', 'comment',
    ])
  })
})
