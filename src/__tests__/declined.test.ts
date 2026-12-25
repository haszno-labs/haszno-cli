import { afterEach, expect, it, vi } from 'vitest'
import { declined } from '../client/cli-error.js'

afterEach(() => { vi.restoreAllMocks() })

it.each([false, true])('a "no" typed at the prompt is no failure, and leaves the JSON output empty (json: %s)', (json) => {
  const exit = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('exit') })
  const stdout = vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
  declined(json, true)
  expect(exit).not.toHaveBeenCalled()
  expect(stdout).toHaveBeenCalledTimes(json ? 0 : 1)
})
