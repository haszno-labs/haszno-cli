/**
 * CLI commands — Önéletrajzom (the signed-in user's job-seeker profile on haszno.com/shop/oneletrajzom).
 *
 *   haszno oneletrajz show                 the stored profile (name, contact, headline, about, skills, sectors, CV file)
 *   haszno oneletrajz set [options]        fill in fields — only the ones given change (PATCH /api/shop/jobs/profile)
 *   haszno oneletrajz sectors              valid --sectors values with their labels
 *
 * The page in the browser picks the new values up on its own. Consent and automatic applying are not settable here:
 * those stay the user's own switches on the page. Creating a profile needs --consent plus --name and --email.
 */
import type { Command } from 'commander'
import { writeCliError } from '../client/cli-error.js'
import { get, patch, type HttpOptions } from '../client/http.js'

export interface JobSeekerProfile {
  fullName: string
  email: string
  phone: string | null
  headline: string
  about: string
  skills: string[]
  desiredSectors: string[]
  cvFileName: string | null
  consentAt: string | null
  autoApply: boolean
  updatedAt: string
}

export interface SetOptions {
  name?: string
  email?: string
  phone?: string
  headline?: string
  about?: string
  skills?: string
  addSkills?: string
  sectors?: string
  consent?: boolean
}

const PAGE = 'https://haszno.com/shop/oneletrajzom'

function splitList(v: string): string[] {
  return v.split(',').map((s) => s.trim()).filter(Boolean)
}

/** Turns the flags into the PATCH body; `current` is needed only for --add-skills. */
export function buildPatch(o: SetOptions, current: JobSeekerProfile | null): Record<string, unknown> {
  const body: Record<string, unknown> = {}
  if (o.name !== undefined) body['fullName'] = o.name
  if (o.email !== undefined) body['email'] = o.email
  if (o.phone !== undefined) body['phone'] = o.phone === '' ? null : o.phone
  if (o.headline !== undefined) body['headline'] = o.headline
  if (o.about !== undefined) body['about'] = o.about
  if (o.skills !== undefined) body['skills'] = splitList(o.skills)
  if (o.addSkills !== undefined) {
    const base = (body['skills'] as string[] | undefined) ?? current?.skills ?? []
    body['skills'] = [...new Set([...base, ...splitList(o.addSkills)])]
  }
  if (o.sectors !== undefined) body['desiredSectors'] = splitList(o.sectors)
  if (o.consent) body['consent'] = true
  return body
}

function printProfile(p: JobSeekerProfile | null): void {
  if (!p) {
    process.stdout.write(`Még nincs önéletrajz-profil. Létrehozás: haszno oneletrajz set --consent --name "…" --email "…"\n`)
    return
  }
  const rows: Array<[string, string]> = [
    ['Név', p.fullName],
    ['E-mail', p.email],
    ['Telefon', p.phone ?? '—'],
    ['Rövid bemutatkozás', p.headline || '—'],
    ['Készségek', p.skills.length ? p.skills.join(', ') : '—'],
    ['Érdeklődési körök', p.desiredSectors.length ? p.desiredSectors.join(', ') : '—'],
    ['CV (PDF)', p.cvFileName ?? '—'],
    ['Automatikus jelentkezés', p.autoApply ? 'be' : 'ki'],
  ]
  const w = Math.max(...rows.map(([k]) => k.length))
  for (const [k, v] of rows) process.stdout.write(`  ${k.padEnd(w)}  ${v}\n`)
  process.stdout.write(`\n  Bemutatkozó szöveg:\n  ${p.about ? p.about.replace(/\n/g, '\n  ') : '—'}\n\n  ${PAGE}\n`)
}

export function registerOneletrajzCommands(program: Command, opts: HttpOptions): void {
  const cmd = program
    .command('oneletrajz')
    .alias('jobseeker')
    .description('Önéletrajzom — az álláskereső profilod kitöltése és olvasása (haszno.com/shop/oneletrajzom)')

  const isJson = (c: Command) => c.optsWithGlobals<{ json?: boolean }>().json === true

  cmd
    .command('show')
    .description('A tárolt profil')
    .action(async (_o, c: Command) => {
      const json = isJson(c)
      try {
        const r = await get<{ profile: JobSeekerProfile | null }>('/api/shop/jobs/profile', opts)
        if (json) process.stdout.write(JSON.stringify(r) + '\n')
        else printProfile(r.profile)
      } catch (e) {
        writeCliError(e, { json })
        process.exitCode = 1
      }
    })

  cmd
    .command('set')
    .description('Mezők kitöltése — csak a megadottak változnak')
    .option('--name <név>', 'Teljes név (2–120 karakter)')
    .option('--email <cím>', 'E-mail cím')
    .option('--phone <szám>', 'Telefonszám ("" törli)')
    .option('--headline <szöveg>', 'Rövid bemutatkozás (≤160 karakter)')
    .option('--about <szöveg>', 'Bemutatkozó szöveg (≤2000 karakter)')
    .option('--skills <lista>', 'Készségek vesszővel elválasztva — lecseréli a listát (≤30)')
    .option('--add-skills <lista>', 'Készségek hozzáadása a meglévőkhöz')
    .option('--sectors <lista>', 'Érdeklődési körök vesszővel (értékek: haszno oneletrajz sectors) — lecseréli a listát')
    .option('--consent', 'Első kitöltéskor: a felhasználó hozzájárult, hogy jelentkezéskor a hirdető lássa a profilt')
    .action(async (o: SetOptions, c: Command) => {
      const json = isJson(c)
      try {
        const current = o.addSkills !== undefined
          ? (await get<{ profile: JobSeekerProfile | null }>('/api/shop/jobs/profile', opts)).profile
          : null
        const body = buildPatch(o, current)
        if (Object.keys(body).length === 0) throw new Error('Adj meg legalább egy mezőt (pl. --headline, --skills). Súgó: haszno oneletrajz set --help')
        const r = await patch<{ profile: JobSeekerProfile }>('/api/shop/jobs/profile', body, opts)
        if (json) process.stdout.write(JSON.stringify(r) + '\n')
        else {
          process.stdout.write('Mentve. Az oldal a böngészőben magától frissül.\n\n')
          printProfile(r.profile)
        }
      } catch (e) {
        writeCliError(e, { json })
        process.exitCode = 1
      }
    })

  cmd
    .command('sectors')
    .description('A --sectors érvényes értékei')
    .action(async (_o, c: Command) => {
      const json = isJson(c)
      try {
        const r = await get<{ sectors: Array<{ value: string; label: string }> }>('/api/shop/jobs/profile/sectors', opts)
        if (json) process.stdout.write(JSON.stringify(r) + '\n')
        else {
          const w = Math.max(...r.sectors.map((s) => s.value.length))
          for (const s of r.sectors) process.stdout.write(`  ${s.value.padEnd(w)}  ${s.label}\n`)
        }
      } catch (e) {
        writeCliError(e, { json })
        process.exitCode = 1
      }
    })
}
