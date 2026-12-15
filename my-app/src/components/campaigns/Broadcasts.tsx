import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowLeft, Ban, Download, Plus, Send, Upload } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { api } from '@/services/api'
import type { Connection } from '@/types'
import { CampaignHeader, HeaderPreview, TemplatePreview } from './TemplateDesign'
import { campaignApi, errorText, fieldClass, jsonRequest, mediaFormat, panelClass, type MetaTemplate } from './shared'
import { BroadcastHistory } from './BroadcastHistory'

type Preview = {
  draftId: string | null
  validCount: number
  issueCount?: number
  headerImageUrl?: string | null
  issues: { row: number; reason: string }[]
  samples: { row: number; phone: string; message: string }[]
}
type Columns = { headers: string[]; rowCount: number }
type LargeImport = {
  id: string
  status: 'uploading' | 'uploaded' | 'inspecting' | 'awaiting_mapping' | 'processing' | 'ready' | 'failed'
  headers?: string[] | null
  row_count?: number | null
  valid_count?: number | null
  issue_count?: number | null
  issues?: Preview['issues'] | null
  samples?: Preview['samples'] | null
  campaign_id?: string | null
  error?: string | null
}
function csvLine(values: string[]) {
  return values.map(value => `"${value.replaceAll('"', '""')}"`).join(',')
}

export default function Broadcasts({ sender, templates, initialTemplate }: {
  sender: Connection; templates: MetaTemplate[]; initialTemplate: string
}) {
  const [composer, setComposer] = useState(initialTemplate ? { templateId: initialTemplate } : null)
  const [optOutOpen, setOptOutOpen] = useState(false)
  const [launched, setLaunched] = useState('')

  return <>
    <div hidden={Boolean(composer)}>
      <BroadcastHistory key={launched} initialSelection={launched} actions={<>
        <Button variant="outline" size="sm" onClick={() => setOptOutOpen(true)}><Ban /> Opt-out</Button>
        <Button size="sm" className="bg-teal text-white hover:bg-teal/90" onClick={() => setComposer({ templateId: '' })}><Plus /> New broadcast</Button>
      </>} />
    </div>
    {composer && <BroadcastComposer sender={sender} templates={templates} initialTemplate={composer.templateId}
      onClose={() => setComposer(null)} onSent={id => { setComposer(null); setLaunched(id) }} />}
    {optOutOpen && <OptOut sender={sender} onClose={() => setOptOutOpen(false)} />}
  </>
}

function BroadcastComposer({ sender, templates, initialTemplate, onClose, onSent }: {
  sender: Connection; templates: MetaTemplate[]; initialTemplate: string; onClose: () => void; onSent: (id: string) => void
}) {
  const available = templates.filter(item => item.status === 'APPROVED' && !item.issue)
  const [name, setName] = useState('')
  const [templateId, setTemplateId] = useState(initialTemplate)
  const [recipientSource, setRecipientSource] = useState<'manual' | 'spreadsheet'>('manual')
  const [numbers, setNumbers] = useState('')
  const [sharedValues, setSharedValues] = useState<Record<string, string>>({})
  const [file, setFile] = useState<File | null>(null)
  const [headerFile, setHeaderFile] = useState<File | null>(null)
  const [columns, setColumns] = useState<Columns | null>(null)
  const [mapping, setMapping] = useState<Record<string, number>>({})
  const [largeImportId, setLargeImportId] = useState('')
  const [preview, setPreview] = useState<Preview | null>(null)
  const [confirmed, setConfirmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const heading = useRef<HTMLHeadingElement>(null)
  const template = available.find(item => item.id === templateId)
  const headerKind = mediaFormat(template?.headerFormat)
  const templateImage = template?.headerImageUrl
  const headerRequired = Boolean(headerKind && !templateImage)
  const fields = template ? ['phone', 'opt_in', ...template.variables] : []

  useEffect(() => {
    heading.current?.focus()
  }, [preview])

  function resetUpload() {
    setFile(null)
    setColumns(null)
    setMapping({})
    setLargeImportId('')
    setPreview(null)
    setConfirmed(false)
    setError('')
  }

  async function inspect(selected: File) {
    resetUpload()
    setBusy(true)
    try {
      const extension = selected.name.split('.').at(-1)?.toLowerCase() || ''
      if (!['csv', 'xlsx'].includes(extension) || selected.size > 250 * 1024 * 1024) {
        throw new Error('Choose an .xlsx or UTF-8 .csv file up to 250 MB.')
      }
      if (selected.size > 2 * 1024 * 1024) {
        if (!template) throw new Error('Select an approved template first.')
        const created = await api<{ id: string; uploadUrl: string }>(`${campaignApi}/imports`, jsonRequest('POST', {
          phoneNumberId: sender.phoneNumberId,
          templateId: template.id,
          campaignName: name.trim(),
          fileName: selected.name,
          fileSize: selected.size,
        }))
        const uploaded = await fetch(created.uploadUrl, {
          method: 'PUT', body: selected, headers: { 'Content-Type': 'application/octet-stream' },
        })
        if (!uploaded.ok) throw new Error('Could not upload the large spreadsheet to campaign storage.')
        await api(`${campaignApi}/imports/${created.id}/complete`, { method: 'POST' })
        const inspected = await waitForImport(created.id, ['awaiting_mapping'])
        setLargeImportId(created.id)
        setFile(selected)
        const result = { headers: inspected.headers ?? [], rowCount: inspected.row_count ?? 0 }
        setColumns(result)
        setMapping(Object.fromEntries(fields.map(field => [field, result.headers.findIndex(header => header.toLowerCase() === field)])))
        return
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

  async function waitForImport(id: string, ready: LargeImport['status'][]): Promise<LargeImport> {
    const deadline = Date.now() + 30 * 60 * 1000
    while (Date.now() < deadline) {
      const state = await api<LargeImport>(`${campaignApi}/imports/${id}`)
      if (state.status === 'failed') throw new Error(state.error || 'Campaign import failed.')
      if (ready.includes(state.status)) return state
      await new Promise(resolve => window.setTimeout(resolve, 1000))
    }
    throw new Error('Campaign import is still processing. Check the Broadcasts page again shortly.')
  }

  async function review(event: FormEvent) {
    event.preventDefault()
    if (!template || (headerRequired && !headerFile)) return
    setBusy(true)
    setError('')
    try {
      let recipientFile = file
      let recipientMapping = mapping
      if (recipientSource === 'manual') {
        const recipients = numbers.split(/[\r\n,;\t]+/).map(number => number.trim()).filter(Boolean)
        if (!recipients.length || recipients.length > 2000) {
          throw new Error('Enter between 1 and 2,000 phone numbers.')
        }
        const values = template.variables.map(variable => sharedValues[variable]?.trim() ?? '')
        if (values.some(value => !value)) throw new Error('Fill in every template variable.')
        const rows = [csvLine(fields), ...recipients.map(phone => csvLine([phone, 'yes', ...values]))]
        recipientFile = new File([rows.join('\n')], 'recipients.csv', { type: 'text/csv' })
        recipientMapping = Object.fromEntries(fields.map((field, index) => [field, index]))
      }
      if (!recipientFile) return
      if (largeImportId) {
        if (headerFile) {
          throw new Error('Large spreadsheet imports use the approved template image. Remove the custom header file or use the immediate import flow.')
        }
        await api(`${campaignApi}/imports/${largeImportId}/prepare`, jsonRequest('POST', {
          mapping: recipientMapping, campaignName: name.trim(),
        }))
        const imported = await waitForImport(largeImportId, ['ready'])
        setPreview({
          draftId: imported.campaign_id ?? null,
          validCount: imported.valid_count ?? 0,
          issueCount: imported.issue_count ?? 0,
          issues: imported.issues ?? [],
          samples: imported.samples ?? [],
          headerImageUrl: templateImage,
        })
        setConfirmed(false)
        return
      }
      const query = new URLSearchParams({
        phoneNumberId: sender.phoneNumberId, templateId: template.id,
        campaignName: name.trim(),
        extension: recipientFile.name.split('.').at(-1)?.toLowerCase() || '',
        mapping: JSON.stringify(recipientMapping),
      })
      let upload: File | FormData = recipientFile
      if (headerKind && headerFile) {
        upload = new FormData()
        upload.append('spreadsheet', recipientFile)
        upload.append('header', headerFile)
      }
      setPreview(await api<Preview>(`${campaignApi}/preview?${query}`, { method: 'POST', body: upload }))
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
      const { id } = await api<{ id: string }>(`${campaignApi}/${preview.draftId}/send`, jsonRequest('POST', { confirmed }))
      onSent(id)
    } catch (cause) {
      setError(errorText(cause))
    } finally {
      setBusy(false)
    }
  }

  return <section aria-labelledby="broadcast-composer-title" className="space-y-4">
    <header className="space-y-2">
      <Button variant="ghost" size="sm" className="-ml-2" disabled={busy} onClick={onClose}><ArrowLeft /> Back to broadcasts</Button>
      <h1 ref={heading} tabIndex={-1} id="broadcast-composer-title" className="text-xl font-semibold tracking-tight text-navy outline-none sm:text-2xl">New broadcast</h1>
      <p className="text-sm text-slate-600">Sending from {sender.displayPhone}</p>
    </header>
    <ol aria-label="Broadcast steps" className="flex flex-wrap gap-x-5 gap-y-1 border-b border-slate-200 text-sm">
      <li aria-current={!preview ? 'step' : undefined} className={`border-b-2 pb-2 font-semibold ${!preview ? 'border-teal text-teal' : 'border-transparent text-slate-500'}`}>1. Set up</li>
      <li aria-current={preview ? 'step' : undefined} className={`border-b-2 pb-2 font-semibold ${preview ? 'border-teal text-teal' : 'border-transparent text-slate-500'}`}>2. Review &amp; send</li>
    </ol>
    {error && <p role="alert" className="break-words rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(16rem,22rem)]">
      {!preview ? <form onSubmit={review} className={`${panelClass} space-y-4 p-4 sm:p-5`}>
        <fieldset disabled={busy} className="min-w-0 space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block min-w-0 text-xs font-semibold text-navy">
              Broadcast name <span className="font-normal text-slate-500">(optional)</span>
              <Input className="mt-1" value={name} maxLength={120} onChange={event => setName(event.target.value)} placeholder="Uses the template name by default" />
            </label>
            <label className="block min-w-0 text-xs font-semibold text-navy">
              Approved template
              <select className={`${fieldClass} mt-1`} value={template ? templateId : ''} onChange={event => {
                setTemplateId(event.target.value)
                setHeaderFile(null)
                setSharedValues({})
                resetUpload()
              }}>
                <option value="">Select a template</option>
                {available.map(item => <option key={item.id} value={item.id}>{item.name} · {item.language}</option>)}
              </select>
            </label>
          </div>
          {available.length === 0 && <p className="text-sm text-slate-500">A compatible Meta-approved template is required to send.</p>}
          {template && <>
            {headerKind && (templateImage ? <details key={template.id} className="space-y-2 text-xs text-slate-600">
              <summary className="cursor-pointer font-medium text-navy">
                {headerFile ? 'Using your selected image' : 'Using the approved template image'} <span className="font-normal text-slate-500">· Change image</span>
              </summary>
              <CampaignHeader kind={headerKind} file={headerFile} setFile={setHeaderFile} required={false} />
              {headerFile && <Button type="button" size="sm" variant="ghost" onClick={() => setHeaderFile(null)}>
                Use template image
              </Button>}
            </details> : <CampaignHeader key={template.id} kind={headerKind} file={headerFile} setFile={setHeaderFile} />)}
            <div className="space-y-1.5">
              <p className="text-xs font-semibold text-navy">Add recipients</p>
              <div role="group" aria-label="Add recipients" className="flex flex-wrap gap-2">
                {([['manual', 'Enter numbers'], ['spreadsheet', 'Upload spreadsheet']] as const).map(([source, label]) =>
                  <Button key={source} type="button" size="sm" variant="outline" aria-pressed={recipientSource === source}
                    className="aria-pressed:border-teal aria-pressed:bg-teal/10 aria-pressed:text-teal"
                    onClick={() => { setRecipientSource(source); setError('') }}>{label}</Button>)}
              </div>
            </div>
          </>}
          {template && recipientSource === 'manual' && <div className="space-y-3">
            <label className="block text-xs font-semibold text-navy">
              Phone numbers
              <textarea className={`${fieldClass} mt-1 min-h-24 resize-y font-mono`} rows={4} required
                value={numbers} onChange={event => setNumbers(event.target.value)}
                aria-describedby="broadcast-phone-help" />
            </label>
            <p id="broadcast-phone-help" className="text-xs text-slate-500">Include the country code. Separate numbers with a comma or a new line. Up to 2,000 numbers.</p>
            {template.variables.length > 0 && <fieldset className="grid gap-3 rounded-md bg-slate-50 p-3 sm:grid-cols-2 lg:grid-cols-3">
              <legend className="text-xs font-semibold text-navy">Template values shared by all recipients</legend>
              {template.variables.map(variable => <label key={variable} className="min-w-0 text-xs font-semibold text-navy">
                {variable}
                <Input className="mt-1" required maxLength={1024} value={sharedValues[variable] ?? ''}
                  onChange={event => setSharedValues(current => ({ ...current, [variable]: event.target.value }))} />
              </label>)}
            </fieldset>}
            <Button type="submit" size="sm" disabled={!numbers.trim() || (headerRequired && !headerFile)}>
              Preview recipients
            </Button>
          </div>}
          {template && recipientSource === 'spreadsheet' && <>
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
            <p className="text-xs text-slate-500">Use country codes and mark recorded WhatsApp consent with Yes. Files up to 250 MB; large files import in the background.</p>
          </>}
          {recipientSource === 'spreadsheet' && file && columns && template && <div className="space-y-3 rounded-md bg-slate-50 p-3">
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
            <Button type="submit" size="sm" disabled={fields.some(field => !(mapping[field] >= 0)) || (headerRequired && !headerFile)}>
              Preview recipients
            </Button>
          </div>}
        </fieldset>
        {busy && <p role="status" className="text-xs text-slate-500">Checking recipients…</p>}
      </form> : <div className={`${panelClass} space-y-4 p-4 sm:p-5`}>
        <h2 className="text-base font-semibold text-navy">Recipients</h2>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="rounded-full bg-teal/10 px-2 py-1 font-semibold text-teal">{preview.validCount} ready</span>
          <span className="rounded-full bg-amber-50 px-2 py-1 font-semibold text-amber-800">{preview.issueCount ?? preview.issues.length} skipped</span>
          {template && <span className="break-all text-slate-500">{template.name} · {template.language}</span>}
        </div>
        {preview.issues.length > 0 && <details className="rounded-md border border-slate-200 p-3 text-sm">
          <summary className="cursor-pointer font-medium text-navy">Review skipped rows</summary>
          <ul className="mt-2 max-h-48 space-y-1 overflow-y-auto text-xs text-slate-600">
            {preview.issues.map((issue, index) => <li key={`${issue.row}-${index}`}>Row {issue.row} · {issue.reason}</li>)}
          </ul>
          {(preview.issueCount ?? preview.issues.length) > preview.issues.length && <p className="mt-2 text-xs text-slate-500">Showing the first {preview.issues.length} skipped rows.</p>}
        </details>}
      </div>}
      {template && <section aria-label="Message preview" className={`${panelClass} space-y-3 p-4`}>
        <h2 className="text-sm font-semibold text-navy">Message preview</h2>
        {preview?.samples.length ? <>
          {headerKind && (headerFile || preview.headerImageUrl) && <HeaderPreview kind={headerKind} file={headerFile} imageUrl={preview.headerImageUrl} />}
          {preview.samples.map(sample => <div key={sample.row} className="rounded-md bg-teal/5 p-3">
            <p className="break-all font-mono text-xs text-slate-600">+{sample.phone}</p>
            <p className="mt-1 whitespace-pre-wrap break-words text-sm text-navy">{sample.message}</p>
          </div>)}
        </> : <TemplatePreview body={template.body} headerFormat={template.headerFormat} headerText={template.headerText}
          footer={template.footer} buttons={template.buttons} file={headerFile} imageUrl={templateImage} />}
      </section>}
    </div>
    {preview && <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-3">
      {preview.draftId && <label className="flex items-start gap-2 text-sm text-slate-700">
        <input type="checkbox" className="mt-1 shrink-0 accent-teal" checked={confirmed} disabled={busy}
          onChange={event => setConfirmed(event.target.checked)} />
        I confirm these recipients agreed to receive these WhatsApp messages.
      </label>}
      <div className="ml-auto flex flex-wrap gap-2">
        <Button variant="outline" disabled={busy} onClick={() => { setPreview(null); setError('') }}><ArrowLeft /> Back to setup</Button>
        {preview.draftId && <Button disabled={!confirmed || !template || busy} onClick={() => void send()}>
          <Send /> {busy ? 'Queueing…' : `Send to ${preview.validCount} recipient${preview.validCount === 1 ? '' : 's'}`}
        </Button>}
      </div>
    </footer>}
  </section>
}

function OptOut({ sender, onClose }: { sender: Connection; onClose: () => void }) {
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

  return <Sheet open onOpenChange={open => { if (!open && !busy) onClose() }}>
    <SheetContent className="p-4 sm:p-6 data-[side=right]:w-full data-[side=right]:sm:max-w-md">
      <div className="pr-8">
        <SheetTitle>Record a recipient opt-out</SheetTitle>
        <SheetDescription>Exclude this number from broadcasts sent by this company.</SheetDescription>
      </div>
      <form className="flex flex-wrap items-end gap-2" onSubmit={submit}>
        <label className="text-xs font-semibold text-navy">Phone with country code
          <Input className="mt-1" type="tel" required value={value} maxLength={30} onChange={event => setValue(event.target.value)} disabled={busy} />
        </label>
        <Button type="submit" size="sm" variant="outline" disabled={busy}>Record opt-out</Button>
      </form>
      {message && <p role="status" className="text-xs text-slate-600">{message}</p>}
    </SheetContent>
  </Sheet>
}
