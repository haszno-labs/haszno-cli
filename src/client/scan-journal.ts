/**
 * What a barcode scanner has read, on this machine until the server has it.
 *
 * Every scan is written to the file before anything else happens with it, so a closed terminal or a lost connection loses
 * nothing. A lot is noted with its request id before it is sent: sent again under the same id, the server counts it once.
 */
import { appendFileSync, closeSync, mkdirSync, openSync, readFileSync, rmSync, writeSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { CONFIG_PATH } from './config.js'

export interface LotItem { productId: string; variantId: string | null; counted: number; at: number; code: string; name: string }
export interface Lot { id: string; items: LotItem[] }
export interface LeftOut { code: string; quantity: number; reason: 'unknown' | 'ambiguous' | 'refused'; message?: string }
type Taken = Record<string, number>
type Entry =
  | { t: 'scan'; code: string; at: number }
  /** `taken`: how many scans of each code it stands for. */
  | ({ t: 'lot'; taken: Taken } & Lot)
  | { t: 'done'; id: string }
  /** The server refused the lot as a whole, so nothing of it was counted: each item goes on its own. */
  | { t: 'split'; id: string; lots: Lot[] }
  | { t: 'left'; taken?: Taken; id?: string; out: LeftOut }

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

  private constructor(readonly file: string) {
    let text = ''
    try {
      text = readFileSync(file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    for (const line of text.split('\n')) {
      // Only the last line can be half written.
      try { if (line) this.apply(JSON.parse(line) as Entry) } catch { /* that scan was never confirmed on the screen */ }
    }
    // What is added next must not continue a half line.
    if (text && !text.endsWith('\n')) appendFileSync(file, '\n')
  }

  /** undefined: another running command reads into the same file. */
  static open(baseUrl: string, storeId: number): ScanJournal | undefined {
    const file = join(dirname(CONFIG_PATH), `stock-count-${new URL(baseUrl).host.replace(/[^\w.-]/g, '_')}-${storeId}.jsonl`)
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    const lock = `${file}.lock`
    for (let attempt = 0; ; attempt++) {
      try {
        const fd = openSync(lock, 'wx', 0o600)
        writeSync(fd, String(process.pid))
        closeSync(fd)
        return new ScanJournal(file)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || attempt) throw error
        if (alive(Number(readFileSync(lock, 'utf8')) || process.pid)) return undefined
        rmSync(lock, { force: true })
      }
    }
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
    rmSync(`${this.file}.lock`, { force: true })
  }

  private apply(entry: Entry): void {
    if (entry.t === 'scan') {
      this.pending.set(entry.code, [...this.pending.get(entry.code) ?? [], entry.at])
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
    if (entry.t === 'lot') this.lots.set(entry.id, { id: entry.id, items: entry.items })
    else {
      if (entry.id) this.lots.delete(entry.id)
      this.left.push(entry.out)
    }
  }
}
