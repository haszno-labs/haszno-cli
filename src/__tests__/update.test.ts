import { describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Command } from 'commander'
import { execFileSync } from 'node:child_process'
import { installKind } from '../client/update-notice.js'
import { registerUpdateCommands, checkForUpdate, newerStableVersion, updateMcp, updateUnitFiles } from '../commands/update.js'

it.skipIf(!process.getuid)('checks the sibling MCP archive before installation', async () => {
  const prefix = mkdtempSync(join(tmpdir(), 'haszno-test-'))
  const dir = join(prefix, 'lib/node_modules/@haszno/mcp')
  const save = (version: string) => writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: '@haszno/mcp', version }))
  const run = vi.fn((args: string[]) => {
    if (args[0] === 'pack') writeFileSync(join(args[3], 'haszno-mcp-0.18.1.tgz'), 'archive')
    if (args[0] === 'install') save('0.18.1')
    return '"0.18.1"'
  })
  try {
    expect(await updateMcp(prefix, true, run)).toBeNull()
    mkdirSync(dir, { recursive: true })
    save('0.18.0')
    expect((await updateMcp(prefix, false, run))?.installed).toBe(false)
    expect(run).toHaveBeenCalledTimes(1)
    const digest = createHash('sha512').update('archive').digest('hex')
    const fetcher = vi.fn(async () => new Response(digest))
    vi.stubGlobal('fetch', fetcher)
    expect((await updateMcp(prefix, true, run))?.installed).toBe(true)
    expect(fetcher).toHaveBeenCalledWith('https://github.com/haszno-labs/haszno-mcp/releases/download/v0.18.1/npm-sha512.txt', expect.anything())
    expect(run).toHaveBeenLastCalledWith(['install', expect.stringContaining('haszno-mcp-0.18.1.tgz')], 90_000)
  } finally { vi.unstubAllGlobals(); rmSync(prefix, { recursive: true, force: true }) }
})

describe('automatic CLI updates', () => {
  it.each([['0.8.0', '0.8.1'], ['0.8.9', '0.8.10'], ['1.8.0', '1.10.0']])('accepts a newer compatible stable release: %s → %s', (current, latest) => {
    expect(newerStableVersion(current, latest)).toBe(true)
  })

  it.each(['0.8.0', '0.7.99', '0.9.0', '1.0.0', '0.8.1-beta.1', '0.8.1\n', '01.0.0', '--global', 'https://example.org/cli.tgz', null])('rejects non-upgrades and unsafe input: %s', (latest) => {
    expect(newerStableVersion('0.8.0', latest)).toBe(false)
  })

  it('installs the exact downloaded archive only after it matches the release checksum', async () => {
    const data = 'test archive bytes'
    const digest = vi.fn(async () => createHash('sha512').update(data).digest('hex'))
    let staging = ''
    const npm = vi.fn((args: string[]) => {
      if (args[0] === 'view') return '"0.8.1"'
      if (args[0] === 'pack') {
        staging = args[3]
        writeFileSync(join(staging, 'haszno-cli-0.8.1.tgz'), data)
      }
      if (args[0] === 'install') expect(existsSync(args[1])).toBe(true)
      return ''
    })
    expect(await checkForUpdate('0.8.0', npm, digest)).toBe('0.8.1')
    expect(npm).toHaveBeenNthCalledWith(1, ['view', '@haszno/cli@latest', 'version', '--json'], 40_000)
    expect(digest).toHaveBeenCalledWith('0.8.1')
    expect(npm).toHaveBeenNthCalledWith(3, ['install', join(staging, 'haszno-cli-0.8.1.tgz')], 90_000)
    expect(existsSync(staging)).toBe(false)
  })

  it('does not install when the registry archive differs from the official checksum', async () => {
    const npm = vi.fn((args: string[]) => {
      if (args[0] === 'view') return '"0.8.1"'
      if (args[0] === 'pack') writeFileSync(join(args[3], 'haszno-cli-0.8.1.tgz'), 'different bytes')
      return ''
    })
    await expect(checkForUpdate('0.8.0', npm, async () => 'a'.repeat(128))).rejects.toThrow(/SHA-512/)
    expect(npm).toHaveBeenCalledTimes(2)
  })

  it('does not install when up-to-date or when the registry request fails', async () => {
    const npm = vi.fn().mockReturnValue('"0.8.0"')
    const digest = vi.fn()
    expect(await checkForUpdate('0.8.0', npm, digest)).toBeNull()
    expect(npm).toHaveBeenCalledOnce()
    npm.mockClear().mockImplementation(() => { throw new Error('offline') })
    await expect(checkForUpdate('0.8.0', npm, digest)).rejects.toThrow('offline')
    expect(npm).toHaveBeenCalledOnce()
    expect(digest).not.toHaveBeenCalled()
  })

  it.each(['disble', '0.39.0'])('installs nothing when it does not know the word %s', async (word) => {
    const run = vi.mocked(execFileSync).mockReset()
    const program = new Command().version('0.35.1').option('--json').exitOverride().configureOutput({ writeErr: () => {} })
    registerUpdateCommands(program)
    await expect(program.parseAsync(['update', word, '--yes'], { from: 'user' })).rejects.toThrow(/too many arguments/)
    expect(run).not.toHaveBeenCalled()
  })

  it('creates one persistent user timer with a bounded oneshot task and literal paths', () => {
    const files = updateUnitFiles('/opt/Node v22/node', '/home/a%u/$HOME/cli.js')
    expect(Object.keys(files)).toEqual(['haszno-cli-update.service', 'haszno-cli-update.timer'])
    expect(files['haszno-cli-update.service']).toContain('ExecStart=:"/opt/Node v22/node" "/home/a%%u/$HOME/cli.js" update run')
    expect(files['haszno-cli-update.service']).toContain('Type=oneshot')
    expect(files['haszno-cli-update.timer']).toContain('Persistent=true')
    expect(() => updateUnitFiles('/usr/bin/node\nExecStart=/bin/sh', '/home/cli.js')).toThrow()
  })
})

vi.mock('node:child_process', () => ({ execFileSync: vi.fn() }))

describe('manual update', () => {
  it.each([
    ['/usr/lib', 'npm'], ['C:/AppData/Roaming/npm', 'npm'],
    ['/pnpm/global/5/node_modules/.pnpm/pkg', 'pnpm'], ['/project', 'unknown'],
  ])('recognizes %s', (prefix, kind) => {
    expect(installKind(prefix + '/node_modules/@haszno/cli/dist/index.js')).toBe(kind)
  })

  it.each(['npm', 'pnpm', 'unknown', 'denied', 'offline'])('handles %s', async kind => {
    const dir = mkdtempSync(join(tmpdir(), 'manual-'))
    const root = join(dir, kind === 'pnpm' ? 'global/5' : 'lib', 'node_modules')
    const dist = join(kind === 'unknown' ? dir : join(root, '@haszno/cli'), 'dist')
    const entry = join(dist, 'index.js')
    const previous = process.argv[1]
    const code = process.exitCode
    const run = vi.mocked(execFileSync).mockReset().mockReturnValue(root)
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const invoke = async (...flags: string[]) => {
      const program = new Command().version('0.35.1').option('--json')
      registerUpdateCommands(program)
      await program.parseAsync(['update', '--json', ...flags], { from: 'user' })
      expect(log).toHaveBeenCalledOnce()
      const result = JSON.parse(log.mock.calls[0][0])
      log.mockClear()
      return result
    }
    try {
      mkdirSync(dist, { recursive: true })
      writeFileSync(entry, '')
      process.argv[1] = entry
      vi.stubGlobal('fetch', vi.fn(async () => {
        if (kind === 'offline') throw new Error()
        return Response.json({ version: '0.39.0' })
      }))
      expect((await invoke()).installed).toBe(false)
      expect(run).not.toHaveBeenCalled()
      if (kind === 'denied') run.mockReturnValueOnce(root).mockImplementationOnce(() => { throw new Error('EACCES') })
      const result = await invoke('--yes')
      if (kind === 'npm' || kind === 'pnpm') {
        expect(result.installed).toBe(true)
        expect(result.command).toBe((kind === 'npm' ? 'npm install' : 'pnpm add') + ' -g @haszno/cli@0.39.0 --ignore-scripts --@haszno:registry=https://registry.npmjs.org/' + (kind === 'pnpm' ? ' --config.ignore-pnpmfile=true' : ''))
        if (kind === 'pnpm') {
          for (const [, args] of run.mock.calls) expect(args).toContain('--config.ignore-pnpmfile=true')
        }
        expect(run.mock.calls[1][1]).toContain('@haszno/cli@0.39.0')
      } else {
        expect(result.error).toBeTruthy()
        expect(result.command).toMatch(/^npm install -g/)
        if (kind !== 'denied') expect(run).not.toHaveBeenCalled()
      }
    } finally {
      process.argv[1] = previous
      process.exitCode = code
      vi.restoreAllMocks()
      vi.unstubAllGlobals()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
