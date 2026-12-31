import { CustomerTypeIcon, type TypeBadge } from '@/components/CustomerTypeIcon'
import { useLayoutEffect, useRef, useState } from 'react'
import { AlertCircle, ArrowLeft, Check, CheckCheck, Download, FileText, LoaderCircle, MessageSquareOff, MessageSquareText, PencilLine, Play, UserRound } from 'lucide-react'
import type { ChatMessage, Connection } from '@/types'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import ChatComposer, { type ChatComposerHandle } from './ChatComposer'
import CustomerProfilePanel from './CustomerProfilePanel'
import { displayContactNumber } from '@/lib/contactPrivacy'

type MediaPreview = {
  type: 'image' | 'video'
  url: string
  label: string
}

type Props = {
  connection: Connection
  contact: string
  badge?: TypeBadge
  onTypeChange: () => void
  contactName?: string
  hideContactNumbers: boolean
  messages: ChatMessage[]
  loading?: boolean
  hasOlder?: boolean
  loadingOlder?: boolean
  onLoadOlder?: () => Promise<void>
  onSent: (message: ChatMessage) => void
  onBack?: () => void
}

const messageDateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })

export default function Chat({ badge, onTypeChange, connection, contact, contactName, hideContactNumbers, messages, loading, hasOlder, loadingOlder, onLoadOlder, onSent, onBack }: Props) {
  const [mediaPreview, setMediaPreview] = useState<MediaPreview | null>(null)
  const [profileOpen, setProfileOpen] = useState(false)
  const composer = useRef<ChatComposerHandle>(null)
  const messageViewport = useRef<HTMLDivElement>(null)
  const previousContact = useRef<string | null>(null)
  const loadingOlderRef = useRef(false)

  const latestMessageId = messages.at(-1)?.id
  useLayoutEffect(() => {
    const viewport = messageViewport.current
    if (!viewport || loading) return
    const changedConversation = previousContact.current !== contact
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches

    if (changedConversation) {
      viewport.scrollTop = viewport.scrollHeight
    } else {
      viewport.scrollTo({
        top: viewport.scrollHeight,
        behavior: reduceMotion ? 'auto' : 'smooth',
      })
    }
    previousContact.current = contact
  }, [contact, latestMessageId, loading])

  async function loadOlder() {
    const viewport = messageViewport.current
    if (!viewport || !onLoadOlder || !hasOlder || loadingOlderRef.current) return
    loadingOlderRef.current = true
    const previousHeight = viewport.scrollHeight
    const previousTop = viewport.scrollTop
    try {
      await onLoadOlder()
      requestAnimationFrame(() => {
        viewport.scrollTop = previousTop + viewport.scrollHeight - previousHeight
      })
    } finally {
      loadingOlderRef.current = false
    }
  }

  const displayName = contactName || displayContactNumber(contact, hideContactNumbers)
  const disconnected = connection.status === 'disconnected'
  const today = new Date()
  const yesterday = new Date(today)
  yesterday.setDate(yesterday.getDate() - 1)
  const todayKey = today.toDateString()
  const yesterdayKey = yesterday.toDateString()
  const messagesByDay = new Map<string, ChatMessage[]>()
  for (const message of messages) {
    const day = new Date(message.timestamp).toDateString()
    const group = messagesByDay.get(day)
    if (group) group.push(message)
    else messagesByDay.set(day, [message])
  }

  return <div className="flex min-h-0 flex-1 overflow-hidden">
    <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-white">
      <header className="flex h-16 shrink-0 items-center gap-3 border-b border-border bg-white px-4 sm:px-5">
        {onBack && <Button type="button" variant="ghost" size="icon-sm" onClick={() => { composer.current?.cancelRecording(); onBack() }} className="md:hidden" aria-label="Back to conversations"><ArrowLeft /></Button>}
        <button
          type="button"
          onClick={() => setProfileOpen(true)}
          className="group flex min-w-0 items-center gap-3 rounded-lg pr-2 text-left outline-none transition-colors hover:bg-slate-50 focus-visible:ring-2 focus-visible:ring-teal/30"
          aria-label={`Open ${displayName} customer profile`}
          title="Open customer profile"
        >
          <span aria-hidden="true" className="grid size-10 shrink-0 place-items-center rounded-full bg-accent text-sm font-semibold text-accent-foreground ring-1 ring-black/[0.04] transition-transform group-hover:scale-[1.03]">{initials(displayName)}</span>
          <span className="min-w-0 py-1"><span className="flex items-center gap-1.5"><span className="truncate text-base font-semibold text-foreground">{displayName}</span><CustomerTypeIcon badge={badge} /></span><span className="mt-0.5 block truncate text-xs text-muted-foreground">{displayContactNumber(contact, hideContactNumbers)}</span></span>
        </button>
        <div className={`ml-auto hidden shrink-0 items-center gap-2 text-[11px] sm:flex ${disconnected ? 'text-red-700' : 'text-muted-foreground'}`}><span className={`size-1.5 rounded-full ${disconnected ? 'bg-red-500' : 'bg-primary'}`} /><span>{disconnected ? 'Disconnected' : 'WhatsApp conversation'}</span></div>
        <Button type="button" variant="ghost" size="icon-sm" onClick={() => setProfileOpen(true)} className="rounded-full border border-slate-200 bg-white text-slate-600 shadow-sm hover:border-teal/25 hover:bg-teal/[0.05] hover:text-teal" aria-label="Open customer profile" title="Customer profile"><UserRound strokeWidth={1.8} /></Button>
      </header>

      <div ref={messageViewport} onScroll={event => { if (event.currentTarget.scrollTop < 120) void loadOlder() }} className="chat-wallpaper crm-scrollbar inbox-scrollbar flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-5 sm:px-6 lg:px-8">
        {(loading || loadingOlder) && <div className="flex items-center justify-center gap-2 py-2 text-[10px] text-slate-600"><LoaderCircle className="size-3.5 animate-spin" />{loading ? 'Loading latest messages' : 'Loading older messages'}</div>}
        {!loading && !messages.length && <div className="m-auto max-w-xs text-center"><span className="mx-auto grid size-11 place-items-center rounded-lg border border-[#ded8cc] bg-white text-teal shadow-sm"><MessageSquareText className="size-5" /></span><p className="mt-3 text-sm font-semibold text-[#172b24]">Start the conversation</p><p className="mt-1 text-xs leading-5 text-slate-600">Send a clear first message from {connection.displayPhone}.</p></div>}
        {Array.from(messagesByDay, ([day, dayMessages]) => {
          const date = new Date(dayMessages[0].timestamp)

          return <div key={day} className="flex shrink-0 flex-col gap-3">
            <time dateTime={date.toISOString()} className="pointer-events-none sticky top-2 z-10 mx-auto shrink-0 rounded-md border border-[#ded8cc] bg-[#fcfaf5] px-2.5 py-1 text-[11px] font-medium leading-none text-slate-600">
              {day === todayKey ? 'Today' : day === yesterdayKey ? 'Yesterday' : messageDateFormat.format(date)}
            </time>
            {dayMessages.map(message => <div key={message.id} className={`flex ${message.direction === 'out' ? 'justify-end' : 'justify-start'}`}>
              <div className={`min-w-0 max-w-[90%] sm:max-w-[min(76%,42rem)] ${message.direction === 'out' ? 'text-right' : ''}`}>
                <div className={`relative inline-block max-w-full rounded-xl whitespace-pre-wrap break-words text-left text-sm leading-6 text-[#172b24] shadow-sm before:absolute before:top-2.5 before:size-2 before:rotate-45 before:bg-inherit ${message.media ? 'p-1.5' : 'px-3 py-1.5'} ${message.direction === 'out' ? 'rounded-tr-sm bg-[#d9f5d2] before:-right-1' : 'rounded-tl-sm bg-white before:-left-1'}`}>
                  <MessageContent message={message} onPreview={setMediaPreview} />
                  {message.editedText && <div className="mt-1 border-t border-teal/20 pt-1 text-[13px] leading-5 text-teal"><span>{message.editedText}</span><span className="ml-1.5 inline-flex items-center gap-0.5 rounded bg-teal/10 px-1 py-px align-middle text-[8px] font-medium leading-3 text-teal"><PencilLine className="size-2" /> edited</span></div>}
                  {message.deletedAt && <div className={`mt-1 flex items-center gap-1 border-t pt-1 text-[9px] leading-4 text-slate-600 italic ${message.direction === 'out' ? 'border-teal/20' : 'border-slate-100'}`}><MessageSquareOff className="size-2.5 shrink-0" /> This message was deleted from WhatsApp.</div>}
                  <MessageStamp message={message} stacked={!!(message.media || message.editedText || message.deletedAt)} />
                </div>
                {message.reactionEmoji && <div className={`relative -mt-1 flex ${message.direction === 'out' ? 'justify-end pr-2' : 'justify-start pl-2'}`}><span className="rounded-full border border-slate-200 bg-white px-1.5 py-0.5 text-sm leading-none shadow-sm">{message.reactionEmoji}</span></div>}
              </div>
            </div>)}
          </div>
        })}
      </div>

      <div className="shrink-0 bg-chat-canvas px-3 pt-2 pb-2.5 sm:px-4">
        {disconnected ? <p className="py-2 text-center text-xs font-medium text-slate-600">This WhatsApp number is disconnected. Chat history is read-only.</p>
          : <ChatComposer key={contact} ref={composer} phoneNumberId={connection.phoneNumberId} contact={contact} onSent={onSent} />}
      </div>
    </section>

    <Dialog open={Boolean(mediaPreview)} onOpenChange={open => { if (!open) setMediaPreview(null) }}>
      <DialogContent aria-describedby={undefined} className="h-[calc(100dvh-1rem)] max-w-[calc(100vw-1rem)] gap-0 overflow-hidden rounded-lg bg-slate-950 p-0 ring-white/10 sm:max-w-[calc(100vw-2rem)] [&_[data-slot=dialog-close]]:z-10 [&_[data-slot=dialog-close]]:bg-black/50 [&_[data-slot=dialog-close]]:text-white [&_[data-slot=dialog-close]]:hover:bg-black/70">
        <DialogTitle className="sr-only">{mediaPreview?.label || 'Media preview'}</DialogTitle>
        <div className="flex min-h-0 flex-1 items-center justify-center p-3 sm:p-6">
          {mediaPreview?.type === 'image' && <img src={mediaPreview.url} alt={mediaPreview.label} className="max-h-full max-w-full object-contain" />}
          {mediaPreview?.type === 'video' && <video src={mediaPreview.url} controls autoPlay className="max-h-full max-w-full bg-black" />}
        </div>
      </DialogContent>
    </Dialog>

    <CustomerProfilePanel onTypeChange={onTypeChange} open={profileOpen} onOpenChange={setProfileOpen} contact={contact} fallbackName={displayName} hideContactNumbers={hideContactNumbers} />

  </div>
}

function MessageStamp({ message, stacked }: { message: ChatMessage; stacked: boolean }) {
  const status = message.status || 'sent'
  const StatusIcon = status === 'failed' ? AlertCircle : status === 'delivered' || status === 'read' ? CheckCheck : Check
  return <span className={`flex items-center justify-end gap-1 whitespace-nowrap text-[11px] leading-4 ${stacked ? 'mt-1 px-1' : 'float-right mt-1 ml-2'} ${status === 'failed' ? 'text-red-700' : 'text-slate-600'}`}>
    <time>{formatMessageTime(message.timestamp)}</time>
    {message.direction === 'out' && <span className={status === 'read' ? 'text-teal' : undefined} title={message.error || status}>
      <StatusIcon aria-hidden="true" className="size-3.5" /><span className="sr-only">{status}</span>
    </span>}
  </span>
}

function MessageContent({ message, onPreview }: { message: ChatMessage; onPreview: (preview: MediaPreview) => void }) {
  if (!message.media) return message.text

  const url = `/api/whatsapp/media/${encodeURIComponent(message.phoneNumberId)}/${encodeURIComponent(message.media.id)}`
  const type = message.type || 'document'
  const caption = message.media.caption
  const label = caption || message.media.filename || `WhatsApp ${type}`

  return <>
    {(type === 'image' || type === 'sticker') && <button type="button" onClick={() => onPreview({ type: 'image', url, label })} aria-label={`Open ${label} in full view`} className="block cursor-zoom-in rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal">
      <img src={url} alt={label} loading="lazy" className={`${type === 'sticker' ? 'max-h-44 max-w-44 object-contain' : 'max-h-80 w-auto max-w-full rounded-lg object-contain'} bg-white/5`} />
    </button>}
    {type === 'video' && <button type="button" onClick={() => onPreview({ type: 'video', url, label })} aria-label={`Open ${label} in full view`} className="group relative block cursor-pointer overflow-hidden rounded-lg bg-black focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal">
      <video src={url} preload="metadata" className="max-h-80 max-w-full" />
      <span className="absolute inset-0 grid place-items-center bg-black/10 transition-colors group-hover:bg-black/20"><span className="grid size-11 place-items-center rounded-full bg-black/65 text-white shadow-lg"><Play className="ml-0.5 size-5 fill-current" /></span></span>
    </button>}
    {type === 'audio' && <audio src={url} controls preload="metadata" className="max-w-full" />}
    {type === 'document' && <a href={url} target="_blank" rel="noreferrer" className={`flex min-w-56 items-center gap-3 rounded-lg px-3 py-2.5 ${message.direction === 'out' ? 'bg-teal/5 hover:bg-teal/10' : 'bg-slate-50 hover:bg-slate-100'}`}>
      <span className={`grid size-9 shrink-0 place-items-center rounded-md ${message.direction === 'out' ? 'bg-teal/10 text-teal' : 'bg-white text-slate-500 shadow-sm'}`}><FileText className="size-4" /></span>
      <span className="min-w-0 flex-1"><span className="block truncate text-xs font-medium">{message.media.filename || 'WhatsApp document'}</span><span className="block truncate text-[10px] text-slate-600">{message.media.mimeType}</span></span>
      <Download className="size-4 shrink-0 opacity-70" />
    </a>}
    {!['image', 'sticker', 'video', 'audio', 'document'].includes(type) && <a href={url} target="_blank" rel="noreferrer" className="underline">Open media</a>}
    {caption && <p className="px-2 pb-1 pt-1.5">{caption}</p>}
  </>
}

function initials(value: string) {
  return value.replace('+', '').split(/\s+/).map(part => part[0]).slice(0, 2).join('').toUpperCase() || 'WA'
}

function formatMessageTime(timestamp: number) {
  return new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

