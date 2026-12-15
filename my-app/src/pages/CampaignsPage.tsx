import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { FileText, Megaphone, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { api } from '@/services/api'
import type { Bootstrap, Connection } from '@/types'
import Templates from '@/components/campaigns/Templates'
import Broadcasts from '@/components/campaigns/Broadcasts'
import { BroadcastHistory } from '@/components/campaigns/BroadcastHistory'
import { campaignApi, errorText, fieldClass, panelClass, type MetaTemplate } from '@/components/campaigns/shared'

type CampaignTab = 'templates' | 'broadcasts'
const campaignTabs = [['broadcasts', 'Broadcasts', Megaphone], ['templates', 'Templates', FileText]] as const

export default function CampaignsPage({ data }: { data: Bootstrap }) {
  const numbers = data.connections.filter(item => item.status !== 'disconnected')
  const [phoneId, setPhoneId] = useState('')
  const [tab, setTab] = useState<CampaignTab>('broadcasts')
  const sender = numbers.find(item => item.phoneNumberId === phoneId) ?? numbers[0]

  return <div className="mx-auto w-full max-w-[100rem] p-4 sm:px-6 sm:pb-7">
    {sender ? <SenderCampaigns key={sender.phoneNumberId} sender={sender} tab={tab} setTab={setTab} senderPicker={
      <div className="flex min-w-0 flex-wrap items-center justify-end gap-x-2 gap-y-1">
        <label className="block w-56 max-w-full min-w-0">
          <span className="sr-only">WhatsApp sender</span>
          <select className={cn(fieldClass, 'h-8 px-2')} value={sender.phoneNumberId} onChange={event => setPhoneId(event.target.value)}>
            {numbers.map(number => {
              const company = data.companies.find(item => item.id === number.companyId)
              return <option key={number.phoneNumberId} value={number.phoneNumberId}>{company?.name || number.verifiedName} · {number.displayPhone}</option>
            })}
          </select>
        </label>
        <span className="min-w-0 text-xs text-slate-500">WA ID: <span className="font-mono break-all">{sender.wabaId}</span></span>
      </div>
    } /> : <CampaignWorkspace tab="broadcasts" onTabChange={setTab} templatesDisabled>
      <section className={`${panelClass} p-5 text-center`}>
        <p className="font-semibold text-navy">Connect a WhatsApp number to get started</p>
        <a href="/onboard-whatsapp" className="mt-2 inline-block text-sm font-medium text-trust underline">Open WhatsApp setup</a>
      </section>
      <BroadcastHistory />
    </CampaignWorkspace>}
  </div>
}

function CampaignWorkspace({ tab, onTabChange, controls, children, templatesDisabled = false }: {
  tab: CampaignTab; onTabChange: (tab: CampaignTab) => void; controls?: ReactNode; children: ReactNode; templatesDisabled?: boolean
}) {
  return <div className="min-w-0 space-y-3">
    <div className="flex flex-wrap items-end gap-x-3 gap-y-1 border-b border-slate-200">
      <nav aria-label="Campaign sections" className="flex min-w-0 flex-wrap gap-1">
        {campaignTabs.map(([key, label, Icon]) => <button key={key} type="button" aria-pressed={tab === key}
          disabled={templatesDisabled && key === 'templates'} onClick={() => onTabChange(key)}
          className={cn('flex items-center gap-2 border-b-2 px-2 py-2 text-left text-sm font-semibold outline-none transition-colors focus-visible:ring-2 focus-visible:ring-trust/40 disabled:opacity-45',
            tab === key ? 'border-teal text-teal' : 'border-transparent text-slate-600 enabled:hover:bg-slate-50 enabled:hover:text-navy')}>
          <Icon aria-hidden="true" className="size-4 shrink-0" />{label}
        </button>)}
      </nav>
      {controls && <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-x-2 gap-y-1 py-1">{controls}</div>}
    </div>
    <div className="min-w-0 space-y-3">{children}</div>
  </div>
}

function SenderCampaigns({ sender, tab, setTab, senderPicker }: {
  sender: Connection; tab: CampaignTab; setTab: (tab: CampaignTab) => void; senderPicker: ReactNode
}) {
  const [templates, setTemplates] = useState<MetaTemplate[]>([])
  const [selection, setSelection] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const activeRequest = useRef<AbortController | null>(null)

  const refresh = useCallback(async () => {
    activeRequest.current?.abort()
    const controller = new AbortController()
    activeRequest.current = controller
    setLoading(true)
    setError('')
    try {
      const result = await api<{ templates: MetaTemplate[] }>(
        `${campaignApi}/templates?phoneNumberId=${encodeURIComponent(sender.phoneNumberId)}`, { signal: controller.signal },
      )
      if (!controller.signal.aborted) setTemplates(result.templates)
    } catch (cause) {
      if (!controller.signal.aborted) setError(errorText(cause))
    } finally {
      if (!controller.signal.aborted) setLoading(false)
    }
  }, [sender.phoneNumberId])

  useEffect(() => {
    const stream = new EventSource(`/api/whatsapp/stream?phoneNumberId=${encodeURIComponent(sender.phoneNumberId)}`)
    let pending: number | undefined
    function scheduleRefresh() {
      window.clearTimeout(pending)
      pending = window.setTimeout(() => void refresh(), 100)
    }

    scheduleRefresh()
    // Reconnects also fetch any changes that happened while the stream was offline.
    stream.onopen = scheduleRefresh
    stream.addEventListener('template_status_update', scheduleRefresh)
    return () => {
      stream.close()
      window.clearTimeout(pending)
      activeRequest.current?.abort()
    }
  }, [refresh, sender.phoneNumberId])

  return <CampaignWorkspace tab={tab} onTabChange={key => { setSelection(''); setTab(key) }} controls={<>
    {senderPicker}
    <Button variant="ghost" size="icon-sm" aria-label="Refresh templates" title="Refresh templates" disabled={loading} onClick={() => void refresh()}>
      <RefreshCw className={loading ? 'animate-spin' : undefined} />
    </Button>
  </>}>
    {error && <p role="alert" className="rounded-md bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}
    {tab === 'templates' ? <Templates sender={sender} templates={templates} loading={loading && !templates.length}
      onChange={() => void refresh()} onUse={id => { setSelection(id); setTab('broadcasts') }} />
      : <Broadcasts sender={sender} templates={templates} initialTemplate={selection} />}
  </CampaignWorkspace>
}
