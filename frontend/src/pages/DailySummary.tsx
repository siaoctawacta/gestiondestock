import { useMemo } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useQueries, useQuery } from '@tanstack/react-query'
import { addDays, format, parseISO, subDays } from 'date-fns'
import { fr } from 'date-fns/locale'
import {
  ArrowLeftRight,
  ChevronLeft,
  ChevronRight,
  PackageCheck,
  PackageMinus,
  PencilLine,
  PackageX,
  Percent,
  Receipt,
  ShoppingBag,
  TrendingUp,
  TriangleAlert,
  Wallet,
} from 'lucide-react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table'
import { PageHeader } from '@/components/common/PageHeader'
import { StatCard } from '@/components/common/StatCard'
import { ExportMenu } from '@/components/common/ExportMenu'
import { EmptyState } from '@/components/common/EmptyState'
import { ReportStatusBadge } from '@/components/common/badges'
import { useDailyReports, useDistributors, useInventory, useLookups, useMovements, useReturns, useSales, useStores } from '@/hooks/queries'
import { api } from '@/data'
import { useAuth } from '@/store/auth'
import { can, storeScope } from '@/lib/permissions'
import { buildDailySummary, PACE_DAYS, REORDER_DAYS, type StockLine } from '@/lib/dailySummary'
import { exportExcel, exportPdf, pdfMoney, type ExportSheet } from '@/lib/export'
import { cn, formatMoney, formatNumber, formatPct } from '@/lib/utils'

const today = () => format(new Date(), 'yyyy-MM-dd')

function Delta({ value, label }: { value: number; label: string }) {
  return (
    <span className="whitespace-nowrap">
      <b className={value >= 0 ? 'text-emerald-600' : 'text-red-600'}>
        {value >= 0 ? '+' : '−'}
        {formatPct(Math.abs(value), 0)}
      </b>{' '}
      <span className="text-muted-foreground">{label}</span>
    </span>
  )
}

function StockList({ title, lines, tone, empty }: { title: string; lines: StockLine[]; tone: 'danger' | 'warning'; empty: string }) {
  return (
    <Card className={cn('min-w-0', tone === 'danger' ? 'border-red-500/30' : 'border-amber-500/30')}>
      <CardHeader className="pb-2">
        <CardTitle className={cn('flex items-center gap-2 text-base', tone === 'danger' ? 'text-red-600' : 'text-amber-600')}>
          {tone === 'danger' ? <PackageX className="size-4" /> : <TriangleAlert className="size-4" />}
          {title} : {lines.length}
        </CardTitle>
      </CardHeader>
      <CardContent>
        {lines.length ? (
          <ul className="max-h-64 space-y-1.5 overflow-y-auto text-sm scrollbar-thin">
            {lines.map((l) => (
              <li key={`${l.store_id}-${l.product_id}`} className="flex justify-between gap-3">
                <span className="min-w-0 truncate">
                  {l.name} <span className="text-muted-foreground">· {l.store}</span>
                </span>
                <span className="shrink-0 tabular-nums text-muted-foreground">
                  {l.quantity} / {l.min}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">{empty}</p>
        )}
      </CardContent>
    </Card>
  )
}

export default function DailySummary() {
  const [params, setParams] = useSearchParams()
  const date = /^\d{4}-\d{2}-\d{2}$/.test(params.get('date') ?? '') ? params.get('date')! : today()
  const setDate = (d: string) => setParams(d === today() ? {} : { date: d })

  const user = useAuth((s) => s.user)
  const activeStoreId = useAuth((s) => s.activeStoreId)
  const L = useLookups()
  const stores = useStores()
  const sales = useSales({ from: format(subDays(parseISO(date), PACE_DAYS + 7), 'yyyy-MM-dd'), to: date })
  const returns = useReturns({ from: format(subDays(parseISO(date), 7), 'yyyy-MM-dd'), to: date })
  const inventory = useInventory()
  const movements = useMovements()
  const reports = useDailyReports()
  const transfers = useQuery({
    queryKey: ['transfers', user?.id],
    queryFn: api.listTransfers,
    enabled: can(user, 'transfers.view'),
  })

  const withDistributors = can(user, 'distributors.view') && api.mode !== 'supabase'
  const distributorList = useDistributors(withDistributors)
  const distributorDetails = useQueries({
    queries: (distributorList.data ?? []).map((d) => ({ queryKey: ['distributors', 'detail', d.id], queryFn: () => api.getDistributor(d.id) })),
  })
  const detailsReady = withDistributors && !!distributorList.data && distributorDetails.every((q) => q.data)
  const distributors = detailsReady ? distributorDetails.map((q) => q.data!) : undefined

  const scope = storeScope(user)
  const storeIds = activeStoreId ? [activeStoreId] : scope
  const loading = sales.isLoading || inventory.isLoading || stores.isLoading

  const s = useMemo(
    () =>
      buildDailySummary({
        date,
        stores: stores.data ?? [],
        products: L.product,
        sales: sales.data ?? [],
        inventory: inventory.data ?? [],
        movements: movements.data ?? [],
        transfers: transfers.data ?? [],
        reports: reports.data ?? [],
        returns: returns.data ?? [],
        storeIds,
        distributors,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [date, stores.data, L.product, sales.data, returns.data, inventory.data, movements.data, transfers.data, reports.data, storeIds, detailsReady, distributorDetails.map((q) => q.dataUpdatedAt).join()],
  )

  const label = format(parseISO(date), 'EEEE d MMMM yyyy', { locale: fr })
  const scopeLabel = s.stores.length === 1 ? s.stores[0].store.name : s.stores.length ? 'Toutes les boutiques' : ''
  const userName = (id: string) => {
    const u = L.user.get(id)
    return u ? `${u.first_name} ${u.last_name}` : 'Vendeur'
  }
  const k = s.total

  const sheets: ExportSheet<any>[] = [ // eslint-disable-line @typescript-eslint/no-explicit-any
    {
      name: 'Par boutique',
      rows: s.stores,
      columns: [
        { header: 'Boutique', value: (r: (typeof s.stores)[number]) => r.store.name },
        { header: 'CA TTC', value: (r: (typeof s.stores)[number]) => pdfMoney(r.revenue), numeric: true },
        { header: 'Ventes', value: (r: (typeof s.stores)[number]) => r.count, numeric: true },
        { header: 'Articles', value: (r: (typeof s.stores)[number]) => r.units, numeric: true },
        { header: 'Marge HT', value: (r: (typeof s.stores)[number]) => pdfMoney(r.margin), numeric: true },
        { header: 'Retours', value: (r: (typeof s.stores)[number]) => pdfMoney(r.returns.refunded), numeric: true },
        { header: 'Pertes (non revendable)', value: (r: (typeof s.stores)[number]) => pdfMoney(r.returns.losses), numeric: true },
        { header: 'CA net des retours', value: (r: (typeof s.stores)[number]) => pdfMoney(r.returns.netRevenue), numeric: true },
        { header: 'Marge nette des retours HT', value: (r: (typeof s.stores)[number]) => pdfMoney(r.returns.netMargin), numeric: true },
        { header: 'Espèces nettes', value: (r: (typeof s.stores)[number]) => pdfMoney(r.returns.cashNet), numeric: true },
        { header: 'Ruptures', value: (r: (typeof s.stores)[number]) => r.out, numeric: true },
        { header: 'Stocks faibles', value: (r: (typeof s.stores)[number]) => r.low, numeric: true },
      ],
    },
    {
      name: 'Meilleures ventes',
      rows: s.topProducts,
      columns: [
        { header: 'Produit', value: (r: (typeof s.topProducts)[number]) => r.name },
        { header: 'Quantité', value: (r: (typeof s.topProducts)[number]) => r.quantity, numeric: true },
        { header: 'CA TTC', value: (r: (typeof s.topProducts)[number]) => pdfMoney(r.revenue), numeric: true },
      ],
    },
    {
      name: 'A reapprovisionner',
      rows: s.reorder,
      columns: [
        { header: 'Produit', value: (r: (typeof s.reorder)[number]) => r.name },
        { header: 'Boutique', value: (r: (typeof s.reorder)[number]) => r.store },
        { header: 'Stock', value: (r: (typeof s.reorder)[number]) => r.quantity, numeric: true },
        { header: 'Ventes / jour', value: (r: (typeof s.reorder)[number]) => r.perDay.toFixed(1), numeric: true },
        { header: 'Couverture (j)', value: (r: (typeof s.reorder)[number]) => r.coverDays.toFixed(1), numeric: true },
        { header: 'À commander', value: (r: (typeof s.reorder)[number]) => r.suggested, numeric: true },
      ],
    },
    {
      name: 'Ruptures et stocks faibles',
      rows: [...s.stock.out, ...s.stock.low],
      columns: [
        { header: 'Produit', value: (r: StockLine) => r.name },
        { header: 'Boutique', value: (r: StockLine) => r.store },
        { header: 'Stock', value: (r: StockLine) => r.quantity, numeric: true },
        { header: 'Seuil', value: (r: StockLine) => r.min, numeric: true },
      ],
    },
  ]
  const title = `Bilan du ${format(parseISO(date), 'dd/MM/yyyy')}`

  return (
    <div>
      <PageHeader
        title="Bilan du jour"
        description={`${label.charAt(0).toUpperCase()}${label.slice(1)} · ${scopeLabel}`}
        actions={
          <>
            <Button variant="outline" size="icon" aria-label="Jour précédent" onClick={() => setDate(format(subDays(parseISO(date), 1), 'yyyy-MM-dd'))}>
              <ChevronLeft />
            </Button>
            <Input type="date" value={date} max={today()} onChange={(e) => e.target.value && setDate(e.target.value)} className="w-auto" />
            <Button
              variant="outline"
              size="icon"
              aria-label="Jour suivant"
              disabled={date >= today()}
              onClick={() => setDate(format(addDays(parseISO(date), 1), 'yyyy-MM-dd'))}
            >
              <ChevronRight />
            </Button>
            <ExportMenu
              onPdf={() =>
                exportPdf(title, sheets, {
                  subtitle: `${label} · ${scopeLabel}`,
                  summary: [
                    ['CA TTC', pdfMoney(k.revenue)],
                    ['Ventes', formatNumber(k.count)],
                    ['Articles vendus', formatNumber(k.units)],
                    ['Marge brute HT', pdfMoney(k.margin)],
                  ],
                })
              }
              onExcel={() => exportExcel(title, sheets)}
            />
          </>
        }
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Chiffre d'affaires TTC" value={formatMoney(k.revenue)} icon={Wallet} delta={s.previous.revenue ? s.deltaPrevious : null} hint="vs veille" loading={loading} />
        <StatCard label="Ventes" value={`${formatNumber(k.count)} tickets`} icon={Receipt} hint={`Panier moyen ${formatMoney(k.basket)}`} loading={loading} />
        <StatCard label="Articles vendus" value={formatNumber(k.units)} icon={ShoppingBag} hint={[k.discounts ? `Remises ${formatMoney(k.discounts)}` : '', k.pointsDiscounts ? `Points ${formatMoney(k.pointsDiscounts)}` : ''].filter(Boolean).join(' · ') || undefined} loading={loading} />
        <StatCard label="Marge brute HT" value={formatMoney(k.margin)} icon={Percent} tone="success" hint={`Taux de marge ${formatPct(k.marginRate)}`} loading={loading} />
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-3">
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <TrendingUp className="size-4" /> Comparaison
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <div className="flex justify-between gap-3">
              <span>Veille : {formatMoney(s.previous.revenue)}</span>
              <Delta value={s.deltaPrevious} label="" />
            </div>
            <div className="flex justify-between gap-3">
              <span>Même jour, semaine dernière : {formatMoney(s.lastWeek.revenue)}</span>
              <Delta value={s.deltaLastWeek} label="" />
            </div>
            <div className="border-t pt-3">
              <p className="mb-2 text-xs font-medium text-muted-foreground">Encaissements</p>
              {s.payments.map((p) => (
                <div key={p.key} className="flex justify-between">
                  <span>{p.name}</span>
                  <span className="tabular-nums">{formatMoney(p.value)}</span>
                </div>
              ))}
            </div>
            {s.returns.count > 0 && (
              <div className="border-t pt-3">
                <p className="mb-2 text-xs font-medium text-muted-foreground">Retours du jour</p>
                <div className="flex justify-between gap-3">
                  <span>Retours ({s.returns.count})</span>
                  <span className="tabular-nums text-amber-700">−{formatMoney(s.returns.refunded)}</span>
                </div>
                {s.returns.losses > 0 && (
                  <div className="flex justify-between gap-3">
                    <span>Pertes (non revendable)</span>
                    <span className="tabular-nums">{formatMoney(s.returns.losses)}</span>
                  </div>
                )}
                <div className="flex justify-between gap-3">
                  <span>CA net des retours</span>
                  <span className="tabular-nums">{formatMoney(s.returns.netRevenue)}</span>
                </div>
                <div className="flex justify-between gap-3">
                  <span>Marge nette des retours (HT)</span>
                  <span className="tabular-nums">{formatMoney(s.returns.netMargin)}</span>
                </div>
                <div className="flex justify-between gap-3">
                  <span>Espèces nettes</span>
                  <span className="tabular-nums">{formatMoney(s.returns.cashNet)}</span>
                </div>
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="min-w-0 lg:col-span-2">
          <CardHeader>
            <CardTitle className="text-base">Par boutique</CardTitle>
            <CardDescription>Ventes, stock et déclaration de caisse de la journée</CardDescription>
          </CardHeader>
          <CardContent className="overflow-x-auto p-0">
            <Table>
              <THead>
                <TR className="hover:bg-transparent">
                  <TH>Boutique</TH>
                  <TH className="text-right">CA TTC</TH>
                  <TH className="text-right">Ventes</TH>
                  <TH className="hidden text-right sm:table-cell">Articles</TH>
                  <TH className="hidden text-right md:table-cell">Ruptures</TH>
                  <TH>Déclaration</TH>
                </TR>
              </THead>
              <TBody>
                {s.stores.map((r) => (
                  <TR key={r.store.id}>
                    <TD className="font-medium">{r.store.name}</TD>
                    <TD className="text-right tabular-nums">{formatMoney(r.revenue)}</TD>
                    <TD className="text-right tabular-nums">{r.count}</TD>
                    <TD className="hidden text-right tabular-nums sm:table-cell">{r.units}</TD>
                    <TD className={cn('hidden text-right tabular-nums md:table-cell', r.out > 0 && 'font-semibold text-red-600')}>{r.out}</TD>
                    <TD>
                      {r.report ? (
                        <span className="inline-flex items-center gap-2">
                          <ReportStatusBadge status={r.report.status} />
                          {r.report.status !== 'draft' && <span className="text-xs tabular-nums text-muted-foreground">{formatPct(r.report.variance_pct)}</span>}
                        </span>
                      ) : (
                        <span className="text-xs font-medium text-amber-600">Non saisie</span>
                      )}
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </CardContent>
        </Card>
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle className="text-base">Meilleures ventes du jour</CardTitle>
          </CardHeader>
          <CardContent className="overflow-x-auto p-0">
            {s.topProducts.length ? (
              <Table>
                <THead>
                  <TR className="hover:bg-transparent">
                    <TH>Produit</TH>
                    <TH className="text-right">Qté</TH>
                    <TH className="text-right">CA TTC</TH>
                  </TR>
                </THead>
                <TBody>
                  {s.topProducts.map((p) => (
                    <TR key={p.product_id}>
                      <TD>{p.name}</TD>
                      <TD className="text-right tabular-nums">{p.quantity}</TD>
                      <TD className="text-right tabular-nums">{formatMoney(p.revenue)}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            ) : (
              <EmptyState icon={Receipt} title="Aucune vente ce jour-là" />
            )}
          </CardContent>
        </Card>
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle className="text-base">Vendeurs</CardTitle>
          </CardHeader>
          <CardContent className="overflow-x-auto p-0">
            {s.cashiers.length ? (
              <Table>
                <THead>
                  <TR className="hover:bg-transparent">
                    <TH>Vendeur</TH>
                    <TH className="text-right">Ventes</TH>
                    <TH className="hidden text-right sm:table-cell">Articles</TH>
                    <TH className="text-right">CA TTC</TH>
                  </TR>
                </THead>
                <TBody>
                  {s.cashiers.map((c) => (
                    <TR key={c.cashier_id}>
                      <TD>{userName(c.cashier_id)}</TD>
                      <TD className="text-right tabular-nums">{c.count}</TD>
                      <TD className="hidden text-right tabular-nums sm:table-cell">{c.units}</TD>
                      <TD className="text-right tabular-nums">{formatMoney(c.revenue)}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            ) : (
              <EmptyState icon={Receipt} title="Aucune vente ce jour-là" />
            )}
          </CardContent>
        </Card>
      </div>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle className="text-base">À réapprovisionner en priorité</CardTitle>
          <CardDescription>
            Stock qui couvre moins de {REORDER_DAYS} jours de ventes, au rythme des {PACE_DAYS} derniers jours. Quantité conseillée : de quoi tenir 14 jours.
          </CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto p-0">
          {s.reorder.length ? (
            <Table>
              <THead>
                <TR className="hover:bg-transparent">
                  <TH>Produit</TH>
                  <TH className="hidden md:table-cell">Boutique</TH>
                  <TH className="text-right">Stock</TH>
                  <TH className="hidden text-right sm:table-cell">Ventes / jour</TH>
                  <TH className="hidden text-right sm:table-cell">Couverture</TH>
                  <TH className="text-right">À commander</TH>
                </TR>
              </THead>
              <TBody>
                {s.reorder.map((r) => (
                  <TR key={`${r.store_id}-${r.product_id}`}>
                    <TD>
                      {r.name}
                      <span className="block text-xs text-muted-foreground md:hidden">{r.store}</span>
                    </TD>
                    <TD className="hidden text-muted-foreground md:table-cell">{r.store}</TD>
                    <TD className={cn('text-right tabular-nums', r.quantity <= 0 && 'font-semibold text-red-600')}>{r.quantity}</TD>
                    <TD className="hidden text-right tabular-nums sm:table-cell">{r.perDay.toLocaleString('fr-FR', { maximumFractionDigits: 1 })}</TD>
                    <TD className="hidden text-right tabular-nums sm:table-cell">{r.coverDays.toLocaleString('fr-FR', { maximumFractionDigits: 1 })} j</TD>
                    <TD className="text-right font-semibold tabular-nums">{r.suggested}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          ) : (
            <EmptyState icon={PackageCheck} title="Aucun produit à réapprovisionner en urgence" />
          )}
        </CardContent>
      </Card>

      <div className="mt-6 grid gap-6 lg:grid-cols-3">
        <StockList title="Ruptures" lines={s.stock.out} tone="danger" empty="Aucune rupture." />
        <StockList title="Stocks faibles" lines={s.stock.low} tone="warning" empty="Aucun stock sous son seuil." />
        <Card className="min-w-0">
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Mouvements de la journée</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2.5 text-sm">
            <p className="flex items-center gap-2">
              <PackageCheck className="size-4 text-emerald-600" /> Arrivages : <b>{s.arrivals.units}</b> unité(s) en {s.arrivals.lines} réception(s)
            </p>
            <p className="flex items-center gap-2">
              <ArrowLeftRight className="size-4 text-sky-600" /> Transferts reçus : <b>{s.transfers.received}</b> · en transit : <b>{s.transfers.inTransit}</b>
            </p>
            <p className="flex items-center gap-2">
              <PackageMinus className="size-4 text-amber-600" /> Sorties par ajustement (casse, perte…) : <b>{s.losses}</b>
            </p>
            {s.corrections.count > 0 && (
              <p className="flex items-center gap-2">
                <PencilLine className="size-4 text-amber-600" /> Corrections de stock : <b>{s.corrections.count}</b> (+{s.corrections.plus} / −
                {s.corrections.minus} unités)
              </p>
            )}
            <p className="border-t pt-2.5 text-muted-foreground">
              Valeur du stock (prix d'achat HT) : <b className="text-foreground">{formatMoney(s.stock.value)}</b>
            </p>
            <div className="flex flex-wrap gap-2 pt-1">
              <Button asChild variant="outline" size="sm">
                <Link to="/inventory?filter=alert">Voir les stocks</Link>
              </Button>
              <Button asChild variant="outline" size="sm">
                <Link to="/reports">Rapports détaillés</Link>
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>

      {(s.warehouse || s.distributors) && (
        <div className="mt-6 grid gap-6 lg:grid-cols-2">
          {s.warehouse && (
            <Card className="min-w-0">
              <CardHeader className="pb-2">
                <CardTitle className="text-base">Magasin central</CardTitle>
                <CardDescription>Stock de réserve, hors ventes des boutiques</CardDescription>
              </CardHeader>
              <CardContent className="space-y-2.5 text-sm">
                <p>
                  Valeur du stock (prix d'achat HT) : <b>{formatMoney(s.warehouse.value)}</b>
                </p>
                <p>
                  Livraisons du jour : <b>{s.warehouse.arrivals_units}</b> unité(s) en {s.warehouse.arrivals_lines} réception(s)
                </p>
                <p>
                  Ruptures : <b>{s.warehouse.out_count}</b> · stocks faibles : <b>{s.warehouse.low_count}</b>
                </p>
                <Button asChild variant="outline" size="sm">
                  <Link to="/warehouse">Ouvrir le magasin</Link>
                </Button>
              </CardContent>
            </Card>
          )}
          {s.distributors && (
            <Card className="min-w-0">
              <CardHeader className="pb-2">
                <CardTitle className="text-base">Distributeurs</CardTitle>
                <CardDescription>Dépôt-vente : argent rapporté ce jour, à part du chiffre d’affaires des boutiques</CardDescription>
              </CardHeader>
              <CardContent className="space-y-2.5 text-sm">
                <p>
                  Versé aujourd’hui : <b>{formatMoney(s.distributors.paid)}</b> ({s.distributors.paid_count} versement(s) · espèces{' '}
                  {formatMoney(s.distributors.by_method.cash)} · mobile money {formatMoney(s.distributors.by_method.mobile_money)})
                </p>
                {s.distributors.by_user.length > 0 && (
                  <p className="text-muted-foreground">
                    Encaissé par : {s.distributors.by_user.map((u) => `${u.name} ${formatMoney(u.amount)}`).join(' · ')}
                  </p>
                )}
                <p>
                  Ventes déclarées du jour : <b>{formatMoney(s.distributors.declared_due)}</b>
                </p>
                <p>
                  Reste dû par l’ensemble des distributeurs : <b>{formatMoney(s.distributors.total_balance)}</b> · marchandise en main :{' '}
                  <b>{formatMoney(s.distributors.held_value)}</b>
                </p>
              </CardContent>
            </Card>
          )}
        </div>
      )}
    </div>
  )
}
