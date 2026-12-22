import { describe, it, expect } from 'vitest'
import { Command } from 'commander'
import type { BridgeEvent } from '../bridge/agent.js'
import type { StudioState } from '../tui/types.js'
import {
  applyPages,
  buildPrompt,
  APPROVE_STATUS,
  BUSY_STATUS,
  describeInput,
  extractNote,
  isReadOnlyTool,
  UNDO_STATUS,
  extractUrl,
  handleKey,
  initialState,
  PUBLISH_HELP,
  PUBLISH_STATUS,
  reduceBridgeEvent,
  STUDIO_SYSTEM_PROMPT,
  type StudioKey,
} from '../commands/studio.js'
import { registerWebshopCommands } from '../commands/webshop.js'

const READY = { state: 'ready' as const, detail: null, command: null, account: 'Claude Max', busy: false }

function state(overrides: Partial<StudioState> = {}): StudioState {
  return {
    ...initialState('pekseg'),
    agent: READY,
    pages: [
      { slug: 'home', title: 'Főoldal', widgets: ['Hős', 'Lábléc'] },
      { slug: 'rolunk', title: 'Rólunk', widgets: [] },
    ],
    draftVersion: 12,
    baseVersion: 40,
    ...overrides,
  }
}

const key = (k: StudioKey): StudioKey => k
const type = (s: StudioState, text: string): StudioState =>
  [...text].reduce((acc, ch) => handleKey(acc, key({ name: ch.toLowerCase(), ch })).state, s)
const reduce = (s: StudioState, ...events: BridgeEvent[]): StudioState => events.reduce(reduceBridgeEvent, s)

describe('reduceBridgeEvent', () => {
  it('streams assistant text into one entry per message', () => {
    const s = reduce(
      state(),
      { type: 'user', text: 'Kérés' },
      { type: 'text', messageId: 'm1', text: 'Rend' },
      { type: 'text', messageId: 'm1', text: 'ben.' },
      { type: 'text', messageId: 'm2', text: 'Kész.' },
    )
    expect(s.chat).toEqual([
      { kind: 'user', text: 'Kérés' },
      { kind: 'assistant', messageId: 'm1', text: 'Rendben.' },
      { kind: 'assistant', messageId: 'm2', text: 'Kész.' },
    ])
  })

  it('upserts a tool entry: input summary while running, result preview when finished', () => {
    const input = { slug: 'pekseg', ops: [{ op: 'add_widget' }, { op: 'move_widget' }] }
    let s = reduce(state(), { type: 'tool', id: 't1', tool: 'mcp__haszno__haszno_webshop_page_batch', input, status: 'running', resultPreview: null })
    expect(s.chat).toEqual([
      { kind: 'tool', id: 't1', tool: 'haszno_webshop_page_batch', status: 'running', summary: 'slug: pekseg · ops: add_widget, move_widget' },
    ])
    s = reduce(s, { type: 'tool', id: 't1', tool: 'mcp__haszno__haszno_webshop_page_batch', input, status: 'ok', resultPreview: '{"ok":true}' })
    expect(s.chat).toHaveLength(1)
    expect(s.chat[0]).toMatchObject({ status: 'ok', summary: '{"ok":true}' })
  })

  it('permission adds a pending entry without touching busy; resolution records the decision', () => {
    let s = reduce(state(), { type: 'turn', status: 'running', message: null })
    s = reduce(s, { type: 'permission', id: 'p1', toolId: 't1', tool: 'mcp__haszno__haszno_webshop_undo', input: { slug: 'pekseg' } })
    expect(s.busy).toBe(true)
    expect(s.chat.at(-1)).toEqual({ kind: 'permission', id: 'p1', tool: 'haszno_webshop_undo', summary: 'slug: pekseg', decision: 'pending' })
    expect(s.status).toBe(APPROVE_STATUS)
    const approved = reduce(s, { type: 'permission_resolved', id: 'p1', decision: 'approve' })
    expect(approved.chat.some((e) => e.kind === 'permission')).toBe(false)
    s = reduce(s, { type: 'permission_resolved', id: 'p1', decision: 'reject' })
    expect(s.chat.at(-1)).toMatchObject({ decision: 'reject' })
    expect(s.busy).toBe(true)
    expect(s.status).toBe(BUSY_STATUS)
  })

  it('turn lifecycle drives busy and reports errors', () => {
    let s = reduce(state(), { type: 'turn', status: 'running', message: null })
    expect(s.busy).toBe(true)
    s = reduce(s, { type: 'turn', status: 'error', message: 'Elfogyott a keret' })
    expect(s.busy).toBe(false)
    expect(s.chat.at(-1)).toEqual({ kind: 'system', text: 'Elfogyott a keret', tone: 'error' })
    expect(reduce(s, { type: 'reset' }).chat).toEqual([])
  })
})

describe('applyPages', () => {
  const list = JSON.stringify({
    draftVersion: 13,
    baseVersion: 41,
    pages: [
      { page: 'home', path: '/', title: 'Főoldal', widgetCount: 2 },
      { page: 'rolunk', path: '/rolunk', title: 'Rólunk', widgetCount: 0 },
      { page: 'kapcsolat', path: '/kapcsolat', title: 'Kapcsolat', widgetCount: 1 },
    ],
  })

  it('reads the real list_pages shape and keeps known widgets', () => {
    const s = applyPages(state(), list, null)
    expect(s.pages.map((p) => p.slug)).toEqual(['home', 'rolunk', 'kapcsolat'])
    expect(s.pages[0]!.widgets).toEqual(['Hős', 'Lábléc'])
    expect(s.draftVersion).toBe(13)
    expect(s.baseVersion).toBe(41)
  })

  it('keeps the selection on the same page when the list changes', () => {
    const s = applyPages(state({ selectedPage: 1 }), JSON.stringify({ pages: [{ page: 'uj', title: 'Új' }, { page: 'home' }, { page: 'rolunk' }] }), null)
    expect(s.pages[s.selectedPage]!.slug).toBe('rolunk')
  })

  it('fills the widgets of the inspected page from inspect_page', () => {
    const inspect = JSON.stringify({ draftVersion: 14, baseVersion: 42, page: 'rolunk', widgets: [{ index: 0, type: 'hero', label: 'Hős' }, { index: 1, type: 'text' }] })
    const s = applyPages(state(), null, inspect)
    expect(s.pages[1]!.widgets).toEqual(['Hős', 'text'])
    expect(s.baseVersion).toBe(42)
  })

  it('unknown or broken shapes keep the old pages and add a note', () => {
    for (const bad of ['{"foo":1}', 'nem json']) {
      const s = applyPages(state(), bad, null)
      expect(s.pages).toHaveLength(2)
      expect(s.chat.at(-1)).toMatchObject({ kind: 'system', tone: 'info' })
    }
  })
})

describe('handleKey', () => {
  it('types Hungarian accented text and pasted chunks into the prompt', () => {
    let s = type(state(), 'Árvíztűrő')
    s = handleKey(s, key({ ch: ' tükörfúrógép' })).state
    expect(s.input).toBe('Árvíztűrő tükörfúrógép')
    s = handleKey(s, key({ name: 'backspace' })).state
    expect(s.input).toBe('Árvíztűrő tükörfúrógé')
  })

  it('Enter sends the trimmed text and clears the prompt', () => {
    const r = handleKey(state({ input: '  új szekció  ' }), key({ name: 'return', ch: '\r' }))
    expect(r.action).toEqual({ type: 'send', text: 'új szekció' })
    expect(r.state.input).toBe('')
    expect(handleKey(state({ input: '   ' }), key({ name: 'return' })).action).toBeUndefined()
  })

  it('Enter while busy or before Claude is ready does not send', () => {
    const busy = handleKey(state({ input: 'x', busy: true }), key({ name: 'return' }))
    expect(busy.action).toBeUndefined()
    expect(busy.state.status).toBe(BUSY_STATUS)
    const login = handleKey(
      state({ input: 'x', agent: { ...READY, state: 'auth_required', command: 'claude-agent-acp --cli auth login --claudeai' } }),
      key({ name: 'return' }),
    )
    expect(login.action).toBeUndefined()
    expect(login.state.status).toContain('claude-agent-acp')
  })

  it('only Ctrl+Y / Ctrl+N answer a pending permission — typed or pasted text never does', () => {
    const pending = state({ chat: [{ kind: 'permission', id: 'p9', tool: 'x', summary: '', decision: 'pending' }] })
    expect(handleKey(pending, key({ name: 'y', ctrl: true })).action).toEqual({ type: 'decide', id: 'p9', decision: 'approve' })
    expect(handleKey(pending, key({ name: 'n', ctrl: true })).action).toEqual({ type: 'decide', id: 'p9', decision: 'reject' })
    for (const ch of ['i', 'n', 'y', 'igen']) {
      const r = handleKey(pending, key({ name: ch, ch }))
      expect(r.action).toBeUndefined()
      expect(r.state.input).toBe(ch)
    }
    expect(handleKey(state(), key({ name: 'y', ctrl: true })).action).toBeUndefined()
  })

  it('Ctrl+P twice explains publishing instead of publishing', () => {
    const first = handleKey(state(), key({ name: 'p', ctrl: true }))
    expect(first.state.status).toBe(PUBLISH_STATUS)
    expect(first.action).toBeUndefined()
    const second = handleKey(first.state, key({ name: 'p', ctrl: true }))
    expect(second.action).toBeUndefined()
    expect(second.state.chat.at(-1)).toMatchObject({ kind: 'system', text: PUBLISH_HELP })
    expect(handleKey(first.state, key({ name: 'a', ch: 'a' })).state.status).toBe('')
  })

  it('arrows move the page selection and ask for a refresh', () => {
    const r = handleKey(state(), key({ name: 'down' }))
    expect(r.state.selectedPage).toBe(1)
    expect(r.action).toEqual({ type: 'refresh' })
    expect(handleKey(r.state, key({ name: 'down' })).action).toBeUndefined()
  })

  it('pages focus: p preview, u undo, typing jumps to the prompt', () => {
    const pages = state({ focus: 'pages' })
    expect(handleKey(pages, key({ name: 'p', ch: 'p' })).action).toEqual({ type: 'preview' })
    const once = handleKey(pages, key({ name: 'u', ch: 'u' }))
    expect(once.action).toBeUndefined()
    expect(once.state.status).toBe(UNDO_STATUS)
    expect(handleKey(once.state, key({ name: 'u', ch: 'u' })).action).toEqual({ type: 'undo' })
    expect(handleKey(handleKey(once.state, key({ name: 'down' })).state, key({ name: 'u', ch: 'u' })).action).toBeUndefined()
    // a `u` typed in the prompt disarms the pending undo
    const typed = handleKey({ ...once.state, focus: 'input' }, key({ name: 'u', ch: 'u' })).state
    expect(handleKey({ ...typed, focus: 'pages', input: '' }, key({ name: 'u', ch: 'u' })).action).toBeUndefined()
    // pasted control bytes arrive without ctrl and cannot approve
    const pend = state({ chat: [{ kind: 'permission', id: 'p1', tool: 'x', summary: '', decision: 'pending' }] })
    expect(handleKey(pend, key({ ch: '\x19' })).action).toBeUndefined()
    expect(handleKey({ ...pages, baseVersion: null, status: UNDO_STATUS }, key({ name: 'u', ch: 'u' })).action).toBeUndefined()
    expect(handleKey({ ...pages, busy: true, status: UNDO_STATUS }, key({ name: 'u', ch: 'u' })).action).toBeUndefined()
    const jumped = handleKey(pages, key({ name: 'k', ch: 'k' })).state
    expect(jumped.focus).toBe('input')
    expect(jumped.input).toBe('k')
    expect(handleKey(pages, key({ name: 'tab' })).state.focus).toBe('input')
  })

  it('Esc cancels a running turn, Ctrl+C quits, PageUp scrolls', () => {
    expect(handleKey(state({ busy: true }), key({ name: 'escape' })).action).toEqual({ type: 'cancel' })
    expect(handleKey(state({ input: 'x' }), key({ name: 'escape' })).state.input).toBe('')
    expect(handleKey(state(), key({ name: 'c', ctrl: true })).action).toEqual({ type: 'quit' })
    expect(handleKey(state(), key({ name: 'pageup' })).state.chatScroll).toBe(5)
  })
})

describe('buildPrompt and helpers', () => {
  it('puts the shop, page, widgets and baseVersion before the request', () => {
    const p = buildPrompt(state(), 'Tegyél be egy GYIK szekciót')
    expect(p).toContain('slug: "pekseg"')
    expect(p).toContain('"home" (Főoldal)')
    expect(p).toContain('Hős, Lábléc')
    expect(p).toContain('baseVersion for the next write: 40')
    expect(p).toContain('never publish')
    expect(p.endsWith('Tegyél be egy GYIK szekciót')).toBe(true)
  })

  it('system prompt forbids publishing and invented facts', () => {
    expect(STUDIO_SYSTEM_PROMPT).toContain('Never publish')
    expect(STUDIO_SYSTEM_PROMPT).toContain('page_batch')
    expect(STUDIO_SYSTEM_PROMPT).toMatch(/no invented prices/)
  })

  it('extractUrl reads previewUrl JSON or the first URL in text', () => {
    expect(extractUrl('{"slug":"a","previewUrl":"https://a.webshop.haszno.com"}')).toBe('https://a.webshop.haszno.com')
    expect(extractUrl('Nézd: https://x.hu/rolunk ok')).toBe('https://x.hu/rolunk')
    expect(extractUrl('nincs')).toBeNull()
  })

  it('describeInput lists every op in full', () => {
    const ops = Array.from({ length: 6 }, (_, i) => ({ op: 'add_widget', page: 'home', widget: { type: 'text', props: { title: `Kérdés ${i}` } } }))
    const d = describeInput({ slug: 'pekseg', baseVersion: 40, ops })
    expect(d).toContain('ops (6):')
    expect(d).toContain('6. {"op":"add_widget","page":"home"')
    expect(d).toContain('Kérdés 5')
    expect(d).toContain('baseVersion: 40')
  })

  it('isReadOnlyTool auto-approves only an explicit list of reads', () => {
    expect(isReadOnlyTool('mcp__haszno__haszno_webshop_inspect_page')).toBe(true)
    expect(isReadOnlyTool('mcp__haszno__haszno_webshop_page_batch')).toBe(false)
    expect(isReadOnlyTool('mcp__haszno__haszno_webshop_undo')).toBe(false)
    expect(isReadOnlyTool('mcp__haszno__haszno_catalog_update_product')).toBe(false)
    expect(isReadOnlyTool('mcp__other__haszno_webshop_list_pages')).toBe(false)
  })

  it('extractNote returns the tool note', () => {
    expect(extractNote('{"previewUrl":"https://a","note":"Csak a vázlatban létezik"}')).toBe('Csak a vázlatban létezik')
    expect(extractNote('x')).toBeNull()
  })

  it('is registered as `haszno webshop studio`', () => {
    const program = new Command()
    registerWebshopCommands(program, {}, async () => '{}')
    const webshop = program.commands.find((c) => c.name() === 'webshop')!
    expect(webshop.commands.map((c) => c.name())).toContain('studio')
  })
})
