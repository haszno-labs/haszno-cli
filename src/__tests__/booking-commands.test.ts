/** The booking commands against answers and field names as the API really has them (api/src/modules/booking). */
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Command } from 'commander'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createClient } from '../client/index.js'
import { registerBookingCommands } from '../commands/booking.js'

afterEach(() => { process.exitCode = undefined })

async function run(args: string[], answer: unknown = {}) {
  const calls: { method: string; path: string; body?: unknown }[] = []
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const url = new URL(String(input))
    calls.push({ method: init!.method!, path: url.pathname, ...(init!.body ? { body: JSON.parse(String(init!.body)) } : {}) })
    return Response.json(answer)
  })
  let out = ''
  let err = ''
  let exit: number | undefined
  const spies = [
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => { out += String(chunk); return true }),
    vi.spyOn(console, 'log').mockImplementation((text) => { out += `${String(text)}\n` }),
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => { err += String(chunk); return true }),
    vi.spyOn(process, 'exit').mockImplementation((code) => { exit ??= Number(code); throw new Error('exit') }),
  ]
  try {
    const program = new Command('haszno').option('--json').exitOverride()
    registerBookingCommands(program, createClient({ baseUrl: 'https://haszno.example', apiKey: 'haszno_test_fixture', fetch, readConfig: () => ({}) }))
    await program.parseAsync(['booking', ...args], { from: 'user' }).catch((error: Error) => { if (exit === undefined) throw error })
  } finally {
    for (const spy of spies) spy.mockRestore()
  }
  return { out: out.replace(/\u00a0/g, ' '), err, exit, calls, body: calls[0]?.body }
}

function file(value: unknown): string {
  const path = join(mkdtempSync(join(tmpdir(), 'haszno-booking-')), 'in.json')
  writeFileSync(path, JSON.stringify(value))
  return path
}

describe('booking hours set', () => {
  it('sends the days as the rows the server stores; a closed day has no row', async () => {
    const rows = [{ weekday: 0, opensMin: 540, closesMin: 1020 }, { weekday: 5, opensMin: 480, closesMin: 750 }]
    const { out, body } = await run(['hours', 'set', file({ hours: [
      { day: 'mon', open: '09:00', close: '17:00' }, { day: 'sat', open: '8:00', close: '12:30' }, { day: 'sun', open: null, close: null },
    ] })], { hours: rows.map((r) => ({ resourceId: null, ...r })) })
    expect(body).toEqual({ rows })
    expect(out).toMatch(/hétfő\s+09:00 – 17:00/)
    expect(out).toMatch(/szombat\s+08:00 – 12:30/)
    expect(out).toMatch(/vasárnap\s+zárva/)
  })

  it('takes the rows of an export as they are', async () => {
    const rows = [{ resourceId: 2, weekday: 1, opensMin: 600, closesMin: 660 }]
    expect((await run(['hours', 'set', file(rows)], { hours: rows })).body).toEqual({ rows })
  })

  it.each([
    [{ day: 'hétfő', open: '09:00', close: '17:00' }], [{ day: 'mon', open: '9', close: '17:00' }],
    [{ day: 'mon', open: '17:00', close: '09:00' }], [{ day: 'mon', open: '09:00' }], [{ day: 'mon', opens: '09:00', closes: '17:00' }], [{ day: 'mon' }],
    [{ day: 'mon', open: null, close: null }], [{ weekday: 0, opens: 540 }], ['mon'], [null], [{ day: 'mon', open: '24:30', close: '25:00' }],
  ])('refuses %j before anything is replaced', async (row) => {
    const { exit, calls } = await run(['hours', 'set', file([row])])
    expect([exit, calls]).toEqual([2, []])
  })
})

it.each([[null], [[]], ['x'], [{ hours: ['mon'] }], [{ hours: [{ day: 'mon', opens: '09:00' }] }]])('booking apply refuses %j', async (config) => {
  const { exit, err, calls } = await run(['apply', file(config), '--yes'])
  expect([exit, calls]).toEqual([2, []])
  expect(err).not.toContain('TypeError')
})

describe('booking service', () => {
  const service = { id: 3, name: 'Vágás', description: '', durationMin: 30, priceHuf: 5000, bufferMin: 0, resourceIds: [], active: true }

  it('sends the price as priceHuf, and leaves out what was not given (the server refuses null)', async () => {
    const { out, body } = await run(['service', 'add', '--name', 'Vágás', '--duration', '30', '--price', '5000'], service)
    expect(body).toEqual({ name: 'Vágás', durationMin: 30, priceHuf: 5000 })
    expect(out).toContain('5000 Ft')
    expect((await run(['service', 'add', '--name', 'Vágás', '--duration', '30'], service)).body).toEqual({ name: 'Vágás', durationMin: 30 })
    expect((await run(['service', 'update', '3', '--price', '6000'], service)).body).toEqual({ priceHuf: 6000 })
  })

  it('lists the services', async () => {
    const { out } = await run(['service', 'list'], { services: [service, { ...service, id: 4, priceHuf: 0 }] })
    expect(out).toContain('5000 Ft')
    expect(out).toContain('ár nincs')
  })
})

it('booking resource: says that a description is not saved', async () => {
  const { out, err, body } = await run(['resource', 'add', '--name', 'Anna', '--description', 'x'], { id: 1, name: 'Anna', kind: 'staff', capacity: 1, active: true })
  expect(body).toEqual({ name: 'Anna' })
  expect(out).toContain('Anna')
  expect(err).toContain('nem lett elmentve')
  expect((await run(['resource', 'list'], { resources: [{ id: 1, name: 'Anna', active: true }] })).out).toContain('Anna')
})

describe('booking closure add', () => {
  it('keeps the special opening hours', async () => {
    const { out, body } = await run(['closure', 'add', '--date', '2026-12-31', '--open', '09:00', '--close', '12:00', '--label', 'Szilveszter'],
      { id: 7, date: '2026-12-31', closed: false, opensMin: 540, closesMin: 720, note: 'Szilveszter' })
    expect(body).toEqual({ date: '2026-12-31', closed: false, opensMin: 540, closesMin: 720, note: 'Szilveszter' })
    expect(out).toContain('09:00 – 12:00  (Szilveszter)')
  })

  it('closes the whole day only when no time was given', async () => {
    const { out, body } = await run(['closure', 'add', '--date', '2026-12-25'], { id: 8, date: '2026-12-25', closed: true, opensMin: null, closesMin: null, note: '' })
    expect(body).toEqual({ date: '2026-12-25', closed: true })
    expect(out).toContain('zárva')
    const half = await run(['closure', 'add', '--date', '2026-12-25', '--open', '09:00'])
    expect([half.exit, half.calls]).toEqual([2, []])
  })
})

describe('booking status, export and apply', () => {
  const page = { name: 'Szalon', slug: 'szalon', preset: 'salon', published: false, settings: { theme: { accent: '#0f766e' } }, publicUrl: 'https://haszno.com/szalon/foglalas' }
  const checklist = { hasPage: true, hasService: true, hasResource: false, hasHours: false, published: false }
  const setup = { page, services: [], resources: [], hours: [], exceptions: [], checklist, nextStep: 'Add at least one resource' }

  it('shows the checklist and the next command', async () => {
    const { out } = await run(['status'], setup)
    expect(out).toContain('[x]  Van aktív szolgáltatás')
    expect(out).toContain('[ ]  Nyitvatartás beállítva')
    expect(out).toContain('haszno booking resource add')
    expect(out).not.toContain('undefined')
  })

  it('works before the page exists', async () => {
    const { out, exit } = await run(['status'], { ...setup, page: null, checklist: { ...checklist, hasPage: false, hasService: false } })
    expect(exit).toBeUndefined()
    expect(out).toContain('még nincs létrehozva')
  })

  it('exports what apply takes back', async () => {
    const exported = JSON.parse((await run(['export'], setup)).out)
    expect(exported.page).toEqual({ name: 'Szalon', slug: 'szalon', preset: 'salon', settings: { theme: { accent: '#0f766e' } } })
    const { body } = await run(['apply', file(exported)], { applied: false, dryRun: true, changes: [] })
    expect(body).toEqual({ ...exported, dryRun: true })
  })

  it('puts the theme of an older export where the server reads it, and converts the days', async () => {
    const { body } = await run(['apply', file({ theme: { accent: '#ff0000' }, hours: [{ day: 'mon', open: '09:00', close: '17:00' }] }), '--yes'], { applied: true, changes: ['x'] })
    expect(body).toEqual({ page: { settings: { theme: { accent: '#ff0000' } } }, hours: [{ weekday: 0, opensMin: 540, closesMin: 1020 }] })
  })
})

it('booking appointments: shows Hungarian time', async () => {
  const { out } = await run(['appointments', '--from', '2026-12-01', '--to', '2026-12-31'], { appointments: [{
    id: 1, serviceId: 3, serviceName: 'Vágás', resourceId: 1, resourceName: 'Anna', startsAt: '2026-12-28T09:00:00.000Z', endsAt: '2026-12-28T09:30:00.000Z',
    customerName: 'Teszt', customerEmail: '', customerPhone: '', status: 'booked', note: 'ablaknál',
  }] })
  expect(out).toContain('2026-12-28 10:00–10:30  Vágás')
  expect(out).toContain('Megjegyzés: ablaknál')
})

it('lets no text of a visitor or of the shop steer the terminal', async () => {
  const evil = 'x\u001b]0;cím\u0007\u001b[2J\u009b31m\u202e\r'
  const service = { id: 1, name: evil, description: evil, durationMin: 30, priceHuf: 0, bufferMin: 0, resourceIds: [], active: true }
  const answers: [string[], unknown][] = [
    [['appointments', '--from', '2026-12-01', '--to', '2026-12-31'], { appointments: [{
      id: 1, serviceName: evil, resourceName: evil, startsAt: '2026-12-28T09:00:00Z', endsAt: '2026-12-28T09:30:00Z',
      customerName: evil, customerPhone: evil, customerEmail: evil, status: evil, note: evil,
    }] }],
    [['service', 'list'], { services: [service] }],
    [['resource', 'list'], { resources: [{ id: 1, name: evil, active: true }] }],
    [['closure', 'add', '--date', '2026-12-25'], { id: 1, date: evil, closed: true, opensMin: null, closesMin: null, note: evil }],
    [['apply', file({})], { applied: false, changes: [evil] }],
    [['theme', 'set', '--headline', 'x'], { theme: { headline: evil, buttonLabel: evil } }],
    [['publish', '--yes'], { published: true, publicUrl: evil }],
  ]
  for (const [args, answer] of answers) {
    const { out, exit } = await run(args, answer)
    expect(exit).toBeUndefined()
    expect(out).toContain('x')
    expect(out, args.join(' ')).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202e]/)
  }
})
