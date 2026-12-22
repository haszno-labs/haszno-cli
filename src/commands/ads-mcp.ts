/**
 * `haszno ads mcp` — local stdio MCP server for Google Ads (name `haszno-ads`).
 *
 * Same Google auth/config as `haszno ads` (GOOGLE_ADS_TOKEN / gcloud ADC, ~/.config/haszno/google-ads.json) and the
 * Haszno API client for sync-spend / conversions. stdout is reserved for the MCP protocol; logs go to stderr.
 * Tool handlers never exit the process: every failure is an `isError` result `{ error: code, message }`.
 *
 * Write tools take `execute` (default false): without it they return the dry-run plan and send NOTHING. The spend
 * guard applies in both modes and there is deliberately no force flag — a human must use the CLI's --force-budget.
 * Not exposed: campaign create, skills install, setup, context write.
 */
import { Command } from 'commander'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { CliCapturedError, captureCliErrors, redactSecrets } from '../client/cli-error.js'
import { HasznoApiError } from '../client/error.js'
import type { HasznoClient, AdAdjustedItem } from '../client/index.js'
import {
  ADS_SKILLS, AdsCallError, CAMPAIGN_LIST_GAQL, CONVERSION_BATCH_SIZE, SPEND_BATCH_SIZE, adsConfigPath, adsSend,
  buildClickConversions, buildConversionAdjustments, buildDryRunPreview, campaignEnableGuard, chunk, classifyPartialFailure,
  computeContextStats, customerCurrency, dateFilter, defaultSkillsDir, evaluateBudgetGuard, fetchPerf, gaqlRows, getAccessToken,
  guardLabel, keywordPerformanceGaql, lastDaysRange, loadSpendRows, monthlyBudgetFor, parseKeywordList, parseMatch,
  parsePartialFailure, normalizeCustomerId, readBudget, readConfig, renderProductMarketing, reportTotals, requireId, resolveCtx, resolveMaxDaily,
  shapeCampaignList, shapeKeywords, toMicros, validateWindow, DEFAULT_CONTEXT_PATH,
} from './ads.js'
import type { AdsCtx, BudgetGuardResult } from './ads.js'

export const QUERY_ROW_CAP = 1000

export const READ_TOOLS = [
  'ads_status', 'ads_account', 'ads_report', 'ads_campaigns_list', 'ads_campaigns_performance',
  'ads_keywords_performance', 'ads_query', 'ads_context_preview',
] as const
export const WRITE_TOOLS = [
  'ads_campaign_pause', 'ads_campaign_enable', 'ads_budget_update', 'ads_negative_keywords_add',
  'ads_sync_spend', 'ads_conversions_upload', 'ads_conversions_adjust',
] as const

/** A tool-level failure with a stable code (`isError` result `{ error, message, ...extra }`). */
export class ToolError extends Error {
  constructor(readonly code: string, message: string, readonly extra: Record<string, unknown> = {}) { super(message) }
}

const scrubSecrets = (text: string): string => {
  let out = text
  for (const s of [process.env['GOOGLE_ADS_TOKEN'], process.env['GOOGLE_ADS_DEVELOPER_TOKEN']]) {
    if (s && s.length >= 4) out = out.split(s).join('***')
  }
  return out.replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/g, 'Bearer ***')
}

const textResult = (data: unknown, isError = false): CallToolResult => ({
  content: [{ type: 'text', text: redactSecrets(scrubSecrets(JSON.stringify(data))) }],
  ...(isError && { isError: true }),
})

function errorResult(e: unknown): CallToolResult {
  if (e instanceof ToolError) return textResult({ error: e.code, message: e.message, ...e.extra }, true)
  if (e instanceof CliCapturedError) return textResult({ error: e.code, message: e.message, ...(e.hint && { hint: e.hint }), ...(e.docs && { docs: e.docs }) }, true)
  if (e instanceof AdsCallError) return textResult({ error: e.code, message: e.message }, true)
  if (e instanceof HasznoApiError) return textResult({ error: (typeof e.code === 'string' && e.code) || 'haszno_api_error', message: e.message, status: e.status, ...(e.docs && { docs: e.docs }) }, true)
  return textResult({ error: 'command_failed', message: e instanceof Error ? e.message : String(e) }, true)
}

/** Runs a handler with CLI exits/stderr output turned into thrown errors, and maps every outcome to a tool result. */
async function guarded(fn: () => Promise<CallToolResult | unknown>): Promise<CallToolResult> {
  try {
    const out = await captureCliErrors(fn)
    if (out && typeof out === 'object' && 'content' in out && Array.isArray((out as CallToolResult).content)) return out as CallToolResult
    return textResult(out)
  } catch (e) {
    return errorResult(e)
  }
}

const id = (v: string | number): string => String(v).trim()
/** `haszno ads --customer <id> mcp` pins the account for every tool; otherwise env / config as in the CLI. */
let mcpCustomer: string | undefined
const mcpCtx = (): AdsCtx => resolveCtx(mcpCustomer ? { customer: mcpCustomer } : {}, true)

/** Spend guard over MCP: refuse on any violation — there is no force flag. */
function refuseGuard(g: BudgetGuardResult): BudgetGuardResult {
  if (g.violations.length > 0) {
    throw new ToolError('budget_guard', `Költségkeret-védelem: ${g.violations.map((v) => v.message).join('; ')}. MCP-n keresztül nem írható felül — emberi jóváhagyás kell (CLI: --force-budget).`, { guard: g, violations: g.violations })
  }
  return g
}

function dryRun(ctx: AdsCtx, plan: Record<string, unknown>, apiPath: string, body: unknown, guard?: unknown): { dryRun: true; plan: unknown; request: unknown } {
  return { dryRun: true, plan, request: buildDryRunPreview(ctx, apiPath, body, guard) }
}

// ---------------------------------------------------------------------------
// Input schemas
// ---------------------------------------------------------------------------

const days = (def: number) => z.number().int().min(1).max(3650).default(def).describe('Number of days (1–3650)')
const idField = (label: string) => z.union([z.string(), z.number()]).describe(label)
const execute = z.boolean().default(false).describe('false (default): return the dry-run plan and send nothing. true: perform the write.')
const dateStr = (label: string) => z.string().describe(label)

const READ = { readOnlyHint: true } as const
const WRITE = { readOnlyHint: false, destructiveHint: true } as const

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------

export function createAdsMcpServer(client: HasznoClient, version: string): McpServer {
  const server = new McpServer({ name: 'haszno-ads', version })

  // ---- READ ----

  server.registerTool('ads_status', { description: 'Google Ads config, whether a Google token is available (yes/no) and which Claude skills are installed. Never returns tokens.', inputSchema: {}, annotations: READ }, () => guarded(async () => {
    const cfg = readConfig()
    const token = await getAccessToken()
    const dir = path.resolve(defaultSkillsDir())
    return {
      configPath: adsConfigPath(),
      customerId: normalizeCustomerId(mcpCustomer) ?? process.env['GOOGLE_ADS_CUSTOMER_ID'] ?? cfg.customerId ?? null,
      loginCustomerId: process.env['GOOGLE_ADS_LOGIN_CUSTOMER_ID'] ?? cfg.loginCustomerId ?? null,
      projectId: process.env['GOOGLE_CLOUD_PROJECT'] || cfg.projectId || null,
      tokenAvailable: Boolean(token),
      skillsDir: dir,
      installedSkills: ADS_SKILLS.filter((s) => fs.existsSync(path.join(dir, s.name))).map((s) => s.name),
    }
  }))

  server.registerTool('ads_account', { description: 'Google Ads account details (id, name, currency, time zone, manager/test flags).', inputSchema: {}, annotations: READ }, () => guarded(async () => {
    const ctx = mcpCtx()
    const rows = await gaqlRows(ctx, 'SELECT customer.id, customer.descriptive_name, customer.currency_code, customer.time_zone, customer.manager, customer.test_account FROM customer', true)
    return rows[0]?.customer ?? {}
  }))

  server.registerTool('ads_report', { description: 'Per-campaign cost, clicks, conversions, ROAS, CPA with wasteful campaigns flagged (cost > 0, no conversions), plus whether conversion tracking is present (yes/no).', inputSchema: { days: days(30) }, annotations: READ }, ({ days: d }) => guarded(async () => {
    const ctx = mcpCtx()
    const rows = await fetchPerf(ctx, String(d), true)
    const cur = await customerCurrency(ctx, true)
    const actions = await gaqlRows(ctx, "SELECT conversion_action.id FROM conversion_action WHERE conversion_action.status = 'ENABLED'", true)
    return {
      currency: cur, days: d, totals: reportTotals(rows), campaigns: rows,
      conversionTracking: { present: actions.length > 0, enabledActions: actions.length },
    }
  }))

  server.registerTool('ads_campaigns_list', { description: 'List campaigns with budget id and daily budget.', inputSchema: {}, annotations: READ }, () => guarded(async () => {
    const ctx = mcpCtx()
    return shapeCampaignList(await gaqlRows(ctx, CAMPAIGN_LIST_GAQL, true))
  }))

  server.registerTool('ads_campaigns_performance', { description: 'Campaign performance (impressions, clicks, cost, conversions, ROAS, CPA) for the last N days.', inputSchema: { days: days(30) }, annotations: READ }, ({ days: d }) => guarded(async () => {
    const ctx = mcpCtx()
    const rows = await fetchPerf(ctx, String(d), true)
    return { currency: await customerCurrency(ctx, true), campaigns: rows }
  }))

  server.registerTool('ads_keywords_performance', { description: 'Keyword performance for the last N days (by clicks).', inputSchema: { days: days(30), limit: z.number().int().min(1).max(10000).default(50).describe('Max rows') }, annotations: READ }, ({ days: d, limit }) => guarded(async () => {
    const ctx = mcpCtx()
    const rows = await gaqlRows(ctx, keywordPerformanceGaql(dateFilter(String(d), true), limit), true)
    return { currency: await customerCurrency(ctx, true), keywords: shapeKeywords(rows) }
  }))

  server.registerTool('ads_query', { description: `Run a read-only GAQL query. Only SELECT statements are accepted; at most ${QUERY_ROW_CAP} rows are returned.`, inputSchema: { gaql: z.string().describe('GAQL SELECT query') }, annotations: READ }, ({ gaql }) => guarded(async () => {
    if (!/^\s*select\b/i.test(gaql)) throw new ToolError('invalid_input', 'Csak SELECT GAQL lekérdezés engedélyezett.')
    const ctx = mcpCtx()
    // Cap at the source: without its own LIMIT, an agent's SELECT would page through the whole result set.
    const trimmed = gaql.trim().replace(/;\s*$/, '')
    // GAQL order: … [LIMIT n] [PARAMETERS …]. Clamp an existing LIMIT, else insert one before PARAMETERS / at the end.
    const params = trimmed.match(/\s+parameters\b[\s\S]*$/i)?.[0] ?? ''
    const head = params ? trimmed.slice(0, -params.length) : trimmed
    const limited = /\blimit\s+\d+\s*$/i.test(head)
      ? head.replace(/\blimit\s+(\d+)\s*$/i, (m, n: string) => (Number(n) > QUERY_ROW_CAP + 1 ? `LIMIT ${QUERY_ROW_CAP + 1}` : m))
      : `${head} LIMIT ${QUERY_ROW_CAP + 1}`
    const q = limited + params
    const rows = await gaqlRows(ctx, q, true)
    return { rows: rows.slice(0, QUERY_ROW_CAP), returned: Math.min(rows.length, QUERY_ROW_CAP), truncated: rows.length > QUERY_ROW_CAP }
  }))

  server.registerTool('ads_context_preview', { description: 'Preview of the product-marketing.md context (margin, breakeven/target ROAS) built from the shop products. Dry-run: nothing is written to disk.', inputSchema: {}, annotations: READ }, () => guarded(async () => {
    const customer = normalizeCustomerId(mcpCustomer) ?? normalizeCustomerId(process.env['GOOGLE_ADS_CUSTOMER_ID']) ?? readConfig().customerId
    const products = await client.products.list()
    const stats = computeContextStats(products, 'gross')
    const content = renderProductMarketing(stats, { vatBasis: 'gross', monthlyBudget: customer ? monthlyBudgetFor(customer) : undefined, date: new Date().toISOString().slice(0, 10) })
    return { _dry_run: true, path: path.resolve(DEFAULT_CONTEXT_PATH), stats, content }
  }))

  // ---- WRITE ----

  for (const [name, status, verb] of [['ads_campaign_pause', 'PAUSED', 'pause'], ['ads_campaign_enable', 'ENABLED', 'enable']] as const) {
    server.registerTool(name, { description: `${verb === 'pause' ? 'Pause' : 'Enable'} a campaign. execute=false returns the dry-run plan.${status === 'ENABLED' ? ' Spend guard applies (3× rule, daily cap, shared budget); no override over MCP.' : ''}`, inputSchema: { campaignId: idField('Campaign id'), execute }, annotations: WRITE }, ({ campaignId, execute: run }) => guarded(async () => {
      const cid = requireId(id(campaignId), 'a kampányazonosító', true)
      const ctx = mcpCtx()
      const guard = status === 'ENABLED' ? refuseGuard(await campaignEnableGuard(ctx, cid, true)) : undefined
      const apiPath = `/customers/${ctx.customerId}/campaigns:mutate`
      const body = { operations: [{ update: { resourceName: `customers/${ctx.customerId}/campaigns/${cid}`, status }, updateMask: 'status' }] }
      if (!run) return dryRun(ctx, { action: verb, campaignId: cid, status, ...(guard && { budget: guardLabel(guard) }) }, apiPath, body, guard)
      const out = await adsSend(ctx, 'POST', apiPath, body, true, true)
      return guard ? { ...(out as object), guard } : out
    }))
  }

  server.registerTool('ads_budget_update', { description: 'Update a campaign budget\'s daily amount (account currency). Spend guard applies (3× rule, daily cap, shared budget); no override over MCP. execute=false returns the dry-run plan with old → new.', inputSchema: { budgetId: idField('Budget id (see ads_campaigns_list)'), amount: z.union([z.string(), z.number()]).describe('New daily budget, e.g. 5000 or 12.5'), execute }, annotations: WRITE }, ({ budgetId, amount, execute: run }) => guarded(async () => {
    const bid = requireId(id(budgetId), 'a költségkeret-azonosító', true)
    const micros = toMicros(String(amount))
    if (micros === null || BigInt(micros) <= 0n) throw new ToolError('invalid_input', 'Az amount pozitív, tizedesponttal írt szám legyen (max 6 tizedes).')
    const ctx = mcpCtx()
    const current = await readBudget(ctx, bid, true)
    const guard = refuseGuard(evaluateBudgetGuard({
      oldMicros: current.amountMicros, newMicros: micros, shared: current.shared, sharedCampaigns: current.campaigns,
      maxDaily: resolveMaxDaily(true, monthlyBudgetFor(ctx.customerId)),
    }))
    const apiPath = `/customers/${ctx.customerId}/campaignBudgets:mutate`
    const body = { operations: [{ update: { resourceName: `customers/${ctx.customerId}/campaignBudgets/${bid}`, amountMicros: micros }, updateMask: 'amount_micros' }] }
    if (!run) return dryRun(ctx, { action: 'budget_update', budgetId: bid, old: guard.old, new: guard.new, multiplier: guard.multiplier, summary: guardLabel(guard) }, apiPath, body, guard)
    const out = await adsSend(ctx, 'POST', apiPath, body, true, true)
    return { ...(out as object), guard }
  }))

  server.registerTool('ads_negative_keywords_add', { description: 'Add negative keywords to a campaign (idempotent: keywords already excluded are skipped). execute=false returns the dry-run plan.', inputSchema: { campaignId: idField('Campaign id'), keywords: z.array(z.string()).min(1).describe('Negative keywords'), match: z.enum(['phrase', 'exact', 'broad']).default('phrase'), execute }, annotations: WRITE }, ({ campaignId, keywords, match: m, execute: run }) => guarded(async () => {
    const cid = requireId(id(campaignId), 'a kampányazonosító', true)
    // Each array element is one keyword: a comma inside it is rejected, never split into several negatives.
    if (keywords.some((k) => k.includes(','))) throw new ToolError('invalid_input', 'Egy kulcsszó nem tartalmazhat vesszőt — add meg külön elemként.')
    const list = parseKeywordList(keywords.join(','), true)
    if (list.length === 0) throw new ToolError('invalid_input', 'Legalább egy kizáró kulcsszó szükséges.')
    const match = parseMatch(m, true)
    const ctx = mcpCtx()
    const present = await gaqlRows(ctx, `SELECT campaign_criterion.keyword.text, campaign_criterion.keyword.match_type FROM campaign_criterion WHERE campaign.id = ${cid} AND campaign_criterion.negative = TRUE AND campaign_criterion.type = KEYWORD`, true)
    const have = new Set(present.map((r) => `${String(r.campaignCriterion?.keyword?.text ?? '').toLowerCase()}|${String(r.campaignCriterion?.keyword?.matchType ?? '')}`))
    const toAdd = list.filter((k) => !have.has(`${k.toLowerCase()}|${match}`))
    const preExisting = list.length - toAdd.length
    if (toAdd.length === 0) return { added: 0, existing: preExisting, failed: 0, errors: [] }
    const apiPath = `/customers/${ctx.customerId}/campaignCriteria:mutate`
    const body = { operations: toAdd.map((text) => ({ create: { campaign: `customers/${ctx.customerId}/campaigns/${cid}`, negative: true, keyword: { text, matchType: match } } })), partialFailure: true }
    if (!run) return dryRun(ctx, { action: 'negative_keywords_add', campaignId: cid, match, toAdd, alreadyPresent: preExisting }, apiPath, body)
    const out = await adsSend(ctx, 'POST', apiPath, body, true, true)
    const p = classifyPartialFailure(out, 'operations', toAdd.length)
    const result = { added: p.added, existing: preExisting + p.existing, failed: p.failed, errors: p.messages, response: out }
    if (p.failed > 0) throw new ToolError('partial_failure', `${p.failed} kizáró kulcsszó nem került be.`, result)
    return result
  }))

  server.registerTool('ads_sync_spend', { description: 'Sync per-product Google Shopping spend into Haszno (HUF accounts only). execute=false returns the dry-run plan and sends nothing.', inputSchema: { days: days(7), execute }, annotations: WRITE }, ({ days: d, execute: run }) => guarded(async () => {
    const { from, to } = lastDaysRange(String(d), true)
    const ctx = mcpCtx()
    const rows = await loadSpendRows(ctx, client, from, to, true)
    if (rows.length === 0) return { periodFrom: from, periodTo: to, rows: 0, inserted: 0, updated: 0, unknownSkus: [] }
    const batches = chunk(rows, SPEND_BATCH_SIZE)
    if (!run) {
      return {
        dryRun: true,
        plan: { action: 'sync_spend', periodFrom: from, periodTo: to, rows: rows.length, batches: batches.length },
        request: { method: 'POST', url: '/api/ads/spend', batches: batches.length, rowsPreview: rows.slice(0, 20) },
      }
    }
    let inserted = 0
    let updated = 0
    const unknown = new Set<string>()
    for (const b of batches) {
      const res = await client.ads.pushSpend(b)
      inserted += res.inserted ?? 0
      updated += res.updated ?? 0
      for (const u of res.unknownSkus ?? []) unknown.add(u)
    }
    return { periodFrom: from, periodTo: to, rows: rows.length, inserted, updated, unknownSkus: [...unknown] }
  }))

  const conversionInput = {
    action: idField('Conversion action id (see `haszno ads conversions setup`)'),
    since: dateStr('From date, YYYY-MM-DD (max 90 day window)'),
    until: dateStr('To date, YYYY-MM-DD').optional(),
    execute,
    validateOnly: z.boolean().default(false).describe('Google validateOnly: validate without changing anything (still needs execute=true to call Google)'),
  }

  server.registerTool('ads_conversions_upload', { description: 'Upload Haszno order profit as offline conversions to Google Ads (click ids, batches of 2000). execute=false returns the dry-run plan and sends nothing.', inputSchema: conversionInput, annotations: WRITE }, ({ action, since, until, execute: run, validateOnly }) => guarded(async () => {
    const actionId = requireId(id(action), 'a konverziós művelet azonosítója', true)
    validateWindow({ since, until }, true)
    const ctx = mcpCtx()
    const res = await client.ads.listConversions({ since, until })
    const { conversions, skipped: localSkipped } = buildClickConversions(ctx.customerId, actionId, res.conversions ?? [])
    const skipped: Record<string, number> = Object.assign({ noProfit: 0, cancelled: 0 }, res.skipped ?? {}, localSkipped)
    if (conversions.length === 0) return { uploaded: 0, failed: 0, skipped, validateOnly }
    const apiPath = `/customers/${ctx.customerId}:uploadClickConversions`
    const batches = chunk(conversions, CONVERSION_BATCH_SIZE)
    if (!run) {
      const sample = { conversions: batches[0]!.slice(0, 3), partialFailure: true, ...(validateOnly && { validateOnly: true }) }
      return dryRun(ctx, { action: 'conversions_upload', conversionAction: actionId, since, until: until ?? null, conversions: conversions.length, batches: batches.length, skipped, validateOnly }, apiPath, sample)
    }
    let uploaded = 0, failed = 0, alreadyUploaded = 0, recorded = 0
    let aborted: string | null = null
    const messages: string[] = []
    const ledgerErrors: string[] = []
    let first = true
    for (const batch of batches) {
      let out: unknown
      try {
        out = await adsSend(ctx, 'POST', apiPath, { conversions: batch, partialFailure: true, ...(validateOnly && { validateOnly: true }) }, true, true)
      } catch (e) {
        if (!(e instanceof AdsCallError) || first) throw e
        aborted = e.message
        break
      }
      first = false
      const p = parsePartialFailure(out, batch.length)
      uploaded += p.uploaded; failed += p.failed; alreadyUploaded += p.alreadyUploaded
      messages.push(...p.messages)
      if (!validateOnly) {
        const cl = classifyPartialFailure(out, 'conversions', batch.length)
        if (cl.okIndex === null) ledgerErrors.push('a Google nem jelölte meg a hibás elemeket — a köteg nem került a Haszno nyilvántartásába')
        else if (cl.okIndex.length > 0) {
          const items = cl.okIndex.map((i) => ({ orderId: Number(batch[i]!['orderId']), valueHuf: Number(batch[i]!['conversionValue']) }))
          try { recorded += (await client.ads.recordUploaded(items)).recorded ?? items.length } catch (err: unknown) {
            ledgerErrors.push(`Haszno nyilvántartás: ${err instanceof Error ? err.message : String(err)}`)
          }
        }
      }
    }
    const result = { validateOnly, uploaded, alreadyUploaded, failed, skipped, recorded, errors: [...new Set(messages)].slice(0, 20), ...(ledgerErrors.length && { ledgerErrors }), ...(aborted !== null && { aborted: true, abortReason: aborted }) }
    if (failed > 0 || aborted !== null || ledgerErrors.length > 0) throw new ToolError('partial_failure', 'A feltöltés nem teljes — lásd a részleteket.', result)
    return result
  }))

  server.registerTool('ads_conversions_adjust', { description: 'Retract / restate already-uploaded conversions (cancelled, returned, changed profit). execute=false returns the dry-run plan and sends nothing.', inputSchema: conversionInput, annotations: WRITE }, ({ action, since, until, execute: run, validateOnly }) => guarded(async () => {
    const actionId = requireId(id(action), 'a konverziós művelet azonosítója', true)
    validateWindow({ since, until }, true)
    const ctx = mcpCtx()
    const res = await client.ads.listAdjustments({ since, until })
    const { adjustments, kept, skipped } = buildConversionAdjustments(ctx.customerId, actionId, res.adjustments ?? [])
    const retractions = kept.filter((a) => a.type === 'RETRACTION').length
    const restatements = kept.length - retractions
    const skippedTotal = Object.values(skipped as Record<string, number>).reduce((a, n) => a + n, 0)
    if (adjustments.length === 0) {
      const empty = { adjusted: 0, alreadyAdjusted: 0, failed: 0, retractions: 0, restatements: 0, skipped, validateOnly }
      if (skippedTotal > 0) throw new ToolError('partial_failure', `Nincs küldhető módosítás, de ${skippedTotal} kimaradt — ezek nem jutottak el a Google-höz.`, empty)
      return empty
    }
    const apiPath = `/customers/${ctx.customerId}:uploadConversionAdjustments`
    const batches = chunk(adjustments, CONVERSION_BATCH_SIZE)
    if (!run) {
      const sample = { conversionAdjustments: batches[0]!.slice(0, 3), partialFailure: true, ...(validateOnly && { validateOnly: true }) }
      return dryRun(ctx, { action: 'conversions_adjust', conversionAction: actionId, since, until: until ?? null, adjustments: adjustments.length, retractions, restatements, batches: batches.length, skipped, validateOnly }, apiPath, sample)
    }
    let adjusted = 0, alreadyAdjusted = 0, failed = 0, recorded = 0
    let aborted: string | null = null
    const messages: string[] = []
    const ledgerErrors: string[] = []
    let first = true
    let offset = 0
    for (const batch of batches) {
      const batchItems = kept.slice(offset, offset + batch.length)
      offset += batch.length
      let out: unknown
      try {
        out = await adsSend(ctx, 'POST', apiPath, { conversionAdjustments: batch, partialFailure: true, ...(validateOnly && { validateOnly: true }) }, true, true)
      } catch (e) {
        if (!(e instanceof AdsCallError) || first) throw e
        aborted = e.message
        break
      }
      first = false
      const cl = classifyPartialFailure(out, 'conversionAdjustments', batch.length)
      adjusted += cl.added; alreadyAdjusted += cl.existing; failed += cl.failed
      messages.push(...cl.messages)
      if (!validateOnly) {
        if (cl.okIndex === null) ledgerErrors.push('a Google nem jelölte meg a hibás elemeket — a köteg nem került a Haszno nyilvántartásába')
        else if (cl.okIndex.length > 0) {
          const items: AdAdjustedItem[] = cl.okIndex.map((i) => {
            const a = batchItems[i]!
            return a.type === 'RESTATEMENT' ? { orderId: a.orderId, type: a.type, valueHuf: a.valueHuf } : { orderId: a.orderId, type: a.type }
          })
          try { recorded += (await client.ads.recordAdjusted(items)).recorded ?? items.length } catch (err: unknown) {
            ledgerErrors.push(`Haszno nyilvántartás: ${err instanceof Error ? err.message : String(err)}`)
          }
        }
      }
    }
    const result = { validateOnly, adjusted, alreadyAdjusted, failed, retractions, restatements, skipped, recorded, errors: [...new Set(messages)].slice(0, 20), ...(ledgerErrors.length && { ledgerErrors }), ...(aborted !== null && { aborted: true, abortReason: aborted }) }
    if (failed > 0 || aborted !== null || ledgerErrors.length > 0 || skippedTotal > 0) throw new ToolError('partial_failure', 'A módosítás nem teljes — lásd a részleteket.', result)
    return result
  }))

  return server
}

/** Starts the stdio server. stdout belongs to the protocol: console.log is rerouted to stderr. */
export async function runAdsMcp(client: HasznoClient, version: string): Promise<void> {
  console.log = (...a: unknown[]) => console.error(...a)
  const server = createAdsMcpServer(client, version)
  await server.connect(new StdioServerTransport())
  console.error(`haszno-ads MCP ${version} ready (stdio)`)
}

export function buildMcp(client: HasznoClient, version: string): Command {
  return new Command('mcp')
    .description('Helyi Google Ads MCP szerver (stdio) Claude-hoz — olvasó és (execute=true esetén) író eszközök')
    .addHelpText('after', '\nPélda:\n  claude mcp add haszno-ads -- haszno ads mcp\n\nAz írási eszközök alapból csak tervet adnak (dry-run); a költségkeret-védelem felülírása csak a CLI-ben lehetséges (--force-budget).\n')
    .action(async (_o: unknown, cmd: Command) => {
      mcpCustomer = (cmd.optsWithGlobals() as { customer?: string }).customer
      await runAdsMcp(client, version)
    })
}
