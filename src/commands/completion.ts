/**
 * `haszno completion bash|zsh|fish` — a shell completion script generated from the command tree.
 * The script is only printed; nothing is installed.
 */
import { Argument, type Command } from 'commander'

interface Node {
  /** Command path without the program name, e.g. "rules automation"; "" for the root. */
  path: string
  commands: { name: string; description: string }[]
  options: { long?: string; short?: string; description: string; takesValue: boolean }[]
}

const SHELLS = ['bash', 'zsh', 'fish']

/** Every visible command, with the root's global options available on each level. */
export function commandTree(program: Command): Node[] {
  const nodes: Node[] = []
  const visit = (command: Command, path: string[], inherited: Node['options']) => {
    const own = command.options.filter((o) => !o.hidden).map((o) => ({
      long: o.long, short: o.short, description: o.description, takesValue: Boolean(o.required || o.optional),
    }))
    const children = command.commands.filter((c) => !(c as unknown as { _hidden?: boolean })._hidden)
    nodes.push({
      path: path.join(' '),
      commands: children.map((c) => ({ name: c.name(), description: c.description() })),
      options: [...own, ...inherited, { long: '--help', short: '-h', description: 'help', takesValue: false }],
    })
    for (const child of children) visit(child, [...path, child.name()], path.length ? inherited : own)
  }
  visit(program, [], [])
  return nodes
}

const flags = (node: Node) => [...new Set(node.options.flatMap((o) => [o.long, o.short]).filter((f): f is string => Boolean(f)))]
const words = (node: Node) => [...node.commands.map((c) => c.name), ...flags(node)].join(' ')
const valueFlags = (nodes: Node[]) =>
  [...new Set(nodes.flatMap((n) => n.options.filter((o) => o.takesValue).flatMap((o) => [o.long, o.short])).filter(Boolean))]
const subPaths = (nodes: Node[]) => nodes.filter((n) => n.path).map((n) => `"${n.path}"`)

/** Shared by bash and zsh: walk the typed words to the deepest known command. (`path` is tied to PATH in zsh.) */
function walker(nodes: Node[], list: string): string {
  return `  local at="" word candidate skip=0
  for word in ${list}; do
    if [ "$skip" = 1 ]; then skip=0; continue; fi
    case "$word" in
      ${valueFlags(nodes).join('|') || '--'}) skip=1 ;;
      -*) ;;
      *)
        candidate="\${at:+$at }$word"
        case "$candidate" in
          ${subPaths(nodes).join('|')}) at="$candidate" ;;
        esac
        ;;
    esac
  done
  local words=""
  case "$at" in
${nodes.map((n) => `    "${n.path}") words="${words(n)}" ;;`).join('\n')}
  esac`
}

export function completionScript(shell: string, program: Command): string {
  const nodes = commandTree(program)
  if (shell === 'bash') {
    return `# haszno bash completion: eval "$(haszno completion bash)"
_haszno() {
${walker(nodes, '"${COMP_WORDS[@]:1:COMP_CWORD-1}"')}
  COMPREPLY=($(compgen -W "$words" -- "\${COMP_WORDS[COMP_CWORD]}"))
}
complete -o default -F _haszno haszno
`
  }
  if (shell === 'zsh') {
    return `#compdef haszno
# haszno zsh completion: eval "$(haszno completion zsh)"   (after compinit)
_haszno() {
${walker(nodes, '"${(@)words[2,CURRENT-1]}"').replace('local words=""', 'local choices=""').replace(/\) words="/g, ') choices="')}
  compadd -- \${=choices}
}
compdef _haszno haszno
`
  }
  const quote = (value: string) => `'${value.replace(/\s+/g, ' ').replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`
  const lines = nodes.flatMap((node) => {
    const at = `-n ${quote(`test (__haszno_path) = "${node.path}"`)}`
    return [
      ...node.commands.map((c) => `complete -c haszno ${at} -f -a ${quote(c.name)} -d ${quote(c.description)}`),
      ...node.options.filter((o) => o.long).map((o) =>
        `complete -c haszno ${at} -l ${o.long!.slice(2)}${o.short ? ` -s ${o.short.slice(1)}` : ''}${o.takesValue ? ' -r' : ''} -d ${quote(o.description)}`),
    ]
  })
  return `# haszno fish completion: haszno completion fish > ~/.config/fish/completions/haszno.fish
function __haszno_path
  set -l path
  set -l skip 0
  for word in (commandline -opc)[2..-1]
    if test $skip = 1
      set skip 0
      continue
    end
    if contains -- $word ${valueFlags(nodes).map((f) => quote(f!)).join(' ')}
      set skip 1
    else if not string match -q -- '-*' $word
      set -l candidate (string join ' ' $path $word)
      if contains -- $candidate ${subPaths(nodes).join(' ')}
        set path $path $word
      end
    end
  end
  echo "$path"
end
${lines.join('\n')}
`
}

export function registerCompletionCommand(program: Command): void {
  program
    .command('completion')
    .description('Shell-kiegészítő script kiírása (bash, zsh, fish)')
    .addArgument(new Argument('<shell>', 'bash, zsh vagy fish').choices(SHELLS))
    .action((shell: string) => {
      process.stdout.write(completionScript(shell, program))
    })
}
