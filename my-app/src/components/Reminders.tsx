import { useChime } from '@/lib/useChime'
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { createPortal } from 'react-dom'
import { Bell, BellRing, Check, Plus, Volume2, X } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/services/api'
import type { Connection, CurrentUser } from '@/types'
import { displayContactNumber } from '@/lib/contactPrivacy'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

type Reminder = {
  id: string; phoneNumberId: string; contact: string; note: string
  dueAt: string; due: boolean; notifyMe: boolean; creator: string
  dismissed: boolean; completed: boolean; canComplete: boolean
  progress?: { name: string; completedAt: string | null }[]
  creatorRole: CurrentUser['role']; notifyTo: string[] | null
}
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const formatTime = (value: string) => dateFormat.format(new Date(value))

function isAlert(r: Reminder) {
  return r.notifyMe && !r.completed && !r.dismissed && r.due
}

function ReminderAction({ id, action }: { id: string; action: 'complete' | 'dismiss' }) {
  const ctx = useContext(Context)
  const [busy, setBusy] = useState(false)
  async function submit() {
    setBusy(true)
    try {
      await api('/api/reminders/' + id + '/' + action, { method: 'PATCH' })
      ctx?.refresh()
      if (action === 'complete') toast.success('Task completed')
    } catch (err) { toast.error((err as Error).message) }
    finally { setBusy(false) }
  }
  return action === 'complete'
    ? <Button size="sm" variant="outline" className="mt-2 text-teal" disabled={busy} onClick={submit}><Check />Mark complete</Button>
    : <Button size="sm" variant="ghost" title="Dismiss alert only" disabled={busy} onClick={submit}>Dismiss</Button>
}

type Settings = {
  user: CurrentUser
  connections: Connection[]
  phoneNumberId: string
  selectInbox: (id: string) => void
}
const Context = createContext<(Settings & {
  openChat: (reminder: Reminder) => void
  alertId: string
  minimize: () => void
  testSound: () => void
  items: Reminder[]
  error: string
  refresh: () => void
}) | null>(null)

export function ReminderProvider({ children, settings }: { children: ReactNode; settings?: Settings }) {
  const navigate = useNavigate()
  const [items, setItems] = useState<Reminder[]>([])
  const [error, setError] = useState('')
  const [alertId, setAlertId] = useState('')
  const { play: chime, pending: pendingSound } = useChime('reminder')
  const previousAlerts = useRef(new Set<string>())
  const request = useRef<AbortController | null>(null)
  const enabled = !!settings && settings.user.role !== 'super_admin'
  const refresh = useCallback(() => {
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    api<Reminder[]>('/api/reminders', { signal: controller.signal }).then(rows => {
      if (controller.signal.aborted) return
      setItems(rows)
      setError('')
      const alerts = rows.filter(isAlert)
      const fresh = alerts.find(r => !previousAlerts.current.has(r.id))
      previousAlerts.current = new Set(alerts.map(r => r.id))
      if (fresh) {
        setAlertId(fresh.id)
        chime()
      } else if (!alerts.length) pendingSound.current = false
    }).catch(err => { if (!controller.signal.aborted) setError(err.message) })
  }, [chime, pendingSound])

  useEffect(() => {
    if (!enabled) return
    refresh()
    const timer = window.setInterval(refresh, 30000)
    window.addEventListener('focus', refresh)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', refresh)
      request.current?.abort()
    }
  }, [enabled, refresh])

  function openChat(r: Reminder) {
    setAlertId('')
    settings?.selectInbox(r.phoneNumberId)
    navigate('/inbox', { state: { reminderContact: r.contact, inbox: r.phoneNumberId } })
  }

  return <Context.Provider value={enabled && settings ? { ...settings, openChat, items, error, refresh, alertId, minimize: () => setAlertId(''), testSound: chime } : null}>{children}</Context.Provider>
}

export function ReminderBell({ contact }: { contact?: string }) {
  const ctx = useContext(Context)
  const [open, setOpen] = useState(false)
  const [adding, setAdding] = useState(false)
  if (!ctx) return null
  const { user, connections, items, refresh, openChat, error } = ctx
  const rows = items.filter(r => r.notifyMe && !r.completed && (!r.dismissed || r.canComplete) && (!contact || r.contact === contact))
  const due = rows.filter(isAlert)
  const count = contact ? rows.length : due.length
  const alert = !contact && due.find(r => r.id === ctx.alertId)
  function review() {
    if (!contact) ctx?.minimize()
    setOpen(true)
    setAdding(false)
    refresh()
  }
  const format = (number: string) => displayContactNumber(number, user.hideContactNumbers)

  return <Dialog open={open} onOpenChange={setOpen}>
    {alert && !open && createPortal(
      <aside role="alert" className="fixed right-3 top-[4.5rem] z-40 flex w-[min(22rem,calc(100vw-1.5rem))] items-start gap-3 rounded-xl border border-amber-300 border-l-4 border-l-orange-600 bg-amber-50 p-4 text-amber-950 shadow-lg">
        <span className="grid size-10 shrink-0 place-items-center rounded-full bg-orange-600 text-white"><BellRing className="size-5" /></span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-bold">{due.length > 1 ? due.length + ' follow-ups due' : 'Follow-up due'}</p>
          <p className="mt-1 line-clamp-2 break-words text-sm">{alert.note}</p>
          {alert.contact && <button className="mt-1 text-xs font-semibold underline underline-offset-2" onClick={() => openChat(alert)}>{format(alert.contact)}</button>}
          <Button size="sm" className="mt-3 block bg-orange-700 text-white hover:bg-orange-800" onClick={review}>Review reminders</Button>
        </div>
        <Button size="icon-sm" variant="ghost" aria-label="Minimize alert" onClick={ctx.minimize}><X /></Button>
      </aside>, document.body)}
    <Button variant="ghost" size={due.length && !contact ? 'sm' : 'icon'}
      className={'relative ml-2 shrink-0 ' + (due.length ? 'bg-orange-100 text-orange-900 ring-1 ring-orange-300 hover:bg-orange-200 hover:text-orange-950' : 'text-navy')}
      aria-label={'Follow-ups, ' + count} onClick={review}>
      {due.length ? <BellRing className="size-5" /> : <Bell className="size-5" />}
      {!!due.length && !contact && <span className="hidden sm:inline">Follow-up due</span>}
      {count > 0 && <span className={'absolute -right-1 -top-1 min-w-4 rounded-full px-1 text-[10px] font-bold leading-4 text-white ' + (due.length ? 'bg-red-600' : 'bg-teal')}>{count}</span>}
    </Button>
    <DialogContent className="max-h-[88dvh] overflow-y-auto p-5 sm:max-w-md">
      <DialogHeader>
        <DialogTitle>Follow-ups</DialogTitle>
        <DialogDescription>{contact ? format(contact) : 'Your due and upcoming reminders'}</DialogDescription>
      </DialogHeader>
      <div className="flex items-center justify-between text-xs">
        <strong className="text-orange-800" aria-live="polite">{due.length ? due.length + ' due now' : 'No alerts due'}</strong>
        <Button size="sm" variant="ghost" onClick={ctx.testSound}><Volume2 /> Test sound</Button>
      </div>
      <Button variant="outline" onClick={() => setAdding(!adding)} disabled={!connections.length}>
        {!adding && <Plus />} {adding ? 'Cancel' : 'Add reminder'}
      </Button>
      {!connections.length && <p>Connect a WhatsApp inbox first.</p>}
      {adding && <ReminderForm contact={contact} onSaved={() => setAdding(false)} />}
      {error && <p role="alert" className="text-red-600">{error}</p>}
      {!error && !rows.length && !adding && <p className="py-5 text-center text-sm text-slate-500">No pending follow-ups</p>}
      <div className="divide-y">
        {rows.map(r => <div key={r.id} className={'flex items-start gap-2 py-3 ' + (isAlert(r) ? 'mb-2 rounded-lg border-l-4 border-orange-500 bg-amber-50 px-3' : '')}>
          <div className="min-w-0 flex-1">
            {r.contact && <button className="font-semibold text-teal hover:underline" onClick={() => { setOpen(false); openChat(r) }}>{format(r.contact)}</button>}
            <p className="my-1 break-words text-navy">{r.note}</p>
            <p className="text-xs text-slate-500">{r.due && <strong className="text-orange-800">Due now · </strong>}{formatTime(r.dueAt)} · {r.creator}</p>
            {r.canComplete && <ReminderAction id={r.id} action="complete" />}
          </div>
          {isAlert(r) && <ReminderAction id={r.id} action="dismiss" />}
        </div>)}
      </div>
    </DialogContent>
  </Dialog>
}


function ReminderForm({ contact, onSaved }: { contact?: string; onSaved: () => void }) {
  const ctx = useContext(Context)
  const [busy, setBusy] = useState(false)
  const [team, setTeam] = useState<CurrentUser[]>([])
  const [phone, setPhone] = useState(ctx?.phoneNumberId || '')
  const admin = ctx?.user.role === 'admin'
  useEffect(() => {
    if (!admin) return
    const controller = new AbortController()
    api<{ users: CurrentUser[] }>('/api/users', { signal: controller.signal })
      .then(data => setTeam(data.users))
      .catch(err => { if (!controller.signal.aborted) toast.error(err.message) })
    return () => controller.abort()
  }, [admin])

  if (!ctx) return null
  const { connections, user, refresh } = ctx
  const company = connections.find(c => c.phoneNumberId === phone)?.companyId
  const members = team.filter(u => u.role === 'user' && u.status === 'active' && company && u.companyIds?.includes(company))

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    setBusy(true)
    try {
      await api('/api/reminders', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phoneNumberId: phone, contact: contact || form.get('contact'), note: form.get('note'),
          dueAt: new Date(String(form.get('time'))).toISOString(), recipient: admin ? form.get('recipient') : 'self',
          notifyMe: !admin || form.has('notifyMe'),
        }),
      })
      onSaved()
      refresh()
      toast.success('Reminder scheduled')
    } catch (err) { toast.error((err as Error).message) }
    finally { setBusy(false) }
  }

  return <form onSubmit={save} className="grid gap-3 text-xs font-medium text-slate-700 [&_label]:grid [&_label]:gap-1.5 [&_select]:h-9 [&_select]:w-full [&_select]:rounded-md [&_select]:border [&_select]:px-2 [&_select]:text-sm">
        {!contact && <>
          <label>WhatsApp inbox<select value={phone} required onChange={e => setPhone(e.target.value)}>
            {connections.map(c => <option key={c.phoneNumberId} value={c.phoneNumberId}>{c.verifiedName} · {c.displayPhone}</option>)}
          </select></label>
          <label>Customer number (optional)<Input name="contact" type="tel" placeholder="+92 300 1234567" maxLength={30} /></label>
        </>}
        <label>Follow-up note<Input name="note" required maxLength={500} placeholder="Confirm the delivery address" /></label>
        <label>Date and time (local)<Input name="time" required type="datetime-local" /></label>
        {user.role === 'admin' ? <>
          <label>Notify<select name="recipient" required key={phone} defaultValue="">
            <option value="" disabled>Select a user or All</option>
            {members.length > 0 && <option value="all">All</option>}
            {members.map(u => <option key={u.id} value={u.id}>{u.displayName}</option>)}
          </select></label>
          <label className="cursor-pointer grid-cols-[1fr_auto] items-center py-1 text-sm">
            Notify me too
            <input type="checkbox" role="switch" name="notifyMe" defaultChecked
              className="h-6 w-11 cursor-pointer appearance-none rounded-full bg-slate-300 p-0.5 transition-colors before:block before:size-5 before:rounded-full before:bg-white before:shadow-sm before:transition-transform checked:bg-teal checked:before:translate-x-5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal" />
          </label>
        </> : <p>Visible to you and your admin.</p>}
        <Button disabled={busy}>Schedule reminder</Button>
      </form>
}

const tabs = ['All', 'Pending', 'Upcoming', 'Completed'] as const

function status(r: Reminder) {
  return r.completed ? 'Completed' : r.due ? 'Pending' : 'Upcoming'
}

export function RemindersPage() {
  const ctx = useContext(Context)
  const [adding, setAdding] = useState(false)
  const [tab, setTab] = useState<typeof tabs[number]>('All')
  if (!ctx || ctx.user.role !== 'admin') return null
  const { items, user, connections, error, openChat, minimize } = ctx
  const pending = items.filter(r => status(r) === 'Pending')
  const upcoming = items.filter(r => status(r) === 'Upcoming')
  const completed = items.filter(r => status(r) === 'Completed').reverse()
  const groups = { All: [...pending, ...upcoming, ...completed], Pending: pending, Upcoming: upcoming, Completed: completed }
  const rows = groups[tab]

  return <section className="mx-auto max-w-6xl px-4 py-6 sm:p-8">
    <header className="mb-5 flex items-center justify-between gap-2">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-navy">Reminders</h1>
        <p className="mt-1 text-xs text-slate-500">Team follow-ups and completion history</p>
      </div>
      <Button onClick={() => { minimize(); setAdding(true) }} disabled={!connections.length}><Plus />Add reminder</Button>
    </header>
    <Dialog open={adding} onOpenChange={setAdding}>
      <DialogContent className="max-h-[88dvh] overflow-y-auto p-5 sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Add reminder</DialogTitle>
          <DialogDescription>Select who to notify. Add a customer number to link a chat.</DialogDescription>
        </DialogHeader>
        <ReminderForm onSaved={() => setAdding(false)} />
      </DialogContent>
    </Dialog>
    {error && <p role="alert" className="mb-3 text-sm text-red-700">{error}</p>}
    <div className="mb-4 flex flex-wrap gap-1 border-b" role="group" aria-label="Filter reminders">
      {tabs.map(label => <button key={label} aria-pressed={tab === label}
        onClick={() => setTab(label)} className={'border-b-2 px-1 py-2 text-[11px] font-medium sm:px-4 sm:text-sm ' + (tab === label ? 'border-teal text-teal' : 'border-transparent text-slate-500')}>
        {label} ({groups[label].length})
      </button>)}
    </div>
    <div className="divide-y overflow-hidden rounded-xl border bg-white text-sm shadow-xs">
      <div className="hidden grid-cols-[1.6fr_1fr_1.2fr_1fr_6rem] gap-5 bg-slate-50 px-5 py-3 text-xs font-medium text-slate-600 md:grid">
        <span>Follow-up</span><span>Created by</span><span>Notify to</span><span>Due date</span><span>Status</span>
      </div>
      {!rows.length && !error && <p className="py-12 text-center text-slate-500">{connections.length ? 'No reminders in this view' : 'Connect a WhatsApp inbox to add reminders.'}</p>}
      {rows.map(r => <article key={r.id} className="grid grid-cols-[1fr_auto] items-center gap-2 p-4 md:grid-cols-[1.6fr_1fr_1.2fr_1fr_6rem] md:gap-5 md:px-5">
        <div className="min-w-0">
          <p className="break-words font-medium text-navy">{r.note}</p>
          {r.contact && connections.some(c => c.phoneNumberId === r.phoneNumberId) && <button onClick={() => openChat(r)} className="mt-1 text-xs font-semibold text-teal hover:underline">{displayContactNumber(r.contact, user.hideContactNumbers)}</button>}
        </div>
        <p className="col-span-2 min-w-0 break-words text-xs text-slate-600 md:col-auto md:text-sm"><span className="font-medium md:hidden">Created by </span>{r.creator} <span className="text-xs text-slate-500">({r.creatorRole === 'admin' ? 'Admin' : 'User'})</span></p>
        <p className="col-span-2 min-w-0 break-words text-xs text-slate-600 md:col-auto md:text-sm"><span className="font-medium md:hidden">Notify to </span>{r.notifyTo?.join(', ') || 'None'}</p>
        <time dateTime={r.dueAt} className="col-span-2 text-xs text-slate-600 md:col-auto">{formatTime(r.dueAt)}</time>
        <span className={'col-start-2 row-start-1 w-fit rounded-full px-2.5 py-1 text-xs font-semibold md:col-auto md:row-auto ' + (r.completed ? 'bg-emerald-100 text-emerald-900' : r.due ? 'bg-orange-100 text-orange-900' : 'bg-slate-100 text-slate-700')}>{status(r)}</span>
        <div className="col-span-full flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-slate-600">
          {r.progress?.map((person, i) => <span key={i} className="break-words">
            {person.name} <strong className={person.completedAt ? 'text-emerald-700' : 'text-slate-500'}>
              {person.completedAt ? 'Completed ' + formatTime(person.completedAt) : status(r)}
            </strong>
          </span>)}
          {r.canComplete && <ReminderAction id={r.id} action="complete" />}
        </div>
      </article>)}
    </div>
  </section>
}
