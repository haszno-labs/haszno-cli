/**
 * @haszno/cli — Haszno command-line interface.
 *
 * Global flags:
 *   --json          print machine-readable JSON instead of human tables
 *   --api-url <url> override HASZNO_API_URL
 *   --api-key <key> override HASZNO_API_KEY
 *
 * Usage examples:
 *   haszno login
 *   haszno account stats
 *   haszno products list --json
 *   haszno proposals list
 *   haszno proposals approve --ids 1,2,3
 *   haszno rules list
 *   haszno rules run 2
 *   haszno vaszon                 (local bridge: the Vászon chat drives your own Claude Code)
 */
import { Command, CommanderError } from 'commander'
import manifest from '../package.json' with { type: 'json' }
import { createClient } from './client/index.js'
import { resolveConnection, selectProfile } from './client/config.js'
import { registerOperations } from './commands/operations.js'
import { registerWorkflow } from './commands/workflow.js'
import { CliExit, commandDiagnosticOutcome, configureCliErrors, configureCommandErrors, deferCliExit, failCli, writeCliError } from './client/cli-error.js'
import { invocationResult, reportCliInvocation } from './client/invocation-diagnostics.js'
import { setCurrentCommandPath } from './client/tool-context.js'
import { filterStdout, parseFields } from './client/fields.js'
import { startUpdateNotice } from './client/update-notice.js'
import { starNotice } from './client/star-notice.js'

import { registerCatalogCommands } from './commands/catalog.js'
import { registerProductsCommands } from './commands/products.js'
import { registerProposalsCommands } from './commands/proposals.js'
import { registerRulesCommands } from './commands/rules.js'
import { registerOrdersCommands } from './commands/orders.js'
import { registerStoresCommands } from './commands/stores.js'
import { registerRestockCommands } from './commands/restock.js'
import { registerCreditsCommands } from './commands/credits.js'
import { registerWatchersCommands } from './commands/watchers.js'
import { registerPackCommands } from './commands/pack.js'
import { registerStockCommands } from './commands/stock.js'
import { registerSecurityCommands } from './commands/security.js'
import { registerIdeasCommands } from './commands/ideas.js'
import { registerGoogleCommands } from './commands/google.js'
import { registerFeedsCommands } from './commands/feeds.js'
import { expandSecretFlag, registerAccountCommands } from './commands/account.js'
import { registerSignupCommand } from './commands/signup.js'
import { registerCatalogueCommands } from './commands/catalogue.js'
import { registerPeersCommands } from './commands/peers.js'
import { registerBlogCommands } from './commands/blog.js'
import { registerReportCommands } from './commands/report.js'
import { registerResearchCommands } from './commands/research.js'
import { registerActionsCommands } from './commands/actions.js'
import { registerShopCommands } from './commands/shop.js'
import { registerJobsCommands } from './commands/jobs.js'
import { registerModulesCommands } from './commands/modules.js'
import { registerBookingCommands } from './commands/booking.js'
import { registerRepoCommands } from './commands/repo.js'
import { registerRestaurantCommands } from './commands/restaurant.js'
import { registerSzamlazoCommands } from './commands/szamlazo.js'
import { registerSzamlazzhuCommands } from './commands/szamlazzhu.js'
import { registerOneletrajzCommands } from './commands/oneletrajz.js'
import { registerVaszonCommands } from './commands/vaszon.js'
import { registerWebshopCommands } from './commands/webshop.js'
import { registerToolCommand } from './commands/tool.js'
import { registerDeployCommands } from './commands/deploy.js'
import { registerMailTemplatesCommands } from './commands/mail-templates.js'
import { registerUploadCommand } from './commands/upload.js'
import { registerApiCommands } from './commands/api.js'
import { registerAdminCommands } from './commands/admin.js'
import { registerSupplierCommands } from './commands/supplier.js'
import { registerUpdateCommands } from './commands/update.js'
import { registerReturnsCommands } from './commands/returns.js'
import { registerCustomersCommands } from './commands/customers.js'
import { registerMessagesCommands } from './commands/messages.js'
import { registerCouponsCommands } from './commands/coupons.js'
import { registerCartsCommands } from './commands/carts.js'
import { registerCampaignsCommands } from './commands/campaigns.js'
import { registerWarrantyCommands } from './commands/warranty.js'
import { registerTodayCommands } from './commands/today.js'
import { registerPreviewCommands } from './commands/preview.js'
import { registerAdsCommands } from './commands/ads.js'
import { registerVideoCommands } from './commands/video.js'
import { registerMediaCommands } from './commands/media.js'
import { registerFeedbackCommands } from './commands/feedback.js'
import { registerHelpCommands } from './commands/help.js'
import { registerDocsCommands } from './commands/docs.js'
import { registerMailerCommands } from './commands/mailer.js'
import { registerDataCommands } from './commands/data.js'
import { registerInitCommand } from './commands/init.js'
import { registerCompletionCommand } from './commands/completion.js'
import { createShopClient } from './client/shop.js'

const program = new Command()
  .name('haszno')
  .description('Haszno dropshipping CLI')
  .version(manifest.version)
  .option('--json', 'output machine-readable JSON')
  .option('--compact', 'single-line JSON (can combine with --fields)')
  .option('--explain', 'show command help without executing the action')
  .option('--profile <name>', 'use an isolated login (or HASZNO_PROFILE)')
  .option('--fields <fields>', 'keep only these fields of the JSON output, e.g. id,name,current.marginPct (implies --json)')
  .option('--api-url <url>', 'Haszno API base URL (overrides HASZNO_API_URL)')
  .option('--api-key <key>', 'Haszno API key (overrides HASZNO_API_KEY); "-" reads it from stdin or a hidden prompt (recommended)')

// Global flags must be known before commands are registered (they receive the client),
// so read them straight from argv instead of program.opts() (empty until parse()).
function argvFlag(name: string): string | undefined {
  const argv = process.argv.slice(2)
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === name) return argv[i + 1]
    if (argv[i].startsWith(name + '=')) return argv[i].slice(name.length + 1)
  }
  return undefined
}

// `haszno … | head` closes the pipe early: that is not an error.
process.stdout.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EPIPE') process.exit(process.exitCode ?? 0)
  throw err
})

const profile = argvFlag('--profile') ?? process.env.HASZNO_PROFILE ?? 'default'
try { selectProfile(profile) } catch (error) { failCli(error, 2) }
if (profile !== 'default' && (argvFlag('--admin-token') !== undefined || process.env.HASZNO_ADMIN_TOKEN ||
    argvFlag('--api-key') !== undefined || process.env.HASZNO_API_TOKEN || process.env.HASZNO_API_KEY ||
    process.env.HASZNO_BASIC || process.env.ARFUTAR_API_KEY || process.env.ARFUTAR_BASIC)) {
  failCli('Named profiles require a saved login. Remove API credential overrides first.', 2)
}
await expandSecretFlag(process.argv)

const sharedOpts = { baseUrl: argvFlag('--api-url'), apiKey: argvFlag('--api-key') }
const connection = resolveConnection(sharedOpts)
const { apiKey, basicAuth } = connection
configureCliErrors(() => program.opts().json === true, [
  apiKey, basicAuth, basicAuth && Buffer.from(basicAuth).toString('base64'), process.env['HASZNO_PASSWORD'], process.env['HASZNO_SIGNUP_PASSWORD'],
])
const client = createClient(sharedOpts)
const shopClient = createShopClient(sharedOpts)

registerCatalogCommands(program, client)
registerOperations(program, createClient(connection), connection, profile)
registerWorkflow(program, createClient({ ...connection, retry: false }), connection, profile)
registerProductsCommands(program, client, sharedOpts)
registerProposalsCommands(program, client)
registerRulesCommands(program, client)
registerOrdersCommands(program, client, { watchClient: () => createClient({ ...sharedOpts, ...resolveConnection(sharedOpts), retry: false }), httpOpts: sharedOpts })
registerCustomersCommands(program, sharedOpts)
registerMessagesCommands(program, sharedOpts)
registerCouponsCommands(program, sharedOpts)
registerCartsCommands(program, sharedOpts)
registerCampaignsCommands(program, sharedOpts)
registerWarrantyCommands(program, sharedOpts)
registerTodayCommands(program, sharedOpts)
registerStoresCommands(program, sharedOpts)
registerRestockCommands(program, sharedOpts)
registerCreditsCommands(program, sharedOpts)
registerWatchersCommands(program, sharedOpts)
registerPackCommands(program, sharedOpts)
registerStockCommands(program, sharedOpts)
registerSecurityCommands(program, sharedOpts)
registerReturnsCommands(program, sharedOpts)
registerIdeasCommands(program, client)
registerFeedsCommands(program, client)
registerAccountCommands(program, client, { httpOpts: sharedOpts })
registerSignupCommand(program, { httpOpts: sharedOpts })
registerCatalogueCommands(program, client)
registerPeersCommands(program, client)
registerBlogCommands(program, client)
registerReportCommands(program, client)
registerResearchCommands(program, client)
registerDataCommands(program, sharedOpts)
registerMailerCommands(program, sharedOpts)
registerGoogleCommands(program, sharedOpts)
registerActionsCommands(program, client)
registerShopCommands(program, shopClient)
registerJobsCommands(program, shopClient)
registerModulesCommands(program, client)
registerBookingCommands(program, client)
registerRepoCommands(program, client)
registerRestaurantCommands(program, sharedOpts)
registerSzamlazoCommands(program, sharedOpts)
registerSzamlazzhuCommands(program, sharedOpts)
registerOneletrajzCommands(program, sharedOpts)
registerVaszonCommands(program, sharedOpts, manifest.version)
registerWebshopCommands(program, sharedOpts)
registerToolCommand(program, sharedOpts)
registerDeployCommands(program, sharedOpts)
registerMailTemplatesCommands(program, sharedOpts)
registerUploadCommand(program, sharedOpts)
registerApiCommands(program, sharedOpts)
registerAdminCommands(program, sharedOpts)
registerSupplierCommands(program, sharedOpts)
registerUpdateCommands(program)
registerFeedbackCommands(program, sharedOpts)
registerPreviewCommands(program)
registerAdsCommands(program, client, manifest.version)
registerVideoCommands(program, sharedOpts)
registerMediaCommands(program, sharedOpts)
registerDocsCommands(program)
registerInitCommand(program, { httpOpts: sharedOpts })
registerCompletionCommand(program)
registerHelpCommands(program)

configureCommandErrors(program, () => Boolean(program.opts().json || process.argv.slice(2).includes('--json')))
program.on('option:fields', () => program.setOptionValue('json', true))
program.on('option:compact', () => program.setOptionValue('json', true))

function commandPath(action: Command): string[] {
  const parts: string[] = []
  let cmd: Command | null = action
  while (cmd !== null && cmd !== program) {
    parts.unshift(cmd.name())
    cmd = cmd.parent ?? null
  }
  return parts
}

const diagnostics = process.env['HASZNO_DIAGNOSTICS'] === '1'
let target: string | undefined
let parserTarget: string | undefined
if (diagnostics) {
  deferCliExit()
  const captureParserExit = (command: Command) => {
    command.exitOverride((error) => {
      if (error.code === 'commander.unknownCommand') parserTarget = 'command-not-found'
      else if (error.exitCode !== 0) parserTarget = commandPath(command).join('.') || 'invalid-command'
      throw error
    })
    command.commands.forEach(captureParserExit)
  }
  captureParserExit(program)
}

program.hook('preAction', (_owner, action) => {
  const path = commandPath(action)
  target = path.join('.')
  // Use registered command names, never argv or option values.
  setCurrentCommandPath(`cli ${path.join(' ')}`.trimEnd())
  const { fields, compact, explain } = program.opts()
  if ((program.opts().profile ?? process.env.HASZNO_PROFILE ?? 'default') !== profile) failCli('Ambiguous profile.', 2)
  if (explain) action.help()
  if (fields === undefined && !compact) return
  const names = fields === undefined ? [] : parseFields(fields)
  if (fields !== undefined && !names.length) failCli('A --fields után legalább egy mezőnevet adj meg, például: --fields id,name', 2, { json: true })
  // `ads mcp` speaks a protocol on stdout.
  if (target !== 'ads.mcp') filterStdout(names, process.stdout, compact)
})

async function run() {
  let result: ReturnType<typeof invocationResult>
  let forcedExit: number | undefined
  const updateNotice = startUpdateNotice(manifest.version)
  try {
    await program.parseAsync()
    result = commandDiagnosticOutcome(Number(process.exitCode ?? 0))
  } catch (err) {
    if (err instanceof CliExit) {
      forcedExit = err.exitCode
      result = commandDiagnosticOutcome(err.exitCode)
    } else if (diagnostics && err instanceof CommanderError) {
      forcedExit = err.exitCode
      result = err.code === 'commander.unknownCommand' ? { outcome: 'blocked', reason: 'not_available' } : invocationResult(2)
    } else {
      writeCliError(err)
      process.exitCode = 1
      result = invocationResult(1, err)
    }
  }
  const name = target ?? parserTarget
  if (name && name !== 'help') await reportCliInvocation(diagnostics, connection, name, result)
  await updateNotice()
  if (result.outcome === 'ok') starNotice(target)
  // The original action or parser requested a hard exit. Defer it just long
  // enough to report, rather than letting unrelated handles hold the CLI open.
  if (forcedExit !== undefined) process.exit(forcedExit)
}

void run()
