import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { embedPictures } from '../commands/page-embed.js'

const PNG = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.alloc(20)])
const data = `data:image/png;base64,${PNG.toString('base64')}`
const base = mkdtempSync(join(tmpdir(), 'haszno-embed-'))
const dir = join(base, 'oldal')
mkdirSync(join(dir, 'k'), { recursive: true })
writeFileSync(join(dir, 'k', 'a b.png'), PNG)
writeFileSync(join(dir, 'titok.png'), 'jelszó')
writeFileSync(join(base, 'kint.png'), PNG)
symlinkSync(join(base, 'kint.png'), join(dir, 'link.png'))
const source = join(dir, 'x.html')
const embed = (name: string, max = 10_000, from = source) => embedPictures(`<img src="${name}">`, [name], from, max)

afterEach(() => vi.unstubAllGlobals())

describe('embedPictures', () => {
  it('puts a picture of the folder into the page, in every place', async () => {
    expect(await embedPictures(`<img src="k/a%20b.png"><img src='k/a%20b.png'>`, ['k/a%20b.png'], source, 10_000)).toBe(`<img src="${data}"><img src="${data}">`)
  })

  it('leaves out what is outside the folder, no picture, missing, too big or on another site', async () => {
    const fetched = vi.fn()
    vi.stubGlobal('fetch', fetched)
    for (const name of ['../kint.png', 'link.png', 'titok.png', 'nincs.png', '/etc/passwd', 'file:///etc/passwd', 'https://example.com/a.png', 'https://haszno.com.example.com/a.png', '%E0%A4%A']) {
      expect(await embed(name), name).toBe(`<img src="${name}">`)
    }
    expect(await embed('k/a b.png', 40)).toBe('<img src="k/a b.png">')
    expect(await embed('k/a b.png', 10_000, '-')).toBe('<img src="k/a b.png">')
    expect(fetched).not.toHaveBeenCalled()
  })

  it('takes a picture of haszno.com, and keeps the address when it does not answer', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(PNG)))
    expect(await embed('https://haszno.com/brand/level/logo.png')).toBe(`<img src="${data}">`)
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('x') }))
    expect(await embed('https://haszno.com/brand/level/logo.png')).toContain('https://haszno.com')
  })
})
