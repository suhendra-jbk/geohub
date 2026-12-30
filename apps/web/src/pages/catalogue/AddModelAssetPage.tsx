// Upload a 3D Tiles archive as a 3D model. The API reads its contents in the background.

import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { createAsset, processModel, uploadAssetFile } from '../../services/api/assets'
import { formatBytes } from '../../components/ui'
import { errMsg } from '../../components/asset/AssetPanels'
import { basicsStep, useAssetBasics } from '../../components/catalogue/AssetBasics'
import { FilePicker } from '../../components/catalogue/FilePicker'
import { CreatePage, Facts, StepForm, useCancel } from '../../components/catalogue/StepForm'
import { tx } from '../../i18n'

const stem = (name: string) => name.replace(/\.[^.]+$/, '')

export function AddModelAssetPage() {
  const navigate = useNavigate()
  const cancel = useCancel()
  const basics = useAssetBasics()
  const [file, setFile] = useState<File | null>(null)
  const [pct, setPct] = useState<number | null>(null)
  const [err, setErr] = useState<string | null>(null)

  const pick = (f: File) => {
    // Dropping a file goes past the filter of the file dialog.
    if (!/\.(zip|3tz)$/i.test(f.name))
      return setErr(
        tx('Pilih arsip 3D Tiles (.zip atau .3tz).', 'Choose a 3D Tiles archive (.zip or .3tz).')
      )
    setErr(null)
    // A name taken from the previous file goes with it.
    if (!basics.title.trim() || (file && basics.title === stem(file.name)))
      basics.setTitle(stem(f.name))
    setFile(f)
  }

  async function save() {
    if (!file) return
    setErr(null)
    setPct(0)
    try {
      const asset = await createAsset({
        title: basics.title.trim(),
        description: basics.description.trim(),
        type: 'model',
        access: basics.access,
        folder: basics.folder || undefined
      })
      await uploadAssetFile(asset.id, file, setPct)
      await processModel(asset.id)
      navigate(`/catalogue/item/${asset.id}`)
    } catch (e) {
      setErr(errMsg(e))
      setPct(null)
    }
  }

  return (
    <CreatePage
      title={tx('Model 3D baru', 'New 3D model')}
      subtitle={tx(
        'Unggah model kawasan atau gedung sebagai 3D Tiles: satu ZIP yang berisi tileset.json dan semua berkasnya. Model harus punya koordinat (georeferensi).',
        'Upload a model of an area or a building as 3D Tiles: one ZIP with tileset.json and all its files. The model needs coordinates (georeferenced).'
      )}
      error={err}
    >
      <StepForm
        busy={pct !== null}
        progress={pct}
        submitLabel={tx('Unggah dan proses', 'Upload and process')}
        busyLabel={tx('Mengunggah…', 'Uploading…')}
        onSubmit={() => void save()}
        onCancel={cancel}
        steps={[
          {
            id: 'file',
            title: tx('File', 'File'),
            missing: file ? [] : [tx('arsip 3D Tiles', 'a 3D Tiles archive')],
            body: (
              <FilePicker
                file={file}
                accept=".zip,.3tz"
                hint="3D Tiles (.zip, .3tz)"
                onPick={pick}
              />
            ),
            review: file && (
              <Facts
                rows={[
                  [tx('Nama file', 'File name'), file.name],
                  [tx('Ukuran', 'Size'), formatBytes(file.size)]
                ]}
              />
            )
          },
          basicsStep(basics, 'model', { titleLabel: tx('Nama model', 'Model name') })
        ]}
      />
    </CreatePage>
  )
}
