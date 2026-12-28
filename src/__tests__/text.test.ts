import { expect, it, vi } from 'vitest'
import { printJson } from '../client/text.js'

it('escapes in JSON the control characters that JSON.stringify leaves as they are', () => {
  let out = ''
  const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => { out += String(chunk); return true })
  const value = { name: 'Bögre\u009b2J\u007f' }
  try { printJson(value) } finally { spy.mockRestore() }
  expect(out).not.toMatch(/[\x7f-\x9f]/)
  expect(JSON.parse(out)).toEqual(value)
})
