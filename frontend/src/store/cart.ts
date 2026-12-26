import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { CartLine, Product, SaleUnit } from '@/types'

/** Une ligne par produit et par unité : « 2 Coca » et « 1 carton de Coca » sont deux lignes. */
export type CartItem = CartLine

export interface CartState {
  lines: CartItem[]
  discountMode: 'percent' | 'amount'
  discountValue: number
  add: (productId: string, qty?: number, unit?: SaleUnit) => void
  setQty: (productId: string, qty: number, unit?: SaleUnit) => void
  remove: (productId: string, unit?: SaleUnit) => void
  setDiscount: (mode: 'percent' | 'amount', value: number) => void
  clear: () => void
}

const unitOf = (l: { unit?: SaleUnit }): SaleUnit => l.unit ?? 'unit'
const same = (l: CartItem, productId: string, unit: SaleUnit) => l.product_id === productId && unitOf(l) === unit

/** Prix d'une ligne du panier : prix du carton ou prix unitaire. */
export function linePrice(p: Pick<Product, 'selling_price' | 'pack_price'>, unit: SaleUnit | undefined) {
  return unit === 'pack' ? p.pack_price ?? 0 : p.selling_price
}

/** Unités d'un produit dans le panier (cartons convertis), pour la limite de stock. */
export function cartUnits(lines: CartItem[], products: Map<string, Pick<Product, 'pack_size'>>, productId: string) {
  return lines
    .filter((l) => l.product_id === productId)
    .reduce((a, l) => a + l.quantity * (unitOf(l) === 'pack' ? products.get(productId)?.pack_size ?? 0 : 1), 0)
}

export const useCart = create<CartState>()(
  persist(
    (set) => ({
      lines: [],
      discountMode: 'percent',
      discountValue: 0,
      add: (product_id, qty = 1, unit = 'unit') =>
        set((s) => {
          const lines = s.lines.map((l) => ({ ...l, unit: unitOf(l) }))
          if (lines.some((l) => same(l, product_id, unit)))
            return { lines: lines.map((l) => (same(l, product_id, unit) ? { ...l, quantity: l.quantity + qty } : l)) }
          return { lines: [...lines, { product_id, quantity: qty, unit }] }
        }),
      setQty: (product_id, qty, unit = 'unit') =>
        set((s) => ({
          lines:
            qty <= 0
              ? s.lines.filter((l) => !same(l, product_id, unit))
              : s.lines.map((l) => (same(l, product_id, unit) ? { ...l, quantity: qty } : l)),
        })),
      remove: (product_id, unit = 'unit') => set((s) => ({ lines: s.lines.filter((l) => !same(l, product_id, unit)) })),
      setDiscount: (discountMode, discountValue) => set({ discountMode, discountValue }),
      clear: () => set({ lines: [], discountValue: 0 }),
    }),
    { name: 'mmcg-pos-cart' },
  ),
)
