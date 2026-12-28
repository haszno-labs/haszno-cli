/**
 * `haszno deploy`: what runs on the shop's own Coolify server and Vercel account, why a build failed, and building it again.
 *
 *   haszno deploy [status [name]]                          applications with their last deployment
 *   haszno deploy log <deployment>                         one deployment with the end of its build log
 *   haszno deploy redeploy <application> [--yes] [--wait]  build it again; without --yes only a preview
 *
 * Every command takes --on coolify|vercel. It calls the haszno_coolify_* and haszno_vercel_* tools of the hosted MCP server.
 */
import { InvalidArgumentError, Option, type Command } from 'commander'
import { failCli } from '../client/cli-error.js'
import { distance, shellQuote } from '../client/did-you-mean.js'
import { CodedError, HasznoApiError } from '../client/error.js'
import type { HttpOptions } from '../client/http.js'
import { mcpJson, writeError } from '../client/mcp-json.js'
import { parseWhole } from '../client/numbers.js'
import { clean, cut, notOffered, printJson, printLines, requireLogin, table, wantsJson } from '../client/text.js'
import { localTimeOf } from '../client/time.js'
import { terminalText } from '../client/tool-args.js'

const SERVICES = ['coolify', 'vercel'] as const
type Service = (typeof SERVICES)[number]
const NAMES: Record<Service, string> = { coolify: 'Coolify', vercel: 'Vercel' }
const CONNECT_URL = 'https://haszno.com/app/bekotesek'
const POLL_MS = 10_000
/** Exit code of --wait when another deployment was already running and passed: nothing failed, but nothing new was built. */
const NOT_STARTED = 3
/** Vercel's answer has at most this many projects. */
const MAX_PROJECTS = 100

const APP_STATES: Record<string, string> = { running: 'fut', starting: 'indul', unhealthy: 'hibásan fut', stopped: 'áll' }
const STATES: Record<string, string> = {
  queued: 'sorban áll', running: 'épül', passed: 'kész', failed: 'hibás', blocked: 'visszatartva', cancelled: 'leállítva', skipped: 'kihagyva', unknown: 'ismeretlen',
}
const ENDED = new Set(['passed', 'failed', 'blocked', 'cancelled', 'skipped'])

interface Problem { message: string; connection?: string; part?: string }
interface Raw {
  connectionId: number; state: string; commit: string | null; commitMessage: string | null; startedAt: string | null; finishedAt: string | null
  durationSeconds: number | null; url: string | null; staged?: boolean; error?: string | null
}
interface CoolifyDeployment extends Raw { uuid: string; applicationUuid: string | null; application: string | null; kind: string }
interface VercelDeployment extends Raw { id: string; project: string | null }
interface Overview {
  connected?: false
  connections?: { id: number }[]
  problems?: Problem[]
  applications?: { connectionId: number; uuid: string; name: string; state: string; domains: string[]; branch: string | null }[]
  projects?: { connectionId: number; id: string; name: string; domains: string[]; branch: string | null; last: VercelDeployment | null; lastUnread: string | null }[]
  total?: number
  partial?: boolean
}
interface Last { id: string; state: string; commit: string | null; commitMessage: string | null; startedAt: string | null; finishedAt: string | null; url: string | null; staged?: boolean; error?: string | null }
interface App {
  on: Service; connectionId: number; id: string; name: string
  /** Vercel does not tell whether a project runs. */
  state: string | null
  branch: string | null; domains: string[]; last: Last | null
  /** false: `last` could not be read, so null does not mean „never deployed”. */
  lastKnown: boolean
}
interface Found { on: Service; connected: boolean; connections: number[]; apps: App[]; problems: string[]; partial: boolean; error?: unknown
  /** Names of the connections whose applications could not be read: a second one of the same name may be there. */
  unread: string[]
}
interface Detail extends Raw { application?: string | null; project?: string | null; log: { text: string; cut: boolean } | null; logNote: string | null }
interface Started { status: 'started' | 'already_running'; deploymentUuid?: string | null; deploymentId?: string | null }

const lastOf = (id: string, d: Raw): Last => ({
  id, state: d.state, commit: d.commit, commitMessage: d.commitMessage, startedAt: d.startedAt, finishedAt: d.finishedAt, url: d.url,
  ...(d.staged !== undefined && { staged: d.staged }), ...(d.error && { error: d.error }),
})
const stateText = (last: Last) => (STATES[last.state] ?? clean(last.state)) + (last.staged ? ', de még nem éles' : '')
const notConnected = (what: string) => new CodedError(`${what} nincs bekötve ehhez a bolthoz. A tulajdonos itt kötheti be: ${CONNECT_URL}`, 'not_connected')
/** A log can hold anything, also in the JSON. */
const count = (min: number, max: number) => (text: string): number => {
  const n = parseWhole(text)
  if (!(n >= min && n <= max)) throw new InvalidArgumentError(`${min} és ${max} közötti egész számot adj meg.`)
  return n
}

const unreadIn = (overview: Overview, parts: string[]) => (overview.problems ?? []).filter((p) => parts.includes(p.part ?? '')).map((p) => clean(p.connection) || '?')

export interface DeployDeps { sleep: (ms: number) => Promise<unknown>; now: () => number }
const realDeps: DeployDeps = { sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)), now: Date.now }

export function registerDeployCommands(program: Command, opts: HttpOptions, deps: DeployDeps = realDeps): void {
  const read = <T>(name: string, args: Record<string, unknown> = {}) => mcpJson<T>(name, args, opts, 'read')

  async function coolify(withLast: boolean): Promise<Found> {
    const none = { deployments: [] as CoolifyDeployment[], partial: true, problems: [] as Problem[] }
    const [overview, deployments] = await Promise.all([
      read<Overview>('haszno_coolify_overview'),
      withLast ? read<typeof none>('haszno_coolify_deployments', { limit: 50 }).catch((error: unknown) => ({ ...none, problems: [{ message: clean((error as Error).message) }] })) : none,
    ])
    const apps = (overview.applications ?? []).map((a): App => {
      // Newest first. A pull request's own copy says nothing about the running application.
      const last = deployments.deployments.find((d) => d.connectionId === a.connectionId && d.applicationUuid === a.uuid && d.kind !== 'preview')
      return { on: 'coolify', connectionId: a.connectionId, id: a.uuid, name: a.name, state: a.state, branch: a.branch, domains: a.domains, last: last ? lastOf(last.uuid, last) : null, lastKnown: !!last || !deployments.partial }
    })
    return {
      on: 'coolify', connected: overview.connected !== false, connections: (overview.connections ?? []).map((c) => c.id), apps, partial: false, unread: unreadIn(overview, ['all', 'applications']),
      problems: [...new Set([...overview.problems ?? [], ...deployments.problems ?? []].map((p) => clean(p.message)))],
    }
  }

  async function vercel(name?: string): Promise<Found> {
    const overview = await read<Overview>('haszno_vercel_overview', { ...(name !== undefined && { name }), limit: MAX_PROJECTS })
    const projects = overview.projects ?? []
    return {
      on: 'vercel', connected: overview.connected !== false, connections: (overview.connections ?? []).map((c) => c.id), unread: unreadIn(overview, ['all']),
      partial: overview.partial === true || (overview.total ?? 0) > projects.length, problems: (overview.problems ?? []).map((p) => clean(p.message)),
      apps: projects.map((p) => ({ on: 'vercel', connectionId: p.connectionId, id: p.id, name: p.name, state: null, branch: p.branch, domains: p.domains, last: p.last && lastOf(p.last.id, p.last), lastKnown: !p.lastUnread })),
    }
  }

  /** What is connected, from one service or both. One that cannot be read does not hide the other. */
  async function look(on: Service | undefined, { withLast = false, name }: { withLast?: boolean; name?: string } = {}): Promise<Found[]> {
    const services = on ? [on] : SERVICES
    const found = await Promise.all(services.map((service) => (service === 'coolify' ? coolify(withLast) : vercel(name)).catch((raw: unknown): Found => {
      const error = notOffered(raw)
      return { on: service, connected: false, connections: [], apps: [], problems: [], partial: false, unread: [], error }
    })))
    // A server or a key without the tools of one service is the same as that service not connected.
    const errors = found.filter((f) => f.error !== undefined && !(services.length > 1 && f.error instanceof CodedError && f.error.code === 'not_available'))
    if (!found.some((f) => f.connected) && errors.length) throw errors[0]!.error
    if (found.every((f) => f.error !== undefined)) throw found[0]!.error
    for (const f of errors) f.problems.push(clean((f.error as Error).message))
    return found
  }

  const needConnected = (found: Found[], on: Service | undefined) => {
    if (!found.some((f) => f.connected)) throw notConnected(on ? `A ${NAMES[on]}` : 'Sem Coolify, sem Vercel')
  }

  /** The one application the typed name or id means. */
  async function pick(typed: string, on: Service | undefined): Promise<App> {
    let found = await look(on)
    needConnected(found, on)
    const match = () => {
      const apps = found.flatMap((f) => f.apps)
      const exact = apps.filter((a) => a.id === typed || a.name === typed)
      return exact.length ? exact : apps.filter((a) => a.name.toLowerCase() === typed.toLowerCase())
    }
    let hits = match()
    const all = found.flatMap((f) => f.apps)
    // Beyond the first hundred projects Vercel has to be asked by name, also for a second one of that name.
    if (!hits.some((a) => a.id === typed) && found.some((f) => f.on === 'vercel' && f.connected && f.partial)) {
      const more = await vercel(typed)
      found = found.map((f) => (f.on === 'vercel' ? more : f))
      hits = match()
    }
    // An id means one application wherever it is; a name may stand for another one where we could not look.
    if (hits.length === 1 && hits[0]!.id === typed) return hits[0]!
    const unseen = found.flatMap((f) => [
      ...(f.error !== undefined && f.problems.length ? [`${NAMES[f.on]} (${f.problems[0]})`] : []), ...f.unread.map((connection) => `${NAMES[f.on]}: „${connection}” kapcsolat`),
      // A project name is there only once in a Vercel team, so with one team its own hit is enough.
      ...(f.partial && !(f.connections.length === 1 && hits.every((a) => a.on === f.on)) ? [`${NAMES[f.on]}: nem minden projekt`] : []),
    ])
    if (hits.length && unseen.length) {
      // The server looks for projects by name only: an id beyond the first hundred would not be found.
      const far = hits.filter((a) => a.on === 'vercel' && !all.some((b) => b.id === a.id))
      throw new CodedError(`Nem indult el semmi: a név nem elég, mert most nem olvasható mindenhol, van-e még ilyen nevű alkalmazás. Nem olvasható: ${unseen.join(', ')}. ` +
        `${far.length === hits.length ? 'Innen most nem indítható, a Vercel oldalán indítsd el.' : 'Add meg az azonosítóját.'} Amit találtunk: ${hits.map((a) => `${NAMES[a.on]} ${clean(a.name)} (${a.id})${far.includes(a) && far.length < hits.length ? ' (ez csak a Vercel oldalán indítható)' : ''}`).join(', ')}.`, 'ambiguous')
    }
    if (hits.length === 1) return hits[0]!
    if (hits.length) {
      const both = new Set(hits.map((a) => a.on)).size > 1
      const how = both ? 'Add meg, melyikre gondolsz: --on coolify vagy --on vercel.' : 'A neve helyett add meg az azonosítóját.'
      throw new CodedError(`Több ilyen nevű alkalmazás van: ${hits.map((a) => `${NAMES[a.on]} ${clean(a.name)} (${a.id})`).join(', ')}. ${how}`, 'ambiguous')
    }
    const near = all.filter((a) => { const [x, y] = [a.name.toLowerCase(), typed.toLowerCase()]; return x.includes(y) || y.includes(x) || distance(x, y) <= 2 }).slice(0, 5)
    const problems = found.flatMap((f) => f.problems)
    throw new CodedError(`Nincs ilyen alkalmazás: ${typed}.${near.length ? ` Hasonló: ${near.map((a) => clean(a.name)).join(', ')}.` : ''} A lista: haszno deploy status${problems.length ? `. Nem minden látszik: ${problems.join(' ')}` : ''}`, 'not_found')
  }

  const detail = (on: Service, connectionId: number, id: string, lines?: number) =>
    read<Detail>(`haszno_${on}_deployment`, { connectionId, [on === 'coolify' ? 'deploymentUuid' : 'deploymentId']: id, ...(lines !== undefined && { lines }) })

  const detailLines = (on: Service, id: string, d: Detail): string[] => [
    `${NAMES[on]}: ${clean(d.application ?? d.project) || '?'}, ${stateText(lastOf(id, d))}`,
    `  telepítés: ${id}${d.startedAt ? `, indult: ${localTimeOf(d.startedAt)}` : ''}${d.durationSeconds === null || d.durationSeconds === undefined ? '' : `, ${Math.round(d.durationSeconds)} másodperc`}`,
    ...(d.commit ? [`  commit: ${clean(d.commit).slice(0, 10)} ${cut(clean(d.commitMessage), 100)}`] : []),
    ...(d.error ? [`  hiba: ${clean(d.error)}`] : []), ...(d.url ? [`  ${clean(d.url)}`] : []),
    '', ...(d.log ? [...(d.log.cut ? ['… (a napló vége, több sor: --lines)'] : []), terminalText(d.log.text)]
      : [`A napló innen nem olvasható.${d.logNote ? ` ${clean(d.logNote)}` : ''}${d.url ? ' A fenti címen megnyílik.' : ''}`]),
  ]

  /** Asks until the deployment has ended or the time is up. A lost connection does not end it: the build goes on. */
  async function finished(app: App, id: string, limitMs: number): Promise<Detail | undefined> {
    const end = deps.now() + limitMs
    let lost = 0
    for (;;) {
      const left = end - deps.now()
      if (left <= 0) return undefined
      await deps.sleep(Math.min(POLL_MS, left))
      try {
        const now = await detail(app.on, app.connectionId, id, 40)
        if (ENDED.has(now.state)) return now
        lost = 0
      } catch (error) {
        if (++lost >= 5) throw error
      }
    }
  }

  const deploy = program.command('deploy').description('Ami a saját Coolify-szervereden és Vercel-fiókodban fut: állapot, telepítési napló, újratelepítés')
  const onOption = () => new Option('--on <hol>', 'csak az egyik: coolify vagy vercel').choices([...SERVICES])

  deploy.command('status [alkalmazás]', { isDefault: true })
    .description('Az alkalmazások és az utolsó telepítésük (ez fut a puszta haszno deploy parancsra is)')
    .addOption(onOption())
    .action(async (name: string | undefined, { on }: { on?: Service }, cmd: Command) => {
      const json = wantsJson(cmd)
      // Also a mistyped subcommand with its argument ends here.
      if (cmd.args.length > 1) failCli(`Ezt nem értjük: ${cmd.args.join(' ')}. Súgó: haszno help deploy`, 2, { json })
      requireLogin(opts, json)
      let found: Found[]
      try { found = await look(on, { withLast: true, name }) } catch (error) { return failCli(error, 1, { json }) }
      const wanted = name?.toLowerCase()
      const applications = found.flatMap((f) => f.apps).filter((a) => !wanted || a.name.toLowerCase().includes(wanted) || a.id === name)
      const problems = found.flatMap((f) => f.problems.map((message) => ({ on: f.on, message })))
      const partial = found.some((f) => f.partial)
      const connected = found.some((f) => f.connected)
      if (json) {
        return printJson({ connected: Object.fromEntries(found.map((f) => [f.on, f.error === undefined ? f.connected : null])), applications, partial, problems, ...(!connected && { connectUrl: CONNECT_URL }) })
      }
      if (!connected) return printLines([notConnected(on ? `A ${NAMES[on]}` : 'Sem Coolify, sem Vercel').message])
      const failed = applications.find((a) => a.last?.state === 'failed')
      printLines([
        ...(applications.length ? table(['Hol', 'Alkalmazás', 'Állapot', 'Utolsó telepítés', 'Mikor', 'Telepítés', 'Cím'], applications.map((a) => [
          NAMES[a.on], cut(clean(a.name), 40), a.state === null ? '–' : APP_STATES[a.state] ?? 'ismeretlen',
          a.last ? stateText(a.last) : a.lastKnown ? 'még nem volt' : 'nem ismert', a.last?.startedAt ? localTimeOf(a.last.startedAt) : '–', clean(a.last?.id) || '–', clean(a.domains[0]) || '–',
        ])) : [name === undefined ? 'Nincs alkalmazás.' : `Nincs ilyen alkalmazás: ${clean(name)}`]),
        ...(partial ? ['Nem minden projekt fért bele. Név szerint: haszno deploy status <név>'] : []),
        ...problems.map((p) => `${NAMES[p.on]}: ${p.message}`),
        ...(failed ? ['', `Miért hibás: haszno deploy log ${clean(failed.last!.id)}`] : []),
      ])
    })

  deploy.command('log <telepítés>')
    .description('Egy telepítés állapota és a naplója vége; az azonosítót a haszno deploy status mutatja')
    .addOption(onOption())
    .option('--lines <n>', 'ennyi sor a napló végéről (1–300)', count(1, 300), 100)
    .action(async (id: string, { on, lines }: { on?: Service; lines: number }, cmd: Command) => {
      const json = wantsJson(cmd)
      if (!/^[A-Za-z\d_-]{1,64}$/.test(id)) failCli('Ez nem egy telepítés azonosítója.', 2, { json, hint: 'Az azonosítók: haszno deploy status' })
      requireLogin(opts, json)
      // Vercel's ids start with dpl_, so the other service need not be asked.
      const where = on ?? (id.startsWith('dpl_') ? 'vercel' : undefined)
      try {
        const found = await look(where)
        needConnected(found, where)
        let failure: unknown
        for (const { service, connectionId } of found.flatMap((f) => f.connections.map((connection) => ({ service: f.on, connectionId: connection })))) {
          try {
            const answer = await detail(service, connectionId, id, lines)
            if (json) return printJson({ on: service, ...answer })
            return printLines(detailLines(service, id, answer))
          } catch (error) {
            // Not on this server: perhaps on the next one. Any other trouble is worth more than „not found”.
            if (failure === undefined || (failure instanceof HasznoApiError && failure.status === 404)) failure = error
          }
        }
        // The one that cannot be read may have it.
        const unread = found.find((f) => f.error !== undefined && f.problems.length)
        throw unread?.error ?? failure ?? new CodedError(`Nincs ilyen telepítés: ${id}`, 'not_found')
      } catch (error) {
        return failCli(notOffered(error), 1, { json, hint: 'Az azonosítók: haszno deploy status' })
      }
    })

  deploy.command('redeploy <alkalmazás>')
    .description('Újraépít és telepít egy alkalmazást. Alapból csak előnézet; indítás: --yes')
    .addOption(onOption())
    .option('--yes', 'elindítja')
    .option('--wait', 'a --yes mellett megvárja, hogy sikerült-e. Kilépési kód: 0 sikerült, 1 nem, 3 már futott egy másik, ezért a kért nem indult el')
    .option('--timeout <perc>', 'a --wait legfeljebb ennyi percig vár', count(1, 120), 15)
    .addHelpText('after', '\nA Coolify az ág legutóbbi commitját építi meg, a Vercel ugyanazt a verziót építi újra, amely most az utolsó éles telepítés.')
    .action(async (typed: string, o: { on?: Service; yes?: boolean; wait?: boolean; timeout: number }, cmd: Command) => {
      const json = wantsJson(cmd)
      if (o.wait && !o.yes) failCli('A --wait csak a --yes mellett használható.', 2, { json })
      requireLogin(opts, json)
      let app: App
      let args: Record<string, unknown>
      try {
        app = await pick(typed, o.on)
        if (app.on === 'coolify') args = { connectionId: app.connectionId, applicationUuid: app.id, application: app.name }
        else {
          if (!app.lastKnown) {
            const [last] = (await read<{ deployments: VercelDeployment[] }>('haszno_vercel_deployments', { connectionId: app.connectionId, projectId: app.id, productionOnly: true, limit: 1 })).deployments
            if (last) app = { ...app, last: lastOf(last.id, last) }
          }
          if (!app.last) throw new CodedError('Ennek a projektnek még nincs éles telepítése, ezért nincs mit újratelepíteni.', 'nothing_to_redeploy')
          args = { connectionId: app.connectionId, projectId: app.id, project: app.name, deploymentId: app.last.id }
        }
        if (!o.yes) {
          const preview = await mcpJson<{ willBeRefused?: string }>(`haszno_${app.on}_redeploy`, args, opts, 'preview')
          if (json) return printJson({ on: app.on, ...preview })
          return printLines([
            'ELŐNÉZET, nem indult el semmi.', '', `${NAMES[app.on]}: ${clean(app.name)}${app.domains.length ? ` (${app.domains.map(clean).join(', ')})` : ''}`,
            app.on === 'coolify' ? `  A(z) ${clean(app.branch) || 'beállított'} ág legutóbbi commitját építi meg, és siker után lecseréli a most futó verziót.`
              : `  Ugyanezt a verziót építi újra, és siker után ez lesz az éles: ${clean(app.last?.commit).slice(0, 10)} ${cut(clean(app.last?.commitMessage), 80)}`.trimEnd(),
            '', ...(preview.willBeRefused ? [`Most nem indítható: ${clean(preview.willBeRefused)}`]
              : [`Indítás: haszno deploy redeploy ${shellQuote(typed)}${o.on ? ` --on ${o.on}` : ''} --yes`, 'A --wait kapcsolóval megvárja az eredményt.']),
          ])
        }
      } catch (error) {
        return failCli(notOffered(error), 1, { json })
      }

      let started: Started
      try {
        started = await mcpJson<Started>(`haszno_${app.on}_redeploy`, { ...args, confirm: true }, opts)
      } catch (error) {
        return failCli(writeError(notOffered(error)), 1, { json, hint: 'Mielőtt újra elindítod, nézd meg: haszno deploy status' })
      }
      const id = started.deploymentUuid ?? started.deploymentId ?? null
      const result = { on: app.on, status: started.status, application: app.name, connectionId: app.connectionId, deployment: id }
      const later = id ? `haszno deploy log ${id} --on ${app.on}` : `haszno deploy status ${shellQuote(app.name)}`
      const running = started.status === 'already_running'
      const said = running ? 'Már folyt egy telepítés, ezért nem indult újabb' : 'Elindult'
      if (!o.wait) {
        if (json) return printJson(result)
        return printLines([`${said}: ${clean(app.name)} (${NAMES[app.on]})${id ? `, telepítés: ${id}` : ''}`, `Az eredménye: ${later}`])
      }
      if (!id) {
        if (json) printJson(result)
        return failCli(`${said}, de a szerver nem adta meg a telepítés azonosítóját, ezért nem tudjuk megvárni.`, 1, { json, code: 'result_unknown', hint: `Az eredménye: ${later}` })
      }
      if (!json) process.stderr.write(`${said}: ${clean(app.name)} (${id}), várok, amíg elkészül…\n`)
      let end: Detail | undefined
      try {
        end = await finished(app, id, o.timeout * 60_000)
      } catch (error) {
        return failCli(notOffered(error), 1, { json, hint: `${running ? 'Egy korábban indított telepítés fut' : 'A telepítés elindult'}, csak az eredménye nem ismert. Ne indítsd újra: ${later}` })
      }
      if (json) printJson({ ...result, state: end?.state ?? 'running', ...(end && { finishedAt: end.finishedAt, url: end.url, commit: end.commit, ...(end.staged !== undefined && { staged: end.staged }), ...(end.error && { error: end.error }), ...(end.state !== 'passed' && { log: end.log }) }) })
      if (!end) return failCli(`${o.timeout} perc alatt nem lett vége, a telepítés még tarthat.`, 1, { json, code: 'wait_timeout', hint: `Ne indítsd újra. Az eredménye: ${later}` })
      if (end.state === 'passed' && running) {
        // It may be an older commit, so a script must not take it for the deployment that was asked for.
        return failCli('A már futó telepítés sikerült, de a kért új telepítés nem indult el: lehet, hogy egy korábbi commit épült meg.', NOT_STARTED, {
          json, code: 'not_started', hint: `Melyik commit: ${later}. Ha nem az, amit vártál, indítsd el újra ugyanezzel a paranccsal.`,
        })
      }
      if (end.state === 'passed') {
        if (!json) printLines([`Kész: ${clean(app.name)} (${NAMES[app.on]})${end.staged ? '. Megépült, de még nem ez az éles verzió: a Vercelben kell élesíteni (Promote).' : ''}`])
        return
      }
      if (!json) printLines(detailLines(app.on, id, end))
      return failCli(`${running ? 'A már futó telepítés nem sikerült, a kért új pedig nem indult el' : 'A telepítés nem sikerült'}: ${STATES[end.state] ?? clean(end.state)}.`, 1, { json, code: 'deployment_failed', hint: `A teljes napló: ${later} --lines 300` })
    })
}
