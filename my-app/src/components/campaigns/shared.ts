export const campaignApi = '/api/whatsapp/campaigns'

export type MediaFormat = 'IMAGE' | 'VIDEO'
export type HeaderFormat = 'NONE' | 'TEXT' | MediaFormat
export type TemplateButton = { type: string; text: string; url: string; urlExample: string; phoneNumber: string }
export type TemplateDesign = { headerFormat: HeaderFormat; headerText: string; footer: string; buttons: TemplateButton[] }

export type MetaTemplate = {
  id: string
  name: string
  language: string
  category: string
  status: string
  body: string
  headerFormat: string
  headerText: string
  headerImageUrl?: string | null
  footer: string
  buttons: TemplateButton[]
  examples: string[]
  rejectedReason: string | null
  library: boolean
  editable: boolean
  duplicable: boolean
  variables: string[]
  issue: string | null
}

export function mediaFormat(headerFormat?: string): MediaFormat | undefined {
  return headerFormat === 'IMAGE' || headerFormat === 'VIDEO' ? headerFormat : undefined
}

export type LibraryTemplate = { name: string; language: string; body: string }

export const fieldClass = 'h-10 w-full min-w-0 rounded-md border border-slate-200 bg-white px-3 text-sm text-navy outline-none focus-visible:ring-2 focus-visible:ring-trust/30 disabled:opacity-60'
export const panelClass = 'min-w-0 rounded-lg border border-slate-200 bg-white shadow-xs'

export function jsonRequest(method: string, body: object): RequestInit {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
}

export function errorText(error: unknown) {
  return error instanceof Error ? error.message : 'Something went wrong. Try again.'
}

export function statusLabel(status: string) {
  if (status === 'PENDING') return 'In review'
  if (status === 'unknown') return 'Unconfirmed'
  return status.toLowerCase().replaceAll('_', ' ').replace(/^./, char => char.toUpperCase())
}
