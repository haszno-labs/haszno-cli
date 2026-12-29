/** All money values are whole forints. `costNet` is VAT-exclusive; prices are gross. */

export interface MarginResult {
  priceGross: number
  marginNet: number
  marginPct: number
}

export interface Settings {
  id: 1
  undercutPct: number
  minMarginPct: number
  vatPct: number
  automationPaused: boolean
}

export interface Product {
  id: number
  supplierId: number
  sku: string
  name: string
  costNet: number
  stock: number
  rrpGross: number | null
  marketMinGross: number | null
  marketShop: string | null
  priceGross: number
  listed: boolean
  trendKeyword: string | null
  trendKeywordEn: string | null
  updatedAt: string
  supplierName: string
  current: MarginResult
  recommended: MarginResult
}

export interface Supplier {
  id: number
  name: string
  orderMode: 'simulated' | 'email'
  email: string | null
  network: boolean
  category: string | null
  country: string | null
  description: string | null
  shopUrl: string | null
  createdAt: string
}

export interface OrderEvent {
  at: string
  text: string
}

export interface OrderItem {
  orderId: number
  qty: number
  priceGross: number
  name: string
  sku: string
}

export interface Order {
  id: number
  externalId: string
  customerName: string
  address: string
  status: 'received' | 'pending_approval' | 'forwarding' | 'forwarded' | 'shipped' | 'completed' | 'cancelled' | 'rejected' | 'error'
  supplierOrderId: string | null
  trackingNumber: string | null
  totalGross: number
  events: OrderEvent[]
  createdAt: string
  items: OrderItem[]
}

export interface Stats {
  products: number
  losing: number
  overMarket: number
  toFix: number
  orders: number
}

export interface Impact {
  days: number
  extraProfit: number
  baseline: number
  pctGain: number
  orders: number
  autoForwardedOrders: number
}

export type RuleConditionOp = 'lt' | 'lte' | 'gt' | 'gte' | 'eq' | 'neq' | 'changed'

export interface RuleCondition {
  field: string
  op: RuleConditionOp
  value?: number | string | null
}

export interface RuleAction {
  type: string
  params?: Record<string, unknown>
}

export interface Rule {
  id: number
  name: string
  enabled: boolean
  trigger: string
  conditions: RuleCondition[]
  actions: RuleAction[]
  template: string | null
  createdAt: string
}

export interface RuleTemplate {
  key: string
  name: string
  description: string
  trigger: string
  conditions: RuleCondition[]
  actions: RuleAction[]
}

export interface RuleRun {
  id: number
  ruleId: number
  ruleName: string | null
  trigger: string
  productId: number | null
  summary: string
  at: string
}

export type ProposalStatus = 'pending' | 'approved' | 'rejected' | 'rolled_back'

export interface Proposal {
  id: number
  productId: number
  productName: string | null
  productSku: string | null
  oldPriceGross: number
  proposedPriceGross: number
  reason: string
  source: string
  status: ProposalStatus
  batchId: string | null
  createdAt: string
  decidedAt: string | null
}

export interface NetworkSupplier extends Supplier {
  connected: boolean
  productCount: number
  avgResellerMarginPct: number | null
}

export interface NetworkProduct {
  id: number
  supplierId: number
  sku: string
  name: string
  ean: string | null
  category: string | null
  wholesaleNet: number
  rrpGross: number | null
  stock: number
  updatedAt: string
  potentialMargin: MarginResult
}

export interface ResellerStats {
  resellerCount: number
  minGross: number | null
  avgGross: number | null
  maxGross: number | null
  belowRrp: number
  lossCount: number
  saturation: number
}

export interface NetworkProductStats extends ResellerStats {
  id: number
  sku: string
  name: string
  ean: string | null
  category: string | null
  wholesaleNet: number
  rrpGross: number | null
  stock: number
}

export interface SupplierView {
  supplier: Pick<Supplier, 'id' | 'name' | 'category' | 'country' | 'shopUrl'>
  products: NetworkProductStats[]
}

export interface RecommendationItem {
  id: number
  sku: string
  name: string
  costNet: number
  stock: number
  supplierName: string
  recommended: MarginResult
  trendScore?: number
}

export interface Recommendations {
  anchor: string
  geo: string
  items: RecommendationItem[]
}

export interface AiUsage {
  model: string
  inputTokens: number
  outputTokens: number
  /** Estimated cost in Hungarian forints (not an official invoice amount) */
  costFt: number
}

export interface AiShortlistPick {
  /**
   * Positive = shop product id.
   * Negative = partner network product id (e.g. -42 = networkProductId 42).
   */
  productId: number
  networkProductId: number | null
  name: string
  imageUrl: string | null
  supplierName: string
  recommendedPriceGross: number
  marginNet: number
  marginPct: number
  listed: boolean
  /** AI-assigned fit score 0–100: how well the product fits this shop */
  fit: number
  /** AI reasoning in Hungarian */
  aiReason: string
}

export interface AiShortlistResult {
  summary: string
  picks: AiShortlistPick[]
  usage: AiUsage | null
  /** true when served from the 24-hour server-side cache (no additional AI cost) */
  cached?: boolean
}

// ---- request/response helpers ----

export interface FeedImportResult {
  created: number
  updated: number
  total: number
}

export interface MarketImportResult {
  matched: number
  total: number
}

export interface RecommendedPricePlan {
  operationId: string
  undoOf?: string
  skipped?: { productId: number; reason: string }[]
  shopId: number
  status: 'preview' | 'applied' | 'expired'
  expiresAt: string
  appliedAt: string | null
  total: number
  changes: { productId: number; oldPriceGross: number; newPriceGross: number }[]
}

export interface ApplyPricesResult {
  changed: number
  total: number
}

export interface ApproveResult {
  batchId: string | null
  applied: number
}

export interface RollbackResult {
  rolledBack: number
}

export interface ConnectResult {
  status: string
  imported: number
  skipped: number
}

export interface SyncResult {
  costChanges: number
  stockOuts: number
  total: number
}

export interface RunResult {
  applied?: number
  skipped?: number
  errors?: number
  [key: string]: unknown
}

// ---- Catalogue / Import list ------------------------------------------------

export interface CatalogueItem {
  id: number
  name: string
  imageUrl: string | null
  partnerId: number
  partnerName: string
  partnerCountry: string | null
  category: string | null
  categoryKey: string | null
  wholesaleNet: number | null
  rrpGross: number | null
  marginNet: number | null
  marginPct: number | null
  stock: number
  example: boolean
  inImportList: boolean
  inShop: boolean
}

export interface CatalogueFacets {
  partners: { id: number; name: string; count: number }[]
  countries: { country: string; count: number }[]
  categories: { key: string | null; label: string | null; count: number }[]
  marginBuckets: { label: string; min: number; max: number | null; count: number }[]
}

export interface CatalogueSearchResult {
  items: CatalogueItem[]
  total: number
  facets: CatalogueFacets
}

export interface ImportListItem {
  id: number
  networkProductId: number
  name: string
  sku: string
  partnerName: string
  wholesaleNet: number | null
  rrpGross: number | null
  stock: number
  pushStatus: 'varakozik' | 'feltoltve' | 'elvetve'
  addedAt: string
}

export interface ImportListAddResult {
  added: number
  skipped: number
}

/** Returned by POST /api/import-list/push (no target store). */
export interface ImportListPushResult {
  pushed: number
}

/** Returned by POST /api/connect/stores/:id/push (target store specified). */
export interface ConnectStorePushResult {
  pushed: number
  failed: number
  errors: string[]
}

// ---- Store connections -------------------------------------------------------

export interface StoreConnection {
  id: number
  platform: string
  name: string
  status: 'uj' | 'domain_ok' | 'kapcsolva' | 'hiba'
  domain: string | null
  lastError: string | null
  connectedAt: string | null
  config: Record<string, unknown>
  lastSyncAt: string | null
  createdAt: string
}

// ---- Peers / P2P ------------------------------------------------------------

export interface PeerInvite {
  id: number
  code: string
  createdBy: string
  supplierId: number
  expiresAt: string
  acceptedBy: string | null
  acceptedAt: string | null
  revokedAt: string | null
  createdAt: string
}

export interface PeerLink {
  id: number
  supplierId: number
  partner: string
  createdAt: string
}

// ---- Manager: daily reports, agent actions, autopilot -----------------------

export type ActionType = 'felvetel' | 'levetel' | 'ar' | 'import'

export type ActionInput =
  | { type: 'felvetel'; productId: number }
  | { type: 'levetel'; productId: number }
  | { type: 'ar'; productId: number; priceGross: number }
  | { type: 'import'; networkProductId: number }

export type ActionStatus = 'javasolt' | 'vegrehajtva' | 'elutasitva' | 'hiba' | 'visszavonva'
export type ActionOrigin = 'agent' | 'autopilot' | 'jelentes' | 'kezi'

export type ReportItemKind =
  | 'ar_emelkedes'
  | 'ar_csokkenes'
  | 'trend'
  | 'hir'
  | 'keszlet'
  | 'top_eladas'
  | 'lehetoseg'

export type ReportItemOrigin = 'rendszer' | 'agent'

export interface AgentActionTarget {
  name: string
  sku: string | null
  imageUrl: string | null
}

export interface AgentActionPreview {
  oldPriceGross: number | null
  newPriceGross: number | null
  floorGross: number | null
  marginPct: number | null
}

export interface AgentAction {
  id: number
  action: ActionInput
  reason: string
  status: ActionStatus
  origin: ActionOrigin
  autoApproved: boolean
  reportItemId: number | null
  target: AgentActionTarget | null
  preview: AgentActionPreview | null
  error: string | null
  canUndo: boolean
  createdAt: string
  decidedAt: string | null
  executedAt: string | null
}

export interface ReportItem {
  id: number
  origin: ReportItemOrigin
  kind: ReportItemKind
  title: string
  body: string
  changePct: number | null
  keyword: string | null
  productId: number | null
  productName: string | null
  sourceName: string | null
  sourceUrl: string | null
  suggestedAction: ActionInput | null
  action: AgentAction | null
}

export interface DailyReport {
  id: number
  day: string
  headline: string
  summary: string
  items: ReportItem[]
  createdAt: string
  updatedAt: string
}

export interface DailyReportSummary {
  id: number
  day: string
  headline: string
  itemCount: number
  agentItemCount: number
}

export interface ResearchBriefFocus {
  keyword: string
  productId: number | null
  name: string
  priceGross: number | null
  marketMinGross: number | null
  trend: 'emelkedo' | 'stabil' | 'csokkeno' | null
}

export interface ResearchBrief {
  day: string
  shopFocus: ResearchBriefFocus[]
  questions: string[]
  postTo: string
}

export interface FindingInput {
  kind: ReportItemKind
  title: string
  body: string
  changePct?: number | null
  keyword?: string | null
  productId?: number | null
  sourceName?: string | null
  sourceUrl?: string | null
  suggestedAction?: ActionInput | null
}

export interface FindingsInput {
  headline?: string
  summary?: string
  items: FindingInput[]
}

export interface AutopilotSettings {
  enabled: boolean
  autoTypes: ActionType[]
  maxActionsPerDay: number
  maxPriceChangePct: number
  minMarginPct: number
  usedToday: number
  updatedAt: string | null
}

// ---- Blog -------------------------------------------------------------------

export type BlogPostStatus = 'piszkozat' | 'publikalt'
export type BlogPeriod = 'het' | 'honap'

export interface BlogPostData {
  rankedCategories?: Array<{ category: string; score: number }>
  rankedProducts?: Array<{ name: string; score: number }>
  shopsCount?: number
}

export interface BlogPost {
  id: number
  slug: string
  period: BlogPeriod
  periodStart: string
  periodEnd: string
  title: string
  summary: string
  bodyMd: string
  data: BlogPostData
  ogTitle: string | null
  publishedAt: string | null
  status: BlogPostStatus
  createdAt: string
  updatedAt: string
}

export interface BlogListResult {
  posts: BlogPost[]
  total: number
  page: number
  perPage: number
}

// ── Module types ──────────────────────────────────────────────────────────────

export interface ModulePrice {
  moduleId: string
  priceHuf: number
  billable: boolean
}

export interface ModulePriceList {
  currency: 'HUF'
  periodDays: number
  modules: ModulePrice[]
}

export type ModuleSubscriptionStatus = 'none' | 'pending' | 'trial' | 'active' | 'cancelled' | 'ended'

/** One row of GET /api/shop/modules/my (api/src/billing/modules.ts listShopModules). */
export interface ModuleSubscription {
  moduleId: string
  status: ModuleSubscriptionStatus
  billable: boolean
  priceHuf: number
  /** End of the paid period (paid modules only). */
  paidThroughAt: string | null
  cancelledAt: string | null
  /** The module's menu is shown in the Haszno app. */
  inWorkspace: boolean
}

export interface ShopModuleList {
  items: ModuleSubscription[]
  monthlyTotalHuf: number
  trialEndsAt?: string | null
}

/** GET /api/agent/modules — one module with its live state and how an agent edits it. */
export interface AgentModule {
  id: string
  label: string
  summary: string
  /** Menu pages that appear in the Haszno app while the module is on. */
  menu: { path: string; label: string }[]
  home: string
  edit: { cli: string[]; mcpTools: string[]; api: string[]; firstSteps: string[] }
  /** The module's menu is in the app now. */
  on: boolean
  subscription: { status: ModuleSubscriptionStatus; billable: boolean; priceHuf: number; paidThroughAt: string | null } | null
}

export interface AgentModulesView {
  workspace: { mode: 'demo' | 'production'; modulesChosen: boolean; modules: string[] }
  trialEndsAt: string | null
  modules: AgentModule[]
  nextStep: string
}

export interface AgentModuleSwitchResult {
  moduleId: string
  status: string
  /** The module's menu is in the app after the call. */
  on: boolean
  message: string
  checkout?: { redirectUrl: string; orderRef: string; provider: string; amountHuf: number } | null
  manifest?: Omit<AgentModule, 'on' | 'subscription'>
  nextStep?: string | null
}

export interface ModuleActivateResult {
  status: ModuleSubscriptionStatus
  moduleId: string
  /** Message for immediately-activated (free) modules. */
  message?: string
  /** Present for billable modules (status=pending) — user must visit checkout.redirectUrl to complete payment. */
  checkout?: {
    redirectUrl: string
    orderRef: string
    provider: string
    amountHuf: number
  } | null
}

// ── Booking module types ───────────────────────────────────────────────────────

export interface BookingTheme {
  accent?: string | null
  background?: 'light' | 'soft' | 'dark' | null
  radius?: 'sharp' | 'soft' | 'round' | null
  font?: 'inter' | 'serif' | 'rounded' | null
  logoUrl?: string | null
  coverUrl?: string | null
  headline?: string | null
  buttonLabel?: string | null
}

/** `priceHuf` 0 = no price given. */
export interface BookingService {
  id: number
  name: string
  description: string
  durationMin: number
  priceHuf: number
  bufferMin: number
  resourceIds: number[]
  active: boolean
}

export interface BookingServiceInput {
  name: string
  durationMin: number
  priceHuf?: number
  description?: string
  active?: boolean
}

export interface BookingResource {
  id: number
  name: string
  kind: string
  capacity: number
  active: boolean
}

export interface BookingResourceInput {
  name: string
  active?: boolean
}

/** One opening window. `weekday` 0 = Monday, times in minutes after midnight; a day without a row is closed. */
export interface BookingHoursRow {
  resourceId?: number | null
  weekday: number
  opensMin: number
  closesMin: number
}

export interface BookingExceptionInput {
  date: string
  closed: boolean
  opensMin?: number
  closesMin?: number
  note?: string
}

export interface BookingException {
  id: number
  resourceId: number | null
  date: string
  dateTo: string | null
  closed: boolean
  opensMin: number | null
  closesMin: number | null
  note: string
}

export interface BookingPage {
  name: string
  slug: string
  preset: string
  published: boolean
  settings: Record<string, unknown>
  publicUrl?: string
}

export interface BookingSetup {
  /** null until the booking page is created. */
  page: BookingPage | null
  services: BookingService[]
  resources: BookingResource[]
  hours: BookingHoursRow[]
  exceptions: BookingException[]
  checklist: { hasPage: boolean; hasService: boolean; hasResource: boolean; hasHours: boolean; published: boolean }
  /** English, names the API route. */
  nextStep: string
}

export interface BookingApplyResult {
  applied: boolean
  dryRun?: boolean
  changes: string[]
}

export interface BookingPublishResult {
  published: boolean
  publicUrl?: string
}

export interface BookingAppointment {
  id: number
  serviceId: number | null
  serviceName: string
  resourceId: number | null
  resourceName: string
  startsAt: string
  endsAt: string
  customerName: string
  customerEmail: string
  customerPhone: string
  status: string
  note: string
  createdAt: string
}

// Wire types for /api/agent/repos.
export interface CodeRepo {
  id: number
  fullName: string
  role: 'storefront' | 'backend' | 'other'
  defaultBranch: string
  mergeDeploys: boolean
  note: string
  htmlUrl: string
  createdAt: string
}

export interface ReposOverview {
  githubConnected: boolean
  githubLogin: string | null
  repos: CodeRepo[]
  policy: string
}

export interface RepoTree {
  ref: string
  truncated: boolean
  entries: { path: string; type: 'file' | 'dir'; size: number | null }[]
}

export interface RepoFile {
  path: string
  ref: string
  sha: string
  size: number
  content: string
  truncated: boolean
}

export interface RepoSearchResult {
  items: { path: string; htmlUrl: string }[]
  total: number
}

export interface RepoRuns {
  runs: {
    id: number
    name: string
    branch: string
    status: string
    conclusion: string | null
    htmlUrl: string
    createdAt: string
  }[]
}

export interface RepoChange {
  id: number
  repoId: number
  branch: string
  baseBranch: string
  prNumber: number
  prUrl: string
  title: string
  status: 'open' | 'merged' | 'closed'
  createdAt: string
  updatedAt: string
}

export interface RepoChangeDetail extends RepoChange {
  mergeable: boolean | null
  checks: { name: string; status: string; conclusion: string | null }[]
  checksUnavailable?: boolean
  comments: { author: string; body: string; createdAt: string }[]
  files: { path: string; status: string; additions: number; deletions: number }[]
}

export type RepoFileChange = { path: string; content: string } | { path: string; delete: true }

export interface ProposeRepoChangeInput {
  title: string
  body?: string
  branch?: string
  baseBranch?: string
  commitMessage?: string
  draft?: boolean
  files: RepoFileChange[]
}

export interface AddRepoCommitInput {
  message: string
  files: RepoFileChange[]
}

// ── Ads (Google Ads ↔ Haszno) ───────────────────────────────────────────────

export interface AdSpendRow {
  sku: string
  platform: 'google' | 'meta' | 'egyeb'
  periodFrom: string
  periodTo: string
  spendHuf: number
  clicks?: number
  impressions?: number
}

export interface AdSpendResult {
  inserted: number
  updated: number
  unknownSkus: string[]
}

export interface AdConversion {
  orderId: number
  externalId: string | null
  gclid: string | null
  gbraid: string | null
  wbraid: string | null
  conversionDateTime: string
  valueHuf: number
  valueBasis: string
  currency: string
}

export interface AdConversionsResult {
  conversions: AdConversion[]
  skipped: { noProfit: number; cancelled: number; alreadyUploaded?: number }
}

export interface AdUploadedItem {
  orderId: number
  valueHuf: number
}

export interface AdAdjustment {
  orderId: number
  gclid: string | null
  gbraid: string | null
  wbraid: string | null
  conversionDateTime: string
  type: 'RETRACTION' | 'RESTATEMENT'
  valueHuf?: number
  previousValueHuf?: number
  currency: string
}

export interface AdAdjustmentsResult {
  adjustments: AdAdjustment[]
}

export interface AdAdjustedItem {
  orderId: number
  type: 'RETRACTION' | 'RESTATEMENT'
  valueHuf?: number
}

export interface AdLedgerResult {
  recorded: number
  unknownOrderIds: number[]
}
