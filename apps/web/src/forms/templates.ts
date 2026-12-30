// The forms to start from. A template is a list of questions; publishing makes its dataset.
import { tx } from '../i18n'
import { choiceCode, columnName, newQuestionId } from './draft'
import { hasColumn, type Definition, type Kind, type Question } from './model'

interface Row extends Partial<Question> {
  /** The choices, by label. */
  choices?: string[]
  /** Shows only when the question with this label has this answer. */
  when?: [label: string, value: string | boolean]
}

function build(rows: [Kind, string, Row?][]): Definition {
  const questions: Question[] = []
  for (const [type, label, { choices, when, ...rest } = {}] of rows) {
    const q: Question = { id: newQuestionId(), type, label, ...rest }
    if (hasColumn(type))
      q.column = columnName(
        label,
        questions.flatMap((x) => x.column ?? [])
      )
    if (choices)
      q.domain = {
        type: 'coded',
        values: choices.map((label) => ({ code: choiceCode(label, []), label }))
      }
    const other = when && questions.find((x) => x.label === when[0])
    if (when && other)
      q.showIf = {
        all: [
          {
            question: other.id,
            op: 'eq',
            value: other.type === 'choice' ? choiceCode(String(when[1]), []) : when[1]
          }
        ]
      }
    questions.push(q)
  }
  return { questions }
}

export interface FormTemplate {
  id: string
  name: string
  description: string
  build: () => Definition
}

const point: Row = { required: true, geometry: 'Point' }

export const formTemplates = (): FormTemplate[] => [
  {
    id: 'inspection',
    name: tx('Inspeksi aset', 'Asset inspection'),
    description: tx(
      'Kondisi sebuah aset, tindakan yang perlu, dan fotonya. Lokasi titik.',
      'The condition of an asset, what has to be done, and photos. Point location.'
    ),
    build: () => {
      const condition = tx('Kondisi', 'Condition')
      const broken = tx('Rusak', 'Broken')
      return build([
        ['location', tx('Lokasi aset', 'Asset location'), point],
        ['text', tx('Kode aset', 'Asset code'), { required: true }],
        ['date', tx('Tanggal inspeksi', 'Inspection date'), { required: true, autofill: 'today' }],
        [
          'choice',
          condition,
          {
            required: true,
            choices: [tx('Baik', 'Good'), tx('Perlu dirawat', 'Needs care'), broken]
          }
        ],
        [
          'longtext',
          tx('Jenis kerusakan', 'What is broken'),
          { required: true, when: [condition, broken] }
        ],
        ['yesno', tx('Perlu tindak lanjut', 'Follow-up needed')],
        ['photo', tx('Foto', 'Photos')],
        ['longtext', tx('Catatan', 'Notes')]
      ])
    }
  },
  {
    id: 'report',
    name: tx('Laporan temuan', 'Finding report'),
    description: tx(
      'Masalah yang ditemukan di lapangan, dengan tingkat bahaya dan foto wajib. Lokasi titik.',
      'A problem found in the field, with its severity and a required photo. Point location.'
    ),
    build: () => {
      const kind = tx('Jenis temuan', 'Kind of finding')
      const other = tx('Lainnya', 'Other')
      return build([
        ['location', tx('Lokasi temuan', 'Location of the finding'), point],
        [
          'choice',
          kind,
          {
            required: true,
            choices: [
              tx('Kerusakan', 'Damage'),
              tx('Kebersihan', 'Cleanliness'),
              tx('Keamanan', 'Safety'),
              other
            ]
          }
        ],
        ['text', tx('Sebutkan jenisnya', 'Which kind'), { required: true, when: [kind, other] }],
        [
          'choice',
          tx('Tingkat bahaya', 'Severity'),
          {
            required: true,
            choices: [tx('Rendah', 'Low'), tx('Sedang', 'Medium'), tx('Tinggi', 'High')]
          }
        ],
        ['longtext', tx('Uraian', 'Description'), { required: true }],
        ['photo', tx('Foto temuan', 'Photos of the finding'), { required: true }]
      ])
    }
  },
  {
    id: 'handover',
    name: tx('Serah terima', 'Handover'),
    description: tx(
      'Barang atau pekerjaan yang diserahkan, dengan tanda tangan penerima. Tanpa lokasi.',
      'Goods or work handed over, signed by the person who receives it. No location.'
    ),
    build: () =>
      build([
        ['date', tx('Tanggal', 'Date'), { required: true, autofill: 'today' }],
        ['text', tx('Barang atau pekerjaan', 'Goods or work'), { required: true }],
        [
          'number',
          tx('Jumlah', 'Quantity'),
          { integer: true, domain: { type: 'range', min: 1, max: null } }
        ],
        ['yesno', tx('Diterima lengkap', 'Received complete'), { required: true }],
        [
          'longtext',
          tx('Kekurangannya', 'What is missing'),
          { required: true, when: [tx('Diterima lengkap', 'Received complete'), false] }
        ],
        ['section', tx('Penerima', 'Receiver')],
        ['text', tx('Nama penerima', 'Name of the receiver'), { required: true }],
        ['signature', tx('Tanda tangan penerima', 'Signature of the receiver'), { required: true }]
      ])
  }
]
