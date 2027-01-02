import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants, accessSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { cliPath, installKind, isNewer, latestVersion, stable as stableVersion } from '../client/update-notice.js'
import type { Command } from 'commander'

const packageName = '@haszno/cli'
const unit = 'haszno-cli-update'
const registry = 'https://registry.npmjs.org/'
const releaseBase = 'https://github.com/haszno-labs/haszno-cli/releases/download/'
const managed = '# Managed by haszno update enable\n'
export function newerStableVersion(current: string, latest: unknown): latest is string {
  if (typeof latest !== 'string' || !stableVersion.test(latest) || !stableVersion.test(current)) return false
  const installed = current.split('.').map(Number)
  const candidate = latest.split('.').map(Number)
  if (candidate[0] !== installed[0] || (installed[0] === 0 && candidate[1] !== installed[1])) return false
  const firstChange = candidate.findIndex((part, i) => part !== installed[i])
  return firstChange !== -1 && candidate[firstChange] > installed[firstChange]
}

// Quoted systemd arguments, literal dollar via ':' ExecStart prefix, and escaped '%' specifiers.
function argument(path: string) {
  if (!isAbsolute(path) || /[\x00-\x1f\x7f]/.test(path)) throw new Error('Érvénytelen programútvonal.')
  return '"' + path.replace(/[\\"]/g, '\\$&').replace(/%/g, '%%') + '"'
}

export function updateUnitFiles(node: string, cli: string) {
  return {
    [unit + '.service']: `${managed}[Unit]
Description=Haszno CLI frissítés

[Service]
Type=oneshot
ExecStart=:${argument(node)} ${argument(cli)} update run
TimeoutStartSec=4min
`,
    [unit + '.timer']: `${managed}[Unit]
Description=Haszno CLI frissítés keresése

[Timer]
OnStartupSec=2min
OnCalendar=*-*-* 0/6:00:00
Persistent=true
RandomizedDelaySec=5min

[Install]
WantedBy=timers.target
`,
  }
}

function installedCli() {
  const uid = process.getuid?.()
  if (process.platform !== 'linux' || !uid) throw new Error('Az automatikus frissítéshez nem root Linux-felhasználó és systemd szükséges.')
  const cli = realpathSync(process.argv[1])
  const pkg = dirname(dirname(cli))
  const prefix = dirname(dirname(dirname(dirname(pkg))))
  if (cli !== join(prefix, 'lib/node_modules/@haszno/cli/dist/index.js') || statSync(prefix).uid !== uid || statSync(pkg).uid !== uid) {
    throw new Error('A figyelő csak felhasználói npm-prefixbe globálisan telepített Haszno CLI-t frissít.')
  }
  accessSync(join(prefix, 'lib/node_modules/@haszno'), constants.W_OK)
  const manifest = JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8'))
  if (manifest.name !== packageName || typeof manifest.version !== 'string' || !stableVersion.test(manifest.version)) {
    throw new Error('Nem támogatott Haszno CLI telepítés vagy verzió.')
  }
  return { cli, prefix, version: manifest.version as string }
}

function runNpm(prefix: string, args: string[], timeout: number) {
  const npm = realpathSync(join(dirname(process.execPath), 'npm'))
  try {
    return execFileSync(process.execPath, [npm, ...args, '--global', '--prefix', prefix, '--registry', registry,
      '--ignore-scripts', '--no-audit', '--no-fund', '--fetch-retries=0', '--fetch-timeout=30000',
      '--userconfig=/dev/null', '--globalconfig=/dev/fd/0'], {
      cwd: homedir(), env: { HOME: homedir(), PATH: '/usr/bin:/bin' }, encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch (error) {
    const failure = error as { code?: string; status?: number }
    const detail = failure.code === 'ETIMEDOUT' ? 'időtúllépés' : `kilépési kód: ${failure.status ?? 'ismeretlen'}`
    throw new Error(`Az npm frissítési művelet nem sikerült (${detail}). A figyelő később újra ellenőrzi.`)
  }
}

export async function checkForUpdate(
  version: string,
  run: (args: string[], timeout: number) => string,
  getDigest: (version: string) => Promise<string>,
  component: '@haszno/cli' | '@haszno/mcp' = packageName,
) {
  const latest: unknown = JSON.parse(run(['view', component + '@latest', 'version', '--json'], 40_000))
  if (!newerStableVersion(version, latest)) return null
  const expected = (await getDigest(latest)).trim()
  if (!/^[a-f0-9]{128}$/.test(expected)) throw new Error('Hiányzik a kézbesített kiadás érvényes SHA-512 ellenőrzőösszege.')
  const stage = mkdtempSync(join(tmpdir(), 'haszno-cli-update-'))
  try {
    run(['pack', component + '@' + latest, '--pack-destination', stage], 60_000)
    const archive = join(stage, `haszno-${component.split('/')[1]}-${latest}.tgz`)
    const actual = createHash('sha512').update(readFileSync(archive)).digest('hex')
    if (actual !== expected) throw new Error('A letöltött csomag SHA-512 ellenőrzőösszege eltér a hivatalos kiadástól.')
    run(['install', archive], 90_000)
    return latest
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}

async function officialDigest(version: string, base = releaseBase) {
  const response = await fetch(`${base}v${version}/npm-sha512.txt`, { signal: AbortSignal.timeout(15_000) })
  if (!response.ok) throw new Error(`A GitHub-kiadás ellenőrzőösszege nem elérhető (HTTP ${response.status}); nincs telepítés.`)
  return response.text()
}

function systemctl(...args: string[]) {
  execFileSync('systemctl', ['--user', ...args], { timeout: 15_000, stdio: 'inherit' })
}

// Only an existing sibling npm installation, never a project dependency or a linked checkout.
export async function updateMcp(prefix: string, install: boolean, run: (args: string[], timeout: number) => string) {
  const dir = join(prefix, 'lib/node_modules/@haszno/mcp')
  if (!existsSync(dir) || realpathSync(dir) !== dir || statSync(dir).uid !== process.getuid?.()) return null
  const { name, version } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  if (name !== '@haszno/mcp' || typeof version !== 'string' || !stableVersion.test(version)) return null
  const latest = install
    ? await checkForUpdate(version, run, v => officialDigest(v, 'https://github.com/haszno-labs/haszno-mcp/releases/download/'), '@haszno/mcp')
    : JSON.parse(run(['view', '@haszno/mcp@latest', 'version', '--json'], 40_000))
  const available = newerStableVersion(version, latest) ? latest : null
  if (install && available) {
    if (JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).version !== available) throw new Error('MCP update not confirmed.')
  }
  return { version, available, installed: Boolean(install && available) }
}

// Plugin managers own their copies. Only the standalone installer supplies this versioned updater.
function updateSkill(install: boolean) {
  const link = join(homedir(), '.claude/skills/haszno')
  if (!existsSync(link)) return null
  const dir = realpathSync(link)
  if (dirname(dir) !== join(homedir(), '.haszno/skill/versions') || statSync(dir).uid !== process.getuid?.()) return null
  const record = JSON.parse(readFileSync(join(dir, '.haszno-release.json'), 'utf8'))
  const updater = join(dir, 'update/update.mjs')
  if (realpathSync(updater) !== updater || statSync(updater).uid !== process.getuid?.() ||
      createHash('sha256').update(readFileSync(updater)).digest('hex') !== record.files?.['update/update.mjs']) {
    throw new Error('The standalone skill updater was modified.')
  }
  const run = (action: string) => execFileSync(process.execPath, [updater, action], {
    cwd: homedir(), env: { HOME: homedir(), PATH: '/usr/bin:/bin' }, timeout: 90_000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  })
  const before = JSON.parse(run('status'))
  if (install) run('now')
  const version = install ? JSON.parse(run('status')).version : before.version
  return { version, installed: before.version !== version, waiting: before.waiting }
}

// Windows package managers use .cmd shims. Only fixed arguments and a validated version reach cmd.
function manager(name: string, args: string[]) {
  const windows = process.platform === 'win32'
  return execFileSync(windows ? 'cmd.exe' : name, windows ? ['/d', '/c', name, ...args] : args, {
    cwd: homedir(), encoding: 'utf8', timeout: 120_000, stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

async function manualUpdate(program: Command, yes: boolean) {
  const version = program.version()!
  const path = cliPath()
  const kind = installKind(path)
  const latest = await latestVersion(fetch, 10_000).catch(() => undefined)
  const available = latest && stableVersion.test(version) && isNewer(latest, version) ? latest : null
  const args = [kind === 'pnpm' ? 'add' : 'install', '-g', packageName + '@' + (available ?? 'latest'), '--ignore-scripts',
    // The version was read there: a registry set for the scope must not supply another package.
    '--@haszno:registry=' + registry]
  // Lifecycle flags alone do not disable pnpmfile hooks.
  if (kind === 'pnpm') args.push('--config.ignore-pnpmfile=true')
  const command = [kind === 'pnpm' ? 'pnpm' : 'npm', ...args].join(' ')
  let installed = false
  let error = ''
  if (!latest) error = 'A legújabb verzió nem kérhető le.'
  else if (!stableVersion.test(version) || kind === 'unknown') error = 'Ismeretlen telepítés vagy forráskód. A globális telepítés külön végezhető el.'
  else if (available && yes) {
    try {
      // Never change a different global installation or a linked checkout.
      const root = manager(kind, kind === 'pnpm' ? ['root', '-g', '--config.ignore-pnpmfile=true'] : ['root', '-g'])
      const entry = join(root, packageName, 'dist/index.js')
      if (!isAbsolute(root) || realpathSync(entry).replaceAll('\\', '/') !== path) throw new Error()
      accessSync(join(root, '@haszno'), constants.W_OK)
      manager(kind, args)
      installed = true
    } catch {
      error = 'A frissítés nem sikerült. Ellenőrizd a globális telepítést és az írási jogosultságot.'
    }
  }
  if (error) process.exitCode = 1
  const plan = available || error ? command : null
  if (program.opts().json) {
    console.log(JSON.stringify({ packageName, version, kind, available, installed, command: plan, error: error || null }))
  } else if (error) console.error(error + '\n' + command)
  else if (installed) console.log(`Haszno CLI frissítve: ${version} → ${available}`)
  else if (available) console.log(`${version} → ${available}: ${command}\nTelepítés: haszno update --yes`)
  else console.log(`Nincs újabb Haszno CLI-verzió (telepítve: ${version}).`)
}

export function registerUpdateCommands(program: Command) {
  const update = program.command('update').description('A Haszno CLI frissítése és az automatikus frissítés kezelése')
    // A mistyped „disable” or a version number must not install anything.
    .allowExcessArguments(false)
    .option('--all', 'Kompatibilis CLI-, MCP- és skill-frissítések keresése Linuxon')
    .option('--yes', 'A frissítés telepítése')
    .action(async ({ all, yes }) => {
      if (!all) return manualUpdate(program, Boolean(yes))
      const { prefix, version } = installedCli()
      const run = (args: string[], timeout: number) => runNpm(prefix, args, timeout)
      const latest: unknown = yes
        ? await checkForUpdate(version, run, officialDigest)
        : JSON.parse(run(['view', packageName + '@latest', 'version', '--json'], 40_000))
      const available = newerStableVersion(version, latest) ? latest : null
      const mcp = await updateMcp(prefix, Boolean(yes), run)
      const skill = updateSkill(Boolean(yes))
      const result = { packageName, version, available, installed: Boolean(yes && available), mcp, skill }
      console.log(JSON.stringify(result, null, program.opts().json ? 0 : 2))
    })
  update.command('enable').description('Enable automatic stable updates').action(() => {
    const { cli } = installedCli()
    // Reject an unusable systemd/npm setup before writing files.
    accessSync(realpathSync(join(dirname(process.execPath), 'npm')), constants.R_OK)
    execFileSync('systemctl', ['--user', 'show', '--property=Version'], { timeout: 15_000, stdio: 'ignore' })
    const config = process.env.XDG_CONFIG_HOME || join(homedir(), '.config')
    const dir = join(config, 'systemd/user')
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    for (const [name, value] of Object.entries(updateUnitFiles(process.execPath, cli))) {
      const file = join(dir, name)
      try {
        writeFileSync(file, value, { flag: 'wx', mode: 0o644 })
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        const existing = readFileSync(file, 'utf8')
        if (existing === value) continue
        if (!existing.startsWith(managed)) throw new Error(`Nem írom felül a meglévő systemd-fájlt: ${file}`)
        const staging = mkdtempSync(join(dir, '.haszno-cli-update-'))
        try {
          const replacement = join(staging, name)
          writeFileSync(replacement, value, { mode: 0o644 })
          renameSync(replacement, file)
        } finally { rmSync(staging, { recursive: true, force: true }) }
      }
    }
    systemctl('daemon-reload')
    systemctl('enable', '--now', unit + '.timer')
    console.log('A Haszno CLI automatikus frissítése bekapcsolva.')
  })
  update.command('status').description('Show the update timer').action(() => {
    systemctl('show', '--property=LoadState,UnitFileState,ActiveState,LastTriggerUSec,NextElapseUSecRealtime', unit + '.timer')
  })
  update.command('disable').description('Disable future automatic checks').action(() => {
    systemctl('disable', '--now', unit + '.timer')
  })
  update.command('run', { hidden: true }).action(async () => {
    const { prefix, version } = installedCli()
    const latest = await checkForUpdate(version, (args, timeout) => runNpm(prefix, args, timeout), officialDigest)
    console.log(latest ? `Haszno CLI frissítve: ${version} → ${latest}` : `Nincs kompatibilis újabb Haszno CLI-verzió (telepítve: ${version}).`)
  })
}
