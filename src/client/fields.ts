/**
 * `--fields id,name,current.marginPct`: keeps only the named fields of the JSON output, so agents read less.
 *
 * It works on what a command writes to stdout, so it covers every command, whichever way it prints its JSON.
 * Text that is not one complete JSON object or array passes through unchanged. Errors go to stderr and stay complete.
 *
 * 1. Array: every item keeps the named fields.
 * 2. Object that has at least one of the named fields: the object itself keeps the named fields.
 * 3. Object without any of them that holds lists of objects ({ items: [...], total }): the items keep the named
 *    fields, and the object's simple values stay next to them.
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

  const pick = (item: unknown): unknown => {
    if (!isRecord(item)) return item
    records++
    for (const key of Object.keys(item)) available.add(key)
    const result: Json = {}
    for (const field of fields) {
      const path = field.split('.')
      let value: unknown = item
      for (const key of path) value = isRecord(value) && Object.hasOwn(value, key) ? value[key] : undefined
      if (value === undefined) continue
      found.add(field)
      let target = result
      for (const key of path.slice(0, -1)) {
        if (!isRecord(target[key])) target[key] = {}
        target = target[key] as Json
      }
      target[path[path.length - 1]!] = value
    }
    return result
  }

  let value: unknown
  if (Array.isArray(data)) value = data.map(pick)
  else if (isRecord(data)) {
    const isList = (entry: unknown): entry is unknown[] => Array.isArray(entry) && entry.every(isRecord)
    const direct = fields.some((field) => Object.hasOwn(data, field.split('.')[0]!))
    if (direct || !Object.values(data).some(isList)) value = pick(data)
    else {
      value = Object.fromEntries(Object.entries(data)
        .filter(([, entry]) => isList(entry) || typeof entry !== 'object' || entry === null)
        .map(([key, entry]) => [key, isList(entry) ? entry.map(pick) : entry]))
    }
  } else value = data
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
