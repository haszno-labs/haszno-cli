/** The arguments of a raw tool call (`haszno tool`, `haszno webshop tool`), and how its answer is printed. */
import { readFileSync } from 'node:fs'
import { stripVTControlCharacters } from 'node:util'
import type { McpTool } from './mcp.js'

/** A JSON value given inline, as `@path/to/file.json`, or as `-` (standard input). */
export function readJsonArg(value: string, label: string): unknown {
  const raw = value === '-' ? readFileSync(0, 'utf8') : value.startsWith('@') ? readFileSync(value.slice(1), 'utf8') : value
  try {
    return JSON.parse(raw)
  } catch {
    throw new Error(`A(z) ${label} nem érvényes JSON.`)
  }
}

export function readObjectArg(value: string, label: string): Record<string, unknown> {
  const args = readJsonArg(value, label)
  if (args === null || typeof args !== 'object' || Array.isArray(args)) throw new Error(`A(z) ${label} objektum legyen.`)
  return args as Record<string, unknown>
}

/** Other people's text on a terminal: line breaks and tabs stay, nothing else in it may steer the terminal. */
export const terminalText = (text: string) => stripVTControlCharacters(text).replace(/(?![\n\t])[\p{Cc}\p{Cf}]/gu, '')

/** JSON that is safe on a terminal too: JSON.stringify escapes ESC, but leaves the control characters from U+007F to U+009F as they are. */
export const terminalJson = (value: unknown, indent = 0) =>
  JSON.stringify(value, null, indent).replace(/[\x7f-\x9f]/g, (c) => `\\u00${c.charCodeAt(0).toString(16)}`)

/** Prints a tool's answer: JSON answers pretty-printed (compact with --json, for scripts), text as it is. */
export function printToolAnswer(text: string, json: boolean): void {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    process.stdout.write((json ? terminalJson({ text }) : terminalText(text)) + '\n')
    return
  }
  process.stdout.write(terminalJson(parsed, json ? 0 : 2) + '\n')
}

interface Schema { type?: string | string[]; anyOf?: Schema[]; oneOf?: Schema[]; enum?: unknown[]; items?: Schema; const?: unknown; description?: string }

const kindOf = (value: unknown) => (value === null ? 'null' : Array.isArray(value) ? 'array' : Number.isInteger(value) ? 'integer' : typeof value)

/** The JSON types an input takes; empty when the schema does not say. */
function typesOf(schema: Schema): string[] {
  const choices = schema.anyOf ?? schema.oneOf
  if (choices) return choices.some((each) => !typesOf(each).length) ? [] : choices.flatMap(typesOf)
  if (schema.type !== undefined) return [schema.type].flat()
  return schema.enum?.map(kindOf) ?? (schema.const === undefined ? [] : [kindOf(schema.const)])
}

const TYPE_NAMES: Record<string, string> = { string: 'szöveg', integer: 'egész szám', number: 'szám', boolean: 'true vagy false', array: 'lista', object: 'JSON-objektum', null: 'null' }

function typeText(schema: Schema): string {
  const choices = schema.anyOf ?? schema.oneOf
  if (choices) return choices.map(typeText).join(' vagy ')
  if (schema.enum) return schema.enum.join(' | ')
  if (schema.const !== undefined) return String(schema.const)
  if (schema.type === 'array' && schema.items) return `lista: ${typeText(schema.items)}`
  return typesOf(schema).map((type) => TYPE_NAMES[type] ?? type).join(' vagy ') || 'bármilyen JSON'
}

export interface ToolInput { name: string; type: string; required: boolean; description: string }

const fieldsOf = (tool: McpTool) => (tool.inputSchema?.properties ?? {}) as Record<string, Schema>

export const inputsOf = (tool: McpTool): ToolInput[] => Object.entries(fieldsOf(tool)).map(([name, schema]) => ({
  name, type: typeText(schema), required: tool.inputSchema?.required?.includes(name) === true, description: schema.description ?? '',
}))

export const takes = (tool: McpTool, input: string) => Object.hasOwn(fieldsOf(tool), input)

/** One `key=value`: the value gets the type the tool asks for, so 12 stays text where the tool wants text. */
function readPair(tool: McpTool, pair: string): [string, unknown] {
  const at = pair.indexOf('=')
  if (at < 1) throw new Error(`Az adatokat így add meg: név=érték. Ez nem ilyen: ${pair}`)
  const name = pair.slice(0, at)
  const raw = pair.slice(at + 1)
  if (!takes(tool, name)) return [name, raw]
  const types = typesOf(fieldsOf(tool)[name]!)
  let value: unknown = raw
  try { value = JSON.parse(raw) } catch { /* plain text */ }
  const kind = kindOf(value)
  if (!types.length || (kind !== 'string' && (types.includes(kind) || (kind === 'integer' && types.includes('number'))))) return [name, value]
  if (types.includes('string')) return [name, raw]
  throw new Error(`A(z) ${name} értéke nem megfelelő. Ezt várja: ${typeText(fieldsOf(tool)[name]!)}.`)
}

/** `--args` and the `key=value` words together. The server drops a name that it does not know without a word, so it is refused here. */
export function toolArguments(tool: McpTool, json: string | undefined, pairs: string[]): Record<string, unknown> {
  const args = { ...(json === undefined ? {} : readObjectArg(json, '--args')), ...Object.fromEntries(pairs.map((pair) => readPair(tool, pair))) }
  const unknown = Object.keys(args).filter((name) => !takes(tool, name) && name !== 'confirm')
  if (unknown.length) {
    throw new Error(`Az eszköznek nincs ilyen adata: ${unknown.join(', ')}. Ezeket ismeri: ${Object.keys(fieldsOf(tool)).join(', ') || 'egyet sem'}.`)
  }
  return args
}
