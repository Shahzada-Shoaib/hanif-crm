import { ReminderBell } from '@/components/Reminders'
import { useEffect, useState } from 'react'
import {
  BarChart3, BriefcaseBusiness, CalendarDays, Check, ChevronDown, LoaderCircle, Mail, MapPin,
  Package, Pencil, Phone, Plus, Tag, User, UserRound, X,
} from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Sheet, SheetClose, SheetContent, SheetTitle } from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { api } from '@/services/api'
import { displayContactNumber } from '@/lib/contactPrivacy'

type CustomerProfile = {
  customer: {
    id: string; name: string; profilePictureUrl: string | null; email: string | null
    companyName: string | null; customerType: string; tags: string[]; dateOfBirth: string | null
    city: string | null; country: string | null; notes: string | null; erpId: string | null
    source: string; phones: { id: string; phone: string; label: string; isPrimary: boolean }[]
  }
  stats: { orderCount: number; totalSales: number; averageOrder: number; highestOrder: number; lowestOrder: number; lastOrderDate: string | null }
  sales: { id: string; erpId: string | null; productName: string; amount: number; currency: string; salesmanName: string | null; soldAt: string; notes: string | null }[]
  campaigns: { total: number; read: number; delivered: number; failed: number }
}

const pkr = new Intl.NumberFormat('en-PK', { style: 'currency', currency: 'PKR', maximumFractionDigits: 0 })
const dateFormat = new Intl.DateTimeFormat('en-PK', { day: 'numeric', month: 'short', year: 'numeric' })
const NO_CUSTOMER_TYPE = '__none__'
type EditableDetails = { email: string; city: string; country: string; dateOfBirth: string }
type CatalogItem = { id: string; name: string }
type Catalog = { types: CatalogItem[]; tags: CatalogItem[] }

export default function CustomerProfilePanel({ open, onOpenChange, contact, fallbackName, hideContactNumbers }: {
  open: boolean; onOpenChange: (open: boolean) => void; contact: string; fallbackName: string; hideContactNumbers: boolean
}) {
  const [result, setResult] = useState<{ contact: string; profile: CustomerProfile | null; error: string }>({ contact: '', profile: null, error: '' })
  const [catalog, setCatalog] = useState<Catalog>({ types: [], tags: [] })
  const [statsOpen, setStatsOpen] = useState(false)
  const [editingDetails, setEditingDetails] = useState(false)
  const [details, setDetails] = useState<EditableDetails>({ email: '', city: '', country: '', dateOfBirth: '' })
  const [savingDetails, setSavingDetails] = useState(false)
  const [detailsStatus, setDetailsStatus] = useState('')
  const [savingType, setSavingType] = useState(false)
  const [tagsOpen, setTagsOpen] = useState(false)
  const [draftTags, setDraftTags] = useState<string[]>([])
  const [newTag, setNewTag] = useState('')
  const [addingTag, setAddingTag] = useState(false)
  const [savingTags, setSavingTags] = useState(false)
  const [tagsStatus, setTagsStatus] = useState('')
  const [editingNotes, setEditingNotes] = useState(false)
  const [notesDraft, setNotesDraft] = useState('')
  const [savingNotes, setSavingNotes] = useState(false)
  const [notesStatus, setNotesStatus] = useState('')

  useEffect(() => {
    if (!open || !contact) return
    const controller = new AbortController()
    api<CustomerProfile>(`/api/customers/by-phone/${encodeURIComponent(contact)}`, { signal: controller.signal })
      .then(profile => setResult({ contact, profile, error: '' }))
      .catch(cause => { if (cause.name !== 'AbortError') setResult({ contact, profile: null, error: cause instanceof Error ? cause.message : 'Could not load customer profile.' }) })
    api<Catalog>('/api/customer-catalog', { signal: controller.signal })
      .then(setCatalog)
      .catch(() => { /* catalog optional for read-only view */ })
    return () => controller.abort()
  }, [contact, open])

  const loading = open && result.contact !== contact
  const profile = result.contact === contact ? result.profile : null
  const error = result.contact === contact ? result.error : ''
  const customer = profile?.customer
  const name = customer?.name || fallbackName || contact
  const location = [customer?.city, customer?.country].filter(Boolean).join(', ')
  const primaryPhone = customer?.phones.find(phone => phone.isPrimary)?.phone || customer?.phones[0]?.phone || contact

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      setStatsOpen(false)
      setEditingDetails(false)
      setDetailsStatus('')
      setTagsOpen(false)
      setTagsStatus('')
      setNewTag('')
      setEditingNotes(false)
      setNotesStatus('')
    }
    onOpenChange(nextOpen)
  }

  const persistCustomer = async (patch: {
    customerType: string
    tags: string[]
    email?: string | null
    city?: string | null
    country?: string | null
    dateOfBirth?: string | null
    notes?: string | null
  }) => {
    if (!customer) return
    await api(`/api/customers/${customer.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: customer.name,
        profilePictureUrl: customer.profilePictureUrl,
        phones: customer.phones.map(phone => ({ phone: phone.phone, label: phone.label })),
        email: patch.email !== undefined ? patch.email : customer.email,
        city: patch.city !== undefined ? patch.city : customer.city,
        country: patch.country !== undefined ? patch.country : customer.country,
        dateOfBirth: patch.dateOfBirth !== undefined ? patch.dateOfBirth : customer.dateOfBirth,
        companyName: customer.companyName,
        customerType: patch.customerType,
        tags: patch.tags,
        notes: patch.notes !== undefined ? patch.notes : customer.notes,
        erpId: customer.erpId,
        source: customer.source,
      }),
    })
    setResult(current => current.profile ? {
      ...current,
      profile: {
        ...current.profile,
        customer: {
          ...current.profile.customer,
          customerType: patch.customerType,
          tags: patch.tags,
          ...(patch.email !== undefined ? { email: patch.email } : {}),
          ...(patch.city !== undefined ? { city: patch.city } : {}),
          ...(patch.country !== undefined ? { country: patch.country } : {}),
          ...(patch.dateOfBirth !== undefined ? { dateOfBirth: patch.dateOfBirth } : {}),
          ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
        },
      },
    } : current)
  }

  const typeOptions = (() => {
    const current = (customer?.customerType || '').trim()
    const names = catalog.types.map(item => item.name)
    if (current && !names.some(name => name.toLowerCase() === current.toLowerCase())) return [current, ...names]
    return names
  })()

  const tagOptions = (() => {
    const selected = tagsOpen ? draftTags : (customer?.tags || [])
    const names = catalog.tags.map(item => item.name)
    const extras = selected.filter(tag => !names.some(name => name.toLowerCase() === tag.toLowerCase()))
    return [...names, ...extras]
  })()

  const changeType = async (nextType: string) => {
    const value = nextType === NO_CUSTOMER_TYPE ? '' : nextType
    if (!customer || savingType || value === (customer.customerType || '')) return
    setSavingType(true)
    try {
      await persistCustomer({ customerType: value, tags: customer.tags })
    } catch {
      /* keep previous type in UI via customer state */
    } finally {
      setSavingType(false)
    }
  }

  const openTags = () => {
    if (!customer) return
    setDraftTags([...customer.tags])
    setNewTag('')
    setTagsStatus('')
    setTagsOpen(true)
  }

  const toggleDraftTag = (tag: string) => {
    setDraftTags(current => current.includes(tag) ? current.filter(item => item !== tag) : [...current, tag])
  }

  const addTagOption = async () => {
    const name = newTag.trim()
    if (!name || addingTag) return
    setAddingTag(true)
    setTagsStatus('')
    try {
      const created = await api<{ tag: CatalogItem }>('/api/customer-catalog/tags', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      })
      setCatalog(current => ({
        ...current,
        tags: [...current.tags, created.tag].sort((a, b) => a.name.localeCompare(b.name)),
      }))
      setDraftTags(current => current.includes(created.tag.name) ? current : [...current, created.tag.name])
      setNewTag('')
    } catch (cause) {
      setDraftTags(current => current.includes(name) ? current : [...current, name])
      setCatalog(current => current.tags.some(item => item.name.toLowerCase() === name.toLowerCase())
        ? current
        : { ...current, tags: [...current.tags, { id: `local-${name}`, name }] })
      setNewTag('')
      if (!(cause instanceof Error && /already exists/i.test(cause.message))) {
        setTagsStatus(cause instanceof Error ? cause.message : 'Tag applied for this customer.')
      }
    } finally {
      setAddingTag(false)
    }
  }

  const saveTags = async () => {
    if (!customer || savingTags) return
    setSavingTags(true)
    setTagsStatus('')
    try {
      await persistCustomer({ customerType: customer.customerType, tags: draftTags })
      setTagsOpen(false)
    } catch (cause) {
      setTagsStatus(cause instanceof Error ? cause.message : 'Could not save tags.')
    } finally {
      setSavingTags(false)
    }
  }

  const beginDetailsEdit = () => {
    if (!customer) return
    setEditingNotes(false)
    setDetails({
      email: customer.email || '', city: customer.city || '', country: customer.country || '',
      dateOfBirth: customer.dateOfBirth || '',
    })
    setDetailsStatus('')
    setEditingDetails(true)
  }

  const beginNotesEdit = () => {
    if (!customer) return
    setEditingDetails(false)
    setNotesDraft(customer.notes || '')
    setNotesStatus('')
    setEditingNotes(true)
  }

  const saveNotes = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!customer || savingNotes) return
    setSavingNotes(true)
    setNotesStatus('')
    const notes = notesDraft.trim() || null
    try {
      await persistCustomer({ customerType: customer.customerType, tags: customer.tags, notes })
      setEditingNotes(false)
    } catch (cause) {
      setNotesStatus(cause instanceof Error ? cause.message : 'Could not save notes.')
    } finally {
      setSavingNotes(false)
    }
  }

  const saveDetails = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!customer || savingDetails) return
    setSavingDetails(true)
    setDetailsStatus('')
    const updatedDetails = {
      email: details.email.trim() || null,
      city: details.city.trim() || null,
      country: details.country.trim() || null,
      dateOfBirth: details.dateOfBirth || null,
    }
    try {
      await persistCustomer({
        customerType: customer.customerType,
        tags: customer.tags,
        ...updatedDetails,
      })
      setEditingDetails(false)
      setDetailsStatus('Customer details saved')
    } catch (cause) {
      setDetailsStatus(cause instanceof Error ? cause.message : 'Could not save customer details.')
    } finally {
      setSavingDetails(false)
    }
  }

  return <Sheet open={open} onOpenChange={handleOpenChange}>
    <SheetContent
      side="right"
      showCloseButton={false}
      style={{ width: "min(96vw, 840px)", maxWidth: "min(96vw, 840px)" }}
      className="gap-0 overflow-hidden border-l border-border bg-white p-0 shadow-[-16px_0_40px_rgb(15_23_42/0.12)]"
    >
      <header className="flex h-16 shrink-0 items-center gap-3 border-b border-border bg-white px-4">
        <SheetClose asChild><button type="button" className="grid size-9 place-items-center rounded-full text-slate-600 outline-none transition hover:bg-slate-100 focus-visible:ring-2 focus-visible:ring-teal/30" aria-label="Close customer profile"><X className="size-5" /></button></SheetClose>
        <SheetTitle className="text-sm font-semibold text-navy">Customer profile</SheetTitle>
        <div className="ml-auto"><ReminderBell contact={contact} /></div>
      </header>
      {loading ? <div className="min-h-0 flex-1 overflow-y-auto"><PanelSkeleton /></div> : error ? <div className="grid min-h-0 flex-1 place-items-center p-8 text-center"><div><UserRound className="mx-auto size-9 text-slate-300" /><p className="mt-3 text-sm font-semibold text-navy">Profile unavailable</p><p className="mt-1 max-w-xs text-xs leading-5 text-slate-500">{error}</p></div></div> : customer && profile ? <div className="crm-scrollbar min-h-0 flex-1 overflow-y-auto bg-white">
        <div className="relative border-b border-border bg-white">
          <div className="flex justify-end px-4 pt-3">
            <button
              type="button"
              onClick={() => setStatsOpen(value => !value)}
              aria-expanded={statsOpen}
              aria-controls="customer-sales-stats"
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1.5 text-[10px] font-semibold outline-none transition focus-visible:ring-2 focus-visible:ring-teal/30 ${statsOpen ? 'border-teal bg-teal text-white' : 'border-teal/30 bg-white text-teal hover:bg-teal/5'}`}
            >
              <BarChart3 className="size-3.5" />
              Sales stats
              <ChevronDown className={`size-3 transition-transform ${statsOpen ? 'rotate-180' : ''}`} />
            </button>
          </div>

          {statsOpen && <section id="customer-sales-stats" className="grid animate-in grid-cols-2 bg-white px-3 py-2 fade-in slide-in-from-top-1 duration-200 lg:grid-cols-4">
            <Metric label="Orders" value={profile.stats.orderCount.toLocaleString()} />
            <Metric label="Average order" value={pkr.format(profile.stats.averageOrder)} />
            <Metric label="Highest order" value={pkr.format(profile.stats.highestOrder)} />
            <Metric label="Total sales" value={pkr.format(profile.stats.totalSales)} accent />
          </section>}

          <header className="bg-white px-5 pt-6 pb-6 text-center">
            <Avatar name={name} src={customer.profilePictureUrl} />
            <div className="mx-auto mt-3 max-w-md"><h2 className="truncate text-xl font-semibold text-navy">{name}</h2><p className="mt-1 truncate text-sm text-slate-500">{displayContactNumber(primaryPhone, hideContactNumbers)}</p>{customer.companyName && <p className="mt-0.5 truncate text-xs text-slate-400">{customer.companyName}</p>}</div>

            <div className="mx-auto mt-3 flex w-full max-w-md flex-col items-center gap-2.5">
              <div className="flex flex-col items-center gap-1">
                <span className="text-[9px] font-semibold uppercase tracking-[0.12em] text-slate-400">Customer type</span>
                <Select value={customer.customerType?.trim() ? customer.customerType : NO_CUSTOMER_TYPE} onValueChange={value => { if (value) void changeType(value) }} disabled={savingType}>
                  <SelectTrigger
                    size="sm"
                    className="h-auto min-h-0 w-auto justify-center gap-1 border-0 bg-teal/10 px-2.5 py-1 text-[10px] font-semibold text-teal shadow-none hover:bg-teal/15 focus-visible:ring-2 focus-visible:ring-teal/30 data-placeholder:text-slate-400 [&_svg]:size-3 [&_svg]:text-teal/70"
                  >
                    {savingType ? <LoaderCircle className="size-3 animate-spin text-teal" /> : null}
                    <SelectValue placeholder="None" />
                  </SelectTrigger>
                  <SelectContent align="center" className="min-w-[12rem]">
                    <SelectItem value={NO_CUSTOMER_TYPE} className="text-xs text-slate-500">None</SelectItem>
                    {typeOptions.map(option => <SelectItem key={option} value={option} className="text-xs">{option}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>

              <button
                type="button"
                onClick={openTags}
                className="flex max-w-full flex-col items-center gap-1 rounded-md px-1 outline-none transition hover:opacity-90 focus-visible:ring-2 focus-visible:ring-teal/30"
                aria-label="Manage customer tags"
              >
                <span className="text-[9px] font-semibold uppercase tracking-[0.12em] text-slate-400">Tags</span>
                <span className="flex flex-wrap items-center justify-center gap-1.5">
                  {customer.tags.length > 0
                    ? customer.tags.slice(0, 3).map(tag => (
                      <span key={tag} className="inline-flex max-w-full items-center gap-1 truncate rounded-md bg-slate-100 px-2 py-1 text-[10px] font-medium text-slate-600">
                        <Tag className="size-3 shrink-0 text-slate-400" />{tag}
                      </span>
                    ))
                    : <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-1 text-[10px] font-medium text-slate-400"><Plus className="size-3" />Add tags</span>}
                  {customer.tags.length > 3 ? <span className="text-[10px] font-semibold text-slate-400">+{customer.tags.length - 3}</span> : null}
                </span>
              </button>
            </div>
          </header>
        </div>

        <section className="border-t border-border px-6 py-6">
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-400">Contact details</h3>
            {!editingDetails && <button type="button" onClick={beginDetailsEdit} className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[10px] font-semibold text-teal outline-none transition hover:bg-teal/5 focus-visible:ring-2 focus-visible:ring-teal/30" aria-label="Edit email, location and date of birth"><Pencil className="size-3" />Edit</button>}
          </div>
          {editingDetails ? <form onSubmit={saveDetails} className="mt-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <EditField label="Email" type="email" value={details.email} onChange={value => setDetails(current => ({ ...current, email: value }))} placeholder="customer@example.com" />
              <EditField label="Date of birth" type="date" value={details.dateOfBirth} onChange={value => setDetails(current => ({ ...current, dateOfBirth: value }))} />
              <EditField label="City" value={details.city} onChange={value => setDetails(current => ({ ...current, city: value }))} placeholder="Karachi" />
              <EditField label="Country" value={details.country} onChange={value => setDetails(current => ({ ...current, country: value }))} placeholder="Pakistan" />
            </div>
            {detailsStatus && <p className="mt-3 text-[10px] font-medium text-red-600">{detailsStatus}</p>}
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" disabled={savingDetails} onClick={() => { setEditingDetails(false); setDetailsStatus('') }} className="rounded-md px-3 py-2 text-xs font-semibold text-slate-500 transition hover:bg-slate-100 disabled:opacity-50">Cancel</button>
              <button type="submit" disabled={savingDetails} className="inline-flex min-w-20 items-center justify-center gap-1.5 rounded-md bg-teal px-3 py-2 text-xs font-semibold text-white transition hover:bg-teal/90 disabled:cursor-wait disabled:opacity-60">{savingDetails ? <LoaderCircle className="size-3.5 animate-spin" /> : <Check className="size-3.5" />}Save</button>
            </div>
          </form> : <>
            {detailsStatus && <p className="mt-3 text-[10px] font-medium text-teal">{detailsStatus}</p>}
            <dl className="mt-4 grid gap-5 sm:grid-cols-2 lg:grid-cols-3"><Detail icon={Phone} label="Phone numbers" value={customer.phones.length ? customer.phones.map(phone => `${phone.label}: ${displayContactNumber(phone.phone, hideContactNumbers)}`).join('\n') : displayContactNumber(contact, hideContactNumbers)} /><Detail icon={Mail} label="Email" value={customer.email || 'Not added'} /><Detail icon={MapPin} label="Location" value={location || 'Not added'} /><Detail icon={CalendarDays} label="Date of birth" value={customer.dateOfBirth ? dateFormat.format(new Date(`${customer.dateOfBirth}T00:00:00`)) : 'Not added'} /><Detail icon={BriefcaseBusiness} label="ERP ID" value={customer.erpId || 'Not linked'} /><Detail icon={Package} label="Source" value={customer.source} /></dl>
          </>}
        </section>

        <section className="border-t border-border px-6 py-6">
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-400">Sales history</h3>
            <span className="text-[10px] text-slate-400">{profile.sales.length} shown</span>
          </div>
          <div className="mt-3 overflow-hidden rounded-lg border border-border">
            <Table>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="h-9 px-3 text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-400">Product</TableHead>
                  <TableHead className="h-9 px-3 text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-400">Amount</TableHead>
                  <TableHead className="h-9 px-3 text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-400">Currency</TableHead>
                  <TableHead className="h-9 px-3 text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-400">Salesman</TableHead>
                  <TableHead className="h-9 px-3 text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-400">Sold at</TableHead>
                  <TableHead className="h-9 px-3 text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-400">Notes</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {profile.sales.length ? profile.sales.slice(0, 8).map(sale => (
                  <TableRow key={sale.id}>
                    <TableCell className="max-w-[10rem] truncate px-3 py-2.5 text-xs font-medium text-navy">{sale.productName}</TableCell>
                    <TableCell className="px-3 py-2.5 text-xs font-semibold tabular-nums text-navy">{sale.amount.toLocaleString('en-PK', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}</TableCell>
                    <TableCell className="px-3 py-2.5 text-xs text-slate-600">{sale.currency}</TableCell>
                    <TableCell className="max-w-[8rem] truncate px-3 py-2.5 text-xs text-slate-600">{sale.salesmanName || '—'}</TableCell>
                    <TableCell className="whitespace-nowrap px-3 py-2.5 text-xs text-slate-600">{dateFormat.format(new Date(`${sale.soldAt}T00:00:00`))}</TableCell>
                    <TableCell className="max-w-[12rem] truncate px-3 py-2.5 text-xs text-slate-500">{sale.notes || '—'}</TableCell>
                  </TableRow>
                )) : (
                  <TableRow className="hover:bg-transparent">
                    <TableCell colSpan={6} className="px-3 py-8 text-center text-xs text-slate-400">No sales recorded yet.</TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>
        </section>

        <section className="border-t border-border px-6 py-6">
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-400">Additional notes</h3>
            {!editingNotes && <button type="button" onClick={beginNotesEdit} className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[10px] font-semibold text-teal outline-none transition hover:bg-teal/5 focus-visible:ring-2 focus-visible:ring-teal/30" aria-label="Edit notes"><Pencil className="size-3" />Edit</button>}
          </div>
          {editingNotes ? <form onSubmit={saveNotes} className="mt-3">
            <textarea
              value={notesDraft}
              onChange={event => setNotesDraft(event.target.value)}
              rows={5}
              maxLength={5000}
              placeholder="Add notes about this customer…"
              className="w-full resize-y rounded-md border border-slate-200 bg-white px-3 py-2.5 text-xs leading-5 text-navy outline-none transition placeholder:text-slate-300 focus:border-teal focus:ring-2 focus:ring-teal/10"
              autoFocus
            />
            {notesStatus && <p className="mt-2 text-[10px] font-medium text-red-600">{notesStatus}</p>}
            <div className="mt-3 flex justify-end gap-2">
              <button type="button" disabled={savingNotes} onClick={() => { setEditingNotes(false); setNotesStatus('') }} className="rounded-md px-3 py-2 text-xs font-semibold text-slate-500 transition hover:bg-slate-100 disabled:opacity-50">Cancel</button>
              <button type="submit" disabled={savingNotes} className="inline-flex min-w-20 items-center justify-center gap-1.5 rounded-md bg-teal px-3 py-2 text-xs font-semibold text-white transition hover:bg-teal/90 disabled:cursor-wait disabled:opacity-60">
                {savingNotes ? <LoaderCircle className="size-3.5 animate-spin" /> : <Check className="size-3.5" />}Save
              </button>
            </div>
          </form> : (
            <button
              type="button"
              onClick={beginNotesEdit}
              className="mt-2 w-full rounded-md px-1 py-1 text-left outline-none transition hover:bg-slate-50 focus-visible:ring-2 focus-visible:ring-teal/30"
            >
              <p className={`whitespace-pre-wrap text-xs leading-5 ${customer.notes ? 'text-slate-600' : 'text-slate-400'}`}>
                {customer.notes || 'Click to add notes…'}
              </p>
            </button>
          )}
        </section>
      </div> : null}

      <Dialog open={tagsOpen} onOpenChange={open => { setTagsOpen(open); if (!open) { setNewTag(''); setTagsStatus('') } }}>
        <DialogContent className="sm:max-w-md" aria-describedby={undefined}>
          <DialogHeader>
            <DialogTitle>Customer tags</DialogTitle>
            <DialogDescription>Choose multiple tags for this profile. New tags are saved for reuse.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            {tagOptions.length ? <div className="flex max-h-56 flex-wrap gap-1.5 overflow-y-auto">
              {tagOptions.map(option => {
                const selected = draftTags.includes(option)
                return <button
                  key={option}
                  type="button"
                  onClick={() => toggleDraftTag(option)}
                  className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-xs font-medium outline-none transition focus-visible:ring-2 focus-visible:ring-teal/30 ${selected ? 'border-teal bg-teal/10 text-teal' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'}`}
                >
                  <Tag className="size-3.5" />{option}
                </button>
              })}
            </div> : <p className="text-xs text-slate-400">No tags yet. Add one below.</p>}
            <div className="flex gap-2">
              <input
                value={newTag}
                onChange={event => setNewTag(event.target.value)}
                onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); void addTagOption() } }}
                placeholder="New tag"
                maxLength={40}
                className="h-9 min-w-0 flex-1 rounded-md border border-slate-200 bg-white px-3 text-xs text-navy outline-none transition placeholder:text-slate-300 focus:border-teal focus:ring-2 focus:ring-teal/10"
              />
              <button
                type="button"
                disabled={!newTag.trim() || addingTag || savingTags}
                onClick={() => void addTagOption()}
                className="inline-flex h-9 shrink-0 items-center gap-1 rounded-md border border-slate-200 bg-white px-3 text-xs font-semibold text-navy transition hover:bg-slate-50 disabled:opacity-50"
              >
                {addingTag ? <LoaderCircle className="size-3.5 animate-spin" /> : <Plus className="size-3.5" />}Add
              </button>
            </div>
            {tagsStatus && <p className="text-[10px] font-medium text-amber-700">{tagsStatus}</p>}
          </div>
          <DialogFooter>
            <button type="button" disabled={savingTags || addingTag} onClick={() => setTagsOpen(false)} className="rounded-md px-3 py-2 text-xs font-semibold text-slate-500 transition hover:bg-slate-100 disabled:opacity-50">Cancel</button>
            <button type="button" disabled={savingTags || addingTag} onClick={() => void saveTags()} className="inline-flex min-w-20 items-center justify-center gap-1.5 rounded-md bg-teal px-3 py-2 text-xs font-semibold text-white transition hover:bg-teal/90 disabled:cursor-wait disabled:opacity-60">
              {savingTags ? <LoaderCircle className="size-3.5 animate-spin" /> : <Check className="size-3.5" />}Save
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </SheetContent>
  </Sheet>
}

function Avatar({ name, src }: { name: string; src: string | null }) {
  return <span className="mx-auto grid h-24 w-24 min-w-24 shrink-0 place-items-center overflow-hidden rounded-[50%] bg-[#dfe5e7] text-slate-500">{src ? <img src={src} alt={`${name} profile`} className="h-full w-full rounded-[50%] object-cover" /> : <User className="size-11" strokeWidth={1.4} />}</span>
}

function Metric({ label, value, accent = false }: { label: string; value: string; accent?: boolean }) { return <div className={`m-1 rounded-lg border border-slate-200 px-4 py-3 ${accent ? 'bg-teal/[0.04]' : 'bg-white'}`}><span className="block text-[8px] font-semibold uppercase tracking-[0.12em] text-slate-400">{label}</span><span className={`mt-1 block truncate text-sm font-semibold tabular-nums ${accent ? 'text-teal' : 'text-navy'}`}>{value}</span></div> }
function EditField({ label, value, onChange, type = 'text', placeholder }: { label: string; value: string; onChange: (value: string) => void; type?: 'text' | 'email' | 'date'; placeholder?: string }) { return <label className="block"><span className="mb-1.5 block text-[9px] font-semibold text-slate-500">{label}</span><input type={type} value={value} onChange={event => onChange(event.target.value)} placeholder={placeholder} className="h-9 w-full rounded-md border border-slate-200 bg-white px-3 text-xs text-navy outline-none transition placeholder:text-slate-300 focus:border-teal focus:ring-2 focus:ring-teal/10" /></label> }
function Detail({ icon: Icon, label, value }: { icon: typeof Phone; label: string; value: string }) { return <div className="flex gap-2.5"><Icon className="mt-0.5 size-3.5 shrink-0 text-slate-400" /><div className="min-w-0"><dt className="text-[9px] font-medium text-slate-400">{label}</dt><dd className="mt-0.5 whitespace-pre-line break-words text-xs font-medium capitalize text-navy">{value}</dd></div></div> }
function PanelSkeleton() { return <div className="bg-white"><div className="px-5 py-10 text-center"><Skeleton className="mx-auto size-24 rounded-full" /><Skeleton className="mx-auto mt-4 h-5 w-40" /><Skeleton className="mx-auto mt-2 h-3 w-28" /></div><div className="border-t border-border p-6"><Skeleton className="h-40 w-full" /></div><div className="border-t border-border p-6"><Skeleton className="h-52 w-full" /></div></div> }
