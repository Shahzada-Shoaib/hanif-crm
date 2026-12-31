import { Crown, Gem, Heart, Shield, Star } from 'lucide-react'

const icons = {
  crown: [Crown, 'text-amber-600'],
  star: [Star, 'text-yellow-500'],
  gem: [Gem, 'text-sky-600'],
  heart: [Heart, 'text-rose-500'],
  shield: [Shield, 'text-teal'],
} as const
export type TypeBadge = { name: string; icon: string }

export function CustomerTypeIcon({ badge }: { badge?: TypeBadge }) {
  if (!badge?.icon) return null
  const [Icon, color] = icons[badge.icon as keyof typeof icons] ?? []
  return <span title={badge.name} className="inline-flex size-5 shrink-0 items-center justify-center align-middle">
    {Icon ? <Icon aria-label={badge.name} className={'size-[18px] fill-current/20 ' + color} /> :
      <img alt={badge.name} src={badge.icon} className="size-5 rounded object-contain" />}
  </span>
}

export function TypeIconOptions({ selected, choose }: { selected: string; choose: (icon: string) => void }) {
  return <div className="flex justify-between">
    {Object.keys(icons).map(key => <button type="button" key={key} aria-label={key} title={key}
      aria-pressed={selected === key} className="grid size-9 place-items-center rounded-lg border hover:bg-slate-50 aria-pressed:border-teal aria-pressed:bg-teal-50" onClick={() => choose(key)}>
      <CustomerTypeIcon badge={{ name: key, icon: key }} />
    </button>)}
  </div>
}
