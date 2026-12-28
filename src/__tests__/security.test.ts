/** haszno security: findings, and a CI gate that never passes on something nobody looked at. */
import { describe, expect, it } from 'vitest'
import { registerSecurityCommands } from '../commands/security.js'
import { type Answers, runCommand, ToolError } from './run-command.js'

const LIST = 'api GET /api/shop-security'
const run = (args: string[], answers: Answers = {}, options = {}) => runCommand(registerSecurityCommands, ['security', ...args], answers, options)

const none = { critical: 0, high: 0, moderate: 0, low: 0, unknown: 0 }
const finding = (severity: string, over = {}) => ({
  id: 'GHSA-1', title: 'Idegen kód\u001b[2J futhat', severity, url: 'https://example.com/a', fixedIn: '3.1.4', cve: 'CVE-2026-1', name: 'form', packageTitle: 'Űrlap', version: '3.1.0', status: 'open', ...over,
})
const now = () => new Date(Date.now() - 3_600_000).toISOString()
const site = (over = {}) => ({ id: 7, kind: 'woocommerce', name: 'Teaház', state: 'ok', packages: 24, unknownPackages: 0, readAt: now(), checkedAt: now(), counts: none, findings: [], ...over })
const answer = (...sites: unknown[]) => ({ [LIST]: { sites, mayManage: false, mailOn: true } })
const bad = (severity: string) => site({ counts: { ...none, [severity]: 1 }, findings: [finding(severity), finding('low', { status: 'dismissed', title: 'Elengedett' })] })

describe('haszno security', () => {
  it('shows the open findings, and never calls a site safe', async () => {
    const { out, exit } = await run([], answer(bad('high'), site({ id: 8, name: 'Pékség', unknownPackages: 2 })))
    expect(exit).toBe(0)
    expect(out).toContain('[magas] Űrlap 3.1.0: Idegen kód futhat')
    expect(out).toContain('Javítva ebben: 3.1.4  CVE-2026-1')
    expect(out).not.toContain('Elengedett')
    expect(out).toContain('Nincs ismert sérülékenység az összevetett csomagokban')
    expect(out).toContain('2 csomagról nincs adat')
    expect(out).toContain('haszno security plan 7')
    expect(out).not.toMatch(/biztonságos/i)
  })

  it('says why a site is not fully checked', async () => {
    const { out } = await run([], answer(site({ state: 'limited' }), site({ id: 8, checkedAt: null })))
    expect(out.match(/NEM TELJES/g)).toHaveLength(2)
    expect(out).not.toContain('Nincs ismert')
  })
})

describe('haszno security --fail-on', () => {
  const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString()
  it.each([
    ['woocommerce', 2.9, 0], ['woocommerce', 3.1, 4], ['node', 6.9, 0], ['node', 7.1, 4],
  ])('a package list of a %s site read %d days ago ends with %i', async (kind, days, code) => {
    const { exit, out } = await run(['--fail-on', 'high'], answer(site({ kind, readAt: daysAgo(days) })))
    expect(exit).toBe(code)
    expect(out).toContain('Csomagok beolvasva: 20')
    if (code) expect(out).toContain('napnál régebbi')
  })

  it('packages left out of the watch are no pass, and a known finding still decides', async () => {
    const { exit, out } = await run(['--fail-on', 'high'], answer(site({ kind: 'node', leftOut: 2 })))
    expect(exit).toBe(4)
    expect(out).toContain('2 csomag kimaradt a figyelésből')
    expect(out).not.toContain('Nincs ismert')
    expect((await run(['--fail-on', 'high'], answer({ ...bad('high'), leftOut: 2 }))).exit).toBe(3)
    expect((await run(['--fail-on', 'high'], answer(site({ unknownPackages: 2 })))).exit).toBe(0)
    expect((await run(['--fail-on', 'high'], answer(site({ readAt: null })))).exit).toBe(4)
  })

  it.each([
    ['high', 'high', 3], ['high', 'critical', 3], ['critical', 'critical', 3], ['critical', 'high', 0], ['high', 'moderate', 0],
  ])('%s with an open %s finding ends with %i', async (level, severity, code) => {
    const { exit, out } = await run(['--fail-on', level], answer(bad(severity)))
    expect(exit).toBe(code)
    expect(out).toContain(code ? 'HIBA: 1 nyitott' : 'Rendben: nincs nyitott')
  })

  it.each([
    ['a shop that did not answer', answer(site({ state: 'failed' }))], ['a list that is not compared yet', answer(site({ checkedAt: null }))],
    ['an old comparison', answer(site({ checkedAt: '2026-01-01T00:00:00Z' }))], ['a finding of unknown severity', answer(bad('unknown'))], ['no site at all', answer()],
    ['example data', { [LIST]: { ...answer(site())[LIST], demo: true } }], ['an answer without counts', answer(site({ counts: undefined }))], ['an answer of another shape', { [LIST]: { ok: true } }],
    ['a server error', { [LIST]: new ToolError('Hiba (503): Most nem megy') }], ['a refused key', { [LIST]: () => Response.json({ error: 'Nem.' }, { status: 401 }) }],
    ['no connection', { [LIST]: () => { throw new TypeError('fetch failed') } }], ['a page instead of JSON', { [LIST]: () => new Response('<html>') }],
  ])('%s is no pass: 4', async (_what, answers) => {
    expect((await run(['--fail-on', 'critical'], answers as Answers)).exit).toBe(4)
  })

  it('needs a sign-in: 4, and refuses another level: 2', async () => {
    expect((await run(['--fail-on', 'high'], answer(site()), { apiKey: '' })).exit).toBe(4)
    expect((await run(['--fail-on', 'low'], answer(site()))).exit).toBe(2)
    expect((await run(['--site', 'x'])).exit).toBe(2)
  })

  it('a known finding decides also when another site was not checked, and --json carries the verdict', async () => {
    const { exit, json } = await run(['--fail-on', 'high', '--json'], answer(bad('critical'), site({ id: 8, state: 'off' })))
    expect(exit).toBe(3)
    expect(json().verdict).toEqual({ failOn: 'high', result: 'found', open: 1, reasons: ['Teaház (8): a bekötése most nem működik'] })
  })

  it('looks at one site with --site', async () => {
    const answers = answer(site(), site({ id: 8, state: 'off' }))
    expect((await run(['--fail-on', 'high', '--site', '7'], answers)).exit).toBe(0)
    expect((await run(['--fail-on', 'high', '--site', '8'], answers)).exit).toBe(4)
    expect((await run(['--fail-on', 'high', '--site', '9'], answers)).exit).toBe(4)
  })

  it('a cut answer is no pass, but the counts of the cut site are known', async () => {
    const long = (severity: string) => site({ counts: { ...none, [severity]: 60 }, findings: Array.from({ length: 60 }, () => finding(severity)) })
    const moderate = await run(['--fail-on', 'high'], answer(long('moderate'), site({ id: 8 })))
    expect(moderate.exit).toBe(4)
    expect(moderate.out).toContain('HIÁNYOS LISTA')
    expect((await run(['--fail-on', 'high', '--site', '7'], answer(long('moderate')))).exit).toBe(0)
    expect((await run(['--fail-on', 'high', '--site', '8'], answer(long('moderate'), site({ id: 8 })))).exit).toBe(4)
    expect((await run(['--fail-on', 'high'], answer(long('high')))).exit).toBe(3)
  })
})

describe('haszno security plan', () => {
  it('shows what could be updated and starts nothing', async () => {
    const plan = {
      state: 'ready', autoOn: false, repoId: null,
      items: [{ name: 'form', title: 'Űrlap', from: '3.1.0', to: '3.1.4', state: 'todo' }, { name: 'gallery', title: null, from: '5.0', to: null, state: 'skipped', why: 'no_fix' }],
      last: { id: 1, state: 'partly', createdAt: now(), finishedAt: now(), checks: [{ name: 'home', state: 'passed' }, { name: 'cart', state: 'unknown' }], prUrl: null },
    }
    const { out, calls } = await run(['plan', '7'], { 'api GET /api/shop-security/sites/7/repair': plan })
    expect(calls).toHaveLength(1)
    expect(out).toMatch(/Űrlap +\| 3\.1\.0 +\| 3\.1\.4 +\| sorra kerül/)
    expect(out).toContain('marad: még nincs ismert javított verzió')
    expect(out).toContain('1 ellenőrzést nem tudtunk elvégezni')
    expect(out).toContain('https://haszno.com/app/boltbiztonsag')
    expect((await run(['plan', 'abc'])).exit).toBe(2)
  })
})
