import { useEffect, useState, type FormEvent } from 'react'
import { ArrowLeft, Download, FileSpreadsheet, Send, Upload } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { api } from '@/services/api'
import type { Connection } from '@/types'
import { campaignApi, errorText, fieldClass, jsonRequest, panelClass, statusLabel, type MetaTemplate } from './shared'

type Preview = {
  draftId: string | null
  validCount: number
  issues: { row: number; reason: string }[]
  samples: { row: number; phone: string; message: string }[]
}
type Columns = { headers: string[]; rowCount: number }
type Report = {
  id: string; template_name: string; template_language: string; sender: string; queued_at: string
  total: number; queued: number; accepted: number; sent: number; delivered: number; read: number; failed: number; unknown: number
}
type RecipientPage = { recipients: { row_number: number; phone: string; status: string; error: string | null }[]; hasMore: boolean }

const statuses = [
  ['total', 'Recipients'], ['queued', 'Queued'], ['accepted', 'Accepted'], ['sent', 'Sent'],
  ['delivered', 'Delivered'], ['read', 'Read'], ['failed', 'Failed'], ['unknown', 'Unconfirmed'],
] as const

export default function Broadcasts({ sender, templates, initialTemplate }: {
  sender: Connection; templates: MetaTemplate[]; initialTemplate: string
}) {
  const available = templates.filter(item => item.status === 'APPROVED' && !item.issue)
  const [templateId, setTemplateId] = useState(initialTemplate)
  const [file, setFile] = useState<File | null>(null)
  const [columns, setColumns] = useState<Columns | null>(null)
  const [mapping, setMapping] = useState<Record<string, number>>({})
  const [preview, setPreview] = useState<Preview | null>(null)
  const [confirmed, setConfirmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [reportRefresh, setReportRefresh] = useState(0)
  const template = available.find(item => item.id === templateId)
  const fields = template ? ['phone', 'opt_in', ...template.variables] : []

  function resetUpload() {
    setFile(null)
    setColumns(null)
    setMapping({})
    setPreview(null)
    setConfirmed(false)
    setError('')
  }

  async function inspect(selected: File) {
    resetUpload()
    setNotice('')
    setBusy(true)
    try {
      const extension = selected.name.split('.').at(-1)?.toLowerCase() || ''
      if (!['csv', 'xlsx'].includes(extension) || selected.size > 2 * 1024 * 1024) {
        throw new Error('Choose an .xlsx or UTF-8 .csv file up to 2 MB.')
      }
      const result = await api<Columns>(`${campaignApi}/spreadsheet?extension=${extension}`, { method: 'POST', body: selected })
      setFile(selected)
      setColumns(result)
      setMapping(Object.fromEntries(fields.map(field => [field, result.headers.findIndex(header => header.toLowerCase() === field)])))
    } catch (cause) {
      setError(errorText(cause))
    } finally {
      setBusy(false)
    }
  }

  async function review(event: FormEvent) {
    event.preventDefault()
    if (!file || !template) return
    setBusy(true)
    setError('')
    try {
      const query = new URLSearchParams({
        phoneNumberId: sender.phoneNumberId, templateId: template.id,
        extension: file.name.split('.').at(-1)?.toLowerCase() || '',
        mapping: JSON.stringify(mapping),
      })
      setPreview(await api<Preview>(`${campaignApi}/preview?${query}`, { method: 'POST', body: file }))
      setConfirmed(false)
    } catch (cause) {
      setError(errorText(cause))
    } finally {
      setBusy(false)
    }
  }

  async function send() {
    if (!preview?.draftId || !confirmed) return
    setBusy(true)
    setError('')
    try {
      await api(`${campaignApi}/${preview.draftId}/send`, jsonRequest('POST', { confirmed }))
      setNotice(`Broadcast queued for ${preview.validCount} recipient${preview.validCount === 1 ? '' : 's'}.`)
      resetUpload()
      setReportRefresh(value => value + 1)
    } catch (cause) {
      setError(errorText(cause))
    } finally {
      setBusy(false)
    }
  }

  return <div className="space-y-5">
    <section className={`${panelClass} p-4 sm:p-5`}>
      <div className="mb-4 flex items-center gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-md bg-teal/10 text-teal"><FileSpreadsheet className="size-4" /></span>
        <div>
          <h2 className="text-sm font-semibold text-navy">New broadcast</h2>
          <p className="text-xs text-slate-500">Sending from {sender.displayPhone}</p>
        </div>
      </div>
      {!preview && <form onSubmit={review} className="space-y-4">
        <fieldset disabled={busy} className="space-y-4">
          <label className="block max-w-md text-xs font-semibold text-navy">
            Approved template
            <select className={`${fieldClass} mt-1`} value={template ? templateId : ''} onChange={event => {
              setTemplateId(event.target.value)
              setNotice('')
              resetUpload()
            }}>
              <option value="">Select a template</option>
              {available.map(item => <option key={item.id} value={item.id}>{item.name} · {item.language}</option>)}
            </select>
          </label>
          {available.length === 0 && <p className="text-sm text-slate-500">A compatible Meta-approved template is required to send.</p>}
          {template && <>
            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-md border border-slate-200 px-3 text-sm font-medium text-navy hover:bg-slate-50 focus-within:ring-2 focus-within:ring-trust/40">
                <Upload className="size-4" /> Choose spreadsheet
                <input type="file" accept=".xlsx,.csv" aria-label="Choose spreadsheet" className="sr-only" onChange={event => {
                  const selected = event.currentTarget.files?.[0]
                  event.currentTarget.value = ''
                  if (selected) void inspect(selected)
                }} />
              </label>
              <Button variant="ghost" size="sm" asChild>
                <a href={`data:text/csv;charset=utf-8,${encodeURIComponent(fields.join(',') + '\n')}`} download="broadcast_columns.csv"><Download /> CSV header example</a>
              </Button>
            </div>
            <p className="text-xs text-slate-500">Use country codes and mark recorded WhatsApp consent with Yes. Up to 2,000 rows.</p>
          </>}
          {file && columns && template && <div className="space-y-3 rounded-md bg-slate-50 p-3">
            <p className="break-all text-xs font-semibold text-navy">{file.name} · {columns.rowCount} rows</p>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {fields.map(field => <label key={field} className="min-w-0 text-xs font-semibold text-navy">
                {field === 'phone' ? 'Phone number' : field === 'opt_in' ? 'WhatsApp opt-in' : field}
                <select className={`${fieldClass} mt-1`} required value={mapping[field] ?? -1}
                  onChange={event => setMapping(current => ({ ...current, [field]: Number(event.target.value) }))}>
                  <option value={-1}>Select column</option>
                  {columns.headers.map((name, index) => <option key={index} value={index}>{name || `Column ${index + 1}`}</option>)}
                </select>
              </label>)}
            </div>
            <Button type="submit" size="sm" disabled={fields.some(field => !(mapping[field] >= 0))}>Preview recipients</Button>
          </div>}
        </fieldset>
        {busy && <p role="status" className="text-xs text-slate-500">Checking spreadsheet…</p>}
      </form>}
      {preview && <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="rounded-full bg-teal/10 px-2 py-1 font-semibold text-teal">{preview.validCount} ready</span>
          <span className="rounded-full bg-amber-50 px-2 py-1 font-semibold text-amber-800">{preview.issues.length} skipped</span>
          {template && <span className="break-all text-slate-500">{template.name} · {template.language}</span>}
        </div>
        {preview.samples.length > 0 && <div className="grid gap-2 md:grid-cols-3">
          {preview.samples.map(sample => <div key={sample.row} className="min-w-0 rounded-md bg-teal/5 p-3">
            <p className="font-mono text-xs text-slate-600">Row {sample.row} · +{sample.phone}</p>
            <p className="mt-1 whitespace-pre-wrap break-words text-sm text-navy">{sample.message}</p>
          </div>)}
        </div>}
        {preview.issues.length > 0 && <details className="rounded-md border border-slate-200 p-3 text-sm">
          <summary className="cursor-pointer font-medium text-navy">Review skipped rows</summary>
          <ul className="mt-2 max-h-48 space-y-1 overflow-y-auto text-xs text-slate-600">
            {preview.issues.map(issue => <li key={issue.row}>Row {issue.row} · {issue.reason}</li>)}
          </ul>
        </details>}
        {preview.draftId && <label className="flex items-start gap-2 text-sm text-slate-700">
          <input type="checkbox" className="mt-1 accent-teal" checked={confirmed} disabled={busy}
            onChange={event => setConfirmed(event.target.checked)} />
          I confirm these recipients agreed to receive these WhatsApp messages.
        </label>}
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={busy} onClick={() => { setPreview(null); setError('') }}><ArrowLeft /> Back to mapping</Button>
          {preview.draftId && <Button disabled={!confirmed || !template || busy} onClick={() => void send()}>
            <Send /> {busy ? 'Queueing…' : `Send to ${preview.validCount} recipient${preview.validCount === 1 ? '' : 's'}`}
          </Button>}
        </div>
      </div>}
      {error && <p role="alert" className="mt-3 break-words text-sm text-red-700">{error}</p>}
      {notice && <p role="status" className="mt-3 text-sm text-teal">{notice}</p>}
    </section>
    <BroadcastHistory refreshKey={reportRefresh} />
    <OptOut sender={sender} />
  </div>
}

export function BroadcastHistory({ refreshKey = 0 }: { refreshKey?: number }) {
  const [items, setItems] = useState<Report[] | null>(null)
  const [selected, setSelected] = useState('')
  const [error, setError] = useState('')
  const report = items?.find(item => item.id === selected)

  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      try {
        const result = await api<{ campaigns: Report[] }>(campaignApi, { signal: controller.signal })
        if (!controller.signal.aborted) {
          setItems(result.campaigns)
          setError('')
        }
      } catch (cause) {
        if (!controller.signal.aborted) setError(errorText(cause))
      }
    }
    void load()
    const interval = window.setInterval(() => { if (!document.hidden) void load() }, 5000)
    return () => { clearInterval(interval); controller.abort() }
  }, [refreshKey])

  return <section className={panelClass} aria-label="Recent broadcasts">
    <div className="border-b border-slate-100 px-4 py-3">
      <h2 className="text-sm font-semibold text-navy">Recent broadcasts</h2>
      <p className="text-xs text-slate-500">All workspace senders</p>
    </div>
    {error && <p role="alert" className="px-4 py-3 text-sm text-red-700">{error}</p>}
    {items?.map(item => <button type="button" key={item.id} onClick={() => setSelected(item.id)}
      className="flex w-full flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3 text-left last:border-0 hover:bg-slate-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-trust">
      <span className="min-w-0">
        <span className="block break-all text-sm font-semibold text-navy">{item.template_name}</span>
        <span className="block text-xs text-slate-500">{item.sender} · {new Date(item.queued_at).toLocaleString()}</span>
      </span>
      <span className="text-xs text-slate-600">{item.queued > 0 ? `${item.queued} queued · ` : ''}{item.sent}/{item.total} sent
        {item.failed > 0 ? ` · ${item.failed} failed` : ''}{item.unknown > 0 ? ` · ${item.unknown} unconfirmed` : ''}
      </span>
    </button>)}
    {!items?.length && !error && <p className="px-4 py-7 text-center text-sm text-slate-500">{items ? 'No broadcasts yet.' : 'Loading broadcasts…'}</p>}
    {report && <BroadcastReport key={report.id} report={report} onClose={() => setSelected('')} />}
  </section>
}

function BroadcastReport({ report, onClose }: { report: Report; onClose: () => void }) {
  const [offset, setOffset] = useState(0)
  const [page, setPage] = useState<RecipientPage | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      try {
        const result = await api<RecipientPage>(`${campaignApi}/${report.id}/recipients?offset=${offset}`, { signal: controller.signal })
        if (!controller.signal.aborted) { setPage(result); setError('') }
      } catch (cause) {
        if (!controller.signal.aborted) setError(errorText(cause))
      }
    }
    void load()
    const interval = window.setInterval(() => { if (!document.hidden) void load() }, 5000)
    return () => { clearInterval(interval); controller.abort() }
  }, [report.id, offset])

  return <Sheet open onOpenChange={open => { if (!open) onClose() }}>
    <SheetContent className="w-full overflow-y-auto p-5 sm:max-w-xl sm:p-6">
      <SheetTitle className="mr-8 break-all">{report.template_name}</SheetTitle>
      <SheetDescription>{report.sender} · {report.template_language}</SheetDescription>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {statuses.map(([key, label]) => <div key={key} className="rounded-md bg-slate-50 p-2">
          <p className="text-xs text-slate-500">{label}</p>
          <p className="mt-0.5 font-semibold text-navy">{report[key]}</p>
        </div>)}
      </div>
      {report.unknown > 0 && <p className="text-xs text-amber-800">Check delivery before resending to any unconfirmed recipient.</p>}
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {page ? <>
        <Table aria-label="Broadcast recipients">
          <TableHeader><TableRow><TableHead>Row</TableHead><TableHead>Phone</TableHead><TableHead>Status</TableHead></TableRow></TableHeader>
          <TableBody>{page.recipients.map(item => <TableRow key={item.row_number}>
            <TableCell>{item.row_number}</TableCell>
            <TableCell className="font-mono text-xs">+{item.phone}</TableCell>
            <TableCell className="whitespace-normal text-xs">
              <span className="font-medium text-navy">{statusLabel(item.status)}</span>
              {item.error && <span className="block break-words text-slate-500">{item.error}</span>}
            </TableCell>
          </TableRow>)}</TableBody>
        </Table>
        {(offset > 0 || page.hasMore) && <div className="flex gap-2">
          <Button size="sm" variant="outline" disabled={offset === 0} onClick={() => { setPage(null); setOffset(value => value - 50) }}>Previous</Button>
          <Button size="sm" variant="outline" disabled={!page.hasMore} onClick={() => { setPage(null); setOffset(value => value + 50) }}>Next</Button>
        </div>}
      </> : !error && <p role="status" className="text-xs text-slate-500">Loading recipients…</p>}
    </SheetContent>
  </Sheet>
}

function OptOut({ sender }: { sender: Connection }) {
  const [value, setValue] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(event: FormEvent) {
    event.preventDefault()
    setMessage('')
    setBusy(true)
    try {
      const phone = value.trim().replace(/[\s().-]/g, '').replace(/^\+/, '')
      await api(`${campaignApi}/opt-outs`, jsonRequest('POST', { phoneNumberId: sender.phoneNumberId, recipient: phone }))
      setValue('')
      setMessage('Recipient opted out of broadcasts from this company.')
    } catch (cause) {
      setMessage(errorText(cause))
    } finally {
      setBusy(false)
    }
  }

  return <details className={`${panelClass} p-4 text-sm`}>
    <summary className="cursor-pointer font-medium text-navy">Record a recipient opt-out</summary>
    <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={submit}>
      <label className="text-xs font-semibold text-navy">Phone with country code
        <Input className="mt-1" type="tel" required value={value} maxLength={30} onChange={event => setValue(event.target.value)} disabled={busy} />
      </label>
      <Button type="submit" size="sm" variant="outline" disabled={busy}>Record opt-out</Button>
    </form>
    {message && <p role="status" className="mt-2 text-xs text-slate-600">{message}</p>}
  </details>
}
