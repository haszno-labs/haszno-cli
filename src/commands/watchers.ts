/**
 * CLI commands — the shop's watchers („figyelők”): daily checks that find something and propose, but change nothing.
 *
 *   haszno watchers [list] [--kind k] [--limit n]                 switches, costs and open findings (tool haszno_watchers_list)
 *   haszno watchers on|off <kind...> [--yes]                      switch watchers (haszno_watchers_set)
 *   haszno watchers costs [--payment-fee pct] [--shipping Ft] [--yes]   what a payment and a parcel cost the shop (haszno_watchers_set)
 *   haszno watchers run                                           look now (haszno_watchers_run)
 *   haszno watchers dismiss <id...> [--yes]                       „not now” for 30 days (haszno_watchers_dismiss)
 *   haszno watchers act <kind> <id[=value]...> [--percent n] [--yes]    asks the owner (haszno_watchers_request_action)
 *
 * Writes are previews without --yes. `act` never acts: with --yes the request waits on the owner's Jóváhagyás page.
 *
 * Exit codes: 0 success, preview or a request that waits, 1 server error, 2 bad input.
 */
import type { Command } from 'commander'
import { failCli } from '../client/cli-error.js'
import type { HttpOptions } from '../client/http.js'
import { mcpJson } from '../client/mcp-json.js'
import { parseWhole } from '../client/numbers.js'
import { answer, clean, cut, refuseExtraWords, table, wantsJson, whole } from '../client/text.js'
import { localTimeOf } from '../client/time.js'

type Finding = { id: number; kind: string; foundAt: string; name?: string | null; sku?: string | null } & Record<string, unknown>
interface Costs { paymentFeePct: number; shippingCostNetPerUnit: number }
interface List {
  watchers: { kind: string; name: string; on: boolean; open: number; mayAct?: boolean; failed?: boolean }[]
  findings: Finding[]; total: number; costs: Costs | null; maySwitch?: boolean; checkedAt: string | null; running?: boolean; page?: string
  /** Made-up findings of the demo mode. */
  example?: boolean
}
interface Settings { on?: string[]; off?: string[]; costs?: Costs | null }
/** `unchanged`: it was set like this already, so there is nothing to preview or save. */
interface SetAnswer extends Settings { saved?: boolean; unchanged?: boolean }
interface SetPreview extends SetAnswer { before: Settings; after: Settings }
interface Change { id: number; name?: string | null; priceGross?: number; newPriceGross?: number; quantity?: number; stock?: number; spendHuf?: number }
interface Asked { pending?: boolean; changes?: Change[]; approvalUrl?: string; expiresAt?: string }

const PAGE = 'https://haszno.com/app/figyelok'
const APPROVALS = 'https://haszno.com/app/jovahagyas'
const MAX_IDS = 100
const PERCENTS = [10, 15, 20, 30]

const num = (value: unknown) => (typeof value === 'number' ? whole(value) : '–')
const ft = (value: unknown) => `${num(value)} Ft`
const place = (value: unknown) => (typeof value === 'number' ? value.toLocaleString('hu-HU', { maximumFractionDigits: 1 }) : 'nem látszik')
const day = (value: unknown) => clean(value).slice(0, 10)

const AD_REASON: Record<string, string> = {
  no_stock: 'elfogyott, de hirdeted', product_no_sale: 'nem hozott eladást', product_loss: 'veszteséges', campaign_loss: 'veszteséges kampány',
}
const HOLD: Record<string, string> = { pickup: ', átvételre vár', return: ', visszafelé tart' }

/** What a new product text brought; „because of the change” only where the server says `ours`. */
const EFFECT: Record<string, string> = {
  ours: 'feljebb került, valószínűleg a módosítás miatt', after: 'a módosítás óta javult', new: 'a módosítás óta jelent meg a Google-ben', wider: 'több keresésnél látszik',
  shop: 'az egész bolt javult', shop_down: 'az egész bolt hátrébb került', same: 'a módosítás nem mozdította', unsure: 'nem egyértelmű a hatása', worse: 'a módosítás óta romlott',
}
interface Missing { name?: unknown; profitNet?: unknown }

/** `value`: what follows the id at `act`. `tells`: what a finding says in one line. The server leaves out what is null. */
const KINDS: Record<string, { act?: { value?: 'price' | 'quantity'; percent?: true; what: string }; tells: (f: Finding) => string }> = {
  csomag: { tells: (f) => `${clean(f.carrier)} ${clean(f.tracking)}: ${day(f.since)} óta nem mozdul${HOLD[clean(f.hold)] ?? ''}` },
  utanrendeles: {
    act: { value: 'quantity', what: 'beszerzési piszkozat (a beszállítónak nem megy ki semmi)' },
    tells: (f) => `készlet ${num(f.stock)} db, javasolt rendelés ${num(f.quantity)} db (${clean(f.supplierName) || 'nincs beszállító'})`,
  },
  hirdetes: {
    act: { what: 'a termék kivétele a Google-hirdetésekből (a Haszno termékfeedjéből)' },
    tells: (f) => `${AD_REASON[clean(f.reason)] ?? clean(f.reason)}: ${ft(f.spendHuf)} költés, ${ft(f.lossHuf)} veszteség${f.stop === 'feed' ? '' : f.stop === 'campaign' ? ` (a kampány itt szüneteltethető: ${PAGE})` : ' (csak a hirdetési fiókban állítható le)'}`,
  },
  haszon: {
    act: { value: 'price', what: 'a mutatott új ár beállítása' },
    tells: (f) => `${ft(f.priceGross)} áron ${ft(f.lossNet)} veszteség darabonként; ${typeof f.neededGross === 'number' ? `új ár: ${ft(f.neededGross)}` : 'árral nem hozható rendbe'}`,
  },
  dragulas: {
    act: { value: 'price', what: 'a mutatott új ár beállítása' },
    tells: (f) => `beszerzés ${num(f.oldCostNet)} → ${ft(f.newCostNet)}; mostani ár ${ft(f.priceGross)}, új ár: ${ft(f.neededGross)}`,
  },
  google: { tells: (f) => `Google-kattintás ${num(f.clicksBefore)} → ${num(f.clicksNow)}, hely ${place(f.placeBefore)} → ${place(f.placeNow)}` },
  kulcsszo: { tells: (f) => (Array.isArray(f.keywords) && f.keywords.length
    ? `${f.keywords.slice(0, 3).map((k: { keyword?: unknown }) => `„${clean(k?.keyword)}”`).join(', ')}: így keresik, de a címéből vagy a rövid leírásából hiányzik (szöveg hozzá: ${PAGE})` : `egy keresett szó hiányzik az oldaláról (${PAGE})`) },
  kozel: { tells: (f) => `átlagos helye a Google-ben ${place(f.place)}, 28 nap alatt ${num(f.views)} megjelenés és ${num(f.clicks)} kattintás (új szöveg hozzá: ${PAGE})` },
  kategoria: { tells: (f) => {
    const missing = Array.isArray(f.missing) ? f.missing : []
    return `„${clean(f.keyword)}”: ezt keresik, de ${missing.includes('intro') ? 'az oldalán nincs rendes bevezető' : missing.includes('title') ? 'nincs a Google-címében' : 'nincs a Google rövid leírásában'}, ${num(f.products)} termék (szöveg hozzá: ${PAGE})`
  } },
  hianyzo: { tells: (f) => {
    const first = (Array.isArray(f.products) ? f.products[0] : undefined) as Missing | undefined
    return `${typeof f.high === 'number' ? `havi kb. ${whole(typeof f.low === 'number' ? f.low : 0)}–${whole(f.high)} keresés` : 'több bolt is így hívja'}, a boltodban nincs ilyen`
      + `${first ? `; a katalógusban: ${clean(first.name)}, a te árszabályoddal kb. ${ft(first.profitNet)} haszon` : ''} (az importlistára: ${PAGE})`
  } },
  bolti_kereses: { tells: (f) => {
    const product = f.product as { title?: unknown } | undefined
    return `${num(f.days)} nap alatt ${num(f.misses)} keresés találat nélkül${clean(f.webshopName) ? ` (${clean(f.webshopName)})` : ''}; ${product ? `talán ezt keresték: ${clean(product.title)} (beállítás: ${PAGE})` : `nem látunk hozzá illő terméket nálad (${PAGE})`}`
  } },
  eredmeny: { tells: (f) => `${f.shopChanged === true ? 'nem egyértelmű, mert közben az egész boltot módosítottad' : EFFECT[clean(f.verdict)] ?? clean(f.verdict)}: ${num(f.clicksBefore)} → ${num(f.clicksAfter)} Google-kattintás`
    + `${f.restore === true && f.shopChanged !== true ? ` (a régi szöveg itt visszatehető: ${PAGE})` : ''}` },
  kepleiras: { tells: (f) => `${Array.isArray(f.pictures) ? f.pictures.length : 0} képéhez nincs leírás (szöveg hozzá: ${PAGE})` },
  szezon: { tells: (f) => `${day(f.day)}, ${Array.isArray(f.products) ? f.products.length : 0} hozzá illő termék` },
  visszakuldes: { tells: (f) => `${num(f.orders)} rendelésből ${num(f.returns)} jött vissza` },
  kifogyott_masnal: { tells: (f) => `${num(f.shops)} boltból ${num(f.soldOut)} helyen elfogyott, nálad ${num(f.stock)} db van` },
  elfekvo: {
    act: { percent: true, what: 'akció, ami a jóváhagyás után egy nappal indul' },
    tells: (f) => `90 napja nem kelt el: ${num(f.stock)} db, ${ft(f.tiedNet)} áll benne`,
  },
}
const NAMES = Object.keys(KINDS)
const ACTABLE = NAMES.filter((kind) => KINDS[kind]!.act)

const tells = (f: Finding) => (Object.hasOwn(KINDS, f.kind) ? KINDS[f.kind]!.tells(f) : '')
const rows = (findings: Finding[]) => table(['ID', 'Megnevezés', 'Mit talált'], findings.map((f) => [
  String(f.id), cut(`${clean(f.name) || '–'}${f.sku ? ` (${clean(f.sku)})` : ''}`, 50), tells(f),
]))
const costsLine = (costs: Costs) => `fizetési díj ${costs.paymentFeePct.toLocaleString('hu-HU')}%, szállítás ${ft(costs.shippingCostNetPerUnit)} (nettó, darabonként)`

/** The `act` command that fits a finding, or undefined when nothing can be asked for it. */
function actCommand(f: Finding): string | undefined {
  const act = Object.hasOwn(KINDS, f.kind) ? KINDS[f.kind]!.act : undefined
  if (!act || (f.kind === 'hirdetes' && f.stop !== 'feed') || (act.value === 'price' && typeof f.neededGross !== 'number')) return undefined
  const value = act.value === 'price' ? f.neededGross : act.value === 'quantity' ? f.quantity : undefined
  return `haszno watchers act ${f.kind} ${f.id}${typeof value === 'number' ? `=${value}` : ''}${act.percent ? ` --percent ${PERCENTS[0]}` : ''}`
}

function listLines(data: List, limit: number): string[] {
  const names = new Map(data.watchers.map((w) => [w.kind, clean(w.name)]))
  const kinds = [...new Set(data.findings.map((f) => f.kind))]
  const next = data.findings.filter((f) => data.watchers.find((w) => w.kind === f.kind)?.mayAct !== false).map(actCommand).find(Boolean)
  return [
    ...(data.example ? ['PÉLDAADATOK: a bolt demó módban van, ezek nem a te találataid.', ''] : []),
    data.running ? 'Az átnézés most fut, a lista még változhat.' : data.checkedAt ? `Utolsó átnézés: ${localTimeOf(data.checkedAt)}` : 'Még nem volt átnézés. Indítás: haszno watchers run', '',
    ...table(['Figyelő', 'Név', 'Állapot', 'Nyitott'], data.watchers.map((w) => [
      clean(w.kind), clean(w.name), `${w.on ? 'be' : 'ki'}${w.failed ? ', legutóbb nem tudott ránézni' : ''}`, String(w.open),
    ])),
    ...(data.costs ? ['', `Költségek a haszon számításához: ${costsLine(data.costs)}`] : []),
    ...kinds.flatMap((kind) => ['', `${names.get(kind) || clean(kind)} (${clean(kind)})`, ...rows(data.findings.filter((f) => f.kind === kind))]),
    ...(data.findings.length ? [] : ['', 'Most nincs nyitott találat.']),
    ...(data.total > data.findings.length ? ['', `… és még ${data.total - data.findings.length} találat${limit < MAX_IDS ? `: --limit ${Math.min(data.total, MAX_IDS)}` : ', szűrés: --kind <figyelő>'}`] : []),
    '', ...(next ? [`Kérés a tulajdonosnak (előnézet): ${next}`] : []), ...(data.maySwitch === false ? ['A figyelőket ezzel a fiókkal nem lehet ki- és bekapcsolni.'] : []),
    `A lap: ${clean(data.page) || PAGE}`,
  ]
}

const NOTHING = 'ELŐNÉZET, nem változott semmi.'
const AGAIN = 'futtasd újra ugyanezt, és tedd hozzá: --yes'

const changeOf = (c: Change): string => (c.newPriceGross !== undefined ? `: ${ft(c.priceGross)} → ${ft(c.newPriceGross)}` : c.quantity !== undefined ? `: ${whole(c.quantity)} db`
  : c.spendHuf !== undefined ? `: ${ft(c.spendHuf)} költés` : c.stock !== undefined ? `: ${whole(c.stock)} db készleten, most ${ft(c.priceGross)}` : '')

export function registerWatchersCommands(program: Command, opts: HttpOptions): void {
  const list = (args: Record<string, unknown>) => mcpJson<List>('haszno_watchers_list', args, opts)
  const preview = <T extends object>(tool: string, args: Record<string, unknown>) => mcpJson<T>(tool, args, opts)
  /** A write that was answered without what it promises must not be reported as done. */
  const write = async <T extends object>(tool: string, args: Record<string, unknown>, ...done: (keyof T & string)[]): Promise<T> => {
    const got = await mcpJson<T>(tool, { ...args, confirm: true }, opts)
    if (!done.some((key) => got?.[key] !== undefined && got[key] !== false)) throw new Error('A szerver nem erősítette meg a műveletet. Nézd meg az állapotot: haszno watchers')
    return got
  }

  const kindOf = (typed: string, json: boolean, among = NAMES): string => {
    const kind = typed.toLowerCase().replaceAll('-', '_')
    if (among.includes(kind)) return kind
    return failCli(NAMES.includes(kind) ? `A(z) ${kind} figyelő csak szól, innen nem kérhető hozzá művelet. Amelyikhez igen: ${among.join(', ')}`
      : `Nincs ilyen figyelő: "${typed}". Lehetséges értékek: ${among.join(', ')}`, 2, { json })
  }
  const positive = (text: string, what: string, json: boolean): number => {
    const n = parseWhole(text)
    if (!(n >= 1 && Number.isSafeInteger(n))) failCli(`Érvénytelen ${what}: "${text}". Pozitív egész számot adj meg, elválasztó nélkül.`, 2, { json })
    return n
  }
  const checkIds = (ids: number[], json: boolean) => {
    if (new Set(ids).size < ids.length) failCli('Egy találat csak egyszer szerepelhet.', 2, { json })
    if (ids.length > MAX_IDS) failCli(`Egyszerre legfeljebb ${MAX_IDS} találat adható meg.`, 2, { json })
  }

  const watchers = program.command('watchers').alias('figyelok')
    .description('Figyelők: napi átnézések a bolt adatain (készlet, árak, hirdetés, Google, szövegek, keresések, csomagok), ki- és bekapcsolás, találatok')

  watchers.command('list', { isDefault: true })
    .description('A figyelők állapota és a nyitott találatok (ez fut a puszta haszno watchers parancsra is)')
    .option('--kind <figyelő>', `csak egy figyelő: ${NAMES.join(', ')}`)
    .option('--limit <n>', 'legfeljebb ennyi találat (1–100)', '20')
    .action(async (o: { kind?: string; limit: string }, cmd: Command) => {
      const json = wantsJson(cmd)
      refuseExtraWords(cmd)
      const kind = o.kind === undefined ? undefined : kindOf(o.kind, json)
      const limit = parseWhole(o.limit)
      if (!(limit >= 1 && limit <= MAX_IDS)) failCli(`Érvénytelen --limit érték: "${o.limit}". 1 és ${MAX_IDS} közötti egész szám kell.`, 2, { json })
      await answer(cmd, opts, () => list({ limit, ...(kind && { kind }) }), (data) => listLines(data, limit))
    })

  for (const [name, on] of [['on', true], ['off', false]] as const) {
    watchers.command(`${name} <figyelő...>`)
      .description(`Figyelők ${on ? 'bekapcsolása' : 'kikapcsolása'}. Alapból csak előnézet; mentés: --yes`)
      .option('--yes', 'a mentés megerősítése')
      .addHelpText('after', `\nFigyelők: ${NAMES.join(', ')}`)
      .action(async (typed: string[], o: { yes?: boolean }, cmd: Command) => {
        const kinds = [...new Set(typed.map((kind) => kindOf(kind, wantsJson(cmd))))]
        const args = { [name]: kinds }
        const offNow = ({ off = [] }: Settings) => [off.length ? `Kikapcsolva: ${off.map(clean).join(', ')}` : 'Minden figyelő be van kapcsolva.']
        if (!o.yes) {
          return answer(cmd, opts, () => preview<SetPreview>('haszno_watchers_set', args), (got) => (got.unchanged ? ['Már most is így van beállítva.', ...offNow(got)] : [
            NOTHING, '', ...kinds.map((kind) => {
              const was = got.before.on?.includes(kind) === true
              return was === on ? `${kind}: már most is ${on ? 'be' : 'ki'} van kapcsolva` : `${kind}: ${was ? 'be' : 'ki'} → ${on ? 'be' : 'ki'}`
            }), '', `Mentés: ${AGAIN}`,
          ]))
        }
        await answer(cmd, opts, () => write<SetAnswer>('haszno_watchers_set', args, 'saved', 'unchanged'), (got) => [
          got.unchanged ? 'Már így volt beállítva.' : `${on ? 'Bekapcsolva' : 'Kikapcsolva'}: ${kinds.join(', ')}`, ...(got.unchanged || on ? offNow(got) : []),
        ])
      })
  }

  watchers.command('costs')
    .description('Amit egy fizetés és egy csomag a boltnak kerül (a haszon figyelő és a kimutatások számolnak vele). Alapból csak előnézet; mentés: --yes')
    .option('--payment-fee <százalék>', 'fizetési díj a bruttó ár százalékában (0–20), például 1,5')
    .option('--shipping <Ft>', 'szállítás darabonként, nettó Ft (0–50000)')
    .option('--yes', 'a mentés megerősítése')
    .addHelpText('after', '\nHa csak az egyiket adod meg, a másik marad. Kapcsoló nélkül a mostani értékeket írja ki.')
    .action(async (o: { paymentFee?: string; shipping?: string; yes?: boolean }, cmd: Command) => {
      const json = wantsJson(cmd)
      const fee = o.paymentFee === undefined ? undefined : /^\d{1,2}(?:[.,]\d+)?$/.test(o.paymentFee) ? Number(o.paymentFee.replace(',', '.')) : NaN
      if (fee !== undefined && !(fee <= 20)) failCli(`Érvénytelen --payment-fee érték: "${o.paymentFee}". 0 és 20 közötti szám kell, például 1,5.`, 2, { json })
      const shipping = o.shipping === undefined ? undefined : parseWhole(o.shipping)
      if (shipping !== undefined && !(shipping <= 50_000)) failCli(`Érvénytelen --shipping érték: "${o.shipping}". 0 és 50000 közötti egész szám kell, elválasztó nélkül.`, 2, { json })
      const now = async (): Promise<Costs> => {
        const { costs } = await list({ limit: 1 })
        if (!costs) throw new Error('A mostani költségeket ez a kulcs nem látja. Add meg mindkettőt: --payment-fee és --shipping.')
        return costs
      }
      if (fee === undefined && shipping === undefined) {
        if (o.yes) failCli('Add meg, mit mentsünk: --payment-fee vagy --shipping.', 2, { json })
        return answer(cmd, opts, now, (costs) => [`Most: ${costsLine(costs)}`])
      }
      /** The tool takes both values at once: the one that was not given stays as it is. */
      const wanted = async (): Promise<Costs> => {
        if (fee !== undefined && shipping !== undefined) return { paymentFeePct: fee, shippingCostNetPerUnit: shipping }
        const costs = await now()
        return { paymentFeePct: fee ?? costs.paymentFeePct, shippingCostNetPerUnit: shipping ?? costs.shippingCostNetPerUnit }
      }
      const line = (costs: Costs | null | undefined) => (costs ? costsLine(costs) : 'nem látszik')
      if (!o.yes) {
        return answer(cmd, opts, async () => preview<SetPreview>('haszno_watchers_set', { costs: await wanted() }), (got) => (got.unchanged ? [`Már most is így van beállítva: ${line(got.costs)}`]
          : [NOTHING, '', `Most:   ${line(got.before.costs)}`, `Utána:  ${line(got.after.costs)}`, '', `Mentés: ${AGAIN}`]))
      }
      await answer(cmd, opts, async () => write<SetAnswer>('haszno_watchers_set', { costs: await wanted() }, 'saved', 'unchanged'),
        (got) => [`${got.unchanged ? 'Már így volt beállítva' : 'Elmentve'}: ${line(got.costs)}`])
    })

  watchers.command('run')
    .description('Átnézés most (10 percenként egyszer). A boltban nem változtat semmit')
    .action(async (_o: object, cmd: Command) => {
      await answer(cmd, opts, () => mcpJson<Partial<List> & { notChecked?: string }>('haszno_watchers_run', {}, opts), ({ total, watchers: all = [], notChecked }) => {
        // One that could not look has found nothing either: that is not the same as nothing being wrong.
        const failed = all.filter((w) => w.on && w.failed).map((w) => clean(w.name) || clean(w.kind))
        return [
          `Az átnézés elkészült${notChecked || total === undefined ? ', de a találatokat most nem sikerült lekérni' : total ? `, ${total} nyitott találat van` : failed.length ? '' : ', nincs nyitott találat'}. A lista: haszno watchers`,
          ...(failed.length ? [`Nem tudott ránézni: ${failed.join(', ')}. Ezeknél a találat hiánya nem jelenti, hogy minden rendben van.`] : []),
        ]
      })
    })

  watchers.command('dismiss <id...>')
    .description('„Most nem”: a találat 30 napig nem jön vissza. Alapból csak előnézet; mentés: --yes')
    .option('--yes', 'a mentés megerősítése')
    .action(async (typed: string[], o: { yes?: boolean }, cmd: Command) => {
      const json = wantsJson(cmd)
      const ids = typed.map((text) => positive(text, 'azonosító', json))
      checkIds(ids, json)
      const gone = ({ notOpen }: { notOpen?: number[] }) => (notOpen?.length ? [`Nincs ilyen nyitott találat: ${notOpen.join(', ')}`] : [])
      if (!o.yes) {
        return answer(cmd, opts, () => preview<{ findings: Pick<Finding, 'id' | 'kind' | 'name'>[]; notOpen?: number[] }>('haszno_watchers_dismiss', { ids }), (got) => [
          NOTHING, '', ...table(['ID', 'Figyelő', 'Megnevezés'], got.findings.map((f) => [String(f.id), clean(f.kind), cut(clean(f.name) || '–', 60)])), ...gone(got),
          '', `Elrejtés 30 napra: ${AGAIN}`,
        ])
      }
      await answer(cmd, opts, () => write<{ dismissed: number; notOpen?: number[] }>('haszno_watchers_dismiss', { ids }, 'dismissed'), (got) => [
        `${got.dismissed} találat elrejtve, 30 napig nem jön vissza.`, ...gone(got),
      ])
    })

  watchers.command('act <figyelő> <id...>')
    .description('Kérés a tulajdonosnak, hogy hagyja jóvá a javaslatot. Magától nem hajt végre semmit. Alapból csak előnézet; elküldés: --yes')
    .option('--percent <n>', `kedvezmény az elfekvo figyelőhöz: ${PERCENTS.join(', ')}`)
    .option('--yes', 'a kérés elküldése a tulajdonosnak')
    .addHelpText('after', ['', 'Az id a haszno watchers azonosítója, értékkel vagy anélkül:',
      '  utanrendeles 12=40      40 db kerüljön a piszkozatba (érték nélkül a javasolt mennyiség)',
      '  dragulas 15=5690        a találatban mutatott új ár, a --yes mellé kötelező (a haszon figyelőnél is)',
      '  hirdetes 18             a Haszno-feedből hirdetett termék, érték nélkül',
      '  elfekvo 21 --percent 20'].join('\n'))
    .action(async (typedKind: string, typed: string[], o: { percent?: string; yes?: boolean }, cmd: Command) => {
      const json = wantsJson(cmd)
      const kind = kindOf(typedKind, json, ACTABLE)
      const act = KINDS[kind]!.act!
      const items = typed.map((text) => {
        const at = text.indexOf('=')
        const id = positive(at < 0 ? text : text.slice(0, at), 'azonosító', json)
        if (at < 0) {
          // The price must be the one the person saw; the preview shows it.
          if (act.value === 'price' && o.yes) failCli(`Add meg a találatban mutatott új árat is: ${id}=<ár>. Ezt az előnézet írja ki, --yes nélkül.`, 2, { json })
          return { id }
        }
        if (!act.value) failCli(`A(z) ${kind} figyelőnél csak az azonosító kell, érték nélkül: ${id}`, 2, { json })
        return { id, value: positive(text.slice(at + 1), act.value === 'price' ? 'ár' : 'mennyiség', json) }
      })
      checkIds(items.map((i) => i.id), json)
      const percent = o.percent === undefined ? undefined : parseWhole(o.percent)
      if (act.percent ? !PERCENTS.includes(percent ?? NaN) : percent !== undefined) {
        failCli(act.percent ? `Add meg a kedvezményt: --percent ${PERCENTS.join(' | ')}` : 'A --percent csak az elfekvo figyelőhöz adható meg.', 2, { json })
      }
      const args = { kind, items, ...(percent !== undefined && { percent }) }
      const what = `Amit kérsz: ${act.what}${percent === undefined ? '' : `, ${percent}% kedvezménnyel`}`
      const changes = ({ changes: all = [] }: Asked) => all.map((c) => `  ${c.id}  ${cut(clean(c.name) || '–', 50)}${changeOf(c)}`)
      if (!o.yes) {
        return answer(cmd, opts, () => preview<Asked>('haszno_watchers_request_action', args), (got) => [
          NOTHING, '', what, ...changes(got), '',
          `Kérés elküldése a tulajdonosnak: haszno watchers act ${kind} ${items.map(({ id, value }) => {
            // What the preview shows is what gets asked for, also when the finding changes in between.
            const change = got.changes?.find((c) => c.id === id)
            const shown = act.value === 'price' ? change?.newPriceGross : act.value === 'quantity' ? change?.quantity ?? value : undefined
            return shown === undefined ? id : `${id}=${shown}`
          }).join(' ')}${percent === undefined ? '' : ` --percent ${percent}`} --yes`,
        ])
      }
      await answer(cmd, opts, () => write<Asked>('haszno_watchers_request_action', args, 'pending'), (got) => [
        'Még nem változott semmi: a kérés a tulajdonos jóváhagyására vár. Ne küldd újra.', '', what, ...changes(got), '',
        `Jóváhagyás: ${clean(got.approvalUrl) || APPROVALS}`, ...(got.expiresAt ? [`Eddig érvényes: ${localTimeOf(got.expiresAt)}`] : []),
        'Ami még vár: haszno approvals',
      ])
    })
}
