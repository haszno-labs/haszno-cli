/**
 * Admin token resolution and storage for `haszno admin …`.
 *
 * Admin tokens are separate from normal shop tokens — they start with
 * "haszno_adm_" and authorize access to /api/support/admin/*.
 *
 * Resolution order (highest first):
 *   1. --admin-token flag (passed explicitly)
 *   2. HASZNO_ADMIN_TOKEN environment variable
 *   3. adminToken in ~/.config/haszno/config.json
 *
 * To configure: `haszno admin login --token -`
 * which validates then writes adminToken to the config file.
 */
import { readFileSync, writeFileSync, mkdirSync, chmodSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, dirname } from 'node:path'
import { sameOrigin } from './config.js'

export const CONFIG_PATH = join(homedir(), '.config', 'haszno', 'config.json')
export const DEFAULT_BASE_URL = 'https://haszno.com'
export const ADMIN_TOKEN_PREFIX = 'haszno_adm_'
export const ADMIN_API_BASE = '/api/support/admin'

/** Mask a token for safe display: haszno_adm_…last4 */
export function maskAdminToken(token: string): string {
  if (token.length <= 8) return token.slice(0, 4) + '…'
  return `${ADMIN_TOKEN_PREFIX}…${token.slice(-4)}`
}

/** Returns true when `token` looks like an admin token. */
export function isAdminToken(token: string | undefined): boolean {
  return !!token?.startsWith(ADMIN_TOKEN_PREFIX)
}

/** Raw config object (all keys, including custom ones). */
function readConfigObject(path = CONFIG_PATH, forWrite = false): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf-8'))
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
    throw new Error('Invalid config shape')
  } catch (error) {
    if (forWrite && (error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new Error('A konfiguráció nem olvasható vagy érvénytelen; a fájl nem módosult.')
    }
  }
  return {}
}

/** Write an object back to the config file (chmod 600). */
function writeConfigObject(path: string, obj: Record<string, unknown>): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  writeFileSync(path, JSON.stringify(obj, null, 2) + '\n', { mode: 0o600 })
  chmodSync(path, 0o600)
}

export interface AdminConnection {
  baseUrl: string
  adminToken: string
}

export interface ResolveAdminOpts {
  /** From --admin-token flag */
  adminToken?: string
  /** From --api-url flag */
  baseUrl?: string
  /** Override process.env for tests */
  env?: NodeJS.ProcessEnv
  /** Override config reader for tests */
  readConfig?: () => Record<string, unknown>
}

/**
 * Resolve admin token + base URL.
 * Returns null when no admin token is found anywhere.
 */
export function resolveAdminConnection(opts: ResolveAdminOpts = {}): AdminConnection | null {
  const env = opts.env ?? process.env
  const readConfig = opts.readConfig ?? readConfigObject

  // 1. explicit flag
  let adminToken = opts.adminToken
  // 2. environment
  if (!adminToken) adminToken = env['HASZNO_ADMIN_TOKEN']
  // 3. config file
  let fromFile = false
  let savedFor: string | undefined
  if (!adminToken) {
    const cfg = readConfig()
    if (typeof cfg['adminToken'] === 'string') {
      adminToken = cfg['adminToken']
      fromFile = true
      const url = cfg['adminApiUrl'] ?? cfg['apiUrl']
      if (typeof url === 'string') savedFor = url
    }
  }

  if (!adminToken) return null

  // Base URL: same resolution as the normal CLI
  let baseUrl = opts.baseUrl ?? env['HASZNO_API_URL'] ?? env['ARFUTAR_API_URL']
  if (!baseUrl) {
    const cfg = readConfig()
    const url = (fromFile ? cfg['adminApiUrl'] : undefined) ?? cfg['apiUrl']
    if (typeof url === 'string') baseUrl = url
  }
  baseUrl = (baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '')

  // A saved token goes only to the server it was saved for, never to one named by a flag or the environment.
  if (fromFile && !sameOrigin(baseUrl, savedFor)) return null

  return { baseUrl, adminToken }
}

/** Persist the admin token (and the server that accepted it) into ~/.config/haszno/config.json. */
export function saveAdminToken(token: string, path = CONFIG_PATH, baseUrl?: string): void {
  const obj = readConfigObject(path, true)
  obj['adminToken'] = token
  if (baseUrl) obj['adminApiUrl'] = baseUrl
  else delete obj['adminApiUrl']
  writeConfigObject(path, obj)
}

/** Remove the admin token from ~/.config/haszno/config.json. */
export function removeAdminToken(path = CONFIG_PATH): boolean {
  const obj = readConfigObject(path, true)
  if (!('adminToken' in obj)) return false
  delete obj['adminToken']
  delete obj['adminApiUrl']
  writeConfigObject(path, obj)
  return true
}
