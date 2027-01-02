import { clean } from './text.js'

// Escape an existing apostrophe too, so decoding never loses one.
function cell(value: unknown): string {
  let text = String(value ?? '')
  if (process.stdout.isTTY) text = clean(text)
  else text = text.replace(/(?![\r\n\t])[\p{Cc}\p{Cf}]/gu, '')
  if (/^'|^\s*[=+@-]/.test(text)) text = "'" + text
  return /[;",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text
}

export function printCsv<T>(rows: T[], columns: (keyof T)[]): void {
  const line = (values: unknown[]) => values.map(cell).join(';')
  console.log([line(columns), ...rows.map(row => line(columns.map(key => row[key])))].join('\r\n'))
}

// Stock files split physical lines first. Here a quoted field can span lines.
export function parseCsv(input: string) {
  const text = input.replace(/^\uFEFF/, '')
  const rows: { line: number; cells: string[] }[] = []
  let line = 1, start = 1
  let separator = '', value = ''
  let quoted = false, closed = false
  let cells: string[] = []
  const invalid = () => new Error(`${start}. sor: hibás idézőjel.`)
  for (let i = 0; i <= text.length; i++) {
    const c = text[i] ?? '\n'
    if (quoted && c === '"') {
      if (text[i + 1] === '"') { value += '"'; i++ }
      else { quoted = false; closed = true }
      continue
    }
    const newline = c === '\n' || c === '\r'
    if (newline && (c !== '\r' || text[i + 1] !== '\n')) line++
    if (quoted) { value += c; continue }
    if (!separator && (c === ';' || c === ',')) separator = c
    if (newline || c === separator) {
      cells.push(value.replace(/^'(?='|\s*[=+@-])/, ''))
      value = ''
      closed = false
      if (newline) {
        if (cells.some(s => s.trim())) rows.push({ line: start, cells })
        cells = []
        start = line
      }
    } else if (closed) throw invalid()
    else if (c === '"') {
      if (value) throw invalid()
      quoted = true
    } else value += c
  }
  if (quoted) throw invalid()
  return rows
}
