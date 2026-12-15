import { useCallback, useEffect, useImperativeHandle, useRef, useState, type FormEvent, type Ref } from 'react'
import { LoaderCircle, Mic, Paperclip, SendHorizontal, Smile, Square, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { api } from '@/services/api'
import type { ChatMessage } from '@/types'

const attachmentTypes = '.jpg,.jpeg,.png,.webp,.mp4,.3gp,.aac,.amr,.mp3,.m4a,.ogg,.txt,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx'
const recordingTypes = ['audio/ogg;codecs=opus', 'audio/webm;codecs=opus', 'audio/mp4']
const emojis = ['😀', '😊', '😂', '😍', '🙂', '🙌', '👍', '👋', '🙏', '❤️', '🎉', '✅', '👀', '✨', '🤝', '🙂‍↔️']
const MAX_TEXT = 4096
const MAX_RECORDING_MS = 180_000

type PendingMedia = { file: File; voice: boolean }
export type ChatComposerHandle = { cancelRecording: () => void }

export default function ChatComposer({ phoneNumberId, contact, onSent, ref }: {
  phoneNumberId: string
  contact: string
  onSent: (message: ChatMessage) => void
  ref?: Ref<ChatComposerHandle>
}) {
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const [pending, setPending] = useState<PendingMedia | null>(null)
  const [capture, setCapture] = useState<'idle' | 'starting' | 'recording'>('idle')
  const replyInput = useRef<HTMLInputElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const recorder = useRef<MediaRecorder | null>(null)
  const recordingRequest = useRef(0)
  const recordingTimer = useRef<number | undefined>(undefined)
  const sendingRef = useRef(false)

  const releaseMicrophone = useCallback(() => {
    window.clearTimeout(recordingTimer.current)
    const active = recorder.current
    if (!active) return
    active.ondataavailable = active.onstop = active.onerror = null
    if (active.state !== 'inactive') active.stop()
    active.stream.getTracks().forEach(track => track.stop())
    recorder.current = null
  }, [])

  useEffect(() => () => {
    recordingRequest.current += 1
    releaseMicrophone()
  }, [releaseMicrophone])

  function chooseFile(file?: File) {
    if (!file) return
    const limit = /\.(jpe?g|png|webp)$/i.test(file.name) ? 5 : 16
    if (!file.size || file.size > limit * 1024 * 1024) {
      setError(`Choose a non-empty file up to ${limit} MB.`)
      return
    }
    setPending({ file, voice: false })
    setError('')
  }

  function insertEmoji(emoji: string) {
    const input = replyInput.current
    const start = input?.selectionStart ?? draft.length
    const end = input?.selectionEnd ?? start
    const next = draft.slice(0, start) + emoji + draft.slice(end)
    if (next.length > MAX_TEXT) return
    setDraft(next)
    requestAnimationFrame(() => {
      input?.focus()
      input?.setSelectionRange(start + emoji.length, start + emoji.length)
    })
  }

  async function startRecording() {
    if (capture !== 'idle' || sendingRef.current) return
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setError('Microphone recording needs an HTTPS connection and a supported browser.')
      return
    }
    const mimeType = recordingTypes.find(type => MediaRecorder.isTypeSupported(type))
    if (!mimeType) {
      setError('This browser cannot record a supported audio format.')
      return
    }

    setError('')
    setCapture('starting')
    const requestId = ++recordingRequest.current
    let stream: MediaStream | undefined
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } })
      if (recordingRequest.current !== requestId) {
        stream.getTracks().forEach(track => track.stop())
        return
      }
      const active = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 32_000 })
      recorder.current = active
      const chunks: Blob[] = []
      active.ondataavailable = event => { if (event.data.size) chunks.push(event.data) }
      active.onstop = () => {
        const type = active.mimeType || mimeType
        const extension = type.startsWith('audio/ogg') ? 'ogg' : type.startsWith('audio/mp4') ? 'm4a' : 'webm'
        const file = new File(chunks, `voice-message.${extension}`, { type })
        releaseMicrophone()
        setCapture('idle')
        if (file.size) setPending({ file, voice: true })
        else setError('No audio was recorded. Try again.')
      }
      active.onerror = () => {
        releaseMicrophone()
        setCapture('idle')
        setError('Recording stopped. Check your microphone and try again.')
      }
      active.start()
      setCapture('recording')
      recordingTimer.current = window.setTimeout(() => {
        if (active.state === 'recording') active.stop()
      }, MAX_RECORDING_MS)
    } catch {
      stream?.getTracks().forEach(track => track.stop())
      if (recordingRequest.current === requestId) {
        releaseMicrophone()
        setCapture('idle')
        setError('Could not access the microphone. Check your browser permissions and try again.')
      }
    }
  }

  const cancelRecording = useCallback(() => {
    recordingRequest.current += 1
    releaseMicrophone()
    setCapture('idle')
  }, [releaseMicrophone])

  useImperativeHandle(ref, () => ({ cancelRecording }), [cancelRecording])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const text = draft.trim()
    if ((!text && !pending) || sendingRef.current || capture !== 'idle') return
    sendingRef.current = true
    setSending(true)
    setError('')
    try {
      let result: { message: ChatMessage }
      if (pending) {
        const body = new FormData()
        body.append('phoneNumberId', phoneNumberId)
        body.append('to', contact)
        body.append('file', pending.file)
        if (pending.voice) body.append('voice', 'true')
        result = await api('/api/whatsapp/send-media', { method: 'POST', body })
        setPending(null)
      } else {
        result = await api('/api/whatsapp/send', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phoneNumberId, to: contact, text }) })
        setDraft('')
      }
      onSent(result.message)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not send message.')
    } finally {
      sendingRef.current = false
      setSending(false)
    }
  }

  return <>
    {error && <p role="alert" className="mb-2 text-xs font-medium text-red-700">{error}</p>}
    {pending && <div className="mb-2 flex min-w-0 items-center gap-2 rounded-xl border border-border bg-white px-3 py-2">
      {pending.voice ? <VoicePreview file={pending.file} /> : <><Paperclip className="size-4 shrink-0 text-primary" /><span className="min-w-0 flex-1 truncate text-sm" title={pending.file.name}>{pending.file.name}</span></>}
      <Button type="button" variant="ghost" size="icon-sm" disabled={sending} onClick={() => { setPending(null); setError('') }} aria-label="Remove attachment"><X /></Button>
    </div>}
    <form className="flex min-h-14 items-center gap-0.5 rounded-[1.4rem] border border-[#ded8cc] bg-white px-1.5 py-1 shadow-xs sm:gap-1 sm:px-2" onSubmit={submit}>
      <input ref={fileInput} type="file" accept={attachmentTypes} hidden onChange={event => { chooseFile(event.target.files?.[0]); event.target.value = '' }} />
      {capture !== 'idle' ? <>
        <Button type="button" variant="ghost" size="icon" className="rounded-full" onClick={cancelRecording} aria-label="Cancel recording"><X /></Button>
        <span role="status" className="min-w-0 flex-1 text-sm font-medium text-muted-foreground"><span className="mr-2 inline-block size-2 rounded-full bg-red-500" />{capture === 'recording' ? 'Recording voice note' : 'Waiting for microphone…'}</span>
        <Button type="button" size="icon" className="size-10 rounded-full" disabled={capture !== 'recording'} onClick={() => { if (recorder.current?.state === 'recording') recorder.current.stop() }} aria-label="Stop recording"><Square /></Button>
      </> : <>
        <Button type="button" variant="ghost" size="icon" className="rounded-full text-muted-foreground" disabled={sending} onClick={() => fileInput.current?.click()} aria-label="Attach a file"><Paperclip className="size-[18px]" /></Button>
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild><Button type="button" variant="ghost" size="icon" className="rounded-full text-muted-foreground" disabled={sending || !!pending} aria-label="Choose emoji"><Smile className="size-[18px]" /></Button></DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="start" className="grid w-auto grid-cols-4 gap-1 p-2">
            {emojis.map(emoji => <DropdownMenuItem key={emoji} className="size-9 justify-center p-0 text-lg" onSelect={() => insertEmoji(emoji)}>{emoji}</DropdownMenuItem>)}
          </DropdownMenuContent>
        </DropdownMenu>
        <Input ref={replyInput} aria-label="Reply" value={pending ? '' : draft} onChange={event => setDraft(event.target.value)} disabled={sending || !!pending} maxLength={MAX_TEXT} placeholder={pending ? 'Ready to send' : 'Write a message…'} className="h-10 min-w-0 flex-1 rounded-xl border-transparent bg-white px-2 shadow-none disabled:bg-white sm:px-3" />
        {draft.trim() || pending ? <Button size="icon" disabled={sending} className="size-10 rounded-full" aria-label="Send message">{sending ? <LoaderCircle className="animate-spin" /> : <SendHorizontal />}</Button>
          : <Button type="button" variant="ghost" size="icon" className="size-10 rounded-full text-primary" onClick={() => void startRecording()} aria-label="Record voice message"><Mic className="size-[18px]" /></Button>}
      </>}
    </form>
  </>
}

function VoicePreview({ file }: { file: File }) {
  const player = useRef<HTMLAudioElement>(null)
  useEffect(() => {
    const audio = player.current
    const url = URL.createObjectURL(file)
    if (audio) audio.src = url
    return () => URL.revokeObjectURL(url)
  }, [file])

  return <audio ref={player} controls aria-label="Preview voice message" className="h-10 min-w-0 flex-1" />
}
