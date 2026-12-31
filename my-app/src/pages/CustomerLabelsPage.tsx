import { CustomerTypeIcon, TypeIconOptions } from '@/components/CustomerTypeIcon'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useEffect, useState } from 'react'
import { Plus, Tag, Trash2 } from 'lucide-react'
import PageHeader from '@/components/layout/PageHeader'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { api } from '@/services/api'

type CatalogItem = { icon: string; id: string; name: string; createdAt: string }
type Catalog = { types: CatalogItem[]; tags: CatalogItem[] }

export default function CustomerLabelsPage() {
  const [catalog, setCatalog] = useState<Catalog | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    api<Catalog>('/api/customer-catalog', { signal: controller.signal }).then(setCatalog)
      .catch(cause => { if (cause.name !== 'AbortError') setError(cause instanceof Error ? cause.message : 'Could not load labels.') })
    return () => controller.abort()
  }, [])

  return <div className="mx-auto w-full max-w-[980px] px-4 py-5 sm:px-6 sm:py-7 lg:px-8">
    <PageHeader
      eyebrow="Customers"
      title="Types & tags"
      description="Create reusable customer types and tags for profiles. Deleting a label here does not change existing customer records."
    />
    {error && <Alert variant="destructive" className="mt-5"><AlertDescription>{error}</AlertDescription></Alert>}
    {!catalog ? <div className="mt-6 grid gap-5 md:grid-cols-2"><Skeleton className="h-72 w-full" /><Skeleton className="h-72 w-full" /></div> : <div className="mt-6 grid gap-5 md:grid-cols-2">
      <CatalogPanel kind="types" initial={catalog.types} />
      <CatalogPanel kind="tags" initial={catalog.tags} />
    </div>}
  </div>
}

function CatalogPanel({ kind, initial }: { kind: keyof Catalog; initial: CatalogItem[] }) {
  const types = kind === 'types'
  const [items, setItems] = useState(initial)
  const [name, setName] = useState('')
  const [icon, setIcon] = useState('')
  const [editing, setEditing] = useState<CatalogItem | 'new' | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const url = '/api/customer-catalog/' + kind

  async function save(action: () => Promise<void>) {
    setBusy(true)
    setError('')
    try { await action() }
    catch (err) { setError((err as Error).message) }
    finally { setBusy(false) }
  }

  async function add() {
    const result = await api<Record<string, CatalogItem>>(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: name.trim(), icon: types ? icon : undefined }),
    })
    const item = types ? result.type : result.tag
    setItems([...items, item].sort((a, b) => a.name.localeCompare(b.name)))
    setName('')
    setIcon('')
  }

  async function remove(id: string) {
    await api(url + '/' + id, { method: 'DELETE' })
    setItems(items.filter(item => item.id !== id))
  }

  function choose(value: string) {
    setEditing(null)
    if (!editing || editing === 'new') return setIcon(value)
    void save(async () => {
      await api(url + '/' + editing.id, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ icon: value }),
      })
      setItems(items.map(item => item.id === editing.id ? { ...item, icon: value } : item))
    })
  }

  function iconButton(item: CatalogItem | 'new') {
    const label = item === 'new' ? 'new customer type' : item.name
    const value = item === 'new' ? icon : item.icon
    return <Button type="button" variant="outline" size="icon" disabled={busy} aria-label={'Choose icon for ' + label}
      title={'Choose icon for ' + label} onClick={() => setEditing(item)}>
      {value ? <CustomerTypeIcon badge={{ name: label, icon: value }} /> : <Tag />}
    </Button>
  }

  return <section className="rounded-lg border border-border bg-white p-5">
    <h2 className="text-sm font-semibold text-navy">{types ? 'Customer types' : 'Tags'}</h2>
    <p className="mt-0.5 text-xs text-slate-500">{types ? 'One type per customer, e.g. Retail or Wholesale.' : 'Multiple tags per customer, e.g. VIP or Follow-up.'}</p>
    <form className="mt-4 flex gap-2" onSubmit={event => { event.preventDefault(); void save(add) }}>
      {types && iconButton('new')}
      <Input value={name} onChange={event => setName(event.target.value)} maxLength={types ? 50 : 40}
        placeholder={types ? 'New type name' : 'New tag name'} className="h-9 bg-white text-xs" />
      <Button type="submit" disabled={!name.trim() || busy}><Plus /> Add</Button>
    </form>
    {error && <p role="alert" className="mt-2 text-xs text-red-600">{error}</p>}
    <ul className="mt-4 divide-y divide-slate-100">
      {!items.length && <li className="py-8 text-center text-xs text-slate-400">Nothing added yet.</li>}
      {items.map(item => <li key={item.id} className="flex items-center gap-2 py-2.5">
        {types ? iconButton(item) : <Tag className="size-4 text-slate-500" />}
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-navy">{item.name}</span>
        <Button variant="ghost" size="icon" disabled={busy} aria-label={'Delete ' + item.name}
          className="text-slate-400 hover:text-red-600" onClick={() => void save(() => remove(item.id))}><Trash2 /></Button>
      </li>)}
    </ul>
    {editing && <IconPicker icon={editing === 'new' ? icon : editing.icon} choose={choose} close={() => setEditing(null)} />}
  </section>
}

function IconPicker({ icon, choose, close }: { icon: string; choose: (icon: string) => void; close: () => void }) {
  const [error, setError] = useState('')
  async function upload(file?: File) {
    if (!file) return
    if (file.size > 5242880 || !['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      setError('Choose a PNG, JPEG or WebP image up to 5 MB.')
      return
    }
    try {
      const image = await createImageBitmap(file)
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 48
      const scale = 48 / Math.max(image.width, image.height)
      const w = image.width * scale, h = image.height * scale
      canvas.getContext('2d')!.drawImage(image, (48 - w) / 2, (48 - h) / 2, w, h)
      image.close()
      choose(canvas.toDataURL())
    } catch { setError('Could not open this image.') }
  }

  return <Dialog open onOpenChange={close}>
    <DialogContent aria-describedby={undefined}>
      <DialogHeader><DialogTitle>Customer type icon</DialogTitle></DialogHeader>
      <TypeIconOptions selected={icon} choose={choose} />
      <label className="grid gap-2 text-xs text-slate-600">Upload image (PNG, JPEG or WebP)
        <Input type="file" accept="image/png,image/jpeg,image/webp" onChange={e => void upload(e.target.files?.[0])} />
      </label>
      {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
      {icon && <Button type="button" variant="ghost" onClick={() => choose('')}>Remove icon</Button>}
    </DialogContent>
  </Dialog>
}
