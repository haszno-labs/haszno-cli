import type { Command } from 'commander'
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, fsyncSync, linkSync, mkdirSync, openSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { HasznoApiError } from '../client/error.js'
import { terminalJson } from '../client/text.js'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { CONFIG_PATH, type Connection } from '../client/config.js'
import { type HasznoClient, isShopToken, type Proposal, type RecommendedPricePlan } from '../client/index.js'
import { priceOperationId, pricePlanIds } from './products.js'

type Change = RecommendedPricePlan['changes'][number] & { proposalId?: number }
type Plan = { kind: 'prices'; preview: RecommendedPricePlan } | { kind: 'proposals'; changes: Change[]; expiresAt: number }

function matches(a: RecommendedPricePlan, b: RecommendedPricePlan) {
  return a.operationId === b.operationId && a.shopId === b.shopId && a.expiresAt === b.expiresAt &&
    a.undoOf === b.undoOf && isDeepStrictEqual(a.changes, b.changes) && isDeepStrictEqual(a.skipped, b.skipped)
}

function validPreview(preview: RecommendedPricePlan, ids?: number[]) {
  const skipped = preview?.skipped ?? []
  if (preview?.status !== 'preview' || !Number.isSafeInteger(preview.shopId) || preview.shopId < 1 ||
      typeof preview.expiresAt !== 'string' || !Number.isFinite(Date.parse(preview.expiresAt)) ||
      !Array.isArray(preview.changes) || !preview.changes.length || !Array.isArray(skipped) ||
      skipped.some(c => typeof c?.reason !== 'string' || !c.reason.trim()) ||
      preview.changes.some(c => !Number.isFinite(c?.oldPriceGross) || !Number.isFinite(c?.newPriceGross) ||
        c.oldPriceGross < 0 || c.newPriceGross < 0)) return false
  const covered = [...preview.changes, ...skipped].map(c => c.productId)
  return covered.every(id => Number.isSafeInteger(id) && id > 0) && new Set(covered).size === covered.length &&
    (!ids || (covered.length === ids.length && covered.every(id => ids.includes(id))))
}

function snapshot(ids: number[], rows: Proposal[]): Change[] {
  return ids.map(proposalId => {
    const row = rows.find(p => p.id === proposalId && p.status === 'pending')
    if (!row) throw new Error('Missing or no longer pending proposal. Create a new plan.')
    if (!Number.isSafeInteger(row.productId) || row.productId < 1 || !Number.isFinite(row.oldPriceGross) ||
        !Number.isFinite(row.proposedPriceGross) || row.oldPriceGross < 0 || row.proposedPriceGross < 0) {
      throw new Error('Invalid proposal preview.')
    }
    return { proposalId, productId: row.productId, oldPriceGross: row.oldPriceGross, newPriceGross: row.proposedPriceGross }
  })
}

export function registerWorkflow(program: Command, client: HasznoClient, connection: Connection, profile: string,
  root = join(dirname(CONFIG_PATH), 'plans')) {
  const scope = createHash('sha256').update(JSON.stringify([profile, connection.baseUrl, connection.apiKey, connection.basicAuth])).digest('hex')
  const dir = join(root, scope)
  const file = (id: string, suffix: string) => {
    if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id)) throw new Error('Invalid plan ID.')
    return join(dir, id + '.' + suffix)
  }
  // Exclusive claims survive crashes: an ambiguous response never enables another write.
  function save(id: string, suffix: string, data: unknown) {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const temp = file(id, randomUUID())
    let linked = false
    try {
      try {
        writeFileSync(temp, JSON.stringify(data), { flag: 'wx', mode: 0o600, flush: true })
        linkSync(temp, file(id, suffix))
        linked = true
      } finally { rmSync(temp, { force: true }) }
      // Flush the directory entry before sending a mutation. Windows cannot open directories this way.
      if (process.platform !== 'win32') {
        const fd = openSync(dir, 'r')
        try { fsyncSync(fd) } finally { closeSync(fd) }
      }
    } catch (error) {
      // No request can start until this returns. Never remove a competing process's claim.
      if (linked && ['applying', 'recovering', 'undoing'].includes(suffix)) unlinkSync(file(id, suffix))
      throw error
    }
  }
  async function mutate<T>(id: string, marker: 'applying' | 'recovering' | 'undoing', send: () => Promise<T>) {
    save(id, marker, { pid: process.pid })
    try { return await send() } catch (error) {
      // Only a definitive refusal permits another explicit, confirmed attempt.
      if (error instanceof HasznoApiError && !error.mayHaveRun && [401, 403, 429].includes(error.status)) {
        unlinkSync(file(id, marker))
      }
      throw error
    }
  }
  function load(id: string, suffix: string) {
    try { return JSON.parse(readFileSync(file(id, suffix), 'utf8')) }
    catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw err
    }
  }
  function show(id: string, plan: Plan, status: string) {
    const changes = plan.kind === 'prices' ? plan.preview.changes : plan.changes
    const expiresAt = plan.kind === 'prices' ? plan.preview.expiresAt : new Date(plan.expiresAt).toISOString()
    const receipt = plan.kind === 'proposals' ? load(id, 'applied') : undefined
    const rollback = load(id, 'undone')
    if (status === 'preview' && Date.parse(expiresAt) <= Date.now()) status = 'expired'
    console.log(terminalJson({ id, kind: plan.kind, status, expiresAt, changes, receipt, rollback,
      ...(plan.kind === 'prices' && { operationId: plan.preview.operationId, undoOf: plan.preview.undoOf, skipped: plan.preview.skipped }),
      ...(plan.kind === 'proposals' && { approval: 'IDs only, not price-locked. Requires --accept-current and --yes.' }),
    }, program.opts().json ? 0 : 2))
  }

  program.command('plan [kind]').description('Preview recommended prices (shop token) or pending proposals (account key)')
    .requiredOption('--ids <ids>', 'Explicit product or proposal IDs')
    .action(async (kind = 'prices', { ids: raw }) => {
      if (!connection.apiKey && !connection.basicAuth) throw new Error('Login required.')
      const ids = [...new Set(pricePlanIds(raw))]
      if (!ids.length) throw new Error('Explicit IDs required.')
      const id = randomUUID()
      let plan: Plan
      if (kind === 'prices' && isShopToken(connection.apiKey)) {
        const preview = await client.products.previewPrices({ ids })
        priceOperationId(preview.operationId)
        if (preview.undoOf != null || !validPreview(preview, ids) || !(Date.parse(preview.expiresAt) > Date.now())) {
          throw new Error('Invalid, empty or expired price preview.')
        }
        plan = { kind, preview }
      } else if (kind === 'proposals' && !isShopToken(connection.apiKey)) {
        const changes = snapshot(ids, await client.proposals.list({ status: 'pending' }))
        plan = { kind, changes, expiresAt: Date.now() + 15 * 60_000 }
      } else throw new Error('Use prices with a shop token or proposals with an account key.')
      save(id, 'json', plan)
      show(id, plan, 'preview')
    })

  for (const verb of ['diff', 'resume', 'apply', 'undo']) {
    const cmd = program.command(verb + ' <id>').description({
      diff: 'Show the saved preview', resume: 'Read status without replaying a write',
      apply: 'Apply a price preview or approve proposal IDs once', undo: 'Prepare a price reversal or roll back a proposal batch',
    }[verb]!)
    if (verb === 'apply' || verb === 'undo') cmd.option('--yes', 'Confirm this plan ID')
      .option('--dry-run', 'Show the local plan only; never submit a change')
      .option('--resume', 'Check status instead of sending a change')
    if (verb === 'apply') cmd.option('--accept-current', 'Approve proposal IDs at server decision time; prices are not locked')
    if (verb === 'apply') cmd.option('--recover', 'Recover an interrupted, still pending price plan once')
    cmd.action(async (id: string, { yes, acceptCurrent, dryRun, resume, recover }) => {
      const plan: Plan = load(id, 'json')
      if (!plan) throw new Error('Plan not found in this profile and connection.')
      const applied = load(id, 'applied') ?? (plan.kind === 'prices' ? load(id, 'reconciled') : undefined)
      const rollback = load(id, 'undone')
      if (plan.kind === 'prices') {
        if (!isShopToken(connection.apiKey) || !validPreview(plan.preview) ||
            (applied !== undefined && applied !== true) || rollback !== undefined) throw new Error('Invalid price record.')
        priceOperationId(plan.preview.operationId)
        if (plan.preview.undoOf != null) priceOperationId(plan.preview.undoOf)
      } else {
        const { z } = await import('zod')
        const proposal = z.strictObject({
          kind: z.literal('proposals'), expiresAt: z.int().positive(),
          changes: z.array(z.strictObject({
            productId: z.int().positive(), proposalId: z.int().positive(),
            oldPriceGross: z.number().nonnegative(), newPriceGross: z.number().nonnegative(),
          })).min(1),
        }).safeParse(plan)
        if (isShopToken(connection.apiKey) || !proposal.success ||
            new Set(proposal.data.changes.map(c => c.proposalId)).size !== proposal.data.changes.length) {
          throw new Error('Invalid proposal plan.')
        }
        const receipt = z.strictObject({
          planId: z.literal(id), applied: z.int().min(0).max(proposal.data.changes.length),
          batchId: z.string().regex(/\S/).nullish(),
        })
        if ((applied !== undefined && !receipt.safeParse(applied).success) ||
            (rollback !== undefined && (!applied || !z.strictObject({
              rolledBack: z.int().min(0).max(applied.applied),
            }).safeParse(rollback).success))) throw new Error('Invalid proposal receipt.')
      }
      const status = rollback ? (rollback.rolledBack === applied.applied ? 'undone' : 'undo_incomplete')
        : load(id, 'undoing') ? 'undo_unknown'
        : applied && plan.kind === 'proposals' && (!applied.batchId || applied.applied !== plan.changes.length) ? 'apply_incomplete'
        : applied ? 'applied' : load(id, 'applying') ? 'apply_unknown' : 'preview'
      if (verb === 'diff' || dryRun) return show(id, plan, status)
      if (verb === 'resume' || resume) {
        if (plan.kind === 'prices') {
          const live = await client.products.pricePlanStatus(plan.preview.operationId)
          if (!matches(live, plan.preview) || !['preview', 'applied', 'expired'].includes(live.status)) throw new Error('Price plan mismatch.')
          if (applied && live.status !== 'applied') throw new Error('Price plan status conflicts with local receipt.')
          if (live.status === 'applied' && !applied) {
            try { save(id, 'reconciled', true) } catch (error) {
              if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
            }
          }
          return show(id, plan, live.status === 'preview' && status !== 'preview' ? status : live.status)
        }
        return show(id, plan, status)
      }
      if (!yes) throw new Error('Review with diff first, then confirm with --yes.')
      if (verb === 'undo' && plan.kind === 'prices') {
        if (status !== 'applied') throw new Error('Only applied prices can be reversed. Check resume first.')
        const source = plan.preview
        const live = await client.products.pricePlanStatus(source.operationId)
        if (live.status !== 'applied' || !matches(live, source)) throw new Error('Price plan status conflicts with local receipt.')
        const reversal = await client.products.previewPrices({ undoOf: source.operationId })
        priceOperationId(reversal.operationId)
        const covered = [...reversal.changes, ...(reversal.skipped ?? [])].map(c => c.productId)
        if (reversal.status !== 'preview' || reversal.shopId !== source.shopId || reversal.undoOf !== source.operationId ||
            covered.length !== source.changes.length || !source.changes.every(c => covered.includes(c.productId)) ||
            reversal.operationId === source.operationId || !(Date.parse(reversal.expiresAt) > Date.now()) ||
            !Array.isArray(reversal.changes) || new Set(reversal.changes.map(c => c.productId)).size !== reversal.changes.length ||
            !reversal.changes.every(c => source.changes.some(p => p.productId === c.productId &&
              p.newPriceGross === c.oldPriceGross && p.oldPriceGross === c.newPriceGross))) throw new Error('Invalid reversal preview.')
        if (!reversal.changes.length) return console.log(terminalJson({ status: 'nothing_to_reverse', skipped: reversal.skipped }))
        const next = randomUUID()
        const undo: Plan = { kind: 'prices', preview: reversal }
        save(next, 'json', undo)
        return show(next, undo, 'preview')
      }
      if (verb === 'undo') {
        if (plan.kind !== 'proposals' || !['applied', 'apply_incomplete'].includes(status) ||
            !(applied.applied > 0) || typeof applied.batchId !== 'string' || !applied.batchId.trim()) {
          throw new Error('Only a confirmed proposal batch supports undo.')
        }
        const result = await mutate(id, 'undoing', () => client.proposals.rollback({ batchId: applied.batchId }))
        if (!Number.isSafeInteger(result.rolledBack) || result.rolledBack < 0 || result.rolledBack > applied.applied) {
          throw new Error('Invalid rollback receipt. Inspect proposals before proceeding.')
        }
        try { save(id, 'undone', { rolledBack: result.rolledBack }) } catch {
          process.stderr.write('Rollback receipt could not be saved. Keep for manual recovery: ' +
            terminalJson({ batchId: applied.batchId, rolledBack: result.rolledBack, expected: applied.applied }) + '\n')
          throw new Error('Rollback returned but local storage failed. Do not retry.')
        }
        if (result.rolledBack !== applied.applied) throw new Error('Incomplete rollback. Check resume and inspect proposals.')
        console.log(terminalJson({ rolledBack: result.rolledBack }))
        return
      }
      if (recover) {
        if (plan.kind !== 'prices' || status !== 'apply_unknown' || load(id, 'recovering')) {
          throw new Error('Recovery requires an interrupted price plan. Check resume.')
        }
        const pid = load(id, 'applying')?.pid
        if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('Cannot verify previous process.')
        try {
          process.kill(pid, 0)
          throw new Error('Previous process is still active.')
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
        }
      } else if (status !== 'preview') throw new Error('Already attempted. Check with resume; do not replay.')
      if (plan.kind === 'prices') {
        const live = await client.products.pricePlanStatus(plan.preview.operationId)
        if (live.status !== 'preview' || !(Date.parse(live.expiresAt) > Date.now()) ||
            !matches(live, plan.preview)) throw new Error('Expired or changed price plan.')
        const result = await mutate(id, recover ? 'recovering' : 'applying', () => client.products.applyPricePlan(live.operationId))
        if (result.status !== 'applied' || !matches(result, live)) throw new Error('Apply not confirmed. Check resume.')
        try { save(id, 'applied', true) } catch {
          throw new Error(`Prices applied, local receipt not saved. Do not retry. Check resume ${id}.`)
        }
      } else {
        if (!acceptCurrent) throw new Error('Proposal approvals are by ID, not price-locked. Confirm current server values with --accept-current.')
        const ids = plan.changes.map(c => c.proposalId!)
        if (!ids.length || !ids.every(n => Number.isSafeInteger(n) && n > 0) || !(plan.expiresAt > Date.now())) throw new Error('Invalid or expired proposal plan.')
        const live = snapshot(ids, await client.proposals.list({ status: 'pending' }))
        if (!isDeepStrictEqual(live, plan.changes) || !(plan.expiresAt > Date.now())) throw new Error('Proposals changed or expired. Create a new plan.')
        const result = await mutate(id, 'applying', () => client.proposals.approve({ ids }))
        if (!Number.isSafeInteger(result.applied) || result.applied < 0 || result.applied > ids.length ||
            (result.batchId != null && (typeof result.batchId !== 'string' || !result.batchId.trim()))) {
          throw new Error('Invalid approval receipt. Inspect proposals before proceeding.')
        }
        const receipt = { planId: id, batchId: result.batchId, applied: result.applied }
        try { save(id, 'applied', receipt) } catch {
          process.stderr.write('Approval receipt could not be saved. Keep for manual recovery: ' + terminalJson(receipt) + '\n')
          throw new Error('Approval returned but local storage failed. Do not retry.')
        }
        if (result.applied !== ids.length) throw new Error('Incomplete approval. Check resume for the batch receipt.')
        if (!result.batchId?.trim()) throw new Error('Approval recorded without rollback ID. Undo unavailable; do not retry.')
      }
      show(id, plan, 'applied')
    })
  }
}
