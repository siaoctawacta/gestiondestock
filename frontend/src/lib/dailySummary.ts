import { format, parseISO, subDays } from 'date-fns'
import type { DailyReport, DistributorDetail, InventoryItem, Product, Sale, SaleReturn, StockMovement, Store, Transfer } from '@/types'
import { isWarehouse, shopsOnly } from '@/lib/utils'
import { byCashier, byPaymentMethod, delta, effectiveMin, isCounted, localDay, summarize, summarizeReturns, topProducts } from '@/lib/analytics'

/**
 * Bilan d'une journée : mêmes règles que le bilan envoyé chaque soir par l'API
 * (backend/app/Services/DailySummaryService.php).
 */
export const REORDER_DAYS = 7
export const PACE_DAYS = 30

export interface DailySummaryInput {
  date: string // yyyy-MM-dd
  stores: Store[]
  products: Map<string, Product>
  /** Ventes couvrant au moins les PACE_DAYS jours précédant `date`. */
  sales: Sale[]
  inventory: InventoryItem[]
  movements: StockMovement[]
  transfers: Transfer[]
  reports: DailyReport[]
  /** Retours (lus par leur date de retour) ; absents = aucun retour. */
  returns?: SaleReturn[]
  /** Fiches distributeurs (opérations et marchandise en main) ; absentes = pas de rubrique Distributeurs. */
  distributors?: DistributorDetail[]
  /** Boutiques couvertes (null = toutes celles fournies). */
  storeIds?: string[] | null
}

export interface StockLine {
  store_id: string
  store: string
  product_id: string
  name: string
  quantity: number
  min: number
}

export interface ReorderLine extends StockLine {
  perDay: number
  coverDays: number
  suggested: number
}

/** Magasin central : valeur au prix d'achat, ruptures, stocks faibles, livraisons du jour ; null hors périmètre. */
function warehouseBlock(input: DailySummaryInput, ids: Set<string>) {
  if (!ids.size) return null
  const rows = input.inventory.filter((i) => ids.has(i.store_id) && input.products.get(i.product_id)?.is_active)
  const entries = input.movements.filter((m) => ids.has(m.store_id) && m.type === 'entry' && localDay(m.created_at) === input.date)
  return {
    value: Math.round(rows.reduce((a, i) => a + Math.max(0, i.quantity) * (input.products.get(i.product_id)?.purchase_price ?? 0), 0)),
    out_count: rows.filter((i) => i.quantity <= 0).length,
    low_count: rows.filter((i) => i.quantity > 0 && i.quantity <= effectiveMin(i, input.products.get(i.product_id)!)).length,
    arrivals_units: entries.reduce((a, m) => a + m.quantity, 0),
    arrivals_lines: entries.length,
  }
}

/** Distributeurs des magasins couverts : versements du jour (hors CA des boutiques), ventes déclarées, reste dû, en main. */
function distributorsBlock(input: DailySummaryInput, ids: Set<string>) {
  if (!ids.size || !input.distributors) return null
  const ops = input.distributors.flatMap((d) => d.operations).filter((o) => !o.cancelled_at && ids.has(o.warehouse_id))
  const today = ops.filter((o) => localDay(o.created_at) === input.date)
  const paid = today.filter((o) => o.amount_paid > 0)
  const byUser = new Map<string, number>()
  paid.forEach((o) => byUser.set(o.created_by_name ?? '—', (byUser.get(o.created_by_name ?? '—') ?? 0) + o.amount_paid))
  const sum = (list: typeof ops, f: (o: (typeof ops)[number]) => number) => Math.round(list.reduce((a, o) => a + f(o), 0))
  return {
    paid: sum(paid, (o) => o.amount_paid),
    paid_count: paid.length,
    by_method: { cash: sum(paid.filter((o) => o.payment_method === 'cash'), (o) => o.amount_paid), mobile_money: sum(paid.filter((o) => o.payment_method === 'mobile_money'), (o) => o.amount_paid) },
    by_user: [...byUser].map(([name, amount]) => ({ name, amount: Math.round(amount) })).sort((a, b) => b.amount - a.amount),
    declared_due: sum(today, (o) => o.amount_due),
    // Solde de chaque fiche (calculé par le serveur sur tout l'historique, l'historique renvoyé pouvant être tronqué)
    total_balance: Math.round(input.distributors.reduce((a, d) => a + d.distributor.balance, 0)),
    held_value: Math.round(input.distributors.flatMap((d) => d.stock).filter((s) => ids.has(s.warehouse_id)).reduce((a, s) => a + s.quantity * s.unit_net_price, 0)),
  }
}

export function buildDailySummary(input: DailySummaryInput) {
  const { date, products } = input
  const covered = input.stores.filter((s) => !s.deleted_at && (!input.storeIds || input.storeIds.includes(s.id)))
  // Ventes, déclarations, ruptures et réassort : boutiques seulement ; le magasin central a sa propre rubrique
  const stores = shopsOnly(covered)
  const warehouseIds = new Set(covered.filter(isWarehouse).map((s) => s.id))
  const ids = new Set(stores.map((s) => s.id))
  const storeName = new Map(stores.map((s) => [s.id, s.name]))
  const completed = input.sales.filter((s) => isCounted(s) && ids.has(s.store_id))
  const onDay = (d: string) => completed.filter((s) => localDay(s.created_at) === d)

  const day = parseISO(date)
  const sales = onDay(date)
  const total = summarize(sales)
  const previous = summarize(onDay(format(subDays(day, 1), 'yyyy-MM-dd')))
  const lastWeek = summarize(onDay(format(subDays(day, 7), 'yyyy-MM-dd')))

  // Stock actuel (produits actifs)
  const lines: StockLine[] = input.inventory
    .filter((i) => ids.has(i.store_id) && products.get(i.product_id)?.is_active)
    .map((i) => {
      const p = products.get(i.product_id)!
      return { store_id: i.store_id, store: storeName.get(i.store_id) ?? '', product_id: i.product_id, name: p.name, quantity: i.quantity, min: effectiveMin(i, p) }
    })
    .sort((a, b) => a.quantity - b.quantity || a.name.localeCompare(b.name))
  const out = lines.filter((l) => l.quantity <= 0)
  const low = lines.filter((l) => l.quantity > 0 && l.quantity <= l.min)
  const stockValue = input.inventory
    .filter((i) => ids.has(i.store_id) && products.get(i.product_id)?.is_active)
    .reduce((a, i) => a + Math.max(0, i.quantity) * (products.get(i.product_id)?.purchase_price ?? 0), 0)

  // Rythme de vente sur PACE_DAYS jours → produits à réapprovisionner
  const from = format(subDays(day, PACE_DAYS - 1), 'yyyy-MM-dd')
  const sold = new Map<string, number>()
  completed
    .filter((s) => {
      const d = localDay(s.created_at)
      return d >= from && d <= date
    })
    .forEach((s) => s.items.forEach((i) => sold.set(`${s.store_id}|${i.product_id}`, (sold.get(`${s.store_id}|${i.product_id}`) ?? 0) + i.quantity)))
  const reorder: ReorderLine[] = lines
    .flatMap((l) => {
      const q = sold.get(`${l.store_id}|${l.product_id}`) ?? 0
      if (!q) return []
      const perDay = q / PACE_DAYS
      const coverDays = Math.max(0, l.quantity) / perDay
      return coverDays < REORDER_DAYS ? [{ ...l, perDay, coverDays, suggested: Math.max(0, Math.ceil(perDay * 14 - l.quantity)) }] : []
    })
    .sort((a, b) => a.coverDays - b.coverDays)
    .slice(0, 10)

  const dayMoves = input.movements.filter((m) => ids.has(m.store_id) && localDay(m.created_at) === date)
  const entries = dayMoves.filter((m) => m.type === 'entry')
  const fixes = dayMoves.filter((m) => m.type === 'correction')
  const reportsOfDay = new Map(input.reports.filter((r) => r.report_date.slice(0, 10) === date).map((r) => [r.store_id, r]))

  // Retours du jour : ils comptent le jour où ils sont faits, pas celui de la vente
  const dayReturns = (input.returns ?? []).filter((r) => ids.has(r.store_id) && localDay(r.created_at) === date)
  const payments = byPaymentMethod(sales)
  const returnsOf = (list: SaleReturn[], revenue: number, margin: number, cash: number) => {
    const r = summarizeReturns(list)
    return { ...r, netRevenue: revenue - r.refunded, netMargin: margin - r.marginImpact, cashNet: cash - r.refunded }
  }
  const cash = (list: Sale[]) => byPaymentMethod(list).find((p) => p.key === 'cash')?.value ?? 0

  const perStore = stores.map((st) => ({
    store: st,
    ...summarize(sales.filter((s) => s.store_id === st.id)),
    returns: (() => {
      const own = sales.filter((s) => s.store_id === st.id)
      const k = summarize(own)
      return returnsOf(dayReturns.filter((r) => r.store_id === st.id), k.revenue, k.margin, cash(own))
    })(),
    out: out.filter((l) => l.store_id === st.id).length,
    low: low.filter((l) => l.store_id === st.id).length,
    report: reportsOfDay.get(st.id) ?? null,
  }))

  return {
    date,
    stores: perStore,
    total,
    previous,
    lastWeek,
    deltaPrevious: delta(total.revenue, previous.revenue),
    deltaLastWeek: delta(total.revenue, lastWeek.revenue),
    payments,
    returns: returnsOf(dayReturns, total.revenue, total.margin, cash(sales)),
    topProducts: topProducts(sales, 5),
    cashiers: byCashier(sales).slice(0, 5),
    stock: { value: stockValue, out, low },
    reorder,
    arrivals: { units: entries.reduce((a, m) => a + m.quantity, 0), lines: entries.length },
    losses: -dayMoves.filter((m) => m.type === 'adjustment' && m.quantity < 0).reduce((a, m) => a + m.quantity, 0),
    // Corrections d'erreurs de saisie faites ce jour-là, à part des arrivages
    corrections: {
      count: new Set(fixes.map((m) => m.correction_id ?? m.id)).size,
      plus: fixes.filter((m) => m.quantity > 0).reduce((a, m) => a + m.quantity, 0),
      minus: -fixes.filter((m) => m.quantity < 0).reduce((a, m) => a + m.quantity, 0),
    },
    warehouse: warehouseBlock(input, warehouseIds),
    distributors: distributorsBlock(input, warehouseIds),
    transfers: {
      received: input.transfers.filter((t) => t.status === 'received' && ids.has(t.dest_store_id) && t.received_at && localDay(t.received_at) === date).length,
      inTransit: input.transfers.filter((t) => t.status === 'in_transit' && (ids.has(t.dest_store_id) || ids.has(t.source_store_id))).length,
    },
  }
}

export type DailySummary = ReturnType<typeof buildDailySummary>

const fmt = (v: number) => `${new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 }).format(Math.round(v)).replace(/ | /g, ' ')} XOF`

/** Texte court de la notification (identique à DailySummaryService::headline()). */
export function summaryHeadline(s: DailySummary) {
  const pct = Math.round(Math.abs(s.deltaPrevious))
  const parts = [
    `CA ${fmt(s.total.revenue)}${s.previous.revenue > 0 ? ` (${s.deltaPrevious >= 0 ? '+' : '−'}${pct} % vs veille)` : ''}`,
    `${s.total.count} vente(s)`,
    `${s.total.units} article(s) vendu(s)`,
    `marge ${fmt(s.total.margin)}`,
    `${s.stock.out.length} rupture(s)`,
    `${s.stock.low.length} stock(s) faible(s)`,
  ]
  if (s.reorder.length) parts.push(`${s.reorder.length} produit(s) à réapprovisionner`)
  return `${parts.join(' · ')}.`
}

/** Date (yyyy-MM-dd) d'une notification de bilan, lue dans son titre « Bilan du 09/12/2026 … ». */
export function summaryDateFromTitle(title: string, fallbackIso: string) {
  const m = /(\d{2})\/(\d{2})\/(\d{4})/.exec(title)
  return m ? `${m[3]}-${m[2]}-${m[1]}` : localDay(fallbackIso)
}
