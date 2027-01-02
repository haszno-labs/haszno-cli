import type { Command } from 'commander'
import type { HttpOptions } from '../client/http.js'
import { shopAction } from './customers.js'

export function registerCampaignsCommands(program: Command, opts: HttpOptions) {
  const group = program.command('campaigns').description('Kampányok')
  shopAction(group, opts, 'list', 'Kampányok listázása', 'haszno_list_campaigns')
}
