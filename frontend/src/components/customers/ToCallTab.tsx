import { useState } from 'react'
import { Download, PhoneCall } from 'lucide-react'
import { Card } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Select } from '@/components/ui/input'
import { DataTable } from '@/components/common/DataTable'
import { ContactDialog } from './ContactDialog'
import { RelanceButtons } from './RelanceButtons'
import { useCustomersToCall, useLookups } from '@/hooks/queries'
import { useAuth } from '@/store/auth'
import { can } from '@/lib/permissions'
import { formatPhone } from '@/lib/salesSettings'
import { exportExcel } from '@/lib/export'
import { formatDate, formatMoney, formatNumber } from '@/lib/utils'
import { CONTACT_RESULT_LABEL, type ContactResult, type CustomerToCall, type Store, type ToCallStats } from '@/types'

const RESULT_VARIANT: Record<ContactResult, 'success' | 'warning' | 'neutral' | 'danger'> = {
  reached: 'success',
  no_answer: 'neutral',
  call_back: 'warning',
  do_not_call: 'danger',
}

const since = (days: number) => (days <= 0 ? 'aujourd’hui' : days === 1 ? 'il y a 1 jour' : `il y a ${days} jours`)
const lastCall = (c: CustomerToCall) =>
  c.last_contact
    ? `${CONTACT_RESULT_LABEL[c.last_contact.result]} · ${formatDate(c.last_contact.created_at)}${c.last_contact.user_name ? ` · ${c.last_contact.user_name}` : ''}`
    : ''

function StatsBar({ s }: { s: ToCallStats }) {
  const items = [
    ['À rappeler', formatNumber(s.callable)],
    ['Appels (30 j)', formatNumber(s.calls)],
    ['Clients joints', formatNumber(s.reached)],
    ['Revenus acheter', formatNumber(s.returned)],
    ['Achats des clients revenus', formatMoney(s.returned_amount)],
    ['Sans accord (non appelables)', formatNumber(s.lost_without_consent)],
  ]
  return (
    <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">
      {items.map(([label, value]) => (
        <div key={label} className="rounded-xl border bg-card px-3 py-2">
          <dt className="text-[11px] text-muted-foreground">{label}</dt>
          <dd className="font-semibold tabular">{value}</dd>
        </div>
      ))}
    </dl>
  )
}

/** Onglet « À rappeler » : clients qui ne reviennent plus, du plus urgent au moins urgent. */
export function ToCallTab({ stores, onOpen }: { stores: Store[]; onOpen: (id: string) => void }) {
  const user = useAuth((s) => s.user)!
  const L = useLookups()
  const [storeId, setStoreId] = useState('')
  const [calling, setCalling] = useState<CustomerToCall | null>(null)
  const q = useCustomersToCall({ store_id: storeId || undefined })
  const list = q.data?.customers ?? []
  const canCall = can(user, 'customers.contact')
  const storeName = (id: string) => L.store.get(id)?.name ?? ''

  const exportList = () =>
    exportExcel('Clients à rappeler', [
      {
        name: 'À rappeler',
        columns: [
          { header: 'Nom', value: (c: CustomerToCall) => c.name ?? '' },
          { header: 'Téléphone', value: (c: CustomerToCall) => formatPhone(c.phone) },
          { header: 'Jours sans achat', value: (c: CustomerToCall) => c.days_since },
          { header: 'Achats', value: (c: CustomerToCall) => c.purchases },
          { header: 'Total dépensé (XOF)', value: (c: CustomerToCall) => c.total_spent },
          { header: 'Dernier appel', value: lastCall },
          { header: 'Note', value: (c: CustomerToCall) => c.last_contact?.note ?? '' },
          { header: 'Boutique', value: (c: CustomerToCall) => storeName(c.store_id) },
        ],
        rows: list,
      },
    ])

  return (
    <div className="space-y-4">
      {q.data && <StatsBar s={q.data.stats} />}
      <Card>
        <DataTable
          data={list}
          loading={q.isLoading}
          rowKey={(c) => c.id}
          onRowClick={(c) => onOpen(c.id)}
          search={(c) => `${c.name ?? ''} ${c.phone} ${c.phone.slice(-8)}`}
          searchPlaceholder="Nom ou numéro…"
          pageSize={20}
          toolbar={
            <>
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
            {
              key: 'name',
              header: 'Client',
              cell: (c) => (
                <div>
                  <p className="font-medium">{c.name || <span className="text-muted-foreground">Sans nom</span>}</p>
                  <a href={`tel:+${c.phone}`} onClick={(e) => e.stopPropagation()} className="text-[11px] text-primary tabular hover:underline">
                    {formatPhone(c.phone)}
                  </a>
                </div>
              ),
            },
            {
              key: 'since',
              header: 'Dernier achat',
              cell: (c) => (
                <div className="text-muted-foreground">
                  <p>{since(c.days_since)}</p>
                  {stores.length > 1 && <p className="text-[11px]">{storeName(c.store_id)}</p>}
                </div>
              ),
            },
            {
              key: 'spent',
              header: 'Total dépensé',
              headerClassName: 'text-right',
              className: 'text-right',
              cell: (c) => (
                <div>
                  <p className="font-medium tabular">{formatMoney(c.total_spent)}</p>
                  <p className="text-[11px] text-muted-foreground">{c.purchases} achats</p>
                </div>
              ),
            },
            {
              key: 'call',
              header: 'Dernier appel',
              cell: (c) =>
                c.last_contact ? (
                  <div className="space-y-0.5">
                    <Badge variant={RESULT_VARIANT[c.last_contact.result]}>
                      {CONTACT_RESULT_LABEL[c.last_contact.result]}
                      {c.last_contact.call_back_on && ` · ${formatDate(c.last_contact.call_back_on)}`}
                    </Badge>
                    <p className="text-[11px] text-muted-foreground">
                      {formatDate(c.last_contact.created_at)}
                      {c.last_contact.user_name && ` · ${c.last_contact.user_name}`}
                    </p>
                  </div>
                ) : (
                  <span className="text-muted-foreground">—</span>
                ),
            },
            {
              key: 'message',
              header: 'Relancer',
              cell: (c) => (
                <div className="flex flex-wrap gap-1">
                  <RelanceButtons compact phone={c.phone} data={{ name: c.name, days: c.days_since, store: storeName(c.store_id), points: c.points }} />
                </div>
              ),
            },
            ...(canCall
              ? [
                  {
                    key: 'action',
                    header: '',
                    className: 'text-right',
                    cell: (c: CustomerToCall) => (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={(e) => {
                          e.stopPropagation()
                          setCalling(c)
                        }}
                      >
                        <PhoneCall /> Noter l’appel
                      </Button>
                    ),
                  },
                ]
              : []),
          ]}
          emptyTitle="Personne à rappeler"
          emptyDescription="Les clients avec 2 achats au moins et sans achat depuis le délai réglé apparaissent ici, s’ils ont accepté d’être recontactés."
        />
      </Card>
      {calling && <ContactDialog customer={calling} open={!!calling} onOpenChange={(v) => !v && setCalling(null)} />}
    </div>
  )
}
