import { expect, it, vi } from 'vitest'
import { parseCsv, printCsv } from '../client/csv.js'

it('protects spreadsheet cells reversibly', () => {
  const values = ['=1', '+2', '-3', '@a', "'=1", '  +1', 'a;"b"\r\nc']
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  try {
    printCsv(values.map(value => ({ value, id: 1 })), ['value', 'id'])
    const text = log.mock.calls[0]![0]
    for (const value of values.slice(0, 6)) expect(text).toContain("\n'" + value + ';')
    expect(parseCsv(text).slice(1).map(row => row.cells[0])).toEqual(values)
  } finally { log.mockRestore() }
})

it('counts physical lines with BOM and quoted commas', () => {
  expect(parseCsv('\uFEFFid,name\r\n1,"a;\nb"\r\n2,"a,b"')[2]).toEqual({ line: 4, cells: ['2', 'a,b'] })
  expect(() => parseCsv('id;name\n1;"a')).toThrow('2. sor')
})
