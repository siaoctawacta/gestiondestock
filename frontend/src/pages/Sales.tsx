import { returnedOnce } from '@/data/logic'
import { useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { format, subDays } from 'date-fns'
import { Check, Flag, Printer, Receipt, ScanLine, ShoppingBag, Undo2, Wallet } from 'lucide-react'
import { Card } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input, Select } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { PageHeader } from '@/components/common/PageHeader'
import { DataTable } from '@/components/common/DataTable'
import { StatCard } from '@/components/common/StatCard'
import { ExportMenu } from '@/components/common/ExportMenu'
import { PAYMENT_LABELS } from '@/components/common/badges'
import { formatPhone, maskPhone, providerLabel } from '@/lib/salesSettings'
import { can } from '@/lib/permissions'
import { useAction, useLookups, useReturnRequests, useReturns, useSales, useSalesReviewCount, useSalesSettings } from '@/hooks/queries'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { NoteDialog, ReviewBadges } from '@/components/sales/ReviewDialogs'
import { ReturnRequests } from '@/components/sales/ReturnRequests'
import { api } from '@/data'
import { ReturnDialog } from '@/components/sales/ReturnDialog'
import { useAuth } from '@/store/auth'
import { summarize } from '@/lib/analytics'
import { exportExcel, exportPdf, pdfMoney } from '@/lib/export'
import { generateReceiptPdf, generateReturnReceiptPdf } from '@/lib/receipt'
import { formatDateTime, formatMoney, formatNumber } from '@/lib/utils'
import { toast } from 'sonner'
import type { Sale } from '@/types'

export default function Sales() {
  const user = useAuth((s) => s.user)!
  const activeStoreId = useAuth((s) => s.activeStoreId)
  const [from, setFrom] = useState(format(subDays(new Date(), 6), 'yyyy-MM-dd'))
  const [to, setTo] = useState(format(new Date(), 'yyyy-MM-dd'))
  const [method, setMethod] = useState('')
  const [withReturns, setWithReturns] = useState(false)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [returning, setReturning] = useState(false)
  const [params, setParams] = useSearchParams()
  const validator = can(user, 'sales.validate')
  const returnValidator = can(user, 'returns.create')
  const requester = can(user, 'returns.request')
  // Onglet : liens des notifications (?review=pending|flagged, ?returns=pending|mine)
  const tab = params.get('returns') ? 'returns' : params.get('review') === 'pending' && validator ? 'pending' : params.get('review') === 'flagged' && validator ? 'flagged' : 'all'
  const setTab = (t: string) =>
    setParams(t === 'returns' ? { returns: returnValidator ? 'pending' : 'mine' } : t === 'all' ? {} : { review: t }, { replace: true })
  const [checked, setChecked] = useState<string[]>([])
  const [flagging, setFlagging] = useState<Sale | null>(null)
  const [ticketRef, setTicketRef] = useState('')
  const [looked, setLooked] = useState<Sale | null>(null)
  const L = useLookups()
  const { data: settings } = useSalesSettings()
  const reviewCount = useSalesReviewCount().data?.pending ?? 0
  const pendingReturns = useReturnRequests('pending', returnValidator).data?.filter((r) => !activeStoreId || r.store_id === activeStoreId).length ?? 0
  const review = tab === 'pending' || tab === 'flagged' ? tab : undefined
  // Ventes à valider ou signalées : toutes, sans limite de dates
  const q = useSales(review ? { review, store_id: activeStoreId ?? undefined } : { from, to, store_id: activeStoreId ?? undefined }, tab !== 'returns')
  const validate = useAction((ids: string[]) => api.validateSales(ids), {
    tables: ['sales'],
    success: (r) => `${r.validated} vente${r.validated > 1 ? 's' : ''} validée${r.validated > 1 ? 's' : ''}${r.skipped ? ` · ${r.skipped} ignorée${r.skipped > 1 ? 's' : ''} (déjà traitée${r.skipped > 1 ? 's' : ''})` : ''}`,
    onSuccess: () => setChecked([]),
  })
  const flag = useAction(({ id, note }: { id: string; note: string }) => api.flagSale(id, note), {
    tables: ['sales', 'notifications'],
    success: (s) => `Vente ${s.reference} signalée à la direction`,
    onSuccess: () => setFlagging(null),
  })
  const lookup = useAction((ref: string) => api.lookupSale(ref), {
    onSuccess: (s) => {
      if (s.status === 'refunded') return void toast.error(`Le ticket ${s.reference} est déjà entièrement remboursé.`)
      if (s.return_request_pending) return void toast.error('Une demande de retour est déjà en attente pour ce ticket.')
      setLooked(s)
      setTicketRef('')
    },
  })
  const sales = useMemo(
    () => (q.data ?? []).filter((s) => (!method || s.payments.some((p) => p.method === method)) && (!withReturns || (s.returns?.length ?? 0) > 0)),
    [q.data, method, withReturns],
  )
  const pendingIds = sales.filter((s) => s.review_status === 'pending').map((s) => s.id)
  const toggle = (id: string) => setChecked((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]))
  const selected = (q.data ?? []).find((s) => s.id === selectedId) ?? null
  const ticketReturns = useReturns({ sale_id: selectedId ?? undefined }, !!selected?.returns?.length).data ?? []
  const returnedTotal = sales.reduce((a, s) => a + (s.returned_amount ?? 0), 0)
  const k = summarize(sales)
  const seesCustomers = can(user, 'customers.view')
  const clientLabel = (s: Sale) => (s.customer ? s.customer.name || (seesCustomers ? formatPhone(s.customer.phone) : maskPhone(s.customer.phone)) : '')
  const refs = (s: Sale) => s.payments.map((p) => p.reference).filter(Boolean).join(', ')
  const cashierName = (id: string) => {
    const u = L.user.get(id)
    return u ? `${u.first_name} ${u.last_name}` : id === user.id ? `${user.first_name} ${user.last_name}` : '—'
  }
  const columns = [
    { header: 'Ticket', value: (s: Sale) => s.reference },
    { header: 'Date', value: (s: Sale) => formatDateTime(s.created_at) },
    { header: 'Boutique', value: (s: Sale) => L.store.get(s.store_id)?.name ?? '' },
    { header: 'Chargé(e) de vente', value: (s: Sale) => cashierName(s.cashier_id) },
    { header: 'Validation', value: (s: Sale) => (s.review_status === 'pending' ? 'À valider' : s.review_status === 'validated' ? 'Validée' : s.review_status === 'flagged' ? `Signalée : ${s.review_note ?? ''}` : '') },
    { header: 'Client', value: (s: Sale) => clientLabel(s) },
    ...(seesCustomers ? [{ header: 'Téléphone client', value: (s: Sale) => (s.customer ? formatPhone(s.customer.phone) : '') }] : []),
    { header: 'Articles', value: (s: Sale) => s.items.reduce((a, i) => a + i.quantity, 0), numeric: true },
    { header: 'Paiement', value: (s: Sale) => s.payments.map((p) => PAYMENT_LABELS[p.method]).join(', ') },
    { header: 'Réf. Mobile Money', value: (s: Sale) => refs(s) },
    { header: 'Remise', value: (s: Sale) => pdfMoney(s.discount_amount), numeric: true },
    { header: 'Points', value: (s: Sale) => pdfMoney(s.points_discount ?? 0), numeric: true },
    { header: 'Total TTC', value: (s: Sale) => pdfMoney(s.total), numeric: true },
    { header: 'Montant rendu', value: (s: Sale) => pdfMoney(s.returned_amount ?? 0), numeric: true },
  ]

  return (
    <div>
      <PageHeader
        title="Historique des ventes"
        description={user.role === 'cashier' ? 'Vos transactions encaissées' : 'Toutes les transactions de votre périmètre'}
        actions={
          <ExportMenu
            onPdf={() =>
              exportPdf('Journal des ventes', [{ name: 'Ventes', columns, rows: sales }], {
                subtitle: `Du ${from} au ${to}`,
                summary: [
                  ['CA TTC', pdfMoney(k.revenue)],
                  ['Transactions', String(k.count)],
                  ['Panier moyen', pdfMoney(k.basket)],
                  ['Remises', pdfMoney(k.discounts)],
                  ['Réductions par points', pdfMoney(k.pointsDiscounts)],
                  ['Rendu par les retours', pdfMoney(returnedTotal)],
                ],
              })
            }
            onExcel={() =>
              exportExcel('Journal des ventes', [
                {
                  name: 'Ventes',
                  columns: columns.map((c) =>
                    c.header === 'Total TTC'
                      ? { ...c, value: (s: Sale) => s.total }
                      : c.header === 'Remise'
                        ? { ...c, value: (s: Sale) => s.discount_amount }
                        : c.header === 'Points'
                          ? { ...c, value: (s: Sale) => s.points_discount ?? 0 }
                          : c.header === 'Montant rendu'
                            ? { ...c, value: (s: Sale) => s.returned_amount ?? 0 }
                            : c,
                  ),
                  rows: sales,
                },
                {
                  name: 'Lignes',
                  columns: [
                    { header: 'Ticket', value: (r: { s: Sale; i: Sale['items'][number]; returned: number }) => r.s.reference },
                    { header: 'Produit', value: (r) => r.i.product_name },
                    { header: 'Qté', value: (r) => r.i.quantity },
                    { header: 'PU TTC', value: (r) => r.i.unit_price },
                    { header: 'Total', value: (r) => r.i.line_total },
                    { header: 'Qté rendue', value: (r) => r.returned },
                  ],
                  // Quantité rendue (par produit) comptée une seule fois quand le produit a une ligne unité et une ligne carton
                  rows: sales.flatMap((s) => {
                    const returned = returnedOnce(s.items)
                    return s.items.map((i, n) => ({ s, i, returned: returned[n] }))
                  }),
                },
              ])
            }
          />
        }
      />
      {tab === 'all' && (
      <div className="mb-6 grid gap-4 sm:grid-cols-3">
        <StatCard
          label="CA TTC de la période"
          value={formatMoney(k.revenue)}
          icon={Wallet}
          hint={returnedTotal ? `dont ${formatMoney(returnedTotal)} rendus par des retours` : undefined}
          loading={q.isLoading}
        />
        <StatCard label="Transactions" value={formatNumber(k.count)} icon={Receipt} hint={`${formatNumber(k.units)} articles`} loading={q.isLoading} tone="success" />
        <StatCard label="Panier moyen" value={formatMoney(k.basket)} icon={ShoppingBag} loading={q.isLoading} />
      </div>
      )}
      {(validator || returnValidator || requester) && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <Tabs value={tab} onValueChange={setTab}>
            <TabsList>
              <TabsTrigger value="all">Toutes</TabsTrigger>
              {validator && <TabsTrigger value="pending">À valider{reviewCount ? ` (${reviewCount})` : ''}</TabsTrigger>}
              {validator && <TabsTrigger value="flagged">Signalées</TabsTrigger>}
              {returnValidator ? (
                <TabsTrigger value="returns">Retours à valider{pendingReturns ? ` (${pendingReturns})` : ''}</TabsTrigger>
              ) : (
                requester && <TabsTrigger value="returns">Mes demandes de retour</TabsTrigger>
              )}
            </TabsList>
          </Tabs>
          {requester && (
            <form
              className="flex items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault()
                if (ticketRef.trim()) lookup.mutate(ticketRef.trim())
              }}
            >
              <Input
                value={ticketRef}
                onChange={(e) => setTicketRef(e.target.value)}
                placeholder="N° de ticket (saisir ou scanner)"
                aria-label="N° de ticket"
                className="w-56"
              />
              <Button type="submit" variant="outline" size="sm" loading={lookup.isPending} disabled={!ticketRef.trim()}>
                <ScanLine /> Retour sur ce ticket
              </Button>
            </form>
          )}
        </div>
      )}
      {tab === 'returns' ? (
        <Card>
          <ReturnRequests storeId={activeStoreId ?? undefined} />
        </Card>
      ) : (
      <Card>
        <DataTable
          data={sales}
          loading={q.isLoading}
          rowKey={(s) => s.id}
          onRowClick={(s) => setSelectedId(s.id)}
          search={(s) =>
            `${s.reference} ${s.items.map((i) => i.product_name).join(' ')} ${cashierName(s.cashier_id)} ${s.customer?.name ?? ''} ${refs(s)} ${refs(s).toLowerCase()}${
              seesCustomers && s.customer ? ` ${s.customer.phone} ${s.customer.phone.slice(-8)}` : ''
            }`
          }
          searchPlaceholder={seesCustomers ? 'Ticket, produit, client, téléphone, réf. Mobile Money…' : 'Ticket, produit, client, réf. Mobile Money…'}
          toolbar={
            review ? (
              tab === 'pending' && (
                <Button size="sm" onClick={() => validate.mutate(checked)} disabled={!checked.length} loading={validate.isPending}>
                  <Check /> Valider la sélection{checked.length ? ` (${checked.length})` : ''}
                </Button>
              )
            ) : (
            <>
              <Input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} className="w-auto" />
              <span className="text-xs text-muted-foreground">→</span>
              <Input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} className="w-auto" />
              <Select value={method} onChange={(e) => setMethod(e.target.value)} className="w-40">
                <option value="">Tous paiements</option>
                {Object.entries(PAYMENT_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </Select>
              <Select value={withReturns ? 'returns' : ''} onChange={(e) => setWithReturns(e.target.value === 'returns')} className="w-40" aria-label="Retours">
                <option value="">Tous les tickets</option>
                <option value="returns">Avec retour</option>
              </Select>
            </>
            )
          }
          columns={[
            ...(tab === 'pending'
              ? [
                  {
                    key: 'check',
                    header: (
                      <input
                        type="checkbox"
                        aria-label="Tout sélectionner"
                        checked={pendingIds.length > 0 && pendingIds.every((id) => checked.includes(id))}
                        onChange={(e) => setChecked(e.target.checked ? pendingIds : [])}
                      />
                    ),
                    cell: (s: Sale) => (
                      <input type="checkbox" aria-label={`Sélectionner ${s.reference}`} checked={checked.includes(s.id)} onClick={(e) => e.stopPropagation()} onChange={() => toggle(s.id)} />
                    ),
                  },
                ]
              : []),
            {
              key: 'ref',
              header: 'Ticket',
              cell: (s) => (
                <div>
                  <p className="font-medium tabular">{s.reference}</p>
                  <p className="text-[11px] text-muted-foreground">{formatDateTime(s.created_at)}</p>
                  {s.status === 'refunded' ? (
                    <Badge variant="danger">Remboursée</Badge>
                  ) : (s.returns?.length ?? 0) > 0 ? (
                    <Badge variant="warning">Retour partiel</Badge>
                  ) : null}
                  <ReviewBadges sale={s} />
                </div>
              ),
              sort: (s) => s.created_at,
            },
            { key: 'store', header: 'Boutique', cell: (s) => <span className="text-muted-foreground">{L.store.get(s.store_id)?.name}</span> },
            { key: 'cashier', header: 'Chargé(e) de vente', cell: (s) => cashierName(s.cashier_id) },
            {
              key: 'client',
              header: 'Client',
              cell: (s) => (s.customer ? <span className="text-sm">{clientLabel(s)}</span> : <span className="text-muted-foreground">—</span>),
            },
            { key: 'items', header: 'Articles', cell: (s) => <span className="tabular">{s.items.reduce((a, i) => a + i.quantity, 0)}</span> },
            {
              key: 'pay',
              header: 'Paiement',
              cell: (s) => (
                <Badge variant="neutral">
                  {s.payments.map((p) => (p.provider ? providerLabel(p.provider, settings) : PAYMENT_LABELS[p.method])).join(' + ')}
                </Badge>
              ),
            },
            {
              key: 'total',
              header: 'Total',
              headerClassName: 'text-right',
              className: 'text-right',
              cell: (s) => (
                <div>
                  <p className="font-semibold tabular">{formatMoney(s.total)}</p>
                  {s.discount_amount > 0 && <p className="text-[11px] text-primary tabular">−{formatMoney(s.discount_amount)}</p>}
                  {(s.points_discount ?? 0) > 0 && <p className="text-[11px] text-primary tabular">−{formatMoney(s.points_discount ?? 0)} points</p>}
                  {(s.returned_amount ?? 0) > 0 && <p className="text-[11px] text-amber-700 tabular">rendu {formatMoney(s.returned_amount ?? 0)}</p>}
                </div>
              ),
              sort: (s) => s.total,
            },
            ...(tab === 'pending'
              ? [
                  {
                    key: 'review',
                    header: '',
                    cell: (s: Sale) => (
                      <div className="flex justify-end gap-1" onClick={(e) => e.stopPropagation()}>
                        <Button size="icon-sm" variant="outline" onClick={() => validate.mutate([s.id])} disabled={validate.isPending} aria-label={`Valider ${s.reference}`} title="Valider">
                          <Check />
                        </Button>
                        <Button size="icon-sm" variant="ghost" onClick={() => setFlagging(s)} aria-label={`Signaler ${s.reference}`} title="Signaler">
                          <Flag />
                        </Button>
                      </div>
                    ),
                  },
                ]
              : []),
          ]}
          initialSort={{ key: 'ref', dir: 'desc' }}
          emptyTitle={tab === 'pending' ? 'Aucune vente à valider' : tab === 'flagged' ? 'Aucune vente signalée' : 'Aucune vente sur la période'}
        />
      </Card>
      )}

      <Dialog open={!!selected && !returning} onOpenChange={(v) => !v && setSelectedId(null)}>
        {selected && (
          <DialogContent title={`Ticket ${selected.reference}`} description={`${formatDateTime(selected.created_at)} · ${L.store.get(selected.store_id)?.name}`}>
            {selected.customer && (
              <p className="mb-3 rounded-lg bg-muted/50 px-3 py-2 text-sm">
                Client : <span className="font-medium">{selected.customer.name || 'sans nom'}</span>
                <span className="text-muted-foreground"> · {seesCustomers ? formatPhone(selected.customer.phone) : maskPhone(selected.customer.phone)}</span>
                {(selected.points_earned ?? 0) > 0 && <span className="block text-xs text-muted-foreground">Points gagnés : {selected.points_earned}</span>}
              </p>
            )}
            <div className="space-y-2 text-sm">
              {selected.items.map((i, n, all) => (
                <div key={`${i.product_id}-${n}`} className="flex justify-between gap-3">
                  <span>
                    <span className="text-muted-foreground tabular">
                      {i.packs ? `${i.packs} carton${i.packs > 1 ? 's' : ''} ×${i.pack_size} = ${i.quantity}` : i.quantity} ×
                    </span>{' '}
                    {i.product_name}
                    {returnedOnce(all)[n] > 0 && <span className="text-xs text-amber-700"> · {returnedOnce(all)[n]} rendu{returnedOnce(all)[n] > 1 ? 's' : ''}</span>}
                  </span>
                  <span className="tabular">{formatMoney(i.line_total)}</span>
                </div>
              ))}
            </div>
            <dl className="mt-4 space-y-1 border-t pt-4 text-sm">
              <div className="flex justify-between text-muted-foreground">
                <dt>Sous-total</dt>
                <dd className="tabular">{formatMoney(selected.subtotal)}</dd>
              </div>
              {selected.discount_amount > 0 && (
                <div className="flex justify-between text-muted-foreground">
                  <dt>Remise</dt>
                  <dd className="tabular">−{formatMoney(selected.discount_amount)}</dd>
                </div>
              )}
              {(selected.points_discount ?? 0) > 0 && (
                <div className="flex justify-between text-muted-foreground">
                  <dt>Points utilisés ({selected.points_used})</dt>
                  <dd className="tabular">−{formatMoney(selected.points_discount ?? 0)}</dd>
                </div>
              )}
              <div className="flex justify-between text-muted-foreground">
                <dt>dont TVA</dt>
                <dd className="tabular">{formatMoney(selected.tax_amount)}</dd>
              </div>
              <div className="flex justify-between pt-1 text-base font-semibold">
                <dt>Total TTC</dt>
                <dd className="tabular">{formatMoney(selected.total)}</dd>
              </div>
              {selected.payments.map((p, i) => (
                <div key={i} className="flex justify-between text-xs text-muted-foreground">
                  <dt>
                    {PAYMENT_LABELS[p.method]}
                    {p.provider && ` · ${providerLabel(p.provider, settings)}`}
                    {p.reference && ` · réf. ${p.reference}`}
                  </dt>
                  <dd className="tabular">
                    {p.amount_received !== null ? `Reçu ${formatMoney(p.amount_received)} · Rendu ${formatMoney(p.change_given ?? 0)}` : formatMoney(p.amount)}
                  </dd>
                </div>
              ))}
            </dl>
            {(selected.returns?.length ?? 0) > 0 && (
              <div className="mt-4 space-y-2 border-t pt-4 text-sm">
                <p className="font-medium">Retours</p>
                {selected.returns!.map((r) => {
                  const full = ticketReturns.find((x) => x.id === r.id)
                  return (
                    <div key={r.id} className="flex items-center justify-between gap-2">
                      <span className="min-w-0">
                        <span className="font-medium tabular">{r.reference}</span>
                        <span className="block text-xs text-muted-foreground">
                          {formatDateTime(r.created_at)}
                          {r.user_name && ` · ${r.user_name}`}
                        </span>
                      </span>
                      <span className="flex items-center gap-1">
                        <span className="tabular text-amber-700">−{formatMoney(r.refund_amount)}</span>
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={`Réimprimer ${r.reference}`}
                          disabled={!full}
                          onClick={() => full && void generateReturnReceiptPdf(full, L.store.get(full.store_id))}
                        >
                          <Printer />
                        </Button>
                      </span>
                    </div>
                  )
                })}
              </div>
            )}
            {selected.review_status && (
              <div className="mt-4 flex flex-wrap items-center gap-2 border-t pt-4 text-sm">
                <ReviewBadges sale={{ ...selected, return_request_pending: false }} />
                {selected.review_status === 'flagged' && selected.review_note && <span className="text-xs text-muted-foreground">{selected.review_note}</span>}
                {validator && selected.review_status === 'pending' && (
                  <span className="ml-auto flex gap-2">
                    <Button size="sm" variant="success" onClick={() => validate.mutate([selected.id])} loading={validate.isPending}>
                      <Check /> Valider
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => setFlagging(selected)}>
                      <Flag /> Signaler
                    </Button>
                  </span>
                )}
              </div>
            )}
            {selected.return_request_pending && (
              <p className="mt-4 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">Une demande de retour attend la validation du responsable.</p>
            )}
            {(returnValidator || requester) && selected.status !== 'refunded' && !selected.return_request_pending && (
              <Button variant="outline" className="mt-5 w-full" onClick={() => setReturning(true)}>
                <Undo2 /> {returnValidator ? 'Retour de produits' : 'Demander un retour'}
              </Button>
            )}
            <Button
              variant="outline"
              className="mt-2 w-full"
              onClick={() => {
                const u = L.user.get(selected.cashier_id) ?? (selected.cashier_id === user.id ? user : undefined)
                void generateReceiptPdf(selected, L.store.get(selected.store_id), u, true, settings)
              }}
            >
              <Printer /> Réimprimer le ticket
            </Button>
          </DialogContent>
        )}
      </Dialog>
      {looked && (
        <ReturnDialog sale={looked} open onOpenChange={(v) => !v && setLooked(null)} />
      )}
      <NoteDialog
        open={!!flagging}
        title={`Signaler la vente ${flagging?.reference ?? ''}`}
        description="L’Admin Boutique et le Super Admin sont prévenus. La vente reste encaissée."
        label="Problème constaté"
        confirmLabel="Signaler"
        loading={flag.isPending}
        onConfirm={(note) => flagging && flag.mutate({ id: flagging.id, note })}
        onCancel={() => setFlagging(null)}
      />
      {selected && returning && (
        <ReturnDialog
          sale={selected}
          open
          onOpenChange={(v) => {
            if (!v) {
              setReturning(false)
              setSelectedId(null)
            }
          }}
        />
      )}
    </div>
  )
}
