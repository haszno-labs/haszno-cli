/**
 * The corrected command for a Commander parse error. It only suggests: nothing is ever run.
 * Candidates come from the registered command tree, so there is no second list to keep up to date.
 */
import type { Command, Option } from 'commander'
import { searchCommands } from './command-search.js'

/** Not offered for a mere typo: a command or flag that changes or removes something, or approves it. */
const DESTRUCTIVE = /^(--)?(yes|force|apply|delete|remove|rm|cancel|reject|rollback|revoke|destroy|purge|reset|approve|publish|unpublish|unlist|disable|uninstall)(-|$)/
export const SECRET_NAME = /pass|pwd|psw|secret|tok|key(?!word)|auth|cookie|cred|jelsz|approval/i

const norm = (value: string) => value.toLowerCase().replace(/(?!^)[-_]/g, '').replace(/^-+/, '')

/** Edit distance in which swapping two neighbouring letters is one edit. */
export function distance(a: string, b: string): number {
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

/** Other names people and agents use for the same thing. */
const SAME_MEANING = [['list', 'ls'], ['show', 'get', 'view'], ['search', 'find']]

function synonym(typed: string, candidates: string[][]): string | undefined {
  const words = SAME_MEANING.find((group) => group.includes(norm(typed)))
  return words && candidates.find((names) => names.some((name) => words.includes(name)))?.[0]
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

const allOptions = (command: Command): Option[] => [...command.options, ...command.commands.flatMap(allOptions)]

/**
 * The typed words with every secret value replaced by ***. The value of a flag no command has is hidden too:
 * it may be a mistyped secret. Flags are looked up in the whole tree, because the command may be mistyped as well.
 */
function mask(root: Command, argv: string[], redact: (value: string) => string): string[] {
  const options = allOptions(root)
  const find = (flag: string) => options.filter((o) => o.long === flag || o.short === flag)
  const secret = (flag: string) => {
    const found = find(flag)
    return found.length ? found.some((o) => SECRET_NAME.test(o.long ?? '')) : !['--help', '-h'].includes(flag)
  }
  let hideNext: 'any' | 'word' | undefined
  return argv.map((token) => {
    const dashed = token.length > 1 && token.startsWith('-')
    const hidden = hideNext === 'any' || (hideNext === 'word' && (!dashed || !find(token.split('=')[0]!).length))
    hideNext = undefined
    if (hidden) return '***'
    if (dashed) {
      const at = token.indexOf('=')
      if (at > 0) return secret(token.slice(0, at)) ? `${token.slice(0, at)}=***` : hide(token, redact)
      // A flag that needs a value takes the next word whatever it looks like. "--password hunter2" is hidden too,
      // although that flag takes no value: it is a likely mistake.
      if (secret(token)) hideNext = find(token).some((o) => o.required) ? 'any' : 'word'
      return token
    }
    const pair = /^([^=\s{["']+)=/.exec(token)
    return pair && SECRET_NAME.test(pair[1]!) ? `${pair[1]}=***` : hide(token, redact)
  })
}

/** A header, a JSON body or a URL that carries a credential is hidden as a whole. */
function hide(token: string, redact: (value: string) => string): string {
  const carries = /(authorization|cookie|x-api-key)\s*:|bearer\s|"[^"]*(pass|token|secret|api_?key|authorization)[^"]*"\s*:|:\/\/[^/\s]*:[^/\s]*@/i
  return carries.test(token) || redact(token) !== token ? '***' : token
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
  const names = [...new Set(options.map((o) => o.long!))]
  const flag = unknownFlag && closest(unknownFlag, [...names, '--help'].map((name) => [name]))
  if (flag) {
    const at = typed.findIndex((t) => t === unknownFlag || t.startsWith(`${unknownFlag}=`))
    if (at >= 0) typed[at] = flag + typed[at]!.slice(unknownFlag!.length)
  }

  const safe = mask(root, typed, redact)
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
    const withValue = typed.some((t) => t.startsWith(`${flag}=`))
    if (flag && withValue && !options.some((o) => o.long === flag && (o.required || o.optional))) {
      return answer(`A(z) ${flag} kapcsoló nem vár értéket.`)
    }
    if (flag) return answer(printable ? didYouMean(quoted) : undefined)
    return answer(names.length ? `Érvényes kapcsolók: ${names.join(', ')}` : undefined)
  }

  if (/unknown command '/.test(message)) {
    // A corrected word may be followed by another mistyped one: fix every level.
    let fixed = false
    for (;;) {
      const word = scan(root, typed).words.find((w) => !w.sub && w.at.commands.length && !w.at.registeredArguments.length)
      if (!word) break
      const name = closest(typed[word.index]!, commandNames(word.at)) ?? synonym(typed[word.index]!, commandNames(word.at))
      // No typo: perhaps an everyday word for a task („keszlet”). Like a typo, it never leads to a command that removes something.
      if (!name) {
        const said = scan(root, typed).words.filter((w) => w.index >= word.index).map((w) => typed[w.index]).join(' ')
        const found = searchCommands(word.at, said, { accept: (c) => !DESTRUCTIVE.test(c.name()) })
        return answer(found.length ? `Ezt keresed? ${found.map((f) => `haszno ${f.path}`).join(', ')}` : subcommandList(word.at))
      }
      typed[word.index] = quoted[word.index] = name
      fixed = true
    }
    if (!fixed) return answer()
    return answer(printable ? didYouMean(quoted) : undefined)
  }

  const choice = /(?:argument|value) '([\s\S]*)' is invalid.* Allowed choices are (.+)\./.exec(message)
  if (choice) {
    const name = closest(choice[1]!, choice[2]!.split(', ').map((c) => [c]))
    const option = command.options.concat(root.options).find((o) => message.includes(`option '${o.flags}'`))
    const argument = command.registeredArguments.findIndex((a) => message.includes(`for argument '${a.name()}'`))
    const given = scan(root, argv).words.filter((w) => w.at === command && !w.sub)
    const at = option
      ? argv.findIndex((t, i) => t === `${option.long}=${choice[1]}` || (t === choice[1] && [option.long, option.short].includes(argv[i - 1])))
      : given[argument]?.index ?? -1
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
