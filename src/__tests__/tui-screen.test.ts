import { describe, it, expect } from 'vitest'
import { fit, maxChatScroll, render, sanitize, stripAnsi, truncate, visibleWidth, wrap } from '../tui/screen.js'
import type { ChatEntry, StudioState } from '../tui/types.js'

function makeState(overrides: Partial<StudioState> = {}): StudioState {
  return {
    shopSlug: 'test-shop',
    pages: [
      { slug: 'home', title: 'Főoldal', widgets: ['hero', 'products'] },
      { slug: 'rolunk', title: 'Rólunk', widgets: [] },
      { slug: 'kapcsolat', title: 'Kapcsolat', widgets: [] },
    ],
    selectedPage: 0,
    draftVersion: 3,
    baseVersion: 7,
    previewUrl: null,
    agent: { state: 'ready', detail: null, command: null, account: 'Claude Max', busy: false },
    busy: false,
    chat: [],
    input: '',
    focus: 'pages',
    chatScroll: 0,
    status: '',
    ...overrides,
  }
}

const plain = (s: StudioState, cols = 80, rows = 24): string[] => render(s, cols, rows, { color: false })
const body = (lines: string[]): string => lines.slice(1, -2).join('\n')

describe('width helpers', () => {
  it('counts ANSI as 0, accented letters as 1, CJK/emoji as 2', () => {
    expect(visibleWidth('\x1b[1mbold\x1b[0m')).toBe(4)
    expect(visibleWidth('árvíztűrő')).toBe(9)
    expect(visibleWidth('hello 世界')).toBe(10)
    expect(visibleWidth('a😀b')).toBe(4)
  })

  it('truncate cuts to the width with an ellipsis and keeps styles closed', () => {
    expect(truncate('hello', 10)).toBe('hello')
    expect(truncate('hello world', 8)).toBe('hello w…')
    expect(truncate('你好世界', 5)).toBe('你好…')
    expect(truncate('x', 0)).toBe('')
    const cut = truncate('\x1b[1mbold text\x1b[0m', 5)
    expect(stripAnsi(cut)).toBe('bold…')
    expect(cut.endsWith('\x1b[0m')).toBe(true)
  })

  it('fit pads to exactly the width', () => {
    expect(visibleWidth(fit('\x1b[31mab\x1b[0m', 6))).toBe(6)
    expect(visibleWidth(fit('nagyon hosszú szöveg', 6))).toBe(6)
  })

  it('wrap breaks on words, keeps newlines and splits over-long words', () => {
    expect(wrap('hello world this is a test', 10)).toEqual(['hello', 'world this', 'is a test'])
    expect(wrap('egy\nkettő', 20)).toEqual(['egy', 'kettő'])
    expect(wrap('', 10)).toEqual([''])
    for (const l of wrap('supercalifragilisticexpialidocious', 10)) expect(visibleWidth(l)).toBeLessThanOrEqual(10)
  })
})

describe('render', () => {
  it('returns exactly rows lines, each exactly cols wide, for many sizes', () => {
    const chat: ChatEntry[] = [
      { kind: 'user', text: 'Tegyél a főoldalra egy vásárlói vélemények szekciót 🙂 és 关于我们' },
      { kind: 'assistant', messageId: 'm', text: 'Rendben, hozzáadom.\nKész.' },
      { kind: 'tool', id: 't', tool: 'haszno_webshop_page_batch', status: 'ok', summary: '{"ops":[{"op":"add_widget"}]}' },
    ]
    for (const [cols, rows] of [[120, 40], [80, 24], [61, 10], [59, 12], [20, 4]] as const) {
      const lines = render(makeState({ chat, input: 'árvíztűrő tükörfúrógép'.repeat(8), focus: 'input' }), cols, rows)
      expect(lines).toHaveLength(rows)
      for (const l of lines) expect(visibleWidth(l)).toBe(cols)
    }
  })

  it('header shows the shop, draft version and agent state', () => {
    const header = plain(makeState({ shopSlug: 'my-shop', draftVersion: 5 }))[0]!
    expect(header).toContain('Haszno webshop stúdió')
    expect(header).toContain('my-shop')
    expect(header).toContain('vázlat v5')
    expect(header).toContain('Claude Code: kész')
    expect(plain(makeState({ busy: true }))[0]).toContain('dolgozik')
    expect(plain(makeState({ agent: { state: 'auth_required', detail: null, command: 'x', account: null, busy: false } }))[0]).toContain('bejelentkezés kell')
  })

  it('left pane marks the selected page and lists its widgets', () => {
    const b = body(plain(makeState({ selectedPage: 0 })))
    expect(b).toContain('› Főoldal')
    expect(b).toContain('· hero')
    expect(b).toContain('  Rólunk')
    expect(body(plain(makeState({ pages: [], selectedPage: 0 })))).toContain('betöltés')
  })

  it('keeps the selected page visible in a long page list', () => {
    const pages = Array.from({ length: 30 }, (_, i) => ({ slug: `p${i}`, title: `Oldal ${i}`, widgets: [] }))
    expect(body(plain(makeState({ pages, selectedPage: 25 }), 80, 12))).toContain('› Oldal 25')
  })

  it('drops the left pane below 60 columns', () => {
    const b = body(plain(makeState(), 59))
    expect(b).not.toContain('│')
    expect(b).not.toContain('Főoldal')
  })

  it('renders user, tool, permission and system entries', () => {
    const b = body(
      plain(
        makeState({
          chat: [
            { kind: 'user', text: 'Szia' },
            { kind: 'tool', id: 't1', tool: 'haszno_webshop_validate', status: 'error', summary: 'hiba' },
            { kind: 'permission', id: 'p1', tool: 'haszno_webshop_page_batch', summary: 'add_widget', decision: 'pending' },
            { kind: 'system', text: 'Előnézet: https://x', tone: 'info' },
          ],
        }),
      ),
    )
    expect(b).toContain('te › Szia')
    expect(b).toContain('✗ ⚙ haszno_webshop_validate')
    expect(b).toContain('? Jóváhagyod: haszno_webshop_page_batch [Ctrl+Y/N]')
    expect(b).toContain('Előnézet: https://x')
  })

  it('chatScroll scrolls back and is clamped', () => {
    const chat: ChatEntry[] = Array.from({ length: 40 }, (_, i) => ({ kind: 'system', text: `Sor ${i}`, tone: 'info' }))
    expect(body(plain(makeState({ chat })))).toContain('Sor 39')
    const scrolled = body(plain(makeState({ chat, chatScroll: 10 })))
    expect(scrolled).not.toContain('Sor 39')
    expect(scrolled).toContain('Sor 29')
    expect(body(plain(makeState({ chat, chatScroll: 999 })))).toContain('Sor 0')
  })

  it('prompt shows the end of the input and a cursor only in input focus', () => {
    const lines = render(makeState({ input: 'hosszú kérés vége', focus: 'input' }), 80, 24)
    expect(stripAnsi(lines[22]!)).toContain('› hosszú kérés vége')
    expect(lines[22]).toContain('\x1b[7m \x1b[0m')
    expect(render(makeState({ input: 'x', focus: 'pages' }), 80, 24)[22]).not.toContain('\x1b[7m')
    const long = plain(makeState({ input: 'a'.repeat(200) + 'VÉGE', focus: 'input' }))[22]!
    expect(long).toContain('VÉGE')
  })

  it('footer shows the status, or as many key hints as fit', () => {
    expect(plain(makeState({ status: 'Még egy Ctrl+P a közzétételhez' }))[23]).toContain('Még egy Ctrl+P')
    expect(plain(makeState(), 140)[23]).toContain('Ctrl+C: kilépés')
    const narrow = plain(makeState(), 40)[23]!
    expect(narrow).toContain('Tab: váltás')
    expect(narrow).not.toContain('…')
  })

  it('strips escape sequences and control characters from server and agent text', () => {
    const evil = 'Rólunk\x1b]52;c;aGFjaw==\x07\x1b[2J\x1b[H\x1bc\x9b31m\b\x07vége'
    expect(sanitize(evil)).toBe('Rólunkvége')
    expect(sanitize('a\nb')).toBe('a b')
    expect(sanitize('a\r\nb', true)).toBe('a\nb')
    const lines = plain(
      makeState({
        shopSlug: 'x\x1b[31m',
        pages: [{ slug: 'p', title: evil, widgets: ['\x1b]0;cím\x07Hős'] }],
        chat: [
          { kind: 'assistant', messageId: 'm', text: evil },
          { kind: 'tool', id: 't', tool: 'haszno\x1b[2Jx', status: 'ok', summary: evil },
        ],
        status: 'kész\x1b[2J',
      }),
    )
    expect(lines.join('')).not.toMatch(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/)
    expect(body(lines)).toContain('Rólunkvége')
    expect(body(lines)).toContain('· Hős')
  })

  it('maxChatScroll matches what the chat pane can scroll', () => {
    const chat: ChatEntry[] = Array.from({ length: 40 }, (_, i) => ({ kind: 'system', text: `Sor ${i}`, tone: 'info' }))
    expect(maxChatScroll(makeState({ chat }), 80, 24)).toBe(40 - 21)
    expect(maxChatScroll(makeState({ chat: [] }), 80, 24)).toBe(0)
  })

  it('color: false emits no escape codes', () => {
    expect(plain(makeState({ chat: [{ kind: 'user', text: 'x' }] })).join('')).not.toContain('\x1b[')
  })
})
