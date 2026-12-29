/**
 * `--fields id,name,current.marginPct`: keeps only the named fields of the JSON output, so agents read less.
 *
 * It works on what a command writes to stdout, so it covers every command, whichever way it prints its JSON.
 * Text that is not one complete JSON object or array passes through unchanged. Errors go to stderr and stay complete.
 *
 * The result holds the named fields and nothing else, so personal data that was not asked for stays out:
 * - In an array, of every item.
 * - In an object, its own fields. Names that it does not have are looked up in the items of its lists, so
 *   `id` works on { items: [...], total } too. Add `total` to keep that as well.
 * - Dots reach nested values and lists: `current.marginPct`, `items.sku`.
 */
import { terminalJson } from './text.js'
import { sanitize } from '../tui/screen.js'

type Json = Record<string, unknown>

const isRecord = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value)

export function parseFields(value: string): string[] {
  return [...new Set(value.split(',').map((field) => field.trim()).filter(Boolean))]
}

export function pickFields(data: unknown, fields: string[]): { value: unknown; missing: string[]; available: string[] } {
  const found = new Set<string>()
  const absent = new Set<string>()
  const maybe = new Set<string>()
  const available = new Set<string>()

  /** `paths` are the rest of the field names below `value`, each with the full name it came from. */
  const project = (value: unknown, paths: [string[], string][]): unknown => {
    for (const [path, field] of paths) if (!path.length) found.add(field)
    let result: unknown
    if (value === null || (Array.isArray(value) && !value.length)) {
      // An empty value does not show whether the name is right.
      for (const [, field] of paths) maybe.add(field)
      return value
    }
    if (Array.isArray(value)) result = value.map((entry) => project(entry, paths)).filter((entry) => entry !== undefined)
    else if (isRecord(value)) {
      const picked: Json = {}
      for (const key of new Set(paths.flatMap(([path]) => path.slice(0, 1)))) {
        const below = paths.filter(([path]) => path[0] === key)
        const part = Object.hasOwn(value, key) ? project(value[key], below.map(([path, field]) => [path.slice(1), field])) : undefined
        if (part === undefined) for (const [, field] of below) absent.add(field)
        else picked[key] = part
      }
      result = picked
    }
    return paths.some(([path]) => !path.length) ? value : result
  }
  const pick = (item: unknown): unknown => {
    if (!isRecord(item)) return item
    for (const key of Object.keys(item)) available.add(key)
    return project(item, fields.map((field) => [field.split('.'), field]))
  }

  let value: unknown = data
  if (Array.isArray(data)) value = data.map(pick)
  else if (isRecord(data)) {
    const has = (record: unknown, field: string) => isRecord(record) && Object.hasOwn(record, field.split('.')[0]!)
    const others = fields.filter((field) => !has(data, field))
    const hasItems = Object.values(data).some((entry) => Array.isArray(entry) && entry.some(isRecord))
    const result = pick(data) as Json
    for (const [key, list] of others.length ? Object.entries(data) : []) {
      if (!Array.isArray(list) || Object.hasOwn(result, key)) continue
      if (!list.length) {
        // The names may belong to its items, and scripts read `.items` of an empty page too.
        result[key] = list
        if (!hasItems) for (const field of others) { absent.delete(field); maybe.add(field) }
      } else if (list.some((item) => others.some((field) => has(item, field)))) result[key] = list.filter(isRecord).map(pick)
      else for (const item of list) if (isRecord(item)) for (const name of Object.keys(item)) available.add(name)
    }
    value = result
  }
  const missing = fields.filter((field) => !found.has(field) && (absent.has(field) || (!maybe.has(field) && available.size > 0)))
  return { value, missing, available: [...available] }
}

/** Filters one piece of output. Keeps the layout: indented stays indented, one line stays one line. */
export function filterOutput(text: string, fields: string[], warn: (message: string) => void, compact = false): string {
  if (!/^\s*[[{]/.test(text)) return text
  let data: unknown
  try { data = JSON.parse(text) } catch { return text }
  const { value, missing, available } = fields.length ? pickFields(data, fields) : { value: data, missing: [], available: [] }
  if (missing.length) warn(sanitize(`Figyelmeztetés: nincs ilyen mező a válaszban: ${missing.join(', ')}. Elérhető mezők: ${available.join(', ')}`) + '\n')
  return terminalJson(value, !compact && text.trim().includes('\n') ? 2 : 0) + (text.endsWith('\n') ? '\n' : '')
}

export function filterStdout(fields: string[], stdout: NodeJS.WriteStream = process.stdout, compact = false): void {
  const write = stdout.write.bind(stdout) as (chunk: unknown, ...rest: unknown[]) => boolean
  stdout.write = ((chunk: unknown, ...rest: unknown[]) =>
    write(typeof chunk === 'string' ? filterOutput(chunk, fields, (message) => process.stderr.write(message), compact) : chunk, ...rest)
  ) as typeof stdout.write
}
