import { expect, it } from 'vitest'
import { filledIn } from './records'

it('names a record the way people read it', () => {
  const schema = [
    { name: 'tgl', dataType: 'text' },
    { name: 'jam', dataType: 'text' },
    { name: 'lengkap', alias: 'Diterima lengkap', dataType: 'boolean' },
    { name: 'kode', dataType: 'text' },
    {
      name: 'kondisi',
      domain: { type: 'coded' as const, values: [{ code: 'rusak', label: 'Rusak berat' }] }
    }
  ]
  const [date, time, ...rest] = filledIn(
    {
      tgl: '2026-12-30',
      jam: '2026-12-30T08:30+07:00',
      lengkap: false,
      kode: 'A-1',
      kondisi: 'rusak'
    },
    schema
  )
  expect(date).toMatch(/^30 \S+ 2026$/)
  expect(time).toMatch(/2026/)
  expect(time).not.toContain('T')
  expect(rest).toEqual(['Diterima lengkap: Tidak', 'A-1', 'Rusak berat'])
})
