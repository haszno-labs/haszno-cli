import { expect, it, vi } from 'vitest'
import { printJson } from '../client/text.js'

it('escapes in JSON the control characters that JSON.stringify leaves as they are', () => {
  let out = ''
  const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => { out += String(chunk); return true })
  const value = { name: 'Bögre\u009b2J\u007f\u202e' }
  try { printJson(value) } finally { spy.mockRestore() }
  expect(out).not.toMatch(/[\x7f-\x9f\u202e]/)
  expect(JSON.parse(out)).toEqual(value)
})

it('hides telephone numbers however they are written, and leaves dates and prices', async () => {
  const { visible } = await import('../client/text.js')
  for (const text of ['Tel: +36 30\u00a0123\u00a04567', '06\u201330\u2013123\u20114567', '555-1234', '1234 5678', '123 45 67', '+36\u200b301234567', 'a@example.com']) {
    expect(visible(text, false, false)).toMatch(/^(?:Tel: )?\*\*\*$/)
    expect(visible(text, true, false)).toBe(text)
  }
  for (const text of ['2026-01-01T10:00:00.000Z', '12 990 Ft', '1 234 567 Ft', '2024-2025', '12345678-1234-4234-8234-123456789012']) expect(visible(text, false, false)).toBe(text)
  expect(visible('Call +36 30 123 4567x12', false, false)).toBe('Call ***x12')
  expect(visible({ 'a@example.com': { tel_number: 36301234567, telnum: 1, note: 'x' } })).toEqual({ '***': { note: 'x' } })
  expect(visible({ customerTel: 36301234567, billingZip: '1234', line1: 'Fő utca 1', billing: { name: 'Anna' }, shipping: 990, hotel: 'x', HOTEL: 'y' })).toEqual({ shipping: 990, hotel: 'x', HOTEL: 'y' })
  expect(visible({ contact: 36301234567, shippingLine1: 'Fő utca 1', recipient: 'Anna, Budapest', invoice: true })).toEqual({ invoice: true })
  // What the hosted tools send, and a number under a name nobody thought of.
  expect(visible({ customerEmail: 'a@b', customerName: 'Anna', contactName: 'Anna', call: 36301234567, orderCount: 2, externalId: 7412589630123, totalSpentGross: 125000000 }))
    .toEqual({ orderCount: 2, externalId: 7412589630123, totalSpentGross: 125000000 })
  // An identifier stays in its own field, but not a contact detail written into one.
  const order = { externalId: '123456789012', sku: '5991234567890', trackingNumber: 'GLS-2027-00012345678', orderNumber: '#1000123456', totalGross: 120000000 }
  expect(visible(order)).toEqual(order)
  expect(visible({ externalId: 'a@b.hu', number: '+36 30 123 4567', sku: 'X-06-30-123-4567', orderNumber: 'tel-06301234567', phoneNumber: '36301234567' })).toEqual({ externalId: '***', number: '***', sku: 'X-***', orderNumber: 'tel-***' })
  expect(visible('12345678-1234-4234-8234-123456789012@example.com', false, false)).toBe('***')
})
