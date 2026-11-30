import { describe, expect, it, vi } from 'vitest'
import { checkForUpdate, newerStableVersion, updateUnitFiles } from '../commands/update.js'

describe('automatic CLI updates', () => {
  it.each(['0.9.0', '0.8.1', '1.0.0', '0.10.0'])('accepts a newer stable release: %s', (latest) => {
    expect(newerStableVersion('0.8.0', latest)).toBe(true)
  })

  it.each(['0.8.0', '0.7.99', '0.9.0-beta.1', '0.9.0\n', '01.0.0', '--global', 'https://example.org/cli.tgz', null])('rejects non-upgrades and unsafe input: %s', (latest) => {
    expect(newerStableVersion('0.8.0', latest)).toBe(false)
  })

  it('installs only the exact version selected from the stable registry tag', () => {
    const npm = vi.fn().mockReturnValueOnce('"0.9.1"')
    expect(checkForUpdate('0.8.0', npm)).toBe('0.9.1')
    expect(npm).toHaveBeenNthCalledWith(1, ['view', '@haszno/cli@latest', 'version', '--json'], 40_000)
    expect(npm).toHaveBeenNthCalledWith(2, ['install', '@haszno/cli@0.9.1'], 180_000)
  })

  it('does not install when up-to-date or when the registry request fails', () => {
    const npm = vi.fn().mockReturnValue('"0.8.0"')
    expect(checkForUpdate('0.8.0', npm)).toBeNull()
    expect(npm).toHaveBeenCalledOnce()
    npm.mockClear().mockImplementation(() => { throw new Error('offline') })
    expect(() => checkForUpdate('0.8.0', npm)).toThrow('offline')
    expect(npm).toHaveBeenCalledOnce()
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
