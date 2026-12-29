/**
 * `haszno tool`: any tool of the hosted Haszno MCP server from the terminal. The list, the inputs and what is a write come
 * from the server (tools/list), so a new tool works at once.
 *
 *   haszno tool ls [word]                                                  names and one-line descriptions
 *   haszno tool describe <name>                                            the inputs of one tool
 *   haszno tool <name> [key=value …] [--args '<json>' | @file | -] [--yes]   call it
 *
 * A tool that is not read-only runs only with --yes. Without it: its preview, when it is known to give one, or else
 * nothing is called. Only --yes ever sends confirm:true.
 */
import type { Command } from 'commander'
import { failCli, redactSecrets } from '../client/cli-error.js'
import { distance, SECRET_NAME } from '../client/did-you-mean.js'
import type { HttpOptions } from '../client/http.js'
import { type CallKind, callMcpBlocks, listMcpTools, type McpTool, McpToolError } from '../client/mcp.js'
import { apiError, writeError } from '../client/mcp-json.js'
import { answer, clean, cut, notOffered, printLines, requireLogin, table, terminalJson, wantsJson } from '../client/text.js'
import { inputsOf, printToolAnswer, takes, terminalText, toolArguments } from '../client/tool-args.js'

/**
 * Writes that change nothing without confirm:true, whatever the other arguments are; each was checked in the server's
 * code. A `confirm` input alone does not say so: haszno_set_approval_threshold, haszno_blog_save, haszno_api_call and others ask
 * for it only in some cases and write at once in the rest. A tool that is not here is not called without --yes.
 */
const PREVIEWS = new RegExp(`^haszno_(${[
  'mobile_app_(create|update)|modules_(activate|cancel|resume)|studio_generate|data_delete_collection|mail_send',
  'shop_(send_inquiry|respond_reservation|cancel_reservation|counter_offer|accept_counter|send_message|reply_inquiry|job_profile_delete|job_apply)',
  'shop_(open_chat|send_chat_message|make_chat_offer|respond_chat_offer|delete_inquiry)|reply_to_conversation',
  'booking_(delete_service|delete_resource|set_hours|publish)|fitness_check_in|restaurant_(save_dish|set_order_state)',
  'szamlazo_(issue_invoice|storno|correct_invoice|report_to_nav)',
  'szamlazzhu_(issue_document|issue_receipt|storno|record_payments|pay_incoming_invoice|delete_proforma|send_receipt)',
  'coolify_(redeploy|restart)|vercel_(redeploy|cancel)|blog_(publish|submit|unpublish)',
  'webshop_(template_(apply|delete)|design_(upload|delete)|unpublish_page|health_fix|review_comment_update)',
  'catalog_(push_to_shop|discard_import_list|delete_rule|run_rule|reprice_shop|bulk_edit_products|set_variants|set_feed_title|set_fx_protection|connect_supplier)',
  '(cancel|ship|approve|reject|forward)_order|mark_order_cod_refused|create_order_(invoice|shipping_label)|set_order_note|decide_return|moderate_review',
  '(create|delete)_coupon|update_(shop_settings|loyalty_settings|occasion)|set_shipping_rules|create_purchase_draft|ads_set_budget',
  'switch_auto_email|request_campaign_start|email_template_publish|social_(save|retry)_post|watch_competitor|watchers_(set|dismiss|request_action)',
  'store_(update_product_texts|apply_text_batch)|stock_count_(save|undo)',
  'packing_mark|labels_print|carrier_close_day|shop_security_request_repair|mailer_domain_(add|verify)',
].join('|')})$`)

const readOnly = (tool: McpTool) => tool.annotations?.readOnlyHint === true
const previews = (tool: McpTool) => takes(tool, 'confirm') && PREVIEWS.test(tool.name)
const said = (tool: McpTool) => clean(tool.description).replace(/\s+/g, ' ')
const kindText = (tool: McpTool) => (readOnly(tool) ? 'olvas' : 'módosít')

const fold = (text: string) => text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')
const wordsOf = (name: string) => fold(name).replace(/^haszno[_-]?/, '').split(/[^a-z0-9]+/).filter(Boolean)

/** The tools whose names share the most words with the typed one, a mistyped word included. */
export function nearest(typed: string, names: string[], limit = 5): string[] {
  const wanted = wordsOf(typed)
  const alike = (a: string, b: string) => a === b || distance(a, b) <= (Math.min(a.length, b.length) < 5 ? 1 : 2)
  return names.map((name) => {
    const words = wordsOf(name)
    const shared = wanted.filter((word) => word.length > 2 && words.some((other) => alike(word, other))).length
    return { name, score: (2 * shared) / (wanted.length + words.length), far: distance(wanted.join('_'), words.join('_')) }
  }).filter((each) => each.score >= 0.4 || each.far <= 2).sort((a, b) => b.score - a.score || a.far - b.far).slice(0, limit).map((each) => each.name)
}

/** Every word has to be in the name, the title or the description; hits in the name first. */
function search(tools: McpTool[], words: string[]): McpTool[] {
  const wanted = words.flatMap((word) => fold(word).split(/\s+/)).filter(Boolean)
  const inName = (tool: McpTool) => wanted.every((word) => tool.name.includes(word))
  const hits = tools.filter((tool) => { const text = fold(`${tool.name} ${tool.title ?? ''} ${tool.description ?? ''}`); return wanted.every((word) => text.includes(word)) })
  return [...hits.filter(inName), ...hits.filter((tool) => !inName(tool))]
}

/** What the user typed, for the message that nothing was called: without passwords and keys. */
const shown = (args: Record<string, unknown>) => cut(redactSecrets(JSON.stringify(args, (key, value: unknown) => (key && SECRET_NAME.test(key) ? '***' : value))), 600)

/** An answer that says itself that nothing was written. */
function isPreview(text: string | undefined): boolean {
  try {
    const body = JSON.parse(text ?? '') as { dryRun?: unknown; preview?: unknown; unchanged?: unknown } | null
    return body?.dryRun === true || body?.preview === true || body?.unchanged === true
  } catch { return false }
}

export function registerToolCommand(program: Command, opts: HttpOptions): void {
  const load = async (json: boolean): Promise<McpTool[]> => {
    requireLogin(opts, json)
    try { return await listMcpTools(opts) } catch (error) { return failCli(error, 1, { json }) }
  }

  /** The tool by its name; the haszno_ in front may be left out. */
  const find = (tools: McpTool[], typed: string, json: boolean): McpTool => {
    const found = tools.find((tool) => tool.name === typed) ?? tools.find((tool) => tool.name === `haszno_${typed}`)
    if (found) return found
    const close = nearest(typed, tools.map((tool) => tool.name))
    return failCli(`A szerver ennek a kulcsnak nem kínál ilyen eszközt: ${typed}`, 2, {
      json, code: 'unknown_tool',
      hint: `${close.length ? `Hasonló: ${close.join(', ')}. ` : ''}Keresés: haszno tool ls <szó>. A csak olvasó kulcs a módosító eszközöket nem kapja meg: haszno account me`,
    })
  }

  const tool = program.command('tool').alias('tools')
    .description('A Haszno MCP-szerver bármelyik eszköze a terminálból; ami módosít, csak --yes kapcsolóval fut')
    .argument('[név]', 'az eszköz neve (haszno tool ls), a haszno_ előtag elhagyható')
    .argument('[adat...]', 'az eszköz adatai: név=érték')
    .option('--args <json>', 'az adatok egyben: JSON-objektum, @fájl vagy - (szabványos bemenet)')
    .option('--yes', 'a módosítás megerősítése; nélküle előnézet, vagy ha az eszköz azt nem ad, nem történik semmi')
    .addHelpText('after', '\nPéldák:\n  haszno tool ls coolify\n  haszno tool describe haszno_ship_order\n  haszno tool haszno_ship_order orderId=12\n  haszno tool haszno_ship_order orderId=12 --yes')
    .action(async (name: string | undefined, pairs: string[], o: { args?: string; yes?: boolean }, cmd: Command) => {
      if (name === undefined) return cmd.help({ error: true })
      const json = wantsJson(cmd)
      const target = find(await load(json), name, json)
      let args: Record<string, unknown>
      try {
        args = toolArguments(target, o.args, pairs)
      } catch (error) {
        return failCli(error, 2, { json, hint: `Az adatai: haszno tool describe ${target.name}` })
      }
      const { confirm, ...rest } = args
      let kind: CallKind | undefined
      if (readOnly(target)) kind = 'read'
      else if (o.yes) args = takes(target, 'confirm') ? { ...rest, confirm: true } : rest
      else {
        const refuse = (why: string, hint: string) => failCli(why, 1, { json, code: 'confirmation_required', hint })
        const again = 'Ha biztosan ezt szeretnéd, futtasd újra ugyanezt a --yes kapcsolóval.'
        if (confirm !== undefined && confirm !== false) return refuse('A megerősítéshez a --yes kapcsoló kell, a confirm adat nem elég. Nem hívtuk meg az eszközt.', again)
        // dryRun is the other name of a preview.
        if (!previews(target) && !(takes(target, 'dryRun') && rest['dryRun'] === true)) {
          return refuse(`Ez az eszköz módosít, és nem biztos, hogy előbb előnézetet ad, ezért nem hívtuk meg. Ez lett volna: ${target.name} ${shown(rest)}`, `${again} Mit csinál: haszno tool describe ${target.name}`)
        }
        args = rest
        kind = 'preview'
      }
      let blocks: string[]
      try {
        blocks = await callMcpBlocks(target.name, args, opts, kind)
      } catch (error) {
        const own = apiError(notOffered(error))
        const invalid = error instanceof McpToolError && /Input validation error/.test(error.message)
        return failCli(kind ? own : writeError(own), 1, { json, ...(invalid && { hint: `Az adatai: haszno tool describe ${target.name}` }) })
      }
      printToolAnswer(blocks[0] ?? '', json)
      // Totals, paging or advice: beside the answer, so that stdout stays one JSON document.
      for (const more of blocks.slice(1)) if (more) process.stderr.write(`${terminalText(more)}\n`)
      if (kind !== 'preview') return
      if (!isPreview(blocks[0])) process.stderr.write('Figyelem: a válasz nem jelzi, hogy előnézet. Ellenőrizd olvasással, változott-e valami.\n')
      else if (!json) process.stderr.write('ELŐNÉZET, nem változott semmi. Végrehajtás: ugyanez a parancs, --yes kapcsolóval.\n')
    })

  tool.command('ls [szó...]').alias('list')
    .description('Az eszközök neve és rövid leírása; szóval csak azok, amelyekre illik')
    .action(async (words: string[], _o: object, cmd: Command) => {
      await answer(cmd, opts, async () => {
        const found = search(await listMcpTools(opts), words)
        return { tools: found.map((each) => ({ name: each.name, readOnly: readOnly(each), description: cut(said(each), 160) })), total: found.length }
      }, ({ tools }) => (tools.length ? [
        ...table(['Név', 'Mit tesz', 'Leírás'], tools.map((each) => [clean(each.name), each.readOnly ? 'olvas' : 'módosít', cut(each.description, 100)])),
        '', `${tools.length} eszköz. Az adatai: haszno tool describe <név>`,
      ] : ['Nincs ilyen eszköz. Próbáld más szóval, vagy keress feladat szerint: haszno capabilities <feladat>']))
    })

  tool.command('describe <név>')
    .description('Egy eszköz leírása és az adatai')
    .action(async (name: string, _o: object, cmd: Command) => {
      const json = wantsJson(cmd)
      const found = find(await load(json), name, json)
      if (json) {
        process.stdout.write(terminalJson({ name: found.name, title: found.title, description: found.description, readOnly: readOnly(found), previewsWithoutYes: previews(found), inputSchema: found.inputSchema }, 2) + '\n')
        return
      }
      const inputs = inputsOf(found).filter((input) => input.name !== 'confirm')
      const example = inputs.filter((input) => input.required).map((input) => ` ${clean(input.name)}=…`).join('')
      printLines([
        `${clean(found.name)} (${kindText(found)})`, '', said(found), '',
        ...(inputs.length ? ['Adatok:', ...inputs.map((input) => `  ${clean(input.name)} (${clean(input.type)}${input.required ? ', kötelező' : ''})${input.description ? `: ${clean(input.description)}` : ''}`)] : ['Nem kér adatot.']),
        '', `Futtatás: haszno tool ${clean(found.name)}${example}${readOnly(found) ? '' : ' --yes'}`,
        ...(readOnly(found) ? [] : [previews(found) ? 'A --yes nélkül csak előnézetet ad.' : 'A --yes nélkül nem hívjuk meg.']),
      ])
    })
}
