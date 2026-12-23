/**
 * Browser approval for a new API key: this process keeps a random secret, and haszno.com signs a link that describes the
 * request without the secret. After the owner approves there, only this process can collect the key. Works for people, for AI
 * agents without a terminal, and over SSH: the link may be opened on another device.
 */
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { resolveConnection } from './config.js'
import { HasznoApiError } from './error.js'
import type { HttpOptions } from './http.js'

export type KeyScope = 'read' | 'write'
export interface IssuedKey { token: string; scope: KeyScope; expiresAt: string; shopName: string }

export interface BrowserLoginOptions {
  apiUrl?: string
  /** Name shown on the API keys page. */
  name: string
  scope: KeyScope
  httpOpts?: HttpOptions
  /** Shows the link and the code to compare. */
  onPrompt: (prompt: { url: string; code: string }) => void
  /** Overridden in tests. */
  openUrl?: (url: string) => void
  pollMs?: number
  timeoutMs?: number
}

/** Best effort: no browser (server, SSH) is fine, the link is printed anyway. */
export function openInBrowser(url: string): void {
  if (process.env['HASZNO_NO_BROWSER']) return
  if (process.platform === 'linux' && !process.env['DISPLAY'] && !process.env['WAYLAND_DISPLAY']) return
  const [command, args]: [string, string[]] =
    process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
    : ['xdg-open', [url]]
  const child = spawn(command, args, { stdio: 'ignore', detached: true })
  child.on('error', () => {})
  child.unref()
}

export async function requestKeyInBrowser(options: BrowserLoginOptions): Promise<IssuedKey> {
  const { name, scope, httpOpts = {}, onPrompt, openUrl = openInBrowser, pollMs = 3_000, timeoutMs = 1_200_000 } = options
  const { baseUrl } = resolveConnection({ baseUrl: options.apiUrl }, process.env, () => ({}))
  const fetchFn = httpOpts.fetch ?? fetch
  const verifier = randomBytes(32).toString('base64url')

  const post = async (step: 'request' | 'poll', payload: object) => {
    const response = await fetchFn(`${baseUrl}/api/auth/terminal-key/${step}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ verifier, ...payload }),
      signal: AbortSignal.timeout(20_000),
    })
    const body = (await response.json().catch(() => null)) as Record<string, string> | null
    if (!response.ok || !body) throw new HasznoApiError(response.status, body?.['error'] ?? `HTTP ${response.status}`, body?.['code'])
    return { status: response.status, body }
  }
  // The server signs what it knows about this request; the approval page shows it to the owner.
  const { body: asked } = await post('request', { name, scope })
  if (!asked['request'] || !asked['path']?.startsWith('/app/')) throw new Error('Váratlan válasz érkezett a Hasznótól.')
  const url = `${baseUrl}${asked['path']}`
  /** A dropped connection or a server restart must not end the wait; a refusal (4xx) does. */
  let failures = 0
  const attempt = async (): Promise<IssuedKey | null> => {
    try {
      const { status, body } = await post('poll', { request: asked['request'] })
      failures = 0
      return status === 200 && body['token']?.startsWith('haszno_') ? (body as unknown as IssuedKey) : null
    } catch (err) {
      if (err instanceof HasznoApiError && err.status >= 400 && err.status < 500 && ![408, 429].includes(err.status)) throw err
      if (++failures >= 10) throw err
      return null
    }
  }

  const deadline = Date.now() + timeoutMs
  onPrompt({ url, code: asked['code'] ?? '' })
  openUrl(url)
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, pollMs))
    const key = await attempt()
    if (key) return key
  }
  throw new Error('Nem érkezett jóváhagyás. Futtasd újra a parancsot.')
}
