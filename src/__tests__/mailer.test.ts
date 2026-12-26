import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Command } from 'commander'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { withBaseUrl } from '../client/mailer.js'
import { registerMailerCommands } from '../commands/mailer.js'

const dir = mkdtempSync(join(tmpdir(), 'haszno-mailer-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

/** `routes`: answers by "METHOD path"; a function is called, a Response is sent as it is. */
async function run(args: string[], routes: Record<string, unknown> = {}, apiKey: string | undefined = 'haszno_test_fixture') {
  const calls: { route: string; body?: any; key: string | null; auth: string | null }[] = []
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const url = new URL(String(input))
    expect(url.origin).toBe('https://haszno.example')
    const route = `${init!.method} ${url.pathname}${url.search}`
    const headers = new Headers(init!.headers)
    calls.push({ route, body: init!.body ? JSON.parse(String(init!.body)) : undefined, key: headers.get('idempotency-key'), auth: headers.get('authorization') })
    if (!(route in routes)) throw new Error(`unexpected ${route}`)
    const found = routes[route]
    const value = typeof found === 'function' ? found() : found
    return value instanceof Response ? value : Response.json(value)
  })
  let out = ''
  let err = ''
  let exit: number | undefined
  const spies = [
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => { out += String(chunk); return true }),
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => { err += String(chunk); return true }),
    vi.spyOn(process, 'exit').mockImplementation((code) => { exit ??= Number(code); throw new Error('exit') }),
  ]
  try {
    const program = new Command('haszno').option('--json').exitOverride()
    registerMailerCommands(program, { baseUrl: 'https://haszno.example/', apiKey, fetch, retryDelayMs: 0, readConfig: () => ({}) })
    await program.parseAsync(['mailer', ...args], { from: 'user' }).catch((error: Error) => { if (exit === undefined) throw error })
  } finally {
    for (const spy of spies) spy.mockRestore()
  }
  return { out: out.replace(/\u00a0/g, ' '), err, exit, calls }
}

const SEND = ['send', '--from', 'Bolt <info@bolt.hu>', '--to', 'anna@pelda.hu', '--subject', 'Szia', '--text', 'Helló']
const EMAILS = 'POST /api/mailer/emails'
const records = [
  { record: 'DKIM', type: 'TXT', name: 'usend._domainkey', value: `p=${'A'.repeat(220)}`, status: 'pending', recommended: false },
  { record: 'SPF', type: 'MX', name: 'mail', value: 'feedback-smtp.example', priority: 10, status: 'verified', recommended: false },
  { record: 'DMARC', type: 'TXT', name: '_dmarc', value: 'v=DMARC1; p=none;', status: 'not_started', recommended: true },
]
const domain = { id: '7', name: 'bolt.hu', status: 'pending', records }

describe('haszno mailer send', () => {
  it('sends the letter with a new idempotency key each time', async () => {
    const file = join(dir, 'számla.pdf')
    writeFileSync(file, 'PDF')
    writeFileSync(join(dir, 'level.html'), '<p>Helló</p>\n')
    const args = [
      'send', '--from', 'info@bolt.hu', '--to', 'a@x.hu, "Kiss, Béla" <b@x.hu>', '--to', 'c@x.hu', '--subject', 'Szia', '--html', `@${join(dir, 'level.html')}`,
      '--cc', 'd@x.hu', '--bcc', 'e@x.hu', '--reply-to', 'f@x.hu', '--attach', file, '--at', '2099-01-15T09:00:00+01:00', '--yes',
    ]
    const { out, calls } = await run(args, { [EMAILS]: { id: 'em_1' } })
    expect(calls[0]!.body).toEqual({
      from: 'info@bolt.hu', to: ['a@x.hu', '"Kiss, Béla" <b@x.hu>', 'c@x.hu'], subject: 'Szia', html: '<p>Helló</p>', cc: ['d@x.hu'], bcc: ['e@x.hu'], reply_to: ['f@x.hu'],
      attachments: [{ filename: 'számla.pdf', content: 'UERG' }], scheduled_at: '2099-01-15T08:00:00.000Z',
    })
    expect(calls[0]!.auth).toBe('Bearer haszno_test_fixture')
    expect(out).toContain('Ütemezve, 5 címzettnek')
    const again = await run(args, { [EMAILS]: { id: 'em_1' } })
    expect(again.calls[0]!.key).toMatch(/^[0-9a-f-]{36}$/)
    expect(again.calls[0]!.key).not.toBe(calls[0]!.key)
  })

  it('prints the answer of the server with --json', async () => {
    const { out } = await run([...SEND, '--yes', '--json'], { [EMAILS]: { id: 'em_1' } })
    expect(JSON.parse(out)).toEqual({ id: 'em_1' })
  })

  it('sends nothing without --yes, and only shows the letter with --dry-run', async () => {
    const refused = await run([...SEND, '--json'])
    expect([refused.exit, refused.calls.length, JSON.parse(refused.err).code]).toEqual([1, 0, 'confirmation_required'])
    const preview = await run([...SEND, '--dry-run'])
    expect(preview.calls).toEqual([])
    expect(preview.out).toContain('ELŐNÉZET, nem küldtünk el semmit.')
    expect(preview.out).toContain('anna@pelda.hu')
    expect(JSON.parse((await run([...SEND, '--dry-run', '--json'])).out)).toMatchObject({ dryRun: true, to: ['anna@pelda.hu'], text: 'Helló' })
  })

  it('repeats a lost answer only with the same key, and names the key when it gives up', async () => {
    const { exit, err, calls } = await run([...SEND, '--yes', '--json'], { [EMAILS]: () => { throw new DOMException('timeout', 'TimeoutError') } })
    expect(exit).toBe(1)
    expect(calls).toHaveLength(3)
    expect(new Set(calls.map((c) => c.key)).size).toBe(1)
    expect(JSON.parse(err).hint).toContain(`--idempotency-key ${calls[0]!.key}`)
    const own = await run([...SEND, '--yes', '--idempotency-key', 'rendeles-42'], { [EMAILS]: { id: 'em_1' } })
    expect(own.calls[0]!.key).toBe('rendeles-42')
  })

  it('names the key also when the first request is still running or the server failed', async () => {
    for (const [status, code] of [[409, 'idempotency_in_progress'], [500, 'internal']] as const) {
      const { err, calls } = await run([...SEND, '--yes', '--json'], { [EMAILS]: () => Response.json({ error: 'x', code }, { status, headers: { 'retry-after': '0' } }) })
      expect(JSON.parse(err).hint).toContain(calls[0]!.key)
    }
  })

  it.each([[429, 'rate_limit', 'várj egy percet'], [402, 'credit_limit', 'api-egyenleg']])('names the key when a lost answer is followed by a refusal (%i)', async (status, code, why) => {
    for (const lost of [() => { throw new TypeError('fetch failed') }, () => Response.json({ error: 'x' }, { status: 503 }), () => new Response('{"id":')]) {
      let n = 0
      const { exit, err, calls } = await run([...SEND, '--yes', '--json'], { [EMAILS]: () => (n++ ? Response.json({ error: 'Nem', code }, { status, headers: { 'retry-after': '0' } }) : lost()) })
      expect(exit).toBe(1)
      expect(JSON.parse(err).hint).toContain(why)
      expect(JSON.parse(err).hint).toContain(`--idempotency-key ${calls[0]!.key}`)
    }
    // Refused from the first try on: nothing went out, so no key.
    const refused = await run([...SEND, '--yes', '--json'], { [EMAILS]: () => Response.json({ error: 'Nem', code }, { status, headers: { 'retry-after': '0' } }) })
    expect(JSON.parse(refused.err).hint).not.toContain('--idempotency-key')
  })

  it('does not repeat a letter over the daily limit of a new sender', async () => {
    const { err, calls } = await run([...SEND, '--yes', '--json'], { [EMAILS]: () => Response.json({ error: 'Elérted a napi keretet.', code: 'new_sender_limit' }, { status: 429 }) })
    expect(calls).toHaveLength(1)
    expect(JSON.parse(err).hint).toContain('addig az ismétlés nem segít')
  })

  it('names the balance page when there is no credit, and does not try again', async () => {
    const answer = () => Response.json({ error: 'Elfogyott az egyenleged.', code: 'credit_limit', name: 'credit_limit', message: 'x', statusCode: 402 }, { status: 402 })
    const { exit, err, calls } = await run([...SEND, '--yes', '--json'], { [EMAILS]: answer })
    expect([exit, calls.length]).toEqual([1, 1])
    expect(JSON.parse(err)).toMatchObject({ error: 'Elfogyott az egyenleged.', code: 'credit_limit', status: 402, hint: expect.stringContaining('https://haszno.com/app/api-egyenleg') })
  })

  it.each([
    [['--to', 'nem-cim']], [['--at', '2099-01-15']], [['--at', '2099-02-30T09:00']], [['--at', '2020-01-15T09:00']], [['--text', '  ']], [['--text', '@/nincs/ilyen']],
    [['--attach', '/nincs/ilyen.pdf']], [['--idempotency-key', 'két szó']], [['--html', '-', '--text', '-']], [['--subject', ' ']],
  ])('refuses %j before anything is sent', async (extra) => {
    const { exit, calls } = await run([...SEND, ...extra, '--yes'])
    expect([exit, calls.length]).toEqual([2, 0])
  })

  it('refuses a letter that is too large for one request', async () => {
    const file = join(dir, 'nagy.bin')
    writeFileSync(file, Buffer.alloc(3_100_000))
    const { exit, err, calls } = await run([...SEND, '--attach', file, '--yes'])
    expect([exit, calls.length]).toEqual([2, 0])
    expect(err).toContain('túl nagy')
  })
})

describe('haszno mailer emails', () => {
  const email = { id: 'em_1', from: 'info@bolt.hu', to: ['anna@pelda.hu'], subject: 'Szia\u001b[2J', created_at: '2026-12-24T10:00:00Z', last_event: 'delivered' }

  it('lists a page and names the next one', async () => {
    const { out } = await run(['emails', 'list', '--page', '2'], { 'GET /api/mailer/emails?page=2': { object: 'list', data: [email], total: 120, page: 2, page_size: 50 } })
    expect(out).toMatch(/kézbesítve\s+\| anna@pelda\.hu\s+\| Szia\s+\| em_1/)
    expect(out).toContain('haszno mailer emails list --page 3')
    expect(out).not.toContain('\u001b')
    expect((await run(['emails', 'list', '--page', '0'])).exit).toBe(2)
  })

  it('shows one letter with its history', async () => {
    const detail = { ...email, last_event: 'bounced', text: 'Első\nMásodik', html: '<p>x</p>', events: [{ status: 'bounced', at: '2026-12-24T10:01:00Z', reason: 'nincs ilyen cím' }] }
    const { out } = await run(['emails', 'get', 'em_1'], { 'GET /api/mailer/emails/em_1': detail })
    expect(out).toContain('visszapattant: nincs ilyen cím')
    expect(out).toContain('  Első\n  Második')
  })

  it('cancels and reschedules', async () => {
    expect((await run(['emails', 'cancel', 'em_1'], { 'POST /api/mailer/emails/em_1/cancel': { object: 'email', id: 'em_1' } })).out).toContain('Visszavonva')
    const { calls } = await run(['emails', 'reschedule', 'em_1', '--at', '2099-01-15T08:00:00Z'], { 'PATCH /api/mailer/emails/em_1': { object: 'email', id: 'em_1' } })
    expect(calls[0]!.body).toEqual({ scheduled_at: '2099-01-15T08:00:00.000Z' })
  })

  it('refuses an id that would leave the path', async () => {
    const { exit, calls } = await run(['emails', 'get', '../domains'])
    expect([exit, calls.length]).toEqual([2, 0])
  })
})

describe('haszno mailer domains', () => {
  it('prints the DNS records in full after adding a domain', async () => {
    const { out, calls } = await run(['domains', 'add', 'bolt.hu'], { 'POST /api/mailer/domains': domain })
    expect(calls[0]!.body).toEqual({ name: 'bolt.hu' })
    expect(out).toContain('Típus | Név              | Prioritás | Szükséges | Állapot')
    expect(out).toContain(records[0]!.value)
    expect(out).toMatch(/MX\s+\| mail\s+\| 10\s+\| igen\s+\| rendben\s+\| feedback-smtp\.example/)
    expect(out).toMatch(/_dmarc\s+\|\s+\| ajánlott/)
    expect(out).toContain('haszno mailer domains verify 7')
  })

  it('shows the fresh state after a check', async () => {
    const { out, calls } = await run(['domains', 'verify', '7'], {
      'POST /api/mailer/domains/7/verify': { object: 'domain', id: '7' }, 'GET /api/mailer/domains/7': { ...domain, status: 'verified' },
    })
    expect(calls.map((c) => c.route)).toEqual(['POST /api/mailer/domains/7/verify', 'GET /api/mailer/domains/7'])
    expect(out).toContain('bolt.hu: rendben')
    expect(out).not.toContain('Vedd fel')
  })

  it.each(['domains', 'webhooks'])('deletes from %s only with --yes', async (kind) => {
    const route = `DELETE /api/mailer/${kind}/7`
    const refused = await run([kind, 'delete', '7'])
    expect([refused.exit, refused.calls.length]).toEqual([1, 0])
    expect((await run([kind, 'delete', '7', '--yes'], { [route]: { id: '7', deleted: true } })).calls.map((c) => c.route)).toEqual([route])
  })

  it('lists the domains', async () => {
    expect((await run(['domains', 'list'], { 'GET /api/mailer/domains': { data: [domain] } })).out).toMatch(/bolt\.hu \| ellenőrzés alatt \| 7/)
    expect((await run(['domains', 'list'], { 'GET /api/mailer/domains': { data: [] } })).out).toContain('haszno mailer domains add')
  })
})

describe('haszno mailer webhooks', () => {
  const webhook = { id: 'wh_1', endpoint: 'https://bolt.hu/hook', events: ['email.delivered'], status: 'enabled', last_success_at: null, last_failure_at: null, failures: 2 }

  it('shows the signing secret of a new webhook', async () => {
    const { out, calls } = await run(['webhooks', 'add', webhook.endpoint, '--events', 'email.delivered, email.bounced'], { 'POST /api/mailer/webhooks': { ...webhook, signing_secret: 'whsec_x' } })
    expect(calls[0]!.body).toEqual({ endpoint: webhook.endpoint, events: ['email.delivered', 'email.bounced'] })
    expect(out).toContain('Aláíró titok: whsec_x')
    expect((await run(['webhooks', 'add', 'http://bolt.hu/hook', '--events', 'x'])).exit).toBe(2)
  })

  it('lists and tests webhooks', async () => {
    expect((await run(['webhooks', 'list'], { 'GET /api/mailer/webhooks': { data: [webhook] } })).out).toMatch(/bekapcsolva\s+\| –\s+\| 2\s+\| wh_1/)
    expect((await run(['webhooks', 'test', 'wh_1'], { 'POST /api/mailer/webhooks/wh_1/test': {} })).out).toContain('haszno mailer webhooks calls wh_1')
    const call = { id: 'c_1', type: 'webhook.test', status: 'FAILED', attempt: 2, response_status: 500, created_at: '2026-12-24T10:00:00Z' }
    const route = 'GET /api/mailer/webhooks/wh_1/calls'
    expect((await run(['webhooks', 'calls', 'wh_1'], { [route]: { data: [call, { ...call, response_status: null }] } })).out).toMatch(/webhook\.test\s+\| FAILED\s+\| 2\s+\| 500[\s\S]+\| –/)
    expect((await run(['webhooks', 'calls', 'wh_1'], { [route]: { data: [] } })).out).toContain('Még nem hívtuk')
  })
})

describe('haszno mailer status, stats, env', () => {
  const overview = {
    active: true, ready: true, base_url: 'https://haszno.example/api/mailer', domains: { total: 2, verified: 1 }, balance_credits: 12000, credits_per_recipient: 3,
    usage: { month_recipients: 1500, free_per_month: 3000, free_left: 1500, today_recipients: 40, free_per_day: 100, credits_this_month: 0 },
  }

  it('shows usage and balance', async () => {
    const routes = { 'GET /api/mailer/overview': overview }
    expect((await run(['status'], routes)).out).toContain('Egyenleg:   12 000 kredit')
    expect(JSON.parse((await run(['status', '--json'], routes)).out)).toEqual(overview)
    expect((await run(['status'], { 'GET /api/mailer/overview': { ...overview, ready: false } })).out).toContain('nem érhető el')
  })

  it('says that sending is stopped, and the daily limit of a new sender', async () => {
    const { out } = await run(['status'], { 'GET /api/mailer/overview': { ...overview, sending: 'paused', sending_message: 'Túl sok levél pattant vissza.', new_sender_per_day: 200 } })
    expect(out).toContain('ÁLL, egyetlen levél sem megy ki. Túl sok levél pattant vissza.')
    expect(out).toContain('legfeljebb 200 címzettnek')
    expect((await run(['status'], { 'GET /api/mailer/overview': { ...overview, sending: 'ok', sending_message: null, new_sender_per_day: null } })).out).not.toMatch(/ÁLL|Új feladó/)
  })

  it('shows the days and the total', async () => {
    const day = { sent: 10, delivered: 9, opened: 5, clicked: 1, bounced: 1, complained: 0 }
    const { out } = await run(['stats', '--days', '30'], { 'GET /api/mailer/stats?days=30': { days: 30, totals: day, series: [{ date: '2026-12-24', ...day }] } })
    expect(out).toMatch(/2026-12-24 \| 10/)
    expect(out).toMatch(/Összesen\s+\| 10/)
  })

  it('prints the base URL of the server in use and never the key', async () => {
    const { out, calls } = await run(['env'])
    expect(calls).toEqual([])
    expect(out).toMatch(/^RESEND_BASE_URL=https:\/\/haszno\.example\/api\/mailer\n# RESEND_API_KEY/)
    expect(out + (await run(['env', '--json'])).out).not.toContain('haszno_test_fixture')
  })

  it('writes the base URL into an .env file and keeps the other lines', async () => {
    const file = join(dir, '.env')
    writeFileSync(file, 'A=1\nRESEND_BASE_URL=https://old.example\nRESEND_API_KEY=re_1')
    await run(['env', '--write', file])
    expect(readFileSync(file, 'utf8')).toBe('A=1\nRESEND_BASE_URL=https://haszno.example/api/mailer\nRESEND_API_KEY=re_1')
    expect(withBaseUrl('A=1', 'u')).toBe('A=1\nRESEND_BASE_URL=u\n')
    expect(withBaseUrl('', 'u')).toBe('RESEND_BASE_URL=u\n')
    expect(withBaseUrl('export RESEND_BASE_URL="x"\r\nB=2\r\n', 'u')).toBe('export RESEND_BASE_URL=u\r\nB=2\r\n')
  })
})
