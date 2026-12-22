/**
 * Shared state for `haszno webshop studio` — the generative terminal UI of the webshop builder.
 * `screen.ts` renders a StudioState into lines; `commands/studio.ts` owns and mutates it.
 */
import type { StateSnapshot, ToolStatus } from '../bridge/agent.js'

export interface PageNode {
  /** `home` or the page slug */
  slug: string
  title: string
  /** widget types of the page, in order (filled for the selected page) */
  widgets: string[]
}

export type ChatEntry =
  | { kind: 'user'; text: string }
  | { kind: 'assistant'; messageId: string; text: string }
  | { kind: 'tool'; id: string; tool: string; status: ToolStatus; summary: string }
  | { kind: 'permission'; id: string; tool: string; summary: string; decision: 'pending' | 'approve' | 'reject' }
  | { kind: 'system'; text: string; tone: 'info' | 'error' }

export type Focus = 'pages' | 'input'

export interface StudioState {
  /** webshop slug (from --slug) or null for the account's default shop */
  shopSlug: string | null
  pages: PageNode[]
  selectedPage: number
  draftVersion: number | null
  /** theme version for the next write (page_batch / undo `baseVersion`) */
  baseVersion: number | null
  previewUrl: string | null
  agent: StateSnapshot
  /** true while a turn is running */
  busy: boolean
  chat: ChatEntry[]
  /** current text in the prompt line */
  input: string
  focus: Focus
  /** lines scrolled up from the bottom of the chat pane */
  chatScroll: number
  /** one-line status / hint shown in the footer */
  status: string
}
