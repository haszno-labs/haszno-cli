import { Command } from 'commander'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { filterOutput } from '../client/fields.js'
import { HasznoApiError } from '../client/error.js'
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
  const preview = {
    operationId: '01234567-1234-1234-1234-123456789abc', shopId: 1, status: 'preview',
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    changes: [{ productId: 7, oldPriceGross: 10, newPriceGross: 12 }],
  }
  const products = {
    previewPrices: vi.fn(async () => preview),
    pricePlanStatus: vi.fn(async () => preview),
    applyPricePlan: vi.fn(async () => ({ ...preview, status: 'applied' })),
  }
  async function run(args: string, apiKey = 'account') {
    const cmd = new Command()
    registerWorkflow(cmd, { proposals, products } as unknown as HasznoClient, { baseUrl: 'https://example.org', apiKey }, 'north', dir)
    await cmd.parseAsync(args.split(' '), { from: 'user' })
    return JSON.parse(log.mock.calls.at(-1)![0])
  }
  return { run, proposals, row, products, preview, shop: (args: string) => run(args, 'haszno_shop') }
}

it('isolates receipts, requires confirmation, and only rolls back the recorded batch once', async () => {
  const { run, proposals } = fixture()
  const { id } = await run('plan proposals --ids 7')
  await expect(run('diff ' + id, 'another')).rejects.toThrow('not found')
  await expect(run('apply ' + id)).rejects.toThrow('--yes')
  expect(proposals.approve).not.toHaveBeenCalled()
  await expect(run('apply ' + id + ' --yes')).rejects.toThrow('--accept-current')
  await run('apply ' + id + ' --yes --accept-current')
  expect(proposals.approve).toHaveBeenCalledWith({ ids: [7] })
  await run('undo ' + id + ' --yes')
  await expect(run('undo ' + id + ' --yes')).rejects.toThrow()
  expect(proposals.rollback).toHaveBeenCalledWith({ batchId: 'batch' })
  expect(proposals.rollback).toHaveBeenCalledTimes(1)
})

it('preserves the rollback evidence even when the receipt cannot be saved', async () => {
  const { run, proposals } = fixture()
  const { id } = await run('plan proposals --ids 7')
  await run('apply ' + id + ' --yes --accept-current')
  const dir = dirs.at(-1)!
  const scope = readdirSync(dir)[0]
  proposals.rollback.mockImplementationOnce(async () => {
    mkdirSync(join(dir, scope, id + '.undone'))
    return { rolledBack: 1 }
  })
  const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
  await expect(run('undo ' + id + ' --yes')).rejects.toThrow('Do not retry')
  expect(err).toHaveBeenCalledWith(expect.stringContaining('"rolledBack":1'))
  expect(proposals.rollback).toHaveBeenCalledTimes(1)
})

it('blocks changed proposals and never replays an uncertain write', async () => {
  const { run, proposals, row } = fixture()
  const { id } = await run('plan proposals --ids 7')
  row.proposedPriceGross++
  await expect(run('apply ' + id + ' --yes --accept-current')).rejects.toThrow('changed')
  row.proposedPriceGross--
  proposals.approve.mockRejectedValueOnce(new Error('timeout'))
  await expect(run('apply ' + id + ' --yes --accept-current')).rejects.toThrow('timeout')
  expect((await run('resume ' + id)).status).toBe('apply_unknown')
  await expect(run('apply ' + id + ' --yes')).rejects.toThrow('attempted')
  expect(proposals.approve).toHaveBeenCalledTimes(1)
})

it('rejects unknown plan kinds and receipts from a different plan', async () => {
  const { run, proposals } = fixture()
  const { id } = await run('plan proposals --ids 7')
  const dir = dirs.at(-1)!
  const base = join(dir, readdirSync(dir)[0], id)
  writeFileSync(base + '.applied', 'null')
  await expect(run('apply ' + id + ' --yes --accept-current')).rejects.toThrow('receipt')
  writeFileSync(base + '.applied', JSON.stringify({ planId: 'other', batchId: 'batch', applied: 1 }))
  await expect(run('undo ' + id + ' --yes')).rejects.toThrow('receipt')
  expect(proposals.rollback).not.toHaveBeenCalled()
  writeFileSync(base + '.json', JSON.stringify({ kind: 'other' }))
  await expect(run('apply ' + id + ' --yes --accept-current')).rejects.toThrow('Invalid proposal plan')
  expect(proposals.approve).not.toHaveBeenCalled()
})

it('retains the partial batch without claiming a partial rollback succeeded', async () => {
  const { run, proposals, row } = fixture()
  proposals.list.mockResolvedValue([row, { ...row, id: 8 }])
  const { id } = await run('plan proposals --ids 7,8')
  await expect(run('apply ' + id + ' --yes --accept-current')).rejects.toThrow('Incomplete')
  expect((await run('resume ' + id)).status).toBe('apply_incomplete')
  proposals.rollback.mockResolvedValue({ rolledBack: 0 })
  await expect(run('undo ' + id + ' --yes')).rejects.toThrow('Incomplete')
  expect((await run('resume ' + id)).status).toBe('undo_incomplete')
})

it('keeps dry-run and resume read-only and requires a separate reversed price plan', async () => {
  const { shop, products, preview } = fixture()
  const { id } = await shop('plan prices --ids 7')
  await shop('apply ' + id + ' --yes --dry-run')
  await shop('apply ' + id + ' --yes --resume')
  expect(products.applyPricePlan).not.toHaveBeenCalled()
  await shop('apply ' + id + ' --yes')
  const reverse = { ...preview, undoOf: preview.operationId, operationId: '01234567-1234-4234-8234-123456789abc',
    changes: [{ productId: 7, oldPriceGross: 12, newPriceGross: 10 }] }
  preview.status = 'expired'
  await expect(shop('undo ' + id + ' --yes')).rejects.toThrow('conflicts')
  await expect(shop('resume ' + id)).rejects.toThrow('conflicts')
  preview.status = 'applied'
  products.previewPrices.mockResolvedValueOnce({ ...reverse, shopId: 2 }).mockResolvedValueOnce(reverse)
  await expect(shop('undo ' + id + ' --yes')).rejects.toThrow('Invalid reversal')
  const next = await shop('undo ' + id + ' --yes')
  expect(next.id).not.toBe(id)
  expect(next.status).toBe('preview')
  expect(products.applyPricePlan).toHaveBeenCalledTimes(1)
})

it('applies matching shop prices only once despite reordered object keys', async () => {
  const { shop, products, preview } = fixture()
  const { id } = await shop('plan prices --ids 7')
  preview.changes = [{ newPriceGross: 12, productId: 7, oldPriceGross: 10 }]
  await shop('apply ' + id + ' --yes')
  await expect(shop('apply ' + id + ' --yes')).rejects.toThrow('attempted')
  expect(products.applyPricePlan).toHaveBeenCalledTimes(1)
})

it('requires explicit recovery of a dead price claim and reuses the same operation', async () => {
  const { shop, products, preview } = fixture()
  const { id } = await shop('plan prices --ids 7')
  const dir = dirs.at(-1)!
  const marker = join(dir, readdirSync(dir)[0], id + '.applying')
  writeFileSync(marker, JSON.stringify({ pid: process.pid }))
  await expect(shop('apply ' + id + ' --yes --recover')).rejects.toThrow('active')
  writeFileSync(marker, JSON.stringify({ pid: 2147483647 }))
  await expect(shop('apply ' + id + ' --yes')).rejects.toThrow('Already')
  await shop('apply ' + id + ' --yes --recover --resume')
  expect(products.applyPricePlan).not.toHaveBeenCalled()
  await shop('apply ' + id + ' --yes --recover')
  expect(products.applyPricePlan).toHaveBeenCalledWith(preview.operationId)
})

it('rejects expired or changed previews and inconsistent status', async () => {
  const { shop, products, preview } = fixture()
  preview.changes[0].newPriceGross = -1
  await expect(shop('plan prices --ids 7')).rejects.toThrow('Invalid')
  preview.changes[0].newPriceGross = 12
  await expect(shop('plan prices --ids 7,8')).rejects.toThrow('Invalid')
  products.previewPrices.mockResolvedValueOnce({ ...preview, ...{ undoOf: preview.operationId } })
  await expect(shop('plan prices --ids 7')).rejects.toThrow('Invalid')
  const { id } = await shop('plan prices --ids 7')
  preview.shopId++
  await expect(shop('resume ' + id)).rejects.toThrow('mismatch')
  await expect(shop('apply ' + id + ' --yes')).rejects.toThrow('changed')
  preview.shopId--
  preview.expiresAt = new Date(0).toISOString()
  await expect(shop('plan prices --ids 7')).rejects.toThrow('expired')
  expect(products.applyPricePlan).not.toHaveBeenCalled()
})

it.each(['timeout', 'mismatch'])('reconciles an uncertain price write: %s', async reason => {
  const { shop, products, preview } = fixture()
  const { id } = await shop('plan prices --ids 7')
  if (reason === 'timeout') products.applyPricePlan.mockRejectedValueOnce(new Error(reason))
  else products.applyPricePlan.mockResolvedValueOnce({ ...preview, shopId: 3, status: 'applied' })
  await expect(shop('apply ' + id + ' --yes')).rejects.toThrow()
  preview.status = 'applied'
  expect((await shop('resume ' + id)).status).toBe('applied')
  expect((await shop('diff ' + id)).status).toBe('applied')
  await expect(shop('apply ' + id + ' --yes')).rejects.toThrow()
  expect(products.applyPricePlan).toHaveBeenCalledTimes(1)
})

it('allows explicit retry after refusal but never trusts an excessive approval count', async () => {
  const { run, proposals } = fixture()
  const { id } = await run('plan proposals --ids 7')
  proposals.approve.mockRejectedValueOnce(new HasznoApiError(429, 'limited'))
  const apply = 'apply ' + id + ' --yes --accept-current'
  await expect(run(apply)).rejects.toThrow('limited')
  proposals.approve.mockResolvedValueOnce({ applied: 2, batchId: 'batch' })
  await expect(run(apply)).rejects.toThrow('Invalid approval')
  await expect(run('undo ' + id + ' --yes')).rejects.toThrow()
  expect(proposals.rollback).not.toHaveBeenCalled()
})

it('rejects invalid snapshots and keeps impossible rollback counts unknown', async () => {
  const { run, proposals, row } = fixture()
  row.proposedPriceGross = NaN
  await expect(run('plan proposals --ids 7')).rejects.toThrow('Invalid proposal')
  row.proposedPriceGross = 12
  const { id } = await run('plan proposals --ids 7')
  const apply = 'apply ' + id + ' --yes --accept-current'
  await Promise.allSettled([run(apply), run(apply)])
  expect(proposals.approve).toHaveBeenCalledTimes(1)
  proposals.rollback.mockResolvedValue({ rolledBack: 2 })
  const undo = 'undo ' + id + ' --yes'
  await Promise.allSettled([run(undo), run(undo)])
  expect(proposals.rollback).toHaveBeenCalledTimes(1)
  expect((await run('resume ' + id)).status).toBe('undo_unknown')
})

it('isolates named profiles from default, legacy and environment credentials', () => {
  const home = mkdtempSync(join(tmpdir(), 'profiles-'))
  dirs.push(home)
  for (const name of ['arfutar', 'haszno', 'haszno/profiles/north']) {
    const dir = join(home, '.config', name)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ apiKey: 'fixture', userName: name }))
  }
  const cli = (args: string[], env = {}) => spawnSync(process.execPath, ['dist/index.js', 'whoami', '--compact', ...args],
    { encoding: 'utf8', env: { HOME: home, CI: 'true', ...env } })
  expect(JSON.parse(cli(['--profile=north']).stdout).userName).toBe('haszno/profiles/north')
  expect(JSON.parse(cli(['--profile', 'south']).stdout).authenticated).toBe(false)
  expect(cli(['--profile', 'north'], { HASZNO_API_KEY: 'override' }).status).toBe(2)
  expect(cli(['--profile', 'north'], { HASZNO_ADMIN_TOKEN: 'override' }).status).toBe(2)
  expect(cli(['--profile', 'north', '--admin-token=override']).status).toBe(2)
  expect(cli(['--profile', 'north', '--profile', 'south']).status).toBe(2)
})
