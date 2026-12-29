// Forms: assets of type `form` over one dataset (apps/api/src/routes/forms.rs).
import type { Definition, Question } from '../../forms/model'
import { request, send } from './http'

export interface FormInfo {
  id: string
  dataset_id: string | null
  /** Null when the caller cannot see the dataset. */
  dataset_title: string | null
  /** `none`: publishing creates it. */
  dataset_state: 'none' | 'ok' | 'no_access' | 'deleted'
  published: { version: number; definition: Definition; published_at: string } | null
  // Only for people who can edit the form:
  draft?: Definition
  revision?: number
  /** The draft differs from the published version. */
  changed?: boolean
}

export const createForm = (body: {
  title: string
  description?: string
  folder?: string
  dataset_id?: string
  questions: Question[]
}) => send<FormInfo>('POST', '/api/forms', body)

export const fetchForm = (id: string) => request<FormInfo>(`/api/assets/${id}/form`)

export interface PublishedForm {
  id: string
  title: string
  version: number
}
/** The published forms of a dataset that the user can see. */
export const publishedForms = (dataset: string) =>
  request<PublishedForm[]>(`/api/assets/${dataset}/forms`)

/** Fails with 409 when the draft was changed since `revision`. */
export const saveFormDraft = (id: string, revision: number, questions: Question[]) =>
  send<{ revision: number }>('PUT', `/api/assets/${id}/form/draft`, { revision, questions })

export const publishForm = (
  id: string,
  revision: number,
  dataset?: { title: string; folder?: string }
) => send<FormInfo>('POST', `/api/assets/${id}/form/publish`, { revision, dataset })
