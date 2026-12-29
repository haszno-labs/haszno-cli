import { describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkForUpdate, newerStableVersion, updateMcp, updateUnitFiles } from '../commands/update.js'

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

  it('creates one persistent user timer with a bounded oneshot task and literal paths', () => {
    const files = updateUnitFiles('/opt/Node v22/node', '/home/a%u/$HOME/cli.js')
    expect(Object.keys(files)).toEqual(['haszno-cli-update.service', 'haszno-cli-update.timer'])
    expect(files['haszno-cli-update.service']).toContain('ExecStart=:"/opt/Node v22/node" "/home/a%%u/$HOME/cli.js" update run')
    expect(files['haszno-cli-update.service']).toContain('Type=oneshot')
    expect(files['haszno-cli-update.timer']).toContain('Persistent=true')
    expect(() => updateUnitFiles('/usr/bin/node\nExecStart=/bin/sh', '/home/cli.js')).toThrow()
  })
})
