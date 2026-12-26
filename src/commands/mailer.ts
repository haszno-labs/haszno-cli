/**
 * CLI commands — Haszno Mailer: e-mail sending for developers (/api/mailer).
 *
 *   haszno mailer status                                  domains, usage, balance
 *   haszno mailer send --from … --to … --subject … --text …   sends a letter; asks first, or --yes
 *   haszno mailer emails list|get|cancel|reschedule
 *   haszno mailer domains list|add|get|verify|delete
 *   haszno mailer webhooks list|add|test|calls|delete
 *   haszno mailer stats [--days 7|30]
 *   haszno mailer env [--write <file>]                    RESEND_BASE_URL for a project that uses the resend package
 *
 * `send` carries an Idempotency-Key, so the client repeats it safely after a lost answer. When that fails too, the error
 * names the key to repeat it with. The other writes are sent once.
 *
 * Exit codes: 0 success, 1 server error or not confirmed, 2 bad input.
 */
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { Option, type Command } from 'commander'
import { declined, failCli } from '../client/cli-error.js'
import { resolveConnection } from '../client/config.js'
import { HasznoApiError } from '../client/error.js'
import { del, get, patch, post, type HttpOptions } from '../client/http.js'
import {
  addresses, attachments, checkSize, sendTime, withBaseUrl, type DnsRecord, type EmailDetail, type Letter, type MailerDomain, type MailerEmail,
  type MailerOverview, type MailerStats, type MailerWebhook, type StatCounts, type WebhookCall,
} from '../client/mailer.js'
import { parseWhole } from '../client/numbers.js'
import { assertSecureUrl } from '../client/secure-url.js'
import { answer, clean, cut, printJson, printLines, requireLogin, table, wantsJson, whole } from '../client/text.js'
import { localDateTime } from '../client/time.js'
import { askConfirm, isTTY } from './api.js'
import { textArg } from './stores.js'

const BASE = '/api/mailer'
const KEYS_PAGE = 'https://haszno.com/app/api-kulcsok'

const EVENTS: Record<string, string> = {
  queued: 'sorban áll', scheduled: 'ütemezve', sent: 'elküldve', delivered: 'kézbesítve', opened: 'megnyitva', clicked: 'kattintottak rajta',
  bounced: 'visszapattant', complained: 'spamnek jelölték', failed: 'sikertelen', suppressed: 'letiltott címzett', cancelled: 'visszavonva',
}
const STATUS: Record<string, string> = {
  verified: 'rendben', pending: 'ellenőrzés alatt', failed: 'hibás', not_started: 'még nincs beállítva', enabled: 'bekapcsolva', disabled: 'kikapcsolva',
}
const word = (words: Record<string, string>, value: string) => (Object.hasOwn(words, value) ? words[value]! : clean(value))

function when(value: string | null | undefined): string {
  const at = new Date(value ?? NaN)
  return Number.isNaN(at.getTime()) ? '–' : localDateTime(at)
}

/** Text of several lines, indented; nothing in it can steer the terminal. */
const block = (text: string, max = 5000) => cut(text, max).split(/\r?\n/).map((line) => `  ${clean(line)}`)

function idPath(kind: 'emails' | 'domains' | 'webhooks', id: string, cmd: Command, rest = ''): string {
  if (!/^[\w-]+$/.test(id)) failCli(`Érvénytelen azonosító: "${id}". Az azonosítók: haszno mailer ${kind} list`, 2, { json: wantsJson(cmd) })
  return `${BASE}/${kind}/${id}${rest}`
}

async function confirmed(yes: boolean | undefined, question: () => string | Promise<string>, json: boolean): Promise<boolean> {
  if (yes || (isTTY() && await askConfirm(await question()))) return true
  declined(json)
  return false
}

// ── Output ──────────────────────────────────────────────────────────────────

function statusLines(o: MailerOverview): string[] {
  const { usage: u, domains: d } = o
  if (!o.ready) return ['A Haszno Mailer most nem érhető el. Próbáld később.']
  return [
    `Haszno Mailer: ${o.active ? 'bekapcsolva' : 'még nem használod, az első domainnel bekapcsol'}`,
    ...(o.sending && o.sending !== 'ok' ? [`A levélküldés most ÁLL, egyetlen levél sem megy ki.${o.sending_message ? ` ${clean(o.sending_message)}` : ''}`] : []),
    `Domainek:   ${d.total}, ebből küldésre kész: ${d.verified}`,
    `E hónapban: ${whole(u.month_recipients)} címzett, az ingyenes ${whole(u.free_per_month)} címzettből maradt ${whole(u.free_left)}`,
    `Ma:         ${whole(u.today_recipients)} címzett (naponta legfeljebb ${whole(u.free_per_day)} ingyenes)`,
    ...(o.new_sender_per_day == null ? [] : [`Új feladó:  egyelőre naponta legfeljebb ${whole(o.new_sender_per_day)} címzettnek küldhetsz; ez a keret az első két hétben nő`]),
    `Egyenleg:   ${whole(o.balance_credits)} kredit; e hónapban a Mailer ${whole(u.credits_this_month)} kreditet használt (az ingyenes felett ${whole(o.credits_per_recipient)} kredit címzettenként)`,
    ...(d.total ? [] : ['', 'Első lépés: haszno mailer domains add <domain>']),
  ]
}

function recordTable(records: DnsRecord[]): string[] {
  const [head, line, ...rows] = table(['Típus', 'Név', 'Prioritás', 'Szükséges', 'Állapot', 'Érték'], records.map((r) => [
    clean(r.type), clean(r.name), r.priority == null ? '' : String(r.priority), r.recommended ? 'ajánlott' : 'igen', word(STATUS, r.status), clean(r.value),
  ]))
  // The value is last and never cut, because it is copied from here; the rule need not be as long as a DKIM key.
  return [head!, line!.slice(0, 100), ...rows]
}

function domainLines(d: MailerDomain): string[] {
  const id = clean(d.id)
  return [
    `${clean(d.name)}: ${word(STATUS, d.status)}  (azonosító: ${id})`,
    ...(d.records?.length ? ['', ...recordTable(d.records)] : []),
    ...(d.status === 'verified' ? [] : ['', 'Vedd fel ezeket a DNS-rekordokat a domain szolgáltatójánál, majd:', `haszno mailer domains verify ${id}`]),
  ]
}

const COUNTS: [keyof StatCounts, string][] = [
  ['sent', 'Elküldve'], ['delivered', 'Kézbesítve'], ['opened', 'Megnyitva'], ['clicked', 'Kattintás'], ['bounced', 'Visszapattant'], ['complained', 'Spam'],
]

function letterLines(letter: Letter): string[] {
  return [
    `Feladó:     ${clean(letter.from)}`,
    `Címzett:    ${letter.to.map(clean).join(', ')}`,
    ...(letter.cc ? [`Másolat:    ${letter.cc.map(clean).join(', ')}`] : []),
    ...(letter.bcc ? [`Titkos:     ${letter.bcc.map(clean).join(', ')}`] : []),
    ...(letter.reply_to ? [`Válaszcím:  ${letter.reply_to.map(clean).join(', ')}`] : []),
    `Tárgy:      ${clean(letter.subject)}`,
    ...(letter.scheduled_at ? [`Kiküldés:   ${when(letter.scheduled_at)} (helyi idő)`] : []),
    ...(letter.attachments ?? []).map((a) => `Melléklet:  ${clean(a.filename)} (${whole(Buffer.byteLength(a.content, 'base64') / 1024)} kB)`),
    ...(letter.html === undefined ? [] : [`HTML:       ${whole(letter.html.length)} karakter`]),
    ...(letter.text === undefined ? [] : ['Szöveg:', ...block(letter.text, 1500)]),
  ]
}

// ── Commands ────────────────────────────────────────────────────────────────

interface SendOptions {
  from: string; to: string[]; subject: string; html?: string; text?: string; cc?: string[]; bcc?: string[]; replyTo?: string[]
  attach?: string[]; at?: string; idempotencyKey?: string; dryRun?: boolean; yes?: boolean
}

function letterOf(o: SendOptions, json: boolean): Letter {
  if (!o.subject.trim()) failCli('A --subject nem lehet üres.', 2, { json })
  if (o.html === '-' && o.text === '-') failCli('A szabványos bemenet csak egy helyre kell: --html - vagy --text -', 2, { json })
  const letter: Letter = {
    from: addresses([o.from], '--from', json)!.join(', '),
    to: addresses(o.to, '--to', json)!,
    cc: addresses(o.cc, '--cc', json),
    bcc: addresses(o.bcc, '--bcc', json),
    reply_to: addresses(o.replyTo, '--reply-to', json),
    subject: o.subject.trim(),
    html: o.html === undefined ? undefined : textArg(o.html),
    text: o.text === undefined ? undefined : textArg(o.text),
    attachments: attachments(o.attach, json),
    scheduled_at: o.at === undefined ? undefined : sendTime(o.at, json),
  }
  if (!letter.html?.trim() && !letter.text?.trim()) failCli('A levélnek nincs szövege: add meg a --text vagy a --html kapcsolót.', 2, { json })
  checkSize(letter, json)
  return letter
}

function registerSend(mailer: Command, opts: HttpOptions): void {
  mailer.command('send').description('Levél küldése. Küldés előtt megkérdez; kérdés nélkül: --yes, csak előnézet: --dry-run')
    .requiredOption('--from <cím>', 'feladó egy ellenőrzött domainről, pl. "Bolt <info@bolt.hu>"')
    .requiredOption('--to <cím...>', 'címzett; több is lehet, ismételve vagy vesszővel')
    .requiredOption('--subject <tárgy>', 'a levél tárgya')
    .option('--html <html>', 'HTML-tartalom: szöveg, @fájl vagy - (szabványos bemenet)')
    .option('--text <szöveg>', 'szöveges tartalom: szöveg, @fájl vagy - (szabványos bemenet)')
    .option('--cc <cím...>', 'másolatot kap')
    .option('--bcc <cím...>', 'titkos másolatot kap')
    .option('--reply-to <cím...>', 'ide érkezik a válasz')
    .option('--attach <fájl...>', 'melléklet; összesen kb. 3 MB')
    .option('--at <idő>', 'későbbi kiküldés, pl. 2027-01-15T09:00 (helyi idő) vagy 2027-01-15T08:00:00Z')
    .option('--idempotency-key <kulcs>', 'ugyanazzal a kulccsal a levél csak egyszer megy ki (alapból minden futás újat kap)')
    .option('--dry-run', 'csak előnézet, nem küldi el')
    .option('--yes', 'küldés kérdés nélkül')
    .action(async (o: SendOptions, cmd: Command) => {
      const json = wantsJson(cmd)
      if (o.idempotencyKey !== undefined && !/^[\x21-\x7e]{1,200}$/.test(o.idempotencyKey)) {
        failCli('Az --idempotency-key 1–200 ékezet és szóköz nélküli karakter lehet.', 2, { json })
      }
      const letter = letterOf(o, json)
      if (o.dryRun) {
        const files = letter.attachments?.map((a) => ({ filename: a.filename, bytes: Buffer.byteLength(a.content, 'base64') }))
        return json ? printJson({ dryRun: true, ...letter, ...(files && { attachments: files }) }) : printLines(['ELŐNÉZET, nem küldtünk el semmit.', '', ...letterLines(letter)])
      }
      requireLogin(opts, json)
      if (!await confirmed(o.yes, () => `${letterLines(letter).join('\n')}\n\nElküldöd?`, json)) return
      const idempotencyKey = o.idempotencyKey ?? randomUUID()
      const recipients = letter.to.length + (letter.cc?.length ?? 0) + (letter.bcc?.length ?? 0)
      await answer(cmd, opts, () => post<{ id: string }>(`${BASE}/emails`, letter, { ...opts, idempotencyKey }), ({ id }) => [
        letter.scheduled_at ? `Ütemezve, ${recipients} címzettnek megy ki ekkor: ${when(letter.scheduled_at)}` : `Elküldve ${recipients} címzettnek.`,
        `Azonosító: ${clean(id)}`,
        `Mi lett vele: haszno mailer emails get ${clean(id)}`,
      ], (error) => {
        // Refused at the first try: nothing went out.
        if (error instanceof HasznoApiError && !error.mayHaveRun && error.status < 500 && error.code !== 'idempotency_in_progress') return undefined
        return `Hogy biztosan ne menjen ki kétszer, 24 órán belül futtasd újra ugyanezt ezzel: --idempotency-key ${idempotencyKey}`
      })
    })
}

function registerEmails(mailer: Command, opts: HttpOptions): void {
  const emails = mailer.command('emails').description('Az elküldött és ütemezett levelek')

  emails.command('list').description('A levelek, a legújabb elöl')
    .option('--page <n>', 'oldalszám', '1')
    .action((o: { page: string }, cmd: Command) => {
      const page = parseWhole(o.page)
      if (!(page >= 1)) failCli(`Érvénytelen --page érték: "${o.page}".`, 2, { json: wantsJson(cmd) })
      return answer(cmd, opts, () => get<{ data: MailerEmail[]; total: number; page_size: number }>(`${BASE}/emails?page=${page}`, opts), ({ data, total, page_size }) => (data.length ? [
        ...table(['Idő', 'Állapot', 'Címzett', 'Tárgy', 'Azonosító'], data.map((e) => [
          when(e.created_at), word(EVENTS, e.last_event), cut(e.to.map(clean).join(', '), 40), cut(clean(e.subject), 50), clean(e.id),
        ])),
        '', `Összesen ${whole(total)} levél.${page * page_size < total ? ` Következő oldal: haszno mailer emails list --page ${page + 1}` : ''}`,
      ] : [total ? `Ezen az oldalon már nincs levél (összesen ${whole(total)}).` : 'Még nem küldtél levelet.']))
    })

  emails.command('get <id>').description('Egy levél tartalma és története')
    .action((id: string, _o: object, cmd: Command) => {
      const path = idPath('emails', id, cmd)
      return answer(cmd, opts, () => get<EmailDetail>(path, opts), (e) => [
        `Állapot:    ${word(EVENTS, e.last_event)}`, `Feladó:     ${clean(e.from)}`, `Címzett:    ${e.to.map(clean).join(', ')}`,
        `Tárgy:      ${clean(e.subject)}`, `Létrehozva: ${when(e.created_at)}`,
        ...(e.scheduled_at ? [`Kiküldés:   ${when(e.scheduled_at)} (helyi idő)`] : []),
        ...(e.events?.length ? ['', 'Történet:', ...e.events.map((v) => `  ${when(v.at)}  ${word(EVENTS, v.status)}${v.reason ? `: ${clean(v.reason)}` : ''}`)] : []),
        ...(e.text ? ['', 'Szöveg:', ...block(e.text)] : []),
        ...(e.html ? ['', `HTML: ${whole(e.html.length)} karakter, a teljes tartalom: --json`] : []),
      ])
    })

  emails.command('cancel <id>').description('Egy ütemezett levél visszavonása')
    .action((id: string, _o: object, cmd: Command) => {
      const path = idPath('emails', id, cmd, '/cancel')
      return answer(cmd, opts, () => post<unknown>(path, {}, opts), () => ['Visszavonva, a levél nem megy ki.'])
    })

  emails.command('reschedule <id>').description('Egy ütemezett levél új időpontja')
    .requiredOption('--at <idő>', 'pl. 2027-01-15T09:00 (helyi idő) vagy 2027-01-15T08:00:00Z')
    .action((id: string, o: { at: string }, cmd: Command) => {
      const path = idPath('emails', id, cmd)
      const scheduled_at = sendTime(o.at, wantsJson(cmd))
      return answer(cmd, opts, () => patch<unknown>(path, { scheduled_at }, opts), () => [`Új időpont: ${when(scheduled_at)} (helyi idő)`])
    })
}

function registerDomains(mailer: Command, opts: HttpOptions): void {
  const domains = mailer.command('domains').description('A domainek, amelyekről küldesz, és a DNS-rekordjaik')

  domains.command('list').description('A domainek és az állapotuk')
    .action((_o: object, cmd: Command) => answer(cmd, opts, () => get<{ data: MailerDomain[] }>(`${BASE}/domains`, opts), ({ data }) => (data.length
      ? table(['Domain', 'Állapot', 'Azonosító'], data.map((d) => [clean(d.name), word(STATUS, d.status), clean(d.id)]))
      : ['Még nincs domained. Hozzáadás: haszno mailer domains add <domain>'])))

  domains.command('add <name>').description('Domain hozzáadása; kiírja a beállítandó DNS-rekordokat')
    .action((name: string, _o: object, cmd: Command) =>
      answer(cmd, opts, () => post<MailerDomain>(`${BASE}/domains`, { name: name.trim() }, opts), domainLines))

  domains.command('get <id>').description('Egy domain állapota és DNS-rekordjai')
    .action((id: string, _o: object, cmd: Command) => {
      const path = idPath('domains', id, cmd)
      return answer(cmd, opts, () => get<MailerDomain>(path, opts), domainLines)
    })

  domains.command('verify <id>').description('A DNS-rekordok ellenőrzésének indítása')
    .action((id: string, _o: object, cmd: Command) => {
      const path = idPath('domains', id, cmd)
      return answer(cmd, opts, async () => {
        await post<unknown>(`${path}/verify`, {}, opts)
        return get<MailerDomain>(path, opts)
      }, (d) => [...domainLines(d), ...(d.status === 'verified' ? [] : ['', `Az ellenőrzés a háttérben fut. Nézd meg egy perc múlva: haszno mailer domains get ${clean(d.id)}`])])
    })

  domains.command('delete <id>').description('Domain törlése; megkérdez, kérdés nélkül: --yes').option('--yes', 'törlés kérdés nélkül')
    .action(async (id: string, o: { yes?: boolean }, cmd: Command) => {
      const path = idPath('domains', id, cmd)
      requireLogin(opts, wantsJson(cmd))
      const question = async () => `Törlöd ezt a domaint: ${clean((await get<MailerDomain>(path, opts)).name)}? Utána nem küldhetsz róla levelet, postafiókból sem.`
      if (!await confirmed(o.yes, question, wantsJson(cmd))) return
      await answer(cmd, opts, () => del<unknown>(path, opts), () => ['A domain törölve.'])
    })
}

function registerWebhooks(mailer: Command, opts: HttpOptions): void {
  const webhooks = mailer.command('webhooks').description('Értesítés a saját szerverednek a levelek sorsáról')

  webhooks.command('list').description('A webhookok és az állapotuk')
    .action((_o: object, cmd: Command) => answer(cmd, opts, () => get<{ data: MailerWebhook[] }>(`${BASE}/webhooks`, opts), ({ data }) => (data.length
      ? table(['Cím', 'Események', 'Állapot', 'Utolsó siker', 'Hibák', 'Azonosító'], data.map((w) => [
        clean(w.endpoint), w.events.map(clean).join(', '), word(STATUS, w.status), when(w.last_success_at), String(w.failures ?? 0), clean(w.id),
      ])) : ['Még nincs webhookod. Hozzáadás: haszno mailer webhooks add <url> --events email.delivered,email.bounced'])))

  webhooks.command('add <url>').description('Új webhook; az aláíró titkot csak most mutatja meg')
    .requiredOption('--events <lista>', 'események vesszővel, pl. email.delivered,email.bounced')
    .action((endpoint: string, o: { events: string }, cmd: Command) => {
      const json = wantsJson(cmd)
      if (!/^https:\/\/\S+$/i.test(endpoint)) failCli('A webhook címe https:// kezdetű legyen.', 2, { json })
      const events = o.events.split(',').map((event) => event.trim()).filter(Boolean)
      if (!events.length) failCli('Adj meg legalább egy eseményt, pl. --events email.delivered', 2, { json })
      return answer(cmd, opts, () => post<MailerWebhook>(`${BASE}/webhooks`, { endpoint, events }, opts), (w) => [
        `Létrejött: ${clean(w.endpoint)}`, `Azonosító: ${clean(w.id)}`,
        ...(w.signing_secret ? [`Aláíró titok: ${clean(w.signing_secret)}`, 'A titok később nem olvasható ki, most mentsd el.'] : []),
        `Próba: haszno mailer webhooks test ${clean(w.id)}`,
      ])
    })

  webhooks.command('test <id>').description('Próbahívás a webhook címére')
    .action((id: string, _o: object, cmd: Command) => {
      const path = idPath('webhooks', id, cmd)
      return answer(cmd, opts, () => post<unknown>(`${path}/test`, {}, opts), () => ['A próbahívás elindult.', `Az eredménye: haszno mailer webhooks calls ${id}`])
    })

  webhooks.command('calls <id>').description('A webhook utolsó hívásai és a szervered válaszai')
    .action((id: string, _o: object, cmd: Command) => {
      const path = idPath('webhooks', id, cmd, '/calls')
      return answer(cmd, opts, () => get<{ data: WebhookCall[] }>(path, opts), ({ data }) => (data.length
        ? table(['Idő', 'Esemény', 'Állapot', 'Próbálkozás', 'HTTP-válasz'], data.map((call) => [
          when(call.created_at), clean(call.type), clean(call.status), String(call.attempt), call.response_status == null ? '–' : String(call.response_status),
        ])) : ['Még nem hívtuk ezt a webhookot.']))
    })

  webhooks.command('delete <id>').description('Webhook törlése; megkérdez, kérdés nélkül: --yes').option('--yes', 'törlés kérdés nélkül')
    .action(async (id: string, o: { yes?: boolean }, cmd: Command) => {
      const path = idPath('webhooks', id, cmd)
      requireLogin(opts, wantsJson(cmd))
      if (!await confirmed(o.yes, () => `Törlöd a webhookot (${id})?`, wantsJson(cmd))) return
      await answer(cmd, opts, () => del<unknown>(path, opts), () => ['A webhook törölve.'])
    })
}

export function registerMailerCommands(program: Command, opts: HttpOptions): void {
  const mailer = program.command('mailer').description('Haszno Mailer: levélküldés a saját domainedről, a Resend helyett (API és resend csomag)')

  mailer.command('status').description('Domainek, felhasználás és egyenleg')
    .action((_o: object, cmd: Command) => answer(cmd, opts, () => get<MailerOverview>(`${BASE}/overview`, opts), statusLines))
  registerSend(mailer, opts)
  registerEmails(mailer, opts)
  registerDomains(mailer, opts)
  registerWebhooks(mailer, opts)

  mailer.command('stats').description('Kézbesítés, megnyitás és visszapattanás naponta')
    .addOption(new Option('--days <n>', 'időszak napokban').choices(['7', '30']).default('7'))
    .action((o: { days: string }, cmd: Command) => answer(cmd, opts, () => get<MailerStats>(`${BASE}/stats?days=${o.days}`, opts), ({ totals, series }) =>
      table(['Nap', ...COUNTS.map(([, name]) => name)], [
        ...series.map((day) => [clean(day.date), ...COUNTS.map(([key]) => whole(day[key]))]),
        ['Összesen', ...COUNTS.map(([key]) => whole(totals[key]))],
      ])))

  mailer.command('env').description('A resend csomagot használó projekt beállítása: RESEND_BASE_URL. A kulcsot sosem írja ki')
    .option('--write <fájl>', 'beírja a RESEND_BASE_URL sort ebbe a fájlba, pl. .env')
    .action((o: { write?: string }, cmd: Command) => {
      const json = wantsJson(cmd)
      const url = `${resolveConnection(opts, process.env, opts.readConfig).baseUrl}${BASE}`
      assertSecureUrl(url)
      if (o.write !== undefined) {
        try {
          writeFileSync(o.write, withBaseUrl(existsSync(o.write) ? readFileSync(o.write, 'utf8') : '', url), { mode: 0o600 })
        } catch {
          failCli(`Nem írható: ${o.write}`, 1, { json })
        }
      }
      if (json) return printJson({ RESEND_BASE_URL: url, written: o.write ?? null, api_key: { variable: 'RESEND_API_KEY', where: KEYS_PAGE } })
      const key = `RESEND_API_KEY: a Haszno API-kulcsod (nem a Resend kulcsa). Itt készíts egyet a Haszno Mail területhez: ${KEYS_PAGE}`
      // The printed form is itself a valid .env fragment.
      printLines(o.write === undefined ? [`RESEND_BASE_URL=${url}`, `# ${key}`] : [`Beírva ide: ${o.write}`, `RESEND_BASE_URL=${url}`, key])
    })
}
