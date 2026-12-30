/**
 * Pictures of a page go into the page itself: the sandboxed frame loads nothing from outside.
 * Taken are only real picture files: those in the folder of the HTML file (or below it), and those of haszno.com.
 */
import { readFileSync, realpathSync, statSync } from 'node:fs'
import { dirname, resolve, sep } from 'node:path'

/** The type told by the first bytes, whatever the name says. */
function pictureType(bytes: Buffer): string | undefined {
  const start = bytes.subarray(0, 12).toString('latin1')
  if (start.startsWith('\x89PNG')) return 'image/png'
  if (start.startsWith('\xff\xd8\xff')) return 'image/jpeg'
  if (/^GIF8[79]a/.test(start)) return 'image/gif'
  if (start.startsWith('RIFF') && start.endsWith('WEBP')) return 'image/webp'
  return /^\s*(<\?xml[^>]*>\s*)?<svg[\s>]/i.test(bytes.subarray(0, 1000).toString('utf8')) ? 'image/svg+xml' : undefined
}

async function bytesOf(name: string, folder: string | undefined, max: number): Promise<Buffer | undefined> {
  if (/^https:\/\/(www\.)?haszno\.com\//i.test(name)) {
    // The tag holds the address escaped.
    const res = await fetch(name.replace(/&amp;/g, '&'), { redirect: 'error', signal: AbortSignal.timeout(10_000) })
    if (!res.ok || Number(res.headers.get('content-length') ?? 0) > max) return undefined
    return Buffer.from(await res.arrayBuffer())
  }
  if (!folder || /^([a-z][a-z0-9+.-]*:|\/)/i.test(name)) return undefined
  const root = realpathSync(folder)
  // Links are followed first, so none leads out of the folder.
  const path = realpathSync(resolve(root, decodeURIComponent(name.replace(/[?#].*$/, ''))))
  if (!path.startsWith(root.endsWith(sep) ? root : root + sep)) return undefined
  const stat = statSync(path)
  return stat.isFile() && stat.size <= max ? readFileSync(path) : undefined
}

/** `source`: the HTML file, "-" for stdin. A picture that cannot be read or would make the page bigger than `max` stays as it was. */
export async function embedPictures(html: string, names: readonly string[], source: string, max: number): Promise<string> {
  const folder = source === '-' ? undefined : dirname(source)
  let page = html
  for (const name of names) {
    const tags = [`src="${name}"`, `src='${name}'`].filter((tag) => page.includes(tag))
    if (!tags.length) continue
    const bytes = await bytesOf(name, folder, max).catch(() => undefined)
    const type = bytes && pictureType(bytes)
    if (!type) continue
    const data = `data:${type};base64,${bytes.toString('base64')}`
    const next = tags.reduce((text, tag) => text.split(tag).join(`src="${data}"`), page)
    if (Buffer.byteLength(next) <= max) page = next
  }
  return page
}
