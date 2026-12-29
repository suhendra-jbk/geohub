import { useSearchParams } from 'react-router-dom'
import { AnalysisForm } from '../../components/analysis/AnalysisForm'
import { CreatePage, useCancel } from '../../components/catalogue/StepForm'
import { tx } from '../../i18n'

/** Catalogue → Buat Baru → Analisis: a new dataset computed from existing ones. */
export function AnalysisPage() {
  const cancel = useCancel()
  const [params] = useSearchParams()
  return (
    <CreatePage
      title={tx('Analisis spasial', 'Spatial analysis')}
      subtitle={tx(
        'Hitung dataset baru dari dataset yang sudah ada.',
        'Compute a new dataset from the ones you have.'
      )}
    >
      <div className="ds-card">
        <AnalysisForm initialFolder={params.get('folder') ?? ''} onClose={cancel} />
      </div>
    </CreatePage>
  )
}
