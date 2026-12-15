import { useState, type FormEvent } from 'react'
import { ArrowRight, BookOpen, FilePlus2, Plus, Search } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { api } from '@/services/api'
import type { Connection } from '@/types'
import { ButtonFields, HeaderFields, TemplatePreview } from './TemplateDesign'
import { campaignApi, errorText, fieldClass, jsonRequest, mediaFormat, panelClass, statusLabel, type LibraryTemplate,
  type MetaTemplate, type TemplateDesign } from './shared'

const starters = [
  {
    name: 'order_dispatched', label: 'Order dispatched',
    body: 'Hi {{1}}, your order {{2}} has shipped. Thanks for shopping with us.',
    examples: ['Ali', 'ORD-1024'],
  },
  {
    name: 'appointment_reminder', label: 'Appointment reminder',
    body: 'Hi {{1}}, this is a reminder about your appointment on {{2}}. Reply if you need to reschedule.',
    examples: ['Sara', '12 December at 3 pm'],
  },
]

type Editor = { mode: 'new' | 'edit' | 'copy'; template?: MetaTemplate; library?: LibraryTemplate }

export default function Templates({ sender, templates, loading, onChange, onUse }: {
  sender: Connection; templates: MetaTemplate[]; loading: boolean; onChange: () => void; onUse: (id: string) => void
}) {
  const [selectedId, setSelectedId] = useState('')
  const [query, setQuery] = useState('')
  const [editor, setEditor] = useState<Editor | null>(null)
  const [libraryOpen, setLibraryOpen] = useState(false)
  const [notice, setNotice] = useState('')
  const filtered = templates.filter(template => template.name.toLowerCase().includes(query.trim().toLowerCase()))
  const selected = filtered.find(template => template.id === selectedId) ?? filtered[0]

  return <>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="relative w-full max-w-xs">
        <Search className="pointer-events-none absolute left-3 top-3 size-4 text-slate-400" />
        <Input value={query} onChange={event => setQuery(event.target.value)} placeholder="Search templates" aria-label="Search templates" className="h-10 bg-white pl-9" />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" onClick={() => setLibraryOpen(true)}><BookOpen /> Meta library</Button>
        <Button onClick={() => setEditor({ mode: 'new' })}><Plus /> New template</Button>
      </div>
    </div>
    {notice && <p role="status" className="rounded-md bg-teal/10 px-4 py-3 text-sm text-navy">{notice}</p>}
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(290px,0.48fr)]">
      <section className={panelClass} aria-label="WhatsApp templates">
        <div className="flex justify-between border-b border-slate-100 px-4 py-3 text-xs font-semibold text-slate-500">
          <span>Template</span><span>Status</span>
        </div>
        {filtered.map(template => <button key={template.id} type="button" aria-pressed={selected?.id === template.id}
          className={`flex w-full items-center justify-between gap-3 border-b border-slate-100 px-4 py-3 text-left last:border-0 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-trust ${selected?.id === template.id ? 'bg-accent' : 'hover:bg-slate-50'}`}
          onClick={() => setSelectedId(template.id)}>
          <span className="min-w-0">
            <span className="block break-all text-sm font-semibold text-navy">{template.name}</span>
            <span className="block text-xs text-slate-500">{template.language} · {statusLabel(template.category)}
              {template.name === 'hello_world' ? ' · Meta sample' : template.library ? ' · Meta library' : ''}
            </span>
          </span>
          <TemplateStatus status={template.status} />
        </button>)}
        {!filtered.length && <p className="px-4 py-10 text-center text-sm text-slate-500">
          {loading ? 'Loading templates…' : query ? 'No matching templates.' : 'Create a template or choose a starter from the Meta library.'}
        </p>}
      </section>
      {selected && <aside className={`${panelClass} space-y-4 p-4`} aria-label="Template preview">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <h2 className="min-w-0 break-all text-sm font-semibold text-navy">{selected.name}</h2>
          <TemplateStatus status={selected.status} />
        </div>
        <TemplatePreview body={selected.body} headerFormat={selected.headerFormat} headerText={selected.headerText}
          footer={selected.footer} buttons={selected.buttons} />
        {selected.rejectedReason && <p className="break-words text-xs text-red-700">{statusLabel(selected.rejectedReason)}</p>}
        {selected.issue && <p className="text-xs text-slate-500">{selected.issue}</p>}
        {selected.name === 'hello_world' && <p className="text-xs text-slate-500">Use Meta’s sample with an eligible test recipient.</p>}
        <div className="flex flex-wrap gap-2">
          {selected.status === 'APPROVED' && !selected.issue && <Button size="sm" onClick={() => onUse(selected.id)}>Use in broadcast <ArrowRight /></Button>}
          {selected.editable && <Button size="sm" variant="outline" onClick={() => setEditor({ mode: 'edit', template: selected })}>Edit</Button>}
          {selected.duplicable && <Button size="sm" variant="outline" onClick={() => setEditor({ mode: 'copy', template: selected })}>Duplicate</Button>}
        </div>
      </aside>}
    </div>
    {editor && <TemplateEditor editor={editor} sender={sender} onClose={() => setEditor(null)} onSaved={(id, status) => {
      setNotice(status ? `Meta status: ${statusLabel(status)}.` : 'Template submitted. Refresh to check its Meta status.')
      if (id) setSelectedId(id)
      setQuery('')
      setEditor(null)
      onChange()
    }} />}
    {libraryOpen && <TemplateLibrary sender={sender} onClose={() => setLibraryOpen(false)} onChoose={library => {
      setLibraryOpen(false)
      setEditor({ mode: 'new', library })
    }} />}
  </>
}

function TemplateStatus({ status }: { status: string }) {
  const color = status === 'APPROVED' ? 'bg-teal/10 text-teal' :
    status === 'REJECTED' || status === 'DISABLED' ? 'bg-red-50 text-red-700' :
      status === 'PENDING' || status === 'PAUSED' ? 'bg-amber-50 text-amber-800' : 'bg-slate-100 text-slate-600'
  return <span className={`shrink-0 rounded-full px-2 py-1 text-[11px] font-semibold ${color}`}>{statusLabel(status)}</span>
}

function TemplateEditor({ editor, sender, onClose, onSaved }: {
  editor: Editor; sender: Connection; onClose: () => void; onSaved: (id: string, status?: string) => void
}) {
  const template = editor.template
  const library = editor.library
  const editing = editor.mode === 'edit'
  const fixed = Boolean(library)
  const [name, setName] = useState(editor.mode === 'copy' ? `${template?.name}_copy` : template?.name || library?.name || '')
  const [language, setLanguage] = useState(template?.language || library?.language || 'en_US')
  const [category, setCategory] = useState(template?.category || 'UTILITY')
  const [body, setBody] = useState(template?.body || library?.body || '')
  const [design, setDesign] = useState<TemplateDesign>(() => ({
    headerFormat: template?.headerFormat === 'TEXT' ? 'TEXT' : mediaFormat(template?.headerFormat) ?? 'NONE',
    headerText: template?.headerText || '', footer: template?.footer || '', buttons: template?.buttons ?? [],
  }))
  const [file, setFile] = useState<File | null>(null)
  const [examples, setExamples] = useState<Record<string, string>>(
    () => Object.fromEntries((template?.examples || []).map((value, index) => [String(index + 1), value])),
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const variables = [...new Set(Array.from(body.matchAll(/\{\{(\d+)\}\}/g), match => match[1]))]
  const bodyParts = body.split(/\{\{\d+\}\}/g)
  const hasText = /[\p{L}\p{N}]/u
  const bodyError = !fixed && variables.length > 0
    && (!hasText.test(bodyParts[0]) || !hasText.test(bodyParts.at(-1) ?? ''))
    ? 'Add text before the first variable and after the last variable.'
    : ''
  const sample = body.replace(/\{\{(\d+)\}\}/g, (value, key: string) => examples[key] || value)
  const needsMedia = Boolean(mediaFormat(design.headerFormat))

  function updateDesign(values: Partial<TemplateDesign>) {
    setDesign(current => ({ ...current, ...values }))
    setError('')
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (bodyError || (needsMedia && !file)) return
    setBusy(true)
    setError('')
    try {
      const method = editing ? 'PATCH' : 'POST'
      const payload = {
        phoneNumberId: sender.phoneNumberId, name, language, category, body: fixed ? '' : body,
        examples: fixed ? [] : variables.map(key => examples[key] ?? ''), libraryName: library?.name,
        ...design,
      }
      let request = jsonRequest(method, payload)
      if (needsMedia && file) {
        const uploads = new FormData()
        uploads.append('template', JSON.stringify(payload))
        uploads.append('header', file)
        request = { method, body: uploads }
      }
      const path = `${campaignApi}/templates${editing ? `/${template?.id}` : ''}`
      const result = await api<{ id?: string; status?: string; template?: MetaTemplate }>(path, request)
      onSaved(result.template?.id || result.id || '', result.template?.status || result.status)
    } catch (cause) {
      setError(errorText(cause))
    } finally {
      setBusy(false)
    }
  }

  return <Sheet open onOpenChange={open => { if (!open && !busy) onClose() }}>
    <SheetContent className="overflow-y-auto p-4 sm:p-6 data-[side=right]:w-full data-[side=right]:sm:max-w-xl data-[side=right]:lg:max-w-[880px]">
      <SheetTitle>{editing ? 'Edit template' : fixed ? 'Add Meta library template' : 'New template'}</SheetTitle>
      <SheetDescription>{sender.displayPhone} · {fixed ? 'Meta supplies the wording for this template.' : 'Meta reviews templates before they can be used.'}</SheetDescription>
      <form onSubmit={submit} className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(240px,0.68fr)] lg:gap-x-7">
        <fieldset disabled={busy} className="min-w-0 space-y-4">
          {editor.mode === 'new' && !fixed && <label className="block text-xs font-semibold text-navy">
            Start from a demo
            <select className={`${fieldClass} mt-1`} defaultValue="" onChange={event => {
              const starter = starters.find(item => item.name === event.target.value)
              if (starter) {
                setName(starter.name)
                setBody(starter.body)
                setError('')
                setExamples(Object.fromEntries(starter.examples.map((value, index) => [String(index + 1), value])))
                setCategory('UTILITY')
              }
            }}>
              <option value="">Blank template</option>
              {starters.map(item => <option key={item.name} value={item.name}>{item.label}</option>)}
            </select>
          </label>}
          <label className="block text-xs font-semibold text-navy">Template name
            <Input className="mt-1 h-10" value={name} required maxLength={512} pattern="[a-z0-9_]+" readOnly={editing}
              onChange={event => setName(event.target.value)} placeholder="order_update" />
            {!editing && <span className="mt-1 block font-normal text-slate-500">Use lowercase letters, numbers and underscores.</span>}
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="text-xs font-semibold text-navy">Language code
              <Input className="mt-1 h-10" value={language} required readOnly={editing || fixed} onChange={event => setLanguage(event.target.value)} />
            </label>
            <label className="text-xs font-semibold text-navy">Category
              <select className={`${fieldClass} mt-1`} value={category} disabled={editing || fixed} onChange={event => setCategory(event.target.value)}>
                <option value="UTILITY">Utility</option><option value="MARKETING">Marketing</option>
              </select>
            </label>
          </div>
          {!fixed && <>
            <HeaderFields design={design} update={updateDesign} file={file} setFile={setFile} />
            <label className="block text-xs font-semibold text-navy">Message
              <textarea className={`${fieldClass} mt-1 h-auto min-h-28 py-2`} value={body} required maxLength={1024}
                aria-invalid={Boolean(bodyError)} aria-describedby={bodyError ? 'template-body-error' : undefined}
                onChange={event => { setBody(event.target.value); setError('') }}
                placeholder="Hi {{1}}, your order is ready for pickup." />
              {bodyError && <span id="template-body-error" className="mt-1 block font-normal text-red-700">{bodyError}</span>}
            </label>
            {variables.map(key => <label key={key} className="block text-xs font-semibold text-navy">
              Example for {'{{' + key + '}}'}
              <Input className="mt-1 h-10" required maxLength={1024} value={examples[key] || ''} onChange={event => {
                const value = event.target.value
                setExamples(current => ({ ...current, [key]: value }))
              }} />
            </label>)}
            <label className="block text-xs font-semibold text-navy">Footer <span className="font-normal text-slate-500">· Optional</span>
              <Input className="mt-1" maxLength={60} value={design.footer} placeholder="Reply STOP to opt out"
                onChange={event => updateDesign({ footer: event.target.value })} />
            </label>
            <ButtonFields buttons={design.buttons} update={buttons => updateDesign({ buttons })} />
          </>}
        </fieldset>
        <aside className="min-w-0 space-y-2 lg:sticky lg:top-0">
          <h3 className="text-xs font-semibold text-navy">WhatsApp preview</h3>
          <TemplatePreview body={sample} headerFormat={design.headerFormat} file={file}
            headerText={design.headerFormat === 'TEXT' ? design.headerText : ''} footer={design.footer} buttons={design.buttons} />
        </aside>
        <div className="space-y-2 border-t border-slate-100 pt-4 lg:col-span-2">
          {error && <p role="alert" className="break-words text-sm text-red-700">{error}</p>}
          <Button type="submit" disabled={busy || Boolean(bodyError) || (needsMedia && !file)}>
            <FilePlus2 />{busy ? 'Submitting…' : fixed ? 'Add to account' : 'Submit to Meta'}
          </Button>
        </div>
      </form>
    </SheetContent>
  </Sheet>
}

function TemplateLibrary({ sender, onClose, onChoose }: {
  sender: Connection; onClose: () => void; onChoose: (item: LibraryTemplate) => void
}) {
  const [search, setSearch] = useState('')
  const [items, setItems] = useState<LibraryTemplate[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  async function find(event: FormEvent) {
    event.preventDefault()
    setLoading(true)
    setError('')
    setItems(null)
    try {
      const params = new URLSearchParams({ phoneNumberId: sender.phoneNumberId, search })
      const result = await api<{ templates: LibraryTemplate[] }>(`${campaignApi}/library?${params}`)
      setItems(result.templates)
    } catch (cause) {
      setError(errorText(cause))
    } finally {
      setLoading(false)
    }
  }

  return <Sheet open onOpenChange={open => { if (!open) onClose() }}>
    <SheetContent className="w-full overflow-y-auto p-5 sm:max-w-lg sm:p-6">
      <SheetTitle>Meta template library</SheetTitle>
      <SheetDescription>Browse English utility starters with no buttons.</SheetDescription>
      <form className="flex gap-2" onSubmit={find}>
        <Input aria-label="Search Meta library" value={search} onChange={event => setSearch(event.target.value)} maxLength={80} placeholder="Try order or payment" />
        <Button type="submit" disabled={loading}>{loading ? 'Searching…' : search ? 'Search' : 'Browse'}</Button>
      </form>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {items?.length === 0 && <p className="text-sm text-slate-500">No compatible starters found. Try another search.</p>}
      {items?.map(item => <div key={item.name} className={`${panelClass} p-3`}>
        <h3 className="break-all text-sm font-semibold text-navy">{item.name}</h3>
        <p className="my-2 line-clamp-3 whitespace-pre-wrap break-words text-xs leading-5 text-slate-600">{item.body}</p>
        <Button size="sm" variant="outline" onClick={() => onChoose(item)}>Use starter <ArrowRight /></Button>
      </div>)}
      <a className="text-sm text-trust underline" href="https://business.facebook.com/wa/manage/template-library" target="_blank" rel="noreferrer">Open full library in WhatsApp Manager</a>
    </SheetContent>
  </Sheet>
}
