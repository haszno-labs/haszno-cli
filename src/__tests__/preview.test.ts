import { Command } from 'commander'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { configureCliErrors } from '../client/cli-error.js'
import { candidatePorts, clampHours, cloudflaredAsset, COMMON_PORTS, localUrl, parseTunnelUrl, registerPreviewCommands } from '../commands/preview.js'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  configureCliErrors(() => false, [])
})

describe('candidatePorts', () => {
  it('probes the common dev ports in a fixed order', () => {
    expect(COMMON_PORTS).toEqual([3000, 5173, 4321, 8080, 8000, 4200, 3001])
    expect(candidatePorts()).toEqual(COMMON_PORTS)
  })

  it('puts ports named in package.json scripts first, without duplicates', () => {
    const pkg = JSON.stringify({ scripts: { dev: 'next dev -p 4000', start: 'PORT=5173 node .', preview: 'vite preview --port=4173' } })
    expect(candidatePorts(pkg)).toEqual([4000, 5173, 4173, 3000, 4321, 8080, 8000, 4200, 3001])
  })

  it('ignores malformed package.json, unrelated scripts and impossible ports', () => {
    expect(candidatePorts('{oops')).toEqual(COMMON_PORTS)
    expect(candidatePorts(JSON.stringify({ scripts: { test: 'x --port 9999', dev: 'x --port 99999' } }))).toEqual(COMMON_PORTS)
  })
})

describe('parseTunnelUrl', () => {
  it('finds the quick tunnel URL in cloudflared output', () => {
    const output = '2026-01-01T00:00:00Z INF |  https://quiet-river-abc-123.trycloudflare.com   |\n'
    expect(parseTunnelUrl(output)).toBe('https://quiet-river-abc-123.trycloudflare.com')
  })

  it('ignores the API endpoint, other links and partial output', () => {
    expect(parseTunnelUrl('failed to request quick Tunnel: Post "https://api.trycloudflare.com/tunnel"')).toBeUndefined()
    expect(parseTunnelUrl('see https://developers.cloudflare.com/ and https://abc.trycloudfl')).toBeUndefined()
  })
})

it('maps platform and architecture to the official release asset', () => {
  expect(cloudflaredAsset('linux', 'x64')).toBe('cloudflared-linux-amd64')
  expect(cloudflaredAsset('linux', 'arm64')).toBe('cloudflared-linux-arm64')
  expect(cloudflaredAsset('darwin', 'x64')).toBe('cloudflared-darwin-amd64.tgz')
  expect(cloudflaredAsset('darwin', 'arm64')).toBe('cloudflared-darwin-arm64.tgz')
  expect(cloudflaredAsset('win32', 'x64')).toBe('cloudflared-windows-amd64.exe')
  expect(cloudflaredAsset('win32', 'arm64')).toBeUndefined()
  expect(cloudflaredAsset('linux', 'ia32')).toBeUndefined()
  expect(cloudflaredAsset('freebsd', 'x64')).toBeUndefined()
})

it('clamps the lifetime to at most 24 hours and rejects invalid values', () => {
  expect(clampHours()).toBe(24)
  expect(clampHours('2')).toBe(2)
  expect(clampHours('0.5')).toBe(0.5)
  expect(clampHours('100')).toBe(24)
  for (const bad of ['0', '-1', 'abc', '', 'Infinity']) expect(clampHours(bad)).toBeUndefined()
})

it('brackets IPv6 hosts in the local URL', () => {
  expect(localUrl('localhost', 3000)).toBe('http://localhost:3000')
  expect(localUrl('::1', 3000)).toBe('http://[::1]:3000')
})

it('asks the user to sign in and exits non-zero without credentials', async () => {
  for (const name of ['HASZNO_API_TOKEN', 'HASZNO_API_KEY', 'HASZNO_BASIC', 'ARFUTAR_API_KEY', 'ARFUTAR_BASIC']) vi.stubEnv(name, '')
  const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
  const exit = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('exit') })
  const program = new Command('haszno').exitOverride()
  registerPreviewCommands(program)
  await expect(program.parseAsync(['preview'], { from: 'user' })).rejects.toThrow('exit')
  expect(exit).toHaveBeenCalledWith(1)
  expect(stderr.mock.calls.join('')).toContain('haszno login')
})
