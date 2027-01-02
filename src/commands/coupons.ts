import type { Command } from 'commander'
import type { HttpOptions } from '../client/http.js'
import { shopAction } from './customers.js'

export function registerCouponsCommands(program: Command, opts: HttpOptions) {
  const group = program.command('coupons').description('Kuponok')
  shopAction(group, opts, 'list', 'Kuponok listázása', 'haszno_list_coupons')
  shopAction(group, opts, 'create', 'Kupon létrehozása', 'haszno_create_coupon')
  shopAction(group, opts, 'update', 'Kupon módosítása', 'haszno_update_coupon', ['couponId', 'id', 'code'])
  shopAction(group, opts, 'delete', 'Kupon törlése', 'haszno_delete_coupon', ['couponId', 'id', 'code'])
}
