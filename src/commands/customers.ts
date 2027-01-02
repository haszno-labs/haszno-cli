import type { Command } from 'commander'
import { CodedError } from '../client/error.js'
import type { HttpOptions } from '../client/http.js'
import { callMcpBlocks, listMcpTools } from '../client/mcp.js'
import { apiError, writeError } from '../client/mcp-json.js'
import { answer, clean } from '../client/text.js'
import { takes, toolArguments } from '../client/tool-args.js'

// Contact details can also occur in nested cart data and in the message itself.
function visible(value: unknown, contact: boolean): unknown {
  if (Array.isArray(value)) return value.map(item => visible(item, contact))
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value)
      .filter(([key]) => contact || !/e[-_ ]?mail|phone|mobile|telefon|^tel$/i.test(key))
      .map(([key, item]) => [clean(key), visible(item, contact)]))
  }
  if (typeof value !== 'string') return value
  const text = clean(value)
  return contact ? text : text.replace(/[^\s@]{1,128}@[^\s@]+|(?!\d{4}-\d\d-\d\d)\+?\b\d(?:[ ()./-]{0,3}\d){8,14}\b/g, '***')
}

function lines(value: unknown): string[] {
  if (Array.isArray(value)) return value.length ? value.flatMap(lines) : ['Nincs találat.']
  if (!value || typeof value !== 'object') return [String(value ?? '–')]
  return [Object.entries(value).map(([key, item]) => key + ': ' + lines(item).join('\n')).join(' | ')]
}

export function shopAction(group: Command, opts: HttpOptions, verb: string, description: string, name: string, ids: string[] = []) {
  const write = !['list', 'show'].includes(verb)
  const cmd = group.command(verb).description(description)
    .option('--show-contact', 'E-mail-címek és telefonszámok megjelenítése')
    .option('--args <json>', 'További adatok JSON-objektumként, @fájlból vagy - segítségével a szabványos bemenetről')
    .addHelpText('after', '\nMezők és típusok: haszno tool describe ' + name)
  if (ids.length) cmd.argument('<id>', 'Azonosító')
  if (verb === 'reply') cmd.requiredOption('--text <szöveg>', 'A válasz szövege')
  if (write) cmd.option('--yes', 'Végrehajtás, nélküle csak előnézet')
  cmd.argument('[adat...]', 'Szűrők vagy adatok név=érték alakban')
  cmd.action(async (...values) => {
    const { args, yes, showContact, text } = cmd.opts()
    await answer(cmd, opts, async () => {
      const tool = (await listMcpTools(opts)).find(t => t.name === name)
      if (!tool) throw new CodedError('A modul nem érhető el. Ellenőrizd a modul állapotát és a jogosultságokat.', 'not_available')
      const pairs: string[] = values[ids.length ? 1 : 0]
      const input = toolArguments(tool, args, pairs)
      delete input.confirm
      const set = (keys: string[], raw: string) => {
        const key = keys.find(k => takes(tool, k))
        if (!key || !raw.trim() || Object.hasOwn(input, key)) throw new Error('Hiányzó vagy ismételt adat. Súgó: haszno tool describe ' + name)
        Object.assign(input, toolArguments(tool, undefined, [key + '=' + raw]))
      }
      if (ids.length) set(ids, values[0])
      if (verb === 'reply') set(['message', 'text', 'body', 'content', 'reply'], text)
      if (write && !yes) return visible({ preview: true, tool: name, input }, showContact)
      if (write && takes(tool, 'confirm')) input.confirm = true
      try {
        const [raw = ''] = await callMcpBlocks(name, input, opts, write ? undefined : 'read')
        let data: unknown
        try { data = JSON.parse(raw) } catch { data = { text: raw } }
        return visible(data, showContact)
      } catch (error) {
        throw write ? writeError(apiError(error)) : apiError(error)
      }
    }, data => write && !yes ? ['Előnézet. Végrehajtás: --yes', ...lines(data)] : lines(data))
  })
}

export function registerCustomersCommands(program: Command, opts: HttpOptions) {
  const group = program.command('customers').description('Vásárlók')
  shopAction(group, opts, 'list', 'Vásárlók listázása', 'haszno_list_customers')
  shopAction(group, opts, 'show', 'Részletek megjelenítése', 'haszno_get_customer', ['customerId', 'id', 'email'])
}
