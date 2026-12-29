import { Command } from 'commander'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { filterOutput } from '../client/fields.js'
import type { HasznoClient } from '../client/index.js'
import { registerWorkflow } from '../commands/workflow.js'

const dirs: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

it('projects compact JSON and preserves record boundaries', () => {
  expect(filterOutput('{\n "id":1, "other":2\n}\n', ['id'], vi.fn(), true)).toBe('{"id":1}\n')
})

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'plans-'))
  dirs.push(dir)
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const row = { id: 7, productId: 2, status: 'pending', oldPriceGross: 10, proposedPriceGross: 12 }
  const proposals = {
    list: vi.fn(async () => [row]),
    approve: vi.fn(async () => ({ applied: 1, batchId: 'batch' })),
    rollback: vi.fn(async () => ({ rolledBack: 1 })),
  }
  async function run(args: string, apiKey = 'account') {
    const cmd = new Command()
    registerWorkflow(cmd, { proposals } as unknown as HasznoClient, { baseUrl: 'https://example.org', apiKey }, 'north', dir)
    await cmd.parseAsync(args.split(' '), { from: 'user' })
    return JSON.parse(log.mock.calls.at(-1)![0])
  }
  return { run, proposals, row }
}

it('isolates receipts, requires confirmation, and only rolls back the recorded batch once', async () => {
  const { run, proposals } = fixture()
  const { id } = await run('plan proposals --ids 7')
  await expect(run('diff ' + id, 'another')).rejects.toThrow('not found')
  await expect(run('apply ' + id)).rejects.toThrow('--yes')
  expect(proposals.approve).not.toHaveBeenCalled()
  await run('apply ' + id + ' --yes')
  expect(proposals.approve).toHaveBeenCalledWith({ ids: [7] })
  await run('undo ' + id + ' --yes')
  await expect(run('undo ' + id + ' --yes')).rejects.toThrow()
  expect(proposals.rollback).toHaveBeenCalledWith({ batchId: 'batch' })
  expect(proposals.rollback).toHaveBeenCalledTimes(1)
})

it('blocks changed proposals and never replays an uncertain write', async () => {
  const { run, proposals, row } = fixture()
  const { id } = await run('plan proposals --ids 7')
  row.proposedPriceGross++
  await expect(run('apply ' + id + ' --yes')).rejects.toThrow('changed')
  row.proposedPriceGross--
  proposals.approve.mockRejectedValueOnce(new Error('timeout'))
  await expect(run('apply ' + id + ' --yes')).rejects.toThrow('timeout')
  expect((await run('resume ' + id)).status).toBe('apply_unknown')
  await expect(run('apply ' + id + ' --yes')).rejects.toThrow('attempted')
  expect(proposals.approve).toHaveBeenCalledTimes(1)
})
