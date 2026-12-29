import { Ban, CheckCircle2, EyeOff, UserRound } from 'lucide-react'
import type { Company, CurrentUser } from '@/types'
import { Button } from '@/components/ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import UserStatusBadge from './UserStatusBadge'

type Props = {
  actor: CurrentUser
  users: CurrentUser[]
  companies: Company[]
  busyUserId: string
  onStatusChange: (user: CurrentUser) => void
  onContactPrivacyChange: (user: CurrentUser) => void
}

export default function UsersTable({ actor, users, companies, busyUserId, onStatusChange, onContactPrivacyChange }: Props) {
  const companyNames = new Map(companies.map(company => [company.id, company.name]))
  return <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-[0_1px_2px_rgb(15_23_42/0.03)]">
    <Table>
      <TableHeader><TableRow className="bg-slate-50/80"><TableHead>Account</TableHead><TableHead>Access</TableHead><TableHead className="hidden md:table-cell">Company</TableHead><TableHead className="text-center">Contact privacy</TableHead><TableHead className="hidden text-right sm:table-cell">Created</TableHead><TableHead className="text-right">Status</TableHead></TableRow></TableHeader>
      <TableBody>{users.map(user => {
        const canManage = user.id !== actor.id && user.role === 'user'
        return <TableRow key={user.id}>
          <TableCell><div className="flex items-center gap-3"><span className="grid size-9 shrink-0 place-items-center rounded-lg bg-slate-100 text-slate-500"><UserRound className="size-4" /></span><span className="min-w-0"><span className="block truncate text-sm font-semibold text-navy">{user.displayName}</span><span className="block truncate font-mono text-[10px] text-slate-400">@{user.username}</span></span></div></TableCell>
          <TableCell><UserStatusBadge user={user} /></TableCell>
          <TableCell className="hidden text-xs text-slate-500 md:table-cell">{user.role === 'admin' ? 'All companies' : (user.companyIds || []).map(id => companyNames.get(id)).filter(Boolean).join(', ') || 'No access'}</TableCell>
          <TableCell className="text-center">{canManage ? <label className="inline-flex cursor-pointer items-center gap-2" title="Hide customer contact numbers"><span className="sr-only">Hide contact numbers for {user.displayName}</span><button type="button" role="switch" aria-checked={user.hideContactNumbers} disabled={busyUserId === user.id} onClick={() => onContactPrivacyChange(user)} className={`relative h-6 w-10 rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal/30 disabled:cursor-wait disabled:opacity-60 ${user.hideContactNumbers ? 'bg-teal' : 'bg-slate-200'}`}><span className={`absolute top-1 left-1 size-4 rounded-full bg-white shadow-sm transition-transform ${user.hideContactNumbers ? 'translate-x-4' : 'translate-x-0'}`} /></button><EyeOff className={`hidden size-3.5 sm:block ${user.hideContactNumbers ? 'text-teal' : 'text-slate-300'}`} /></label> : <span className="text-xs text-slate-300">—</span>}</TableCell>
          <TableCell className="hidden text-right font-mono text-[10px] text-slate-400 sm:table-cell">{new Date(user.createdAt).toLocaleDateString()}</TableCell>
          <TableCell className="text-right">{canManage && <Button type="button" size="sm" variant="ghost" disabled={busyUserId === user.id} onClick={() => onStatusChange(user)} className={user.status === 'active' ? 'text-red-600 hover:bg-red-50 hover:text-red-700' : 'text-teal hover:bg-teal/10 hover:text-teal'}>{user.status === 'active' ? <Ban /> : <CheckCircle2 />}{user.status === 'active' ? 'Disable' : 'Enable'}</Button>}</TableCell>
        </TableRow>
      })}</TableBody>
    </Table>
  </div>
}
