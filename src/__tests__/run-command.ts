/** Runs commands against a stand-in for the server. */
import { Readable } from 'node:stream'
import { Command } from 'commander'
import { expect, vi } from 'vitest'
import type { HttpOptions } from '../client/http.js'

export interface Call { route: string; body?: any }
/** What a tool or a route answers: a value, [status, body], a Response, or a function of the call that gives one of them. */
export type Answers = Record<string, unknown>

/** As api/src/mcp/api-tools.ts gives it on: a long answer is cut to a text. */
function routeAnswer(value: unknown) {
  const data = JSON.stringify(value)
  return data.length > 8000 ? { status: 200, ok: true, data: { preview: `${data.slice(0, 8000)}…` }, truncated: true } : { status: 200, ok: true, data: value }
}

/** A tool's own refusal. */
export class ToolError {
  constructor(readonly text: string) {}
}

/** `answers`: by „METHOD /path” (called directly, or „api METHOD /path” through haszno_api_call) or by tool name. */
export async function runCommand(
  register: (program: Command, opts: HttpOptions) => void, args: string[], answers: Answers = {}, { stdin, apiKey = 'haszno_test_fixture' }: { stdin?: Iterable<string> | AsyncIterable<string>; apiKey?: string } = {},
) {
  const calls: Call[] = []
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const url = new URL(String(input))
    const sent = init!.body === undefined ? undefined : JSON.parse(String(init!.body))
    const tool = url.pathname === '/api/mcp' ? sent.params as { name: string; arguments: any } : undefined
    const throughApi = tool?.name === 'haszno_api_call'
    const route = throughApi ? `api ${tool.arguments.method} ${tool.arguments.path}` : tool ? tool.name : `${init!.method} ${url.pathname}`
    const body = throughApi ? tool.arguments.body : tool ? tool.arguments : sent ?? (url.search && Object.fromEntries([...new Set(url.searchParams.keys())].map((k) => [k, url.searchParams.getAll(k)])))
    calls.push({ route, ...(body && { body }) })
    const known = answers[route]
    const found = await (typeof known === 'function' ? known(body) : known)
    if (found instanceof Response) return found
    if (!tool) {
      if (found === undefined) return Response.json({ error: 'Nincs ilyen.', code: 'not_found' }, { status: 404 })
      return Array.isArray(found) ? Response.json(found[1], { status: found[0] }) : Response.json(found)
    }
    if (found === undefined) return Response.json({ result: { isError: true, content: [{ type: 'text', text: `MCP error -32602: Tool ${tool.name} not found` }] } })
    if (found instanceof ToolError) return Response.json({ result: { isError: true, content: [{ type: 'text', text: found.text }] } })
    return Response.json({ result: { content: [{ type: 'text', text: JSON.stringify(throughApi ? routeAnswer(found) : found) }] } })
  })
  let out = ''
  let err = ''
  let exit: number | undefined
  const spies = [
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => { out += String(chunk); return true }),
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => { err += String(chunk); return true }),
    vi.spyOn(process, 'exit').mockImplementation((code) => { exit ??= Number(code); throw new Error('exit') }),
  ]
  const realInput = Object.getOwnPropertyDescriptor(process, 'stdin')!
  if (stdin) Object.defineProperty(process, 'stdin', { configurable: true, value: Readable.from(stdin) })
  const before = process.exitCode
  process.exitCode = undefined
  try {
    const program = new Command('haszno').option('--json').exitOverride()
    register(program, { baseUrl: 'https://haszno.example', apiKey, fetch, retryDelayMs: 0, readConfig: () => ({}) })
    await program.parseAsync(args, { from: 'user' }).catch((error: Error) => { if (exit === undefined) throw error })
    exit ??= Number(process.exitCode ?? 0)
  } finally {
    process.exitCode = before
    Object.defineProperty(process, 'stdin', realInput)
    for (const spy of spies) spy.mockRestore()
  }
  expect(out).not.toMatch(/undefined|NaN|\[object|\u001b/)
  return { out: out.replace(/\u00a0/g, ' '), err, exit, calls, json: () => JSON.parse(out) }
}
