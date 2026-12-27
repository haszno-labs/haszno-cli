/**
 * CLI commands: pictures and videos generated in the Haszno Stúdió (Higgsfield), over the hosted MCP tools haszno_studio_*.
 *
 *   haszno media [list] [--kind image|video] [--limit <n>]   newest creations, the models and what is left to spend
 *   haszno media create "<prompt>" [--model …] [--image <file|url>]… [--aspect …] [--resolution …] [--seconds <n>] [--count <n>]
 *                       [--swap background|character --video <url>] [--max <Ft>] [--yes] [--no-wait] [--out <dir>]
 *   haszno media get <id…> [--wait] [--out <dir>]
 *
 * create COSTS MONEY (Haszno credits): it shows the price and asks; without a terminal it needs --yes, and with --json too.
 * Only while Haszno credits are switched off can a Higgsfield account connected earlier pay, and --yes alone never charges that one. `haszno video` is something else: it runs the Higgsfield CLI of this machine.
 *
 * Exit codes: 0 success, 1 server error, a failed creation or not confirmed, 2 bad input.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { InvalidArgumentError, Option, type Command } from 'commander'
import { declined, failCli } from '../client/cli-error.js'
import type { HttpOptions } from '../client/http.js'
import { callMcpBlocks, McpToolError } from '../client/mcp.js'
import { answer, clean, cut, notOffered, printJson, printLines, requireLogin, table, wantsJson, whole } from '../client/text.js'
import { imageType, MAX_IMAGE_BYTES, uploadImage } from '../client/upload.js'
import { readLocalFile } from './upload.js'

const MODELS = ['marketing-image', 'soul-2', 'seedance-2.5', 'kling-4.5', 'muse-video-2', 'video-swap']
const ASPECTS = ['1:1', '9:16', '4:3', '3:4', '16:9']
/** A video is ready in a few minutes; after this the command gives the id back instead of waiting on. */
const WAIT_MS = 15 * 60_000
const MAX_FILE_BYTES = 300 * 1024 * 1024

interface Creation { id: number; kind: string; state: string; model: string; prompt: string; resultUrl: string | null; error?: string; costHuf?: number; paidBy: string; askAgainAfterSeconds?: number }
interface Created { creations: Creation[]; problems?: { id: number; error?: string }[] }
interface Overview extends Created {
  credits: { balanceHuf: number; agentsMaySpendTodayHuf: number } | null
  ownHiggsfield?: boolean; message?: string; more: number; page: string
  models: { id: string; kind: string; name: string }[]
}
interface Price { items: number; money?: { amount: number; currency: string }; balanceHuf?: number | null; willBeRefused?: string; confirmWith: { pay: string; requestId: string; maxHuf?: number } }

export interface MediaDeps { sleep: (ms: number) => Promise<void>; fetchFn: typeof fetch; confirm: (question: string) => Promise<boolean> }
const defaults: MediaDeps = {
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  fetchFn: (...args) => fetch(...args),
  async confirm(question) {
    if (!process.stdin.isTTY) return false
    const rl = createInterface({ input: process.stdin, output: process.stderr })
    try { return /^(i|igen|y|yes)$/i.test((await rl.question(question)).trim()) } finally { rl.close() }
  },
}

const integer = (min: number, max: number) => (value: string): number => {
  const n = Number(value)
  if (!Number.isInteger(n) || n < min || n > max) throw new InvalidArgumentError(`Egész szám kell, ${min} és ${max} között.`)
  return n
}
const collect = (value: string, all: string[]): string[] => [...all, value]
const STATES: Record<string, string> = { running: 'készül', done: 'kész', failed: 'nem sikerült' }
const forints = (n: number) => `${whole(n)} Ft`
const isDone = (g: Creation) => g.state === 'done' || g.state === 'failed'

const lines = (creations: Creation[]): string[] => creations.flatMap((g) => [
  `#${g.id}  ${STATES[g.state] ?? clean(g.state)}  ${clean(g.model)}${g.costHuf === undefined ? '' : `  ${forints(g.costHuf)}`}`,
  ...(g.resultUrl ? [`  ${clean(g.resultUrl)}`] : []), ...(g.error ? [`  ${clean(g.error)}`] : []),
])

/** `uncertain`: the server failed while it worked on the call, so a paid creation may have been started. */
class Refusal extends McpToolError {
  constructor(message: string, readonly uncertain: boolean) { super(message) }
}

/** The tool's refusal is JSON for an agent; a person gets its sentence. */
function readable(error: unknown): unknown {
  const known = notOffered(error)
  if (!(known instanceof McpToolError)) return known
  try {
    const { error: message, status, code } = JSON.parse(known.first) as { error?: unknown; status?: unknown; code?: unknown }
    if (typeof message === 'string') return new Refusal(message, typeof status === 'number' && status >= 500 && !String(code).startsWith('studio_credit'))
  } catch { /* a sentence already */ }
  return known
}

export function registerMediaCommands(program: Command, http: HttpOptions, overrides: Partial<MediaDeps> = {}): void {
  const deps = { ...defaults, ...overrides }
  const tool = async <T>(name: string, args: Record<string, unknown>): Promise<T> => {
    try {
      // The first block is the answer; the server may add advice for a model after it.
      return JSON.parse((await callMcpBlocks(name, args, http))[0] ?? '') as T
    } catch (error) { throw readable(error) }
  }
  const look = (ids: number[]) => tool<Created>('haszno_studio_get', { ids })

  /** Asks until every one is finished or the time is up. A lost connection does not end it: the creation goes on in Haszno. */
  async function finished(first: Creation[]): Promise<Creation[]> {
    let now = first
    let waited = 0
    let lost = 0
    while (now.some((g) => !isDone(g)) && waited < WAIT_MS) {
      const open = now.filter((g) => !isDone(g))
      const ms = Math.min(...open.map((g) => g.askAgainAfterSeconds ?? 10)) * 1000
      await deps.sleep(ms)
      waited += ms
      try {
        const { creations } = await look(open.map((g) => g.id))
        now = now.map((g) => creations.find((fresh) => fresh.id === g.id) ?? g)
        lost = 0
      } catch (error) {
        if (++lost >= 5) throw error
      }
    }
    return now
  }

  async function save(creations: Creation[], dir: string): Promise<string[]> {
    mkdirSync(dir, { recursive: true })
    const files: string[] = []
    for (const g of creations) {
      if (g.state !== 'done' || !g.resultUrl) continue
      const url = new URL(g.resultUrl)
      if (url.protocol !== 'https:') throw new Error(`Nem https cím, ezért nem töltjük le: ${clean(g.resultUrl)}`)
      const res = await deps.fetchFn(url, { signal: AbortSignal.timeout(300_000) })
      if (!res.ok || Number(res.headers.get('content-length') ?? 0) > MAX_FILE_BYTES) throw new Error(`Nem sikerült letölteni (HTTP ${res.status}): ${clean(g.resultUrl)}`)
      const extension = /\.(png|jpe?g|webp|mp4|mov)$/i.exec(url.pathname)?.[1]?.toLowerCase() ?? (g.kind === 'video' ? 'mp4' : 'png')
      const file = join(dir, `haszno-${g.id}.${extension}`)
      writeFileSync(file, Buffer.from(await res.arrayBuffer()))
      files.push(file)
    }
    return files
  }

  /** The end of create and get: files, output, and exit code 1 if one of them failed. */
  async function report(result: Created, json: boolean, out?: string): Promise<void> {
    let files: string[] = []
    let failure: unknown
    if (out) {
      try { files = await save(result.creations, out) } catch (error) { failure = error }
    }
    if (json) printJson({ ...result, ...(out && { files }) })
    else {
      printLines([...lines(result.creations), ...files.map((file) => `Mentve: ${file}`)])
      const open = result.creations.filter((g) => !isDone(g)).map((g) => g.id)
      if (open.length) printLines([`Még készül. Később: haszno media get ${open.join(' ')} --wait`])
    }
    if (failure) failCli(failure, 1, { json, code: 'download_failed', hint: 'Az alkotás kész, és a Stúdióban is megvan: ne generáld újra.' })
    const missing = result.problems ?? []
    if (missing.length) failCli(`Nem található: ${missing.map((p) => `#${p.id}`).join(', ')}`, 1, { json })
    const failed = result.creations.filter((g) => g.state === 'failed')
    if (failed.length) failCli(`Nem minden alkotás készült el.${failed.some((g) => g.paidBy === 'haszno') ? ' A sikertelen ára visszakerül a Stúdió-egyenlegre.' : ''}`, 1, { json, code: 'creation_failed' })
  }

  /** A file of this machine goes up to the shop's pictures first; an address is passed on. */
  async function source(image: string, json: boolean): Promise<string> {
    if (/^https:\/\//i.test(image)) return image
    if (/^http:\/\//i.test(image)) return failCli('Csak https:// kezdetű képcím adható meg.', 2, { json })
    const bytes = readLocalFile(image, MAX_IMAGE_BYTES, 'A kép legfeljebb 4 MiB (4096 KiB) lehet. Kicsinyítsd a feltöltés előtt.', json)
    const type = imageType(bytes)
    if (!type) return failCli(`Ez a fájl a tartalma szerint nem kép: ${image}`, 2, { json })
    return (await uploadImage(bytes, type, 'image', http)).url
  }

  const media = program.command('media').description('Képek és videók generálása a Haszno Stúdióban, Haszno-kreditből')

  media.command('list', { isDefault: true })
    .description('A legutóbbi alkotások, a modellek és a keret')
    .addOption(new Option('--kind <fajta>', 'csak képek vagy csak videók').choices(['image', 'video']))
    .option('--limit <n>', 'legfeljebb ennyi alkotás', integer(1, 100), 12)
    .action(async ({ kind, limit }: { kind?: string; limit: number }, cmd: Command) => {
      await answer(cmd, http, () => tool<Overview>('haszno_studio_overview', { ...(kind && { kind }), limit }), (v) => [
        v.credits ? `Haszno-kredit: ${forints(v.credits.balanceHuf)} (ügynökök és a parancssor ma még: ${forints(v.credits.agentsMaySpendTodayHuf)})` : 'Haszno-kreditből most nem lehet generálni.',
        ...(!v.credits && v.ownHiggsfield ? ['Addig a korábban bekötött Higgsfield-fiókod fizethet: --pay own'] : []),
        `Modellek: ${v.models.map((m) => `${clean(m.id)} (${m.kind === 'video' ? 'videó' : 'kép'})`).join(', ')}`, '',
        ...(v.creations.length ? table(['ID', 'Állapot', 'Modell', 'Leírás', 'Cím'], v.creations.map((g) => [String(g.id), STATES[g.state] ?? clean(g.state), clean(g.model), cut(clean(g.prompt), 40), clean(g.resultUrl)])) : ['Még nincs alkotás.']),
        ...(v.more ? [`… és még ${v.more}`] : []), `Az összes: ${clean(v.page)}`,
      ])
    })

  media.command('create <leírás>')
    .description('Kép vagy videó generálása. PÉNZBE KERÜL: előbb kiírja az árat, és rákérdez')
    .addOption(new Option('--model <modell>', 'kép: marketing-image, soul-2; videó: seedance-2.5, kling-4.5, muse-video-2; csere egy kész videón: video-swap').choices(MODELS).default('marketing-image'))
    .option('--image <fájl|https-cím>', 'forráskép, többször is megadható', collect, [])
    .addOption(new Option('--swap <mit>', 'csere a --video címen lévő videón, az --image képre').choices(['background', 'character']))
    .option('--video <https-cím>', 'a boltod egyik kész videójának címe a cseréhez')
    .addOption(new Option('--aspect <arány>', 'képarány').choices(ASPECTS))
    .option('--resolution <felbontás>', 'a modell felbontásainak egyike')
    .option('--seconds <n>', 'a videó hossza', integer(3, 45))
    .option('--count <n>', 'ennyi változat; mindegyik külön kerül pénzbe', integer(1, 4), 1)
    .addOption(new Option('--pay <ki>', 'haszno: Haszno-kredit; own: a korábban bekötött Higgsfield-fiók').choices(['haszno', 'own']).hideHelp())
    .option('--max <Ft>', 'Haszno-kreditből összesen legfeljebb ennyi; fölötte nem indul el', integer(1, 1_000_000))
    .option('--yes', 'kérdés nélkül elindítja')
    .option('--no-wait', 'nem várja meg, amíg elkészül')
    .option('--out <mappa>', 'ide menti a kész fájlokat')
    .addHelpText('after', '\nPéldák:\n  haszno media create "white coffee maker on a marble counter, soft morning light" --image kave.jpg\n  haszno media create "slow push-in, steam rising" --model seedance-2.5 --image kave.jpg --aspect 9:16 --seconds 8 --out ./videok\n  haszno media create "a bright modern kitchen" --swap background --video <kész videó címe> --image konyha.jpg\n\nA kész alkotás a fiókod Stúdiójában is megvan. A leírást érdemes angolul írni.')
    .action(async (prompt: string, o: { model: string; image: string[]; swap?: string; video?: string; aspect?: string; resolution?: string; seconds?: number; count: number; pay?: string; max?: number; yes?: boolean; wait: boolean; out?: string }, cmd: Command) => {
      const json = wantsJson(cmd)
      requireLogin(http, json)
      if (o.image.length > 4) failCli('Legfeljebb 4 forráskép adható meg.', 2, { json })
      if (o.out && !o.wait) failCli('Az --out megvárja a kész fájlt, ezért nem fér össze a --no-wait kapcsolóval.', 2, { json })
      if (!!o.swap !== !!o.video || (o.swap && o.image.length !== 1)) failCli('A cseréhez együtt kell: --swap, --video és egy --image.', 2, { json })
      if (o.video && !/^https:\/\/[^?#]+$/i.test(o.video)) failCli('A --video egy https:// kezdetű cím legyen, „?” és „#” nélkül: egy kész videó címe a haszno media list szerint.', 2, { json })
      if (!o.swap && o.model === 'video-swap') failCli('A video-swap modellhez add meg: --swap, --video és egy --image.', 2, { json })
      // --swap has one model; naming another one is a mistake, not something to overrule silently.
      if (o.swap && cmd.getOptionValueSource('model') === 'cli' && o.model !== 'video-swap') failCli('A cseréhez hagyd el a --model kapcsolót.', 2, { json })
      let result: Created
      let confirmed: Record<string, unknown> | undefined
      try {
        const images: string[] = []
        for (const image of o.image) images.push(await source(image, json))
        const input = {
          model: o.swap ? 'video-swap' : o.model, prompt, count: o.count, ...(o.swap && { swap: { mode: o.swap, sourceVideoUrl: o.video } }), ...(images.length && { images }), ...(o.aspect && { aspect: o.aspect }),
          ...(o.resolution && { resolution: o.resolution }), ...(o.seconds && { durationSec: o.seconds }),
        }
        const price = await tool<Price>('haszno_studio_generate', { ...input, ...(o.pay && { pay: o.pay }) })
        const { money } = price
        const own = price.confirmWith.pay === 'own'
        const cost = !money ? 'ismeretlen' : money.currency === 'HUF' ? forints(money.amount) : `${money.amount} ${clean(money.currency)}`
        const text = `Ára: ${cost} (${own ? 'a bolt saját Higgsfield-egyenlegéből' : `Haszno-kreditből, egyenleg: ${forints(price.balanceHuf ?? 0)}`})`
        if (price.willBeRefused) return failCli(`${text}. Ez most nem indítható: nincs elég kredit, vagy elfogyott a napi keret.`, 1, { json, code: 'not_enough_credits', hint: 'haszno media list; kredit: https://haszno.com/app/ajanlas' })
        if (own && o.max !== undefined) return failCli(`${text}. A --max határ forintban van, ezt pedig dollárban fizetnéd, ezért nem indult el.`, 1, { json, code: 'max_needs_credits', hint: 'Hagyd el a --max kapcsolót, és add meg: --pay own' })
        // Without --pay the server chooses. A script that was written for credits must not start charging the shop's own account.
        if (own && o.yes && !o.pay) return failCli(`${text}. Haszno-kreditből most nem lehet fizetni, ezért kérdés nélkül nem indul el.`, 1, { json, code: 'pay_required', hint: 'Ha így is jó: --pay own' })
        if (o.max !== undefined && (money?.amount ?? Infinity) > o.max) return failCli(`${text}. Ez több, mint a megadott ${forints(o.max)}, ezért nem indult el.`, 1, { json, code: 'over_max' })
        if (!json) process.stderr.write(`${text}\n`)
        if (!o.yes && json) printJson(price)
        if (!o.yes && (json || !(await deps.confirm('Elindítsam? (i/n) ')))) return declined(json, !json && process.stdin.isTTY === true)
        confirmed = { ...input, ...price.confirmWith, confirm: true }
        result = await tool<Created>('haszno_studio_generate', confirmed)
      } catch (error) {
        // The answer to the paid call may be lost although it started: the list tells, a second create would pay again.
        return failCli(error, 1, { json, ...(confirmed && (error instanceof Refusal ? error.uncertain : !(error instanceof McpToolError)) && { hint: 'Lehet, hogy elindult. Mielőtt újra próbálod, nézd meg: haszno media list' }) })
      }
      if (o.wait) {
        const ids = result.creations.map((g) => g.id).join(' ')
        if (!json) process.stderr.write(`Elindult (${result.creations.map((g) => `#${g.id}`).join(', ')}), várok, amíg elkészül…\n`)
        try { result = { ...result, creations: await finished(result.creations) } } catch (error) {
          return failCli(error, 1, { json, hint: `Az alkotás készül tovább. Később: haszno media get ${ids} --wait` })
        }
      }
      await report(result, json, o.out)
    })

  media.command('get <id...>')
    .description('Elkészült-e, és hol a fájl')
    .option('--wait', 'megvárja, amíg elkészül')
    .option('--out <mappa>', 'ide menti a kész fájlokat')
    .action(async (ids: string[], { wait, out }: { wait?: boolean; out?: string }, cmd: Command) => {
      const json = wantsJson(cmd)
      requireLogin(http, json)
      const wanted = ids.map((id) => Number(id.replace(/^#/, '')))
      if (wanted.length > 4 || wanted.some((id) => !Number.isInteger(id) || id < 1)) failCli('Legfeljebb 4 azonosítót adj meg, ahogy a haszno media list mutatja.', 2, { json })
      let result: Created
      try {
        result = await look(wanted)
        if (wait) result = { ...result, creations: await finished(result.creations) }
      } catch (error) { return failCli(readable(error), 1, { json }) }
      await report(result, json, out)
    })
}
