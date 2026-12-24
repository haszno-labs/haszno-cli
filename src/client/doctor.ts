import { resolveConnection } from './config.js'
import { buildAuthHeader, isShopToken, type HttpOptions } from './http.js'
import { parseRpcBody } from './mcp.js'
import { assertSecureUrl } from './secure-url.js'

type CheckStatus = 'ok' | 'unreachable' | 'timeout' | 'unauthenticated' | 'forbidden' | 'rate_limited' |
  'http_error' | 'invalid_response' | 'unsupported_protocol' | 'skipped' | 'missing'
interface Check {
  status: CheckStatus
  httpStatus?: number
}
type Identity = { email?: string; name?: string; shopName?: string; shopId?: number; tokenScope?: 'read' | 'write' }
const MCP_VERSION = '2025-03-26'

export async function checkDoctor(opts: HttpOptions, { deep = false } = {}) {
  const conn = resolveConnection(opts, process.env, opts.readConfig)
  const isShop = isShopToken(conn.apiKey)
  const credentialMode = isShop ? 'shop-token (Bearer)' : conn.apiKey ? 'api-key (x-api-key)' : conn.basicAuth ? 'Basic' : 'nincs hitelesítés'
  const hasCredentials = Boolean(conn.apiKey || conn.basicAuth)
  const fetchFn = opts.fetch ?? fetch

  async function probe(path: string, init: RequestInit, read: (response: Response) => Promise<boolean>): Promise<Check> {
    let response: Response
    const signal = AbortSignal.timeout(opts.timeoutMs ?? 8_000)
    try {
      assertSecureUrl(conn.baseUrl)
      response = await fetchFn(conn.baseUrl + path, { ...init, redirect: 'manual', signal })
    } catch {
      return { status: signal.aborted ? 'timeout' : 'unreachable' }
    }
    const httpStatus = response.status
    if (!response.ok) {
      void response.body?.cancel().catch(() => {})
      return { status: httpStatus === 401 ? 'unauthenticated' : httpStatus === 403 ? 'forbidden' :
        httpStatus === 429 ? 'rate_limited' : 'http_error', httpStatus }
    }
    try {
      return { status: await read(response) ? 'ok' : 'invalid_response', httpStatus }
    } catch {
      return { status: signal.aborted ? 'timeout' : 'invalid_response', httpStatus }
    }
  }

  const headers = { Accept: 'application/json', ...buildAuthHeader(conn) }
  let me: Identity = {}
  const [api, authCheck] = await Promise.all([
    probe('/api/health', { headers: { Accept: 'application/json' } }, async response =>
      (await response.json() as { ok?: unknown } | null)?.ok === true),
    hasCredentials
      ? probe('/api/v1/auth/me', { headers }, async response => {
        const user = await response.json() as Identity | null
        if (!user || (typeof user.name !== 'string' && typeof user.shopId !== 'number')) return false
        // Never forward unknown fields from the identity endpoint.
        me = {
          email: typeof user.email === 'string' ? user.email : undefined,
          name: typeof user.name === 'string' ? user.name : undefined,
          shopName: typeof user.shopName === 'string' ? user.shopName : undefined,
          shopId: typeof user.shopId === 'number' ? user.shopId : undefined,
          tokenScope: user.tokenScope === 'read' || user.tokenScope === 'write' ? user.tokenScope : undefined,
        }
        return true
      })
      : Promise.resolve<Check>({ status: 'missing' }),
  ])
  let mcp: Check = { status: 'skipped' }
  let mcpTools: (Check & { listedTools?: number; hasMore?: boolean }) | undefined = deep ? { status: 'skipped' } : undefined
  if (isShop && authCheck.status === 'ok') {
    const rpcHeaders = { ...headers, Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json' }
    let protocolVersion: string | undefined
    let sessionId: string | null = null
    const sessionHeaders = () => ({
      ...rpcHeaders,
      ...(protocolVersion && /^\d{4}-\d{2}-\d{2}$/.test(protocolVersion) ? { 'MCP-Protocol-Version': protocolVersion } : {}),
      ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {}),
    })
    const rpc = (message: object, read: (response: Response) => Promise<boolean>) => probe('/api/mcp', {
      method: 'POST',
      headers: sessionHeaders(),
      body: JSON.stringify({ jsonrpc: '2.0', ...message }),
    }, read)
    mcp = await rpc({ id: 1, method: 'initialize', params: {
      protocolVersion: MCP_VERSION, capabilities: {}, clientInfo: { name: 'haszno-cli-doctor', version: '1' },
    } }, async response => {
      const answer = parseRpcBody(await response.text()) as {
        id?: unknown; jsonrpc?: unknown; error?: unknown; result?: { protocolVersion?: unknown }
      } | null
      const version = answer?.result?.protocolVersion
      if (answer?.jsonrpc !== '2.0' || answer.id !== 1 || answer.error || typeof version !== 'string') return false
      protocolVersion = version
      sessionId = response.headers.get('Mcp-Session-Id')
      return true
    })
    if (deep && mcp.status === 'ok') {
      if (protocolVersion !== MCP_VERSION) {
        mcpTools = { status: 'unsupported_protocol' }
      } else {
        const ready = await rpc({ method: 'notifications/initialized' }, async response => {
          void response.body?.cancel().catch(() => {})
          return response.status === 202
        })
        if (ready.status !== 'ok') {
          mcpTools = ready
        } else {
          let listedTools = 0
          let hasMore = false
          const list = await rpc({ id: 2, method: 'tools/list' }, async response => {
            const answer = parseRpcBody(await response.text()) as {
              id?: unknown; jsonrpc?: unknown; error?: unknown; result?: { tools?: unknown; nextCursor?: unknown }
            } | null
            const tools = answer?.result?.tools
            if (answer?.jsonrpc !== '2.0' || answer.id !== 2 || answer.error || !Array.isArray(tools) ||
              !tools.every(tool => typeof tool?.name === 'string' && tool.name.length > 0)) return false
            listedTools = tools.length
            hasMore = typeof answer.result?.nextCursor === 'string'
            return true
          })
          mcpTools = list.status === 'ok' ? { ...list, listedTools, hasMore } : list
        }
      }
    }
    // The hosted MCP is stateless; configured hosts that allocate a session get a best-effort cleanup.
    if (sessionId) await probe('/api/mcp', { method: 'DELETE', headers: sessionHeaders() }, async response => {
      void response.body?.cancel().catch(() => {})
      return true
    })
  }

  const apiOk = authCheck.status === 'ok' // legacy field: success of the identity request
  const apiError = apiOk ? null : authCheck.status === 'missing' ? 'Nincs bejelentkezve'
    : authCheck.httpStatus ? `HTTP ${authCheck.httpStatus} (${authCheck.status})` : authCheck.status
  return { isShop, credentialMode, apiOk, apiError, me, api, auth: { ...authCheck, scope: me.tokenScope ?? null }, mcp,
    ...(mcpTools && { mcpTools }) }
}

export function doctorPermissions(isShop: boolean, auth: Check & { scope: Identity['tokenScope'] | null }) {
  const read = ['products list', 'orders list', 'proposals list', 'shop my', 'rules list', 'rules automation', 'catalogue search', 'import list', 'connections list', 'account settings']
  const write = ['proposals propose', 'shop post', 'shop edit', 'shop pause', 'shop activate', 'shop sold', 'shop renew', 'shop delete']
  const restricted = ['proposals approve', 'proposals reject', 'proposals rollback', 'rules create', 'rules update', 'rules delete', 'rules run', 'import add', 'import push', 'feeds', 'tokens list']
  function capabilities(commands: string[], access: 'read' | 'write' | 'restricted') {
    const reason = access === 'restricted' && isShop ? 'shop_token_restricted'
      : auth.status !== 'ok' ? 'identity_unverified'
      : !isShop || (auth.scope !== 'read' && auth.scope !== 'write') ? 'scope_unverified'
      : access === 'write' && auth.scope !== 'write' ? 'requires_write_scope'
      : 'verified_scope'
    const status = reason === 'verified_scope' ? 'allowed'
      : reason === 'shop_token_restricted' || reason === 'requires_write_scope' ? 'blocked' : 'unknown'
    return commands.map(command => ({ command, status, reason }))
  }
  return [
    { command: 'shop search', status: 'allowed', reason: 'public' },
    ...capabilities(read, 'read'), ...capabilities(write, 'write'), ...capabilities(restricted, 'restricted'),
  ]
}
