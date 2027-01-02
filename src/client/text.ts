/** Plain-text output shared by the store and restock commands. */
import { stripVTControlCharacters } from 'node:util'
import type { Command } from 'commander'
import { failCli } from './cli-error.js'
import { resolveConnection } from './config.js'
import { CodedError } from './error.js'
import type { HttpOptions } from './http.js'
import { McpToolError } from './mcp.js'

/** Shop, product and supplier names are written by other people: no control characters may reach the terminal. */
export const clean = (value: unknown): string => typeof value === 'string' || typeof value === 'number'
  ? stripVTControlCharacters(String(value)).replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim()
  : ''

export const cut = (value: string, max: number): string => (value.length > max ? `${value.slice(0, max - 1)}…` : value)

export const whole = (n: number): string => Math.round(n).toLocaleString('hu-HU')

export const wantsJson = (cmd: Command): boolean => cmd.optsWithGlobals<{ json?: boolean }>().json === true

/** JSON that is safe on a terminal too: JSON.stringify escapes ESC, but leaves the control characters from U+007F to U+009F and those that turn the direction of the text as they are. */
export const terminalJson = (value: unknown, indent = 0) =>
  JSON.stringify(value, null, indent).replace(/[\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)

export const printJson = (value: unknown): void => { process.stdout.write(terminalJson(value, 2) + '\n') }

export const printLines = (lines: string[]): void => { process.stdout.write(lines.join('\n') + '\n') }

export function table(header: string[], rows: string[][]): string[] {
  const widths = header.map((name, i) => Math.max(name.length, ...rows.map((row) => row[i]!.length)))
  const line = (row: string[]) => row.map((cell, i) => cell.padEnd(widths[i]!)).join(' | ').trimEnd()
  return [line(header), widths.map((w) => '-'.repeat(w)).join('-+-'), ...rows.map(line)]
}

/** For a subcommand that also runs by default: it then gets a mistyped subcommand as an extra word, which must not be ignored. */
export function refuseExtraWords(cmd: Command): void {
  if (!cmd.args.length) return
  if (cmd.parent!.args[0] === cmd.name()) failCli(`Felesleges szó a parancs végén: "${cmd.args[0]}". Súgó: haszno help ${cmd.parent!.name()} ${cmd.name()}`, 2, { json: wantsJson(cmd) })
  ;(cmd.parent as unknown as { unknownCommand(): never }).unknownCommand()
}

/**
 * Without credentials the server could answer with example data, which must not look like the shop's own.
 * Returns the options with the login of this moment: a command of several calls stays with its shop when the saved login changes.
 */
export function requireLogin(opts: HttpOptions, json: boolean): HttpOptions {
  const now = resolveConnection(opts, process.env, opts.readConfig)
  if (!now.apiKey && !now.basicAuth) failCli('Ehhez be kell jelentkezni.', 1, { json, code: 'unauthenticated', hint: 'Futtasd: haszno login' })
  return { ...opts, ...now }
}

/** A key limited to some areas is not offered the tools of the others, and an older server does not have the newest ones. */
export const notOffered = (error: unknown) => (error instanceof McpToolError && /^(?:MCP error -32602: )?Tool \w+ (?:not found|disabled)/.test(error.message)
  ? new CodedError('Ezt a szerver ennek a kulcsnak nem kínálja. Lehet, hogy a szerver még nem ismeri, vagy a kulcs csak más területekhez való: haszno account me', 'not_available') : error)

/** Checks the sign-in, loads the answer and prints it as JSON or text; an error ends the command with exit code 1. */
export async function answer<T>(cmd: Command, opts: HttpOptions, load: (http: HttpOptions) => Promise<T>, lines: (value: T) => string[], hintFor?: (error: unknown) => string | undefined): Promise<void> {
  const json = wantsJson(cmd)
  const http = requireLogin(opts, json)
  let value: T
  try {
    value = await load(http)
  } catch (error) {
    return failCli(notOffered(error), 1, { json, hint: hintFor?.(error) })
  }
  if (json) printJson(value)
  else printLines(lines(value))
}

// E-mail addresses; 9–15 digits with any space or dash between them, but no ISO date; and a local number cut in parts (555-1234).
// Letters may stand right beside the digits (4567x12), so a UUID that is no e-mail address is matched first and kept.
const UUID = /[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}(?![^\s@]{0,90}@)/i
const CONTACT = new RegExp(`${UUID.source}|${/[^\s@]{1,128}@[^\s@]+|(?!\d{4}-\d\d-\d\d)\+?(?<!\d)\d(?:[\s\p{Cf}\p{Pd}()./]{0,3}\d){8,14}(?!\d)|(?<!\d)\d{3}[\s\p{Cf}\p{Pd}./]{1,2}\d{2}[\s\p{Cf}\p{Pd}./]{0,2}\d{2}(?!\d)|(?<!\d)(?!(?:19|20)\d\d\D{1,3}(?:19|20)\d\d)\d{4}[\s\p{Cf}\p{Pd}./]{1,3}\d{4}(?!\d)/u.source}`, 'giu')

// customerTel, tel_number: a word of its own, so that „hotel” stays.
const TEL = /(?:^tel|[_ -]tel|[a-z]Tel|(?:^|[_ -])TEL)(?:$|[A-Z_ -]|no$|num)/
/** What these hold tells where and to whom something goes; a small number (a fee, an id) and a yes or no do not. */
const PERSON = /^(?:billing|shipping|delivery|recipient|invoice|contact|addressee)(?:[_ -]?(?:to|info|data|details|contact|party))?$/i

/** A bare number as long as a telephone number, unless the field is an id, a time or an amount. */
const isLongNumber = (key: string, item: unknown) => typeof item === 'number' && item >= 1e8 && item < 1e15 && !/id$|number$|at$|time|date|gross|net|total|sum|amount|price|cost|value|revenue|spent|paid|fee|count/i.test(key)

/** An order, article or parcel number may be as long as a telephone number: in its own field it stays, when it is written like one (HU-2027-00012345). */
const isIdentifier = (key: string, item: unknown) => typeof item === 'string' && /id$|number$|^(?:sku|ean|gtin|barcode)$/i.test(key) && /^#?(?!.*(?:tel|phone|mob|whatsapp))(?:(?:[a-z_]+|(?:19|20)\d\d)-)*\w+$/i.test(item)

const isPerson = (key: string, item: unknown) => PERSON.test(key) && !!item && typeof item !== 'boolean' && !(typeof item === 'number' && item < 1e6)

// Contact details can also occur in nested cart data and in the message itself.
export function visible(value: unknown, contact = false, sanitize = true): unknown {
  if (Array.isArray(value)) return value.map(item => visible(item, contact, sanitize))
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value)
      .filter(([key, item]) => contact || !(TEL.test(key) || isPerson(key, item) || isLongNumber(key, item) || /e[-_ ]?mail|phone|mobile|telefon|whatsapp|viber|^tel(?:$|[_ -]|no$|num)|address|street|postal|postcode|zip(?:$|[_ -]?code)|line[_ -]?\d|(?:customer|contact|buyer|first|last|full|billing|shipping|delivery|recipient)[_ -]?(?:name|city)/i.test(key)))
      .map(([key, item]) => [String(visible(key, contact, sanitize)), isIdentifier(key, item) ? item : visible(item, contact, sanitize)]))
  }
  if (typeof value !== 'string') return value
  const text = sanitize ? clean(value) : value
  return contact ? text : text.replace(CONTACT, found => (UUID.test(found) && !found.includes('@') ? found : '***'))
}

/** The same for a failed call: the server may name the person in its sentence or its code, and a refused argument is quoted. */
export function visibleError(error: unknown, contact = false): unknown {
  if (error instanceof Error && !contact) {
    error.message = String(visible(error.message, false, false))
    const { code } = error as { code?: unknown }
    if (typeof code === 'string') Object.assign(error, { code: visible(code) })
  }
  return error
}
