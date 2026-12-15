import { useEffect, useState, type ReactNode } from 'react'
import { Check, CheckCheck, ChevronDown, ChevronLeft, ChevronRight, CircleAlert, Clock3, Eye, List, Pause, Play, Search, Send, Users, X, XCircle } from 'lucide-react'
import { WhatsAppIcon } from '@/components/layout/NavIcons'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { api } from '@/services/api'
import { campaignApi, errorText, panelClass, statusLabel } from './shared'

const filters = [
  ['total', 'All'], ['queued', 'Queued'], ['accepted', 'Accepted'], ['sent', 'Sent'],
  ['delivered', 'Delivered'], ['read', 'Read'], ['failed', 'Failed'], ['unknown', 'Unconfirmed'],
  ['suppressed', 'Suppressed'], ['cancelled', 'Cancelled'],
] as const
type Filter = typeof filters[number][0]
type Report = Record<Filter, number> & {
  id: string; template_name: string; template_language: string; sender: string; queued_at: string
  name?: string; template_category?: string | null; company_name?: string | null
  lifecycle_state?: 'draft' | 'queued' | 'running' | 'paused' | 'completed' | 'cancelled'
  pause_reason?: string | null
}
type HistoryPage = { campaigns: Report[]; hasMore: boolean }
type RecipientPage = {
  recipients: { row_number: number; phone: string; status: string; error: string | null; updated_at?: string }[]
  hasMore: boolean
}
type MarketingAnalytics = {
  start: string
  end: string
  days: {
    start: number
    metrics: Record<string, number>
    clicks: { type: string; label: string; count: number }[]
  }[]
}

const pageSize = 50
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const formatDate = (date: string) => dateFormat.format(new Date(date))

const statusColors: Record<string, string> = {
  queued: 'bg-amber-50 text-amber-800', sending: 'bg-amber-50 text-amber-800',
  accepted: 'bg-emerald-50 text-emerald-800', sent: 'bg-emerald-50 text-emerald-800',
  delivered: 'bg-teal/10 text-teal', read: 'bg-teal/10 text-teal',
  held_for_quality_assessment: 'bg-amber-50 text-amber-800', retry_scheduled: 'bg-amber-50 text-amber-800',
  leased: 'bg-amber-50 text-amber-800', failed: 'bg-red-50 text-red-700',
  unknown: 'bg-slate-100 text-slate-700', suppressed: 'bg-slate-100 text-slate-700', cancelled: 'bg-slate-100 text-slate-700',
}

function useLivePage<T>(url: string, refreshMs = 5000) {
  const [result, setResult] = useState<{ url: string; data?: T; error?: string }>()

  useEffect(() => {
    const controller = new AbortController()
    let running = false

    async function refresh() {
      if (running) return
      running = true
      try {
        const data = await api<T>(url, { signal: controller.signal })
        if (!controller.signal.aborted) setResult({ url, data })
      } catch (cause) {
        if (!controller.signal.aborted) {
          setResult(previous => ({ url, data: previous?.url === url ? previous.data : undefined, error: errorText(cause) }))
        }
      } finally {
        running = false
      }
    }

    function refreshVisible() {
      if (!document.hidden) void refresh()
    }

    void refresh()
    const timer = refreshMs ? window.setInterval(refreshVisible, refreshMs) : undefined
    if (refreshMs) document.addEventListener('visibilitychange', refreshVisible)
    return () => {
      controller.abort()
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', refreshVisible)
    }
  }, [url, refreshMs])

  return result?.url === url ? result : undefined
}

function Pagination({ offset, size, hasMore, onChange, label }: {
  offset: number; size: number; hasMore?: boolean; onChange: (next: number) => void; label?: string
}) {
  if (!offset && !hasMore && !(label && size)) return null
  return <div className="flex items-center justify-between gap-2 border-t border-slate-100 px-4 py-2 text-xs text-slate-600">
    <span>{size ? `${(offset + 1).toLocaleString()}–${(offset + size).toLocaleString()}${label ? ` ${label}` : ''}` : `Page ${offset / pageSize + 1}`}</span>
    {(offset > 0 || hasMore) && <div className="flex items-center gap-2">
      <Button size="icon-sm" variant="outline" aria-label="Previous page" disabled={!offset} onClick={() => onChange(offset - pageSize)}><ChevronLeft /></Button>
      <span>Page {offset / pageSize + 1}</span>
      <Button size="icon-sm" variant="outline" aria-label="Next page" disabled={!hasMore} onClick={() => onChange(offset + pageSize)}><ChevronRight /></Button>
    </div>}
  </div>
}

const campaignStates = [
  { key: 'all', label: 'All campaigns', icon: List },
  { key: 'active', label: 'In queue', icon: Clock3, color: 'bg-amber-50 text-amber-800' },
  { key: 'finished', label: 'Finished', icon: Check, color: 'bg-teal/10 text-teal' },
] as const
type CampaignStatus = Exclude<typeof campaignStates[number]['key'], 'all'>
const overviewColumns = [
  ['queued', 'Queue'], ['sent', 'Sent'], ['delivered', 'Delivered'], ['read', 'Read'], ['failed', 'Failed'],
] as const

function campaignState(report: Report) {
  if (report.lifecycle_state === 'paused') return { key: 'active', label: 'Paused', icon: Pause, color: 'bg-orange-50 text-orange-800' }
  if (report.lifecycle_state === 'cancelled') return { key: 'finished', label: 'Cancelled', icon: XCircle, color: 'bg-slate-100 text-slate-700' }
  const key = report.queued > 0 ? 'active' : 'finished'
  return campaignStates.find(state => state.key === key) ?? campaignStates[0]
}

export function BroadcastHistory({ actions, initialSelection = '' }: { actions?: ReactNode; initialSelection?: string }) {
  const [offset, setOffset] = useState(0)
  const [selected, setSelected] = useState(initialSelection)
  const [status, setStatus] = useState<CampaignStatus | 'all'>('all')
  const [searchText, setSearchText] = useState('')
  const [search, setSearch] = useState('')
  const params = new URLSearchParams({ offset: String(offset), status, search })
  const result = useLivePage<HistoryPage>(`${campaignApi}?${params}`)
  const items = result?.data?.campaigns
  const report = items?.find(item => item.id === selected)

  return <section aria-labelledby="broadcast-history-title" className="@container/broadcasts min-w-0 space-y-3">
    <header className="flex flex-wrap items-end justify-between gap-2 pt-1">
      <h1 id="broadcast-history-title" className="text-xl font-semibold tracking-tight text-navy sm:text-2xl">WhatsApp broadcasts</h1>
      <span className="text-xs text-slate-600">All workspace senders</span>
    </header>
    <div role="group" aria-label="Campaign status" className="flex flex-wrap items-center gap-1.5">
      {campaignStates.map(({ key, label, icon: Icon }) => <button key={key} type="button" aria-pressed={status === key}
        onClick={() => { setStatus(key); setOffset(0) }}
        className={`inline-flex min-h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-semibold focus-visible:outline-2 focus-visible:outline-trust ${status === key ? 'bg-teal/10 text-teal ring-1 ring-inset ring-teal/25' : 'text-slate-600 hover:bg-slate-200/65 hover:text-navy'}`}>
        <Icon className="size-3.5" aria-hidden="true" />{label}
      </button>)}
    </div>
    <div className={panelClass}>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-3 py-3 sm:px-4">
        <form className="flex w-full min-w-0 items-center gap-1.5 sm:w-auto" role="search"
          onSubmit={event => { event.preventDefault(); setSearch(searchText.trim()); setOffset(0) }}>
          <div className="relative w-full sm:w-60">
            <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-slate-500" />
            <Input className="h-8 pl-8" aria-label="Search campaigns by name or template" placeholder="Search name or template" value={searchText}
              maxLength={120} onChange={event => setSearchText(event.target.value)} />
          </div>
          <Button variant="outline" size="sm" type="submit">Search</Button>
          {search && <Button variant="ghost" size="icon-sm" type="button" aria-label="Clear campaign search" onClick={() => { setSearch(''); setSearchText(''); setOffset(0) }}><X /></Button>}
        </form>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
    {result?.error && <p role="alert" className="px-4 py-2 text-sm text-red-700">{result.error}</p>}
    {items?.length ? <Table aria-label="Broadcast campaign history" className="table-fixed @min-[900px]/broadcasts:table-auto">
      <TableHeader className="bg-slate-50 text-xs">
        <TableRow className="hover:bg-transparent">
          <TableHead className="pl-3 text-slate-600 sm:pl-4">Broadcast</TableHead>
          <TableHead className="hidden text-slate-600 @min-[900px]/broadcasts:table-cell">Template</TableHead>
          <TableHead className="hidden text-slate-600 @min-[900px]/broadcasts:table-cell">Category</TableHead>
          <TableHead className="w-32 text-slate-600 @min-[900px]/broadcasts:w-auto">Status</TableHead>
          <TableHead className="hidden text-slate-600 @min-[900px]/broadcasts:table-cell">Broadcast time</TableHead>
          <TableHead className="hidden text-slate-600 @min-[900px]/broadcasts:table-cell">Sender</TableHead>
          {overviewColumns.map(([key, label]) => <TableHead key={key} className="hidden text-right text-slate-600 @min-[900px]/broadcasts:table-cell"
            title={key === 'sent' ? 'Includes delivered and read' : key === 'delivered' ? 'Includes read' : undefined}>{label}</TableHead>)}
          <TableHead className="w-7"><span className="sr-only">Details</span></TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>{items.map(item => {
        const state = campaignState(item)
        return <TableRow key={item.id} className="cursor-pointer border-slate-200 hover:bg-slate-50" onClick={() => setSelected(item.id)}>
          <TableCell className="whitespace-normal py-3 pl-3 sm:pl-4">
            <button id={`broadcast-${item.id}`} type="button" aria-haspopup="dialog" className="break-all text-left font-semibold text-navy hover:underline focus-visible:outline-2 focus-visible:outline-trust">
              {item.name || item.template_name}
            </button>
            <p className="hidden text-xs text-slate-500 @min-[900px]/broadcasts:block">{item.total.toLocaleString()} {item.total === 1 ? 'recipient' : 'recipients'}</p>
            <p className="mt-0.5 break-words text-xs text-slate-500 @min-[900px]/broadcasts:hidden">{item.sender} · {formatDate(item.queued_at)}</p>
            <div className="mt-1.5 flex flex-wrap gap-x-2.5 gap-y-0.5 text-xs text-slate-600 @min-[900px]/broadcasts:hidden">
              {overviewColumns.map(([key, label]) => <span key={key} className={key === 'failed' && item.failed ? 'font-medium text-red-700' : undefined}>
                {label} {item[key].toLocaleString()}
              </span>)}
            </div>
          </TableCell>
          <TableCell className="hidden max-w-36 truncate text-xs text-slate-600 @min-[900px]/broadcasts:table-cell" title={item.template_name}>{item.template_name}</TableCell>
          <TableCell className="hidden text-xs text-slate-600 @min-[900px]/broadcasts:table-cell">{item.template_category ? statusLabel(item.template_category) : '—'}</TableCell>
          <TableCell className="whitespace-normal align-top pt-3 @min-[900px]/broadcasts:align-middle @min-[900px]/broadcasts:pt-2">
            <span className={`inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-xs font-medium leading-tight ${'color' in state ? state.color : 'bg-slate-100 text-slate-700'}`}>
              <state.icon aria-hidden="true" className="size-3 shrink-0" />{state.label}
            </span>
          </TableCell>
          <TableCell className="hidden whitespace-normal text-xs text-slate-600 @min-[900px]/broadcasts:table-cell"><time dateTime={item.queued_at}>{formatDate(item.queued_at)}</time></TableCell>
          <TableCell className="hidden max-w-36 text-xs text-slate-600 @min-[900px]/broadcasts:table-cell">
            <div className="flex min-w-0 items-center gap-1.5"><WhatsAppIcon className="size-3.5 shrink-0 text-teal" />
              <span className="truncate" title={item.company_name ?? item.sender}>{item.company_name || item.sender}</span>
            </div>
            {item.company_name && <div className="pl-5 text-[11px] text-slate-500">{item.sender}</div>}
          </TableCell>
          {overviewColumns.map(([key]) => <TableCell key={key} className={`hidden text-right text-xs tabular-nums @min-[900px]/broadcasts:table-cell ${key === 'failed' && item.failed ? 'font-semibold text-red-700' : 'text-navy'}`}>
            {item[key].toLocaleString()}
          </TableCell>)}
          <TableCell className="pr-2 pl-0"><ChevronRight aria-hidden="true" className="size-4 text-slate-400" /></TableCell>
        </TableRow>
      })}</TableBody>
    </Table> : !result?.error && <p className="px-4 py-8 text-center text-sm text-slate-500">
      {items ? (status !== 'all' || search ? 'No campaigns match these filters.' : offset ? 'No campaigns on this page.' : 'No broadcasts yet.') : 'Loading broadcasts…'}
    </p>}
    <Pagination offset={offset} size={items?.length ?? 0} hasMore={result?.data?.hasMore} onChange={setOffset} label="broadcasts" />
    </div>
    {report && <BroadcastReport key={report.id} report={report} onClose={() => setSelected('')} />}
  </section>
}

function BroadcastReport({ report, onClose }: { report: Report; onClose: () => void }) {
  const [showAnalytics, setShowAnalytics] = useState(false)
  const [status, setStatus] = useState<Filter>('total')
  const [search, setSearch] = useState('')
  const [phone, setPhone] = useState('')
  const [after, setAfter] = useState(0)
  const [cursorStack, setCursorStack] = useState<number[]>([])
  const [lifecycle, setLifecycle] = useState(report.lifecycle_state)
  const [actionError, setActionError] = useState('')
  const [actionBusy, setActionBusy] = useState(false)
  const query = new URLSearchParams({ status, phone, after: String(after) })
  const result = useLivePage<RecipientPage>(`${campaignApi}/${report.id}/recipients?${query}`)
  const page = result?.data

  async function control(action: 'pause' | 'resume' | 'cancel') {
    if (action === 'cancel' && !window.confirm('Cancel every recipient that has not started sending?')) return
    setActionBusy(true)
    setActionError('')
    try {
      const response = await api<{ state: Report['lifecycle_state'] }>(`${campaignApi}/${report.id}/${action}`, { method: 'POST' })
      setLifecycle(response.state)
    } catch (cause) {
      setActionError(errorText(cause))
    } finally {
      setActionBusy(false)
    }
  }

  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="flex max-h-[92dvh] max-w-[calc(100%-1rem)] flex-col gap-0 overflow-hidden p-0 shadow-xl sm:max-w-[min(72rem,calc(100%-2rem))] [&_[data-slot=dialog-close]]:top-3 [&_[data-slot=dialog-close]]:right-3 [&_[data-slot=dialog-close]]:bg-popover"
      onCloseAutoFocus={event => {
        const trigger = document.getElementById(`broadcast-${report.id}`)
        if (!trigger) return
        event.preventDefault()
        trigger.focus()
      }}>
      <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-6xl space-y-5 px-4 py-5 sm:px-8 sm:py-8">
      <header className="space-y-4">
        <div className="pr-8">
          <DialogTitle className="break-words text-xl font-semibold tracking-tight text-navy sm:text-2xl">{report.name || report.template_name}</DialogTitle>
          <DialogDescription className="mt-1 break-words">{report.template_name} · {report.sender} · {report.template_language} · {formatDate(report.queued_at)}</DialogDescription>
        </div>
        <div className="flex flex-wrap items-center gap-2" aria-label="Broadcast controls">
          {(lifecycle === 'queued' || lifecycle === 'running') && <Button size="sm" variant="outline" disabled={actionBusy} onClick={() => void control('pause')}><Pause /> Pause queue</Button>}
          {lifecycle === 'paused' && <Button size="sm" variant="outline" disabled={actionBusy} onClick={() => void control('resume')}><Play /> Resume queue</Button>}
          {lifecycle && !['completed', 'cancelled'].includes(lifecycle) && <Button size="sm" variant="outline" className="text-red-700 hover:text-red-800" disabled={actionBusy} onClick={() => void control('cancel')}><XCircle /> Cancel remaining</Button>}
          {lifecycle === 'paused' && <span className="text-xs font-medium text-orange-800">{report.pause_reason || 'Sending is paused.'}</span>}
          {actionError && <span role="alert" className="text-xs text-red-700">{actionError}</span>}
        </div>
        <CampaignPerformance campaign={report} />
        {report.template_category === 'MARKETING' && <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3" role="group" aria-label="Campaign detail view">
          <Button type="button" size="sm" variant={showAnalytics ? 'outline' : 'secondary'} aria-pressed={!showAnalytics} onClick={() => setShowAnalytics(false)}>Recipients</Button>
          <Button type="button" size="sm" variant={showAnalytics ? 'secondary' : 'outline'} aria-pressed={showAnalytics} onClick={() => setShowAnalytics(true)}>Meta template insights</Button>
        </div>}
      </header>
      {showAnalytics ? <MarketingReport campaignId={report.id} /> : <section aria-label="Broadcast recipients" className="space-y-3">
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter recipients by status">
          {filters.map(([key, label]) => <button key={key} type="button" aria-pressed={status === key}
            onClick={() => { setStatus(key); setAfter(0); setCursorStack([]) }}
            title={key === 'sent' ? 'Includes delivered and read' : key === 'delivered' ? 'Includes read' : key === 'accepted' ? 'Accepted by WhatsApp, awaiting a send update' : undefined}
            className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs font-medium focus-visible:outline-2 focus-visible:outline-trust ${status === key ? 'border-trust bg-trust/10 text-navy' : 'border-slate-200 text-slate-600 hover:bg-slate-50'}`}>
            {label} <span className={`font-semibold tabular-nums ${key === 'failed' && report.failed ? 'text-red-700' : 'text-navy'}`}>{report[key].toLocaleString()}</span>
          </button>)}
        </div>
        <form className="flex items-center gap-2" onSubmit={event => { event.preventDefault(); setPhone(search); setAfter(0); setCursorStack([]) }}>
          <Input className="max-w-64" aria-label="Search recipients by phone number" placeholder="Search by phone number" inputMode="tel"
            value={search} onChange={event => setSearch(event.target.value.replace(/\D/g, '').slice(0, 15))} />
          <Button type="submit" size="icon-sm" variant="outline" aria-label="Search"><Search /></Button>
          {phone && <Button type="button" size="sm" variant="ghost" onClick={() => { setPhone(''); setSearch(''); setAfter(0); setCursorStack([]) }}>Clear</Button>}
        </form>
      <div className="min-w-0">
        {result?.error && <p role="alert" className="py-3 text-sm text-red-700">{result.error}</p>}
        {page?.recipients.length ? <Table aria-label="Broadcast recipients" className="table-fixed">
          <TableHeader><TableRow>
            <TableHead className="w-[44%] pl-0 sm:w-[33%]">Phone number</TableHead>
            <TableHead>Status</TableHead>
            <TableHead className="hidden w-[25%] sm:table-cell">Last updated</TableHead>
          </TableRow></TableHeader>
          <TableBody>{page.recipients.map(item => <TableRow key={item.row_number}>
            <TableCell className="whitespace-normal py-3 pl-0 align-top">
              <span className="break-all font-mono text-xs font-medium text-navy">+{item.phone}</span>
              {item.updated_at && <time className="mt-1 block text-xs text-slate-500 sm:hidden" dateTime={item.updated_at}>{formatDate(item.updated_at)}</time>}
            </TableCell>
            <TableCell className="whitespace-normal py-3 align-top text-xs">
              <span className={`inline-block rounded px-1.5 py-0.5 font-medium ${statusColors[item.status] ?? statusColors.unknown}`}>{statusLabel(item.status)}</span>
              {item.error && <p className="mt-1 break-words text-slate-600">{item.error}</p>}
            </TableCell>
            <TableCell className="hidden whitespace-normal py-3 align-top text-xs text-slate-500 sm:table-cell">
              {item.updated_at ? <time dateTime={item.updated_at}>{formatDate(item.updated_at)}</time> : '—'}
            </TableCell>
          </TableRow>)}</TableBody>
        </Table> : !result?.error && <p role="status" className="py-8 text-center text-sm text-slate-500">
          {page ? 'No recipients match this view.' : 'Loading recipients…'}
        </p>}
      </div>
      {(cursorStack.length > 0 || page?.hasMore) && <div className="flex items-center justify-between gap-2 border-t border-slate-100 py-2 text-xs text-slate-600">
        <span>Page {cursorStack.length + 1}</span>
        <div className="flex items-center gap-2">
          <Button size="icon-sm" variant="outline" aria-label="Previous page" disabled={!cursorStack.length} onClick={() => {
            const previous = cursorStack.at(-1) ?? 0
            setCursorStack(current => current.slice(0, -1))
            setAfter(previous)
          }}><ChevronLeft /></Button>
          <Button size="icon-sm" variant="outline" aria-label="Next page" disabled={!page?.hasMore} onClick={() => {
            const next = page?.recipients.at(-1)?.row_number
            if (next === undefined) return
            setCursorStack(current => [...current, after])
            setAfter(next)
          }}><ChevronRight /></Button>
        </div>
      </div>}
      </section>}
      </div>
      </div>
    </DialogContent>
  </Dialog>
}

const percentage = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 })
const reportDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' })
const clickLabels: Record<string, string> = {
  url_button: 'Link clicks', unique_url_button: 'Unique link clicks', quick_reply_button: 'Quick replies',
}

function CampaignPerformance({ campaign }: { campaign: Report }) {
  const metrics = [
    { label: 'Sent', count: campaign.sent, base: campaign.total, basis: 'of recipients', icon: Send, color: 'bg-emerald-600' },
    { label: 'Delivered', count: campaign.delivered, base: campaign.sent, basis: 'of sent', icon: CheckCheck, color: 'bg-teal' },
    { label: 'Read', count: campaign.read, base: campaign.delivered, basis: 'of delivered', icon: Eye, color: 'bg-teal' },
    { label: 'Failed', count: campaign.failed, base: campaign.total, basis: 'of recipients', icon: CircleAlert, color: 'bg-red-600' },
  ]

  return <section aria-labelledby="campaign-performance-heading">
    <h3 id="campaign-performance-heading" className="mb-2 text-sm font-semibold text-navy">Campaign performance</h3>
    <dl className="grid grid-cols-2 gap-2 md:grid-cols-5">
      <div className="col-span-2 grid min-w-0 grid-cols-[minmax(0,1fr)_auto] content-start items-center gap-x-2 rounded-lg bg-navy px-2.5 py-2 text-white md:col-span-1">
        <dt className="flex items-center gap-1.5 text-xs font-medium"><Users aria-hidden="true" className="hidden size-3.5 shrink-0 lg:block" /> Recipients</dt>
        <dd className="text-base/none font-semibold tabular-nums lg:text-lg/none">{campaign.total.toLocaleString()}</dd>
      </div>
      {metrics.map(({ label, count, base, basis, icon: Icon, color }) => {
        const rate = base ? count / base : null
        return <div key={label} className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2">
          <dt className="flex items-center gap-1.5 text-xs font-medium text-slate-700"><Icon aria-hidden="true" className="hidden size-3.5 shrink-0 lg:block" />{label}</dt>
          <dd className="text-base/none font-semibold text-navy tabular-nums lg:text-lg/none">{count.toLocaleString()}</dd>
          <dd className="col-span-2 flex items-center gap-1.5">
            <div aria-hidden="true" className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-slate-200">
              {rate !== null && <div className={`h-full rounded-full ${color}`} style={{ width: `${Math.min(rate, 1) * 100}%` }} />}
            </div>
            <div className="text-[11px] leading-snug text-slate-600">{rate === null ? '—' : <><span className="font-semibold text-navy tabular-nums">{percentage.format(rate)}</span> {basis}</>}</div>
          </dd>
        </div>
      })}
    </dl>
  </section>
}

function MarketingReport({ campaignId }: { campaignId: string }) {
  const result = useLivePage<MarketingAnalytics>(`${campaignApi}/${campaignId}/marketing-analytics`, 60_000)
  const data = result?.data

  return <section aria-label="Meta template insights" className="space-y-3">
      <h3 className="text-sm font-semibold text-navy">Meta template insights</h3>
      <p className="text-xs text-slate-600">Includes all sends using this template in the WhatsApp account. Today’s numbers may be incomplete. Button clicks and conversions appear when Meta reports them.</p>
      {result?.error && <p role="alert" className="text-sm text-red-700">{result.error} Check Template Insights in WhatsApp Manager.</p>}
      {!result && <p role="status" className="text-sm text-slate-500">Loading template insights…</p>}
      {data && <>
        <p className="text-xs font-medium text-slate-600">{data.start} to {data.end} UTC</p>
        {!data.days.length && <p className="text-sm text-slate-600">Meta returned no activity for this period.</p>}
        {data.days.map(day => <TemplateInsightDay key={day.start} day={day} />)}
      </>}
    </section>
}

function TemplateInsightDay({ day }: { day: MarketingAnalytics['days'][number] }) {
  const delivery = ['sent', 'delivered', 'read'].flatMap(key => day.metrics[key] === undefined ? [] : [{ label: statusLabel(key), value: day.metrics[key] }])
  const clicks = day.clicks.map(click => ({
    label: [clickLabels[click.type], click.label].filter(Boolean).join(' · '), value: click.count,
  }))
  const conversions = Object.entries(day.metrics)
    .filter(([key]) => key.startsWith('app_') || key.startsWith('website_'))
    .map(([key, value]) => ({ label: statusLabel(key), value }))
  const groups = [
    { title: 'Delivery', metrics: delivery },
    { title: 'Button engagement', metrics: clicks },
    { title: 'Conversions', metrics: conversions },
  ].filter(group => group.metrics.length)

  return <details className="group overflow-hidden rounded-lg border border-slate-200">
    <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-x-4 gap-y-2 bg-slate-50 px-3 py-2.5 text-sm text-navy hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-trust sm:px-4 [&::-webkit-details-marker]:hidden">
      <span className="inline-flex items-center gap-2 font-semibold">
        <ChevronDown aria-hidden="true" className="size-4 -rotate-90 group-open:rotate-0" />
        {reportDate.format(day.start * 1000)}
      </span>
      <span className="flex flex-wrap gap-x-4 gap-y-1 pl-6 text-xs text-slate-600 sm:pl-0">
        {delivery.map(metric => <span key={metric.label}>{metric.label} <span className="font-semibold text-navy tabular-nums">{metric.value.toLocaleString()}</span></span>)}
      </span>
    </summary>
    <div className="grid gap-4 border-t border-slate-200 px-4 py-3 md:grid-cols-3">
      {groups.length ? groups.map(({ title, metrics }) => <div key={title} className="min-w-0">
        <h4 className="text-xs font-semibold text-navy">{title}</h4>
        <dl className="mt-1 divide-y divide-slate-100">
          {metrics.map(({ label, value }, index) => <div key={`${label}-${index}`} className="flex justify-between gap-3 py-1.5 text-xs">
            <dt className="min-w-0 break-words text-slate-600">{label}</dt>
            <dd className="shrink-0 font-semibold text-navy tabular-nums">{value.toLocaleString()}</dd>
          </div>)}
        </dl>
      </div>) : <p className="text-xs text-slate-600">No metrics reported.</p>}
    </div>
  </details>
}
