import type { CartLine, Product, Sale, SaleItem } from '@/types'

export interface SaleTotals {
  items: SaleItem[]
  subtotal: number
  discount_amount: number
  points_discount: number
  tax_amount: number
  total: number
}

/**
 * Calcule les totaux d'une vente. Les prix de vente sont TTC.
 * La remise est répartie au prorata sur les lignes pour calculer la TVA exacte.
 */
export function computeSaleTotals(
  lines: CartLine[],
  products: Map<string, Product> | Record<string, Product>,
  discountAmount: number,
  pointsDiscount = 0,
): SaleTotals {
  const get = (id: string) =>
    products instanceof Map ? products.get(id) : (products as Record<string, Product>)[id]

  const items: SaleItem[] = lines
    .filter((l) => l.quantity > 0)
    .map((l) => {
      const p = get(l.product_id)
      if (!p) throw new Error(`Produit introuvable : ${l.product_id}`)
      const base = { product_id: p.id, product_name: p.name, purchase_price: p.purchase_price, vat_rate: p.vat_rate }
      if (l.unit === 'pack') {
        // Le stock se compte en unités : un carton sort pack_size unités, au prix du carton
        if (!p.pack_size || !p.pack_price) throw new Error('Ce produit ne se vend pas au carton.')
        return {
          ...base, quantity: l.quantity * p.pack_size, pack_size: p.pack_size, packs: l.quantity,
          unit_price: Math.round((p.pack_price / p.pack_size) * 100) / 100, line_total: p.pack_price * l.quantity,
        }
      }
      return { ...base, quantity: l.quantity, pack_size: 1, packs: null, unit_price: p.selling_price, line_total: p.selling_price * l.quantity }
    })
  const subtotal = items.reduce((a, i) => a + i.line_total, 0)
  const discount = Math.min(Math.max(0, Math.round(discountAmount)), subtotal)
  const points = Math.min(Math.max(0, Math.round(pointsDiscount)), subtotal - discount)
  const total = subtotal - discount - points
  const ratio = subtotal > 0 ? total / subtotal : 0
  const tax = items.reduce((a, i) => {
    const net = i.line_total * ratio
    return a + (net * i.vat_rate) / (100 + i.vat_rate)
  }, 0)

  return {
    items,
    subtotal,
    discount_amount: discount,
    points_discount: points,
    tax_amount: Math.round(tax),
    total,
  }
}

export function discountFromInput(subtotal: number, mode: 'percent' | 'amount', value: number) {
  if (!value || value < 0) return 0
  if (mode === 'percent') return Math.round((subtotal * Math.min(value, 100)) / 100)
  return Math.min(Math.round(value), subtotal)
}

/**
 * Retour de produits : montant rendu et points, calculés en cumul sur tous les retours du ticket
 * (identique à ReturnService du serveur). `previousGross` = Σ prix × quantité déjà rendue.
 * Un ticket rendu en entier rend exactement son total, ses points utilisés et ses points gagnés.
 */
export function computeReturn(
  sale: Pick<Sale, 'subtotal' | 'total' | 'items' | 'points_used' | 'points_earned'>,
  previousGross: number,
  lines: { product_id: string; quantity: number }[],
  /** Dernier retour du ticket (tout est rendu) : rend exactement le reste, malgré l'arrondi des prix moyens. */
  final = false,
) {
  // Un produit peut figurer à l'unité et au carton : prix moyen payé par unité
  const sums = new Map<string | null, { q: number; v: number }>()
  sale.items.forEach((i) => {
    const s = sums.get(i.product_id) ?? { q: 0, v: 0 }
    sums.set(i.product_id, { q: s.q + i.quantity, v: s.v + i.line_total })
  })
  const price = new Map([...sums].map(([id, s]) => [id, s.q > 0 ? Math.round((s.v / s.q) * 100) / 100 : 0]))
  const values = lines.map((l) => (price.get(l.product_id) ?? 0) * l.quantity)
  const gross = values.reduce((a, v) => a + v, 0)
  const cum = (value: number, g: number) => (sale.subtotal > 0 ? Math.round((value * g) / sale.subtotal) : 0)
  const g = final ? sale.subtotal : previousGross + gross
  const refund = cum(sale.total, g) - cum(sale.total, previousGross)
  const credited = cum(sale.points_used ?? 0, g) - cum(sale.points_used ?? 0, previousGross)
  const debitTarget = cum(sale.points_earned ?? 0, g) - cum(sale.points_earned ?? 0, previousGross)
  let left = refund
  const shares = values.map((v, i) => {
    const share = i === values.length - 1 ? left : gross > 0 ? Math.round((refund * v) / gross) : 0
    left -= share
    return share
  })
  return { gross, refund, credited, debitTarget, shares }
}

/**
 * Lignes d'un ticket regroupées par produit (un produit peut être vendu à l'unité et au carton) :
 * quantité en unités, prix moyen payé par unité. Les retours se font sur ces lignes.
 */
export function mergeSaleItems<T extends SaleItem>(items: T[]): T[] {
  const out = new Map<string | null, T>()
  items.forEach((i) => {
    const m = out.get(i.product_id)
    if (!m) out.set(i.product_id, { ...i, pack_size: 1, packs: null })
    else out.set(i.product_id, { ...m, quantity: m.quantity + i.quantity, line_total: m.line_total + i.line_total })
  })
  return [...out.values()].map((i) => ({ ...i, unit_price: i.quantity > 0 ? Math.round((i.line_total / i.quantity) * 100) / 100 : 0 }))
}

/** Remise + réduction par points d'une vente (pour la marge). */
export function saleReduction(s: { discount_amount: number; points_discount?: number }) {
  return s.discount_amount + (s.points_discount ?? 0)
}

export function discountPercent(subtotal: number, discount: number) {
  return subtotal > 0 ? (discount / subtotal) * 100 : 0
}

/** Écart de caisse : montant déclaré + dépenses justifiées − montant théorique POS. */
export function computeVariance(theoretical: number, declared: number, expensesTotal: number) {
  const variance = declared + expensesTotal - theoretical
  const pct = theoretical > 0 ? (variance / theoretical) * 100 : 0
  return { variance, variance_pct: Math.round(pct * 100) / 100 }
}

/** Marge réalisée sur une vente (HT, remise et réduction par points incluses au prorata). */
export function saleMargin(items: SaleItem[], discount: number) {
  const subtotal = items.reduce((a, i) => a + i.line_total, 0)
  const ratio = subtotal > 0 ? (subtotal - discount) / subtotal : 0
  return items.reduce((a, i) => {
    const netTTC = i.line_total * ratio
    const netHT = netTTC / (1 + i.vat_rate / 100)
    return a + netHT - i.purchase_price * i.quantity
  }, 0)
}

export function generateSku(categoryCode: string, existing: string[]) {
  const prefix = `COSM-${(categoryCode || 'GEN').toUpperCase().slice(0, 3)}-`
  const max = existing
    .filter((s) => s.startsWith(prefix))
    .map((s) => parseInt(s.slice(prefix.length), 10) || 0)
    .reduce((a, b) => Math.max(a, b), 0)
  return `${prefix}${String(max + 1).padStart(4, '0')}`
}

/** Calcule un EAN-13 valide à partir de 12 chiffres. */
export function ean13(base12: string) {
  const digits = base12.replace(/\D/g, '').padStart(12, '0').slice(0, 12)
  const sum = digits.split('').reduce((acc, d, i) => acc + Number(d) * (i % 2 === 0 ? 1 : 3), 0)
  return digits + ((10 - (sum % 10)) % 10)
}

export function isValidEan13(code: string) {
  return /^\d{13}$/.test(code) && ean13(code.slice(0, 12)) === code
}

/** Quantité d'une ligne de ticket : « 2 cartons ×24 x 7 800 » ou « 3 x 350 ». */
export function saleLineQty(
  i: Pick<SaleItem, 'quantity' | 'unit_price' | 'line_total' | 'packs' | 'pack_size'>,
  money: (n: number) => string,
) {
  if (i.packs) return `${i.packs} carton${i.packs > 1 ? 's' : ''} ×${i.pack_size} x ${money(i.line_total / i.packs)}`
  return `${i.quantity} x ${money(i.unit_price)}`
}

/**
 * Quantité rendue par ligne de ticket, affichée une seule fois par produit : le serveur la donne par produit,
 * et un produit vendu à l'unité et au carton a deux lignes.
 */
export function returnedOnce(items: { product_id: string | null; returned_quantity?: number }[]) {
  const seen = new Set<string | null>()
  return items.map((i) => {
    if (seen.has(i.product_id)) return 0
    seen.add(i.product_id)
    return i.returned_quantity ?? 0
  })
}

/** Le serveur valide au plus 200 ventes par envoi : la sélection part par lots, les totaux s'additionnent. */
export async function validateInBatches(
  ids: string[],
  send: (batch: string[]) => Promise<{ validated: number; skipped: number }>,
  size = 200,
) {
  const total = { validated: 0, skipped: 0 }
  for (let i = 0; i < ids.length; i += size) {
    const r = await send(ids.slice(i, i + size))
    total.validated += r.validated
    total.skipped += r.skipped
  }
  return total
}
