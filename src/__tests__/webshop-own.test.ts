/** haszno webshop templates and haszno webshop own-designs: the shop's own templates and HTML designs over the API routes. */
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Command } from 'commander'
import { describe, expect, it, vi } from 'vitest'
import { registerWebshopCommands } from '../commands/webshop.js'

type Reply = [status: number, body: unknown]
interface Call { route: string; body?: any }

/** `answers`: by „METHOD /path”, a body for 200 or [status, body]. A route without one is a 404. */
async function run(args: string[], answers: Record<string, unknown> = {}) {
  const calls: Call[] = []
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const url = new URL(String(input))
    const route = `${init!.method} ${url.pathname}${url.search}`
    const body = init!.body === undefined ? undefined : JSON.parse(String(init!.body))
    calls.push({ route, ...(body !== undefined && { body }) })
    if (url.pathname === '/api/mcp') return Response.json({ result: { content: [{ type: 'text', text: JSON.stringify(answers[body.params.name]) }] } })
    const found = answers[route] ?? ([404, { error: 'Nincs ilyen.', code: 'not_found' }] satisfies Reply)
    const [status, value] = Array.isArray(found) ? found as Reply : [200, found]
    return Response.json(value, { status })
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
    registerWebshopCommands(program, { baseUrl: 'https://haszno.example', apiKey: 'haszno_test_fixture', fetch, retryDelayMs: 0, readConfig: () => ({}) })
    await program.parseAsync(['webshop', ...args], { from: 'user' }).catch((error: Error) => { if (exit === undefined) throw error })
  } finally {
    for (const spy of spies) spy.mockRestore()
  }
  expect(out).not.toMatch(/undefined|NaN|\u001b/)
  return { out: out.replace(/\u00a0/g, ' '), err, exit, calls }
}
const dir = mkdtempSync(join(tmpdir(), 'haszno-own-'))
const file = (name: string, text: string | Buffer) => {
  writeFileSync(join(dir, name), text)
  return join(dir, name)
}

const T = '/api/webshop/templates'
const row = { id: 5, name: 'Nyári\u001b[2J főoldal', description: '', pages: [{ slug: 'rolunk', title: 'Rólunk', blocks: 1 }], homeBlocks: 2, look: true, previewUrl: null, version: 3, updatedAt: '2026-12-26T10:00:00Z' }
const content = { pages: [{ slug: 'rolunk', title: 'Rólunk', sections: [{ type: 'pageHeader' }] }], home: [{ type: 'hero' }, { type: 'faq' }], look: { brand: {} } }
const kit = { kit: 'coffee', name: 'Kávézó', description: 'Pörkölő', previewUrl: null, sample: null, pages: [{ slug: 'kavezo', title: 'Kávézó', blocks: 6 }] }
const plan = {
  name: 'Nyári főoldal', webshop: { id: 4, slug: 'pekseg', name: 'Pékség' }, published: false, editor: '/app/webshop/editor',
  changes: [{ page: 'home', title: 'Főoldal', action: 'replace', blocks: 2, replacedBlocks: 6 }, { page: 'rolunk-2', title: 'Rólunk', action: 'add', blocks: 1, from: 'rolunk' }],
  look: ['brand.primaryColor'], renamedForms: [{ page: 'home', from: 'kapcsolat', to: 'kapcsolat-2' }], homeSkipped: false,
}
const HASH = '0123456789abcdef0123456789abcdef'

describe('haszno webshop templates', () => {
  it('lists the own and the ready ones, also under its Hungarian name', async () => {
    for (const args of [['templates'], ['mintak', 'list']]) {
      const { out, calls } = await run(args, { [`GET ${T}`]: { templates: [row], limit: 50, kits: [kit] } })
      expect(calls).toEqual([{ route: `GET ${T}` }])
      expect(out).toMatch(/5\s+\| Nyári főoldal\s+\| főoldal, rolunk, kinézet\s+\| 3/)
      expect(out).toMatch(/coffee\s+\| Kávézó/)
    }
    expect((await run(['templates'], { [`GET ${T}`]: { templates: [], limit: 50, kits: [kit] } })).out).toContain('Még nincs saját sablonod')
  })

  it('shows one by its number or as a ready one, and everything with --json', async () => {
    expect((await run(['templates', 'get', '5'], { [`GET ${T}/5`]: { ...row, content } })).out).toMatch(/#5 {2}Nyári főoldal {2}\(3\. verzió\)[\s\S]*hero[\s\S]*Rólunk \(rolunk\)\n {4}pageHeader/)
    expect((await run(['templates', 'get', 'street-food'], { [`GET ${T}/street-food`]: { ...kit, content: { ...content, home: null, look: null } } })).out).toContain('kész sablon')
    expect(JSON.parse((await run(['templates', 'get', '5', '--json'], { [`GET ${T}/5`]: { ...row, content } })).out)).toEqual({ ...row, content })
    expect(await run(['templates', 'get', '../x'])).toMatchObject({ exit: 2, calls: [] })
  })

  it('saves from the draft of the named webshop, or from a file', async () => {
    const shops = { haszno_webshop_list: { items: [{ id: 4, slug: 'pekseg' }] } }
    const draft = await run(['templates', 'save', 'Nyári', '--from-draft', '--pages', 'home, rolunk', '--look', '--slug', 'pekseg'], { ...shops, [`POST ${T}?webshop=4`]: [201, { ...row, content }] })
    expect(draft.calls.at(-1)).toEqual({ route: `POST ${T}?webshop=4`, body: { name: 'Nyári', fromDraft: { pages: ['home', 'rolunk'], look: true } } })
    expect(draft.out).toMatch(/^Elmentve: #5/)
    const other = await run(['templates', 'save', 'Nyári', '--from-draft', '--slug', 'mas'], shops)
    expect(other).toMatchObject({ exit: 1, err: expect.stringContaining('a meglévők: pekseg') })
    expect(other.calls).toHaveLength(1)
    // The answer of `get --json` lists the pages outside of content too: only content counts.
    const path = file('sablon.json', JSON.stringify({ ...row, content }))
    const given = await run(['templates', 'save', 'Nyári', '--content', `@${path}`], { [`POST ${T}`]: [201, { ...row, content }] })
    expect(given.calls).toEqual([{ route: `POST ${T}`, body: { name: 'Nyári', ...content } }])
  })

  it('changes one only with --yes and the version that was read', async () => {
    const change = ['templates', 'save', '--id', '5', '--base-version', '3', '--content', '{"home":null,"pages":[{"slug":"uj"}]}']
    const preview = await run(change, { [`GET ${T}/5`]: { ...row, content } })
    expect(preview.calls).toEqual([{ route: `GET ${T}/5` }])
    expect(preview.out).toMatch(/nem változott semmi[\s\S]*új oldalak a mostaniak helyére: uj[\s\S]*főoldal kikerül[\s\S]*--yes/)
    expect((await run(change, { [`GET ${T}/5`]: { ...row, homeBlocks: null, content } })).out).not.toContain('kikerül')
    const saved = await run([...change, '--yes'], { [`PATCH ${T}/5`]: { ...row, version: 4 } })
    expect(saved.calls).toEqual([{ route: `PATCH ${T}/5`, body: { home: null, pages: [{ slug: 'uj' }], baseVersion: 3 } }])
    expect(await run(change, { [`GET ${T}/5`]: { ...row, version: 4, content } })).toMatchObject({ exit: 1, err: expect.stringContaining('a mostani verziója 4, nem 3') })
  })

  it('previews an apply, and gives the command that saves exactly that', async () => {
    const { calls, out } = await run(['templates', 'apply', '5', '--pages', 'home,rolunk', '--no-look', '--copy'], { [`POST ${T}/apply`]: { ...plan, preview: true, baseVersion: 7, planHash: HASH } })
    expect(calls).toEqual([{ route: `POST ${T}/apply`, body: { template: 5, pages: ['home', 'rolunk'], look: false, existing: 'copy', preview: true } }])
    expect(out).toMatch(/^ELŐNÉZET, a vázlat nem változott[\s\S]*Főoldal: a helyére kerül: 6 elem → 2 elem\n {2}Rólunk \(rolunk-2\): új oldal, 1 elem/)
    expect(out).toContain('főoldal: kapcsolat → kapcsolat-2')
    expect(out).toContain(`haszno webshop templates apply 5 --pages home,rolunk --no-look --copy --base-version 7 --plan-hash ${HASH} --yes`)
    const first = await run(['templates', 'apply', 'coffee'], { [`POST ${T}/apply`]: { ...plan, preview: true, baseVersion: null, planHash: HASH } })
    expect(first.calls[0]!.body).toEqual({ kit: 'coffee', preview: true })
    expect(first.out).toContain('--base-version 0 ')
  })

  it('saves into the draft with the values of the preview, and says that it is not live', async () => {
    const saved = await run(['templates', 'apply', '5', '--base-version', '7', '--plan-hash', HASH, '--yes'], { [`POST ${T}/apply`]: { ...plan, preview: false, version: 8 } })
    expect(saved.calls).toEqual([{ route: `POST ${T}/apply`, body: { template: 5, expectedVersion: 7, planHash: HASH } }])
    expect(saved.out).toMatch(/^Elmentve a vázlatba \(8\. verzió\)\. A vásárlók még nem látják[\s\S]*undo --base-version 8/)
    expect((await run(['templates', 'apply', 'coffee', '--base-version', '0', '--plan-hash', HASH, '--yes'], { [`POST ${T}/apply`]: { ...plan, version: 1 } })).calls[0]!.body.expectedVersion).toBeNull()
    expect(await run(['templates', 'apply', 'kaveshop'], { [`POST ${T}/apply`]: [422, { error: 'kit: Invalid option: expected one of "site"', code: 'unprocessable' }] })).toMatchObject({ exit: 1, err: expect.stringContaining('Nincs ilyen kész sablon: kaveshop') })
    expect(await run(['templates', 'apply', '5', '--yes'])).toMatchObject({ exit: 2, calls: [], err: expect.stringContaining('--plan-hash') })
    const changed = await run(['templates', 'apply', '5', '--base-version', '7', '--plan-hash', HASH, '--yes'], { [`POST ${T}/apply`]: [409, { error: 'Nem ugyanaz kerülne a vázlatba.', code: 'plan_changed' }] })
    expect(changed).toMatchObject({ exit: 1, out: '', err: expect.stringContaining('--yes nélkül') })
    expect(await run(['templates', 'apply', '5', '--base-version', '7', '--plan-hash', HASH, '--yes'], { [`POST ${T}/apply`]: { ...plan, preview: true } })).toMatchObject({ exit: 1, out: '' })
  })

  it('deletes only the version that was shown', async () => {
    const preview = await run(['templates', 'delete', '5'], { [`GET ${T}/5`]: { ...row, content } })
    expect(preview.out).toContain('haszno webshop templates delete 5 --base-version 3 --yes')
    const gone = await run(['templates', 'delete', '5', '--base-version', '3', '--yes'], { [`DELETE ${T}/5?baseVersion=3`]: { id: 5, deleted: true } })
    expect([gone.exit, gone.calls]).toEqual([undefined, [{ route: `DELETE ${T}/5?baseVersion=3` }]])
    expect(await run(['templates', 'delete', '5', '--yes'])).toMatchObject({ exit: 2, calls: [] })
  })

  it.each([
    ['save'], ['save', 'Név'], ['save', 'x'.repeat(81), '--from-draft'], ['save', 'Név', '--from-draft', '--content', '{}'], ['save', 'Név', '--content', '{"pages":[]}', '--look'],
    ['save', 'Név', '--content', 'x'], ['save', 'Név', '--content', '[]'], ['save', 'Név', '--content', '{"home":[],"sections":[]}'], ['save', '--id', '5', '--base-version', '3'],
    ['save', 'Név', '--id', '5'], ['apply', '0'], ['apply', '5', '--pages', ','], ['delete', 'coffee'], ['list', 'coffee'],
  ])('refuses templates %s %s %s %s %s without a call', async (...args) => {
    expect(await run(['templates', ...args])).toMatchObject({ exit: 2, calls: [], out: '' })
  })
})

const D = '/api/webshop/designs'
const use = { webshopId: 4, webshop: 'Pékség', where: 'published', page: 'home', version: 1 }
const design = { id: 3, name: 'Tavaszi blokk', version: 2, bytes: 2048, createdAt: '', updatedAt: '2026-12-26T10:00:00Z', usedOn: [use] }
const one = { id: 3, name: 'Tavaszi blokk', latestVersion: 2, version: 2, html: '<p>szia</p>', css: 'p{color:red}', bytes: 2048, savedAt: '', versions: [2, 1], usedOn: [use] }
const removed = [{ kind: 'element', what: 'script', count: 2 }, { kind: 'image', what: 'https://mas.example/a.png\u001b[2J', count: 1 }]
const html = file('Tavaszi blokk.html', '\ufeff<p>szia</p><script>1</script>')

describe('haszno webshop own-designs', () => {
  it('lists where each shows, and is not the list of the ready designs', async () => {
    for (const args of [['own-designs'], ['sajat-dizajnok', 'list']]) {
      const { out, calls } = await run(args, { [`GET ${D}`]: { designs: [design], max: 50 } })
      expect(calls).toEqual([{ route: `GET ${D}` }])
      expect(out).toMatch(/3\s+\| Tavaszi blokk\s+\| 2\s+\| 2 KiB\s+\| .*\| Pékség \/ főoldal \(1\. verzió, közzétéve\)/)
    }
    expect((await run(['own-designs'], { [`GET ${D}`]: { designs: [], max: 50 } })).out).toContain('haszno webshop designs')
  })

  it('gets one, an earlier version too, and saves its code', async () => {
    const [a, b] = [join(dir, 'ki.html'), join(dir, 'ki.css')]
    const { out } = await run(['own-designs', 'get', '3', '--html', a, '--css', b], { [`GET ${D}/3`]: one })
    expect([readFileSync(a, 'utf8'), readFileSync(b, 'utf8')]).toEqual([one.html, one.css])
    expect(out).toContain('--id 3 --base-version 2')
    expect((await run(['own-designs', 'get', '3', '--design-version', '1'], { [`GET ${D}/3?version=1`]: { ...one, version: 1 } })).out).toContain('1. verzió, a legújabb a 2.')
  })

  it('shows what the server takes out, and saves nothing without --yes', async () => {
    const { out, calls } = await run(['own-designs', 'upload', html, '--css', file('a.css', 'p{}')], { [`POST ${D}`]: { dryRun: true, name: 'Tavaszi blokk', bytes: 11, removed, removedMore: 4 } })
    expect(calls).toEqual([{ route: `POST ${D}`, body: { name: 'Tavaszi blokk', html: '<p>szia</p><script>1</script>', css: 'p{}', dryRun: true } }])
    for (const part of ['nem mentettünk semmit', 'elem: script (2×)', 'kép: https://mas.example/a.png', 'és még 4', 'JavaScript nem fut', 'haszno upload <kép>', '--yes']) expect(out).toContain(part)
  })

  it('saves with --yes, and says how it gets on a page', async () => {
    const saved = await run(['own-designs', 'upload', html, '--name', "Anna's", '--yes'], { [`POST ${D}`]: [201, { id: 3, name: "Anna's", version: 1, bytes: 11, removed: [] }] })
    expect(saved.calls[0]!.body).toEqual({ name: "Anna's", html: '<p>szia</p><script>1</script>' })
    expect(saved.out).toMatch(/^Elmentve: #3 „Anna's”, 1\. verzió \(11 bájt\)[\s\S]*semmit nem vett ki[\s\S]*haszno webshop batch --ops '\[\{"op":"add_widget"[\s\S]*tulajdonos közzéteszi/)
    const next = await run(['own-designs', 'upload', html, '--id', '3', '--base-version', '2', '--yes'], { [`PUT ${D}/3`]: { id: 3, name: 'Tavaszi blokk', version: 3, bytes: 11, removed: [], usedOn: [use] } })
    expect(next.calls[0]!.body).toEqual({ html: '<p>szia</p><script>1</script>', expectedVersion: 2 })
    expect(next.out).toMatch(/továbbra is azt a verziót[\s\S]*Pékség \/ főoldal \(1\. verzió/)
    const preview = await run(['own-designs', 'upload', html, '--id', '3', '--base-version', '2'], { [`PUT ${D}/3`]: { dryRun: true, id: 3, name: 'Tavaszi blokk', before: { name: 'x', version: 2, bytes: 1024 }, usedOn: [], bytes: 2048, removed: [] } })
    expect(preview.out).toContain('2. verzió (1 KiB) → 3. verzió (2 KiB)')
    expect(await run(['own-designs', 'upload', html, '--yes'], { [`POST ${D}`]: { dryRun: true, name: 'x', bytes: 1, removed: [] } })).toMatchObject({ exit: 1, out: '' })
  })

  it('refuses a file that cannot be a design, before any call', async () => {
    const big = file('nagy.html', 'x'.repeat(512 * 1024 - 2))
    for (const args of [
      [file('kep.png', 'x')], [file('latin.html', Buffer.from([0x3c, 0xe1, 0x3e]))], [file('nulla.html', '<p>\0</p>')], [file('ures.html', '')], [join(dir, 'nincs.html')],
      [big, '--css', file('b.css', 'p{}')], [html, '--id', '3'], [html, '--base-version', '3'], [html, '--name', ' '],
    ]) expect(await run(['own-designs', 'upload', ...args])).toMatchObject({ exit: 2, calls: [], out: '' })
  })

  it('deletes only with --yes, and says where it still shows', async () => {
    const preview = await run(['own-designs', 'delete', '3'], { [`GET ${D}/3`]: one })
    expect(preview.calls).toEqual([{ route: `GET ${D}/3` }])
    expect(preview.out).toMatch(/nem töröltünk semmit[\s\S]*Most nem törölhető[\s\S]*Pékség/)
    expect(preview.out).not.toContain('--yes')
    expect((await run(['own-designs', 'delete', '3', '--yes'], { [`DELETE ${D}/3`]: { deleted: true, id: 3, name: 'Tavaszi blokk' } })).out).toContain('Törölve: #3')
    const used = await run(['own-designs', 'delete', '3', '--yes'], { [`DELETE ${D}/3`]: [409, { error: 'Ez a dizájn egy oldalon látszik.', code: 'design_in_use' }] })
    expect(used).toMatchObject({ exit: 1, err: expect.stringContaining('own-designs get') })
  })

  it('repeats a preview whose answer was lost, never a save', async () => {
    const down = { [`POST ${D}`]: [503, { error: 'Átmeneti hiba' }] }
    const preview = await run(['own-designs', 'upload', html], down)
    expect([preview.calls.length, preview.err]).toEqual([3, expect.not.stringContaining('bizonytalan')])
    const save = await run(['own-designs', 'upload', html, '--yes'], down)
    expect([save.calls.length, save.err]).toEqual([1, expect.stringContaining('bizonytalan')])
  })
})
