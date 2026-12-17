import { useEffect, useState } from 'react'
import { Plus, Tag, Trash2 } from 'lucide-react'
import PageHeader from '@/components/layout/PageHeader'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { api } from '@/services/api'

type CatalogItem = { id: string; name: string; createdAt: string }
type Catalog = { types: CatalogItem[]; tags: CatalogItem[] }

export default function CustomerLabelsPage() {
  const [catalog, setCatalog] = useState<Catalog | null>(null)
  const [error, setError] = useState('')
  const [typeName, setTypeName] = useState('')
  const [tagName, setTagName] = useState('')
  const [busy, setBusy] = useState('')

  async function load(signal?: AbortSignal) {
    const result = await api<Catalog>('/api/customer-catalog', { signal })
    setCatalog(result)
  }

  useEffect(() => {
    const controller = new AbortController()
    load(controller.signal)
      .catch(cause => { if (cause.name !== 'AbortError') setError(cause instanceof Error ? cause.message : 'Could not load labels.') })
    return () => controller.abort()
  }, [])

  async function add(kind: 'types' | 'tags', name: string, clear: () => void) {
    const trimmed = name.trim()
    if (!trimmed || busy) return
    setBusy(`add-${kind}`)
    setError('')
    try {
      await api(`/api/customer-catalog/${kind}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: trimmed }),
      })
      clear()
      await load()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : `Could not add ${kind === 'types' ? 'type' : 'tag'}.`)
    } finally {
      setBusy('')
    }
  }

  async function remove(kind: 'types' | 'tags', id: string) {
    if (busy) return
    setBusy(`del-${id}`)
    setError('')
    try {
      await api(`/api/customer-catalog/${kind}/${id}`, { method: 'DELETE' })
      setCatalog(current => current ? {
        ...current,
        [kind]: current[kind].filter(item => item.id !== id),
      } : current)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : `Could not delete ${kind === 'types' ? 'type' : 'tag'}.`)
    } finally {
      setBusy('')
    }
  }

  return <div className="mx-auto w-full max-w-[980px] px-4 py-5 sm:px-6 sm:py-7 lg:px-8">
    <PageHeader
      eyebrow="Customers"
      title="Types & tags"
      description="Create reusable customer types and tags for profiles. Deleting a label here does not change existing customer records."
    />
    {error && <Alert variant="destructive" className="mt-5"><AlertDescription>{error}</AlertDescription></Alert>}
    {!catalog ? <div className="mt-6 grid gap-5 md:grid-cols-2"><Skeleton className="h-72 w-full" /><Skeleton className="h-72 w-full" /></div> : <div className="mt-6 grid gap-5 md:grid-cols-2">
      <CatalogPanel
        title="Customer types"
        hint="One type per customer, e.g. Retail or Wholesale."
        items={catalog.types}
        value={typeName}
        onChange={setTypeName}
        placeholder="New type name"
        busy={busy}
        onAdd={() => void add('types', typeName, () => setTypeName(''))}
        onDelete={id => void remove('types', id)}
      />
      <CatalogPanel
        title="Tags"
        hint="Multiple tags per customer, e.g. VIP or Follow-up."
        items={catalog.tags}
        value={tagName}
        onChange={setTagName}
        placeholder="New tag name"
        busy={busy}
        onAdd={() => void add('tags', tagName, () => setTagName(''))}
        onDelete={id => void remove('tags', id)}
      />
    </div>}
  </div>
}

function CatalogPanel({ title, hint, items, value, onChange, placeholder, busy, onAdd, onDelete }: {
  title: string
  hint: string
  items: CatalogItem[]
  value: string
  onChange: (value: string) => void
  placeholder: string
  busy: string
  onAdd: () => void
  onDelete: (id: string) => void
}) {
  return <section className="rounded-lg border border-border bg-white p-5">
    <h2 className="text-sm font-semibold text-navy">{title}</h2>
    <p className="mt-0.5 text-xs text-slate-500">{hint}</p>
    <form
      className="mt-4 flex gap-2"
      onSubmit={event => { event.preventDefault(); onAdd() }}
    >
      <Input
        value={value}
        onChange={event => onChange(event.target.value)}
        placeholder={placeholder}
        maxLength={50}
        className="h-9 bg-white text-xs"
      />
      <Button type="submit" disabled={!value.trim() || !!busy} className="shrink-0">
        <Plus /> Add
      </Button>
    </form>
    <ul className="mt-4 divide-y divide-slate-100">
      {items.length === 0 ? <li className="py-8 text-center text-xs text-slate-400">Nothing added yet.</li> : items.map(item => (
        <li key={item.id} className="flex items-center gap-2 py-2.5">
          <span className="grid size-7 place-items-center rounded-md bg-slate-100 text-slate-500"><Tag className="size-3.5" /></span>
          <span className="min-w-0 flex-1 truncate text-xs font-medium text-navy">{item.name}</span>
          <button
            type="button"
            disabled={!!busy}
            onClick={() => onDelete(item.id)}
            className="grid size-8 place-items-center rounded-md text-slate-400 outline-none transition hover:bg-red-50 hover:text-red-600 disabled:opacity-50"
            aria-label={`Delete ${item.name}`}
          >
            <Trash2 className="size-3.5" />
          </button>
        </li>
      ))}
    </ul>
  </section>
}
