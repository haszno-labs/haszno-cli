import { execFileSync } from 'node:child_process'
import { constants, accessSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import type { Command } from 'commander'

const packageName = '@haszno/cli'
const unit = 'haszno-cli-update'
const registry = 'https://registry.npmjs.org/'
const stableVersion = /^(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})$/

export function newerStableVersion(current: string, latest: unknown): latest is string {
  if (typeof latest !== 'string' || !stableVersion.test(latest) || !stableVersion.test(current)) return false
  const installed = current.split('.').map(Number)
  const candidate = latest.split('.').map(Number)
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
    [unit + '.service']: `[Unit]
Description=Haszno CLI frissítés

[Service]
Type=oneshot
ExecStart=:${argument(node)} ${argument(cli)} update run
TimeoutStartSec=4min
`,
    [unit + '.timer']: `[Unit]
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
  } catch {
    throw new Error('Az npm frissítési művelet nem sikerült. A figyelő később újra ellenőrzi.')
  }
}

export function checkForUpdate(version: string, run: (args: string[], timeout: number) => string) {
  const latest: unknown = JSON.parse(run(['view', packageName + '@latest', 'version', '--json'], 40_000))
  if (!newerStableVersion(version, latest)) return null
  run(['install', packageName + '@' + latest], 180_000)
  return latest
}

function systemctl(...args: string[]) {
  execFileSync('systemctl', ['--user', ...args], { timeout: 15_000, stdio: 'inherit' })
}

export function registerUpdateCommands(program: Command) {
  const update = program.command('update').description('Manage background Haszno CLI updates (Linux with systemd)')
  update.command('enable').description('Enable automatic stable updates').action(() => {
    const { cli } = installedCli()
    // Reject an unusable systemd/npm setup before writing files.
    accessSync(realpathSync(join(dirname(process.execPath), 'npm')), constants.R_OK)
    systemctl('show', '--property=Version', '--value')
    const config = process.env.XDG_CONFIG_HOME || join(homedir(), '.config')
    const dir = join(config, 'systemd/user')
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    for (const [name, value] of Object.entries(updateUnitFiles(process.execPath, cli))) {
      const file = join(dir, name)
      try {
        writeFileSync(file, value, { flag: 'wx', mode: 0o644 })
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || readFileSync(file, 'utf8') !== value) {
          throw new Error(`Nem írom felül a meglévő systemd-fájlt: ${file}`)
        }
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
  update.command('run', { hidden: true }).action(() => {
    const { prefix, version } = installedCli()
    const latest = checkForUpdate(version, (args, timeout) => runNpm(prefix, args, timeout))
    console.log(latest ? `Haszno CLI frissítve: ${version} → ${latest}` : `Haszno CLI naprakész: ${version}`)
  })
}
