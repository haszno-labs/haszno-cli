import { execFileSync } from 'node:child_process'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import type { Command } from 'commander'
import { failCli, redactGitHubTokens } from '../client/cli-error.js'
import type { HasznoClient, RepoChange, RepoFileChange } from '../client/index.js'
import { maxRepoChangeBytes, maxRepoFileBytes, RepoInputError } from '../client/repo-write.js'

interface FileOptions {
  file?: string[]
  delete?: string[]
  fromGit?: boolean
}

const maxFiles = 50
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

function git(args: string[], cwd = process.cwd()): string {
  try {
    return utf8.decode(execFileSync('git', ['--no-optional-locks', ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'] }))
  } catch {
    throw new Error('A Git-módosítások beolvasása sikertelen. Futtasd a parancsot egy HEAD committal rendelkező Git-munkafában.')
  }
}

type FileSource = { path: string; localPath?: string; compareMode?: string }

function rejectExecutable(path: string): never {
  throw new Error(`Új futtatható fájl nem küldhető a --from-git kapcsolóval: ${path}`)
}

function rejectModeChange(path: string, oldMode: string, newMode: string): never {
  throw new Error(`Fájlmód-változás nem küldhető a --from-git kapcsolóval: ${path} (${oldMode} → ${newMode})`)
}

function sourcesFromGit(): FileSource[] {
  const root = realpathSync(git(['rev-parse', '--show-toplevel']).replace(/\r?\n$/, ''))
  if (git(['ls-files', '--unmerged', '-z'], root)) {
    throw new Error('A Git-munkafában feloldatlan ütközés van. Oldd fel küldés előtt.')
  }
  const diff = git([
    'diff', '--raw', '-z', '--no-renames', '--no-ext-diff', '--no-relative', '--ignore-submodules=none', 'HEAD', '--',
  ], root).split('\0')
  const files = new Map<string, FileSource>()
  const stagedAdds: string[] = []
  for (let i = 0; i + 1 < diff.length; i += 2) {
    const [metadata, path] = [diff[i], diff[i + 1]]
    const [oldMode, newMode, , , status] = metadata.slice(1).split(' ')
    if (status === 'A') {
      if (newMode === '100755') rejectExecutable(path)
      stagedAdds.push(path)
      files.set(path, { path, localPath: join(root, path), compareMode: oldMode })
    } else if (status === 'D') {
      // The path can still exist in the working tree after an index-only deletion.
      files.set(path, { path, compareMode: oldMode })
    } else {
      if (oldMode !== newMode) rejectModeChange(path, oldMode, newMode)
      files.set(path, { path, localPath: join(root, path) })
    }
  }
  for (const path of git(['ls-files', '--others', '--exclude-standard', '-z'], root).split('\0').filter(Boolean)) {
    files.set(path, { path, localPath: join(root, path), compareMode: files.get(path)?.compareMode ?? '000000' })
  }
  if (stagedAdds.length > 0 && files.size <= maxFiles) {
    const entries = git(['--literal-pathspecs', 'ls-files', '--stage', '-z', '--', ...stagedAdds], root).split('\0')
    for (const entry of entries) {
      if (entry.startsWith('100755 ')) rejectExecutable(entry.slice(entry.indexOf('\t') + 1))
    }
  }
  return [...files.values()]
}

function explicitSource(spec: string): FileSource {
  // Skip the drive-letter colon on Windows.
  const separator = spec.indexOf(':', /^[A-Za-z]:[\\/]/.test(spec) ? 2 : 0)
  const localPath = separator < 0 ? spec : spec.slice(0, separator)
  const path = separator < 0 ? relative(process.cwd(), resolve(localPath)).split(sep).join('/') : spec.slice(separator + 1)
  if (!localPath) throw new Error('A --file kapcsolóhoz adj meg egy helyi fájlútvonalat.')
  return { path, localPath }
}

function assertWritablePath(path: string): void {
  if (path.length > 400 || path !== path.trim() || /[\\\0]/.test(path) ||
      path.split('/').some(part => part === '' || part === '.' || part === '..')) {
    throw new Error(`Érvénytelen repóútvonal: ${path}. Ha szükséges, add meg a célútvonalat a --file kapcsolónál.`)
  }
  if (/^\.git(?:\/|$)|^\.github\/workflows\/|(^|\/)\.env[^/]*$/.test(path)) {
    throw new Error(`Ezt a fájlt az agent nem módosíthatja: ${path}`)
  }
}

function readContent(localPath: string, fromGit: boolean, { path, compareMode }: FileSource): Buffer {
  const stat = lstatSync(localPath)
  if (!stat.isFile() || (fromGit && realpathSync(localPath) !== localPath)) {
    throw new Error(`Csak közönséges fájl küldhető: ${localPath}`)
  }
  if (compareMode === '000000') {
    if (stat.mode & 0o111) rejectExecutable(path)
  } else if (compareMode !== undefined) {
    const mode = stat.mode & 0o100 ? '100755' : '100644'
    if (mode !== compareMode) rejectModeChange(path, compareMode, mode)
  }
  if (stat.size > maxRepoFileBytes) throw new Error(`A fájl mérete meghaladja az 1 MB-ot: ${localPath}`)
  return readFileSync(localPath)
}

function collectFiles(options: FileOptions): RepoFileChange[] {
  try {
    if (options.fromGit && (options.file?.length || options.delete?.length)) {
      throw new Error('A --from-git önállóan használható. A --file és a --delete együtt is megadható.')
    }
    const sources: FileSource[] = options.fromGit ? sourcesFromGit() : [
      ...(options.file ?? []).map(explicitSource),
      ...(options.delete ?? []).map(path => ({ path })),
    ]
    if (sources.length === 0) throw new Error('Adj meg legalább egy módosítást a --file, a --delete vagy a --from-git kapcsolóval.')
    if (sources.length > maxFiles) throw new Error('Legfeljebb 50 fájl módosítható egyszerre.')
    if (new Set(sources.map(source => source.path)).size !== sources.length) {
      throw new Error('Egy repóútvonal csak egyszer szerepelhet.')
    }

    let totalBytes = 0
    const files = sources.map((source): RepoFileChange => {
      const { path, localPath } = source
      assertWritablePath(path)
      if (localPath === undefined) return { path, delete: true }
      const bytes = readContent(localPath, options.fromGit === true, source)
      if (bytes.length > maxRepoFileBytes) throw new Error(`A fájl mérete meghaladja az 1 MB-ot: ${localPath}`)
      totalBytes += bytes.length
      if (totalBytes > maxRepoChangeBytes) throw new Error('A módosítások együttes mérete meghaladja a 3 MB-ot.')
      let content: string
      try {
        content = utf8.decode(bytes)
      } catch {
        throw new Error(`A fájlnak UTF-8 szövegnek kell lennie: ${localPath}`)
      }
      if (content.includes('\0')) throw new Error(`A fájlnak UTF-8 szövegnek kell lennie: ${localPath}`)
      return { path, content }
    })
    if (options.fromGit) {
      process.stderr.write('Figyelem: a --from-git a helyi HEAD-hez képest módosult fájlok teljes fájltartalmát tölti fel. ' +
        'Futtasd a git fetch parancsot, és a célág legfrissebb állapotából indulj ki.\n')
    }
    return files
  } catch (error) {
    const fsError = error as NodeJS.ErrnoException
    if (fsError.syscall) failCli(`A helyi fájl nem olvasható: ${fsError.path ?? ''}`, 2)
    failCli(error, 2)
  }
}

function withFiles(command: Command): Command {
  const append = (value: string, values: string[] = []) => [...values, value]
  return command
    .option('--file <helyiFájl[:repóútvonal]>', 'Fájl hozzáadása vagy frissítése (ismételhető, alapból az aktuális mappához viszonyított útvonallal)', append)
    .option('--delete <repóútvonal>', 'Fájl törlése (ismételhető)', append)
    .option('--from-git', 'A HEAD-hez képest módosult, törölt és új fájlok a Git-munkafából (a repó gyökeréhez viszonyítva)')
}

function parseId(value: string, label: string): number {
  const id = Number(value)
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(id) || id < 1) failCli(`Érvénytelen ${label}.`, 2)
  return id
}

const repoId = (value: string) => parseId(value, 'repóazonosító')
const changeId = (value: string) => parseId(value, 'módosításazonosító')

function rows(lines: string[], empty: string): string {
  return (lines.length ? lines.join('\n') : empty) + '\n'
}

function formatChange(change: RepoChange): string {
  const status = { open: 'nyitott', merged: 'egyesítve', closed: 'lezárva' }[change.status]
  return `#${change.id}  ${change.title} (PR #${change.prNumber}, ${status})\n  ${change.branch} → ${change.baseBranch}  ${change.prUrl}\n`
}

async function show<T>(cmd: Command, result: Promise<T>, format: (value: T) => string): Promise<void> {
  try {
    const value = await result
    let output = cmd.optsWithGlobals().json ? JSON.stringify(value, null, 2) + '\n' : format(value)
    // GitHub text is untrusted: no escape sequences on a terminal. Piped output stays byte-exact.
    if (process.stdout.isTTY) output = output.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '')
    process.stdout.write(redactGitHubTokens(output))
  } catch (error) {
    failCli(error, error instanceof RepoInputError ? 2 : 1, { context: 'repo', json: cmd.optsWithGlobals().json })
  }
}

export function registerRepoCommands(program: Command, client: HasznoClient): void {
  const repo = program.command('repo')
    .description('GitHub-repók böngészése és pull requestek nyitása haszno/ előtagú ágakon. A PR-t ember egyesíti a GitHubon.')

  repo.command('list')
    .description('A bolthoz kapcsolt repók listája')
    .action((_options, cmd: Command) => show(cmd, client.repo.list(), result => {
      const listing = result.githubConnected
        ? rows(result.repos.map(r => `#${r.id}  ${r.fullName}  ${r.defaultBranch}${r.mergeDeploys ? '  (egyesítéskor élesít)' : ''}`), 'Nincs kapcsolt repó.')
        : 'A GitHub-fiók nincs csatlakoztatva.\n'
      return listing + result.policy + '\n'
    }))

  repo.command('tree <repoId>')
    .description('Fájlok és mappák listája')
    .option('--ref <ág-vagy-commit>', 'Ág, címke vagy commit')
    .option('--path <útvonal>', 'Mappa elérési útja a repóban')
    .action((id: string, options: { ref?: string; path?: string }, cmd: Command) =>
      show(cmd, client.repo.tree(repoId(id), options), result =>
        rows(result.entries.map(entry => entry.type === 'dir' ? entry.path + '/' : entry.path), 'Nincs találat.') +
        (result.truncated ? 'A fájllista csonkolva van.\n' : '')))

  repo.command('cat <repoId> <path>')
    .description('Fájl tartalmának kiírása')
    .option('--ref <ág-vagy-commit>', 'Ág, címke vagy commit')
    .action((id: string, path: string, options: { ref?: string }, cmd: Command) =>
      show(cmd, client.repo.file(repoId(id), path, options.ref), result => {
        if (result.truncated) process.stderr.write('A fájl tartalma csonkolva van.\n')
        return result.content
      }))

  repo.command('search <repoId> <query>')
    .description('Keresés a repó kódjában')
    .action((id: string, query: string, _options: object, cmd: Command) =>
      show(cmd, client.repo.search(repoId(id), query), result =>
        rows(result.items.map(item => `${item.path}  ${item.htmlUrl}`), 'Nincs találat.')))

  repo.command('runs <repoId>')
    .description('GitHub Actions-futások listája')
    .action((id: string, _options: object, cmd: Command) =>
      show(cmd, client.repo.runs(repoId(id)), result =>
        rows(result.runs.map(run => `#${run.id}  ${run.name}  ${run.branch}  ${run.conclusion ?? run.status}  ${run.htmlUrl}`), 'Nincs futás.')))

  repo.command('changes <repoId>')
    .description('Az agent módosításainak listája')
    .action((id: string, _options: object, cmd: Command) =>
      show(cmd, client.repo.changes(repoId(id)), result =>
        result.changes.map(formatChange).join('') || 'Nincs módosítás.\n'))

  repo.command('change <repoId> <changeId>')
    .description('Módosítás részletei, ellenőrzései, fájljai és hozzászólásai')
    .action((id: string, change: string, _options: object, cmd: Command) =>
      show(cmd, client.repo.change(repoId(id), changeId(change)), result => [
        formatChange(result),
        '\nEllenőrzések\n',
        result.checksUnavailable
          ? '  Az ellenőrzések nem érhetők el (a tokennek nincs Checks: olvasás joga)\n'
          : rows(result.checks.map(check => `  ${check.name}  ${check.conclusion ?? check.status}`), '  Nincs ellenőrzés.'),
        '\nFájlok\n',
        rows(result.files.map(file => `  ${file.path}  ${file.status}  +${file.additions} −${file.deletions}`), '  Nincs fájl.'),
        '\nHozzászólások\n',
        rows(result.comments.map(comment => `  ${comment.author} (${comment.createdAt})\n  ${comment.body}`), '  Nincs hozzászólás.'),
      ].join('')))

  withFiles(repo.command('propose <repoId>')
    .description('Új pull request nyitása haszno/ előtagú ágon')
    .requiredOption('--title <cím>', 'A pull request címe')
    .option('--body <leírás>', 'A pull request leírása', '')
    .option('--branch <utótag>', 'Az új ág nevének utótagja (az előtagot az API adja hozzá)')
    .option('--base <ág>', 'Célág (alapból a repó alapértelmezett ága)')
    .option('--draft', 'Vázlatként nyitja meg a pull requestet', false))
    .action((id: string, options: FileOptions & { title: string; body: string; branch?: string; base?: string; draft: boolean }, cmd: Command) =>
      show(cmd, client.repo.propose(repoId(id), {
        title: options.title,
        body: options.body,
        branch: options.branch,
        baseBranch: options.base,
        draft: options.draft,
        files: collectFiles(options),
      }), formatChange))

  withFiles(repo.command('commit <repoId> <changeId>')
    .description('Új commit hozzáadása a módosítás haszno/ előtagú ágához')
    .requiredOption('--message <üzenet>', 'A commit üzenete'))
    .action((id: string, change: string, options: FileOptions & { message: string }, cmd: Command) =>
      show(cmd, client.repo.commit(repoId(id), changeId(change), {
        message: options.message,
        files: collectFiles(options),
      }), formatChange))

  repo.command('comment <repoId> <changeId>')
    .description('Hozzászólás a módosítás pull requestjéhez')
    .requiredOption('--body <szöveg>', 'A hozzászólás szövege')
    .action((id: string, change: string, options: { body: string }, cmd: Command) =>
      show(cmd, client.repo.comment(repoId(id), changeId(change), { body: options.body }), () => 'Hozzászólás elküldve.\n'))
}
