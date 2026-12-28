import { Option, type Command } from 'commander'
import { failCli } from '../client/cli-error.js'
import { request, type HttpOptions } from '../client/http.js'
import { uploadShopImage } from '../client/shop.js'
import { readJsonArg } from '../client/tool-args.js'

export function registerSupplierCommands(program: Command, http: HttpOptions): void {
  const supplier = program.command('supplier')
    .description('Termékfeltöltés jóváhagyott beszállítói fiókkal')
  supplier.command('upload')
    .description('Bazár-hirdetés vagy saját Medusa-webshop terméke; alapból csak előnézet')
    .addOption(new Option('--target <target>', 'feltöltés célja').choices(['bazaar', 'webshop']).makeOptionMandatory())
    .requiredOption('--input <json|@file|->', 'termék JSON, fájl vagy szabványos bemenet')
    .option('--yes', 'Bazár-hirdetés közzététele vagy Medusa-piszkozat létrehozása')
    .action(async ({ target, input, yes }: { target: 'bazaar' | 'webshop'; input: string; yes?: boolean }, command: Command) => {
      const product = readJsonArg(input, '--input')
      const action = !yes ? 'preview' : target === 'bazaar' ? 'publish' : 'upload'
      const result = await request('POST', `/api/shop/supplier-upload/${target}/${action}`,
        yes ? { confirm: true, product } : product,
        // A timeout may happen after the server has already saved the product. Never retry a write.
        yes ? { ...http, retry: false } : http)
      process.stdout.write(JSON.stringify(result, null, command.optsWithGlobals().json ? 0 : 2) + '\n')
    })
  supplier.command('image <file>')
    .description('Termékfotó feltöltése a saját Haszno-fiókba')
    .option('--yes', 'a fájl feltöltésének jóváhagyása')
    .action(async (file: string, { yes }: { yes?: boolean }, command: Command) => {
      if (!yes) failCli('A kép feltöltéséhez add meg a --yes kapcsolót.', 2,
        { json: Boolean(command.optsWithGlobals().json), code: 'confirmation_required' })
      const result = await uploadShopImage(file, http)
      process.stdout.write(JSON.stringify(result, null, command.optsWithGlobals().json ? 0 : 2) + '\n')
    })
}
