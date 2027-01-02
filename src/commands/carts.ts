import type { Command } from 'commander'
import type { HttpOptions } from '../client/http.js'
import { shopAction } from './customers.js'

export function registerCartsCommands(program: Command, opts: HttpOptions) {
  const group = program.command('carts').description('Elhagyott kosarak')
  shopAction(group, opts, 'list', 'Elhagyott kosarak listázása', 'haszno_list_abandoned_carts')
}
