/**
 * Calls a tool of the hosted Haszno MCP server (`<api-url>/api/mcp`) over plain HTTP.
 *
 * The webshop editor's tools live on that server: they hold the page model, the validation and the conflict
 * handling for several agents writing one shop. The CLI calls the same tools instead of repeating that logic, so a
 * terminal and an MCP client always behave the same.
 *
 * Needs a shop token (`haszno_…`, sent as Bearer) — the MCP server takes no other credential. Never logs it.
 */
import { type HttpOptions, isShopToken, MAX_RETRY_AFTER_MS, retryAfterMs } from './http.js'
import { resolveConnection } from './config.js'
import { CodedError, docsUrl, HasznoApiError, invalidResponse, lostWriteError, NetworkError, uncertainWrite } from './error.js'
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

/**
 * Tools that only read. Every other tool counts as a write when its answer is lost. haszno_site_topic and the preview
 * of a text batch change nothing for the shop either, but they start work on the server, so they are sent once.
 */
const READ_TOOL = /^haszno_(webshop_(list|list_pages|list_widgets|designs|inspect|inspect_page|describe_widget|validate|preview_url|get_theme)|restaurant_get_site|marketing_video_list|studio_overview|site_builder_skill|catalog_(list_rules|search_catalogue|list_import_list)|list_shop_connections|get_shop_settings|stores_overview|store_(list_products|get_product|diagnose|get_text_batch)|list_(dispatch_delay_alerts|approvals|returns|reviews)|today|get_order|watchers_list|packing_list|labels_today|email_templates_list|email_template_(skill|get|preview|check))$/
const SENT_ONCE = /^haszno_(site_topic|store_preview_text_batch|studio_get)$/
/** Without confirm:true these only answer with a preview. */
const PREVIEWS = /^haszno_(store_update_product_texts|watchers_(set|dismiss|request_action)|email_template_publish|studio_generate|packing_mark)$/

/** The block the server adds after an answer that holds other people's text. It is meant for a model and would break the JSON. */
const UNTRUSTED_MARK = 'Untrusted content: '

async function errorDocs(response: Response): Promise<string | undefined> {
  try {
    return docsUrl(((await response.json()) as { docs?: unknown }).docs)
  } catch {
    return undefined
  }
}

interface RpcAnswer<T> { result?: T; error?: { message?: string } }
interface ToolAnswer { content?: { type?: string; text?: string }[]; isError?: boolean }

/** A tool as the server lists it. */
export interface McpTool {
  name: string
  title?: string
  description?: string
  inputSchema?: { properties?: Record<string, unknown>; required?: string[] }
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean }
}

/** What the caller knows about a call that the lists above do not: it only reads, or it only asks for the preview of a write. */
export type CallKind = 'read' | 'preview'

/** Calls one MCP tool and returns its text answer. Throws McpToolError when the tool itself reports an error. */
export async function callMcpTool(name: string, args: Record<string, unknown>, opts: HttpOptions = {}): Promise<string> {
  return (await callMcpBlocks(name, args, opts)).join('\n')
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** The answer's text blocks: a list tool may give its rows in the first one and the paging in the second. Reads are repeated like a GET. */
export async function callMcpBlocks(name: string, args: Record<string, unknown>, opts: HttpOptions = {}, kind?: CallKind): Promise<string[]> {
  const repeatable = READ_TOOL.test(name) || (name === 'haszno_api_call' && args['method'] === 'GET') || (kind === 'read' && !SENT_ONCE.test(name))
  const read = repeatable || kind !== undefined || SENT_ONCE.test(name) || (PREVIEWS.test(name) && args['confirm'] !== true)
  return repeated(repeatable, opts, () => callOnce(name, args, opts, read))
}

/** Every tool the server offers to this key. */
export async function listMcpTools(opts: HttpOptions = {}): Promise<McpTool[]> {
  const tools: McpTool[] = []
  let cursor: string | undefined
  do {
    const page = await repeated(true, opts, () => rpc<{ tools?: McpTool[]; nextCursor?: string }>('tools/list', cursor === undefined ? {} : { cursor }, opts, true))
    if (!Array.isArray(page.tools)) throw invalidResponse()
    tools.push(...page.tools)
    // A server that keeps giving the same page must not hold the command for ever.
    cursor = page.nextCursor === cursor ? undefined : page.nextCursor
  } while (cursor)
  return tools
}

async function repeated<T>(repeatable: boolean, opts: HttpOptions, send: () => Promise<T>): Promise<T> {
  const attempts = !repeatable || opts.retry === false ? 1 : (opts.maxRetries ?? 3)
  for (let attempt = 1; ; attempt++) {
    try {
      return await send()
    } catch (error) {
      // Only what may pass by itself. A timeout is not: such a tool is slow, and a third minute of waiting helps nobody.
      const passing = error instanceof NetworkError ? error.name !== 'TimeoutError'
        : error instanceof HasznoApiError && (error.status === 429 || error.status >= 500)
      if (!passing || attempt >= attempts) throw error
      const asked = error instanceof HasznoApiError ? error.retryAfterMs : undefined
      await sleep(asked === undefined ? (opts.retryDelayMs ?? 500) * 2 ** (attempt - 1) : Math.min(asked, MAX_RETRY_AFTER_MS))
    }
  }
}

async function callOnce(name: string, args: Record<string, unknown>, opts: HttpOptions, read: boolean): Promise<string[]> {
  const result = await rpc<ToolAnswer>('tools/call', { name, arguments: args }, opts, read)
  const blocks = (result.content ?? []).map((part) => part.text ?? '').filter((text, i) => i === 0 || !text.startsWith(UNTRUSTED_MARK))
  if (result.isError) throw new McpToolError(blocks.join('\n') || 'Ismeretlen hiba', blocks[0])
  return blocks
}

async function rpc<T>(method: string, params: object, opts: HttpOptions, read: boolean): Promise<T> {
  const conn = resolveConnection(opts, process.env, opts.readConfig)
  if (!conn.apiKey && !conn.basicAuth) throw new CodedError('Ehhez be kell jelentkezni.', 'unauthenticated')
  if (!isShopToken(conn.apiKey)) {
    throw new CodedError('Ehhez bolt-kulcs (haszno_…) kell: `haszno configure --api-key <kulcs>` vagy HASZNO_API_TOKEN.', 'shop_token_required')
  }
  const fetchFn = opts.fetch ?? fetch
  assertSecureUrl(conn.baseUrl)
  let response: Response
  try {
    response = await fetchFn(`${conn.baseUrl}/api/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${conn.apiKey}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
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
    const error = new HasznoApiError(response.status, !read && response.status >= 500 ? uncertainWrite(message) : message,
      response.status === 429 ? 'rate_limited' : 'mcp_http_error', response.headers.get('x-request-id') ?? undefined,
      await errorDocs(response))
    error.retryAfterMs = retryAfterMs(response)
    throw error
  }

  let body: string
  try {
    body = await response.text()
  } catch (err) {
    throw read ? new NetworkError(err) : lostWriteError(err)
  }
  let answer: RpcAnswer<T>
  try {
    answer = parseRpcBody(body) as RpcAnswer<T>
  } catch (err) {
    throw read ? invalidResponse(err) : lostWriteError(err)
  }
  if (answer?.error) throw new McpToolError(answer.error.message ?? 'Ismeretlen hiba')
  if (!answer?.result) throw read ? invalidResponse() : lostWriteError(invalidResponse())
  return answer.result
}
