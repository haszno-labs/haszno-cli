/**
 * What a barcode scanner has read, on this machine until the server has it.
 *
 * Every scan is written to the file before anything else happens with it, so a closed terminal or a lost connection loses
 * nothing. A lot is noted with its request id before it is sent: sent again under the same id, the server counts it once.
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { CONFIG_PATH, configRoot, profilesDir } from './config.js'
import { CodedError } from './error.js'

export interface LotItem { productId: string; variantId: string | null; counted: number; at: number; code: string; name: string }
/** `at`: when it was noted, so before it was first sent. */
export interface Lot { id: string; at: number; items: LotItem[] }
export interface LeftOut { code: string; quantity: number; reason: 'unknown' | 'ambiguous' | 'refused' | 'doubtful'; message?: string }
type Taken = Record<string, number>
type Entry =
  | { t: 'scan'; code: string; at: number }
  /** `taken`: how many scans of each code it stands for. */
  | ({ t: 'lot'; taken: Taken } & Lot)
  | { t: 'done'; id: string }
  /** The server refused the lot as a whole, so nothing of it was counted: each item goes on its own. */
  | { t: 'split'; id: string; lots: Lot[] }
  /** Too old to be sent again: nobody can tell whether it was counted. */
  | { t: 'old'; id: string }
  | { t: 'left'; taken?: Taken; id?: string; out: LeftOut }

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

export class ScanJournal {
  /** Scans not looked up yet: code → when each was read. */
  readonly pending = new Map<string, number[]>()
  /** Noted, and not confirmed by the server. */
  readonly lots = new Map<string, Lot>()
  readonly left: LeftOut[] = []

  private constructor(readonly file: string, private readonly lock: string, inspectOnly = false) {
    let text = ''
    try {
      text = readFileSync(file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    const lines = text.split('\n')
    for (const [index, line] of lines.entries()) {
      if (!line) continue
      let entry: Entry
      try { entry = JSON.parse(line) as Entry } catch {
        // note() writes one JSON object per line. A torn final append was never confirmed.
        if (index === lines.length - 1 && line.startsWith('{') && !line.endsWith('}')) {
          text = text.slice(0, -line.length)
          if (!inspectOnly) truncateSync(file, Buffer.byteLength(text))
          break
        }
        throw new CodedError('Sérült beolvasási napló. Ellenőrizd a leltárt a folytatás előtt.', 'scan_corrupt')
      }
      this.apply(entry)
    }
    // What is added next must not continue a half line.
    if (!inspectOnly && text && !text.endsWith('\n')) appendFileSync(file, '\n')
  }

  /** Throws while another running command reads into the same file. */
  static open(baseUrl: string, storeId: number, inspectOnly = false): ScanJournal {
    const name = `stock-count-${new URL(baseUrl).host.replace(/[^\w.-]/g, '_')}-${storeId}.jsonl`
    const file = join(dirname(CONFIG_PATH), name)
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    // Keep pending scans private but serialize access to the same store across profiles.
    const lock = join(configRoot, `${name}.lock`)
    const busy = () => new CodedError(`Ehhez a bolthoz már fut egy beolvasás ezen a gépen. Azt fejezd be előbb. Ha biztosan nem fut, töröld ezt a fájlt: ${lock}`, 'scan_running')
    const take = () => writeFileSync(lock, String(process.pid), { flag: 'wx', mode: 0o600 })
    try {
      take()
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      try {
        const owner = readFileSync(lock, 'utf8')
        const pid = Number(owner)
        // Our own number is left from an earlier process: this one has not locked anything yet.
        if (pid > 0 ? pid !== process.pid && alive(pid) : Date.now() - statSync(lock).mtimeMs < EMPTY_MS) throw busy()
        const aside = `${lock}.${process.pid}`
        renameSync(lock, aside)
        const moved = readFileSync(aside, 'utf8')
        rmSync(aside, { force: true })
        // Another command was quicker and this is its new lock: it goes back.
        if (moved !== owner) {
          writeFileSync(lock, moved, { flag: 'wx', mode: 0o600 })
          throw busy()
        }
        take()
      } catch (again) {
        throw ['EEXIST', 'ENOENT'].includes((again as NodeJS.ErrnoException).code ?? '') ? busy() : again
      }
    }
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
        try { return new ScanJournal(other, lock, true).waiting > 0 } catch { return true }
      })) {
        throw new CodedError('Egy másik profilban félbemaradt a beolvasás. Előbb ott fejezd be a --scan paranccsal.', 'scan_pending')
      }
      return new ScanJournal(file, lock, inspectOnly)
    } catch (error) {
      rmSync(lock, { force: true })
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
    if (finished) rmSync(this.file, { force: true })
    rmSync(this.lock, { force: true })
  }

  private apply(entry: Entry): void {
    if (entry.t === 'scan') {
      this.pending.set(entry.code, [...this.pending.get(entry.code) ?? [], entry.at])
      return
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
      const rest = (this.pending.get(code) ?? []).slice(n)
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
