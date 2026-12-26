// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { cartUnits, linePrice, useCart } from '@/store/cart'
import type { Product } from '@/types'

const coca = { id: 'coca', selling_price: 350, pack_size: 24, pack_price: 7800 } as Product
const map = new Map([[coca.id, coca]])

describe('Panier : unités et cartons', () => {
  beforeEach(() => useCart.getState().clear())

  it('une ligne par produit et par unité', () => {
    const c = useCart.getState()
    c.add('coca')
    c.add('coca', 1, 'pack')
    c.add('coca')
    expect(useCart.getState().lines).toEqual([
      { product_id: 'coca', quantity: 2, unit: 'unit' },
      { product_id: 'coca', quantity: 1, unit: 'pack' },
    ])
    useCart.getState().setQty('coca', 3, 'pack')
    useCart.getState().remove('coca', 'unit')
    expect(useCart.getState().lines).toEqual([{ product_id: 'coca', quantity: 3, unit: 'pack' }])
  })

  it('stock compté en unités cumulées ; prix de la ligne', () => {
    const lines = [{ product_id: 'coca', quantity: 2, unit: 'unit' as const }, { product_id: 'coca', quantity: 1, unit: 'pack' as const }]
    expect(cartUnits(lines, map, 'coca')).toBe(26)
    expect(linePrice(coca, 'pack')).toBe(7800)
    expect(linePrice(coca, 'unit')).toBe(350)
    expect(linePrice(coca, undefined)).toBe(350)
  })

  it('un ancien panier sans unité reste à l’unité', () => {
    useCart.setState({ lines: [{ product_id: 'coca', quantity: 2 }] })
    useCart.getState().add('coca')
    expect(useCart.getState().lines).toEqual([{ product_id: 'coca', quantity: 3, unit: 'unit' }])
  })
})

describe('Ticket : ligne au carton', () => {
  it('libellé de quantité', async () => {
    const { saleLineQty } = await import('@/data/logic')
    const fmt = (n: number) => `${n} F`
    expect(saleLineQty({ quantity: 48, packs: 2, pack_size: 24, unit_price: 325, line_total: 15600 }, fmt)).toBe('2 cartons ×24 x 7800 F')
    expect(saleLineQty({ quantity: 24, packs: 1, pack_size: 24, unit_price: 325, line_total: 7800 }, fmt)).toBe('1 carton ×24 x 7800 F')
    expect(saleLineQty({ quantity: 3, packs: null, pack_size: 1, unit_price: 350, line_total: 1050 }, fmt)).toBe('3 x 350 F')
    expect(saleLineQty({ quantity: 3, unit_price: 350, line_total: 1050 }, fmt)).toBe('3 x 350 F')
  })
})
