import type { Command } from 'commander'
import type { HttpOptions } from '../client/http.js'
import { shopAction } from './customers.js'

export function registerMessagesCommands(program: Command, opts: HttpOptions) {
  const group = program.command('messages').description('Beszélgetések')
  shopAction(group, opts, 'list', 'Beszélgetések listázása', 'haszno_list_conversations')
  shopAction(group, opts, 'show', 'A beszélgetés üzenetei', 'haszno_get_conversation_messages', ['conversationId', 'id'])
  shopAction(group, opts, 'reply', 'Válasz küldése', 'haszno_reply_to_conversation', ['conversationId', 'id'])
}
