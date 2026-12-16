import { useEffect, useState } from 'react'
import {
  BarChart3, BriefcaseBusiness, CalendarDays, Check, ChevronDown, LoaderCircle, Mail, MapPin,
  Package, Pencil, Phone, ShoppingBag, Tag, User, UserRound, X,
} from 'lucide-react'
import { Sheet, SheetClose, SheetContent, SheetTitle } from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { api } from '@/services/api'

type CustomerProfile = {
  customer: {
    id: string; name: string; profilePictureUrl: string | null; email: string | null
    companyName: string | null; customerType: string; tags: string[]; dateOfBirth: string | null
    city: string | null; country: string | null; notes: string | null; erpId: string | null
    source: string; phones: { id: string; phone: string; label: string; isPrimary: boolean }[]
  }
  stats: { orderCount: number; totalSales: number; averageOrder: number; highestOrder: number; lowestOrder: number; lastOrderDate: string | null }
  sales: { id: string; erpId: string | null; productName: string; amount: number; currency: string; salesmanName: string | null; soldAt: string }[]
  campaigns: { total: number; read: number; delivered: number; failed: number }
}

const pkr = new Intl.NumberFormat('en-PK', { style: 'currency', currency: 'PKR', maximumFractionDigits: 0 })
const dateFormat = new Intl.DateTimeFormat('en-PK', { day: 'numeric', month: 'short', year: 'numeric' })
type EditableDetails = { email: string; city: string; country: string; dateOfBirth: string }

export default function CustomerProfilePanel({ open, onOpenChange, contact, fallbackName }: {
  open: boolean; onOpenChange: (open: boolean) => void; contact: string; fallbackName: string
}) {
  const [result, setResult] = useState<{ contact: string; profile: CustomerProfile | null; error: string }>({ contact: '', profile: null, error: '' })
  const [statsOpen, setStatsOpen] = useState(false)
  const [editingDetails, setEditingDetails] = useState(false)
  const [details, setDetails] = useState<EditableDetails>({ email: '', city: '', country: '', dateOfBirth: '' })
  const [savingDetails, setSavingDetails] = useState(false)
  const [detailsStatus, setDetailsStatus] = useState('')

  useEffect(() => {
    if (!open || !contact) return
    const controller = new AbortController()
    api<CustomerProfile>(`/api/customers/by-phone/${encodeURIComponent(contact)}`, { signal: controller.signal })
      .then(profile => setResult({ contact, profile, error: '' }))
      .catch(cause => { if (cause.name !== 'AbortError') setResult({ contact, profile: null, error: cause instanceof Error ? cause.message : 'Could not load customer profile.' }) })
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
    }
    onOpenChange(nextOpen)
  }
  const beginDetailsEdit = () => {
    if (!customer) return
    setDetails({
      email: customer.email || '', city: customer.city || '', country: customer.country || '',
      dateOfBirth: customer.dateOfBirth || '',
    })
    setDetailsStatus('')
    setEditingDetails(true)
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
      await api(`/api/customers/${customer.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: customer.name,
          profilePictureUrl: customer.profilePictureUrl,
          phones: customer.phones.map(phone => ({ phone: phone.phone, label: phone.label })),
          ...updatedDetails,
          companyName: customer.companyName,
          customerType: customer.customerType,
          tags: customer.tags,
          notes: customer.notes,
          erpId: customer.erpId,
          source: customer.source,
        }),
      })
      setResult(current => current.profile ? {
        ...current,
        profile: { ...current.profile, customer: { ...current.profile.customer, ...updatedDetails } },
      } : current)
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
      </header>
      {loading ? <div className="min-h-0 flex-1 overflow-y-auto"><PanelSkeleton /></div> : error ? <div className="grid min-h-0 flex-1 place-items-center p-8 text-center"><div><UserRound className="mx-auto size-9 text-slate-300" /><p className="mt-3 text-sm font-semibold text-navy">Profile unavailable</p><p className="mt-1 max-w-xs text-xs leading-5 text-slate-500">{error}</p></div></div> : customer && profile ? <div className="crm-scrollbar min-h-0 flex-1 overflow-y-auto bg-white">
        <header className="bg-white px-5 pt-11 pb-6 text-center">
          <Avatar name={name} src={customer.profilePictureUrl} />
          <div className="mx-auto mt-3 max-w-md"><h2 className="truncate text-xl font-semibold text-navy">{name}</h2><p className="mt-1 truncate text-sm text-slate-500">+{primaryPhone}</p>{customer.companyName && <p className="mt-0.5 truncate text-xs text-slate-400">{customer.companyName}</p>}</div>
          <div className="mt-3 flex flex-wrap justify-center gap-1.5">
            <span className="inline-flex items-center rounded-md bg-teal/10 px-2 py-1 text-[10px] font-semibold text-teal">Type: {customer.customerType}</span>
            {customer.tags.length > 0 ? customer.tags.map(tag => <span key={tag} className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-1 text-[10px] font-medium text-slate-600"><Tag className="size-3" />{tag}</span>) : <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-1 text-[10px] font-medium text-slate-400"><Tag className="size-3" />No tags</span>}
          </div>
          <div className="mt-5 flex justify-center"><button type="button" onClick={() => setStatsOpen(value => !value)} aria-expanded={statsOpen} aria-controls="customer-sales-stats" className="group flex flex-col items-center gap-1.5 text-[10px] font-medium text-teal outline-none focus-visible:ring-2 focus-visible:ring-teal/30"><span className={`grid size-10 place-items-center rounded-full border transition ${statsOpen ? 'border-teal bg-teal text-white' : 'border-teal/30 bg-white text-teal group-hover:bg-teal/5'}`}><BarChart3 className="size-4" /></span><span className="flex items-center gap-0.5">Sales stats <ChevronDown className={`size-3 transition-transform ${statsOpen ? 'rotate-180' : ''}`} /></span></button></div>
        </header>

        {statsOpen && <section id="customer-sales-stats" className="grid animate-in grid-cols-2 border-t border-border bg-white px-3 py-2 fade-in slide-in-from-top-1 duration-200 lg:grid-cols-4">
          <Metric label="Orders" value={profile.stats.orderCount.toLocaleString()} />
          <Metric label="Average order" value={pkr.format(profile.stats.averageOrder)} />
          <Metric label="Highest order" value={pkr.format(profile.stats.highestOrder)} />
          <Metric label="Total sales" value={pkr.format(profile.stats.totalSales)} accent />
        </section>}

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
            <dl className="mt-4 grid gap-5 sm:grid-cols-2 lg:grid-cols-3"><Detail icon={Phone} label="Phone numbers" value={customer.phones.length ? customer.phones.map(phone => `${phone.label}: +${phone.phone}`).join('\n') : `+${contact}`} /><Detail icon={Mail} label="Email" value={customer.email || 'Not added'} /><Detail icon={MapPin} label="Location" value={location || 'Not added'} /><Detail icon={CalendarDays} label="Date of birth" value={customer.dateOfBirth ? dateFormat.format(new Date(`${customer.dateOfBirth}T00:00:00`)) : 'Not added'} /><Detail icon={BriefcaseBusiness} label="ERP ID" value={customer.erpId || 'Not linked'} /><Detail icon={Package} label="Source" value={customer.source} /></dl>
          </>}
        </section>

        <section className="border-t border-border px-6 py-6"><div className="flex items-center justify-between"><h3 className="text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-400">Sales history</h3><span className="text-[10px] text-slate-400">{profile.sales.length} shown</span></div>{profile.sales.length ? <div className="mt-3 divide-y divide-slate-100">{profile.sales.slice(0, 8).map(sale => <div key={sale.id} className="flex items-center gap-3 py-3"><span className="grid size-8 shrink-0 place-items-center rounded-lg bg-slate-100 text-slate-500"><ShoppingBag className="size-3.5" /></span><span className="min-w-0 flex-1"><span className="block truncate text-xs font-semibold text-navy">{sale.productName}</span><span className="mt-0.5 block truncate text-[10px] text-slate-400">{dateFormat.format(new Date(`${sale.soldAt}T00:00:00`))}{sale.salesmanName ? ` · ${sale.salesmanName}` : ''}</span></span><span className="shrink-0 text-xs font-semibold tabular-nums text-navy">{new Intl.NumberFormat('en-PK', { style: 'currency', currency: sale.currency, maximumFractionDigits: 0 }).format(sale.amount)}</span></div>)}</div> : <p className="mt-3 bg-slate-50 px-4 py-4 text-xs text-slate-500">No sales recorded yet.</p>}</section>

        <section className="border-t border-border px-6 py-6"><h3 className="text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-400">Additional notes</h3><p className="mt-2 whitespace-pre-wrap text-xs leading-5 text-slate-600">{customer.notes || 'No notes added.'}</p></section>
      </div> : null}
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
