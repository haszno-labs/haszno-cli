/**
 * `haszno data shop-report <domain>`: one webshop in the market, from the hosted tool haszno_market_shop_report.
 * Without --yes only its price is asked for, which is free. With --yes it is called once: a second call may charge again.
 */
import type { Command } from 'commander'
import { failCli } from '../client/cli-error.js'
import type { HttpOptions } from '../client/http.js'
import { mcpJson, writeError } from '../client/mcp-json.js'
import { answer, clean, notOffered, table, wantsJson } from '../client/text.js'

const TOOL = 'haszno_market_shop_report'
const SECTIONS: Record<string, string> = {
  prices: 'Árak a piachoz képest', habits: 'Árazási szokás', sales: 'Akciók', openings: 'Hol nyerhet most', rivals: 'Valódi versenytársak', range: 'Kínálat',
  delivery: 'Szállítás', returns: 'Visszaküldés', ratings: 'Értékelések', mentions: 'Említések', traffic: 'Forgalom (becslés)', technology: 'Platform és eszközök',
}

interface Credits { charged?: number; free_left_today?: number; balance?: number }
interface Estimate { domain: string; sections: Record<string, { credits: number }>; credits_at_most: number; balance?: number; free_left_today?: number }
interface Report {
  domain: string; sections: Record<string, { source?: string; credits?: unknown; data: unknown; code?: string }>
  credits?: Credits; missing?: string[]; stopped?: { code?: string; error?: string; help_url?: string; not_asked?: string[] }
}

const nameOf = (section: string) => SECTIONS[section] ?? clean(section)
const left = ({ free_left_today: free, balance }: Credits) =>
  [free === undefined ? '' : `ma még ingyenes: ${free}`, balance === undefined ? '' : `egyenleg: ${balance}`].filter(Boolean).join(', ')

function estimateLines(e: Estimate, command: string): string[] {
  const have = left(e)
  return [
    `${clean(e.domain)}: a piaci kép ára`, '',
    ...table(['rész', 'kredit'], Object.entries(e.sections).map(([section, { credits }]) => [nameOf(section), String(credits)])), '',
    `Legfeljebb ${e.credits_at_most} kredit${have && ` (${have})`}. Még semmit nem vontunk le.`, `Lekérés: ${command}`,
  ]
}

function reportLines(r: Report, format: (data: unknown) => string): string[] {
  const lines = [`${clean(r.domain)} a piacon`]
  for (const [section, { data, source }] of Object.entries(r.sections)) {
    if (data !== null && data !== undefined) lines.push('', `== ${nameOf(section)} ==`, format(data), ...(source ? [`Forrás: ${clean(source)}`] : []))
  }
  const missing = (r.missing ?? []).filter((section) => !r.stopped?.not_asked?.includes(section))
  if (missing.length) lines.push('', `Erről nincs adatunk: ${missing.map(nameOf).join(', ')}`)
  if (r.stopped) {
    lines.push('', `Félbemaradt: ${clean(r.stopped.error ?? r.stopped.code)}`)
    if (r.stopped.not_asked?.length) lines.push(`Nem kértük le: ${r.stopped.not_asked.map(nameOf).join(', ')}`)
    if (r.stopped.help_url) lines.push(clean(r.stopped.help_url))
  }
  if (r.credits) {
    const have = left(r.credits)
    lines.push('', `Levont kredit: ${r.credits.charged ?? 'ismeretlen'}${have && ` (${have})`}`)
  }
  return lines
}

/** `format`: how `haszno data` prints any answer. */
export function registerShopReport(group: Command, opts: HttpOptions, format: (data: unknown) => string): void {
  group.command('shop-report').argument('<domain>')
    .description('Egy webshop a piacon egyben: árak, akciók, versenytársak, kínálat, szállítás, értékelések, forgalom (--yes nélkül csak az árát írja ki)')
    .option('--sections <lista>', `csak ezek a részek, vesszővel: ${Object.keys(SECTIONS).join(', ')}`)
    .option('--yes', 'lekéri, és levonja a krediteket')
    .action(async (typed: string, options: { sections?: string; yes?: boolean }, cmd: Command) => {
      const json = wantsJson(cmd)
      if (cmd.optsWithGlobals<{ csv?: boolean }>().csv) failCli('A shop-report több listából áll, CSV-ben nem kérhető.', 2, { json, code: 'invalid_option' })
      const domain = typed.trim()
      if (!domain) failCli('Adj meg egy domaint, például: pelda.hu', 2, { json, code: 'invalid_option' })
      const sections = options.sections === undefined ? undefined : [...new Set(options.sections.split(',').map((s) => s.trim()).filter(Boolean))]
      const wrong = sections?.filter((s) => !Object.hasOwn(SECTIONS, s)) ?? []
      if (wrong.length || sections?.length === 0) {
        failCli(`Ismeretlen rész: ${wrong.join(', ') || '(üres)'}. Választható: ${Object.keys(SECTIONS).join(', ')}`, 2, { json, code: 'invalid_option' })
      }
      const args = { domain, ...(sections && { sections }) }
      if (!options.yes) {
        const command = `haszno data shop-report ${domain}${sections ? ` --sections ${sections.join(',')}` : ''} --yes`
        return answer(cmd, opts, () => mcpJson<Estimate>(TOOL, { ...args, estimate: true }, opts, 'read'), (e) => estimateLines(e, command))
      }
      return answer(cmd, opts, () => mcpJson<Report>(TOOL, args, opts).catch((error) => { throw writeError(notOffered(error)) }), (r) => reportLines(r, format))
    })
}
