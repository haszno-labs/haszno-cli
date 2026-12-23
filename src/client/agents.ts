/**
 * The `haszno` MCP entry in the user configuration of local coding agents (Claude Code, Codex, Cursor).
 *
 * The entry points to the hosted MCP server (`<api-url>/api/mcp`) with the shop token. Every write makes a
 * backup first; the token is never part of a returned description.
 */
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { redactSecrets } from './cli-error.js'

export type AgentId = 'claude' | 'codex' | 'cursor'
export interface Agent { id: AgentId; name: string; configPath: string }
export interface AgentEnv { home?: string; env?: NodeJS.ProcessEnv }
export interface EntryState { status: 'missing' | 'ok' | 'wrong' | 'unreadable'; reason?: string
  /** The address of an existing entry that points somewhere else. */
  otherUrl?: string
}

const HIDDEN = 'Bearer [kitakarva]'

export function detectAgents({ home = homedir(), env = process.env }: AgentEnv = {}): Agent[] {
  const claudeDir = env['CLAUDE_CONFIG_DIR']
  const codexDir = env['CODEX_HOME'] || join(home, '.codex')
  const cursorDir = join(home, '.cursor')
  const all: Array<Agent & { found: boolean }> = [
    {
      id: 'claude', name: 'Claude Code', configPath: join(claudeDir || home, '.claude.json'),
      found: existsSync(join(claudeDir || home, '.claude.json')) || existsSync(claudeDir || join(home, '.claude')),
    },
    { id: 'codex', name: 'Codex', configPath: join(codexDir, 'config.toml'), found: existsSync(codexDir) },
    { id: 'cursor', name: 'Cursor', configPath: join(cursorDir, 'mcp.json'), found: existsSync(cursorDir) },
  ]
  return all.filter((a) => a.found).map(({ id, name, configPath }) => ({ id, name, configPath }))
}

export const mcpUrl = (baseUrl: string): string => `${baseUrl.replace(/\/+$/, '')}/api/mcp`

/** The token is only ever written next to an https address (or a local development server). */
export function safeMcpUrl(url: string): boolean {
  try {
    const u = new URL(url)
    return u.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)
  } catch {
    return false
  }
}

const jsonEntry = (agent: Agent, url: string, authorization: string) => ({
  ...(agent.id === 'claude' ? { type: 'http' } : {}),
  url,
  headers: { Authorization: authorization },
})

const tomlEntry = (url: string, authorization: string) =>
  `[mcp_servers.haszno]\nurl = ${JSON.stringify(url)}\nhttp_headers = { "Authorization" = ${JSON.stringify(authorization)} }\n`

/** What would be written, with the token hidden. */
export function previewEntry(agent: Agent, url: string): string {
  return agent.id === 'codex'
    ? tomlEntry(url, HIDDEN).trimEnd()
    : `mcpServers.haszno = ${JSON.stringify(jsonEntry(agent, url, HIDDEN))}`
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

function read(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

function parseJson(text: string | undefined): { root: Record<string, unknown>; servers: Record<string, unknown> } {
  const root: unknown = text?.trim() ? JSON.parse(text) : {}
  if (!isObject(root)) throw new Error('not an object')
  const servers = root['mcpServers'] ?? {}
  if (!isObject(servers)) throw new Error('mcpServers is not an object')
  return { root, servers }
}

/** The path a write really changes: a symlinked config (dotfiles) is followed, so the user sees where the token goes. */
export function describePath(path: string): string {
  try {
    const target = realpathSync(path)
    return lstatSync(path).isSymbolicLink() ? `${path} → ${target}` : path
  } catch {
    return path
  }
}

/** An address from a config file without its query, user name or token. */
function shownUrl(value: string): string {
  try {
    const u = new URL(value)
    return redactSecrets(u.origin + u.pathname)
  } catch {
    return 'érvénytelen cím'
  }
}

const isSymlink = (path: string): boolean => {
  try {
    return lstatSync(path).isSymbolicLink()
  } catch {
    return false
  }
}

/** A table header line; quoted keys may contain brackets. */
const TABLE = /^\s*\[\[?\s*((?:"(?:\\.|[^"\\])*"|'[^']*'|[^\[\]"'#])+?)\s*\]\]?\s*(#.*)?\r?$/
const HASZNO_TABLE = /^mcp_servers\.haszno(\.|$)/
/** `"mcp_servers" . haszno` → `mcp_servers.haszno` */
const plainKey = (header: string) => header.replace(/(["'])([\w-]+)\1/g, '$2').replace(/\s*\.\s*/g, '.')

/** Splits a Codex config into the `haszno` tables and the rest, without a TOML parser. */
function splitToml(text: string): { own: string[]; rest: string[]; inline: boolean } {
  const own: string[] = []
  const rest: string[] = []
  let table = ''
  let inline = false
  let quote = '' // the open multi-line string, whose lines are never headers or keys
  for (const line of text.split('\n')) {
    const inString = quote !== ''
    if (inString) {
      if (line.split(quote).length % 2 === 0) quote = ''
    } else if (!/^\s*#/.test(line)) {
      quote = ['"""', "'''"].find((q) => line.split(q).length % 2 === 0) ?? ''
    }
    const header = inString ? null : TABLE.exec(line)
    if (header) {
      const wasOwn = HASZNO_TABLE.test(table)
      table = plainKey(header[1]!)
      // Comments right above the next table belong to that table.
      if (wasOwn && !HASZNO_TABLE.test(table)) {
        let from = own.length
        while (from > 0 && /^\s*(#.*)?\r?$/.test(own[from - 1]!)) from--
        rest.push(...own.splice(from))
      }
    }
    if (HASZNO_TABLE.test(table)) own.push(line)
    else {
      rest.push(line)
      if (inString) continue
      // Other spellings of the same key, or an inline `mcp_servers` table that cannot be extended.
      if ((table === '' && /^\s*["']?mcp_servers["']?\s*(=|\.\s*["']?haszno\b)/.test(line)) ||
        (table === 'mcp_servers' && /^\s*["']?haszno\b/.test(line))) inline = true
    }
  }
  return { own, rest, inline }
}

function tomlString(lines: string[], key: string): string | undefined {
  for (const line of lines) {
    const match = new RegExp(`^\\s*${key}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(line)
    if (match) return match[1] ?? match[2]
  }
  return undefined
}

function missingScript(command: unknown, args: unknown, home: string): boolean {
  if (command !== 'node' || !Array.isArray(args) || typeof args[0] !== 'string') return false
  const script = args[0].replace(/^~(?=\/)/, home)
  return isAbsolute(script) && !existsSync(script)
}

export function inspectEntry(agent: Agent, url: string, { home = homedir() }: AgentEnv = {}): EntryState {
  const wrong = (reason: string): EntryState => ({ status: 'wrong', reason })
  const elsewhere = (otherUrl: string): EntryState => ({ status: 'wrong', reason: `más címre mutat: ${shownUrl(otherUrl)}`, otherUrl })
  try {
    const text = read(agent.configPath)
    if (agent.id === 'codex') {
      const { own, inline } = splitToml(text ?? '')
      if (inline) return { status: 'unreadable', reason: 'a haszno bejegyzés beágyazott formában van' }
      if (!own.length) return { status: 'missing' }
      const entryUrl = tomlString(own, 'url')
      if (entryUrl === undefined) return tomlString(own, 'command') ? { status: 'ok' } : wrong('nincs url vagy command')
      if (entryUrl !== url) return elsewhere(entryUrl)
      return own.some((l) => /Authorization|bearer_token_env_var/.test(l)) ? { status: 'ok' } : wrong('nincs hitelesítés')
    }
    const entry = parseJson(text).servers['haszno']
    if (entry === undefined) return { status: 'missing' }
    if (!isObject(entry)) return wrong('érvénytelen bejegyzés')
    if (typeof entry['url'] === 'string') {
      if (entry['url'] !== url) return elsewhere(entry['url'])
      if (agent.id === 'claude' && entry['type'] !== 'http') return wrong('hiányzik a type: "http"')
      const headers = entry['headers']
      return isObject(headers) && typeof headers['Authorization'] === 'string' ? { status: 'ok' } : wrong('nincs hitelesítés')
    }
    if (typeof entry['command'] !== 'string') return wrong('nincs url vagy command')
    return missingScript(entry['command'], entry['args'], home) ? wrong('a helyi MCP szerver fájlja nem létezik') : { status: 'ok' }
  } catch {
    return { status: 'unreadable', reason: 'a konfigurációs fájl nem olvasható vagy hibás' }
  }
}

/**
 * Writes the hosted entry and returns the backup path (none for a new file). An existing `haszno` entry is
 * only replaced with `replace`.
 */
export function writeEntry(agent: Agent, url: string, token: string, { replace = false } = {}): string | undefined {
  if (!safeMcpUrl(url)) throw new Error('A token csak https címhez menthető.')
  const state = inspectEntry(agent, url)
  if (state.status === 'unreadable') throw new Error(`${state.reason}: ${agent.configPath}`)
  if (state.status !== 'missing' && !replace) throw new Error(`Már van haszno bejegyzés, nem írom felül: ${agent.configPath}`)

  const text = read(agent.configPath)
  if (text === undefined && isSymlink(agent.configPath)) throw new Error(`A hivatkozás célja nem létezik: ${agent.configPath}`)
  let next: string
  if (agent.id === 'codex') {
    const rest = splitToml(text ?? '').rest.join('\n').replace(/\n+$/, '')
    next = `${rest}${rest ? '\n\n' : ''}${tomlEntry(url, `Bearer ${token}`)}`
  } else {
    const { root, servers } = parseJson(text)
    root['mcpServers'] = { ...servers, haszno: jsonEntry(agent, url, `Bearer ${token}`) }
    next = JSON.stringify(root, null, 2) + '\n'
  }

  // A symlinked config (dotfiles) stays a symlink: write to its target.
  const target = text === undefined ? agent.configPath : realpathSync(agent.configPath)
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
  let backup: string | undefined
  if (text !== undefined) {
    backup = `${target}.haszno-backup-${Date.now()}`
    copyFileSync(target, backup)
    chmodSync(backup, 0o600)
  }
  const mode = text === undefined ? 0o600 : statSync(target).mode & 0o700
  const staging = `${target}.haszno-tmp-${process.pid}`
  writeFileSync(staging, next, { mode, flag: 'wx' })
  renameSync(staging, target)
  return backup
}
