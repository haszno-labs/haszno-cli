import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Command } from 'commander'
import { describe, expect, it, vi } from 'vitest'
import { registerMailTemplatesCommands } from '../commands/mail-templates.js'

/** `answers`: by tool name, sent as it is when it is a text. An Error is a tool error. A tool without one is unknown to the server. */
async function run(args: string[], answers: Record<string, unknown> = {}) {
  const calls: { tool: string; args: Record<string, unknown> }[] = []
  const fetch = vi.fn<typeof globalThis.fetch>(async (_input, init) => {
    const { name, arguments: given } = JSON.parse(String(init!.body)).params
    calls.push({ tool: name, args: given })
    const value = name in answers ? answers[name] : new Error(`MCP error -32602: Tool ${name} not found`)
    return Response.json({ result: value instanceof Error ? { isError: true, content: [{ type: 'text', text: value.message }] }
      : { content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }] } })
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
    registerMailTemplatesCommands(program, { baseUrl: 'https://haszno.example', apiKey: 'haszno_test_fixture', fetch, retryDelayMs: 0, readConfig: () => ({}) })
    await program.parseAsync(args, { from: 'user' }).catch((error: Error) => { if (exit === undefined) throw error })
  } finally {
    for (const spy of spies) spy.mockRestore()
  }
  return { out: out.replace(/\u00a0/g, ' '), err, exit, calls }
}

const T = 'haszno_email_template_'
const LIST = 'haszno_email_templates_list'
const row = { id: 5, name: 'Üdvözlő\u001b[2J', subject: 'Szia!', version: 7, published_version: 4, published_at: null, created_at: '', updated_at: '2026-12-20T10:00:00Z' }
const warning = { code: 'link_missing', message: 'Nincs link a gombon.', block: 'btn-00001', blocking: true, fix: [{ op: 'remove', id: 'btn-00001' }] }
const saved = { saved: true, version: 8, client: 'mcp-1', group: 'mcp-1', changed: ['meta'], rebased: false, outline: ['h-1 heading: Szia', '    btn-00001 button: Nézd'], warnings: [], published: false, page: 'https://haszno.com/app/mailer/sablonok/5' }
const rendered = { subject: 'Szia!', text: 'Kedves Anna,\nörülünk.', size: 8000, warnings: [], variables: [], page: 'https://haszno.com/app/mailer/sablonok/5' }

describe('haszno mail-templates', () => {
  it('lists the templates, also under its Hungarian name, and the starters', async () => {
    const answers = { [LIST]: { templates: [row], starters: ['welcome', 'uj-level'], page: 'p' } }
    const { out, calls } = await run(['levelsablonok'], answers)
    expect(calls).toEqual([{ tool: LIST, args: {} }])
    expect(out).toMatch(/5\s+\| Üdvözlő\s+\| Szia!\s+\| 7\s+\| közzétéve a 4\. verzió, a vázlat újabb/)
    expect(out).not.toContain('\u001b')
    expect((await run(['mail-templates', 'starters'], answers)).out).toMatch(/welcome\s+\| üdvözlő levél\nuj-level/)
    expect(JSON.parse((await run(['mail-templates', 'starters', '--json'], answers)).out)).toEqual({ starters: ['welcome', 'uj-level'] })
    expect((await run(['mail-templates'], { [LIST]: { templates: [], starters: [] } })).out).toContain('Még nincs levélsablonod')
    await expect(run(['mail-templates', 'pubish'])).rejects.toMatchObject({ code: 'commander.unknownCommand' })
  })

  it('shows one template with its blocks, changes and variants; --json holds the whole document', async () => {
    const template = {
      ...row, outline: saved.outline, document: { blocks: [] }, variables: [{ name: 'first_name', fallback: 'Vásárló' }],
      changes: [{ version: 7, by: 'agent', group: 'g1', kinds: ['update'], changed: [], removed: [], undone: false, at: '2026-12-20T10:00:00Z' }],
      variants: [{ set: 1, title: 'Két tárgy', block: null, state: 'chosen', chosen: 'b', variants: [{ id: 'a', title: 'Rövid' }, { id: 'b', title: 'Vidám' }] }],
    }
    const { out, calls } = await run(['mail-templates', 'get', '5'], { [`${T}get`]: template })
    expect(calls[0]!.args).toEqual({ id: 5 })
    for (const part of ['      btn-00001 button: Nézd', 'ha nincs megadva: Vásárló', 'csoport: g1', 'Két tárgy (választottak): Rövid | Vidám ✓', '--base-version 7']) expect(out).toContain(part)
    expect(JSON.parse((await run(['mail-templates', 'get', '5', '--json'], { [`${T}get`]: template })).out).document).toEqual({ blocks: [] })
  })

  it('creates from a starter or as a copy', async () => {
    const answers = { [`${T}create`]: { created: true, id: 9, version: 1, outline: [], page: 'p' } }
    const { out, calls } = await run(['mail-templates', 'create', 'Üdv', '--starter', 'welcome'], answers)
    expect(calls).toEqual([{ tool: `${T}create`, args: { name: 'Üdv', starter: 'welcome' } }])
    expect(out).toContain('edit 9 --base-version 1')
    expect((await run(['mail-templates', 'create', 'Üdv', '--copy-of', '5'], answers)).calls[0]!.args).toEqual({ name: 'Üdv', copy_of: 5 })
    for (const bad of [['x', '--starter', 'welcome', '--copy-of', '5'], [' '], ['x'.repeat(81)], ['x', '--copy-of', 'y']]) {
      expect(await run(['mail-templates', 'create', ...bad], answers)).toMatchObject({ exit: 2, calls: [] })
    }
  })

  it('edits with ops from a file, and tells how to go on and how to take it back', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'haszno-mail-'))
    const ops = [{ op: 'set_meta', subject: 'Új' }]
    writeFileSync(join(dir, 'ops.json'), JSON.stringify(ops))
    const edit = ['mail-templates', 'edit', '5', '--base-version', '7', '--ops']
    const { out, calls } = await run([...edit, `@${join(dir, 'ops.json')}`, '--group', 'g1'], { [`${T}edit`]: saved })
    expect(calls).toEqual([{ tool: `${T}edit`, args: { id: 5, base_version: 7, ops, group: 'g1' } }])
    for (const part of ['új verzió: 8', 'undo 5 --change 8', '--base-version 8 --client mcp-1', 'azok nem változtak']) expect(out).toContain(part)
    for (const bad of ['{}', '[]', 'x', '@/nincs/ilyen.json']) expect(await run([...edit, bad])).toMatchObject({ exit: 2, calls: [] })
    expect((await run([...edit, '[{}]', '--group', 'a b'])).exit).toBe(2)
  })

  it('takes the code and the details out of a refusal', async () => {
    const refused = new Error('Hiba (409): Közben valaki átírta ugyanezt.\n{"code":"template_changed","conflicts":[{"op":0,"id":"h-1","reason":"changed"}],"current_version":9}')
    const { exit, err } = await run(['mail-templates', 'edit', '5', '--base-version', '7', '--ops', '[{"op":"remove","id":"h-1"}]', '--json'], { [`${T}edit`]: refused })
    expect([exit, JSON.parse(err)]).toEqual([1, expect.objectContaining({ status: 409, code: 'template_changed', error: 'Közben valaki átírta ugyanezt. (a vázlat mostani verziója: 9)' })])
  })

  it('checks and previews, and saves the HTML only when asked', async () => {
    const check = await run(['mail-templates', 'check', '5', '--links'], { [`${T}check`]: { version: 7, size: 2048, findings: [warning], page: 'p' } })
    expect(check.calls[0]!.args).toEqual({ id: 5, links: true })
    expect(check.out).toMatch(/JAVÍTANDÓ: Nincs link a gombon\. \[btn-00001\]\nKész javítások/)

    const plain = await run(['mail-templates', 'preview', '5', '--vars', '{"first_name":"Anna"}'], { [`${T}preview`]: rendered })
    expect(plain.calls[0]!.args).toEqual({ id: 5, variables: { first_name: 'Anna' } })
    expect(plain.out).toContain('Kedves Anna,\nörülünk.')
    const file = join(mkdtempSync(join(tmpdir(), 'haszno-mail-')), 'level.html')
    const html = await run(['mail-templates', 'preview', '5', '--html', file, '--json'], { [`${T}preview`]: { ...rendered, html: '<p>Szia</p>' } })
    expect(html.calls[0]!.args).toEqual({ id: 5, includeHtml: true })
    expect(readFileSync(file, 'utf8')).toBe('<p>Szia</p>')
    expect(JSON.parse(html.out)).toEqual({ ...rendered, htmlFile: file })
    expect((await run(['mail-templates', 'preview', '5', '--vars', '[1]'])).exit).toBe(2)
  })

  it('offers variants without changing the letter', async () => {
    const variants = [{ title: 'Rövid', ops: [{ op: 'set_meta', subject: 'A' }] }, { title: 'Vidám', ops: [{ op: 'set_meta', subject: 'B' }] }]
    const args = ['mail-templates', 'variants', '5', '--title', 'Két tárgy', '--base-version', '7', '--variants']
    const { out, calls } = await run([...args, JSON.stringify(variants)], { [`${T}variants`]: { offered: true, set: 1, variants: [{ id: 'a', title: 'Rövid' }, { id: 'b', title: 'Vidám' }], page: 'p' } })
    expect(calls[0]!.args).toEqual({ id: 5, base_version: 7, title: 'Két tárgy', variants })
    expect(out).toContain('A levél nem változott')
    expect((await run([...args, JSON.stringify(variants.slice(1))])).exit).toBe(2)
  })

  it('takes back one change or a whole group', async () => {
    expect((await run(['mail-templates', 'undo', '5', '--change', '8'], { [`${T}undo`]: saved })).calls[0]!.args).toEqual({ id: 5, version: 8 })
    expect((await run(['mail-templates', 'undo', '5', '--group', 'g1', '--client', 'c1'], { [`${T}undo`]: saved })).calls[0]!.args).toEqual({ id: 5, group: 'g1', client: 'c1' })
    for (const bad of [[], ['--change', '8', '--group', 'g1']]) expect(await run(['mail-templates', 'undo', '5', ...bad])).toMatchObject({ exit: 2, calls: [] })
  })

  it('only asks the owner to publish the version that was seen', async () => {
    const preview = await run(['mail-templates', 'publish', '5'], { [`${T}publish`]: { dryRun: true, name: 'Üdv', version: 7, published_version: 4, ...rendered } })
    expect(preview.calls[0]!.args).toEqual({ id: 5 })
    expect(preview.out).toContain('publish 5 --expected-version 7 --yes')
    const blocked = await run(['mail-templates', 'publish', '5'], { [`${T}publish`]: { dryRun: true, name: 'Üdv', version: 7, published_version: null, ...rendered, warnings: [warning] } })
    expect(blocked.out).not.toContain('--yes')

    expect(await run(['mail-templates', 'publish', '5', '--yes'])).toMatchObject({ exit: 2, calls: [] })
    const publish = ['mail-templates', 'publish', '5', '--expected-version', '7', '--yes']
    const asked = await run(publish, { [`${T}publish`]: { pending: true, published: false, approvalUrl: 'https://haszno.com/app/jovahagyas?id=3', expiresAt: '2026-12-27T10:00:00Z' } })
    expect(asked.calls[0]!.args).toEqual({ id: 5, version: 7, confirm: true })
    expect(asked.out).toMatch(/^Még nem változott semmi[\s\S]*jovahagyas\?id=3/)
    expect(await run(publish, { [`${T}publish`]: { dryRun: true } })).toMatchObject({ exit: 1, out: '' })
  })

  it('prints the guide, and explains a server that does not know the tools yet', async () => {
    expect((await run(['mail-templates', 'guide'], { [`${T}skill`]: '# E-mail templates\n\n- ops' })).out).toBe('# E-mail templates\n\n- ops\n')
    for (const args of [['mail-templates', 'guide'], ['mail-templates', 'get', '5']]) {
      expect(await run(args)).toMatchObject({ exit: 1, out: '', err: expect.stringContaining('nem kínálja') })
    }
  })
})
