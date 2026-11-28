import { useCallback, useEffect, useRef, useState } from 'react'
import { FileText, Megaphone, RefreshCw } from 'lucide-react'
import PageHeader from '@/components/layout/PageHeader'
import { Button } from '@/components/ui/button'
import { api } from '@/services/api'
import type { Bootstrap, Connection } from '@/types'
import Templates from '@/components/campaigns/Templates'
import Broadcasts, { BroadcastHistory } from '@/components/campaigns/Broadcasts'
import { campaignApi, errorText, fieldClass, panelClass, type MetaTemplate } from '@/components/campaigns/shared'

type CampaignTab = 'templates' | 'broadcasts'

export default function CampaignsPage({ data }: { data: Bootstrap }) {
  const numbers = data.connections.filter(item => item.status !== 'disconnected')
  const [phoneId, setPhoneId] = useState('')
  const [tab, setTab] = useState<CampaignTab>('templates')
  const sender = numbers.find(item => item.phoneNumberId === phoneId) ?? numbers[0]

  return <div className="mx-auto w-full max-w-7xl space-y-5 p-4 sm:p-7">
    <PageHeader title="Campaigns" description="Manage WhatsApp templates and send broadcasts from a spreadsheet." />
    {sender ? <>
      <div className="flex flex-wrap items-end gap-3">
        <label className="block w-full max-w-sm text-xs font-semibold text-navy">
          WhatsApp sender
          <select className={`${fieldClass} mt-1.5`} value={sender.phoneNumberId} onChange={event => setPhoneId(event.target.value)}>
            {numbers.map(number => {
              const company = data.companies.find(item => item.id === number.companyId)
              return <option key={number.phoneNumberId} value={number.phoneNumberId}>{company?.name || number.verifiedName} · {number.displayPhone}</option>
            })}
          </select>
        </label>
        <span className="pb-2.5 text-xs text-slate-500">WhatsApp account <span className="font-mono">{sender.wabaId}</span></span>
      </div>
      <SenderCampaigns key={sender.phoneNumberId} sender={sender} tab={tab} setTab={setTab} />
    </> : <><section className={`${panelClass} p-8 text-center`}>
      <p className="font-semibold text-navy">Connect a WhatsApp number to get started</p>
      <a href="/onboard-whatsapp" className="mt-2 inline-block text-sm font-medium text-trust underline">Open WhatsApp setup</a>
    </section><BroadcastHistory /></>}
  </div>
}

function SenderCampaigns({ sender, tab, setTab }: { sender: Connection; tab: CampaignTab; setTab: (tab: CampaignTab) => void }) {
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
    const start = window.setTimeout(() => void refresh(), 0)
    const interval = window.setInterval(() => {
      if (!document.hidden) void refresh()
    }, 30000)
    return () => {
      clearTimeout(start)
      clearInterval(interval)
      activeRequest.current?.abort()
    }
  }, [refresh])

  return <>
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200">
      <div className="flex gap-4">
        {([['templates', 'Templates', FileText], ['broadcasts', 'Broadcasts', Megaphone]] as const).map(([key, label, Icon]) =>
          <button key={key} type="button" aria-pressed={tab === key} onClick={() => setTab(key)}
            className={`flex items-center gap-2 border-b-2 px-2 py-3 text-sm font-semibold outline-none focus-visible:ring-2 focus-visible:ring-trust/40 ${tab === key ? 'border-trust text-navy' : 'border-transparent text-slate-500 hover:text-navy'}`}>
            <Icon className="size-4" />{label}
          </button>)}
      </div>
      <Button variant="ghost" size="sm" disabled={loading} onClick={() => void refresh()}>
        <RefreshCw className={loading ? 'animate-spin' : undefined} /> Refresh templates
      </Button>
    </div>
    {error && <p role="alert" className="rounded-md bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}
    {tab === 'templates' ? <Templates sender={sender} templates={templates} loading={loading && !templates.length}
      onChange={() => void refresh()} onUse={id => { setSelection(id); setTab('broadcasts') }} />
      : <Broadcasts sender={sender} templates={templates} initialTemplate={selection} />}
  </>
}
