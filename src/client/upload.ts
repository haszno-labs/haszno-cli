/**
 * Sends one file to Haszno: a ticket for exactly this file first, then its raw bytes to the address in the ticket.
 *
 * The ticket's secret goes into one header of one request and nowhere else: no answer, error or log has it. The file goes
 * only to the server the CLI is set up for, whatever address the ticket names.
 */
import { resolveConnection } from './config.js'
import { CodedError, HasznoApiError, invalidResponse, lostWriteError, uncertainWrite } from './error.js'
import { type HttpOptions, post } from './http.js'
import { assertSecureUrl } from './secure-url.js'
import { CLI_VERSION } from './version.js'

export const UPLOAD_PURPOSES = ['image', 'mail_image'] as const
export type UploadPurpose = (typeof UPLOAD_PURPOSES)[number]
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024

const TICKET_PATH = /^\/api\/uploads\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
/** A header value that fetch does not take would come back in its error message. */
const SECRET = /^[\w-]{20,200}$/

export interface Uploaded { id: string | number; url: string; path?: string }

/** The type of a picture by its first bytes, or undefined. The name of a file says nothing sure. */
export function imageType(bytes: Buffer): string | undefined {
  const text = (from: number, to: number) => bytes.toString('latin1', from, to)
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (text(0, 8) === '\x89PNG\r\n\x1a\n') return 'image/png'
  if (/^GIF8[79]a$/.test(text(0, 6))) return 'image/gif'
  if (text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') return 'image/webp'
  if (text(0, 4) === 'II*\0' || text(0, 4) === 'MM\0*') return 'image/tiff'
  if (text(4, 8) === 'ftyp') {
    // The main brand, then after four bytes of version the ones it is compatible with.
    const brands = text(8, Math.min(bytes.readUInt32BE(0), 256)).match(/.{4}/gs) ?? []
    if (brands.some((brand, i) => i !== 1 && (brand === 'avif' || brand === 'avis'))) return 'image/avif'
  }
  return undefined
}

/** The address of the ticket, only when it is this very server's upload address. */
function uploadAddress(value: unknown, baseUrl: string): string {
  let url: URL | undefined
  try {
    url = new URL(String(value))
  } catch { /* refused below */ }
  if (!url || url.origin !== new URL(baseUrl).origin || url.href !== url.origin + url.pathname || !TICKET_PATH.test(url.pathname)) {
    const host = url?.host ? ` (${url.host})` : ''
    throw new CodedError(`A szerver más címre küldené a fájlt${host}, nem a beállított Haszno-szerverre. A fájlt nem küldtük el.`, 'upload_address_refused')
  }
  assertSecureUrl(url.href)
  return url.href
}

interface Ticket { url?: unknown; headers?: Record<string, unknown> }

export async function uploadImage(bytes: Buffer, contentType: string, purpose: UploadPurpose, opts: HttpOptions): Promise<Uploaded> {
  const { baseUrl } = resolveConnection(opts, process.env, opts.readConfig)
  // No file has left yet, so a lost answer leaves nothing uncertain; asked once, because the tickets of an hour are counted.
  const ticket = await post<Ticket>('/api/uploads', { purpose, contentType, size: bytes.length }, { ...opts, changesNothing: true, retry: false })
  const url = uploadAddress(ticket?.url, baseUrl)
  const secret = ticket.headers?.['x-upload-ticket']
  if (typeof secret !== 'string' || !SECRET.test(secret)) throw invalidResponse()
  const hidden = (text: string) => text.replaceAll(secret, '[kitakarva]')

  let response: Response
  let text: string
  try {
    // Once: the address takes one file. No key is sent along, the ticket is the sign-in. fetch sets Content-Length from the bytes.
    response = await (opts.fetch ?? fetch)(url, {
      method: 'POST',
      headers: { 'Content-Type': contentType, Accept: 'application/json', 'User-Agent': `haszno-cli/${CLI_VERSION}`, 'x-upload-ticket': secret },
      body: bytes,
      redirect: 'error',
      signal: AbortSignal.timeout(opts.timeoutMs ?? 120_000),
    })
    text = await response.text()
  } catch (error) {
    throw lostWriteError(error)
  }
  let answer: Partial<Uploaded> & { error?: unknown; code?: unknown; requestId?: unknown } = {}
  try {
    answer = (JSON.parse(text) ?? {}) as typeof answer
  } catch { /* judged by the status below */ }
  if (!response.ok) {
    const message = hidden(typeof answer.error === 'string' ? answer.error : `HTTP ${response.status}`)
    throw new HasznoApiError(response.status, response.status >= 500 ? uncertainWrite(message) : message, typeof answer.code === 'string' ? hidden(answer.code) : undefined,
      typeof answer.requestId === 'string' ? hidden(answer.requestId) : response.headers.get('x-request-id') ?? undefined)
  }
  if (typeof answer.url !== 'string' || hidden(text) !== text) throw lostWriteError(invalidResponse())
  return answer as Uploaded
}
