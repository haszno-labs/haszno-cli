/**
 * CLI commands — the shop's own HTML and CSS designs („saját dizájnok”) for its webshop pages, on /api/webshop/designs.
 * Not the ready looks and templates of Haszno: those are `haszno webshop designs`.
 *
 *   haszno webshop own-designs [list]                              the designs, and the pages that show each
 *   haszno webshop own-designs get <id> [--design-version n] [--html <file>] [--css <file>]
 *   haszno webshop own-designs upload <file.html> [--css <file>] [--name n] [--yes]          a new one
 *   haszno webshop own-designs upload <file.html> --id <id> --base-version n [--yes]         its next version
 *   haszno webshop own-designs delete <id> [--yes]
 *
 * An upload is cleaned on the server; the preview says what would be taken out. A design shows nowhere until a page of
 * the draft has it, and visitors see it once the owner publishes that page. (`--version` would print the version of the CLI.)
 *
 * Exit codes: 0 success or preview, 1 server error, 2 bad input.
 */
import { writeFileSync } from 'node:fs'
import { basename } from 'node:path'
import type { Command } from 'commander'
import { failCli } from '../client/cli-error.js'
import { shellQuote } from '../client/did-you-mean.js'
import { del, get, type HttpOptions, post, put } from '../client/http.js'
import { parseWhole } from '../client/numbers.js'
import { answer, clean, cut, refuseExtraWords, table, wantsJson } from '../client/text.js'
import { localTimeOf } from '../client/time.js'
import { readLocalFile } from './upload.js'

interface Use { webshopId: number; webshop: string; where: 'draft' | 'published'; page: string; version: number }
interface Row { id: number; name: string; version: number; bytes: number; updatedAt: string; usedOn: Use[] }
interface One { id: number; name: string; latestVersion: number; version: number; html: string; css: string; bytes: number; versions: number[]; usedOn: Use[] }
interface Removed { kind: string; what: string; count: number }
interface Cleaned { name: string; bytes: number; removed: Removed[]; removedMore?: number; usedOn?: Use[] }
interface Preview extends Cleaned { dryRun: true; before?: { name: string; version: number; bytes: number } }
interface Saved extends Cleaned { id: number; version: number }

const PATH = '/api/webshop/designs'
const MAX_BYTES = 512 * 1024
const MAX_NAME = 120
const TOO_BIG = 'A HTML és a CSS együtt legfeljebb 512 KiB lehet. A képeket töltsd fel külön: haszno upload <kép>'
const KINDS: Record<string, string> = { element: 'elem', attribute: 'attribútum', link: 'link', image: 'kép', css: 'CSS' }

const kb = (bytes: number) => bytes < 1024 ? `${bytes} bájt` : `${(bytes / 1024).toLocaleString('hu-HU', { maximumFractionDigits: 1 })} KiB`
const useOf = (u: Use) => `${clean(u.webshop)} / ${u.page === 'home' ? 'főoldal' : clean(u.page)} (${u.version}. verzió, ${u.where === 'published' ? 'közzétéve' : 'vázlat'})`

/** What the removals mean for the look: a list of names alone does not say it. */
function removedLines({ removed, removedMore }: Cleaned): string[] {
  if (!removed.length) return ['A tisztítás semmit nem vett ki belőle.']
  const has = (kind: string, what = /./) => removed.some((r) => r.kind === kind && what.test(r.what))
  const notes = [
    has('element', /^script/) && 'JavaScript nem fut benne: amit az épített fel vagy jelenített volna meg, hiányzik. A kész állapotot írd a HTML-be, mozgatni CSS-sel lehet.',
    has('element', /^link/) && 'Külső stíluslap és webes betűtípus nem töltődik be: a kész CSS-t add meg, rendszerbetűkkel.',
    has('element', /^(?:form|input|select|textarea)/) && 'Űrlap nem működik benne: tedd mellé a webshop saját űrlapját.',
    has('image') && 'Csak a haszno.com képei és a beágyazott képek maradnak: előbb töltsd fel (haszno upload <kép>), és a kapott címet írd be.',
    has('link') && 'A link http(s), /oldal, mailto: vagy tel: lehet.',
  ].filter((note) => typeof note === 'string')
  return [
    'Ami kikerül belőle:', ...removed.map((r) => `  ${KINDS[r.kind] ?? clean(r.kind)}: ${cut(clean(r.what), 100)}${r.count > 1 ? ` (${r.count}×)` : ''}`),
    ...(removedMore ? [`  … és még ${removedMore}`] : []), ...notes.map((note) => `! ${note}`),
  ]
}

export function registerWebshopOwnDesignsCommands(webshop: Command, opts: HttpOptions): void {
  const positive = (text: string, what: string, json: boolean): number => {
    const n = parseWhole(text)
    if (!(n >= 1 && Number.isSafeInteger(n))) failCli(`Érvénytelen ${what}: "${text}". Pozitív egész számot adj meg.`, 2, { json })
    return n
  }
  const textOf = (path: string, max: number, json: boolean): { text: string; bytes: number } => {
    const bytes = readLocalFile(path, max, TOO_BIG, json)
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      if (!text.includes('\0')) return { text, bytes: bytes.length }
    } catch { /* said below */ }
    return failCli(`Nem UTF-8 kódolású szöveg: ${path}`, 2, { json })
  }

  const designs = webshop.command('own-designs').alias('sajat-dizajnok')
    .description('Saját dizájnok: a te HTML- és CSS-fájljaid a webshopod oldalaira (a Haszno kész dizájnjai: haszno webshop designs)')

  designs.command('list', { isDefault: true })
    .description('A feltöltött dizájnok, és hogy melyik oldalon látszanak (ez fut a puszta haszno webshop own-designs parancsra is)')
    .action(async (_o: object, cmd: Command) => {
      refuseExtraWords(cmd)
      await answer(cmd, opts, () => get<{ designs: Row[]; max: number }>(PATH, opts), ({ designs: rows, max }) => (rows.length ? [
        ...table(['ID', 'Név', 'Verzió', 'Méret', 'Módosítva', 'Hol látszik'], rows.map((d) => [
          String(d.id), cut(clean(d.name), 40), String(d.version), kb(d.bytes), localTimeOf(d.updatedAt), d.usedOn.map(useOf).join('; ') || 'sehol',
        ])), `${rows.length} / ${max} saját dizájn`, '', `Egy dizájn: haszno webshop own-designs get ${rows[0]!.id}`,
      ] : ['Még nincs saját dizájnod. Feltöltés: haszno webshop own-designs upload <fájl.html>', 'A Haszno kész dizájnjai: haszno webshop designs']))
    })

  designs.command('get <id>')
    .description('Egy saját dizájn: verziói, és hol látszik. A kódja: --html <fájl>, --css <fájl> vagy --json')
    .option('--design-version <n>', 'egy korábbi verzió; nélküle a legújabb')
    .option('--html <fájl>', 'a HTML mentése ebbe a fájlba')
    .option('--css <fájl>', 'a CSS mentése ebbe a fájlba')
    .action(async (text: string, o: { designVersion?: string; html?: string; css?: string }, cmd: Command) => {
      const json = wantsJson(cmd)
      const id = positive(text, 'azonosító', json)
      const version = o.designVersion === undefined ? undefined : positive(o.designVersion, '--design-version érték', json)
      await answer(cmd, opts, async () => {
        const design = await get<One>(`${PATH}/${id}${version === undefined ? '' : `?version=${version}`}`, opts)
        if (o.html !== undefined) writeFileSync(o.html, design.html)
        if (o.css !== undefined) writeFileSync(o.css, design.css)
        return design
      }, (d) => [
        `#${d.id}  ${clean(d.name)}  (${d.version}. verzió${d.version === d.latestVersion ? '' : `, a legújabb a ${d.latestVersion}.`}, ${kb(d.bytes)})`,
        `Megőrzött verziók: ${d.versions.join(', ')}`, ...(d.usedOn.length ? ['Itt látszik:', ...d.usedOn.map((u) => `  ${useOf(u)}`)] : ['Egyik oldalon sem látszik.']),
        ...(o.html === undefined ? [] : [`HTML: ${o.html}`]), ...(o.css === undefined ? [] : [`CSS: ${o.css}${d.css ? '' : ' (üres)'}`]),
        '', `Új verzió: haszno webshop own-designs upload <fájl.html> --id ${d.id} --base-version ${d.latestVersion}`,
      ])
    })

  designs.command('upload <fájl.html>')
    .description('Egy HTML-fájl feltöltése saját dizájnként. Alapból csak előnézet: mit venne ki belőle a szerver; mentés: --yes')
    .option('--css <fájl>', 'külön CSS-fájl (a HTML <style> elemei is számítanak)')
    .option('--name <név>', 'a dizájn neve; nélküle a fájl neve')
    .option('--id <id>', 'ennek a dizájnnak az új verziója lesz')
    .option('--base-version <n>', 'a dizájn legújabb verziója, amelyet láttál; az --id mellé kötelező')
    .option('--yes', 'mentés')
    .addHelpText('after', '\nJavaScript, külső stíluslap, webes betűtípus és űrlap nem marad benne. Képek: előbb haszno upload <kép>, és a kapott cím.\nMentés után még egyik oldalon sincs kint: haszno webshop batch teszi a vázlatba, és a tulajdonos teszi közzé.')
    .action(async (path: string, o: { css?: string; name?: string; id?: string; baseVersion?: string; yes?: boolean }, cmd: Command) => {
      const json = wantsJson(cmd)
      const id = o.id === undefined ? undefined : positive(o.id, '--id érték', json)
      const baseVersion = o.baseVersion === undefined ? undefined : positive(o.baseVersion, '--base-version érték', json)
      if (id !== undefined && baseVersion === undefined) failCli('Meglévő dizájnhoz add meg azt a verziót is, amelyet láttál: --base-version <n>', 2, { json, hint: `A mostani: haszno webshop own-designs get ${id}` })
      if (id === undefined && baseVersion !== undefined) failCli('A --base-version az --id mellé való.', 2, { json })
      if (!/\.html?$/i.test(path)) failCli('HTML-fájlt adj meg (.html). Kép feltöltése: haszno upload <kép>', 2, { json })
      const name = o.name === undefined ? id === undefined ? basename(path).replace(/\.html?$/i, '').trim() || 'Saját dizájn' : undefined : o.name.trim()
      if (name !== undefined && (!name || name.length > MAX_NAME)) failCli(`A dizájn neve 1–${MAX_NAME} karakter lehet (--name).`, 2, { json })
      const html = textOf(path, MAX_BYTES, json)
      const css = o.css === undefined ? undefined : textOf(o.css, MAX_BYTES - html.bytes, json)
      const body = { ...(name !== undefined && { name }), html: html.text, ...(css && { css: css.text }), ...(id !== undefined && { expectedVersion: baseVersion }) }
      const slow: HttpOptions = { ...opts, timeoutMs: opts.timeoutMs ?? 60_000, ...(!o.yes && { changesNothing: true }) }
      const send = <T>(more: object) => (id === undefined ? post<T>(PATH, { ...body, ...more }, slow) : put<T>(`${PATH}/${id}`, { ...body, ...more }, slow))
      if (!o.yes) {
        return answer(cmd, opts, () => send<Preview>({ dryRun: true }), (r) => [
          'ELŐNÉZET, nem mentettünk semmit.', '', r.before ? `#${id} „${clean(r.name)}”: ${r.before.version}. verzió (${kb(r.before.bytes)}) → ${r.before.version + 1}. verzió (${kb(r.bytes)})` : `Új dizájn: „${clean(r.name)}”, ${kb(r.bytes)}`,
          ...removedLines(r), '', 'Mentés: futtasd újra ugyanezt, és tedd hozzá: --yes',
        ])
      }
      await answer(cmd, opts, async () => {
        const got = await send<Saved>({})
        if (!Number.isSafeInteger(got?.id) || !Number.isSafeInteger(got.version)) throw new Error('A szerver nem erősítette meg a mentést. Nézd meg: haszno webshop own-designs')
        return got
      }, (d) => {
        const ops = [{ op: 'add_widget', page: 'home', widget: { type: 'design', designId: d.id, version: d.version, title: clean(d.name), alt: 'Írd ide, mit mutat a blokk' } }]
        return [
          `Elmentve: #${d.id} „${clean(d.name)}”, ${d.version}. verzió (${kb(d.bytes)}).`, ...removedLines(d), '',
          ...(d.usedOn?.length ? ['Ezek az oldalak továbbra is azt a verziót mutatják, amelyik rajtuk van:', ...d.usedOn.map((u) => `  ${useOf(u)}`), 'Cseréje a vázlatban: haszno webshop batch, update_widget művelet az új version értékkel.']
            : ['Még egyik oldalon sem látszik. A vázlatba így kerül (a page és az alt a tiéd):', `  haszno webshop batch --ops ${shellQuote(JSON.stringify(ops))}`]),
          'A vásárlók akkor látják, ha a tulajdonos közzéteszi a vázlatot.',
        ]
      })
    })

  designs.command('delete <id>')
    .description('Egy saját dizájn törlése; amelyik egy oldalon látszik, nem törölhető. Alapból csak előnézet; törlés: --yes')
    .option('--yes', 'törlés')
    .action(async (text: string, o: { yes?: boolean }, cmd: Command) => {
      const id = positive(text, 'azonosító', wantsJson(cmd))
      if (o.yes) return answer(cmd, opts, () => del<{ deleted: boolean; name: string }>(`${PATH}/${id}`, opts), (gone) => [`Törölve: #${id} „${clean(gone.name)}”.`])
      await answer(cmd, opts, async () => {
        const { name, versions, usedOn } = await get<One>(`${PATH}/${id}`, opts)
        return { dryRun: true, id, name, versions, usedOn }
      }, (d) => [
        'ELŐNÉZET, nem töröltünk semmit.', '', `#${d.id} „${clean(d.name)}”, ${d.versions.length} megőrzött verzió`,
        ...(d.usedOn.length ? ['Most nem törölhető, mert itt látszik:', ...d.usedOn.map((u) => `  ${useOf(u)}`), 'Előbb vedd le ezekről az oldalakról.'] : ['', `Törlés: haszno webshop own-designs delete ${d.id} --yes`]),
      ])
    })
}
