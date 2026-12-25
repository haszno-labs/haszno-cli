/** Strict whole numbers: parseInt would read the price "25.000" as 25 and the id "5.7" as 5. */
import { InvalidArgumentError } from 'commander'
import { failCli } from './cli-error.js'

/** Only digits, or NaN. For identifiers and counts that the caller checks itself. */
export const parseWhole = (value: string): number => (/^\s*\d+\s*$/.test(value) ? Number(value) : NaN)

const HOW = 'Egész számot adj meg, elválasztó és pénznem nélkül, például 25000.'

/** Commander's value parser for an option that takes a whole number. */
export function wholeOption(value: string): number {
  const n = parseWhole(value)
  if (!Number.isSafeInteger(n)) throw new InvalidArgumentError(HOW)
  return n
}

/** A flag read inside an action; ends the command with exit code 2 when it is no whole number. */
export function wholeFlag(value: string, flag: string): number {
  const n = parseWhole(value)
  if (!Number.isSafeInteger(n)) failCli(`Érvénytelen ${flag} érték: "${value}". ${HOW}`, 2)
  return n
}
