import { useEffect, useState, type ReactNode } from 'react'
import { Camera, FileText, Paperclip, X } from 'lucide-react'
import { tx } from '../i18n'

function Tile({ file, onRemove }: { file: File; onRemove?: () => void }) {
  const [src, setSrc] = useState('')
  useEffect(() => {
    if (!file.type.startsWith('image/')) return
    const url = URL.createObjectURL(file)
    setSrc(url)
    return () => URL.revokeObjectURL(url)
  }, [file])
  return (
    <li className="field-photo">
      {src ? <img src={src} alt={file.name} /> : <FileText size={22} strokeWidth={1.5} />}
      {!src && <span>{file.name}</span>}
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          title={tx('Buang {t}', 'Remove {t}', { t: file.name })}
          aria-label={tx('Buang {t}', 'Remove {t}', { t: file.name })}
        >
          <X size={16} strokeWidth={2} />
        </button>
      )}
    </li>
  )
}

/** The photos and files that go with a feature once it is saved. */
export function PhotoPicker({
  label = tx('Foto / lampiran', 'Photo / attachment'),
  files,
  stored,
  onChange,
  children
}: {
  label?: ReactNode
  files: File[]
  /** Already queued by an attempt to save that failed halfway: it cannot be taken back here. */
  stored: (file: File) => boolean
  onChange: (files: File[]) => void
  children?: ReactNode
}) {
  const add = (
    label: string,
    icon: React.ReactNode,
    input: { accept: string; camera?: boolean }
  ) => (
    <label className="field-photo-add">
      <input
        type="file"
        className="sr-only"
        accept={input.accept}
        capture={input.camera ? 'environment' : undefined}
        multiple={!input.camera}
        onChange={(e) => {
          const picked = Array.from(e.target.files ?? [])
          e.target.value = '' // so the same file can be chosen again
          if (picked.length) onChange([...files, ...picked])
        }}
      />
      {icon}
      {label}
    </label>
  )
  return (
    <div className="field-photos">
      <span className="field-label">{label}</span>
      {files.length > 0 && (
        <ul>
          {files.map((f, i) => (
            <Tile
              key={`${f.name}-${f.lastModified}-${i}`}
              file={f}
              onRemove={stored(f) ? undefined : () => onChange(files.filter((x) => x !== f))}
            />
          ))}
        </ul>
      )}
      <div className="field-photo-actions">
        {add(tx('Ambil foto', 'Take a photo'), <Camera size={20} strokeWidth={1.75} />, {
          accept: 'image/*',
          camera: true
        })}
        {add(tx('Pilih file', 'Choose files'), <Paperclip size={20} strokeWidth={1.75} />, {
          accept: 'image/*,audio/*,application/pdf'
        })}
      </div>
      {files.length > 0 && (
        <small className="muted">
          {tx('{n} file akan diunggah saat sinkron', '{n} files will be uploaded on sync', {
            n: files.length
          })}
        </small>
      )}
      {children}
    </div>
  )
}
