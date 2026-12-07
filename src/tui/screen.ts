/**
 * Pure renderer for `haszno webshop studio`: StudioState → exactly `rows` lines, each at most
 * `cols` visible columns wide. No I/O — the command writes the lines to the terminal.
 */
import type { BridgeState } from '../bridge/agent.js'
import type { ChatEntry, StudioState } from './types.js'

const ANSI = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  inverse: '\x1b[7m',
  red: '\x1b[31m',
  yellow: '\x1b[33m',
  cyan: '\x1b[36m',
  teal: '\x1b[38;5;30m',
}

type Codes = { [K in keyof typeof ANSI]: string }

const NO_CODES = Object.fromEntries(Object.keys(ANSI).map((k) => [k, ''])) as Codes

const ANSI_RE = /\x1b\[[0-9;?]*[A-Za-z]/g
const ANSI_AT_START = /^\x1b\[[0-9;?]*[A-Za-z]/

export const DEFAULT_HINTS = [
  'Tab: váltás',
  '↑↓: oldal',
  'Enter: küldés',
  'Ctrl+Y/Ctrl+N: jóváhagyás',
  'p: előnézet',
  'uu: visszavonás',
  'Ctrl+P: közzététel',
  'Ctrl+C: kilépés',
]

export function stripAnsi(s: string): string {
  return s.replace(ANSI_RE, '')
}

/**
 * Text from the server or the agent, made safe for a raw terminal: every escape sequence (CSI, OSC — e.g. clipboard
 * writes —, single ESC commands) and every C0/C1 control character is removed; newlines and tabs become spaces
 * unless `keepNewlines`.
 */
export function sanitize(s: string, keepNewlines = false): string {
  const noEsc = s
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?/g, '')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[\x20-\x2f]*[\x30-\x7e]/g, '')
    .replace(/\x9b[0-?]*[ -/]*[@-~]/g, '')
  const ws = noEsc.replace(/\t/g, ' ').replace(/\r\n?/g, '\n')
  return (keepNewlines ? ws : ws.replace(/\n/g, ' ')).replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, '')
}

function charWidth(cp: number): number {
  // zero-width: combining marks, ZWSP/ZWJ, variation selectors
  if ((cp >= 0x300 && cp <= 0x36f) || (cp >= 0x200b && cp <= 0x200f) || (cp >= 0xfe00 && cp <= 0xfe0f)) return 0
  if (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0x303e) ||
    (cp >= 0x3041 && cp <= 0x33ff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xa000 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe30 && cp <= 0xfe4f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1f64f) ||
    (cp >= 0x1f900 && cp <= 0x1f9ff) ||
    (cp >= 0x1fa70 && cp <= 0x1faff) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  ) {
    return 2
  }
  return 1
}

/** Terminal columns a string occupies (ANSI escapes count as 0, wide chars as 2). */
export function visibleWidth(s: string): number {
  let w = 0
  for (const ch of stripAnsi(s)) w += charWidth(ch.codePointAt(0) ?? 0)
  return w
}

/** Cut to at most `width` visible columns, ending in '…' when cut. ANSI escapes are kept. */
export function truncate(s: string, width: number): string {
  if (width <= 0) return ''
  if (visibleWidth(s) <= width) return s
  let out = ''
  let w = 0
  let rest = s
  let styled = false
  while (rest.length > 0) {
    const esc = ANSI_AT_START.exec(rest)
    if (esc) {
      out += esc[0]
      styled = true
      rest = rest.slice(esc[0].length)
      continue
    }
    const cp = rest.codePointAt(0) ?? 0
    const ch = String.fromCodePoint(cp)
    const cw = charWidth(cp)
    if (w + cw > width - 1) break
    out += ch
    w += cw
    rest = rest.slice(ch.length)
  }
  return out + '…' + (styled ? ANSI.reset : '')
}

/** Truncate, then pad with spaces to exactly `width` visible columns. */
export function fit(s: string, width: number): string {
  const t = truncate(s, width)
  return t + ' '.repeat(Math.max(0, width - visibleWidth(t)))
}

/** Word-wrap plain text to `width` columns. Newlines are kept; over-long words are split. */
export function wrap(text: string, width: number): string[] {
  if (width <= 0) return ['']
  const lines: string[] = []
  for (const paragraph of sanitize(text, true).split('\n')) {
    let line = ''
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const sep = line ? ' ' : ''
      if (visibleWidth(line + sep + word) <= width) {
        line += sep + word
        continue
      }
      if (line) lines.push(line)
      let piece = word
      while (visibleWidth(piece) > width) {
        let head = ''
        for (const ch of piece) {
          if (visibleWidth(head + ch) > width) break
          head += ch
        }
        if (!head) head = String.fromCodePoint(piece.codePointAt(0) ?? 32)
        lines.push(head)
        piece = piece.slice(head.length)
      }
      line = piece
    }
    lines.push(line)
  }
  return lines.length > 0 ? lines : ['']
}

function agentLabel(s: { state: BridgeState; detail: string | null }, busy: boolean): string {
  switch (s.state) {
    case 'ready':
      return busy ? 'Claude Code: dolgozik…' : 'Claude Code: kész'
    case 'starting':
      return 'Claude Code: indul…'
    case 'auth_required':
      return 'Claude Code: bejelentkezés kell'
    case 'not_installed':
      return 'Claude Code: nincs telepítve'
    case 'haszno_login':
      return 'Haszno: bejelentkezés kell'
    case 'error':
      return `Hiba: ${sanitize(s.detail ?? 'ismeretlen')}`
  }
}

/** Lines of one chat entry, wrapped to `width`. */
function entryLines(entry: ChatEntry, c: Codes, width: number): string[] {
  const indented = (prefixWidth: number, text: string, style: string): string[] =>
    wrap(text, Math.max(1, width - prefixWidth)).map((l) => ' '.repeat(prefixWidth) + style + l + c.reset)
  switch (entry.kind) {
    case 'user':
      return wrap(entry.text, Math.max(1, width - 5)).map((l, i) => (i === 0 ? `${c.cyan}${c.bold}te ›${c.reset} ` : '     ') + l)
    case 'assistant':
      return wrap(entry.text, width)
    case 'tool': {
      const mark = entry.status === 'running' ? `${c.dim}…` : entry.status === 'ok' ? `${c.teal}✓` : `${c.red}✗`
      return [truncate(`${mark} ⚙ ${sanitize(entry.tool)}${c.reset}`, width), ...(entry.summary ? indented(4, entry.summary, c.dim) : [])]
    }
    case 'permission': {
      const tail =
        entry.decision === 'pending'
          ? `${c.yellow}${c.bold}[Ctrl+Y/N]${c.reset}`
          : entry.decision === 'approve'
            ? `${c.teal}jóváhagyva${c.reset}`
            : `${c.red}elutasítva${c.reset}`
      return [
        truncate(`${c.yellow}? Jóváhagyod:${c.reset} ${sanitize(entry.tool)} ${tail}`, width),
        ...(entry.summary ? indented(4, entry.summary, c.dim) : []),
      ]
    }
    case 'system':
      return wrap(entry.text, width).map((l) => `${entry.tone === 'error' ? c.red : c.dim}${l}${c.reset}`)
  }
}

function leftPane(state: StudioState, width: number, height: number, c: Codes): string[] {
  const lines: string[] = [`${c.bold}Oldalak${c.reset}`]
  let selectedRow = 0
  if (state.pages.length === 0) lines.push(`${c.dim}(betöltés…)${c.reset}`)
  state.pages.forEach((page, i) => {
    const label = sanitize(page.title || page.slug)
    if (i !== state.selectedPage) {
      lines.push(`  ${label}`)
      return
    }
    selectedRow = lines.length
    lines.push(`${state.focus === 'pages' ? c.inverse : c.bold}${fit(`› ${label}`, width)}${c.reset}`)
    for (const widget of page.widgets) lines.push(`${c.dim}   · ${sanitize(widget)}${c.reset}`)
  })
  // keep the selected page visible when the list is taller than the pane
  const start = selectedRow >= height ? selectedRow - height + 1 : 0
  const visible = lines.slice(start, start + height)
  while (visible.length < height) visible.push('')
  return visible.map((l) => fit(l, width))
}

/** Layout numbers shared by render() and maxChatScroll(). */
function layout(cols: number, rows: number): { showLeft: boolean; leftWidth: number; rightWidth: number; paneHeight: number } {
  const showLeft = cols >= 60
  const leftWidth = showLeft ? Math.min(32, Math.floor(cols * 0.3)) : 0
  return { showLeft, leftWidth, rightWidth: cols - leftWidth - (showLeft ? 1 : 0), paneHeight: rows - 3 }
}

function chatLines(state: StudioState, width: number, c: Codes): string[] {
  const all: string[] = []
  if (state.chat.length === 0) {
    const hint = 'Írd le, mit változtasson Claude a webshopodon — pl. „tegyél a főoldalra egy vásárlói véleményeket mutató szekciót”. A Tab vált a mezőre.'
    all.push(...wrap(hint, width).map((l) => `${c.dim}${l}${c.reset}`))
  }
  for (const entry of state.chat) {
    if (all.length > 0 && entry.kind === 'user') all.push('')
    all.push(...entryLines(entry, c, width))
  }
  return all
}

/** The largest useful chatScroll for this terminal size. */
export function maxChatScroll(state: StudioState, cols: number, rows: number): number {
  const { rightWidth, paneHeight } = layout(cols, rows)
  return Math.max(0, chatLines(state, rightWidth, NO_CODES).length - paneHeight)
}

function chatPane(state: StudioState, width: number, height: number, c: Codes): string[] {
  const all = chatLines(state, width, c)
  const maxScroll = Math.max(0, all.length - height)
  const scroll = Math.min(Math.max(0, state.chatScroll), maxScroll)
  const end = all.length - scroll
  const visible = all.slice(Math.max(0, end - height), end)
  const padded = [...Array<string>(Math.max(0, height - visible.length)).fill(''), ...visible]
  return padded.map((l) => fit(l, width))
}

function footerText(state: StudioState, cols: number): string {
  if (state.status) return sanitize(state.status)
  const hints = [...DEFAULT_HINTS]
  while (hints.length > 1 && visibleWidth(hints.join(' · ')) > cols) hints.pop()
  return hints.join(' · ')
}

export function render(state: StudioState, cols: number, rows: number, opts: { color?: boolean } = {}): string[] {
  const c = opts.color === false ? NO_CODES : ANSI
  if (rows <= 0) return []
  if (cols < 20 || rows < 4) return Array<string>(rows).fill(fit('Túl kicsi ablak', Math.max(0, cols)))

  const { showLeft, leftWidth, rightWidth, paneHeight } = layout(cols, rows)

  const header = [
    `${c.teal}${c.bold}Haszno webshop stúdió${c.reset}`,
    sanitize(state.shopSlug ?? 'alap webshop'),
    state.draftVersion !== null ? `vázlat v${state.draftVersion}` : 'vázlat –',
    agentLabel(state.agent, state.busy),
  ].join(`${c.dim} │ ${c.reset}`)

  const out: string[] = [fit(header, cols)]
  const left = showLeft ? leftPane(state, leftWidth, paneHeight, c) : []
  const right = chatPane(state, rightWidth, paneHeight, c)
  for (let row = 0; row < paneHeight; row++) {
    out.push(showLeft ? `${left[row]}${c.dim}│${c.reset}${right[row]}` : (right[row] ?? ''))
  }

  // keep the end of a long input visible
  const promptWidth = Math.max(1, cols - 3)
  const chars = [...state.input]
  while (chars.length > 0 && visibleWidth(chars.join('')) > promptWidth) chars.shift()
  const cursor = state.focus === 'input' ? `${c.inverse} ${c.reset}` : ''
  const mark = state.focus === 'input' ? `${c.teal}${c.bold}›${c.reset}` : `${c.dim}›${c.reset}`
  out.push(fit(`${mark} ${chars.join('')}${cursor}`, cols))
  out.push(`${c.dim}${fit(footerText(state, cols), cols)}${c.reset}`)
  return out
}
