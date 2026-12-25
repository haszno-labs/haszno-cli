/**
 * JSON answers of the hosted MCP tools, and API routes called through them.
 *
 * Many routes open only to a browser session when they are called directly (401 key_not_accepted_here), but the hosted
 * tool haszno_api_call runs them with the caller's own key, under the same permissions.
 */
import { randomUUID } from 'node:crypto'
import { CodedError, HasznoApiError, uncertainWrite } from './error.js'
import type { HttpOptions } from './http.js'
import { callMcpTool, McpToolError } from './mcp.js'

interface Failure { status?: number; error?: string; code?: string; data?: { error?: string; code?: string } | null }

/** A tool's own error keeps its HTTP status and code, so the usual hints and the `status` field work. */
function apiError(error: unknown): unknown {
  if (!(error instanceof McpToolError)) return error
  const [, status, message] = /^(?:Hiba|Error) \((\d{3})\): ([\s\S]*)$/.exec(error.first) ?? []
  if (status) return new HasznoApiError(Number(status), message!)
  try {
    const body = JSON.parse(error.first) as Failure
    const text = body.data?.error ?? body.error
    const code = body.data?.code ?? body.code
    // Only haszno_api_call's own failures come without a status.
    return text || body.status ? new HasznoApiError(body.status ?? 500, text ?? `HTTP ${body.status}`, code) : error
  } catch {
    return error
  }
}

export async function mcpJson<T>(name: string, args: Record<string, unknown>, opts: HttpOptions): Promise<T> {
  let text: string
  try {
    text = await callMcpTool(name, args, opts)
  } catch (error) {
    throw apiError(error)
  }
  try {
    return JSON.parse(text) as T
  } catch {
    throw new Error('A Haszno MCP szerver nem érvényes JSON-adatot adott vissza.')
  }
}

/**
 * haszno_api_call cuts an answer above 8000 characters to a text preview. This keeps what is whole in it: the
 * finished fields of the object and the finished items of the list where it was cut.
 */
export function wholePart(preview: string): Record<string, unknown> {
  const open: string[] = []
  let cut = ''
  let inString = false
  for (let i = 0; i < preview.length; i++) {
    const c = preview[i]!
    if (inString) {
      if (c === '\\') i++
      else if (c === '"') inString = false
    } else if (c === '"') inString = true
    else if (c === '{' || c === '[') open.push(c === '{' ? '}' : ']')
    else if (c === '}' || c === ']') open.pop()
    else if (c === ',' && (open.length === 1 || (open.length === 2 && open[1] === ']'))) cut = preview.slice(0, i) + [...open].reverse().join('')
  }
  return cut ? JSON.parse(cut) as Record<string, unknown> : {}
}

interface CallAnswer { data?: unknown; truncated?: boolean; pending?: boolean; actionId?: number }

/** `incomplete`: the answer was too long, `data` holds only its beginning. */
export async function apiCall<T extends object>(method: 'GET' | 'POST', path: string, opts: HttpOptions, body?: unknown): Promise<{ data: Partial<T>; incomplete: boolean }> {
  // confirm: the person already said --yes. It never skips the owner: such a call is only queued for approval.
  const args = { method, path, ...(method === 'POST' ? { body, confirm: true, idempotencyKey: randomUUID() } : {}) }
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
  if (answer.truncated && typeof preview === 'string') return { data: wholePart(preview) as Partial<T>, incomplete: true }
  return { data: (answer.data ?? {}) as Partial<T>, incomplete: answer.truncated === true }
}

/** The write may or may not have happened: a lost answer (it has a cause) or a server error. */
const uncertain = (error: unknown) => (error instanceof HasznoApiError ? error.status >= 500 || error.code === 'invalid_json_response' : error instanceof Error && error.cause !== undefined)
const inProgress = (error: unknown) => error instanceof HasznoApiError && error.status === 409
const doubtful = (error: unknown) => (error instanceof HasznoApiError && !/bizonytalan/.test(error.message)
  ? new HasznoApiError(error.status, uncertainWrite(error.message), error.code) : error)
