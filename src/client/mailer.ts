/** Haszno Mailer (/api/mailer, field names as in Resend): answers, and what a letter is put together from. */
import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { failCli } from './cli-error.js'

export interface MailerEmail { id: string; from: string; to: string[]; subject: string; created_at: string; last_event: string }
export interface EmailDetail extends MailerEmail { html?: string | null; text?: string | null; scheduled_at?: string | null; events?: { status: string; at: string; reason?: string | null }[] }
export interface DnsRecord { record: string; type: string; name: string; value: string; priority?: number | null; status: string; recommended?: boolean }
export interface MailerDomain { id: string; name: string; status: string; created_at?: string; records?: DnsRecord[] }
export interface MailerWebhook {
  id: string; endpoint: string; events: string[]; status: string; last_success_at?: string | null; last_failure_at?: string | null; failures?: number
  /** Only in the answer that created it. */
  signing_secret?: string
}
export interface MailerOverview {
  active: boolean; ready: boolean; base_url?: string
  /** Not "ok": nothing goes out, and the message says why. An older server leaves these out. */
  sending?: string; sending_message?: string | null
  /** Recipients a day while the sender is new. */
  new_sender_per_day?: number | null
  domains: { total: number; verified: number }
  usage: { month_recipients: number; free_per_month: number; free_left: number; today_recipients: number; free_per_day: number; credits_this_month: number }
  balance_credits: number; credits_per_recipient: number
}
export interface WebhookCall { id: string; type: string; status: string; attempt: number; response_status: number | null; created_at: string }
export interface StatCounts { sent: number; delivered: number; opened: number; clicked: number; bounced: number; complained: number }
export interface MailerStats { days: number; totals: StatCounts; series: (StatCounts & { date: string })[] }

export interface Letter {
  from: string; to: string[]; subject: string; html?: string; text?: string; cc?: string[]; bcc?: string[]; reply_to?: string[]
  attachments?: { filename: string; content: string }[]; scheduled_at?: string
}

/** The server takes at most 4.5 MB in one request. */
const MAX_LETTER_BYTES = 4_000_000

/** Values of a repeatable flag, each possibly a comma-separated list; a comma inside quotes belongs to the name. */
export function addresses(values: string[] | undefined, flag: string, json: boolean): string[] | undefined {
  if (!values) return undefined
  const list = values.flatMap((value) => value.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)).map((value) => value.trim()).filter(Boolean)
  const wrong = list.find((value) => !/^[^\s@<>]+@[^\s@<>]+$|<[^\s@<>]+@[^\s@<>]+>$/.test(value))
  if (!list.length || wrong !== undefined) {
    failCli(`Érvénytelen e-mail-cím (${flag}): "${wrong ?? ''}". Így add meg: anna@bolt.hu vagy "Kiss Anna <anna@bolt.hu>".`, 2, { json })
  }
  return list
}

export function attachments(files: string[] | undefined, json: boolean): Letter['attachments'] {
  return files?.map((file) => {
    try {
      return { filename: basename(file), content: readFileSync(file).toString('base64') }
    } catch {
      return failCli(`Nem olvasható melléklet: ${file}`, 2, { json })
    }
  })
}

export function checkSize(letter: Letter, json: boolean): void {
  if (Buffer.byteLength(JSON.stringify(letter)) > MAX_LETTER_BYTES) {
    failCli('A levél túl nagy: a szöveg és a mellékletek együtt legfeljebb kb. 3 MB lehetnek.', 2, { json, hint: 'Tedd fel a fájlt valahová, és a levélbe a linkjét írd.' })
  }
}

/** --at: ISO time, local unless it names a zone. A date alone is refused, because JavaScript would read it as midnight UTC. */
export function sendTime(value: string, json: boolean): string {
  const parts = /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?$/.exec(value.trim())
  const at = parts ? new Date(value.trim()) : undefined
  // JavaScript turns 30 February into 2 March.
  const realDay = parts && Number(parts[3]) <= new Date(Date.UTC(Number(parts[1]), Number(parts[2]), 0)).getUTCDate()
  if (!at || !realDay || Number.isNaN(at.getTime())) {
    return failCli(`Érvénytelen --at időpont: "${value}". Példa: 2027-01-15T09:00 (helyi idő) vagy 2027-01-15T08:00:00Z.`, 2, { json })
  }
  if (at.getTime() <= Date.now()) return failCli(`A --at időpont már elmúlt: ${value}`, 2, { json })
  return at.toISOString()
}

/** Sets RESEND_BASE_URL in the text of an .env file and leaves every other line alone. */
export function withBaseUrl(env: string, url: string): string {
  const line = /^([ \t]*(?:export[ \t]+)?)RESEND_BASE_URL[ \t]*=.*$/gm
  const next = env.replace(line, (_all, before: string) => `${before}RESEND_BASE_URL=${url}`)
  if (env.search(line) >= 0) return next
  return `${env}${env && !env.endsWith('\n') ? '\n' : ''}RESEND_BASE_URL=${url}\n`
}
