import {
  AlignLeft,
  Calendar,
  Camera,
  Hash,
  Heading,
  ListChecks,
  MapPin,
  PenLine,
  TextCursorInput,
  ToggleLeft
} from 'lucide-react'
import type { Kind } from '../../forms/model'

const ICONS = {
  text: TextCursorInput,
  longtext: AlignLeft,
  number: Hash,
  choice: ListChecks,
  yesno: ToggleLeft,
  date: Calendar,
  photo: Camera,
  signature: PenLine,
  location: MapPin,
  section: Heading
} as const
export function KindIcon({ kind, size = 16 }: { kind: Kind; size?: number }) {
  const Icon = ICONS[kind]
  return <Icon size={size} strokeWidth={1.75} aria-hidden />
}
