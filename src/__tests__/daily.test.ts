import { Command } from 'commander'
import { afterEach, expect, it, vi } from 'vitest'
import * as mcp from '../client/mcp.js'
import { commandTree } from '../commands/completion.js'
import { registerCustomersCommands } from '../commands/customers.js'
import { registerMessagesCommands } from '../commands/messages.js'
import { registerCouponsCommands } from '../commands/coupons.js'
import { registerCartsCommands } from '../commands/carts.js'
import { registerCampaignsCommands } from '../commands/campaigns.js'
import { registerWarrantyCommands } from '../commands/warranty.js'

function setup(name: string, data: unknown = []) {
  const program = new Command().option('--json')
  for (const register of [registerCustomersCommands, registerMessagesCommands, registerCouponsCommands, registerCartsCommands, registerCampaignsCommands, registerWarrantyCommands]) {
    register(program, { apiKey: 'test' })
  }
  const properties = { id: { type: 'integer' }, message: { type: 'string' }, code: {}, confirm: {} }
  vi.spyOn(mcp, 'listMcpTools').mockResolvedValue([{ name: 'haszno_' + name, inputSchema: { properties } }])
  const call = vi.spyOn(mcp, 'callMcpBlocks').mockResolvedValue([JSON.stringify(data)])
  const output = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
  const run = async (args: string) => {
    await program.parseAsync(args.split(' '), { from: 'user' })
    return String(output.mock.lastCall?.[0])
  }
  return { program, call, run }
}

afterEach(() => { vi.restoreAllMocks() })

it.each([
  ['customers', 'list_customers'],
  ['messages', 'list_conversations'],
  ['coupons', 'list_coupons'],
  ['carts', 'list_abandoned_carts'],
  ['campaigns', 'list_campaigns'],
  ['warranty', 'list_warranty_claims'],
])('completes and lists empty %s', async (group, tool) => {
  const { program, run, call } = setup(tool)
  expect(commandTree(program).map(node => node.path)).toContain(group + ' list')
  expect(await run(group + ' list')).toContain('Nincs találat')
  expect(call).toHaveBeenCalledWith('haszno_' + tool, {}, expect.anything(), 'read')
})

it.each(['', ' --json'])('protects contact fields and message text%s', async flags => {
  const data = { nested: { customerEmail: 'a@b', phone: '123' }, body: '\x1b[31mOK +36 20 123 4567' }
  const result = await setup('get_conversation_messages', data).run('messages show 1' + flags)
  expect(result).toContain('OK')
  expect(result).not.toMatch(/123|a@b|31m/)
  expect(await setup('get_customer', data).run('customers show 1 --show-contact' + flags)).toContain('a@b')
})

it.each([
  ['messages reply 1 --text OK', 'reply_to_conversation', { id: 1, message: 'OK' }],
  ['coupons create code=A', 'create_coupon', { code: 'A' }],
  ['coupons update 1 code=B', 'update_coupon', { id: 1, code: 'B' }],
  ['coupons delete 1', 'delete_coupon', { id: 1 }],
] as const)('previews and confirms %s', async (args, tool, input) => {
  const preview = setup(tool)
  expect(JSON.parse(await preview.run(args + ' confirm=true --json'))).toMatchObject({ preview: true, input })
  expect(preview.call).not.toHaveBeenCalled()
  const confirmed = setup(tool)
  await confirmed.run(args + ' --yes')
  expect(confirmed.call).toHaveBeenCalledWith('haszno_' + tool, { ...input, confirm: true }, expect.anything(), undefined)
})

it('reports a disabled module', async () => {
  const { run, call } = setup('other')
  const err = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
  vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('exit') })
  await expect(run('warranty show 1 --json')).rejects.toThrow('exit')
  expect(String(err.mock.lastCall?.[0])).toContain('not_available')
  expect(call).not.toHaveBeenCalled()
})

it('hides the contact when already the list of tools is refused', async () => {
  const { run } = setup('list_customers')
  vi.mocked(mcp.listMcpTools).mockRejectedValue(new Error('Access denied for anna@example.com'))
  const err = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
  vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('exit') })
  await expect(run('customers list --json')).rejects.toThrow('exit')
  expect(String(err.mock.calls[0]?.[0])).toContain('Access denied for ***')
})

it('cleans plain text acknowledgements', async () => {
  const { run, call } = setup('delete_coupon')
  call.mockResolvedValue(['\x1b[31mOK'])
  expect(JSON.parse(await run('coupons delete 1 --yes --json'))).toEqual({ text: 'OK' })
})
