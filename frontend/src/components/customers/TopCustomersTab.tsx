import { useState } from 'react'
import { Download } from 'lucide-react'
import { Card } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/input'
import { DataTable } from '@/components/common/DataTable'
import { useLookups, useTopCustomers } from '@/hooks/queries'
import { formatPhone } from '@/lib/salesSettings'
import { exportExcel } from '@/lib/export'
import { formatDateTime, formatMoney } from '@/lib/utils'
import type { Store, TopCustomer, TopPeriod } from '@/types'

export const PERIOD_LABEL: Record<TopPeriod, string> = { '3m': '3 derniers mois', '6m': '6 derniers mois', '12m': '12 derniers mois', all: 'Depuis le début' }

/** Onglet « Meilleurs clients » : classement par montant net des retours sur la période. */
export function TopCustomersTab({ stores, onOpen }: { stores: Store[]; onOpen: (id: string) => void }) {
  const L = useLookups()
  const [period, setPeriod] = useState<TopPeriod>('12m')
  const [storeId, setStoreId] = useState('')
  const q = useTopCustomers({ period, store_id: storeId || undefined })
  const all = q.data ?? []
  // L'écran montre les 100 premiers ; l'export contient tout le classement.
  const list = all.slice(0, 100)
  const storeName = (id: string) => L.store.get(id)?.name ?? ''

  const exportList = () =>
    exportExcel('Meilleurs clients', [
      {
        name: 'Meilleurs clients',
        columns: [
          { header: 'Rang', value: (c: TopCustomer) => c.rank },
          { header: 'Nom', value: (c: TopCustomer) => c.name ?? '' },
          { header: 'Téléphone', value: (c: TopCustomer) => formatPhone(c.phone) },
          { header: `Achats (${PERIOD_LABEL[period]})`, value: (c: TopCustomer) => c.period_purchases },
          { header: 'Montant net (XOF)', value: (c: TopCustomer) => c.period_amount },
          { header: 'Panier moyen (XOF)', value: (c: TopCustomer) => c.basket },
          { header: 'Dernier achat', value: (c: TopCustomer) => (c.last_purchase_at ? formatDateTime(c.last_purchase_at) : '') },
          { header: 'Boutique', value: (c: TopCustomer) => storeName(c.store_id) },
        ],
        rows: all,
      },
    ])

  return (
    <Card>
      <DataTable
        data={list}
        loading={q.isLoading}
        rowKey={(c) => c.id}
        onRowClick={(c) => onOpen(c.id)}
        search={(c) => `${c.name ?? ''} ${c.phone} ${c.phone.slice(-8)}`}
        searchPlaceholder="Nom ou numéro…"
        toolbar={
          <>
            <Select value={period} onChange={(e) => setPeriod(e.target.value as TopPeriod)} className="w-auto" aria-label="Période">
              {(Object.keys(PERIOD_LABEL) as TopPeriod[]).map((p) => (
                <option key={p} value={p}>
                  {PERIOD_LABEL[p]}
                </option>
              ))}
            </Select>
            {stores.length > 1 && (
              <Select value={storeId} onChange={(e) => setStoreId(e.target.value)} className="w-auto" aria-label="Boutique de rattachement">
                <option value="">Toutes boutiques</option>
                {stores.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
            )}
            <Button variant="outline" size="sm" onClick={() => void exportList()} disabled={!list.length}>
              <Download /> Excel
            </Button>
          </>
        }
        columns={[
          { key: 'rank', header: '#', cell: (c) => <span className="font-semibold tabular">{c.rank}</span>, sort: (c) => c.rank },
          {
            key: 'name',
            header: 'Client',
            cell: (c) => (
              <div>
                <p className="font-medium">{c.name || <span className="text-muted-foreground">Sans nom</span>}</p>
                <p className="text-[11px] text-muted-foreground tabular">{formatPhone(c.phone)}</p>
              </div>
            ),
            sort: (c) => (c.name ?? '').toLowerCase(),
          },
          { key: 'n', header: 'Achats', cell: (c) => <span className="tabular">{c.period_purchases}</span>, sort: (c) => c.period_purchases },
          {
            key: 'amount',
            header: 'Montant net',
            headerClassName: 'text-right',
            className: 'text-right',
            cell: (c) => <span className="font-medium tabular">{formatMoney(c.period_amount)}</span>,
            sort: (c) => c.period_amount,
          },
          {
            key: 'basket',
            header: 'Panier moyen',
            headerClassName: 'text-right',
            className: 'text-right',
            cell: (c) => <span className="tabular">{formatMoney(c.basket)}</span>,
            sort: (c) => c.basket,
          },
          {
            key: 'last',
            header: 'Dernier achat',
            cell: (c) => (
              <div className="text-muted-foreground">
                <p>{c.last_purchase_at ? formatDateTime(c.last_purchase_at) : '—'}</p>
                {stores.length > 1 && <p className="text-[11px]">{storeName(c.store_id)}</p>}
              </div>
            ),
            sort: (c) => c.last_purchase_at ?? '',
          },
        ]}
        initialSort={{ key: 'rank', dir: 'asc' }}
        emptyTitle="Aucun achat sur la période"
        emptyDescription="Le classement se fait sur les ventes avec un numéro de client."
      />
    </Card>
  )
}
