import { Command } from 'commander'
import { describe, expect, it, vi } from 'vitest'
import { registerSupplierCommands } from '../commands/supplier.js'

async function run(target: string, yes: boolean, status = 200) {
  const cli = new Command().option('--json').exitOverride()
  const fetchFn = vi.fn<typeof fetch>(async () => Response.json({ status }, { status }))
  const output = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
  const product = { title: 'Asztali lámpa' }
  registerSupplierCommands(cli, { baseUrl: 'https://haszno.example', apiKey: 'haszno_test', fetch: fetchFn })
  const result = cli.parseAsync(['supplier', 'upload', '--target', target, '--input', JSON.stringify(product),
    '--json', ...(yes ? ['--yes'] : [])], { from: 'user' })
  try {
    if (status >= 400) await expect(result).rejects.toThrow()
    else {
      await result
      expect(output).toHaveBeenCalledWith(`{"status":${status}}\n`)
    }
    expect(fetchFn).toHaveBeenCalledTimes(1)
    const [url, request] = fetchFn.mock.calls[0]
    expect(request?.headers).toMatchObject({ Authorization: 'Bearer haszno_test' })
    expect(JSON.parse(String(request?.body))).toEqual(yes ? { confirm: true, product } : product)
    return url
  } finally {
    output.mockRestore()
  }
}

describe('supplier upload CLI', () => {
  it('sends only a preview unless explicitly confirmed', async () => {
    expect(await run('bazaar', false)).toBe('https://haszno.example/api/shop/supplier-upload/bazaar/preview')
    expect(await run('webshop', false)).toBe('https://haszno.example/api/shop/supplier-upload/webshop/preview')
  })
  it('uses distinct write paths for Bazaar and Medusa', async () => {
    expect(await run('bazaar', true, 201)).toBe('https://haszno.example/api/shop/supplier-upload/bazaar/publish')
    expect(await run('webshop', true, 201)).toBe('https://haszno.example/api/shop/supplier-upload/webshop/upload')
  })
  it('does not retry a confirmed write after an HTTP error', async () => {
    await run('bazaar', true, 503)
  })
  it('does not retry a confirmed write after a network error', async () => {
    const cli = new Command().option('--json').exitOverride()
    const fetchFn = vi.fn<typeof fetch>(async () => { throw new TypeError('fetch failed') })
    registerSupplierCommands(cli, { baseUrl: 'https://haszno.example', apiKey: 'haszno_test', fetch: fetchFn, retryDelayMs: 0 })
    await expect(cli.parseAsync(['supplier', 'upload', '--target', 'webshop', '--input', '{}', '--yes'], { from: 'user' })).rejects.toThrow('fetch failed')
    expect(fetchFn).toHaveBeenCalledTimes(1)
  })
  it('does not read or send an image before approval', async () => {
    const cli = new Command().option('--json').exitOverride()
    const fetchFn = vi.fn<typeof fetch>()
    registerSupplierCommands(cli, { fetch: fetchFn })
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('exit') })
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    try {
      await expect(cli.parseAsync(['supplier', 'image', 'not-a-file', '--json'], { from: 'user' })).rejects.toThrow('exit')
      expect(stderr).toHaveBeenCalledWith(expect.stringContaining('"confirmation_required"'))
      expect(exit).toHaveBeenCalledWith(2)
      expect(fetchFn).not.toHaveBeenCalled()
    } finally {
      stderr.mockRestore()
      exit.mockRestore()
    }
  })
})
