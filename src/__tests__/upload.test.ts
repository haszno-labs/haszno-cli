import { mkdtempSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Command } from 'commander'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { imageType, MAX_IMAGE_BYTES } from '../client/upload.js'
import { registerUploadCommand } from '../commands/upload.js'

const SECRET = 'S3cret-ticket_0123456789abcdefghijklmnopqrs'
const ID = '0b6f1c1e-3f1d-4c57-9a55-1c0f3a1f2b3c'
const PNG = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.from([0, 255, 13, 10, 0, 7])])
const dir = mkdtempSync(join(tmpdir(), 'haszno-upload-'))
const file = (name: string, bytes: Buffer | string) => {
  writeFileSync(join(dir, name), bytes)
  return join(dir, name)
}
const png = file('kep.jpg', PNG)

type Seen = { method?: string; url?: string; headers: IncomingHttpHeaders; body: Buffer }
type Reply = [status: number, body: unknown]
const servers: Server[] = []
afterEach(() => { for (const server of servers.splice(0)) server.close() })

/** A server that gives a ticket and takes the file. `ticket`: fields that differ in its answer; `file`: the answer to the bytes. */
async function standIn({ ticket = {}, asked, sent = [201, { id: 12, url: 'https://haszno.com/api/shop/images/12?k=a', path: '/api/shop/images/12?k=a' }] }:
  { ticket?: object | ((origin: string) => object); asked?: Reply; sent?: Reply | 'drop' } = {}) {
  const seen: Seen[] = []
  let origin = ''
  const server = createServer((req, res) => {
    const parts: Buffer[] = []
    req.on('data', (part: Buffer) => parts.push(part)).on('end', () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(parts) })
      const [status, body] = req.url === '/api/uploads' ? asked ?? [201, {
        uploadId: ID, method: 'POST', url: `${origin}/api/uploads/${ID}`, headers: { 'content-type': 'image/png', 'x-upload-ticket': SECRET }, size: PNG.length,
        curl: `curl -H 'x-upload-ticket: ${SECRET}'`, ...(typeof ticket === 'function' ? ticket(origin) : ticket),
      }] : sent === 'drop' ? [0, null] : sent
      if (!status) return void req.socket.destroy()
      res.writeHead(status, { 'content-type': 'application/json' }).end(typeof body === 'string' ? body : JSON.stringify(body))
    })
  })
  servers.push(server)
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return { origin, seen }
}

async function run(baseUrl: string, args: string[]) {
  let out = ''
  let err = ''
  let exit: number | undefined
  const spies = [
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => { out += String(chunk); return true }),
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => { err += String(chunk); return true }),
    vi.spyOn(process, 'exit').mockImplementation((code) => { exit ??= Number(code); throw new Error('exit') }),
  ]
  try {
    const program = new Command('haszno').option('--json').exitOverride()
    registerUploadCommand(program, { baseUrl, apiKey: 'haszno_test_fixture', retryDelayMs: 0, readConfig: () => ({}) })
    program.commands[0]!.exitOverride()
    await program.parseAsync(['upload', ...args], { from: 'user' }).catch((error: Error) => { if (exit === undefined) throw error })
  } finally {
    for (const spy of spies) spy.mockRestore()
  }
  expect(out + err).not.toContain(SECRET)
  return { out, err, exit }
}

describe('haszno upload', () => {
  it('asks for a ticket by the content of the file, and sends the raw bytes with their length', async () => {
    const { origin, seen } = await standIn()
    const { out, exit } = await run(origin, [png])
    expect(exit).toBeUndefined()
    expect(out).toMatch(/^Feltöltve: https:\/\/haszno\.com\/api\/shop\/images\/12\?k=a\n/)
    expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual(['POST /api/uploads', `POST /api/uploads/${ID}`])
    expect(JSON.parse(String(seen[0]!.body))).toEqual({ purpose: 'image', contentType: 'image/png', size: PNG.length })
    expect(seen[0]!.headers.authorization).toBe('Bearer haszno_test_fixture')
    expect(seen[1]!.body.equals(PNG)).toBe(true)
    expect(seen[1]!.headers).toMatchObject({ 'content-length': String(PNG.length), 'content-type': 'image/png', 'x-upload-ticket': SECRET })
    // The ticket is the sign-in: the key does not go along.
    expect(seen[1]!.headers.authorization).toBeUndefined()
  })

  it('prints the raw answer with --json, and takes a picture for a letter', async () => {
    const { origin, seen } = await standIn()
    const { out } = await run(origin, [png, '--purpose', 'mail_image', '--json'])
    expect(JSON.parse(out)).toEqual({ id: 12, url: 'https://haszno.com/api/shop/images/12?k=a', path: '/api/shop/images/12?k=a' })
    expect(JSON.parse(String(seen[0]!.body))).toMatchObject({ purpose: 'mail_image' })
    await expect(run(origin, [png, '--purpose', 'design'])).rejects.toMatchObject({ code: 'commander.invalidArgument' })
  })

  it.each<[string, (origin: string) => object]>([
    ['another host', () => ({ url: `https://gonosz.example/api/uploads/${ID}` })],
    ['another port', (o) => ({ url: `${o.replace(/\d+$/, '1')}/api/uploads/${ID}` })],
    ['the real host for a local server', () => ({ url: `https://haszno.com/api/uploads/${ID}` })],
    ['a name before the host', (o) => ({ url: `${o.replace('://', '://haszno.com@')}/api/uploads/${ID}` })],
    ['another path', (o) => ({ url: `${o}/api/uploads/../feedback` })],
    ['a longer path', (o) => ({ url: `${o}/api/uploads/${ID}/x` })],
    ['a query', (o) => ({ url: `${o}/api/uploads/${ID}?to=x` })],
    ['no address', () => ({ url: undefined })],
  ])('never sends the file to %s', async (_name, ticket) => {
    const { origin, seen } = await standIn({ ticket })
    const { exit, err, out } = await run(origin, [png, '--json'])
    expect([exit, out, seen.length]).toEqual([1, '', 1])
    expect(JSON.parse(err)).toMatchObject({ code: 'upload_address_refused', error: expect.stringContaining('A fájlt nem küldtük el') })
  })

  it('does not follow a redirect with the file, and refuses a ticket without a usable secret', async () => {
    const { origin, seen } = await standIn({ sent: [307, {}] })
    expect((await run(origin, [png])).exit).toBe(1)
    expect(seen).toHaveLength(2)
    for (const secret of [undefined, 7, `${SECRET}\r\nx: y`]) {
      const bad = await standIn({ ticket: { headers: { 'x-upload-ticket': secret } } })
      expect(await run(bad.origin, [png])).toMatchObject({ exit: 1, out: '' })
      expect(bad.seen).toHaveLength(1)
    }
  })

  it('refuses a wrong file before any call', async () => {
    const { origin, seen } = await standIn()
    const bad = [
      [file('oldal.html', '<h1>x</h1>'), 'nem feltölthető kép'], [file('hamis.png', 'nem kép'), 'nem feltölthető kép'], [file('ures.png', ''), 'Üres fájl'],
      [file('nagy.png', Buffer.concat([PNG, Buffer.alloc(MAX_IMAGE_BYTES)])), '4 MiB'], [join(dir, 'nincs.png'), 'Nincs ilyen fájl'], [dir, 'nem fájl'],
    ]
    for (const [path, said] of bad) expect(await run(origin, [path!])).toMatchObject({ exit: 2, out: '', err: expect.stringContaining(said!) })
    expect((await run(origin, [bad[0]![0]!])).err).toContain('haszno webshop own-designs upload')
    expect(seen).toEqual([])
  })

  it('says why the server refused, and never repeats the file', async () => {
    const full = await standIn({ asked: [409, { error: 'Elérted a 300 képes tárolási limitet.', code: 'image_limit' }] })
    expect((await run(full.origin, [png])).err).toMatch(/^Hiba: Elérted a 300 képes[\s\S]*Törölj/)
    const expired = await standIn({ sent: [401, { error: `Ez a feltöltési cím nem érvényes: ${SECRET}`, code: 'upload_ticket_invalid' }] })
    const refused = await run(expired.origin, [png])
    expect(refused.err).toContain('új feltöltési címet kér')
    expect(refused.err).not.toContain('haszno login')
    const lost = await standIn({ sent: 'drop' })
    expect((await run(lost.origin, [png])).err).toContain('bizonytalan')
    expect(lost.seen).toHaveLength(2)
    const broken = await standIn({ asked: [500, { error: 'Hiba' }] })
    expect((await run(broken.origin, [png])).err).not.toContain('bizonytalan')
    expect(broken.seen).toHaveLength(1)
    // An unreadable ticket is not quoted.
    const cut = await standIn({ asked: [201, `{"headers":{"x-upload-ticket":"${SECRET}",oops`] })
    expect((await run(cut.origin, [png, '--json'])).err).not.toContain(SECRET.slice(-6))
  })
})

it('knows a picture by its first bytes', () => {
  const latin = (text: string) => Buffer.from(text, 'latin1')
  const box = (...brands: string[]) => Buffer.concat([Buffer.from([0, 0, 0, 8 + brands.length * 4]), latin(`ftyp${brands.join('')}`)])
  for (const [bytes, type] of [
    [latin('\xff\xd8\xff\xe0'), 'image/jpeg'], [PNG, 'image/png'], [latin('GIF89a...'), 'image/gif'], [latin('RIFF\0\0\0\0WEBPVP8 '), 'image/webp'],
    [latin('II*\0'), 'image/tiff'], [latin('MM\0*'), 'image/tiff'], [box('avif', '\0\0\0\0', 'mif1'), 'image/avif'], [box('mif1', '\0\0\0\0', 'avif'), 'image/avif'],
    [box('heic', '\0\0\0\0', 'mif1'), undefined], [latin('RIFF\0\0\0\0WAVE'), undefined], [latin('<svg xmlns=""/>'), undefined], [latin('%PDF-1.7'), undefined], [latin('x'), undefined],
  ] as const) expect(imageType(bytes)).toBe(type)
})
