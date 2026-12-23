/**
 * `haszno preview` — nyilvános link a helyben futó alkalmazáshoz (Cloudflare quick tunnel).
 * A link addig él, amíg a helyi port válaszol, de legfeljebb 24 óráig.
 */
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants, accessSync, chmodSync, createWriteStream, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { connect } from 'node:net'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { Command } from 'commander'
import { failCli } from '../client/cli-error.js'
import { resolveConnection } from '../client/config.js'

export const COMMON_PORTS = [3000, 5173, 4321, 8080, 8000, 4200, 3001]
export const MAX_HOURS = 24
export const CLOUDFLARED_VERSION = '2026.12.2'
const releaseBase = `https://github.com/cloudflare/cloudflared/releases/download/${CLOUDFLARED_VERSION}/`
/** SHA-256 of the release assets, as published by the GitHub release API. Change together with the version. */
export const CLOUDFLARED_SHA256: Record<string, string> = {
  'cloudflared-linux-amd64': '758796d8fdea3c095a6899865e50a7a80b99d12d63a6e0e881ac14dcb1da51c2',
  'cloudflared-linux-arm64': '4dcab96c353485a9b7f3919c2762f2875560553469460c821a696b6f16e2d947',
  'cloudflared-darwin-amd64.tgz': 'f64432dc7b116f78f70853900cc2bb2fd8bc2d9b38acd704b23dcdce2cacfa97',
  'cloudflared-darwin-arm64.tgz': '9a01239dc2fbdb1af4b7ea7230db612069ae2e6a2ca4466ee70e18b04b7156e3',
  'cloudflared-windows-amd64.exe': '6957105acaf646bd45a85f651057bde93738a7124dc41d6324f8abfe530a7264',
}
const checkEveryMs = 30_000
const urlTimeoutMs = 60_000
const startHint = 'Indítsd el az alkalmazást, vagy add meg: --port'

/** Ports named in the package.json run scripts first, then the common dev ports. */
export function candidatePorts(packageJson?: string): number[] {
  const found: number[] = []
  try {
    const scripts = (JSON.parse(packageJson ?? '{}') as { scripts?: Record<string, unknown> }).scripts ?? {}
    for (const name of ['dev', 'start', 'serve', 'preview']) {
      const script = scripts[name]
      if (typeof script !== 'string') continue
      for (const match of script.matchAll(/(?:--port(?:=|\s+)|(?:^|\s)-p\s+|\bPORT=)(\d{2,5})\b/g)) {
        const port = Number(match[1])
        if (port <= 65535) found.push(port)
      }
    }
  } catch {
    // no or malformed package.json: only the common ports remain
  }
  return [...new Set([...found, ...COMMON_PORTS])]
}

/** The public URL in cloudflared's log. `api.trycloudflare.com` shows up in its error messages. */
export function parseTunnelUrl(output: string): string | undefined {
  return output.match(/https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com\b/i)?.[0]
}

export function cloudflaredAsset(platform: string, arch: string): string | undefined {
  const cpu = arch === 'x64' ? 'amd64' : arch === 'arm64' ? 'arm64' : undefined
  if (!cpu) return undefined
  if (platform === 'linux') return `cloudflared-linux-${cpu}`
  if (platform === 'darwin') return `cloudflared-darwin-${cpu}.tgz`
  if (platform === 'win32' && cpu === 'amd64') return 'cloudflared-windows-amd64.exe'
  return undefined
}

/** Anything above 24 hours is cut to 24; zero, negative and non-numbers are rejected. */
export function clampHours(value: string | number = MAX_HOURS): number | undefined {
  const hours = Number(value)
  return Number.isFinite(hours) && hours > 0 ? Math.min(hours, MAX_HOURS) : undefined
}

export function localUrl(host: string, port: number): string {
  return `http://${host.includes(':') && !host.startsWith('[') ? `[${host}]` : host}:${port}`
}

function portAnswers(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host: host.replace(/^\[|\]$/g, ''), port })
    const done = (ok: boolean) => {
      socket.destroy()
      resolve(ok)
    }
    socket.setTimeout(2000, () => done(false))
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
  })
}

function readPackageJson(): string | undefined {
  try {
    return readFileSync(join(process.cwd(), 'package.json'), 'utf8')
  } catch {
    return undefined
  }
}

function executable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

export async function downloadCloudflared(asset: string, target: string, dir: string): Promise<void> {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  // Download into a staging directory so an interrupted download never looks installed.
  const stage = mkdtempSync(join(dir, '.download-'))
  try {
    const response = await fetch(releaseBase + asset, { signal: AbortSignal.timeout(5 * 60_000) })
    if (!response.ok || !response.body) throw new Error(`A cloudflared letöltése nem sikerült (HTTP ${response.status}).`)
    const total = Number(response.headers.get('content-length')) || 0
    let received = 0
    let shown = -1
    const progress = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        received += chunk.length
        const percent = total ? Math.floor((received / total) * 100) : 0
        if (process.stderr.isTTY && percent !== shown) {
          shown = percent
          process.stderr.write(`\rcloudflared letöltése… ${total ? `${percent}%` : ''}`)
        }
        callback(null, chunk)
      },
    })
    process.stderr.write('cloudflared letöltése…')
    const file = join(stage, asset)
    await pipeline(Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]), progress, createWriteStream(file))
    process.stderr.write(' kész.\n')
    // Checked before anything is unpacked or made executable.
    if (createHash('sha256').update(readFileSync(file)).digest('hex') !== CLOUDFLARED_SHA256[asset]) {
      throw new Error('A letöltött cloudflared ellenőrzőösszege nem egyezik; nem telepítettem.')
    }
    let binary = file
    if (asset.endsWith('.tgz')) {
      execFileSync('tar', ['-xzf', file, '-C', stage])
      binary = join(stage, 'cloudflared')
    }
    chmodSync(binary, 0o755)
    renameSync(binary, target)
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}

/** `cloudflared` from PATH, else the copy in ~/.haszno/bin (downloaded on first use). */
async function findCloudflared(): Promise<string> {
  const name = process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared'
  const onPath = (process.env['PATH'] ?? '').split(delimiter).filter(Boolean).map((dir) => join(dir, name)).find(executable)
  if (onPath) return onPath
  const dir = join(homedir(), '.haszno', 'bin')
  // The version is part of the name: a copy downloaded without a check is not reused.
  const target = join(dir, `cloudflared-${CLOUDFLARED_VERSION}${process.platform === 'win32' ? '.exe' : ''}`)
  if (executable(target)) return target
  const asset = cloudflaredAsset(process.platform, process.arch)
  if (!asset) throw new Error(`Ehhez a platformhoz (${process.platform}/${process.arch}) telepítsd kézzel a cloudflared programot.`)
  await downloadCloudflared(asset, target, dir)
  return target
}

interface TunnelOptions {
  binary: string
  host: string
  port: number
  hours: number
  json: boolean
}

/** Consecutive failed port checks before the tunnel stops. */
export const MAX_MISSES = 3

/** Runs the tunnel until it expires, the app stops, or we are signalled. Never leaves the child behind. */
function runTunnel({ binary, host, port, hours, json }: TunnelOptions): Promise<void> {
  return new Promise((resolve, reject) => {
    // `--http-host-header`: dev servers (Vite, Next) answer only their own host (the one --host names); the
    // visitor's `*.trycloudflare.com` Host would get "Blocked request".
    const child = spawn(binary, ['tunnel', '--url', localUrl(host, port), '--http-host-header', `${host}:${port}`, '--no-autoupdate'], { stdio: ['ignore', 'ignore', 'pipe'] })
    // The deadline runs from here, so the printed expiry matches the real shutdown.
    const expiresAt = Date.now() + hours * 3_600_000
    let misses = 0
    let log = ''
    let url: string | undefined
    let stopping = false
    let failure: Error | undefined
    let forceKill: NodeJS.Timeout | undefined
    let healthCheck: NodeJS.Timeout | undefined
    let expiry: NodeJS.Timeout | undefined

    const stop = (message?: string, error?: Error) => {
      if (stopping) return
      stopping = true
      failure = error
      if (message) process.stderr.write(`\n${message}\n`)
      child.kill('SIGTERM')
      forceKill = setTimeout(() => child.kill('SIGKILL'), 5000)
    }
    const onSignal = () => stop('Előnézet leállítva.')
    const onExit = () => { child.kill('SIGKILL') }
    const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const
    for (const signal of signals) process.on(signal, onSignal)
    process.on('exit', onExit)

    const urlTimeout = setTimeout(() => {
      stop(undefined, new Error(`A cloudflared nem adott linket ${urlTimeoutMs / 1000} másodperc alatt.\n${log.trim().slice(-1000)}`))
    }, urlTimeoutMs)

    const cleanup = () => {
      clearTimeout(urlTimeout)
      clearTimeout(forceKill)
      clearTimeout(expiry)
      clearInterval(healthCheck)
      for (const signal of signals) process.off(signal, onSignal)
      process.off('exit', onExit)
    }

    // stderr must be drained for the whole run, or cloudflared blocks on a full pipe.
    child.stderr.on('data', (chunk: Buffer) => {
      if (url || stopping) return
      log = (log + chunk.toString()).slice(-8000)
      url = parseTunnelUrl(log)
      if (!url) return
      clearTimeout(urlTimeout)
      if (json) {
        console.log(JSON.stringify({ url, target: localUrl(host, port), expiresAt: new Date(expiresAt).toISOString() }))
      } else {
        console.log([
          '', '  Nyilvános előnézeti link:', '', `    ${url}`, '',
          `A link addig él, amíg az alkalmazásod fut, legfeljebb ${hours} óráig.`,
          'Aki ismeri a linket, eléri az alkalmazásodat. Leállítás: Ctrl+C',
        ].join('\n'))
      }
    })

    expiry = setTimeout(() => stop(`Lejárt a ${hours} óra, az előnézet leállt.`), hours * 3_600_000)
    healthCheck = setInterval(() => {
      // Three misses in a row (~90 s): a dev server restarting or busy for a moment keeps its link.
      void portAnswers(host, port).then((ok) => {
        misses = ok ? 0 : misses + 1
        if (misses >= MAX_MISSES) stop(`A(z) ${port} port már nem válaszol, az előnézet leállt.`)
      })
    }, checkEveryMs)

    child.once('error', (error) => {
      cleanup()
      reject(new Error(`A cloudflared nem indítható: ${error.message}`))
    })
    child.once('close', (code) => {
      cleanup()
      if (failure) reject(failure)
      // Stopped before cloudflared printed a link: the user never got one, so this is a failure.
      else if (stopping && !url) reject(new Error('Az előnézet leállt, mielőtt link készült volna.'))
      else if (stopping) resolve()
      else reject(new Error(`A cloudflared váratlanul leállt (kilépési kód: ${code ?? 'ismeretlen'}).\n${log.trim().slice(-1000)}`))
    })
  })
}

export function registerPreviewCommands(program: Command) {
  program
    .command('preview')
    .description('Nyilvános előnézeti link a helyben futó alkalmazásodhoz (legfeljebb 24 óráig)')
    .option('--port <n>', 'a helyi alkalmazás portja (alapból automatikusan keresi)')
    .option('--host <h>', 'a helyi alkalmazás címe', 'localhost')
    .option('--max-hours <n>', 'ennyi óra után leáll (legfeljebb 24)', String(MAX_HOURS))
    .action(async (opts: { port?: string; host: string; maxHours: string }, cmd: Command) => {
      const globals = cmd.optsWithGlobals() as { json?: boolean; apiUrl?: string; apiKey?: string }
      const { apiKey, basicAuth } = resolveConnection({ baseUrl: globals.apiUrl, apiKey: globals.apiKey })
      if (!apiKey && !basicAuth) {
        failCli('Az előnézethez be kell jelentkezned.', 1, {
          code: 'unauthenticated',
          hint: 'Futtasd: haszno login (ellenőrzés: haszno whoami), majd indítsd újra: haszno preview',
        })
      }

      const hours = clampHours(opts.maxHours)
      if (hours === undefined) failCli('A --max-hours pozitív szám legyen (legfeljebb 24).', 2)

      let port: number | undefined
      if (opts.port !== undefined) {
        port = Number(opts.port)
        if (!Number.isInteger(port) || port < 1 || port > 65535) failCli('A --port 1 és 65535 közötti egész szám legyen.', 2)
        if (!(await portAnswers(opts.host, port))) failCli(`Nem válaszol: ${localUrl(opts.host, port)}. ${startHint}`)
      } else {
        for (const candidate of candidatePorts(readPackageJson())) {
          if (await portAnswers(opts.host, candidate)) {
            port = candidate
            break
          }
        }
        if (port === undefined) failCli(`Nem találtam futó helyi alkalmazást. ${startHint}`)
      }

      try {
        const binary = await findCloudflared()
        process.stderr.write(`Alagút indítása: ${localUrl(opts.host, port)}…\n`)
        await runTunnel({ binary, host: opts.host, port, hours, json: globals.json === true })
      } catch (error) {
        failCli(error)
      }
    })
}
