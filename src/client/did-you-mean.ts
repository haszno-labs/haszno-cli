/**
 * The corrected command for a Commander parse error. It only suggests: nothing is ever run.
 * Candidates come from the registered command tree, so there is no second list to keep up to date.
 */
import type { Command, Option } from 'commander'

/** Not offered for a mere typo: a command or flag that changes or removes something, or approves it. */
const DESTRUCTIVE = /^(--)?(yes|force|apply|delete|remove|rm|cancel|reject|rollback|revoke|destroy|purge|reset|approve|publish|unpublish|unlist|disable|uninstall)(-|$)/
const SECRET_NAME = /pass|pwd|psw|secret|tok|key(?!word)|auth|cookie|cred|jelsz/i

const norm = (value: string) => value.toLowerCase().replace(/(?!^)[-_]/g, '').replace(/^-+/, '')

/** Edit distance in which swapping two neighbouring letters is one edit. */
function distance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i ? (j ? 0 : i) : j)))
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1))
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i]![j] = Math.min(d[i]![j]!, d[i - 2]![j - 2]! + 1)
    }
  }
  return d[a.length]![b.length]!
}

/** A swapped pair or a doubled letter: the typed word can hardly mean anything else. */
function unmistakable(typed: string, name: string): boolean {
  if (typed === name) return true
  if (typed.length === name.length) return distance(typed, name) === 1 && [...typed].sort().join('') === [...name].sort().join('')
  return typed.length === name.length + 1 && typed.replace(/(.)\1/, '$1') === name
}

/** The one clearly closest candidate. Each candidate lists its spellings; the first one is returned. */
export function closest(typed: string, candidates: string[][]): string | undefined {
  const word = norm(typed)
  const limit = word.length < 3 ? 0 : word.length < 6 ? 1 : 2
  const ranked = candidates
    .map((names) => ({ name: names[0]!, score: Math.min(...names.map((n) => distance(word, norm(n)))) }))
    .sort((a, b) => a.score - b.score)
  const [best, next] = ranked
  if (!best || best.score > limit || next?.score === best.score) return undefined
  if (DESTRUCTIVE.test(best.name) && !unmistakable(word, norm(best.name))) return undefined
  return best.name
}

const visible = (command: Command) => command.commands.filter((c) => !(c as unknown as { _hidden?: boolean })._hidden)
export const commandNames = (command: Command) => visible(command).map((c) => [c.name(), ...c.aliases()])

function lineage(command: Command): Command[] {
  return command.parent ? [...lineage(command.parent), command] : [command]
}

function findOption(command: Command, flag: string): Option | undefined {
  return lineage(command).reverse().flatMap((c) => c.options).find((o) => o.long === flag || o.short === flag)
}

/** Which typed words are subcommands and which are positional arguments. */
function scan(root: Command, argv: string[]) {
  let command = root
  const words: { index: number; at: Command; sub?: Command }[] = []
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!
    if (token === '--') break
    if (token.length > 1 && token.startsWith('-')) {
      if (!token.includes('=') && findOption(command, token)?.required) i++
      continue
    }
    const sub = command.commands.find((c) => c.name() === token || c.aliases().includes(token))
    words.push({ index: i, at: command, sub })
    if (sub) command = sub
  }
  return { command, words }
}

export function shellQuote(value: string): string {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`
}

/** The typed words with every secret value replaced by ***. */
function mask(argv: string[], redact: (value: string) => string): string[] {
  let secretValue = false
  return argv.map((token) => {
    if (secretValue && !token.startsWith('-')) {
      secretValue = false
      return '***'
    }
    const pair = /^([^=\s{["']+)=([\s\S]*)$/.exec(token)
    if (pair && SECRET_NAME.test(pair[1]!)) return `${pair[1]}=***`
    // A header, a JSON body or a URL that carries a credential is hidden as a whole.
    if (/(authorization|cookie|x-api-key)\s*:|bearer\s|"[^"]*(pass|token|secret|api_?key|authorization)[^"]*"\s*:|:\/\/[^/\s]*:[^/\s]*@/i.test(token)) return '***'
    if (redact(token) !== token) return '***'
    // Also after a flag that takes no value: "--password hunter2" is a likely mistake.
    secretValue = token.startsWith('-') && SECRET_NAME.test(token)
    return token
  })
}

const commandLine = (parts: string[]) => ['haszno', ...parts].join(' ')
const didYouMean = (parts: string[]) => `Erre gondoltál? Futtasd: ${commandLine(parts)}`

function subcommandList(command: Command): string {
  const path = lineage(command).slice(1).map((c) => c.name())
  const names = visible(command).map((c) => c.name())
  if (names.length <= 15) return `Érvényes alparancsok: ${names.join(', ')}`
  return `A parancsok listája: ${commandLine(['help', ...path])}`
}

/**
 * `command` is the one that raised the error, `argv` the typed words without node and script.
 * Returns the error message with secrets hidden and, when there is something useful to say, one hint line.
 */
export function explainParseError(command: Command, message: string, argv: string[], redact: (value: string) => string): { message: string; hint?: string } {
  const root = lineage(command)[0]!
  const typed = [...argv]

  // A mistyped flag may be the name of a secret one: decide about its value by the corrected name.
  const unknownFlag = /unknown option '([^'=]+)(?:=[\s\S]*)?'/.exec(message)?.[1]
  const options = lineage(command).reverse().flatMap((c) => c.options).filter((o) => !o.hidden && o.long)
  const flag = unknownFlag && closest(unknownFlag, [...options.map((o) => [o.long!]), ['--help']])
  if (flag) {
    const at = typed.findIndex((t) => t === unknownFlag || t.startsWith(`${unknownFlag}=`))
    if (at >= 0) typed[at] = flag + typed[at]!.slice(unknownFlag!.length)
  }

  const safe = mask(typed, redact)
  argv.forEach((raw, i) => {
    if (!safe[i]!.endsWith('***')) return
    const shown = unknownFlag && raw.startsWith(`${unknownFlag}=`) ? `${unknownFlag}=***` : safe[i]!
    message = message.replaceAll(`'${raw}'`, () => `'${shown}'`)
  })
  message = redact(message)
  // Control characters would break the one-line promise.
  const printable = !safe.some((t) => /[\x00-\x1f\x7f]/.test(t))
  const quoted = safe.map(shellQuote)
  const answer = (hint?: string) => ({ message, hint })

  if (unknownFlag) {
    if (flag) return answer(printable ? didYouMean(quoted) : undefined)
    const names = [...new Set(options.map((o) => o.long!))]
    return answer(names.length ? `Érvényes kapcsolók: ${names.join(', ')}` : undefined)
  }

  if (/unknown command '/.test(message)) {
    let group = command
    // The corrected group may be followed by another mistyped subcommand: fix every level.
    for (;;) {
      const word = scan(root, typed).words.find((w) => w.at === group && !w.sub)
      if (!word) break
      const name = closest(typed[word.index]!, commandNames(group))
      if (!name) return answer(subcommandList(group))
      typed[word.index] = name
      quoted[word.index] = name
      group = group.commands.find((c) => c.name() === name)!
      if (!group.commands.length || group.registeredArguments.length) break
    }
    return answer(printable ? didYouMean(quoted) : undefined)
  }

  const choice = /(?:argument|value) '([\s\S]*)' is invalid.* Allowed choices are (.+)\./.exec(message)
  if (choice) {
    const name = closest(choice[1]!, choice[2]!.split(', ').map((c) => [c]))
    const at = argv.findIndex((t) => t === choice[1] || t.endsWith(`=${choice[1]}`))
    if (!name || at < 0 || !printable) return answer()
    quoted[at] = shellQuote(safe[at]!.slice(0, safe[at]!.length - choice[1]!.length) + name)
    return answer(didYouMean(quoted))
  }

  if (!printable) return answer()
  const placeholder = (choices: readonly string[] | undefined, name: string) => `<${choices?.join('|') ?? name}>`
  const valueOf = (o: Option) => o.flags.match(/<[^>]+>|\[[^\]]+\]/)?.[0] ?? ''
  const form = (parts: string[]) => answer(`Helyes forma: ${commandLine(parts)}`)

  const noValue = /option '([^']+)' argument missing/.exec(message)?.[1]
  if (noValue) {
    const option = command.options.concat(root.options).find((o) => o.flags === noValue)
    const at = option ? argv.reduce((last, t, i) => (t === option.long || t === option.short ? i : last), -1) : -1
    if (at < 0) return answer()
    quoted.splice(at + 1, 0, option!.argChoices ? placeholder(option!.argChoices, '') : valueOf(option!))
    return form(quoted)
  }

  if (/missing required argument|required option '/.test(message)) {
    const found = scan(root, argv)
    const given = found.words.filter((w) => w.at === command && !w.sub).length
    const missing = command.registeredArguments.slice(given).filter((a) => a.required)
      .map((a) => placeholder(a.argChoices, a.name()))
    quoted.splice((found.words.at(-1)?.index ?? -1) + 1, 0, ...missing)
    for (const option of command.options) {
      if (!option.mandatory || option.defaultValue !== undefined) continue
      if (argv.some((t) => t === option.long || t === option.short || t.startsWith(`${option.long}=`))) continue
      quoted.push(option.long!, option.argChoices ? placeholder(option.argChoices, '') : valueOf(option))
    }
    return form(quoted.filter(Boolean))
  }

  return answer()
}
