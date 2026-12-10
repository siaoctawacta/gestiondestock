import { Undo2 } from 'lucide-react'
import { Card, CardContent } from '@/components/ui/card'
import { summarizeReturns } from '@/lib/analytics'
import { formatMoney } from '@/lib/utils'
import type { SaleReturn } from '@/types'

/** Chiffres des retours d'une période, à côté du CA et de la marge (rien s'il n'y a pas de retour). */
export function returnsFigures(returns: SaleReturn[], revenue: number, margin: number) {
  const r = summarizeReturns(returns)
  return { ...r, netRevenue: revenue - r.refunded, netMargin: margin - r.marginImpact }
}

export function ReturnsSummary({ returns, revenue, margin, title = 'Retours de la période' }: { returns: SaleReturn[]; revenue: number; margin: number; title?: string }) {
  const f = returnsFigures(returns, revenue, margin)
  if (!f.count) return null
  const cells: [string, string, string?][] = [
    [`Retours (${f.count})`, `−${formatMoney(f.refunded)}`, 'text-amber-700'],
    ['Pertes (non revendable)', formatMoney(f.losses)],
    ['CA net des retours', formatMoney(f.netRevenue)],
    ['Marge nette des retours (HT)', formatMoney(f.netMargin)],
  ]
  return (
    <Card>
      <CardContent className="p-4">
        <p className="mb-3 flex items-center gap-2 text-sm font-medium">
          <Undo2 className="size-4" /> {title}
        </p>
        <dl className="grid gap-3 text-sm sm:grid-cols-2 xl:grid-cols-4">
          {cells.map(([label, value, cls]) => (
            <div key={label} className="min-w-0">
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd className={`font-semibold tabular ${cls ?? ''}`}>{value}</dd>
            </div>
          ))}
        </dl>
      </CardContent>
    </Card>
  )
}
