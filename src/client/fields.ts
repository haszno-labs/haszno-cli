/**
 * `--fields id,name,current.marginPct`: keeps only the named fields of the JSON output, so agents read less.
 *
 * It works on what a command writes to stdout, so it covers every command, whichever way it prints its JSON.
 * Text that is not one complete JSON object or array passes through unchanged. Errors go to stderr and stay complete.
 *
 * - Array: every item keeps the named fields.
 * - Record: it keeps the named fields and nothing else, so personal data that was not asked for stays out.
 * - Page, an object without an `id` that holds a list ({ items: [...], total }): the items keep the named fields.
 *   The simple values stay, and so do lists that have none of the names (errors).
 *
 * Dots reach nested values and lists: `current.marginPct`, `items.sku`.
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
    // An empty value does not mean that the name is wrong.
    const empty = value === null || (Array.isArray(value) && !value.length)
    for (const [path, field] of paths) if (empty || !path.length) found.add(field)
    if (empty) return value
    let result: unknown
    if (Array.isArray(value)) result = value.map((entry) => project(entry, paths)).filter((entry) => entry !== undefined)
    else if (isRecord(value)) {
      const picked: Json = {}
      for (const key of new Set(paths.flatMap(([path]) => path.slice(0, 1)))) {
        if (!Object.hasOwn(value, key)) continue
        const below = project(value[key], paths.filter(([path]) => path[0] === key).map(([path, field]) => [path.slice(1), field]))
        if (below !== undefined) picked[key] = below
      }
      result = picked
    }
    return paths.some(([path]) => !path.length) ? value : result
  }
  const paths = fields.map((field): [string[], string] => [field.split('.'), field])
  const pick = (item: unknown): unknown => {
    if (!isRecord(item)) return item
    records++
    for (const key of Object.keys(item)) available.add(key)
    return project(item, paths)
  }

  let value: unknown = data
  if (Array.isArray(data)) value = data.map(pick)
  else if (isRecord(data)) {
    const lists = Object.entries(data).filter((entry): entry is [string, unknown[]] => Array.isArray(entry[1]))
    value = !lists.length || Object.hasOwn(data, 'id') ? pick(data) : pickPage(data, lists)
  }

  function pickPage(page: Json, lists: [string, unknown[]][]): Json {
    const named = (record: unknown) => isRecord(record) && paths.some(([path]) => Object.hasOwn(record, path[0]!))
    const own = project(page, paths) as Json
    const withNames = lists.filter(([key, items]) => !Object.hasOwn(own, key) && items.some(named)).map(([key]) => key)
    // No name fits anything: filter all lists, so that the warning can say which fields the items have.
    const targets = withNames.length || Object.keys(own).length ? withNames : lists.map(([key]) => key)
    const result: Json = {}
    for (const [key, entry] of Object.entries(page)) {
      if (Object.hasOwn(own, key)) result[key] = own[key]
      else if (targets.includes(key)) result[key] = (entry as unknown[]).map(pick)
      else if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) result[key] = entry
    }
    return result
  }
  // An empty list says nothing about which fields exist.
  return { value, missing: records ? fields.filter((field) => !found.has(field)) : [], available: [...available] }
}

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
