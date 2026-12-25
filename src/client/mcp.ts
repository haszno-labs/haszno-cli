/**
 * Calls a tool of the hosted Haszno MCP server (`<api-url>/api/mcp`) over plain HTTP.
 *
 * The webshop editor's tools live on that server: they hold the page model, the validation and the conflict
 * handling for several agents writing one shop. The CLI calls the same tools instead of repeating that logic, so a
 * terminal and an MCP client always behave the same.
 *
 * Needs a shop token (`haszno_…`, sent as Bearer) — the MCP server takes no other credential. Never logs it.
 */
import { type HttpOptions, isShopToken } from './http.js'
import { resolveConnection } from './config.js'
import { docsUrl, HasznoApiError, lostWriteError, NetworkError, uncertainWrite } from './error.js'
import { assertSecureUrl } from './secure-url.js'

/** A tool call the server answered with an error (`isError`), e.g. a refused or invalid write. */
export class McpToolError extends Error {
  /** `first`: the tool's own answer, without the advice for agents that the server adds in further text blocks. */
  constructor(message: string, readonly first = message) {
    super(message)
    this.name = 'McpToolError'
  }
}

/** The JSON-RPC answer is either a JSON body or one `data:` line of an event stream. */
export function parseRpcBody(text: string): unknown {
  const trimmed = text.trimStart()
  if (trimmed.startsWith('{')) return JSON.parse(trimmed)
  const data = text.split('\n').filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trim()).pop()
  if (!data) throw new Error('A Haszno MCP szerver üres választ adott.')
  return JSON.parse(data)
}

/** Tools that only read. Every other tool counts as a write when its answer is lost. */
const READ_TOOL = /^haszno_(webshop_(list|list_pages|list_widgets|inspect|inspect_page|describe_widget|validate|preview_url|get_theme)|restaurant_get_site|marketing_video_list|site_builder_skill|catalog_(list_rules|search_catalogue|list_import_list)|list_shop_connections|get_shop_settings|stores_overview|store_(list_products|get_product)|list_dispatch_delay_alerts)$/

/** The block the server adds after an answer that holds other people's text. It is meant for a model and would break the JSON. */
const UNTRUSTED_MARK = 'Untrusted content: '

async function errorDocs(response: Response): Promise<string | undefined> {
  try {
    return docsUrl(((await response.json()) as { docs?: unknown }).docs)
  } catch {
    return undefined
  }
}

interface RpcAnswer {
  result?: { content?: { type?: string; text?: string }[]; isError?: boolean }
  error?: { message?: string }
}

/** Calls one MCP tool and returns its text answer. Throws McpToolError when the tool itself reports an error. */
export async function callMcpTool(name: string, args: Record<string, unknown>, opts: HttpOptions = {}): Promise<string> {
  const conn = resolveConnection(opts, process.env, opts.readConfig)
  if (!isShopToken(conn.apiKey)) {
    throw new Error('Ehhez bolt-kulcs (haszno_…) kell: `haszno configure --api-key <kulcs>` vagy HASZNO_API_TOKEN.')
  }
  const fetchFn = opts.fetch ?? fetch
  assertSecureUrl(conn.baseUrl)
  // Without confirm:true the store text tool only answers with a preview.
  const read = READ_TOOL.test(name) || (name === 'haszno_api_call' && args['method'] === 'GET') || (name === 'haszno_store_update_product_texts' && args['confirm'] !== true)
  const lost = (err: unknown) => (read ? err : lostWriteError(err))
  let response: Response
  try {
    response = await fetchFn(`${conn.baseUrl}/api/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${conn.apiKey}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 60_000),
      redirect: 'manual',
    })
  } catch (err) {
    throw read ? new NetworkError(err) : lostWriteError(err)
  }
  if (response.status === 401 || response.status === 403) {
    throw new HasznoApiError(response.status, 'A kulcsot a szerver elutasította. Ellenőrizd: haszno account doctor',
      response.status === 401 ? 'unauthenticated' : 'forbidden', response.headers.get('x-request-id') ?? undefined, await errorDocs(response))
  }
  if (!response.ok) {
    const message = 'A Haszno MCP szerver hibát adott.'
    throw new HasznoApiError(response.status, !read && response.status >= 500 ? uncertainWrite(message) : message,
      response.status === 429 ? 'rate_limited' : 'mcp_http_error', response.headers.get('x-request-id') ?? undefined,
      await errorDocs(response))
  }

  let answer: RpcAnswer
  try {
    answer = parseRpcBody(await response.text()) as RpcAnswer
  } catch (err) {
    throw lost(err)
  }
  if (answer.error) throw new McpToolError(answer.error.message ?? 'Ismeretlen hiba')
  const blocks = (answer.result?.content ?? []).map((part) => part.text ?? '').filter((text, i) => i === 0 || !text.startsWith(UNTRUSTED_MARK))
  const text = blocks.join('\n')
  if (answer.result?.isError) throw new McpToolError(text || 'Ismeretlen hiba', blocks[0])
  return text
}
