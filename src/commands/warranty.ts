import type { Command } from 'commander'
import type { HttpOptions } from '../client/http.js'
import { shopAction } from './customers.js'

export function registerWarrantyCommands(program: Command, opts: HttpOptions) {
  const group = program.command('warranty').description('Garanciális igények')
  shopAction(group, opts, 'list', 'Garanciális igények listázása', 'haszno_list_warranty_claims')
  shopAction(group, opts, 'show', 'Részletek megjelenítése', 'haszno_get_warranty_claim', ['claimId', 'warrantyClaimId', 'id'])
}
