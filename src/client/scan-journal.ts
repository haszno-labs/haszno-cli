/**
 * What a barcode scanner has read, on this machine until the server has it.
 *
 * Every scan is written to the file before anything else happens with it, so a closed terminal or a lost connection loses
 * nothing. A lot is noted with its request id before it is sent: sent again under the same id, the server counts it once.
 */
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, truncateSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { CONFIG_PATH, configRoot, profilesDir } from './config.js'
import { CodedError } from './error.js'

const key = z.string().min(1)
const time = z.int().nonnegative()
const quantity = z.int().positive()
const item = z.strictObject({ productId: key, variantId: key.nullable(), name: z.string(), code: key, counted: quantity, at: time })
const lot = z.strictObject({ id: key, at: time, items: z.array(item).min(1) })
const out = z.strictObject({ code: key, quantity, reason: z.enum(['unknown', 'ambiguous', 'refused', 'doubtful']), message: z.string().optional() })
const taken = z.record(key, quantity)
const event = z.discriminatedUnion('t', [
  z.strictObject({ t: z.literal('scan'), code: key, at: time }),
  lot.extend({ t: z.literal('lot'), taken }).refine(e =>
    Object.keys(e.taken).length === e.items.length && new Set(e.items.map(i => i.code)).size === e.items.length &&
    e.items.every(i => e.taken[i.code] === i.counted)),
  z.strictObject({ t: z.literal('done'), id: key }),
  z.strictObject({ t: z.literal('split'), id: key, lots: z.array(lot).min(2) }),
  z.strictObject({ t: z.literal('old'), id: key }),
  z.strictObject({ t: z.literal('left'), taken: taken.optional(), id: key.optional(), out })
    .refine(e => e.id ? !e.taken && e.out.reason === 'refused'
      : e.taken && Object.keys(e.taken).length === 1 && e.taken[e.out.code] === e.out.quantity &&
        (e.out.reason === 'unknown' || e.out.reason === 'ambiguous')),
])
export type LotItem = z.infer<typeof item>
export type Lot = z.infer<typeof lot>
export type LeftOut = z.infer<typeof out>
type Entry = z.infer<typeof event>

const corrupt = () => new CodedError('Sérült beolvasási napló. Ellenőrizd a leltárt a folytatás előtt.', 'scan_corrupt')

/** Only accept a strict prefix of the compact JSON emitted by note(), in writer order.
 * Never infer truncation from a closing brace or a runtime-specific JSON error message. */
function torn(line: string, partialUtf8: boolean): boolean {
  const end = Symbol('incomplete')
  let pos = 0
  function literal(...choices: string[]): string {
    for (const value of choices) {
      if (line.startsWith(value, pos)) {
        pos += value.length
        return value
      }
      if (!partialUtf8 && value.startsWith(line.slice(pos))) throw end
    }
    throw corrupt()
  }
  function string(allowEmpty = false) {
    literal('"')
    const start = pos
    while (pos < line.length) {
      const c = line[pos++]
      if (c === '"') {
        if (!allowEmpty && pos === start + 1) throw corrupt()
        return
      }
      if (c < ' ') throw corrupt()
      if (c === '\\' && literal('"', '\\', 'b', 'f', 'n', 'r', 't', 'u') === 'u') {
        for (let i = 0; i < 4; i++) literal(...'0123456789abcdef')
      }
    }
    throw end
  }
  function number(positive = false) {
    if (pos === line.length && !partialUtf8) throw end
    const digits = /^\d+/.exec(line.slice(pos))?.[0]
    if (!digits || !Number.isSafeInteger(Number(digits)) || (digits.startsWith('0') && (positive || digits.length > 1))) throw corrupt()
    pos += digits.length
  }
  function list(value: () => void, close: string) {
    do { value() } while (literal(',', close) === ',')
  }
  function counts() {
    literal('{')
    list(() => { string(); literal(':'); number(true) }, '}')
  }
  function items() {
    literal(',"items":[')
    list(() => {
      literal('{"productId":'); string(); literal(',"variantId":')
      if (line[pos] === 'n') literal('null')
      else string()
      literal(',"name":'); string(true); literal(',"code":'); string()
      literal(',"counted":'); number(true); literal(',"at":'); number(); literal('}')
    }, ']')
  }
  try {
    literal('{"t":')
    const type = literal('"scan"', '"lot"', '"done"', '"old"', '"split"', '"left"')
    if (type === '"scan"') {
      literal(',"code":'); string(); literal(',"at":'); number()
    } else if (type === '"left"') {
      if (literal(',"id":', ',"taken":') === ',"id":') string()
      else counts()
      literal(',"out":{"code":'); string(); literal(',"quantity":'); number(true)
      literal(',"reason":')
      if (literal('"unknown"', '"ambiguous"', '"refused"') === '"refused"') {
        literal(',"message":'); string(true)
      }
      literal('}')
    } else {
      literal(',"id":'); string()
      if (type === '"lot"') {
        literal(',"at":'); number(); literal(',"taken":'); counts(); items()
      } else if (type === '"split"') {
        literal(',"lots":[')
        list(() => { literal('{"id":'); string(); literal(',"at":'); number(); items(); literal('}') }, ']')
      }
    }
    literal('}')
    return false
  } catch (error) {
    return error === end
  }
}

/** The server forgets a request id after 7 days, and would then count the same lot again. */
const RESEND_MS = 6 * 86_400_000
/** A lock is empty only for the moment in which its owner writes it. */
const EMPTY_MS = 10_000

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** Publish an already populated directory atomically. A delayed reaper can only
 * unlink the dead owner's unique marker; rmdir cannot remove a new owner's directory. */
function acquire(lock: string): () => void {
  const busy = (path: string) => new CodedError(`Ehhez a bolthoz már fut egy beolvasás ezen a gépen. Azt fejezd be előbb. Zárolás: ${path}`, 'scan_running')
  function retire(path: string) {
    try {
      const stat = statSync(path)
      if (!stat.isDirectory()) {
        // Legacy PID files, including a crash during the old recovery protocol.
        const pid = Number(readFileSync(path, 'utf8'))
        if (Number.isSafeInteger(pid) && pid > 0 && pid !== process.pid
          ? alive(pid) : Date.now() - stat.mtimeMs < EMPTY_MS) throw busy(path)
        unlinkSync(path) // cannot unlink a replacement directory
        return
      }
      const owners = readdirSync(path)
      if (owners.length) {
        const owner = owners[0]
        const match = /^(\d+)-[a-f0-9-]+$/.exec(owner)
        if (!match || owners.length !== 1) throw busy(path)
        const pid = Number(match[1])
        const previousProcess = pid === process.pid && statSync(join(path, owner)).mtimeMs < Date.now() - process.uptime() * 1000 - 1000
        if (!previousProcess && alive(pid)) throw busy(path)
        unlinkSync(join(path, owner))
      }
      rmdirSync(path)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT') return
      if (['ENOTEMPTY', 'EISDIR', 'ENOTDIR'].includes(code ?? '')) throw busy(path)
      throw error
    }
  }
  retire(lock + '.recover')
  retire(lock)
  const temp = mkdtempSync(lock + '-')
  const owner = `${process.pid}-${randomUUID()}`
  try {
    writeFileSync(join(temp, owner), '', { mode: 0o600 })
    renameSync(temp, lock)
  } catch (error) {
    rmSync(temp, { recursive: true, force: true })
    if (existsSync(lock)) throw busy(lock)
    throw error
  }
  return () => {
    unlinkSync(join(lock, owner))
    try { rmdirSync(lock) } catch (error) {
      // A contender may already have removed or populated the empty directory.
      if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
    }
  }
}

export class ScanJournal {
  private readonly issued = new Set<string>()
  /** Scans not looked up yet: code → when each was read. */
  readonly pending = new Map<string, number[]>()
  /** Noted, and not confirmed by the server. */
  readonly lots = new Map<string, Lot>()
  readonly left: LeftOut[] = []

  private constructor(readonly file: string, private readonly release: () => void, inspectOnly = false) {
    let bytes: Buffer
    try {
      bytes = readFileSync(file)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw error
    }
    const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
    for (let start = 0; start < bytes.length;) {
      const newline = bytes.indexOf(10, start)
      const tail = newline < 0
      const raw = bytes.subarray(start, tail ? bytes.length : newline)
      let line: string
      try { line = decoder.decode(raw, { stream: tail }) } catch { throw corrupt() }
      const partialUtf8 = tail && Buffer.byteLength(line) !== raw.length
      let value: unknown
      try {
        if (partialUtf8) throw corrupt()
        value = JSON.parse(line)
      } catch {
        if (!tail || !torn(line, partialUtf8)) throw corrupt()
        if (!inspectOnly) {
          writeFileSync(`${file}.torn-${randomUUID()}`, raw, { flag: 'wx', mode: 0o600 })
          truncateSync(file, start)
        }
        return
      }
      const parsed = event.safeParse(value)
      if (!parsed.success) throw corrupt()
      this.apply(parsed.data)
      if (tail) {
        if (!inspectOnly) appendFileSync(file, '\n')
        return
      }
      start = newline + 1
    }
  }

  /** Throws while another running command reads into the same file. */
  static open(baseUrl: string, storeId: number, inspectOnly = false): ScanJournal {
    const name = `stock-count-${new URL(baseUrl).host.replace(/[^\w.-]/g, '_')}-${storeId}.jsonl`
    const file = join(dirname(CONFIG_PATH), name)
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    // Keep pending scans private but serialize access to the same store across profiles.
    const release = acquire(join(configRoot, `${name}.lock`))
    try {
      // Check pending state under the shared lock; never replay another login's entries.
      const dirs = [configRoot]
      if (existsSync(profilesDir)) {
        for (const entry of readdirSync(profilesDir, { withFileTypes: true })) {
          if (entry.isDirectory()) dirs.push(join(profilesDir, entry.name))
        }
      }
      if (dirs.some(dir => {
        const other = join(dir, name)
        if (other === file) return false
        try { return new ScanJournal(other, release, true).waiting > 0 } catch { return true }
      })) {
        throw new CodedError('Egy másik profilban félbemaradt a beolvasás. Előbb ott fejezd be a --scan paranccsal.', 'scan_pending')
      }
      return new ScanJournal(file, release, inspectOnly)
    } catch (error) {
      release()
      throw error
    }
  }

  /** Lots that must not be sent again. */
  get tooOld(): Lot[] {
    return [...this.lots.values()].filter((lot) => !(Date.now() - lot.at < RESEND_MS))
  }

  /** Scans that the server has not confirmed. */
  get waiting(): number {
    return [...this.pending.values()].reduce((n, times) => n + times.length, 0) + [...this.lots.values()].reduce((n, lot) => n + lot.items.reduce((sum, i) => sum + i.counted, 0), 0)
  }

  note(...entries: Entry[]): void {
    appendFileSync(this.file, entries.map((entry) => `${JSON.stringify(entry)}\n`).join(''), { mode: 0o600 })
    for (const entry of entries) this.apply(entry)
  }

  close(finished: boolean): void {
    try {
      if (finished) rmSync(this.file, { force: true })
    } finally { this.release() }
  }

  private apply(entry: Entry): void {
    if ('at' in entry && entry.at > Date.now()) throw corrupt()
    if (entry.t === 'scan') {
      this.pending.set(entry.code, [...this.pending.get(entry.code) ?? [], entry.at])
      return
    }
    if (entry.t === 'lot') {
      if (this.issued.has(entry.id) || entry.items.some(item => {
        const times = this.pending.get(item.code)
        return !times || times[0] !== item.at || times.slice(0, item.counted).some(at => at > entry.at)
      })) throw corrupt()
      this.issued.add(entry.id)
    } else if (entry.id) {
      const parent = this.lots.get(entry.id)
      if (!parent) throw corrupt()
      if (entry.t === 'old' && Date.now() - parent.at < RESEND_MS) throw corrupt()
      if (entry.t === 'split' && (new Set(entry.lots.map(l => l.id)).size !== parent.items.length ||
        entry.lots.length !== parent.items.length ||
        entry.lots.some((l, i) => this.issued.has(l.id) || l.at < parent.at || l.at > Date.now() ||
          !isDeepStrictEqual(l.items, [parent.items[i]])))) throw corrupt()
      if (entry.t === 'split') for (const child of entry.lots) this.issued.add(child.id)
      if (entry.t === 'left' && (parent.items.length !== 1 || parent.items[0].code !== entry.out.code ||
        parent.items[0].counted !== entry.out.quantity)) throw corrupt()
    }
    if (entry.t === 'old') {
      for (const { code, counted } of this.lots.get(entry.id)?.items ?? []) this.left.push({ code, quantity: counted, reason: 'doubtful' })
      this.lots.delete(entry.id)
      return
    }
    if (entry.t === 'done' || entry.t === 'split') {
      this.lots.delete(entry.id)
      if (entry.t === 'split') for (const lot of entry.lots) this.lots.set(lot.id, lot)
      return
    }
    for (const [code, n] of Object.entries(entry.taken ?? {})) {
      const scans = this.pending.get(code)
      if (!scans || scans.length < n) throw corrupt()
      const rest = scans.slice(n)
      if (rest.length) this.pending.set(code, rest)
      else this.pending.delete(code)
    }
    if (entry.t === 'lot') this.lots.set(entry.id, { id: entry.id, at: entry.at, items: entry.items })
    else {
      if (entry.id) this.lots.delete(entry.id)
      this.left.push(entry.out)
    }
  }
}
