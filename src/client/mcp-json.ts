/**
 * JSON answers of the hosted MCP tools, and API routes called through them.
 *
 * Many routes open only to a browser session when they are called directly (401 key_not_accepted_here), but the hosted
 * tool haszno_api_call runs them with the caller's own key, under the same permissions.
 */
import { randomUUID } from 'node:crypto'
import { CodedError, HasznoApiError, invalidResponse, uncertainWrite } from './error.js'
import type { HttpOptions } from './http.js'
import { type CallKind, callMcpBlocks, McpToolError } from './mcp.js'

interface Failure { status?: number; error?: string; code?: string; data?: { error?: string; code?: string } | null }

/** The tools say it in slightly different words, with or without a status and a code. */
const WRITE_SCOPE = /(?:requires|need) a write-scope token|write-scope token is required/i
export const NEEDS_WRITE_KEY = 'Ehhez írási (write) jogú kulcs kell. Ez a kulcs csak olvashat.'

const PREFIXED = /^(?:Hiba|Error) \((\d{3})\): ([\s\S]*)$/

/** A tool's own error keeps its HTTP status and code, so the usual hints and the `status` field work. */
export function apiError(error: unknown): unknown {
  if (!(error instanceof McpToolError)) return error
  if (WRITE_SCOPE.test(error.first)) return new HasznoApiError(403, NEEDS_WRITE_KEY, 'forbidden')
  const [, status, message] = PREFIXED.exec(error.first) ?? []
  if (status) return new HasznoApiError(Number(status), message!)
  try {
    const body = JSON.parse(error.first) as Failure
    // Some tools put the sentence with its status in the JSON as well.
    const text = (body.data?.error ?? body.error)?.replace(PREFIXED, '$2')
    const code = body.data?.code ?? body.code
    // Only haszno_api_call's own failures come without a status.
    return text || body.status ? new HasznoApiError(Number(body.status) || 500, text ?? `HTTP ${Number(body.status) || 500}`, code) : error
  } catch {
    return error
  }
}

/** The data of a tool: its first text block. `info`: a second JSON block, which some lists add for their total and next page. */
export async function mcpJsonBlocks<T, I = unknown>(name: string, args: Record<string, unknown>, opts: HttpOptions, kind?: CallKind): Promise<{ data: T; info?: I }> {
  let blocks: string[]
  try {
    blocks = await callMcpBlocks(name, args, opts, kind)
  } catch (error) {
    throw apiError(error)
  }
  let data: T
  try {
    data = JSON.parse(blocks[0] ?? '') as T
  } catch (error) {
    throw invalidResponse(error)
  }
  try {
    return { data, info: JSON.parse(blocks[1] ?? '') as I }
  } catch {
    // Advice in words is no paging.
    return { data }
  }
}

export async function mcpJson<T>(name: string, args: Record<string, unknown>, opts: HttpOptions, kind?: CallKind): Promise<T> {
  return (await mcpJsonBlocks<T>(name, args, opts, kind)).data
}

/**
 * haszno_api_call cuts an answer above 8000 characters to a text preview. This keeps what is whole in it: the
 * finished fields of the object and the finished items of the list where it was cut. `cutItem`: the finished fields of
 * the item in which it was cut.
 */
export function wholePart(preview: string): { data: Record<string, unknown>; cutItem?: Record<string, unknown> } {
  const open: string[] = []
  let cut = ''
  let itemStart = 0
  let itemCut = ''
  let inString = false
  for (let i = 0; i < preview.length; i++) {
    const c = preview[i]!
    if (inString) {
      if (c === '\\') i++
      else if (c === '"') inString = false
    } else if (c === '"') inString = true
    else if (c === '{' || c === '[') {
      open.push(c === '{' ? '}' : ']')
      if (open.length === 3 && open[1] === ']') itemStart = i
    } else if (c === '}' || c === ']') {
      open.pop()
      if (open.length === 2) itemCut = ''
    } else if (c === ',' && open.length === 3 && open[1] === ']' && open[2] === '}') itemCut = `${preview.slice(itemStart, i)}}`
    else if (c === ',' && (open.length === 1 || (open.length === 2 && open[1] === ']'))) cut = preview.slice(0, i) + [...open].reverse().join('')
  }
  const parse = (text: string) => JSON.parse(text) as Record<string, unknown>
  return { data: cut ? parse(cut) : {}, ...(itemCut && { cutItem: parse(itemCut) }) }
}

interface CallAnswer { data?: unknown; truncated?: boolean; pending?: boolean; actionId?: number }

/** `incomplete`: the answer was too long, `data` holds only its beginning; `cutItem`: see wholePart. */
interface Called<T> { data: Partial<T>; incomplete: boolean; cutItem?: Record<string, unknown> }

export async function apiCall<T extends object>(
  method: 'GET' | 'POST', path: string, opts: HttpOptions, { body, query }: { body?: unknown; query?: Record<string, string> } = {},
): Promise<Called<T>> {
  // confirm: the person already said --yes. It never skips the owner: such a call is only queued for approval.
  const args = { method, path, ...(query && { query }), ...(method === 'POST' ? { body, confirm: true, idempotencyKey: randomUUID() } : {}) }
  const call = () => mcpJson<CallAnswer>('haszno_api_call', args, opts)
  let answer: CallAnswer
  try {
    answer = await call()
  } catch (error) {
    if (method === 'GET' || !uncertain(error)) throw error
    // The same key cannot do it twice, so one repeat may find out what happened.
    answer = await call().catch((again: unknown) => { throw uncertain(again) || inProgress(again) ? doubtful(error) : again })
  }
  if (answer.pending) {
    throw new CodedError(`A művelet a tulajdonos jóváhagyására vár (azonosító: ${answer.actionId}), még nem történt meg. Jóváhagyás: https://haszno.com/app/jovahagyas. Ne küldd újra.`, 'approval_pending')
  }
  const { preview } = (answer.data ?? {}) as { preview?: unknown }
  if (answer.truncated && typeof preview === 'string') return { ...wholePart(preview), incomplete: true } as Called<T>
  return { data: (answer.data ?? {}) as Partial<T>, incomplete: answer.truncated === true }
}

/** The write may or may not have happened: a lost answer (it has a cause) or a server error. */
const uncertain = (error: unknown) => (error instanceof HasznoApiError ? error.status >= 500 || error.code === 'invalid_json_response' : error instanceof Error && error.cause !== undefined)
const inProgress = (error: unknown) => error instanceof HasznoApiError && error.status === 409
const doubtful = (error: unknown) => {
  if (!(error instanceof Error) || /bizonytalan/.test(error.message)) return error
  return error instanceof HasznoApiError ? new HasznoApiError(error.status, uncertainWrite(error.message), error.code)
    : error instanceof CodedError ? new CodedError(uncertainWrite(error.message), error.code) : error
}

/** The error of a write that was sent once: it says so when the write may have happened. */
export const writeError = (error: unknown) => (uncertain(error) ? doubtful(error) : error)
