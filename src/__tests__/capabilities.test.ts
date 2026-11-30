import { Command } from 'commander'
import { expect, it, vi } from 'vitest'
import { registerCapabilityCommands } from '../commands/capabilities.js'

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
