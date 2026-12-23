/**
 * What `haszno doctor --fix` can repair: the permissions of the credentials file, a missing or wrong MCP
 * entry, and (as a printed command only) an outdated CLI. No token is deleted or printed.
 */
import { chmodSync, statSync } from 'node:fs'
import { type AgentEnv, describePath, detectAgents, inspectEntry, mcpUrl, previewEntry, safeMcpUrl, writeEntry } from './agents.js'
import { type Connection } from './config.js'
import { isShopToken } from './http.js'

export interface Fix {
  id: string
  description: string
  /** What the repair does, safe to print. */
  detail?: string
  /** A command for the user to run; the doctor never runs it. */
  command?: string
  /** Absent when the problem cannot be repaired automatically. Returns a note, e.g. the backup path. */
  apply?: () => string | undefined
}

const PRODUCTION_MCP_URL = 'https://haszno.com/api/mcp'
export const UPDATE_COMMAND = 'npm install -g github:haszno-labs/haszno-cli'

export async function latestPublishedVersion(): Promise<string | undefined> {
  try {
    const response = await fetch('https://registry.npmjs.org/@haszno/cli/latest', { signal: AbortSignal.timeout(8_000) })
    if (!response.ok) return undefined
    const { version } = (await response.json()) as { version?: unknown }
    return typeof version === 'string' ? version : undefined
  } catch {
    return undefined
  }
}

function isNewer(latest: string, current: string): boolean {
  const parse = (v: string) => /^(\d+)\.(\d+)\.(\d+)$/.exec(v)?.slice(1).map(Number)
  const a = parse(latest)
  const b = parse(current)
  if (!a || !b) return false
  const i = a.findIndex((part, n) => part !== b[n])
  return i !== -1 && a[i]! > b[i]!
}

export async function planFixes(options: AgentEnv & {
  configPath: string
  connection: Connection
  authOk: boolean
  version: string
  latestVersion?: () => Promise<string | undefined>
}): Promise<Fix[]> {
  const { configPath, connection, authOk, version, latestVersion = latestPublishedVersion } = options
  const fixes: Fix[] = []

  if (process.platform !== 'win32') {
    try {
      const mode = statSync(configPath).mode & 0o777
      if (mode & 0o077) {
        fixes.push({
          id: 'config_permissions',
          description: `A hitelesítő fájlt más is olvashatja (${mode.toString(8)}): ${configPath}`,
          detail: `chmod 600 ${configPath}`,
          apply: () => { chmodSync(configPath, 0o600); return undefined },
        })
      }
    } catch {
      // no credentials file: nothing to protect
    }
  }

  const url = mcpUrl(connection.baseUrl)
  const token = connection.apiKey
  for (const agent of detectAgents(options)) {
    const state = inspectEntry(agent, url, options)
    if (state.status === 'ok') continue
    const description = state.status === 'missing'
      ? `Nincs haszno MCP-bejegyzés: ${agent.name}`
      : `Hibás haszno MCP-bejegyzés (${agent.name}): ${state.reason}`
    const fix: Fix = { id: `mcp_${agent.id}`, description }
    // A temporary API address (HASZNO_API_URL) must not replace the entry of the real server.
    if (state.otherUrl === PRODUCTION_MCP_URL) {
      fix.detail = `A bejegyzés az éles szerverre mutat, a CLI viszont erre: ${url}. Ha tényleg le akarod cserélni, írd át kézzel.`
    } else if ( // Only a token the server has just accepted is written anywhere.
      state.status !== 'unreadable' && authOk && isShopToken(token) && safeMcpUrl(url)) {
      fix.detail = `${describePath(agent.configPath)} (biztonsági mentéssel)\n${previewEntry(agent, url)}`
      fix.apply = () => {
        const backup = writeEntry(agent, url, token, { replace: state.status === 'wrong' })
        return backup && `Biztonsági mentés: ${backup}`
      }
    } else {
      fix.detail = state.status === 'unreadable'
        ? `Javítsd kézzel: ${agent.configPath}`
        : 'A javításhoz érvényes bolt-token kell: haszno login'
    }
    fixes.push(fix)
  }

  const latest = await latestVersion()
  if (latest && isNewer(latest, version)) {
    fixes.push({ id: 'cli_outdated', description: `Elavult CLI: ${version} → ${latest}`, command: UPDATE_COMMAND })
  }
  return fixes
}
