import { useEffect, useId, useRef } from 'react'
import { ExternalLink, FileImage, Film, MessageCircle, Phone, Plus, Upload, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { fieldClass, mediaFormat, type HeaderFormat, type MediaFormat, type TemplateButton, type TemplateDesign as Design } from './shared'

const buttonNames: Record<string, string> = { URL: 'Website', PHONE_NUMBER: 'Call', QUICK_REPLY: 'Quick reply' }
const buttonIcons = { URL: ExternalLink, PHONE_NUMBER: Phone }
const emptyButton = { type: 'URL', text: '', url: '', urlExample: '', phoneNumber: '' }

export function HeaderFileField({ kind, file, onChange, label, required = true }: {
  kind: MediaFormat; file: File | null; onChange: (file: File | null) => void; label: string; required?: boolean
}) {
  const image = kind === 'IMAGE'
  const [limit, description, accepts, extensions] = image
    ? [5, 'JPEG or PNG · Up to 5 MB', 'image/jpeg,image/png,.jpg,.jpeg,.png', /\.(jpe?g|png)$/i] as const
    : [16, 'MP4 · Up to 16 MB', 'video/mp4,.mp4', /\.mp4$/i] as const
  const input = useRef<HTMLInputElement>(null)
  const hintId = useId()
  useEffect(() => {
    if (!file && input.current?.files?.length) {
      input.current.value = ''
      input.current.setCustomValidity('')
    }
  }, [file])
  return <label className="block min-w-0 text-xs font-semibold text-navy">
    {label}
    <input ref={input} type="file" accept={accepts} required={required && !file} aria-describedby={hintId}
      className="mt-1 block w-full min-w-0 rounded-md border border-slate-200 bg-white text-xs font-normal text-slate-600 file:mr-2 file:border-0 file:bg-slate-100 file:px-3 file:py-2.5 file:font-medium file:text-navy"
      onChange={event => {
        const chosen = event.currentTarget.files?.[0]
        const valid = chosen && extensions.test(chosen.name) && chosen.size > 0 && chosen.size <= limit * 1024 * 1024
        input.current?.setCustomValidity(chosen && !valid ? `Choose ${description.toLowerCase().replace(' · ', ' ')}.` : '')
        onChange(valid ? chosen : null)
        if (chosen && !valid) input.current?.reportValidity()
      }} />
    <span id={hintId} className="mt-1 block font-normal text-slate-500">{description}</span>
  </label>
}

export function HeaderPreview({ kind, file, imageUrl }: {
  kind: MediaFormat; file?: File | null; imageUrl?: string | null
}) {
  const image = kind === 'IMAGE'
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = root.current?.querySelector<HTMLImageElement | HTMLVideoElement>('img, video')
    if (!file || !element) return
    const url = URL.createObjectURL(file)
    element.src = url
    return () => {
      if (element.getAttribute('src') === url) element.removeAttribute('src')
      URL.revokeObjectURL(url)
    }
  }, [file, kind])

  return <div ref={root} className="overflow-hidden rounded-md bg-slate-100">
    {file || (image && imageUrl) ? (image
      ? <img src={file ? undefined : imageUrl ?? undefined} alt="WhatsApp header" referrerPolicy="no-referrer" className="aspect-video w-full object-contain" />
      : <video aria-label="Selected WhatsApp header" controls preload="metadata" className="aspect-video w-full bg-slate-900 object-contain" />)
      : <div className="flex aspect-video items-center justify-center gap-2 border border-dashed border-slate-300 text-xs text-slate-500">
        {image ? <FileImage className="size-4" /> : <Film className="size-4" />}{image ? 'Image header' : 'Video header'}
      </div>}
  </div>
}

export function TemplatePreview({ headerFormat, headerText, body, footer, buttons, file, imageUrl }: {
  headerFormat?: string; headerText?: string; body: string; footer?: string; buttons?: TemplateButton[]; file?: File | null
  imageUrl?: string | null
}) {
  const kind = mediaFormat(headerFormat)
  const visibleButtons = buttons?.filter(button => button.text) ?? []
  return <div className="min-w-0 rounded-lg border border-teal/15 bg-teal/5 p-3 sm:p-4">
    <div className="rounded-lg border border-slate-200/80 bg-white shadow-xs">
      <div className="space-y-2 p-2.5 sm:p-3">
        {kind && <HeaderPreview kind={kind} file={file} imageUrl={imageUrl} />}
        {headerText && <p className="break-words text-sm font-semibold text-navy">{headerText}</p>}
        <p className="whitespace-pre-wrap break-words text-sm leading-6 text-navy">{body || 'Your message appears here.'}</p>
        {footer && <p className="break-words text-xs text-slate-500">{footer}</p>}
      </div>
      {visibleButtons.map((button, index) => {
        const Icon = buttonIcons[button.type as keyof typeof buttonIcons] ?? MessageCircle
        return <div key={index} className="flex items-center justify-center gap-2 break-words border-t border-slate-100 px-3 py-2 text-center text-xs font-semibold text-trust">
          <Icon className="size-3.5 shrink-0" /><span className="min-w-0">{button.text}</span>
        </div>
      })}
    </div>
  </div>
}

export function HeaderFields({ design, update, file, setFile }: {
  design: Design; update: (values: Partial<Design>) => void; file: File | null; setFile: (file: File | null) => void
}) {
  const kind = mediaFormat(design.headerFormat)
  return <div className="space-y-2">
    <label className="block text-xs font-semibold text-navy">Header
      <select className={`${fieldClass} mt-1`} value={design.headerFormat} onChange={event => {
        update({ headerFormat: event.target.value as HeaderFormat })
        setFile(null)
      }}>
        <option value="NONE">None</option>
        <option value="TEXT">Text</option>
        <option value="IMAGE">Image</option>
        <option value="VIDEO">Video</option>
      </select>
    </label>
    {design.headerFormat === 'TEXT' && <label className="block text-xs font-semibold text-navy">Header text
      <Input className="mt-1" value={design.headerText} maxLength={60} required
        onChange={event => update({ headerText: event.target.value })} />
    </label>}
    {kind && <HeaderFileField key={kind} kind={kind} file={file} onChange={setFile} label="Sample for Meta review" />}
  </div>
}

export function ButtonFields({ buttons, update }: { buttons: TemplateButton[]; update: (buttons: TemplateButton[]) => void }) {
  function change(index: number, values: Partial<TemplateButton>) {
    update(buttons.map((button, position) => position === index ? { ...button, ...values } : button))
  }
  return <div className="space-y-2">
    <div className="flex items-center justify-between">
      <p className="text-xs font-semibold text-navy">Buttons <span className="font-normal text-slate-500">· Optional</span></p>
      <Button type="button" variant="outline" size="sm" disabled={buttons.length >= 10} onClick={() => update([...buttons, { ...emptyButton }])}>
        <Plus /> Add button
      </Button>
    </div>
    {buttons.map((button, index) => <div key={index} className="space-y-2 rounded-md border border-slate-200 bg-slate-50/70 p-2.5">
      <div className="grid grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)_auto] items-end gap-2">
        <label className="min-w-0 text-xs text-navy">Type
          <select aria-label={`Button ${index + 1} type`} className={`${fieldClass} mt-1 h-9 px-2 text-xs`} value={button.type}
            onChange={event => change(index, { ...emptyButton, text: button.text, type: event.target.value })}>
            {Object.entries(buttonNames).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
          </select>
        </label>
        <label className="min-w-0 text-xs text-navy">Label
          <Input className="mt-1 h-9" value={button.text} required maxLength={25} placeholder="Shop now" onChange={event => change(index, { text: event.target.value })} />
        </label>
        <Button type="button" variant="ghost" size="icon-sm" className="mb-0.5" aria-label={`Remove button ${index + 1}`}
          onClick={() => update(buttons.filter((_, position) => position !== index))}><X /></Button>
      </div>
      {button.type === 'URL' && <>
        <label className="block text-xs text-navy">Website URL
          <Input className="mt-1" value={button.url} required maxLength={2000} placeholder="https://example.com/offers"
            onChange={event => change(index, { url: event.target.value })} />
          <span className="mt-1 block text-slate-500">Add {'{{1}}'} at the end for a per-recipient link suffix.</span>
        </label>
        {button.url.trimEnd().endsWith('{{1}}') && <label className="block text-xs text-navy">Sample link suffix
          <Input className="mt-1" value={button.urlExample} required maxLength={2000} placeholder="SUMMER15"
            onChange={event => change(index, { urlExample: event.target.value })} />
        </label>}
      </>}
      {button.type === 'PHONE_NUMBER' && <label className="block text-xs text-navy">Phone with country code
        <Input className="mt-1" type="tel" value={button.phoneNumber} required maxLength={20}
          onChange={event => change(index, { phoneNumber: event.target.value })} />
      </label>}
    </div>)}
  </div>
}

export function CampaignHeader({ kind, file, setFile, required = true }: {
  kind: MediaFormat; file: File | null; setFile: (file: File | null) => void; required?: boolean
}) {
  return <div className="flex max-w-md items-start gap-3 rounded-md border border-slate-200 bg-slate-50/70 p-3">
    <Upload className="mt-0.5 size-4 shrink-0 text-teal" />
    <div className="min-w-0 flex-1">
      <HeaderFileField kind={kind} file={file} onChange={setFile} label="Broadcast header" required={required} />
      <p className="mt-1 text-xs text-slate-500">The same file is used for every recipient.</p>
    </div>
  </div>
}
