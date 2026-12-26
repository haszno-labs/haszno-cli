import { afterEach, describe, expect, it, vi } from 'vitest'
import { get, post, del, type HttpOptions } from '../client/http.js'
import { callMcpTool } from '../client/mcp.js'
import { uploadShopImage } from '../client/shop.js'

const UNCERTAIN = /bizonytalan.*olvasással ellenőrizd/

function setup(...answers: Array<Response | Error>) {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => {
    const next = answers.shift() ?? new Response('{}')
    if (next instanceof Error) throw next
    return next
  })
  const opts: HttpOptions = { baseUrl: 'https://haszno.example', apiKey: 'haszno_test_x', fetch, retryDelayMs: 0, readConfig: () => ({}) }
  return { fetch, opts }
}
const fail = (status: number, headers?: Record<string, string>) =>
  Response.json({ error: 'Szerverhiba.' }, { status, headers })
const timeout = () => Object.assign(new Error('aborted'), { name: 'AbortError' })

afterEach(() => {
  vi.useRealTimers()
})

describe('reads are repeated', () => {
  it.each([['network error', new TypeError('fetch failed')], ['timeout', timeout()], ['5xx', fail(503)], ['429', fail(429)]])(
    'GET after a %s', async (_name, first) => {
      const { fetch, opts } = setup(first, Response.json({ ok: true }))
      await expect(get('/x', opts)).resolves.toEqual({ ok: true })
      expect(fetch).toHaveBeenCalledTimes(2)
    })

  it('does not call a failed read uncertain', async () => {
    const { opts } = setup(fail(500), fail(500), fail(500))
    await expect(get('/x', opts)).rejects.toMatchObject({ status: 500, message: 'Szerverhiba.' })
  })
})

describe('writes are not repeated when they may have run', () => {
  it.each([['network error', new TypeError('fetch failed')], ['timeout', timeout()], ['500', fail(500)], ['503', fail(503)]])(
    'POST and DELETE after a %s', async (_name, first) => {
      for (const send of [(o: HttpOptions) => post('/x', {}, o), (o: HttpOptions) => del('/x', o)]) {
        const { fetch, opts } = setup(first instanceof Response ? first.clone() : first)
        await expect(send(opts)).rejects.toThrow(UNCERTAIN)
        expect(fetch).toHaveBeenCalledTimes(1)
      }
    })

  it('keeps the timeout name of the cause', async () => {
    const { opts } = setup(timeout())
    await expect(post('/x', {}, opts)).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('warns when the answer of an accepted write cannot be read', async () => {
    const { opts } = setup(new Response('<html>', { status: 200 }))
    await expect(post('/x', {}, opts)).rejects.toThrow(UNCERTAIN)
  })

  it('does not call a refused write uncertain', async () => {
    const { opts } = setup(fail(400))
    await expect(post('/x', {}, opts)).rejects.toMatchObject({ message: 'Szerverhiba.' })
  })

  it('repeats a write refused with 429', async () => {
    const { fetch, opts } = setup(fail(429), Response.json({ ok: true }))
    await expect(post('/x', {}, opts)).resolves.toEqual({ ok: true })
    expect(fetch).toHaveBeenCalledTimes(2)
  })
})

it.each([['2', 2000], ['120', 10_000]])('waits for Retry-After %s, at most 10 s', async (header, waited) => {
  vi.useFakeTimers()
  const { fetch, opts } = setup(fail(429, { 'retry-after': header }), Response.json({ ok: true }))
  const answer = post('/x', {}, opts)
  await vi.advanceTimersByTimeAsync(waited - 1)
  expect(fetch).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(1)
  await expect(answer).resolves.toEqual({ ok: true })
})

it('marks a lost MCP write and image upload as uncertain, but not an MCP read', async () => {
  const lost = () => new TypeError('fetch failed')
  await expect(callMcpTool('haszno_webshop_publish', {}, setup(lost()).opts)).rejects.toThrow(UNCERTAIN)
  await expect(callMcpTool('haszno_webshop_publish', {}, setup(fail(502)).opts)).rejects.toThrow(UNCERTAIN)
  await expect(callMcpTool('haszno_webshop_list', {}, setup(lost(), lost(), lost()).opts)).rejects.toThrow(/^fetch failed$/)
  await expect(uploadShopImage(new URL(import.meta.url).pathname, setup(lost()).opts)).rejects.toThrow(UNCERTAIN)
})

describe('reads of the MCP server are repeated too', () => {
  const answer = () => Response.json({ result: { content: [{ type: 'text', text: '[]' }] } })

  it.each([['network error', new TypeError('fetch failed')], ['503', fail(503)], ['429', fail(429, { 'retry-after': '0' })]])('after a %s', async (_name, first) => {
    const { fetch, opts } = setup(first, answer())
    await expect(callMcpTool('haszno_list_shop_connections', {}, opts)).resolves.toBe('[]')
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('but no write, no read that starts work, and nothing after a timeout', async () => {
    for (const [tool, first] of [
      ['haszno_webshop_publish', fail(503)], ['haszno_store_preview_text_batch', fail(503)], ['haszno_site_topic', fail(503)],
      ['haszno_list_shop_connections', Object.assign(new Error('late'), { name: 'TimeoutError' })],
    ] as const) {
      const { fetch, opts } = setup(first, answer())
      await expect(callMcpTool(tool, {}, opts)).rejects.toThrow()
      expect(fetch, tool).toHaveBeenCalledTimes(1)
    }
  })
})

it('says plainly that an answer is no JSON', async () => {
  const page = () => new Response('<html>', { status: 200 })
  await expect(get('/x', setup(page()).opts)).rejects.toMatchObject({ code: 'invalid_response', message: expect.stringContaining('nem JSON') })
  await expect(callMcpTool('haszno_webshop_list', {}, setup(page()).opts)).rejects.toMatchObject({ code: 'invalid_response' })
  await expect(callMcpTool('haszno_webshop_list', {}, setup(Response.json({})).opts)).rejects.toMatchObject({ code: 'invalid_response' })
})
