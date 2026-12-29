import type { Command } from 'commander'
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { CONFIG_PATH, type Connection } from '../client/config.js'
import { type HasznoClient, isShopToken, type Proposal, type RecommendedPricePlan } from '../client/index.js'
import { priceOperationId, pricePlanIds } from './products.js'

type Change = RecommendedPricePlan['changes'][number] & { proposalId?: number }
type Plan = { kind: 'prices'; preview: RecommendedPricePlan } | { kind: 'proposals'; changes: Change[]; expiresAt: number }

function snapshot(ids: number[], rows: Proposal[]): Change[] {
  return ids.map(proposalId => {
    const row = rows.find(p => p.id === proposalId && p.status === 'pending')
    if (!row) throw new Error('Missing or no longer pending proposal. Create a new plan.')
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
    writeFileSync(file(id, suffix), JSON.stringify(data), { flag: 'wx', mode: 0o600 })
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
    console.log(JSON.stringify({ id, kind: plan.kind, status, expiresAt, changes }, null, program.opts().json ? 0 : 2))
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
        if (preview.status !== 'preview' || !preview.shopId || !Array.isArray(preview.changes) ||
            preview.changes.some(c => !ids.includes(c.productId))) throw new Error('Invalid price preview.')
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
      apply: 'Apply the exact preview once', undo: 'Roll back a confirmed proposal batch once',
    }[verb]!)
    if (verb === 'apply' || verb === 'undo') cmd.option('--yes', 'Confirm this plan ID')
    cmd.action(async (id: string, { yes }) => {
      const plan: Plan = load(id, 'json')
      if (!plan) throw new Error('Plan not found in this profile and connection.')
      const applied = load(id, 'applied')
      const status = load(id, 'undone') ? 'undone' : load(id, 'undoing') ? 'undo_unknown'
        : applied ? 'applied' : load(id, 'applying') ? 'apply_unknown' : 'preview'
      if (verb === 'diff') return show(id, plan, status)
      if (verb === 'resume') {
        if (plan.kind === 'prices') {
          const live = await client.products.pricePlanStatus(plan.preview.operationId)
          if (live.shopId !== plan.preview.shopId || live.operationId !== plan.preview.operationId) throw new Error('Price plan mismatch.')
          return show(id, plan, live.status === 'preview' && status !== 'preview' ? status : live.status)
        }
        return show(id, plan, status)
      }
      if (!yes) throw new Error('Review with diff first, then confirm with --yes.')
      if (verb === 'undo') {
        if (plan.kind !== 'proposals' || status !== 'applied' || typeof applied.batchId !== 'string' || !applied.batchId.trim()) {
          throw new Error('Only a confirmed proposal batch supports undo.')
        }
        save(id, 'undoing', true)
        const result = await client.proposals.rollback({ batchId: applied.batchId })
        save(id, 'undone', result)
        console.log(JSON.stringify(result))
        return
      }
      if (status !== 'preview') throw new Error('Already attempted. Check with resume; do not replay.')
      if (plan.kind === 'prices') {
        const live = await client.products.pricePlanStatus(plan.preview.operationId)
        if (live.status !== 'preview' || !(Date.parse(live.expiresAt) > Date.now()) ||
            live.shopId !== plan.preview.shopId || live.operationId !== plan.preview.operationId ||
            JSON.stringify(live.changes) !== JSON.stringify(plan.preview.changes)) throw new Error('Expired or changed price plan.')
        save(id, 'applying', true)
        const result = await client.products.applyPricePlan(live.operationId)
        if (result.status !== 'applied' || result.operationId !== live.operationId || result.shopId !== live.shopId) throw new Error('Apply not confirmed. Check resume.')
        save(id, 'applied', true)
      } else {
        const ids = plan.changes.map(c => c.proposalId!)
        if (!ids.length || !ids.every(n => Number.isSafeInteger(n) && n > 0) || !(plan.expiresAt > Date.now())) throw new Error('Invalid or expired proposal plan.')
        const live = snapshot(ids, await client.proposals.list({ status: 'pending' }))
        if (JSON.stringify(live) !== JSON.stringify(plan.changes)) throw new Error('Proposals changed. Create a new plan.')
        save(id, 'applying', true)
        const result = await client.proposals.approve({ ids })
        if (result.applied !== ids.length) throw new Error('Incomplete approval. Inspect proposals before proceeding.')
        save(id, 'applied', { batchId: result.batchId })
      }
      show(id, plan, 'applied')
    })
  }
}
