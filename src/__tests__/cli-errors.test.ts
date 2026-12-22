import { afterEach, expect, it, vi } from 'vitest'
import { Command } from 'commander'
import { HasznoApiError } from '../client/error.js'
import { get } from '../client/http.js'
import { captureCliErrors, configureCliErrors, configureCommandErrors, failCli, writeCliError } from '../client/cli-error.js'

afterEach(() => {
  configureCliErrors(() => false, [])
  vi.restoreAllMocks()
})

it('writes one JSON stderr line with HTTP metadata and without credentials', () => {
  configureCliErrors(() => true, ['legacy-secret'])
  const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
  const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
  writeCliError(new HasznoApiError(403, 'legacy-secret and haszno_live_example', 'forbidden', 'req-test'))

  expect(stderr).toHaveBeenCalledTimes(1)
  const value = String(stderr.mock.calls[0]?.[0])
  expect(JSON.parse(value)).toMatchObject({
    error: '[kitakarva] and [kitakarva]', code: 'forbidden', status: 403, requestId: 'req-test',
  })
  expect(stdout).not.toHaveBeenCalled()
})

it('preserves the requested validation exit code', () => {
  const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
  const exit = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('exit') })
  expect(() => failCli('Invalid flag', 2, { json: true })).toThrow('exit')
  expect(exit).toHaveBeenCalledWith(2)
  expect(JSON.parse(String(stderr.mock.calls[0]?.[0]))).toEqual({ error: 'Invalid flag', code: 'invalid_input' })
})

it('redacts an echoed short password without mangling words or machine-readable codes', () => {
  configureCliErrors(() => true, ['e', 'a:b'])
  const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
  writeCliError(new HasznoApiError(401, 'Rejected "e" and a:b', 'unauthenticated', 'request-e2'))
  expect(JSON.parse(String(stderr.mock.calls[0]?.[0]))).toMatchObject({
    error: 'Rejected "[kitakarva]" and [kitakarva]',
    code: 'unauthenticated', requestId: 'request-e2',
  })
})

it('applies structured parser errors to manually attached commands', async () => {
  const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
  const child = new Command('child').exitOverride().action(() => {})
  const program = new Command().option('--json').addCommand(child)
  configureCommandErrors(program, () => true)
  await expect(program.parseAsync(['child', '--unknown', '--json'], { from: 'user' }))
    .rejects.toMatchObject({ code: 'commander.unknownOption', exitCode: 1 })
  expect(stderr).toHaveBeenCalledTimes(1)
  expect(JSON.parse(String(stderr.mock.calls[0]?.[0]))).toMatchObject({ code: 'invalid_input' })
})

it('redacts a reflected admin token without needing the token in global configuration', () => {
  const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
  writeCliError('Rejected haszno_adm_fakeToken123', { json: true })
  expect(JSON.parse(String(stderr.mock.calls[0]?.[0]))).toMatchObject({ error: 'Rejected [kitakarva]' })
})

const DOCS = 'https://docs.haszno.com/hu/errors.html#code-not-found'
const written = (stderr: { mock: { calls: unknown[][] } }) => stderr.mock.calls.map(([v]) => String(v)).join('')

it('shows the docs link in human and JSON output and in captured errors', async () => {
  const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
  const error = new HasznoApiError(404, 'Nincs ilyen.', 'not_found', undefined, DOCS)
  writeCliError(error, { json: false })
  expect(written(stderr)).toContain(`\n  Dokumentáció: ${DOCS}\n`)
  stderr.mockClear()
  writeCliError(error, { json: true })
  expect(JSON.parse(written(stderr))).toMatchObject({ docs: DOCS })
  await expect(captureCliErrors(async () => writeCliError(error))).rejects.toMatchObject({ docs: DOCS })
})

it.each(['https://evil.example/x', 'http://docs.haszno.com/x', 'https://docs.haszno.com.evil.example/x', 'https://docs.haszno.com/a\u001b[2J', 7])(
  'takes the docs link of an API answer only from the docs host: %s', async (docs) => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ error: 'x', docs }, { status: 404 }))
    const error = await get('/x', { baseUrl: 'https://haszno.example', fetch, readConfig: () => ({}) }).catch((e: unknown) => e)
    expect(error).toMatchObject({ status: 404, docs: undefined })
  })

it('reads a trusted docs link from the API answer', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ error: 'x', docs: DOCS }, { status: 404 }))
  await expect(get('/x', { baseUrl: 'https://haszno.example', fetch, readConfig: () => ({}) })).rejects.toMatchObject({ docs: DOCS })
})

it.each([
  [409, 'conflict', 'Duplikált nonce: ez a kérés már be lett küldve.', /randomUUID/],
  [409, 'conflict', 'A vázlatot más mentette.', /Olvasd be újra/],
  [422, 'unprocessable', 'Az ár az ár-minimum alatt van.', /árszintet/],
  [422, undefined, 'Ilyen nevű repó már van.', /szabályba ütközik/],
])('names a cause for %s only when the message does: %s %s', (status, code, message, hint) => {
  const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
  writeCliError(new HasznoApiError(status, message, code), { json: true })
  expect(JSON.parse(written(stderr)).hint).toMatch(hint)
})
