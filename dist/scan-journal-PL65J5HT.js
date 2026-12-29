#!/usr/bin/env node
import {
  CodedError
} from "./chunk-77DMYDO4.js";
import {
  CONFIG_PATH,
  configRoot,
  profilesDir
} from "./chunk-PQOAEPGR.js";

// src/client/scan-journal.ts
import { randomUUID } from "crypto";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, truncateSync, unlinkSync, writeFileSync } from "fs";
import { dirname, join } from "path";
import { isDeepStrictEqual } from "util";
import { z } from "zod";
var key = z.string().min(1);
var time = z.int().nonnegative();
var quantity = z.int().positive();
var item = z.strictObject({ productId: key, variantId: key.nullable(), name: z.string(), code: key, counted: quantity, at: time });
var lot = z.strictObject({ id: key, at: time, items: z.array(item).min(1) });
var out = z.strictObject({ code: key, quantity, reason: z.enum(["unknown", "ambiguous", "refused", "doubtful"]), message: z.string().optional() });
var taken = z.record(key, quantity);
var event = z.discriminatedUnion("t", [
  z.strictObject({ t: z.literal("scan"), code: key, at: time }),
  lot.extend({ t: z.literal("lot"), taken }).refine((e) => Object.keys(e.taken).length === e.items.length && new Set(e.items.map((i) => i.code)).size === e.items.length && e.items.every((i) => e.taken[i.code] === i.counted)),
  z.strictObject({ t: z.literal("done"), id: key }),
  z.strictObject({ t: z.literal("split"), id: key, lots: z.array(lot).min(2) }),
  z.strictObject({ t: z.literal("old"), id: key }),
  z.strictObject({ t: z.literal("left"), taken: taken.optional(), id: key.optional(), out }).refine((e) => e.id ? !e.taken && e.out.reason === "refused" : e.taken && Object.keys(e.taken).length === 1 && e.taken[e.out.code] === e.out.quantity && (e.out.reason === "unknown" || e.out.reason === "ambiguous"))
]);
var corrupt = () => new CodedError("S\xE9r\xFClt beolvas\xE1si napl\xF3. Ellen\u0151rizd a lelt\xE1rt a folytat\xE1s el\u0151tt.", "scan_corrupt");
function torn(line, partialUtf8) {
  const end = /* @__PURE__ */ Symbol("incomplete");
  let pos = 0;
  function literal(...choices) {
    for (const value of choices) {
      if (line.startsWith(value, pos)) {
        pos += value.length;
        return value;
      }
      if (!partialUtf8 && value.startsWith(line.slice(pos))) throw end;
    }
    throw corrupt();
  }
  function string(allowEmpty = false) {
    literal('"');
    const start = pos;
    while (pos < line.length) {
      const c = line[pos++];
      if (c === '"') {
        if (!allowEmpty && pos === start + 1) throw corrupt();
        return;
      }
      if (c < " ") throw corrupt();
      if (c === "\\" && literal('"', "\\", "b", "f", "n", "r", "t", "u") === "u") {
        for (let i = 0; i < 4; i++) literal(..."0123456789abcdef");
      }
    }
    throw end;
  }
  function number(positive = false) {
    if (pos === line.length && !partialUtf8) throw end;
    const digits = /^\d+/.exec(line.slice(pos))?.[0];
    if (!digits || !Number.isSafeInteger(Number(digits)) || digits.startsWith("0") && (positive || digits.length > 1)) throw corrupt();
    pos += digits.length;
  }
  function list(value, close) {
    do {
      value();
    } while (literal(",", close) === ",");
  }
  function counts() {
    literal("{");
    list(() => {
      string();
      literal(":");
      number(true);
    }, "}");
  }
  function items() {
    literal(',"items":[');
    list(() => {
      literal('{"productId":');
      string();
      literal(',"variantId":');
      if (line[pos] === "n") literal("null");
      else string();
      literal(',"name":');
      string(true);
      literal(',"code":');
      string();
      literal(',"counted":');
      number(true);
      literal(',"at":');
      number();
      literal("}");
    }, "]");
  }
  try {
    literal('{"t":');
    const type = literal('"scan"', '"lot"', '"done"', '"old"', '"split"', '"left"');
    if (type === '"scan"') {
      literal(',"code":');
      string();
      literal(',"at":');
      number();
    } else if (type === '"left"') {
      if (literal(',"id":', ',"taken":') === ',"id":') string();
      else counts();
      literal(',"out":{"code":');
      string();
      literal(',"quantity":');
      number(true);
      literal(',"reason":');
      if (literal('"unknown"', '"ambiguous"', '"refused"') === '"refused"') {
        literal(',"message":');
        string(true);
      }
      literal("}");
    } else {
      literal(',"id":');
      string();
      if (type === '"lot"') {
        literal(',"at":');
        number();
        literal(',"taken":');
        counts();
        items();
      } else if (type === '"split"') {
        literal(',"lots":[');
        list(() => {
          literal('{"id":');
          string();
          literal(',"at":');
          number();
          items();
          literal("}");
        }, "]");
      }
    }
    literal("}");
    return false;
  } catch (error) {
    return error === end;
  }
}
var RESEND_MS = 6 * 864e5;
var EMPTY_MS = 1e4;
var alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
};
function acquire(lock) {
  const busy = (path) => new CodedError(`Ehhez a bolthoz m\xE1r fut egy beolvas\xE1s ezen a g\xE9pen. Azt fejezd be el\u0151bb. Z\xE1rol\xE1s: ${path}`, "scan_running");
  function retire(path) {
    try {
      const stat = statSync(path);
      if (!stat.isDirectory()) {
        const pid = Number(readFileSync(path, "utf8"));
        if (Number.isSafeInteger(pid) && pid > 0 && pid !== process.pid ? alive(pid) : Date.now() - stat.mtimeMs < EMPTY_MS) throw busy(path);
        unlinkSync(path);
        return;
      }
      const owners = readdirSync(path);
      if (owners.length) {
        const owner2 = owners[0];
        const match = /^(\d+)-[a-f0-9-]+$/.exec(owner2);
        if (!match || owners.length !== 1) throw busy(path);
        const pid = Number(match[1]);
        const previousProcess = pid === process.pid && statSync(join(path, owner2)).mtimeMs < Date.now() - process.uptime() * 1e3 - 1e3;
        if (!previousProcess && alive(pid)) throw busy(path);
        unlinkSync(join(path, owner2));
      }
      rmdirSync(path);
    } catch (error) {
      const code = error.code;
      if (code === "ENOENT") return;
      if (["ENOTEMPTY", "EISDIR", "ENOTDIR"].includes(code ?? "")) throw busy(path);
      throw error;
    }
  }
  retire(lock + ".recover");
  retire(lock);
  const temp = mkdtempSync(lock + "-");
  const owner = `${process.pid}-${randomUUID()}`;
  try {
    writeFileSync(join(temp, owner), "", { mode: 384 });
    renameSync(temp, lock);
  } catch (error) {
    rmSync(temp, { recursive: true, force: true });
    if (existsSync(lock)) throw busy(lock);
    throw error;
  }
  return () => {
    unlinkSync(join(lock, owner));
    try {
      rmdirSync(lock);
    } catch (error) {
      if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes(error.code ?? "")) throw error;
    }
  };
}
var ScanJournal = class _ScanJournal {
  constructor(file, release, inspectOnly = false) {
    this.file = file;
    this.release = release;
    let bytes;
    try {
      bytes = readFileSync(file);
    } catch (error) {
      if (error.code === "ENOENT") return;
      throw error;
    }
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    for (let start = 0; start < bytes.length; ) {
      const newline = bytes.indexOf(10, start);
      const tail = newline < 0;
      const raw = bytes.subarray(start, tail ? bytes.length : newline);
      let line;
      try {
        line = decoder.decode(raw, { stream: tail });
      } catch {
        throw corrupt();
      }
      const partialUtf8 = tail && Buffer.byteLength(line) !== raw.length;
      let value;
      try {
        if (partialUtf8) throw corrupt();
        value = JSON.parse(line);
      } catch {
        if (!tail || !torn(line, partialUtf8)) throw corrupt();
        if (!inspectOnly) {
          writeFileSync(`${file}.torn-${randomUUID()}`, raw, { flag: "wx", mode: 384 });
          truncateSync(file, start);
        }
        return;
      }
      const parsed = event.safeParse(value);
      if (!parsed.success) throw corrupt();
      this.apply(parsed.data);
      if (tail) {
        if (!inspectOnly) appendFileSync(file, "\n");
        return;
      }
      start = newline + 1;
    }
  }
  file;
  release;
  issued = /* @__PURE__ */ new Set();
  /** Scans not looked up yet: code → when each was read. */
  pending = /* @__PURE__ */ new Map();
  /** Noted, and not confirmed by the server. */
  lots = /* @__PURE__ */ new Map();
  left = [];
  /** Throws while another running command reads into the same file. */
  static open(baseUrl, storeId, inspectOnly = false) {
    const name = `stock-count-${new URL(baseUrl).host.replace(/[^\w.-]/g, "_")}-${storeId}.jsonl`;
    const file = join(dirname(CONFIG_PATH), name);
    mkdirSync(dirname(file), { recursive: true, mode: 448 });
    const release = acquire(join(configRoot, `${name}.lock`));
    try {
      const dirs = [configRoot];
      if (existsSync(profilesDir)) {
        for (const entry of readdirSync(profilesDir, { withFileTypes: true })) {
          if (entry.isDirectory()) dirs.push(join(profilesDir, entry.name));
        }
      }
      if (dirs.some((dir) => {
        const other = join(dir, name);
        if (other === file) return false;
        try {
          return new _ScanJournal(other, release, true).waiting > 0;
        } catch {
          return true;
        }
      })) {
        throw new CodedError("Egy m\xE1sik profilban f\xE9lbemaradt a beolvas\xE1s. El\u0151bb ott fejezd be a --scan paranccsal.", "scan_pending");
      }
      return new _ScanJournal(file, release, inspectOnly);
    } catch (error) {
      release();
      throw error;
    }
  }
  /** Lots that must not be sent again. */
  get tooOld() {
    return [...this.lots.values()].filter((lot2) => !(Date.now() - lot2.at < RESEND_MS));
  }
  /** Scans that the server has not confirmed. */
  get waiting() {
    return [...this.pending.values()].reduce((n, times) => n + times.length, 0) + [...this.lots.values()].reduce((n, lot2) => n + lot2.items.reduce((sum, i) => sum + i.counted, 0), 0);
  }
  note(...entries) {
    appendFileSync(this.file, entries.map((entry) => `${JSON.stringify(entry)}
`).join(""), { mode: 384 });
    for (const entry of entries) this.apply(entry);
  }
  close(finished) {
    try {
      if (finished) rmSync(this.file, { force: true });
    } finally {
      this.release();
    }
  }
  apply(entry) {
    if ("at" in entry && entry.at > Date.now()) throw corrupt();
    if (entry.t === "scan") {
      this.pending.set(entry.code, [...this.pending.get(entry.code) ?? [], entry.at]);
      return;
    }
    if (entry.t === "lot") {
      if (this.issued.has(entry.id) || entry.items.some((item2) => {
        const times = this.pending.get(item2.code);
        return !times || times[0] !== item2.at || times.slice(0, item2.counted).some((at) => at > entry.at);
      })) throw corrupt();
      this.issued.add(entry.id);
    } else if (entry.id) {
      const parent = this.lots.get(entry.id);
      if (!parent) throw corrupt();
      if (entry.t === "old" && Date.now() - parent.at < RESEND_MS) throw corrupt();
      if (entry.t === "split" && (new Set(entry.lots.map((l) => l.id)).size !== parent.items.length || entry.lots.length !== parent.items.length || entry.lots.some((l, i) => this.issued.has(l.id) || l.at < parent.at || l.at > Date.now() || !isDeepStrictEqual(l.items, [parent.items[i]])))) throw corrupt();
      if (entry.t === "split") for (const child of entry.lots) this.issued.add(child.id);
      if (entry.t === "left" && (parent.items.length !== 1 || parent.items[0].code !== entry.out.code || parent.items[0].counted !== entry.out.quantity)) throw corrupt();
    }
    if (entry.t === "old") {
      for (const { code, counted } of this.lots.get(entry.id)?.items ?? []) this.left.push({ code, quantity: counted, reason: "doubtful" });
      this.lots.delete(entry.id);
      return;
    }
    if (entry.t === "done" || entry.t === "split") {
      this.lots.delete(entry.id);
      if (entry.t === "split") for (const lot2 of entry.lots) this.lots.set(lot2.id, lot2);
      return;
    }
    for (const [code, n] of Object.entries(entry.taken ?? {})) {
      const scans = this.pending.get(code);
      if (!scans || scans.length < n) throw corrupt();
      const rest = scans.slice(n);
      if (rest.length) this.pending.set(code, rest);
      else this.pending.delete(code);
    }
    if (entry.t === "lot") this.lots.set(entry.id, { id: entry.id, at: entry.at, items: entry.items });
    else {
      if (entry.id) this.lots.delete(entry.id);
      this.left.push(entry.out);
    }
  }
};
export {
  ScanJournal
};
//# sourceMappingURL=scan-journal-PL65J5HT.js.map