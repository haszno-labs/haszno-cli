/**
 * `--fields id,name,current.marginPct`: keeps only the named fields of the JSON output, so agents read less.
 *
 * It works on what a command writes to stdout, so it covers every command, whichever way it prints its JSON.
 * Text that is not one complete JSON object or array passes through unchanged. Errors go to stderr and stay complete.
 *
 * 1. Array: every item keeps the named fields. Dots also reach into nested lists: `items.sku`.
 * 2. Object: it keeps the named fields that it has itself.
 * 3. Names that only the items of its lists have ({ items: [...], total }): those items keep the named fields too.
 *    When the object has none of the names itself, its simple values stay next to the list.
 */
type Json = Record<string, unknown>

const isRecord = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value)

export function parseFields(value: string): string[] {
  return [...new Set(value.split(',').map((field) => field.trim()).filter(Boolean))]
}

export function pickFields(data: unknown, fields: string[]): { value: unknown; missing: string[]; available: string[] } {
  const found = new Set<string>()
  const available = new Set<string>()
  let records = 0

  /** `paths` are the rest of the field names below `value`, each with the full name it came from. */
  const project = (value: unknown, paths: [string[], string][]): unknown => {
    const whole = paths.filter(([path]) => !path.length)
    for (const [, field] of whole) found.add(field)
    if (whole.length) return value
    if (value === null || (Array.isArray(value) && !value.length)) {
      // Nothing in it, which does not mean that the name is wrong.
      for (const [, field] of paths) found.add(field)
      return value
    }
    if (Array.isArray(value)) return value.map((entry) => project(entry, paths)).filter((entry) => entry !== undefined)
    if (!isRecord(value)) return undefined
    const result: Json = {}
    for (const key of new Set(paths.map(([path]) => path[0]!))) {
      if (!Object.hasOwn(value, key)) continue
      const below = project(value[key], paths.filter(([path]) => path[0] === key).map(([path, field]) => [path.slice(1), field]))
      if (below !== undefined) result[key] = below
    }
    return result
  }
  const pick = (item: unknown): unknown => {
    if (!isRecord(item)) return item
    records++
    for (const key of Object.keys(item)) available.add(key)
    return project(item, fields.map((field) => [field.split('.'), field]))
  }

  let value: unknown = data
  if (Array.isArray(data)) value = data.map(pick)
  else if (isRecord(data)) {
    const has = (record: Json, field: string) => Object.hasOwn(record, field.split('.')[0]!)
    const own = fields.filter((field) => has(data, field))
    const rest = fields.filter((field) => !has(data, field))
    const lists = Object.entries(data).filter((entry): entry is [string, Json[]] =>
      Array.isArray(entry[1]) && entry[1].length > 0 && entry[1].every(isRecord) && !own.some((field) => field.split('.')[0] === entry[0]))
    const inItems = lists.filter(([, items]) => items.some((item) => rest.some((field) => has(item, field))))
    const picked = inItems.length ? inItems : own.length ? [] : lists
    const page = picked.length > 0 || isEmptyPage(data)
    if (page && !picked.length) for (const field of rest) found.add(field)
    const result = own.length || !page ? pick(data) as Json : {}
    for (const [key, entry] of Object.entries(data)) {
      if (picked.some(([name]) => name === key)) result[key] = (entry as Json[]).map(pick)
      // Scripts read `.items` of an empty page too.
      else if (Array.isArray(entry) && !entry.length && rest.length) result[key] = entry
      // Next to the items: simple values, and lists without any of the names, such as errors.
      else if (page && !own.length && (typeof entry !== 'object' || entry === null || (inItems.length && Array.isArray(entry)))) result[key] = entry
    }
    value = result
  }
  // An empty list says nothing about which fields exist.
  return { value, missing: records ? fields.filter((field) => !found.has(field)) : [], available: [...available] }
}

/** { items: [], total: 0 }: a page without items, not a record that happens to have an empty list. */
const isEmptyPage = (data: Json) =>
  Object.values(data).some((entry) => Array.isArray(entry) && !entry.length) && Object.values(data).every((entry) => typeof entry !== 'string')

/** Filters one piece of output. Keeps the layout: indented stays indented, one line stays one line. */
export function filterOutput(text: string, fields: string[], warn: (message: string) => void): string {
  if (!/^\s*[[{]/.test(text)) return text
  let data: unknown
  try { data = JSON.parse(text) } catch { return text }
  const { value, missing, available } = pickFields(data, fields)
  if (missing.length) warn(`Figyelmeztetés: nincs ilyen mező a válaszban: ${missing.join(', ')}. Elérhető mezők: ${available.join(', ')}\n`)
  return JSON.stringify(value, null, text.trim().includes('\n') ? 2 : 0) + (text.endsWith('\n') ? '\n' : '')
}

export function filterStdout(fields: string[], stdout: NodeJS.WriteStream = process.stdout): void {
  const write = stdout.write.bind(stdout) as (chunk: unknown, ...rest: unknown[]) => boolean
  stdout.write = ((chunk: unknown, ...rest: unknown[]) =>
    write(typeof chunk === 'string' ? filterOutput(chunk, fields, (message) => process.stderr.write(message)) : chunk, ...rest)
  ) as typeof stdout.write
}
