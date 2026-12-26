/**
 * CLI command: a picture from this machine to the shop's pictures in Haszno.
 *
 *   haszno upload <file> [--purpose image|mail_image]
 *
 * It prints the public address of the picture, for a webshop page, an article or a letter. Nothing is published by it.
 *
 * Exit codes: 0 success, 1 server error, 2 bad input.
 */
import { readFileSync, statSync } from 'node:fs'
import { Option, type Command } from 'commander'
import { failCli } from '../client/cli-error.js'
import type { HttpOptions } from '../client/http.js'
import { answer, clean, wantsJson } from '../client/text.js'
import { imageType, MAX_IMAGE_BYTES, UPLOAD_PURPOSES, uploadImage, type UploadPurpose } from '../client/upload.js'

/** Reads a file of at most `max` bytes; ends the command when it is none, empty or bigger. */
export function readLocalFile(path: string, max: number, tooBig: string, json: boolean): Buffer {
  let bytes: Buffer
  try {
    const stat = statSync(path)
    if (!stat.isFile()) return failCli(`Ez nem fájl: ${path}`, 2, { json })
    if (stat.size > max) return failCli(tooBig, 2, { json })
    bytes = readFileSync(path)
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === 'ENOENT'
    // failCli itself throws when the command runs inside another program.
    if (!(error as NodeJS.ErrnoException).code?.startsWith('E')) throw error
    return failCli(missing ? `Nincs ilyen fájl: ${path}` : `Nem olvasható: ${path}`, 2, { json })
  }
  if (!bytes.length) failCli(`Üres fájl: ${path}`, 2, { json })
  if (bytes.length > max) failCli(tooBig, 2, { json })
  return bytes
}

export function registerUploadCommand(program: Command, opts: HttpOptions): void {
  program.command('upload <fájl>')
    .description('Kép feltöltése a Hasznóba (JPEG, PNG, WebP, GIF, AVIF, TIFF, legfeljebb 4 MiB); a kép címét írja ki')
    .addOption(new Option('--purpose <cél>', 'image: weboldalhoz, cikkhez; mail_image: levélhez (az Outlook nem mutatja a WebP-t)').choices(UPLOAD_PURPOSES).default('image'))
    .addHelpText('after', '\nA kép típusát a tartalmából állapítja meg. Saját HTML-dizájn feltöltése: haszno webshop own-designs upload <fájl.html>')
    .action(async (path: string, { purpose }: { purpose: UploadPurpose }, cmd: Command) => {
      const json = wantsJson(cmd)
      const bytes = readLocalFile(path, MAX_IMAGE_BYTES, 'A kép legfeljebb 4 MiB (4096 KiB) lehet. Kicsinyítsd a feltöltés előtt.', json)
      const type = imageType(bytes)
      if (!type) {
        return failCli('Ez a fájl a tartalma szerint nem feltölthető kép. JPEG, PNG, WebP, GIF, AVIF vagy TIFF kell.', 2, {
          json, hint: /\.html?$/i.test(path) ? 'HTML-dizájn feltöltése: haszno webshop own-designs upload <fájl.html>' : undefined,
        })
      }
      await answer(cmd, opts, () => uploadImage(bytes, type, purpose, opts), (image) => [
        `Feltöltve: ${clean(image.url)}`, purpose === 'mail_image' ? 'Ezt a címet add meg képként a levélben vagy a levélsablonban.' : 'Ezt a címet add meg képként az oldalon, a sablonban vagy a cikkben.',
      ])
    })
}
