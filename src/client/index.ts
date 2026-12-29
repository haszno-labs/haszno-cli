/**
 * Haszno typed HTTP client (vendored).
 *
 * Dual-mode: behaviour depends on the credential in use.
 *
 * SHOP TOKEN MODE — credential starts with "haszno_"
 *   Accepted from HASZNO_API_TOKEN (preferred), HASZNO_API_KEY, ARFUTAR_API_KEY,
 *   opts.apiKey, or the config file written by `haszno login`.
 *   Sent as "Authorization: Bearer <token>".
 *   Routes products / orders / proposals to the shop-scoped /api/agent/* endpoints.
 *   Reads of rules, catalogue, import list, connections and settings go through the hosted MCP tools.
 *   Operations outside that scope (approve/reject/rollback, rule changes, feeds, …) throw
 *   ShopTokenNotSupportedError immediately — no HTTP call is made.
 *
 * LEGACY MODE — anything else (non-prefixed key → x-api-key; Basic → Authorization: Basic)
 *   Behaviour is byte-for-byte identical to the previous version of this file.
 *   Same endpoints, same headers, same response shapes.
 *
 * Usage:
 *   import { createClient } from './client/index.js'
 *   const client = createClient()   // reads HASZNO_API_URL + HASZNO_API_KEY from env
 *   const products = await client.products.list()
 */
import { type HttpOptions, get, post, put, patch, del, isShopToken } from './http.js'
import { resolveConnection } from './config.js'
import { postRepoWrite } from './repo-write.js'
import { mcpJson } from './mcp-json.js'
import type {
  Settings,
  Product,
  Supplier,
  Order,
  Stats,
  Impact,
  Rule,
  RuleTemplate,
  RuleRun,
  Proposal,
  ProposalStatus,
  NetworkSupplier,
  NetworkProduct,
  SupplierView,
  Recommendations,
  AiShortlistResult,
  FeedImportResult,
  MarketImportResult,
  ApplyPricesResult,
  RecommendedPricePlan,
  ApproveResult,
  RollbackResult,
  ConnectResult,
  SyncResult,
  RunResult,
  RuleCondition,
  RuleAction,
  CatalogueSearchResult,
  ImportListItem,
  ImportListAddResult,
  ImportListPushResult,
  ConnectStorePushResult,
  StoreConnection,
  PeerInvite,
  PeerLink,
  BlogPost,
  BlogListResult,
  BlogPeriod,
  DailyReport,
  DailyReportSummary,
  ResearchBrief,
  FindingsInput,
  AgentAction,
  ActionInput,
  ActionStatus,
  ModulePriceList,
  ShopModuleList,
  ModuleActivateResult,
  AgentModulesView,
  AgentModuleSwitchResult,
  BookingTheme,
  BookingService,
  BookingResource,
  BookingHoursRow,
  BookingServiceInput,
  BookingResourceInput,
  BookingExceptionInput,
  BookingException,
  BookingSetup,
  BookingApplyResult,
  BookingPublishResult,
  BookingAppointment,
  ReposOverview,
  RepoTree,
  RepoFile,
  RepoSearchResult,
  RepoRuns,
  RepoChange,
  RepoChangeDetail,
  ProposeRepoChangeInput,
  AddRepoCommitInput,
  AdSpendRow,
  AdSpendResult,
  AdConversionsResult,
  AdUploadedItem,
  AdAdjustedItem,
  AdAdjustmentsResult,
  AdLedgerResult,
} from './types.js'

export type { HttpOptions }
export * from './types.js'
export { HasznoApiError } from './error.js'
export { isShopToken, SHOP_TOKEN_PREFIX } from './http.js'

// ── Shop-token-specific types ──────────────────────────────────────────────────

/**
 * Body for POST /api/agent/proposals.
 * The nonce must be generated once per user action (crypto.randomUUID()) and
 * reused across transport retries of the same action.
 */
export interface AgentProposalBody {
  productId: number
  proposedPriceGross: number
  reason: string
  /** Opaque dedup key (1–128 chars). Repeating the same nonce returns 409. */
  nonce: string
}

/** Response from POST /api/agent/proposals (201 Created). */
export interface AgentProposalResult {
  id: number
  status: 'pending'
  createdAt: string
}

// ── Error for disabled operations ─────────────────────────────────────────────

/**
 * Thrown when a shop API token calls an operation that requires a full session.
 * Zero HTTP calls are made when this error is thrown.
 */
export class ShopTokenNotSupportedError extends Error {
  readonly isShopTokenNotSupported = true
  readonly code = 'session_required'
  readonly operation: string

  constructor(operation: string) {
    super(
      `"${operation}" nem érhető el bolt API-tokennel: ehhez a bolt tulajdonosának be kell jelentkeznie ` +
        'a Haszno webalkalmazásba (https://haszno.com). Más kulcs vagy új bejelentkezés a CLI-ben nem segít. ' +
        'Hogy a kulcsod mire jó: haszno doctor',
    )
    this.name = 'ShopTokenNotSupportedError'
    this.operation = operation
  }
}

/**
 * Thrown when a legacy API key calls a manager (Napi jelentés / agent-actions) operation.
 * These endpoints require a shop token (haszno_… prefix) sent as Bearer.
 * Without a shop token the server either returns synthetic demo data (GET /api/agent/actions)
 * or 401 for all other manager routes — both are wrong for a production agent.
 * Zero HTTP calls are made when this error is thrown.
 */
export class LegacyKeyNotSupportedError extends Error {
  readonly isLegacyKeyNotSupported = true
  readonly code: string
  readonly operation: string

  /** `signedOut`: there is no key at all, so a sign-in is what is missing. */
  constructor(operation: string, signedOut = false) {
    super(signedOut ? 'Ehhez be kell jelentkezni.' :
      `"${operation}" csak bolt API-tokennel (haszno_…) érhető el — ` +
        'a Napi jelentés és agent-parancsok nem működnek sima API-kulccsal. ' +
        'Hozzon létre bolt API-tokent itt: /app/api-kulcsok (Haszno webalkalmazás). ' +
        'Shop token required: create one at /app/api-kulcsok in the Haszno web app.',
    )
    this.name = 'LegacyKeyNotSupportedError'
    this.code = signedOut ? 'unauthenticated' : 'shop_token_required'
    this.operation = operation
  }
}

// ── Client interface ───────────────────────────────────────────────────────────

export interface HasznoClient {
  health: {
    check(): Promise<{ ok: boolean }>
  }

  settings: {
    get(): Promise<Settings>
    update(body: { undercutPct: number; minMarginPct: number; vatPct: number }): Promise<Settings>
  }

  products: {
    list(params?: { all?: boolean }): Promise<Product[]>
    update(id: number, body: { marketMinGross?: number | null; marketShop?: string | null; priceGross?: number }): Promise<Product>
    setListing(id: number, body: { listed: boolean }): Promise<Product>
    generateAiDescription(id: number): Promise<{ text: string }>
    applyPrices(body?: { ids?: number[] }): Promise<ApplyPricesResult>
    previewPrices(body?: { ids?: number[]; supplier?: number[] } | { undoOf: string }): Promise<RecommendedPricePlan>
    applyPricePlan(operationId: string): Promise<RecommendedPricePlan>
    pricePlanStatus(operationId: string): Promise<RecommendedPricePlan>
  }

  stats: {
    get(): Promise<Stats>
    getImpact(params?: { days?: number }): Promise<Impact>
  }

  suppliers: {
    list(): Promise<Supplier[]>
  }

  feeds: {
    importFeed(body: { supplierId: number; format: 'csv' | 'xml'; content: string }): Promise<FeedImportResult>
    importMarketPrices(body: { content: string }): Promise<MarketImportResult>
  }

  orders: {
    list(): Promise<Order[]>
    receiveOrder(body: { externalId: string; customerName: string; address: string; items: Array<{ sku: string; qty: number }> }): Promise<{ id: number }>
    ship(id: number): Promise<Order>
    createDemo(): Promise<{ id: number }>
  }

  recommendations: {
    get(): Promise<Recommendations>
    getAiShortlist(): Promise<AiShortlistResult>
    fillTrendKeywords(): Promise<{ updated: number }>
  }

  rules: {
    listTemplates(): Promise<RuleTemplate[]>
    list(): Promise<Rule[]>
    create(body: { name: string; enabled?: boolean; trigger: string; conditions?: RuleCondition[]; actions: RuleAction[]; template?: string | null }): Promise<Rule>
    update(id: number, body: { name?: string; enabled?: boolean; trigger?: string; conditions?: RuleCondition[]; actions?: RuleAction[] }): Promise<Rule>
    delete(id: number): Promise<{ deleted: boolean }>
    run(id: number): Promise<RunResult>
    runAll(): Promise<RunResult>
    trigger(body: { trigger: string; productIds?: number[] }): Promise<RunResult>
    listRuns(params?: { limit?: number }): Promise<RuleRun[]>
    /** Undo "unlist" actions: re-lists products and marks log entries as reversed. */
    undoUnlists(body: { ids?: number[]; ruleId?: number; at?: string }): Promise<{ relisted: number }>
  }

  proposals: {
    list(params?: { status?: ProposalStatus }): Promise<Proposal[]>
    approve(body?: { ids?: number[] }): Promise<ApproveResult>
    reject(body: { ids: number[] }): Promise<{ rejected: number }>
    rollback(body: { batchId: string }): Promise<RollbackResult>
    /**
     * Submit a price-change proposal via the agent endpoint (shop token only).
     * The nonce must be generated once per action and reused on retries.
     */
    propose(body: AgentProposalBody): Promise<AgentProposalResult>
  }

  automation: {
    get(): Promise<{ paused: boolean }>
    set(body: { paused: boolean }): Promise<{ paused: boolean }>
  }

  network: {
    listSuppliers(): Promise<NetworkSupplier[]>
    getSupplierProducts(id: number): Promise<NetworkProduct[]>
    connect(id: number): Promise<ConnectResult>
    disconnect(id: number): Promise<{ status: string }>
    sync(id: number): Promise<SyncResult>
    getSupplierView(supplierId: number): Promise<SupplierView>
  }

  catalogue: {
    search(params: {
      q?: string
      cats?: string
      partner?: number
      minMarginPct?: number
      maxPrice?: number
      minPrice?: number
      inStock?: boolean
      hasImage?: boolean
      country?: string
      sort?: 'margin_desc' | 'price_asc' | 'price_desc' | 'name_asc'
      page?: number
      pageSize?: number
    }): Promise<CatalogueSearchResult>
  }

  importList: {
    list(params?: { status?: string; partner?: number; q?: string }): Promise<ImportListItem[]>
    add(body: { networkProductIds: number[] }): Promise<ImportListAddResult>
    /** With targetConnectionId → calls POST /api/connect/stores/:id/push → ConnectStorePushResult */
    push(body: { ids: number[]; targetConnectionId: number }): Promise<ConnectStorePushResult>
    /** Without targetConnectionId → calls POST /api/import-list/push → ImportListPushResult */
    push(body: { ids: number[] }): Promise<ImportListPushResult>
  }

  connections: {
    list(): Promise<StoreConnection[]>
    get(id: number): Promise<StoreConnection>
  }

  peers: {
    createInvite(body: { supplierId: number; expiresAt: string }): Promise<PeerInvite>
    listInvites(): Promise<PeerInvite[]>
    revokeInvite(code: string): Promise<{ revoked: boolean }>
    acceptInvite(code: string, body: { acceptorId: string }): Promise<PeerLink>
    listLinks(): Promise<PeerLink[]>
    removeLink(id: number): Promise<{ removed: boolean }>
    setVisibility(id: number, body: { visibility: 'private' | 'public' }): Promise<{ id: number; visibility: string }>
  }

  blog: {
    list(params?: { period?: BlogPeriod; page?: number; perPage?: number }): Promise<BlogListResult>
    get(slug: string): Promise<BlogPost>
  }

  manager: {
    listReports(): Promise<DailyReportSummary[]>
    getLatestReport(): Promise<DailyReport | null>
    getReport(day: string): Promise<DailyReport>
    getResearchBrief(): Promise<ResearchBrief>
    postFindings(day: string, body: FindingsInput): Promise<DailyReport>
    listActions(params?: { status?: ActionStatus; limit?: number }): Promise<AgentAction[]>
    proposeAction(body: ActionInput & { reason: string; reportItemId?: number }): Promise<AgentAction>
  }

  modules: {
    listPrices(): Promise<ModulePriceList>
    listMy(): Promise<ShopModuleList>
    activate(moduleId: string): Promise<ModuleActivateResult>
    cancel(moduleId: string): Promise<{ moduleId: string; status: string }>
    resume(moduleId: string): Promise<{ moduleId: string; status: string }>
    /** Every module with its menu state and how an agent edits it (GET /api/agent/modules). */
    manifest(): Promise<AgentModulesView>
    /** Switch a module on: its menu appears in the app (free/trial at once; paid: checkout link). */
    enable(moduleId: string): Promise<AgentModuleSwitchResult>
    /** Switch a module off: its menu leaves the app (a paid period runs to its end). */
    disable(moduleId: string): Promise<AgentModuleSwitchResult>
  }

  /** Ads ↔ Haszno: ad spend upload and profit-valued offline conversions. */
  ads: {
    listConversions(params: { since: string; until?: string }): Promise<AdConversionsResult>
    pushSpend(rows: AdSpendRow[]): Promise<AdSpendResult>
    recordUploaded(items: AdUploadedItem[]): Promise<AdLedgerResult>
    listAdjustments(params: { since: string; until?: string }): Promise<AdAdjustmentsResult>
    recordAdjusted(items: AdAdjustedItem[]): Promise<AdLedgerResult>
  }

  /**
   * Booking module — only available with a shop token (haszno_… prefix).
   * Legacy API keys throw LegacyKeyNotSupportedError without any HTTP call.
   */
  booking: {
    getSetup(): Promise<BookingSetup>
    applySetup(body: Record<string, unknown>, dryRun?: boolean): Promise<BookingApplyResult>
    setTheme(partial: BookingTheme): Promise<BookingTheme>
    listServices(): Promise<BookingService[]>
    createService(body: BookingServiceInput): Promise<BookingService>
    updateService(id: number, body: Partial<BookingServiceInput>): Promise<BookingService>
    deleteService(id: number): Promise<{ ok: boolean }>
    listResources(): Promise<BookingResource[]>
    createResource(body: BookingResourceInput): Promise<BookingResource>
    updateResource(id: number, body: Partial<BookingResourceInput>): Promise<BookingResource>
    deleteResource(id: number): Promise<{ ok: boolean }>
    setHours(rows: BookingHoursRow[]): Promise<BookingHoursRow[]>
    addClosure(body: BookingExceptionInput): Promise<BookingException>
    removeClosure(id: number): Promise<{ ok: boolean }>
    publish(published: boolean): Promise<BookingPublishResult>
    listAppointments(params: { from: string; to: string }): Promise<BookingAppointment[]>
  }

  /** Repository access requires a shop token. GitHub handles human merges. */
  repo: {
    list(): Promise<ReposOverview>
    tree(id: number, params?: { ref?: string; path?: string }): Promise<RepoTree>
    file(id: number, path: string, ref?: string): Promise<RepoFile>
    search(id: number, query: string): Promise<RepoSearchResult>
    runs(id: number): Promise<RepoRuns>
    changes(id: number): Promise<{ changes: RepoChange[] }>
    change(id: number, changeId: number): Promise<RepoChangeDetail>
    propose(id: number, body: ProposeRepoChangeInput): Promise<RepoChange>
    commit(id: number, changeId: number, body: AddRepoCommitInput): Promise<RepoChange>
    comment(id: number, changeId: number, body: { body: string }): Promise<{ ok: true }>
  }
}

// ── Internal helpers ──────────────────────────────────────────────────────────

async function checkHealth(opts: HttpOptions): Promise<{ ok: boolean }> {
  const invalidResponse = 'Érvénytelen válasz az állapotellenőrzésre. Ellenőrizd a Haszno API címét (--api-url).'
  const response = await get<unknown>('/api/health', opts)
  if (!response || typeof response !== 'object' || !('ok' in response) || typeof response.ok !== 'boolean') {
    throw new Error(invalidResponse)
  }
  return { ...response, ok: response.ok }
}

/** Returns a function that returns a rejected Promise (zero HTTP calls). */
function notSupported(op: string): (..._args: unknown[]) => Promise<never> {
  return (..._args: unknown[]): Promise<never> => {
    return Promise.reject(new ShopTokenNotSupportedError(op))
  }
}

/** Makes functions that reject — a legacy key cannot call manager endpoints, and nobody can when signed out. */
const legacyRefusal = (signedOut: boolean) => (op: string): (..._args: unknown[]) => Promise<never> => {
  return (..._args: unknown[]): Promise<never> => {
    return Promise.reject(new LegacyKeyNotSupportedError(op, signedOut))
  }
}

/** Reads through a hosted MCP tool: the REST routes of these lists take only a signed-in browser. */
async function readTool<T>(name: string, args: object, opts: HttpOptions): Promise<T> {
  // JSON drops the undefined filters.
  return mcpJson<T>(name, args as Record<string, unknown>, opts)
}

interface ImportListRow {
  id: number
  addedAt: string
  status: ImportListItem['pushStatus']
  networkProduct: { id: number; name: string; sku: string; supplierName: string; wholesaleNet: number | null; rrpGross: number | null; stock: number }
}

/** The API nests the product; the CLI's item is flat. */
function importListItem({ id, addedAt, status, networkProduct: p }: ImportListRow): ImportListItem {
  return {
    id, networkProductId: p.id, name: p.name, sku: p.sku, partnerName: p.supplierName, wholesaleNet: p.wholesaleNet,
    rrpGross: p.rrpGross, stock: p.stock, pushStatus: status, addedAt,
  }
}

function blogList(o: HttpOptions): HasznoClient['blog']['list'] {
  return (params) => {
    const qs = new URLSearchParams()
    if (params?.period) qs.set('period', params.period)
    if (params?.page != null) qs.set('page', String(params.page))
    if (params?.perPage != null) qs.set('perPage', String(params.perPage))
    const suffix = qs.toString() ? `?${qs.toString()}` : ''
    return get(`/api/blog${suffix}`, o)
  }
}

// ── Factory ───────────────────────────────────────────────────────────────────

export function createClient(opts: HttpOptions = {}): HasznoClient {
  // Resolve the credential using the same precedence as request() so the
  // mode detection matches what will actually be sent.
  const conn = resolveConnection(opts, process.env, opts.readConfig)
  if (isShopToken(conn.apiKey)) {
    return createShopTokenClient(opts)
  }
  return createLegacyClient(opts, !conn.apiKey && !conn.basicAuth)
}

/**
 * Shop-token client: routes reads to /api/agent/*, blocks disabled ops.
 * The token is sent as Authorization: Bearer (handled by http.ts buildAuthHeader).
 */
function createShopTokenClient(opts: HttpOptions): HasznoClient {
  const o = opts
  const repos = '/api/agent/repos'
  // These writes have no idempotency key and may have succeeded before a transport error.
  const repoWriteOpts = { ...o, maxRetries: 1 }

  return {
    health: {
      check: () => checkHealth(o),
    },

    settings: {
      get: () => readTool('haszno_get_shop_settings', {}, o),
      update: notSupported('settings.update'),
    },

    products: {
      list: (_params?: { all?: boolean }) => get('/api/agent/products', o),
      update: notSupported('products.update'),
      setListing: notSupported('products.setListing'),
      generateAiDescription: notSupported('products.generateAiDescription'),
      applyPrices: notSupported('products.applyPrices'),
      previewPrices: (body) => post('/api/agent/price-plans', body ?? {}, { ...o, retry: false }),
      applyPricePlan: (id) => post(`/api/agent/price-plans/${encodeURIComponent(id)}/apply`, { confirm: true }, { ...o, retry: false }),
      pricePlanStatus: (id) => get(`/api/agent/price-plans/${encodeURIComponent(id)}`, o),
    },

    stats: {
      get: notSupported('stats.get'),
      getImpact: notSupported('stats.getImpact'),
    },

    suppliers: {
      list: notSupported('suppliers.list'),
    },

    feeds: {
      importFeed: notSupported('feeds.importFeed'),
      importMarketPrices: notSupported('feeds.importMarketPrices'),
    },

    orders: {
      list: () => get('/api/agent/orders', o),
      receiveOrder: notSupported('orders.receiveOrder'),
      ship: notSupported('orders.ship'),
      createDemo: notSupported('orders.createDemo'),
    },

    recommendations: {
      get: notSupported('recommendations.get'),
      getAiShortlist: notSupported('recommendations.getAiShortlist'),
      fillTrendKeywords: notSupported('recommendations.fillTrendKeywords'),
    },

    rules: {
      listTemplates: notSupported('rules.listTemplates'),
      list: async () => (await readTool<{ rules: Rule[] }>('haszno_catalog_list_rules', {}, o)).rules,
      create: notSupported('rules.create'),
      update: notSupported('rules.update'),
      delete: notSupported('rules.delete'),
      run: notSupported('rules.run'),
      runAll: notSupported('rules.runAll'),
      trigger: notSupported('rules.trigger'),
      listRuns: notSupported('rules.listRuns'),
      undoUnlists: notSupported('rules.undoUnlists'),
    },

    proposals: {
      list: (_params?: { status?: ProposalStatus }) => get('/api/agent/proposals', o),
      approve: notSupported('proposals.approve'),
      reject: notSupported('proposals.reject'),
      rollback: notSupported('proposals.rollback'),
      propose: (body: AgentProposalBody) => post('/api/agent/proposals', body, o),
    },

    automation: {
      get: async () => {
        const { automationPaused } = await readTool<Partial<Settings>>('haszno_get_shop_settings', {}, o)
        // Agents stop price writes on this answer: never guess it.
        if (typeof automationPaused !== 'boolean') throw new Error('A szerver nem adta meg, hogy szünetel-e az automatizmus.')
        return { paused: automationPaused }
      },
      set: notSupported('automation.set'),
    },

    network: {
      listSuppliers: notSupported('network.listSuppliers'),
      getSupplierProducts: notSupported('network.getSupplierProducts'),
      connect: notSupported('network.connect'),
      disconnect: notSupported('network.disconnect'),
      sync: notSupported('network.sync'),
      getSupplierView: notSupported('network.getSupplierView'),
    },

    catalogue: {
      search: (params) => readTool('haszno_catalog_search_catalogue', params, o),
    },

    importList: {
      list: async (params) => {
        const { items, total, truncated } = await readTool<{ items: ImportListRow[]; total: number; truncated: boolean }>(
          'haszno_catalog_list_import_list', params ?? {}, o)
        if (truncated) process.stderr.write(`Figyelem: csak az első ${items.length} tétel látszik a(z) ${total} közül. Szűkítsd: --status, --partner vagy --q\n`)
        return items.map(importListItem)
      },
      add: notSupported('importList.add'),
      push: notSupported('importList.push') as HasznoClient['importList']['push'],
    },

    connections: {
      list: () => readTool('haszno_list_shop_connections', {}, o),
      get: notSupported('connections.get'),
    },

    peers: {
      createInvite: notSupported('peers.createInvite'),
      listInvites: notSupported('peers.listInvites'),
      revokeInvite: notSupported('peers.revokeInvite'),
      acceptInvite: notSupported('peers.acceptInvite'),
      listLinks: notSupported('peers.listLinks'),
      removeLink: notSupported('peers.removeLink'),
      setVisibility: notSupported('peers.setVisibility'),
    },

    blog: {
      list: blogList(o),
      get: (slug) => get(`/api/blog/${encodeURIComponent(slug)}`, o),
    },

    manager: {
      listReports: () => get('/api/daily-reports', o),
      getLatestReport: () => get('/api/agent/daily-report', o),
      getReport: (day: string) => get(`/api/agent/daily-report/${encodeURIComponent(day)}`, o),
      getResearchBrief: () => get('/api/agent/research-brief', o),
      postFindings: (day: string, body: FindingsInput) => post(`/api/agent/daily-report/${encodeURIComponent(day)}/findings`, body, o),
      listActions: (params?: { status?: ActionStatus; limit?: number }) => {
        const qs = new URLSearchParams()
        if (params?.status) qs.set('status', params.status)
        if (params?.limit != null) qs.set('limit', String(params.limit))
        const suffix = qs.toString() ? `?${qs.toString()}` : ''
        return get(`/api/agent/actions${suffix}`, o)
      },
      proposeAction: (body: ActionInput & { reason: string; reportItemId?: number }) => post('/api/agent/actions', body, o),
    },

    modules: {
      listPrices: () => get('/api/shop/modules/prices', o),
      listMy: () => get('/api/shop/modules/my', o),
      activate: (moduleId: string) => post(`/api/shop/modules/${encodeURIComponent(moduleId)}/activate`, null, o),
      cancel: (moduleId: string) => post(`/api/shop/modules/${encodeURIComponent(moduleId)}/cancel`, null, o),
      resume: (moduleId: string) => post(`/api/shop/modules/${encodeURIComponent(moduleId)}/resume`, null, o),
      manifest: () => get('/api/agent/modules', o),
      enable: (moduleId: string) => post(`/api/agent/modules/${encodeURIComponent(moduleId)}/enable`, null, o),
      disable: (moduleId: string) => post(`/api/agent/modules/${encodeURIComponent(moduleId)}/disable`, null, o),
    },

    ads: {
      listConversions: (params: { since: string; until?: string }) => {
        const qs = new URLSearchParams({ since: params.since })
        if (params.until) qs.set('until', params.until)
        return get(`/api/ads/conversions?${qs.toString()}`, o)
      },
      pushSpend: (rows: AdSpendRow[]) => post('/api/ads/spend', { rows }, { ...o, retry: false }),
      recordUploaded: (items: AdUploadedItem[]) => post('/api/ads/conversions/uploaded', { items }, { ...o, retry: false }),
      listAdjustments: (params: { since: string; until?: string }) => {
        const qs = new URLSearchParams({ since: params.since })
        if (params.until) qs.set('until', params.until)
        return get(`/api/ads/conversions/adjustments?${qs.toString()}`, o)
      },
      recordAdjusted: (items: AdAdjustedItem[]) => post('/api/ads/conversions/adjusted', { items }, { ...o, retry: false }),
    },

    booking: {
      getSetup: () => get('/api/agent/booking/setup', o),
      applySetup: (body: Record<string, unknown>, dryRun?: boolean) =>
        put('/api/agent/booking/setup', dryRun ? { ...body, dryRun: true } : body, o),
      setTheme: async (partial: BookingTheme) => (await put<{ theme: BookingTheme }>('/api/agent/booking/theme', partial, o)).theme,
      listServices: async () => (await get<{ services: BookingService[] }>('/api/agent/booking/services', o)).services,
      createService: (body: BookingServiceInput) =>
        post('/api/agent/booking/services', body, o),
      updateService: (id: number, body: Partial<BookingServiceInput>) =>
        patch(`/api/agent/booking/services/${id}`, body, o),
      deleteService: (id: number) => del(`/api/agent/booking/services/${id}`, o),
      listResources: async () => (await get<{ resources: BookingResource[] }>('/api/agent/booking/resources', o)).resources,
      createResource: (body: BookingResourceInput) =>
        post('/api/agent/booking/resources', body, o),
      updateResource: (id: number, body: Partial<BookingResourceInput>) =>
        patch(`/api/agent/booking/resources/${id}`, body, o),
      deleteResource: (id: number) => del(`/api/agent/booking/resources/${id}`, o),
      setHours: async (rows: BookingHoursRow[]) =>
        (await put<{ hours: BookingHoursRow[] }>('/api/agent/booking/hours', { rows }, o)).hours,
      addClosure: (body: BookingExceptionInput) =>
        post('/api/agent/booking/exceptions', body, o),
      removeClosure: (id: number) => del(`/api/agent/booking/exceptions/${id}`, o),
      publish: (published: boolean) =>
        post('/api/agent/booking/publish', { published }, o),
      listAppointments: async (params: { from: string; to: string }) =>
        (await get<{ appointments: BookingAppointment[] }>(`/api/agent/booking/appointments?from=${encodeURIComponent(params.from)}&to=${encodeURIComponent(params.to)}`, o)).appointments,
    },

    repo: {
      list: () => get(repos, o),
      tree: (id, params) => {
        const query = new URLSearchParams()
        if (params?.ref !== undefined) query.set('ref', params.ref)
        if (params?.path !== undefined) query.set('path', params.path)
        return get(`${repos}/${id}/tree${query.size ? `?${query}` : ''}`, o)
      },
      file: (id, path, ref) => {
        const query = new URLSearchParams({ path })
        if (ref !== undefined) query.set('ref', ref)
        return get(`${repos}/${id}/file?${query}`, o)
      },
      search: (id, query) => get(`${repos}/${id}/search?${new URLSearchParams({ q: query })}`, o),
      runs: (id) => get(`${repos}/${id}/runs`, o),
      changes: (id) => get(`${repos}/${id}/changes`, o),
      change: (id, changeId) => get(`${repos}/${id}/changes/${changeId}`, o),
      propose: (id, body) => postRepoWrite(`${repos}/${id}/changes`, body, repoWriteOpts),
      commit: (id, changeId, body) => postRepoWrite(`${repos}/${id}/changes/${changeId}/commits`, body, repoWriteOpts),
      comment: (id, changeId, body) => postRepoWrite(`${repos}/${id}/changes/${changeId}/comment`, body, repoWriteOpts),
    },
  }
}

/**
 * Legacy client: behaviour byte-for-byte identical to the original createClient().
 * Non-prefixed API key → x-api-key; Basic → Authorization: Basic.
 */
function createLegacyClient(opts: HttpOptions, signedOut: boolean): HasznoClient {
  const notSupportedLegacy = legacyRefusal(signedOut)
  const o = opts

  return {
    health: {
      check: () => checkHealth(o),
    },

    settings: {
      get: () => get('/api/settings', o),
      update: (body) => put('/api/settings', body, o),
    },

    products: {
      list: (params) => {
        const qs = params?.all ? '?all=1' : ''
        return get(`/api/products${qs}`, o)
      },
      update: (id, body) => patch(`/api/products/${id}`, body, o),
      setListing: (id, body) => post(`/api/products/${id}/listing`, body, o),
      generateAiDescription: (id) => post(`/api/products/${id}/ai-description`, null, o),
      applyPrices: (body) => post('/api/products/apply-prices', body ?? {}, o),
      previewPrices: notSupportedLegacy('products.previewPrices'),
      applyPricePlan: notSupportedLegacy('products.applyPricePlan'),
      pricePlanStatus: notSupportedLegacy('products.pricePlanStatus'),
    },

    stats: {
      get: () => get('/api/stats', o),
      getImpact: (params) => {
        const qs = params?.days != null ? `?days=${params.days}` : ''
        return get(`/api/impact${qs}`, o)
      },
    },

    suppliers: {
      list: () => get('/api/suppliers', o),
    },

    feeds: {
      importFeed: (body) => post('/api/feeds/import', body, o),
      importMarketPrices: (body) => post('/api/market-prices/import', body, o),
    },

    orders: {
      list: () => get('/api/orders', o),
      receiveOrder: (body) => post('/api/webhooks/order', body, o),
      ship: (id) => post(`/api/orders/${id}/ship`, null, o),
      createDemo: () => post('/api/demo/order', null, o),
    },

    recommendations: {
      get: () => get('/api/recommendations', o),
      getAiShortlist: () => post('/api/recommendations/ai', null, o),
      fillTrendKeywords: () => post('/api/trends/keywords', null, o),
    },

    rules: {
      listTemplates: () => get('/api/rules/templates', o),
      list: () => get('/api/rules', o),
      create: (body) => post('/api/rules', body, o),
      update: (id, body) => patch(`/api/rules/${id}`, body, o),
      delete: (id) => del(`/api/rules/${id}`, o),
      run: (id) => post(`/api/rules/${id}/run`, null, o),
      runAll: () => post('/api/rules/run-all', null, o),
      trigger: (body) => post('/api/rules/trigger', body, o),
      listRuns: (params) => {
        const qs = params?.limit != null ? `?limit=${params.limit}` : ''
        return get(`/api/rule-runs${qs}`, o)
      },
      undoUnlists: (body) => post('/api/rule-runs/undo', body, o),
    },

    proposals: {
      list: (params) => {
        const qs = params?.status ? `?status=${params.status}` : ''
        return get(`/api/proposals${qs}`, o)
      },
      approve: (body) => post('/api/proposals/approve', body ?? {}, { ...o, retry: false }),
      reject: (body) => post('/api/proposals/reject', body, o),
      rollback: (body) => post('/api/proposals/rollback', body, { ...o, retry: false }),
      propose: notSupported('proposals.propose (requires a shop API token)'),
    },

    automation: {
      get: () => get('/api/automation', o),
      set: (body) => put('/api/automation', body, o),
    },

    network: {
      listSuppliers: () => get('/api/network/suppliers', o),
      getSupplierProducts: (id) => get(`/api/network/suppliers/${id}/products`, o),
      connect: (id) => post(`/api/network/suppliers/${id}/connect`, null, o),
      disconnect: (id) => post(`/api/network/suppliers/${id}/disconnect`, null, o),
      sync: (id) => post(`/api/network/suppliers/${id}/sync`, null, o),
      getSupplierView: (supplierId) => get(`/api/network/supplier-view/${supplierId}`, o),
    },

    catalogue: {
      search: (params) => {
        const qs = new URLSearchParams()
        if (params.q) qs.set('q', params.q)
        if (params.cats) qs.set('cats', params.cats)
        if (params.partner != null) qs.set('partner', String(params.partner))
        if (params.minMarginPct != null) qs.set('minMarginPct', String(params.minMarginPct))
        if (params.maxPrice != null) qs.set('maxPrice', String(params.maxPrice))
        if (params.minPrice != null) qs.set('minPrice', String(params.minPrice))
        if (params.inStock) qs.set('inStock', '1')
        if (params.hasImage) qs.set('hasImage', '1')
        if (params.country) qs.set('country', params.country)
        if (params.sort) qs.set('sort', params.sort)
        if (params.page != null) qs.set('page', String(params.page))
        if (params.pageSize != null) qs.set('pageSize', String(params.pageSize))
        const suffix = qs.toString() ? `?${qs.toString()}` : ''
        return get(`/api/catalogue/products${suffix}`, o)
      },
    },

    importList: {
      list: (params) => {
        const qs = new URLSearchParams()
        if (params?.status) qs.set('status', params.status)
        if (params?.partner != null) qs.set('partner', String(params.partner))
        if (params?.q) qs.set('q', params.q)
        const suffix = qs.toString() ? `?${qs.toString()}` : ''
        return get<ImportListRow[]>(`/api/import-list${suffix}`, o).then((rows) => rows.map(importListItem))
      },
      add: (body) => post('/api/import-list', body, o),
      push: ((body: { ids: number[]; targetConnectionId?: number }) => {
        if (body.targetConnectionId != null) {
          return post<ConnectStorePushResult>(
            `/api/connect/stores/${body.targetConnectionId}/push`,
            { importListIds: body.ids },
            o,
          )
        }
        return post<ImportListPushResult>('/api/import-list/push', { ids: body.ids }, o)
      }) as HasznoClient['importList']['push'],
    },

    connections: {
      list: () => get('/api/connect/stores', o),
      get: (id) => get(`/api/connect/stores/${id}`, o),
    },

    peers: {
      createInvite: (body) => post('/api/peers/invites', body, o),
      listInvites: () => get('/api/peers/invites', o),
      revokeInvite: (code) => del(`/api/peers/invites/${encodeURIComponent(code)}`, o),
      acceptInvite: (code, body) => post(`/api/peers/invites/${encodeURIComponent(code)}/accept`, body, o),
      listLinks: () => get('/api/peers/links', o),
      removeLink: (id) => del(`/api/peers/links/${id}`, o),
      setVisibility: (id, body) => put(`/api/peers/suppliers/${id}/visibility`, body, o),
    },

    blog: {
      list: blogList(o),
      get: (slug) => get(`/api/blog/${encodeURIComponent(slug)}`, o),
    },

    // manager.* requires a shop token (haszno_…). In legacy mode these endpoints
    // either return synthetic demo data (GET /api/agent/actions → HTTP 200 with
    // fake rows) or 401. Both outcomes are wrong for a production agent.
    manager: {
      listReports: notSupportedLegacy('manager.listReports'),
      getLatestReport: notSupportedLegacy('manager.getLatestReport'),
      getReport: notSupportedLegacy('manager.getReport'),
      getResearchBrief: notSupportedLegacy('manager.getResearchBrief'),
      postFindings: notSupportedLegacy('manager.postFindings'),
      listActions: notSupportedLegacy('manager.listActions'),
      proposeAction: notSupportedLegacy('manager.proposeAction'),
    },

    modules: {
      listPrices: () => get('/api/shop/modules/prices', o),
      listMy: () => get('/api/shop/modules/my', o),
      activate: (moduleId: string) => post(`/api/shop/modules/${encodeURIComponent(moduleId)}/activate`, null, o),
      cancel: (moduleId: string) => post(`/api/shop/modules/${encodeURIComponent(moduleId)}/cancel`, null, o),
      resume: (moduleId: string) => post(`/api/shop/modules/${encodeURIComponent(moduleId)}/resume`, null, o),
      manifest: () => get('/api/agent/modules', o),
      enable: (moduleId: string) => post(`/api/agent/modules/${encodeURIComponent(moduleId)}/enable`, null, o),
      disable: (moduleId: string) => post(`/api/agent/modules/${encodeURIComponent(moduleId)}/disable`, null, o),
    },

    ads: {
      listConversions: (params: { since: string; until?: string }) => {
        const qs = new URLSearchParams({ since: params.since })
        if (params.until) qs.set('until', params.until)
        return get(`/api/ads/conversions?${qs.toString()}`, o)
      },
      pushSpend: (rows: AdSpendRow[]) => post('/api/ads/spend', { rows }, { ...o, retry: false }),
      recordUploaded: (items: AdUploadedItem[]) => post('/api/ads/conversions/uploaded', { items }, { ...o, retry: false }),
      listAdjustments: (params: { since: string; until?: string }) => {
        const qs = new URLSearchParams({ since: params.since })
        if (params.until) qs.set('until', params.until)
        return get(`/api/ads/conversions/adjustments?${qs.toString()}`, o)
      },
      recordAdjusted: (items: AdAdjustedItem[]) => post('/api/ads/conversions/adjusted', { items }, { ...o, retry: false }),
    },

    // booking.* requires a shop token — legacy keys have no access
    booking: {
      getSetup: notSupportedLegacy('booking.getSetup'),
      applySetup: notSupportedLegacy('booking.applySetup'),
      setTheme: notSupportedLegacy('booking.setTheme'),
      listServices: notSupportedLegacy('booking.listServices'),
      createService: notSupportedLegacy('booking.createService'),
      updateService: notSupportedLegacy('booking.updateService'),
      deleteService: notSupportedLegacy('booking.deleteService'),
      listResources: notSupportedLegacy('booking.listResources'),
      createResource: notSupportedLegacy('booking.createResource'),
      updateResource: notSupportedLegacy('booking.updateResource'),
      deleteResource: notSupportedLegacy('booking.deleteResource'),
      setHours: notSupportedLegacy('booking.setHours'),
      addClosure: notSupportedLegacy('booking.addClosure'),
      removeClosure: notSupportedLegacy('booking.removeClosure'),
      publish: notSupportedLegacy('booking.publish'),
      listAppointments: notSupportedLegacy('booking.listAppointments'),
    },

    repo: {
      list: notSupportedLegacy('repo.list'),
      tree: notSupportedLegacy('repo.tree'),
      file: notSupportedLegacy('repo.file'),
      search: notSupportedLegacy('repo.search'),
      runs: notSupportedLegacy('repo.runs'),
      changes: notSupportedLegacy('repo.changes'),
      change: notSupportedLegacy('repo.change'),
      propose: notSupportedLegacy('repo.propose'),
      commit: notSupportedLegacy('repo.commit'),
      comment: notSupportedLegacy('repo.comment'),
    },
  }
}
