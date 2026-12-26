/**
 * haszno stores texts bulk — rewritten texts of up to 50 products of one store, approved as one.
 *
 *   preview <storeId> <file|->         checks every product and stores the preview; the shop does not change
 *   save <storeId> <operationId>       shows the stored preview; with --yes it saves exactly those texts
 *   status <storeId> <operationId>     what was saved, product by product
 *   undo <storeId> <operationId>       a new preview that puts the replaced texts back
 *
 * The operationId stands for exactly the previewed texts. The server saves each product once however often the save is
 * asked for, so a lost answer is simply asked again.
 * A long answer comes with shortened descriptions (`cutTexts`). They are read one by one, because nobody can approve a
 * text that they did not see; what could not be read is marked `incomplete` and ends a preview with exit code 1.
 *
 * Exit codes: 0 everything saved, or a preview with something to save; 1 something was left out or an error; 2 bad input.
 */
import { readFileSync } from 'node:fs'
import type { Command } from 'commander'
import { failCli, writeCliError } from '../client/cli-error.js'
import { CodedError, HasznoApiError, NetworkError } from '../client/error.js'
import type { HttpOptions } from '../client/http.js'
import { answer, clean, cut, wantsJson } from '../client/text.js'

const MAX_ITEMS = 50
/** The server takes about this much in one call. */
const MAX_BYTES = 900_000
const LIMITS = { description: 50_000, seoTitle: 200, seoDescription: 500 } as const
type Field = keyof typeof LIMITS
const FIELDS = Object.keys(LIMITS) as Field[]
const FIELD: Record<string, string> = { description: 'Leírás', seoTitle: 'SEO-cím', seoDescription: 'Meta leírás' }
/** One call saves for about 30 seconds, and a slow store may take longer to finish its last product. */
const CALL_MS = 130_000
const MAX_LOST = 3
/** Another run's lock ends after about two minutes. */
const MAX_WAITS = 30
const MAX_CALLS = 100
const READS_AT_ONCE = 4

type Item = { productId: number; textsVersion: string } & Partial<Record<Field, string | null>>
interface Problem { productId: number; title?: string; code: string; error?: string }
interface Batch {
  operationId: string | null; undoOf?: string | null; status: string; expiresAt?: string
  total: number; saved?: number; refused?: number; left?: number; savesLeftThisHour?: number
  items: { productId: number; title: string; status: string; code?: string; error?: string; undoable?: boolean; changes?: Record<string, { before: string | null; after: string | null }> }[]
  problems?: Problem[]
  /** Products whose description is shortened here. */
  cutTexts?: number[]
  /** Set by the CLI: the texts of `cutTexts` could not be read whole. */
  incomplete?: true
  stopped?: { code: string; message: string }
}

const WHY: Record<string, string> = {
  changed: 'megváltozott a boltban, mióta beolvastad: olvasd be újra (haszno stores texts show)', unchanged: 'a boltban már ez a szöveg van',
  unsafe_html: 'nem engedélyezett HTML van benne', plain_text_only: 'ennél a terméknél csak egyszerű szöveg menthető, HTML nem',
  page_builder: 'a leírást az Elementor jeleníti meg, ott lehet átírni', no_seo_plugin: 'a boltban nincs támogatott SEO-bővítmény',
  no_write_scope: 'a bolt kulcsa nem írhat termékeket', store_read_only: 'a bolt kulcsa nem írhat termékeket', batch_too_large: 'már nem fért bele: küldd új előnézetben',
  not_found: 'nincs ilyen termék ebben a boltban', nothing_to_save: 'nincs hozzá új szöveg', save_alone: 'ezt egyesével mentsd (haszno stores texts save)',
  not_undoable: 'a lecserélt szöveg innen nem állítható vissza', not_read_in_time: 'a bolt lassan válaszolt: küldd új előnézetben', too_many_reads: 'túl sok kérés ment a boltnak: próbáld később',
  failed: 'most nem sikerült: próbáld újra',
}
const STOPPED: Record<string, string> = {
  time: 'Egy hívás ideje lejárt.', hourly_limit: 'A bolt óránkénti mentési kerete betelt. A többi legfeljebb egy óra múlva menthető.',
  store_unavailable: 'A bolt többször nem válaszolt megfelelően. Próbáld később.', store_read_only: 'A bolt kulcsa nem írhat termékeket: előbb adj neki írási jogot a boltban.',
}
const STATUS: Record<string, string> = { saved: 'mentve', refused: 'elutasítva', failed: 'nem sikerült', waiting: 'vár' }
const BATCH: Record<string, string> = {
  preview: 'előnézet, még nincs mentve', applied: 'befejeződött', partial: 'részben kész', running: 'a mentés még tart', expired: 'lejárt', nothing_to_save: 'nincs mit menteni',
}
const reason = ({ code, error }: { code?: string; error?: string }) => (code && WHY[code]) || clean(error) || clean(code)

const ids = (values: number[]) => values.join(', ')

/** The items of the file, or a clear refusal before anything is sent. */
export function parseItems(source: string, json: boolean): Item[] {
  const refuse = (message: string): never => failCli(message, 2, { json, hint: 'Példa: [{"productId":17,"textsVersion":"…","seoTitle":"…"}]. A textsVersion innen jön: haszno stores texts show <storeId> <productId> --json' })
  let text: string
  try {
    text = readFileSync(source === '-' ? 0 : source, 'utf8').replace(/^\uFEFF/, '')
  } catch {
    return refuse(`Nem olvasható: ${source === '-' ? 'szabványos bemenet' : source}`)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return refuse('A fájl nem érvényes JSON.')
  }
  const items: unknown = Array.isArray(parsed) ? parsed : (parsed as { items?: unknown } | null)?.items
  if (!Array.isArray(items) || !items.length || items.length > MAX_ITEMS) return refuse(`A fájlban 1–${MAX_ITEMS} termék lehet egy listában (vagy egy "items" mezőben).`)
  const seen = new Set<number>()
  items.forEach((item: unknown, i) => {
    const at = `A(z) ${i + 1}. termék`
    if (!item || typeof item !== 'object' || Array.isArray(item)) refuse(`${at} nem objektum.`)
    const row = item as Record<string, unknown>
    const id = row['productId']
    if (!Number.isInteger(id) || (id as number) < 1 || (id as number) > 2_147_483_647) refuse(`${at}: a productId pozitív egész szám legyen.`)
    if (seen.has(id as number)) refuse(`${at}: a(z) ${id} productId kétszer szerepel.`)
    seen.add(id as number)
    if (typeof row['textsVersion'] !== 'string' || !row['textsVersion'] || row['textsVersion'].length > 64) refuse(`${at} (${id}): hiányzik vagy hibás a textsVersion. Ez védi a közben megváltozott szöveget.`)
    const unknown = Object.keys(row).filter((key) => !['productId', 'textsVersion', ...FIELDS].includes(key))
    if (unknown.length) refuse(`${at} (${id}): ismeretlen mező: ${unknown.join(', ')}. Használható: ${FIELDS.join(', ')}.`)
    const given = FIELDS.filter((field) => row[field] !== undefined)
    if (!given.length) refuse(`${at} (${id}): nincs új szöveg. Adj meg legalább egyet: ${FIELDS.join(', ')}.`)
    for (const field of given) {
      const value = row[field]
      if (value === null && field !== 'description') continue
      if (typeof value !== 'string' || !value.trim()) refuse(`${at} (${id}): a ${field} üres vagy nem szöveg.${field === 'description' ? '' : ' Törléshez null kell.'}`)
      if ((value as string).length > LIMITS[field]) refuse(`${at} (${id}): a ${field} túl hosszú (legfeljebb ${LIMITS[field]} karakter).`)
    }
  })
  if (Buffer.byteLength(JSON.stringify(items)) > MAX_BYTES) refuse('Túl sok szöveg egy csomagban (legfeljebb kb. 900 KB). Bontsd több fájlra.')
  return items as Item[]
}

const shown = (text: string | null, max: number) => cut((text ?? '').split(/\r?\n/).map(clean).join(' ').trim() || '(üres)', max)

/** Something of it can still be saved, so the owner may be about to say yes. */
const approvable = (batch: Batch) => ['preview', 'partial', 'running'].includes(batch.status)

function previewLines(batch: Batch, store: number): string[] {
  const { operationId, items, problems = [], savesLeftThisHour: room } = batch
  const pending = batch.status === 'preview'
  const cutOnes = new Set(batch.cutTexts)
  const lines = [
    pending || !operationId ? 'ELŐNÉZET, nem mentettünk semmit.' : `Állapot: ${BATCH[batch.status] ?? clean(batch.status)}`, '',
    ...items.flatMap((item) => [
      `#${item.productId}  ${clean(item.title)}${item.status === 'waiting' ? '' : `  [${STATUS[item.status] ?? clean(item.status)}]`}`,
      ...Object.entries(item.changes ?? {}).flatMap(([field, { before, after }]) => [
        // The length of a shortened text would pass for the real one.
        `  ${FIELD[field] ?? clean(field)} (${field === 'description' && cutOnes.has(item.productId) ? 'CSAK AZ ELEJE, a teljes szöveget nem sikerült beolvasni' : `${after?.length ?? 0} karakter`})`, `    Most: ${shown(before, 200)}`, `    Új:   ${shown(after, 400)}`,
      ]),
      ...(item.undoable === false ? ['  Figyelem: a mostani leírás később nem állítható vissza a Hasznóból. Mentsd el előtte.'] : []), '',
    ]),
    ...(problems.length ? [`Kimaradt ${problems.length} termék:`, ...problems.map((p) => `  #${p.productId}  ${clean(p.title)}${p.title ? ': ' : ''}${reason(p)}`), ''] : []),
  ]
  if (!operationId) return [...lines, 'Nincs mit menteni.']
  if (cutOnes.size) {
    return [
      ...lines, `Nem látszik a teljes leírás ennél: ${ids([...cutOnes])}.`,
      ...(approvable(batch) ? [`Így ne hagyd jóvá: a mentés a teljes szöveget írná a boltba. Nézd meg újra: haszno stores texts bulk save ${store} ${clean(operationId)}`] : []),
    ]
  }
  return [
    ...lines, 'A teljes szövegek: --json',
    ...(pending && room !== undefined && room < batch.total ? [`Ebben az órában még ${room} termék menthető, az előnézetben ${batch.total} van. A többi később menthető ugyanezzel a paranccsal.`] : []),
    ...(pending ? [`Mentés az élő boltba (24 óráig érvényes): haszno stores texts bulk save ${store} ${clean(operationId)} --yes`] : []),
  ]
}

function resultLines(batch: Batch, store: number): string[] {
  const { total, saved = 0, refused = 0, left = 0 } = batch
  const id = clean(batch.operationId)
  const open = batch.items.filter((item) => item.status !== 'saved')
  const waiting = open.filter((item) => item.status === 'waiting').map((item) => item.productId)
  return [
    `Állapot: ${BATCH[batch.status] ?? clean(batch.status)}. Mentve: ${saved}/${total}${refused ? `, elutasítva: ${refused}` : ''}${left ? `, hátravan: ${left}` : ''}`,
    ...open.filter((item) => item.status !== 'waiting').map((item) => `  #${item.productId}  ${clean(item.title)}: ${STATUS[item.status] ?? clean(item.status)}, ${reason(item)}`),
    ...(waiting.length ? [`  Még vár: ${ids(waiting)}`] : []),
    ...(batch.stopped ? [STOPPED[batch.stopped.code] ?? clean(batch.stopped.message)] : []),
    ...(left && batch.status !== 'expired' ? [`Folytatás (biztonságosan ismételhető, egy terméket sem ment kétszer): haszno stores texts bulk save ${store} ${id} --yes`] : []),
    ...(saved ? [`Visszaállítás előnézettel: haszno stores texts bulk undo ${store} ${id}`] : []),
  ]
}

/** An answer that never came, or a server fault: the save may have run, and asking again is safe. */
const lost = (error: unknown) => error instanceof NetworkError || (error instanceof CodedError && error.code === 'invalid_response') || (error instanceof HasznoApiError && error.status >= 500)
  || (error instanceof Error && error.cause !== undefined)

export interface BulkTools {
  tool: <T>(name: string, args: Record<string, unknown>, opts: HttpOptions) => Promise<T>
  idOf: (value: string, name: string, json: boolean) => number
}

export function registerBulkTexts(texts: Command, opts: HttpOptions, { tool, idOf }: BulkTools): void {
  const pause = (steps: number) => new Promise((resolve) => setTimeout(resolve, (opts.retryDelayMs ?? 500) * steps))
  const slow: HttpOptions = { timeoutMs: CALL_MS, ...opts }

  const operation = (value: string, json: boolean): string => {
    const id = value.trim()
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) failCli(`Érvénytelen műveletazonosító: "${value}". Az előnézet (haszno stores texts bulk preview) írja ki.`, 2, { json })
    return id
  }
  const read = (connectionId: number, operationId: string) => tool<Batch>('haszno_store_get_text_batch', { connectionId, operationId }, opts)

  /** Reads the shortened descriptions whole: one read per product, at most a batch of them, none after the first that failed. */
  async function whole(connectionId: number, batch: Batch): Promise<Batch> {
    const { cutTexts = [], ...rest } = batch
    const { operationId } = batch
    if (!cutTexts.length || !operationId) return batch
    const missing = new Set(cutTexts)
    const found = new Map<number, Batch['items'][number]['changes']>()
    const queue = [...missing].slice(0, MAX_ITEMS).values()
    let failed = false
    await Promise.all(Array.from({ length: READS_AT_ONCE }, async () => {
      for (const id of queue) {
        if (failed) return
        try {
          const one = await tool<Batch>('haszno_store_get_text_batch', { connectionId, operationId, productIds: [id] }, opts)
          const item = one.items.find((i) => i.productId === id)
          if (!item?.changes?.['description'] || one.cutTexts?.includes(id)) throw new Error('not whole')
          found.set(id, item.changes)
          missing.delete(id)
        } catch {
          failed = true
        }
      }
    }))
    return {
      ...rest, items: batch.items.map((item) => (found.has(item.productId) ? { ...item, changes: found.get(item.productId)! } : item)),
      ...(missing.size && { cutTexts: [...missing], incomplete: true as const }),
    }
  }

  /** What the owner decides on: whole, or exit code 1. */
  async function toApprove(connectionId: number, batch: Batch, json: boolean): Promise<Batch> {
    const shownBatch = await whole(connectionId, batch)
    if (shownBatch.incomplete && approvable(shownBatch)) {
      process.exitCode = 1
      // The text output says it itself.
      if (json) {
        writeCliError(new CodedError(`Nem sikerült beolvasni a teljes leírást ennél: ${ids(shownBatch.cutTexts!)}. Így ne hagyd jóvá: a mentés a teljes szöveget írná a boltba.`, 'texts_incomplete'),
          { json, hint: `Nézd meg újra: haszno stores texts bulk save ${connectionId} ${clean(batch.operationId)} --json` })
      }
    }
    return shownBatch
  }

  async function save(connectionId: number, operationId: string): Promise<Batch> {
    let losses = 0
    let waits = 0
    let done = -1
    let batch: Batch | undefined
    for (let calls = 0; calls < MAX_CALLS; calls++) {
      try {
        batch = await tool<Batch>('haszno_store_apply_text_batch', { connectionId, operationId, confirm: true }, slow)
        losses = 0
      } catch (error) {
        if (!lost(error) || ++losses >= MAX_LOST) throw error
        await pause(2 * losses)
        continue
      }
      if (batch.status === 'running') {
        // An earlier call, perhaps the one whose answer was lost, is still saving.
        if (++waits >= MAX_WAITS) break
        await pause(10)
        continue
      }
      const now = (batch.saved ?? 0) + (batch.refused ?? 0)
      // Everything but the end of one call's time needs the owner or a later try.
      if (batch.status !== 'partial' || batch.stopped?.code !== 'time' || now <= done) break
      done = now
    }
    return batch ?? read(connectionId, operationId)
  }

  const explain = (error: unknown): unknown => {
    if (!(error instanceof HasznoApiError)) return error
    if (/has expired|lejárt/.test(error.message)) return new HasznoApiError(409, 'Az előnézet lejárt, nem mentettünk belőle többet. Készíts új előnézetet.', 'text_batch_expired')
    if (/no such text batch|Nincs ilyen szövegcsomag/.test(error.message)) return new HasznoApiError(404, 'Ennél a boltnál nincs ilyen szövegcsomag.', 'text_batch_not_found')
    if (/still being saved|mentése még tart/.test(error.message)) return new HasznoApiError(409, 'Ennek a csomagnak a mentése még tart. Várj egy-két percet.', 'text_batch_running')
    return error
  }
  const run = (cmd: Command, load: () => Promise<Batch>, lines: (batch: Batch) => string[], hint?: string) =>
    answer(cmd, opts, () => load().catch((error: unknown) => { throw explain(error) }), lines, (error) => (lost(error) ? hint : undefined))

  const bulk = texts.command('bulk').description('Akár 50 termék átírt szövegei egyszerre: előnézet, mentés, állapot, visszaállítás')

  const preview = (cmd: Command, connectionId: number, args: Record<string, unknown>) => run(cmd, async () => {
    const batch = await tool<Batch>('haszno_store_preview_text_batch', { connectionId, ...args }, slow)
    // Nothing of what was asked for can be saved: the reasons are in the answer.
    if (!batch.operationId) process.exitCode = 1
    return toApprove(connectionId, batch, wantsJson(cmd))
  }, (batch) => previewLines(batch, connectionId))

  bulk.command('preview <storeId> <file>')
    .description('Előnézet egy JSON-fájlból (- = szabványos bemenet); a bolt nem változik. Mezők termékenként: productId, textsVersion, és description, seoTitle vagy seoDescription. Írási (write) jogú kulcs kell')
    .action(async (store: string, file: string, _o: object, cmd: Command) => {
      const json = wantsJson(cmd)
      const connectionId = idOf(store, 'boltazonosító', json)
      await preview(cmd, connectionId, { items: parseItems(file, json) })
    })

  bulk.command('save <storeId> <operationId>')
    .description('Az előnézet szövegeinek mentése az élő boltba. --yes nélkül csak megmutatja őket. Biztonságosan ismételhető')
    .option('--yes', 'mentés az élő boltba; a tulajdonos jóváhagyása után')
    .action(async (store: string, value: string, o: { yes?: boolean }, cmd: Command) => {
      const json = wantsJson(cmd)
      const connectionId = idOf(store, 'boltazonosító', json)
      const operationId = operation(value, json)
      if (!o.yes) return run(cmd, async () => toApprove(connectionId, await read(connectionId, operationId), json), (batch) => previewLines(batch, connectionId))
      await run(cmd, async () => {
        const batch = await save(connectionId, operationId)
        if ((batch.saved ?? 0) < batch.total) process.exitCode = 1
        return batch
      }, (batch) => resultLines(batch, connectionId),
      `Ugyanez a parancs biztonságosan megismételhető: egy terméket sem ment kétszer. Állapot: haszno stores texts bulk status ${connectionId} ${operationId}`)
    })

  bulk.command('status <storeId> <operationId>')
    .description('Egy csomag állapota termékenként, például elveszett válasz után')
    .action(async (store: string, value: string, _o: object, cmd: Command) => {
      const json = wantsJson(cmd)
      const connectionId = idOf(store, 'boltazonosító', json)
      const operationId = operation(value, json)
      // Only the JSON answer has the texts.
      await run(cmd, async () => {
        const batch = await read(connectionId, operationId)
        return json ? whole(connectionId, batch) : batch
      }, (batch) => resultLines(batch, connectionId))
    })

  bulk.command('undo <storeId> <operationId>')
    .description('Előnézet egy mentett csomag visszaállításához; menteni a kapott új azonosítóval lehet')
    .action(async (store: string, value: string, _o: object, cmd: Command) => {
      const json = wantsJson(cmd)
      const connectionId = idOf(store, 'boltazonosító', json)
      await preview(cmd, connectionId, { undoOf: operation(value, json) })
    })
}
