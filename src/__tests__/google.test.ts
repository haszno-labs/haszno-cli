import { Command } from 'commander'
import { expect, it, vi } from 'vitest'
import { registerGoogleCommands } from '../commands/google.js'

async function run(args: string[], body: unknown) {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json(body))
  const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
  try {
    const program = new Command().option('--json').exitOverride()
    registerGoogleCommands(program, { baseUrl: 'https://haszno.example', apiKey: 'haszno_test_fixture', fetch })
    await program.parseAsync(args, { from: 'user' })
    return { url: new URL(String(fetch.mock.calls[0]![0])), out: stdout.mock.calls.map(([v]) => String(v)).join('') }
  } finally {
    stdout.mockRestore()
  }
}

const page = {
  finalUrl: 'https://shop.hu/a', status: 200, title: '\u001b[31mPiros bögre\u001b[0m', description: null,
  canonical: { href: 'https://shop.hu/', self: false }, h1: ['Piros bögre'],
  jsonLd: { types: ['Product'], products: [{ offerPrices: [{ price: '1990', currency: 'HUF' }] }] },
  problems: [{ severity: 'high', message: 'The canonical points to the home page.' }],
}

it('prints the guide', async () => {
  const { url, out } = await run(['google', 'guide'], { guide: '# Guide' })
  expect(url.pathname).toBe('/api/agent/google-guide')
  expect(out).toBe('# Guide\n')
})

it('checks a page and prints the problems without terminal escapes', async () => {
  const { url, out } = await run(['google', 'check', 'https://shop.hu/a?b=1&c=2', '--type', 'product'], page)
  expect([url.pathname, url.searchParams.get('url'), url.searchParams.get('pageType')])
    .toEqual(['/api/agent/google-page-check', 'https://shop.hu/a?b=1&c=2', 'product'])
  expect(out).toContain('Cím:          Piros bögre\n')
  expect(out).toContain('ár: 1990 HUF')
  expect(out).toContain('SÚLYOS: The canonical points to the home page.')
})

it('asks for a page only once when it cannot be reached', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => Response.json({ error: 'x', code: 'page_unreachable' }, { status: 502 }))
  const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
  const exit = vi.spyOn(process, 'exit').mockImplementation((() => { throw new Error('exit') }) as never)
  try {
    const program = new Command().option('--json').exitOverride()
    registerGoogleCommands(program, { baseUrl: 'https://haszno.example', apiKey: 'haszno_test_fixture', fetch })
    await program.parseAsync(['google', 'check', 'https://shop.hu/a'], { from: 'user' }).catch(() => undefined)
    expect(fetch).toHaveBeenCalledTimes(1)
  } finally {
    stderr.mockRestore()
    exit.mockRestore()
    process.exitCode = undefined
  }
})

it('keeps the server answer as JSON', async () => {
  expect(JSON.parse((await run(['google', 'check', 'https://shop.hu/a', '--json'], page)).out)).toEqual(page)
})
