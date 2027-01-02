import type { Command } from 'commander'
import { explainParseError } from './did-you-mean.js'
import { DAILY_LIMIT_CODES, docsUrl, HasznoApiError, NetworkError } from './error.js'
import { invocationResult } from './invocation-diagnostics.js'
import { szamlazoHint } from './szamlazo-hints.js'
import { szamlazzhuHint } from './szamlazzhu-hints.js'
import { terminalJson } from './text.js'
import { localDateTime } from './time.js'

let jsonMode = () => false
let redactions: RegExp[] = []

export function configureCliErrors(isJson: () => boolean, secrets: Array<string | undefined>): void {
  jsonMode = isJson
  redactions = secrets.filter((s): s is string => Boolean(s)).sort((a, b) => b.length - a.length).map(secret => {
    const literal = secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    // A short legacy key or password can be an ordinary substring of a diagnostic code.
    const pattern = secret.length < 6 ? `(?<![\\p{L}\\p{N}_])${literal}(?![\\p{L}\\p{N}_])` : literal
    return new RegExp(pattern, 'gu')
  })
}

/** The command whose parse failed. Subcommands share one output configuration, so it cannot be captured there. */
let failing: Command | undefined

/** Manually attached Commander commands do not inherit the parent's output settings. */
export function configureCommandErrors(command: Command, wantsJson: () => boolean, argv = () => process.argv.slice(2)): void {
  // The hint below replaces Commander's bare "(Did you mean …?)" line with the whole command.
  command.showSuggestionAfterError(false)
  const error = command.error.bind(command)
  command.error = (message, options) => {
    failing = command
    return error(message, options)
  }
  command.configureOutput({
    outputError: (raw, write) => {
      const { message, hint } = explainParseError(failing ?? command, raw, argv(), redact)
      if (wantsJson()) {
        writeCliError(message.replace(/^error:\s*/i, ''), { json: true, code: 'invalid_input', hint })
      } else {
        write(hint ? `${message}${hint}\n` : message)
      }
    },
  })
  for (const child of command.commands) configureCommandErrors(child, wantsJson, argv)
}

export function redactGitHubTokens(value: string): string {
  return value.replace(/(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})/g, '[kitakarva]')
}

/** The CLI's secret redaction (configured tokens + Haszno key shapes), reused for MCP tool output. */
export function redactSecrets(value: string): string {
  return redact(value)
}

function redact(value: string): string {
  for (const secret of redactions) value = value.replace(secret, '[kitakarva]')
  // v2:… is the owner's approval code (haszno webshop publish).
  return redactGitHubTokens(value.replace(/\bv2:\S+/g, '[kitakarva]').replace(/\bhaszno_(?:live|test|oa|adm)_[A-Za-z0-9_-]+\b/g, '[kitakarva]'))
}

interface ErrorOptions {
  json?: boolean
  code?: string
  human?: string
  hint?: string
  context?: 'repo'
  /** Documentation link for errors that are not a HasznoApiError. */
  docs?: string
}

/** Data API 404s without a measurement: the identifier is usually right, so say what to try instead. */
const NO_DATA_HINTS: Record<string, string> = {
  keyword_not_found: 'Próbáld a kapcsolódó kulcsszavakat (haszno data related <kulcsszó>), vagy írd más alakban.',
  seasonality_unavailable: 'A heti érdeklődés így kérhető le: haszno data trend <kulcsszó>',
  domain_not_found: 'A domaint www nélkül írd. Adat csak a mért boltokról van.',
  ean_not_found: 'Keresd meg a terméket név alapján: haszno data find "<név>"',
  technology_not_found: 'Ellenőrizd a technológia nevét, például: WooCommerce.',
  listing_not_found: 'Keresd név alapján: haszno data places "<név>"',
}

const NEW_ADDRESS = 'Futtasd újra a parancsot: új feltöltési címet kér.'
const LOOK_AGAIN = 'Nézd meg újra az előnézetet: ugyanez a parancs --yes nélkül.'
/** Refusals of an upload and of the webshop's templates and own designs: the hint of their status would mislead. */
const WEBSHOP_HINTS: Record<string, string> = {
  upload_ticket_invalid: NEW_ADDRESS,
  upload_used: NEW_ADDRESS,
  upload_expired: NEW_ADDRESS,
  image_limit: 'Törölj a már nem használt képek közül, utána próbáld újra.',
  draft_changed: LOOK_AGAIN,
  plan_changed: LOOK_AGAIN,
  design_conflict: 'A legújabb verzió száma: haszno webshop own-designs list',
  design_in_use: 'Hol látszik: haszno webshop own-designs get <azonosító>',
}

/** Hints for our own error codes, when the command gives none. */
const OWN_HINTS: Record<string, string> = {
  unauthenticated: 'Futtasd: haszno login',
  shop_token_required: 'Futtasd: haszno login (bolt-kulcsot ment el), vagy add meg a HASZNO_API_TOKEN változót.',
  invalid_response: 'Ellenőrizd a szerver címét (--api-url, HASZNO_API_URL): haszno account doctor',
}

/** The code that our own error classes carry (CodedError, NetworkError, a command the key cannot run). */
const ownCode = (err: unknown): string | undefined => {
  const code = err instanceof Error && !(err instanceof HasznoApiError) ? (err as { code?: unknown }).code : undefined
  // A code of Node or Commander (ENOENT, commander.…) is none of ours.
  return typeof code === 'string' && /^[a-z]+(?:_[a-z]+)*$/.test(code) ? code : undefined
}

function apiHint(status: number, code?: string, context?: ErrorOptions['context'], message = '', retryAfterMs?: number): string | undefined {
  if (code && Object.hasOwn(NO_DATA_HINTS, code)) return NO_DATA_HINTS[code]
  if (code && Object.hasOwn(WEBSHOP_HINTS, code)) return WEBSHOP_HINTS[code]
  // The prepaid balance (Haszno Mailer); the daily allowance of the Data API answers 429.
  if (status === 402 && code === 'credit_limit') return 'Az egyenleget itt töltheted fel: https://haszno.com/app/api-egyenleg'
  if (code === 'sending_paused') return 'A levélküldés állapota: haszno mailer status'
  // The caller names the key to repeat it with.
  if (code === 'idempotency_in_progress') return undefined
  if (code && DAILY_LIMIT_CODES.includes(code)) {
    const when = retryAfterMs === undefined ? 'UTC éjfélkor' : `ekkor (helyi idő): ${localDateTime(new Date(Date.now() + retryAfterMs))}`
    return `A keret ${when} újul meg, addig az ismétlés nem segít.`
  }
  if (context === 'repo' && (code === 'github_not_connected' || code === 'github_token_invalid')) {
    return 'Csatlakoztasd a GitHub-fiókodat itt: https://haszno.com/app/kod-repok'
  }
  if (code === 'price_plan_stale' || code === 'price_plan_expired') return 'Készíts új árazási előnézetet: haszno products price-plan'
  if (code === 'price_plan_not_found') return 'Ellenőrizd a műveletazonosítót és a kiválasztott boltot.'
  // The key is fine, so signing in again would not help.
  if (code === 'key_not_accepted_here') return 'A kulcsod jó, de ez a cím közvetlenül nem hívható vele. Nyisd meg a funkciót itt: https://haszno.com/app, vagy hívd MCP-n keresztül (haszno_api_call).'
  if (status === 401 || code === 'unauthenticated') return 'Futtasd: haszno login'
  if (status === 403 || code === 'forbidden') return 'Ellenőrizd a token hatókörét (read/write) és a bolt-token korlátozásait.'
  if (status === 404 || code === 'not_found') return 'Ellenőrizd az azonosítót.'
  if (context !== 'repo') {
    // Many commands answer 409/422 for their own reasons: name a cause only when the server's message does.
    if (status === 409 || code === 'conflict') {
      return /\bnonce\b/i.test(message)
        ? 'Ismételt nonce: kérj új azonosítót (randomUUID), vagy keresd a GET listában az eredeti bejegyzést.'
        : 'A jelenlegi állapot nem engedi a műveletet. Olvasd be újra az adatot, és csak az alapján küldd újra.'
    }
    if (status === 422 || code === 'unprocessable') {
      return /ár-?minimum|minimális ár|árpadló|price floor/i.test(message)
        ? 'Ellenőrizd az árszintet: a javasolt ár nem lehet az ár-minimum alatt.'
        : 'A kérés tartalma szabályba ütközik: olvasd el a hibaüzenetet, és módosítsd az érintett értéket.'
    }
  }
  if (code === 'watch_too_soon' || (status === 429 && /\b10 perc múlva/.test(message))) return 'A legutóbbi átnézés találatai: haszno watchers'
  // Some routes tell only in words that a day's or an hour's allowance is used up.
  if (status === 429 && /\bholnap\b|\btomorrow\b/i.test(message)) return 'A mai keret elfogyott: ma már nem segít az ismétlés, próbáld újra holnap.'
  if (status === 429 && /\begy óra múlva|\ban hour\b/i.test(message)) return 'Az óránkénti keret elfogyott: próbáld újra egy óra múlva.'
  if (status === 429 || code === 'rate_limited') return 'Túl sok kérés — várj egy percet és próbáld újra.'
  // After a write the message itself says that the outcome is uncertain: „try again” would be wrong advice there.
  if (status >= 500 && !/bizonytalan/.test(message)) return 'A hiba a szerveren van, nem nálad. Próbáld újra néhány perc múlva.'
}

/** MCP mode: a failing command must not write to the terminal or exit — it throws a structured error instead. */
export class CliCapturedError extends Error {
  constructor(message: string, readonly code: string, readonly hint?: string, readonly docs?: string) { super(message) }
}

let captureDepth = 0

/** Runs `fn` with failCli/writeCliError throwing CliCapturedError (no stderr output, no process exit). */
export async function captureCliErrors<T>(fn: () => Promise<T>): Promise<T> {
  captureDepth++
  try { return await fn() } finally { captureDepth-- }
}

export function writeCliError(err: unknown, { json = jsonMode(), code, human, hint: fallbackHint, context, docs }: ErrorOptions = {}): void {
  if (err instanceof CliExit) throw err
  if (captureDepth > 0) {
    const apiErr = err instanceof HasznoApiError ? err : undefined
    const msg = redact(err instanceof Error ? err.message : String(err)).trim().replace(/^Hiba:\s*/, '')
    throw new CliCapturedError(msg, (typeof apiErr?.code === 'string' && apiErr.code) || code || ownCode(err) || 'command_failed', fallbackHint && redact(fallbackHint), docsUrl(apiErr?.docs ?? docs))
  }
  if (deferExit) observedFailure = invocationResult(1, err, code)
  const message = redact(err instanceof NetworkError ? err.text : err instanceof Error ? err.message : String(err))
    // A server message may quote other people's text: nothing in it may steer the terminal.
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, ' ').trim()
  const api = err instanceof HasznoApiError ? err : undefined
  const plain = (text: string) => redact(text).replace(/[\p{Cc}\p{Cf}]/gu, '')
  const apiCode = typeof api?.code === 'string' ? plain(api.code) : undefined
  const requestId = typeof api?.requestId === 'string' ? plain(api.requestId) : undefined
  const ownHint = fallbackHint && redact(fallbackHint)
  const statusHint = api && apiHint(api.status, apiCode, context, message, api.retryAfterMs)
  // Why it was refused now, and also how to repeat it without doing it twice.
  const hint = szamlazzhuHint(apiCode, api?.documentId) ?? szamlazoHint(apiCode) ?? (api?.mayHaveRun && statusHint && ownHint ? `${statusHint} ${ownHint}` : statusHint ?? ownHint)
    ?? OWN_HINTS[ownCode(err) ?? code ?? '']
    ?? (err instanceof NetworkError ? 'Ellenőrizd az internetkapcsolatot és a címet (--api-url, HASZNO_API_URL): haszno account doctor' : undefined)
  const link = docsUrl(api?.docs ?? docs)
  const docsLink = link && redact(link)
  if (json) {
    process.stderr.write(terminalJson({
      error: message, code: apiCode || code || (ownCode(err) ?? 'command_failed'), status: api?.status, requestId, documentId: api?.documentId, hint, docs: docsLink,
    }) + '\n')
    return
  }
  let text = human === undefined ? (message.startsWith('Hiba:') ? message : `Hiba: ${message}`) : redact(human).trimEnd()
  if (api) {
    text += ` (HTTP ${api.status})`
    if (apiCode) text += `  [code: ${apiCode}]`
    if (requestId) text += `  [requestId: ${requestId}]`
  }
  process.stderr.write(text + '\n')
  if (hint) process.stderr.write(`  → ${hint}\n`)
  if (docsLink) process.stderr.write(`  Dokumentáció: ${docsLink}\n`)
}

export function failCli(err: unknown, exitCode = 1, options?: ErrorOptions): never {
  writeCliError(err, { code: exitCode === 2 ? 'invalid_input' : undefined, ...options })
  exitCli(exitCode)
}

/**
 * A write that was not confirmed. A "no" typed at the prompt is a normal end (exit code 0). Without a terminal
 * nobody could be asked: that ends with exit code 1, because 0 would look like a finished write.
 */
export function declined(json: boolean, asked = process.stdin.isTTY === true): void {
  if (!asked) failCli('Nem történt semmi: a művelethez add meg a --yes kapcsolót.', 1, { json, code: 'confirmation_required' })
  // stdout is for the JSON answer, and there is none.
  if (json) process.stderr.write('Megszakítva.\n')
  else console.log('Megszakítva.')
}

export class CliExit extends Error {
  constructor(readonly exitCode: number) {
    super('CLI action ended')
  }
}

let deferExit = false
let observedFailure: ReturnType<typeof invocationResult> | undefined

export function deferCliExit(): void {
  deferExit = true
}

export function commandDiagnosticOutcome(code: number): ReturnType<typeof invocationResult> {
  return code !== 0 && observedFailure ? observedFailure : invocationResult(code)
}

export function exitCli(code: number, originalError?: unknown): never {
  if (deferExit) {
    if (originalError !== undefined) observedFailure = invocationResult(code, originalError)
    throw new CliExit(code)
  }
  process.exit(code)
}
