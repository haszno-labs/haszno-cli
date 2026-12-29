import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const src = join(__dirname, '..')
const files = (readdirSync(src, { recursive: true }) as string[]).filter((f) => f.endsWith('.ts') && !f.includes('__tests__'))

// These packages take hundreds of milliseconds to load. A static import would slow down every command.
describe('startup', () => {
  it('loads the MCP SDK, zod and the Blob client only in the commands that need them', () => {
    const slow = /^import (?!type )[^\n]*from '(@modelcontextprotocol\/|@vercel\/blob|zod)/m
    expect(files.filter((f) => slow.test(readFileSync(join(src, f), 'utf8'))).sort()).toEqual([
      join('client', 'scan-journal.ts'), join('commands', 'ads-mcp.ts'),
    ])
    const lazyOnly = /^import (?!type )[^\n]*from '[^']*(ads-mcp|scan-journal)\.js'/m
    expect(files.filter((f) => lazyOnly.test(readFileSync(join(src, f), 'utf8')))).toEqual([])
  })
})
