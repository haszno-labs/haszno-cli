import { Command } from 'commander'
import { expect, it, vi } from 'vitest'
import { registerCapabilityCommands } from '../commands/capabilities.js'
import { deferCliExit } from '../client/cli-error.js'

it('fetches the shared catalogue with a read-only request and preserves its agent JSON', async () => {
  const result = {
    schemaVersion: 1, coverage: 'marketplace',
    matches: [{ id: 'shop.draft.prepare', access: 'allowed', mcp: null, cli: null }],
    hasMore: false, fallback: null,
  }
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json(result))
  const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
  try {
    const program = new Command().option('--json').exitOverride()
    registerCapabilityCommands(program, { baseUrl: 'https://catalogue.example', apiKey: 'haszno_test_fixture', fetch })
    await program.parseAsync(['capabilities', 'search', ' piszkozat & közzététel nélkül ', '--limit', '3', '--json'], { from: 'user' })
    expect(fetch).toHaveBeenCalledTimes(1)
    const [url, options] = fetch.mock.calls[0]!
    const request = new URL(String(url))
    expect(request.pathname).toBe('/api/agent/capabilities')
    expect(request.searchParams.get('q')).toBe('piszkozat & közzététel nélkül')
    expect(request.searchParams.get('limit')).toBe('3')
    expect(options?.method).toBe('GET')
    expect(new Headers(options?.headers).get('authorization')).toBe('Bearer haszno_test_fixture')
    expect(JSON.parse(String(stdout.mock.lastCall?.[0]))).toEqual(result)
  } finally {
    stdout.mockRestore()
  }
})

it('takes a plain question without `search`, all words joined', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ schemaVersion: 1, matches: [] }))
  const program = new Command().option('--json').exitOverride()
  registerCapabilityCommands(program, { baseUrl: 'https://catalogue.example', apiKey: 'fixture', fetch })
  await program.parseAsync(['capabilities', 'versenytárs', 'árak', '--limit', '2'], { from: 'user' })
  const url = new URL(String(fetch.mock.calls[0]![0]))
  expect([url.searchParams.get('q'), url.searchParams.get('limit')]).toEqual(['versenytárs árak', '2'])
})

it('does not present an unknown risk as read-only or emit terminal escapes', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({
    schemaVersion: 1, matches: [{ title: '\u001b[31mSzerkesztés\u001b[0m', access: 'allowed', risk: 'unknown' }, null],
  }))
  const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
  try {
    const program = new Command().exitOverride()
    registerCapabilityCommands(program, { baseUrl: 'https://catalogue.example', apiKey: 'fixture', fetch })
    await program.parseAsync(['capabilities', 'search', 'szerkesztés'], { from: 'user' })
    expect(stdout.mock.calls.map(([value]) => value).join('')).toBe('Szerkesztés — ellenőrizd a kockázatot a futtatás előtt\n')
  } finally {
    stdout.mockRestore()
  }
})

it.each([404, 200])('reports an unavailable catalogue in JSON for invalid schema or HTTP %s', async (status) => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ schemaVersion: 2 }, { status }))
  const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
  try {
    deferCliExit()
    const program = new Command().option('--json').exitOverride()
    registerCapabilityCommands(program, { baseUrl: 'https://catalogue.example', apiKey: 'fixture', fetch })
    await expect(program.parseAsync(['capabilities', 'search', 'kerékpár', '--json'], { from: 'user' })).rejects.toMatchObject({ exitCode: 1 })
    expect(JSON.parse(String(stderr.mock.lastCall?.[0]))).toMatchObject({ code: 'capabilities_unavailable' })
  } finally {
    stderr.mockRestore()
  }
})
