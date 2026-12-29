/**
 * Low-level fetch wrapper — the ONLY place HTTP calls happen in the client.
 *
 * Authentication is dual-mode:
 *   - Shop API token (starts with "haszno_"): Authorization: Bearer <token>
 *   - Non-prefixed key: x-api-key header (unchanged legacy behaviour).
 *   - HTTP Basic ("user:password"): Authorization: Basic <base64> (unchanged).
 *
 * URL and credentials are resolved by resolveConnection() — the precedence is:
 *   flags → HASZNO_API_TOKEN (new) → HASZNO_API_KEY / HASZNO_BASIC → ARFUTAR_*
 *   → config file from `haszno login`.
 * Never logs or exposes credentials.
 * GET/HEAD: retries network errors, timeouts, 5xx and 429 with exponential back-off (max 3 attempts).
 * Writes: retried only on 429 (the server refused them); a lost answer or a 5xx may have been carried out.
 * A write with an Idempotency-Key is retried like a read. A spent daily allowance is never retried.
 */
import { DAILY_LIMIT_CODES, docsUrl, HasznoApiError, invalidResponse, isReadMethod, lostWriteError, NetworkError, uncertainWrite } from './error.js'
import { type Connection, type HasznoConfig, resolveConnection } from './config.js'
import { currentToolName } from './tool-context.js'
import { assertSecureUrl } from './secure-url.js'
import { CLI_VERSION } from './version.js'

/** Prefix that server-issued shop API tokens always carry. */
export const SHOP_TOKEN_PREFIX = 'haszno_'

/** Returns true when `key` is a server-issued shop API token. */
export function isShopToken(key: string | undefined): key is string {
  return !!key?.startsWith(SHOP_TOKEN_PREFIX)
}

export interface HttpOptions {
  baseUrl?: string
  apiKey?: string
  basicAuth?: string
  /** fetch implementation; defaults to global fetch */
  fetch?: typeof fetch
  /** initial retry delay ms (doubles each attempt) */
  retryDelayMs?: number
  /** max retry attempts */
  maxRetries?: number
  /** Set to false to send the request exactly once. */
  retry?: false
  /** Sent as Idempotency-Key: the server answers a repeated write without carrying it out again. */
  idempotencyKey?: string
  /** A preview sent as a write: like a read it may be repeated, and a lost answer leaves nothing uncertain. */
  changesNothing?: true
  /** Leaves out the key and the command name: for public routes that must not know who is asking. */
  anonymous?: boolean
  /** request timeout ms */
  timeoutMs?: number
  /** The answer is a file: resolves to a Buffer instead of parsed JSON. */
  bytes?: true
  /** config-file reader; defaults to ~/.config/haszno/config.json (override in tests) */
  readConfig?: () => HasznoConfig
}

export function buildAuthHeader(conn: Connection): Record<string, string> {
  // Never print credentials.
  if (conn.apiKey) {
    // Shop API token → Bearer; any other key → x-api-key (legacy behaviour unchanged).
    if (isShopToken(conn.apiKey)) return { Authorization: `Bearer ${conn.apiKey}` }
    return { 'x-api-key': conn.apiKey }
  }
  if (conn.basicAuth) {
    const encoded = Buffer.from(conn.basicAuth).toString('base64')
    return { Authorization: `Basic ${encoded}` }
  }
  return {}
}

/** Longest Retry-After the client waits for. */
export const MAX_RETRY_AFTER_MS = 10_000

/** Retry-After as seconds or an HTTP date, capped. */
export function retryAfterMs(response: Response): number | undefined {
  const value = response.headers.get('retry-after')?.trim()
  if (!value) return undefined
  const ms = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now()
  return Number.isFinite(ms) ? Math.max(ms, 0) : undefined
}

async function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

export async function request<T>(
  method: string,
  path: string,
  body: unknown,
  opts: HttpOptions,
): Promise<T> {
  // Flags > environment (HASZNO_API_TOKEN/KEY/BASIC) > config file (see ./config.ts)
  const conn = resolveConnection(opts, process.env, opts.readConfig)
  const url = `${conn.baseUrl}${path}`
  assertSecureUrl(url)
  const fetchFn = opts.fetch ?? fetch

  const maxRetries = opts.retry === false ? 1 : (opts.maxRetries ?? 3)
  const retryDelayMs = opts.retryDelayMs ?? 500
  const timeoutMs = opts.timeoutMs ?? 30_000

  const toolName = opts.anonymous ? undefined : currentToolName()
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'Accept': opts.bytes ? '*/*' : 'application/json',
    'User-Agent': `haszno-cli/${CLI_VERSION}`,
    ...(opts.anonymous ? {} : buildAuthHeader(conn)),
    ...(toolName ? { 'X-Haszno-Tool': toolName } : {}),
    ...(opts.idempotencyKey ? { 'Idempotency-Key': opts.idempotencyKey } : {}),
  }

  const read = isReadMethod(method) || opts.changesNothing === true
  const repeatable = read || opts.idempotencyKey !== undefined
  let lastError: unknown
  let retryAfter: number | undefined
  /** An attempt of this write whose outcome nobody knows. */
  let uncertain = false
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    if (attempt > 0) await sleep(retryAfter ?? retryDelayMs * Math.pow(2, attempt - 1))
    retryAfter = undefined

    let response: Response
    try {
      response = await fetchFn(url, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        redirect: 'error',
        // Unlike a timer cleared when the headers arrive, this also covers reading the body.
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (err) {
      if (!repeatable) throw lostWriteError(err)
      lastError = err
      uncertain = !read
      // Network errors (not HTTP errors) are retried
      continue
    }

    if (!response.ok) {
      let message = `HTTP ${response.status}`
      let code: string | undefined
      let requestId: string | undefined
      let docs: string | undefined
      let documentId: number | undefined
      let approvalRequest: unknown
      try {
        // Read once: the code decides about a retry and the same body gives the error message.
        const json = (await response.json()) as { error?: string; message?: string; code?: string; requestId?: string; docs?: unknown; documentId?: unknown; request?: unknown }
        docs = docsUrl(json.docs)
        // The Data API (/api/data/v1) answers with `message`, every other route with `error`.
        message = json.error || json.message || message
        if (json.code) code = json.code
        if (code === 'credit_limit_needs_owner') approvalRequest = json.request
        if (json.requestId) requestId = json.requestId
        if (Number.isSafeInteger(json.documentId)) documentId = json.documentId as number
      } catch {
        // ignore parse errors — keep generic message
      }
      // 429 was refused, so any method may be sent again; a 5xx only repeats a read.
      const again = response.status === 429
        ? !DAILY_LIMIT_CODES.includes(code ?? '')
        : (repeatable && response.status >= 500) || code === 'idempotency_in_progress'
      if (again && attempt < maxRetries - 1) {
        const asked = retryAfterMs(response)
        retryAfter = asked === undefined ? undefined : Math.min(asked, MAX_RETRY_AFTER_MS)
        lastError = new HasznoApiError(response.status, message, code, requestId, docs)
        if (!read && response.status !== 429) uncertain = true
        continue
      }
      // Fall back to X-Request-Id response header if not in body
      if (!requestId) {
        const hdr = response.headers.get('x-request-id')
        if (hdr) requestId = hdr
      }
      if (!read && response.status >= 500) message = uncertainWrite(message)
      const error = new HasznoApiError(response.status, message, code, requestId, docs)
      if (approvalRequest !== undefined) error.approvalRequest = approvalRequest
      error.retryAfterMs = retryAfterMs(response)
      error.documentId = documentId
      if (uncertain) error.mayHaveRun = true
      throw error
    }

    // 204 or empty body
    try {
      if (opts.bytes) return Buffer.from(await response.arrayBuffer()) as T
      const text = await response.text()
      if (!text) return undefined as unknown as T
      return JSON.parse(text) as T
    } catch (err) {
      if (read && err instanceof SyntaxError) throw invalidResponse(err)
      if (!repeatable || (!read && attempt >= maxRetries - 1)) throw lostWriteError(err)
      lastError = err
      uncertain = !read
    }
  }

  if (lastError instanceof HasznoApiError) throw lastError
  if (!read) throw lostWriteError(lastError)
  throw new NetworkError(lastError, maxRetries)
}

export function get<T>(path: string, opts: HttpOptions): Promise<T> {
  return request<T>('GET', path, undefined, opts)
}

export function getFile(path: string, opts: HttpOptions): Promise<Buffer> {
  return request<Buffer>('GET', path, undefined, { ...opts, bytes: true })
}

export function post<T>(path: string, body: unknown, opts: HttpOptions): Promise<T> {
  return request<T>('POST', path, body, opts)
}

export function put<T>(path: string, body: unknown, opts: HttpOptions): Promise<T> {
  return request<T>('PUT', path, body, opts)
}

export function patch<T>(path: string, body: unknown, opts: HttpOptions): Promise<T> {
  return request<T>('PATCH', path, body, opts)
}

export function del<T>(path: string, opts: HttpOptions): Promise<T> {
  return request<T>('DELETE', path, undefined, opts)
}
