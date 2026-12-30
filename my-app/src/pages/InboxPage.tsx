import { useLocation } from 'react-router-dom'
import { MessageSquareText } from 'lucide-react'
import NumberInbox from '@/components/inbox/NumberInbox'
import type { Bootstrap } from '@/types'

type Props = { data: Bootstrap; phoneNumberId: string }

export default function InboxPage({ data, phoneNumberId }: Props) {
  const { state, key } = useLocation()
  const initialContact = state?.inbox === phoneNumberId && /^[1-9]\d{6,14}$/.test(state.reminderContact) ? state.reminderContact : ''
  const connection = data.connections.find(item => item.phoneNumberId === phoneNumberId)

  return <div className="flex h-[calc(100dvh-4rem)] min-h-0 w-full flex-col overflow-hidden">
    <section className="flex min-h-0 flex-1 overflow-hidden bg-card">
      {connection
        ? <NumberInbox key={connection.phoneNumberId + key} initialContact={initialContact} connection={connection} hideContactNumbers={data.user.hideContactNumbers} />
        : <div className="flex min-h-0 flex-1 items-center justify-center p-10 text-center"><div><span className="mx-auto grid size-12 place-items-center rounded-xl bg-accent text-accent-foreground"><MessageSquareText className="size-5" /></span><p className="mt-3 text-sm font-semibold text-navy">No WhatsApp number available</p><p className="mt-1 text-xs text-slate-500">Choose another company or connect a number in WhatsApp setup.</p></div></div>}
    </section>
  </div>
}
