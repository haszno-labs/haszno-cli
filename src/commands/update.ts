import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants, accessSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import type { Command } from 'commander'

const packageName = '@haszno/cli'
const unit = 'haszno-cli-update'
const registry = 'https://registry.npmjs.org/'
const releaseBase = 'https://github.com/haszno-labs/haszno-cli/releases/download/'
const managed = '# Managed by haszno update enable\n'
const stableVersion = /^(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})$/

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
) {
  const latest: unknown = JSON.parse(run(['view', packageName + '@latest', 'version', '--json'], 40_000))
  if (!newerStableVersion(version, latest)) return null
  const expected = (await getDigest(latest)).trim()
  if (!/^[a-f0-9]{128}$/.test(expected)) throw new Error('Hiányzik a kézbesített kiadás érvényes SHA-512 ellenőrzőösszege.')
  const stage = mkdtempSync(join(tmpdir(), 'haszno-cli-update-'))
  try {
    run(['pack', packageName + '@' + latest, '--pack-destination', stage], 60_000)
    const archive = join(stage, `haszno-cli-${latest}.tgz`)
    const actual = createHash('sha512').update(readFileSync(archive)).digest('hex')
    if (actual !== expected) throw new Error('A letöltött csomag SHA-512 ellenőrzőösszege eltér a hivatalos kiadástól.')
    run(['install', archive], 90_000)
    return latest
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}

async function officialDigest(version: string) {
  const response = await fetch(`${releaseBase}v${version}/npm-sha512.txt`, { signal: AbortSignal.timeout(15_000) })
  if (!response.ok) throw new Error(`A GitHub-kiadás ellenőrzőösszege nem elérhető (HTTP ${response.status}); nincs telepítés.`)
  return response.text()
}

function systemctl(...args: string[]) {
  execFileSync('systemctl', ['--user', ...args], { timeout: 15_000, stdio: 'inherit' })
}

export function registerUpdateCommands(program: Command) {
  const update = program.command('update').description('Manage background Haszno CLI updates (Linux with systemd)')
    .option('--all', 'Check all CLI-managed packages (currently @haszno/cli only)')
    .option('--yes', 'Install the verified compatible update')
    .action(async ({ all, yes }) => {
      if (!all) return update.help()
      const { prefix, version } = installedCli()
      const run = (args: string[], timeout: number) => runNpm(prefix, args, timeout)
      const latest: unknown = yes
        ? await checkForUpdate(version, run, officialDigest)
        : JSON.parse(run(['view', packageName + '@latest', 'version', '--json'], 40_000))
      const available = newerStableVersion(version, latest) ? latest : null
      console.log(program.opts().json ? JSON.stringify({ packageName, version, available, installed: Boolean(yes && available) })
        : `${packageName} ${version}: ${available ? (yes ? 'installed ' : 'available ') + available : 'no compatible update'}`)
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
